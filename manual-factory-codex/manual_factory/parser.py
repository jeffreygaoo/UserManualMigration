"""Static, deliberately bounded Docusaurus analysis. Never evaluates config JS."""
import json
import re
import uuid
from pathlib import PurePosixPath
from .errors import FactoryError, diagnostic
from .storage import digest

NAMESPACE = uuid.UUID("d28dcd2b-3934-4ed3-a54a-491bb37cbacd")


def frontmatter(text):
    match = re.match(r"\A---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)", text)
    if not match:
        return {}, text
    # Retain arbitrary original YAML verbatim. Only navigation scalar fields are interpreted.
    values = {"_raw": match[1]}
    for line in match[1].splitlines():
        field = re.fullmatch(r"(id|title|slug|sidebar_label|sidebar_position):[ \t]*(.*)", line)
        if not field: continue
        key, value = field.groups()
        try:
            value = json.loads(value)
        except ValueError:
            if value in ("|", ">") or value.startswith(("[", "{")):
                raise FactoryError("FRONTMATTER_UNSUPPORTED", "Navigation fields must use scalar values")
            value = value.strip("'\"")
        values[key] = value
    return values, text[match.end():]


def serialize_doc(doc):
    raw = doc["meta"].get("_raw", "")
    for k, v in doc["meta"].items():
        if k == "_raw": continue
        line = f"{k}: {json.dumps(v, ensure_ascii=False)}"
        pattern = r"^" + re.escape(k) + r":[^\n]*$"
        raw = re.sub(pattern, lambda _: line, raw, flags=re.M) if re.search(pattern, raw, re.M) else raw + "\n" + line
    return "---\n" + raw.strip() + "\n---\n\n" + doc["body"]


def _replace_scalar(raw, key, value):
    line = f"{key}: {json.dumps(value, ensure_ascii=False)}"
    pattern = r"^" + re.escape(key) + r":[^\n]*$"
    return re.sub(pattern, lambda _: line, raw, flags=re.M) if re.search(pattern, raw, flags=re.M) else raw + "\n" + line


def update_document_title(content, title, sidebar_label):
    """Rewrite only top-level front-matter title/sidebar_label of a document.

    sidebar_label=None removes the field so the sidebar falls back to title;
    a non-empty string sets an explicit label. The body and unrelated YAML fields,
    including their original formatting and byte-level spacing, are preserved
    verbatim by splicing the header in place instead of re-serializing.
    """
    match = re.match(r"\A---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)", content)
    if not match:
        # No front matter yet: create the minimal header and keep the body as-is.
        meta = {"_raw": "", "title": title}
        if sidebar_label is not None:
            meta["sidebar_label"] = sidebar_label
        return serialize_doc(dict(meta=meta, body=content))
    raw = match[1]
    for field in ("title", "sidebar_label"):
        if len(re.findall(rf"^{field}:[^\n]*$", raw, flags=re.M)) > 1:
            raise FactoryError("FRONTMATTER_INVALID", f"Duplicate {field} field cannot be safely updated")
    raw = _replace_scalar(raw, "title", title)
    if sidebar_label is None:
        raw = re.sub(r"^sidebar_label:[^\n]*(?:\r?\n|$)", "", raw, flags=re.M)
    else:
        raw = _replace_scalar(raw, "sidebar_label", sidebar_label)
    return content[:match.start(1)] + raw + content[match.end(1):]


def without_code(text):
    return re.sub(r"(?ms)^[ \t]*(`{3,}|~{3,})[^\n]*\n.*?^[ \t]*\1[ \t]*$|`+[^`\n]*`+", "", text)


def navigation_order(key, meta, categories):
    order=[]
    for parent in reversed(PurePosixPath(key).parents):
        if str(parent) in ('.','docs'): continue
        category=categories.get(str(parent),{})
        prefix=re.match(r'(\d+)',parent.name)
        order.append([float(category.get('position',prefix[1] if prefix else 999)),parent.name])
    order.append([float(meta.get('sidebar_position',999)),key])
    return order


def _validate_explicit_sidebar_items(items, depth=0):
    if depth > 12 or not isinstance(items, list):
        return False
    for item in items:
        if isinstance(item, str):
            if not item.strip():
                return False
            continue
        if not isinstance(item, dict):
            return False
        kind = item.get("type")
        if kind == "doc":
            if not isinstance(item.get("id"), str) or not item["id"].strip():
                return False
        elif kind == "category":
            if not isinstance(item.get("label"), str) or not isinstance(item.get("items"), list):
                return False
            link = item.get("link")
            if link is not None:
                if not isinstance(link, dict):
                    return False
                ltype = link.get("type")
                if ltype == "doc":
                    if not isinstance(link.get("id"), str) or not link["id"].strip():
                        return False
                elif ltype != "generated-index":
                    return False
            if not _validate_explicit_sidebar_items(item["items"], depth + 1):
                return False
        else:
            return False
    return True


def _explicit_sidebar_orders(items, prefix=()):
    orders = {}
    for index, item in enumerate(items):
        if isinstance(item, str):
            orders.setdefault(item, [*prefix, [float(index), item]])
        elif item.get("type") == "doc":
            orders.setdefault(item["id"], [*prefix, [float(index), item["id"]]])
        elif item.get("type") == "category":
            step = [float(index), item.get("label", str(index))]
            link = item.get("link")
            if isinstance(link, dict) and link.get("type") == "doc":
                orders.setdefault(link["id"], [*prefix, step, [-1.0, link["id"]]])
            nested = _explicit_sidebar_orders(item.get("items", []), (*prefix, step))
            for k, v in nested.items():
                orders.setdefault(k, v)
    return orders


def parse(files):
    if "package.json" not in files:
        raise FactoryError("PACKAGE_MISSING", "package.json is required")
    package = json.loads(files["package.json"])
    version = package.get("dependencies", {}).get("@docusaurus/core")
    configs = [p for p in files if re.fullmatch(r"docusaurus\.config\.(?:js|ts|mjs|cjs)", p)]
    if not version or len(configs) != 1:
        raise FactoryError("DOCUSAURUS_CONFIG", "One Docusaurus config and core dependency are required")
    config = files[configs[0]].decode("utf-8-sig")
    base_match = re.search(r"\bbaseUrl\s*:\s*['\"]([^'\"]*)['\"]", config)
    base_url = base_match[1] if base_match else "/"
    if re.search(r"plugin-content-docs|\bpath\s*:", config):
        raise FactoryError("DOCS_INSTANCE_UNSUPPORTED", "Custom docs paths or multiple instances require an adapter")
    sidebars = [p for p in files if re.fullmatch(r"sidebars\.(?:js|ts|mjs|cjs)", p)]
    if len(sidebars) != 1:
        raise FactoryError("SIDEBAR_UNSUPPORTED", "Exactly one static autogenerated sidebar is supported")
    sidebar = files[sidebars[0]].decode("utf-8-sig")
    static_sidebar = re.sub(r"/\*[\s\S]*?\*/|//[^\n]*", "", sidebar)
    static_sidebar = re.sub(r"import\s+type\s+[^;]+;", "", static_sidebar)
    static_sidebar = re.sub(r"export\s+default\s+\w+\s*;?", "", static_sidebar)
    static_sidebar = re.sub(r"^\s*(?:const\s+\w+\s*(?::\s*\w+)?\s*=\s*|module\.exports\s*=\s*|export\s+default\s+)", "", static_sidebar).strip().rstrip(";").strip()
    shape = r"\{\s*\w+\s*:\s*\[\s*\{\s*type\s*:\s*['\"]autogenerated['\"]\s*,\s*dirName\s*:\s*['\"]\.['\"]\s*,?\s*\}\s*,?\s*\]\s*,?\s*\}"
    # Strictly recognize either a single autogenerated expression or a pure static JSON explicit sidebar.
    sidebar_mode = "autogenerated"
    explicit_sidebar = None
    if not re.fullmatch(shape, static_sidebar):
        try:
            parsed_sidebar = json.loads(static_sidebar)
        except ValueError:
            raise FactoryError("SIDEBAR_UNSUPPORTED", "Manual or dynamic sidebar needs an explicit parser adapter") from None
        if not isinstance(parsed_sidebar, dict) or len(parsed_sidebar) != 1:
            raise FactoryError("SIDEBAR_UNSUPPORTED", "Manual or dynamic sidebar needs an explicit parser adapter")
        sidebar_items = next(iter(parsed_sidebar.values()))
        if not _validate_explicit_sidebar_items(sidebar_items):
            raise FactoryError("SIDEBAR_UNSUPPORTED", "Manual or dynamic sidebar needs an explicit parser adapter")
        sidebar_mode = "explicit"
        explicit_sidebar = sidebar_items
    diagnostics = [diagnostic("BUILD_NOT_RUN", "Static import does not execute repository scripts", "INFO")]
    docs, components, identities, slugs = [], {}, set(), set()
    categories = {}
    for key, data in files.items():
        if key.startswith("docs/") and key.endswith("/_category_.json"):
            categories[str(PurePosixPath(key).parent)] = json.loads(data)
    explicit_orders = _explicit_sidebar_orders(explicit_sidebar) if explicit_sidebar is not None else {}
    for key, data in sorted(files.items()):
        if not key.startswith("docs/") or not key.endswith((".md", ".mdx")):
            continue
        meta, body = frontmatter(data.decode("utf-8-sig"))
        relative = PurePosixPath(key).relative_to("docs")
        native = str(relative.parent / str(meta.get("id", relative.stem))).removeprefix("./")
        identifier = "doc_" + uuid.uuid5(NAMESPACE, native).hex
        slug = str(meta.get("slug", "/" + native)).rstrip("/") or "/"
        if identifier in identities or slug in slugs:
            raise FactoryError("DOCUMENT_CONFLICT", "Duplicate Docusaurus id or slug")
        identities.add(identifier)
        slugs.add(slug)
        order = explicit_orders.get(native) or navigation_order(key,meta,categories)
        doc = dict(id=identifier, native_id=native, file=key, slug=slug, meta=meta,
                   title=str(meta.get("title", relative.stem)), body=body,
                   module=relative.parts[0] if len(relative.parts) > 1 else "__root__",
                   order=order, sha256=digest(data), state="inherited")
        docs.append(doc)
        for name in re.findall(r"<([A-Z][\w.]*)\b", without_code(body)):
            components[name] = components.get(name, 0) + 1
    if not docs:
        raise FactoryError("DOCS_EMPTY", "No docs/*.md or MDX documents found")
    docs.sort(key=lambda d: d["order"])
    diagnostics.append(diagnostic("SIDEBAR_SCOPE", "POC reconstructs autogenerated order; generated category pages are not Word chapters", "INFO"))
    result = dict(documents=docs, categories=categories, components=components,
                package=dict(docusaurus=version, node=package.get("engines", {}).get("node"),
                             package_manager=package.get("packageManager"), scripts=package.get("scripts", {})),
                diagnostics=diagnostics, config_file=configs[0], sidebar_file=sidebars[0], base_url=base_url,
                sidebar_mode=sidebar_mode)
    if explicit_sidebar is not None:
        result["explicit_sidebar"] = explicit_sidebar
    return result
