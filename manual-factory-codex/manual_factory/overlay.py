"""Pure deterministic overlay. Both exporters consume this exact result."""
from .timing import timed, stage
import copy
import json
import posixpath
import re
import uuid
from urllib.parse import unquote, urlsplit

from .errors import FactoryError, diagnostic
from .parser import frontmatter, serialize_doc, without_code, navigation_order
from .storage import canonical, checksums, digest, safe_relative


def render_variables(text, variables):
    def replace(match):
        key = match[1]
        if key not in variables:
            raise FactoryError("VARIABLE_MISSING", "Project variable has no value: " + key)
        value = variables[key]
        if not isinstance(value, str) or re.search(r"[\r\n<>\[\]{}]", value):
            raise FactoryError("VARIABLE_VALUE", "POC variables must be plain single-line text")
        return value
    # Only explicit {{KEY}} prose placeholders. Preserve code, destinations and markup.
    protected = []
    def protect(m):
        protected.append(m[0])
        return "\x00KEEP" + str(len(protected)-1) + "\x00"
    result = re.sub(r"(?ms)^[ \t]*(`{3,}|~{3,})[^\n]*\n.*?^[ \t]*\1[ \t]*$|`+[^`\n]*`+|<[^>]*>|\]\([^)]*\)", protect, text)
    result = re.sub(r"\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}", replace, result)
    for i in reversed(range(len(protected))):
        result = result.replace("\x00KEEP" + str(i) + "\x00", protected[i])
    return result


def resolve_resource(file, url, base_url="/"):
    parsed = urlsplit(unquote(url))
    if parsed.scheme or parsed.netloc:
        return None
    path = parsed.path
    if base_url != "/" and path.startswith(base_url.rstrip("/") + "/"):
        path = path[len(base_url.rstrip("/")):]
    if path.startswith("@site/"):
        key = path[len("@site/"):]
    elif path.startswith("/"):
        key = "static/" + path.lstrip("/")
    else:
        key = posixpath.normpath(posixpath.join(posixpath.dirname(file), path))
    return safe_relative(key)


@timed('content_merge')
def merge(baseline, source_files, project, assets=None, render=True,view_doc_id=None,structure_only=False):
    from .platform_settings import apply
    files = dict(source_files) if structure_only else apply(source_files,project,baseline)
    docs = {d["id"]: copy.deepcopy(d) for d in baseline["documents"]}
    if project.get("baseline_id") != baseline["id"]:
        raise FactoryError("BASELINE_MISMATCH", "Project must reference this immutable baseline")
    diagnostics = []
    removed_modules = set(project.get("remove_modules", []))
    if removed_modules - {d["module"] for d in docs.values()}:
        raise FactoryError("MODULE_UNKNOWN", "Unknown module")
    for d in docs.values():
        if d["module"] in removed_modules:
            d["state"] = "removed"
    for operation in project.get("operations", []):
        kind = operation.get("op")
        identifier = operation.get("doc_id")
        if kind == "ADD":
            if not identifier or not re.fullmatch(r"new_[0-9a-f]{32}", identifier) or identifier in docs:
                raise FactoryError("ADD_ID", "ADD requires a unique stable new_<uuid hex> identifier")
            key = safe_relative(operation["file"])
            if not key.startswith("docs/") or not key.endswith((".md", ".mdx")) or key in files:
                raise FactoryError("ADD_PATH", "New Markdown path must be unused and under docs/")
            meta, body = frontmatter(operation["content"])
            if not meta.get("title") or not meta.get("slug"):
                raise FactoryError("ADD_METADATA", "New chapter requires title and slug")
            meta["id"] = identifier
            native=posixpath.join(posixpath.dirname(key)[5:] if posixpath.dirname(key).startswith('docs/') else '',identifier)
            docs[identifier] = dict(id=identifier, native_id=native, file=key, title=meta["title"],
                slug=meta["slug"], meta=meta, body=body, module=key.split("/")[1] if key.count("/") > 1 else "__root__",
                order=navigation_order(key,meta,baseline.get('categories',{})), state="added")
            continue
        if identifier not in docs:
            raise FactoryError("DOCUMENT_UNKNOWN", "Unknown document identifier")
        d = docs[identifier]
        if kind == "REMOVE":
            d["state"] = "removed"
        elif kind == "RESTORE":
            original = next((x for x in baseline["documents"] if x["id"] == identifier), None)
            if original is None:
                # Soft-deleted project additions retain their latest project content.
                if not identifier.startswith('new_'): raise FactoryError("RESTORE_ADDED", "No restorable chapter exists")
                d['state']='added'
            else: docs[identifier] = copy.deepcopy(original)
        elif kind == "OVERRIDE":
            meta, body = frontmatter(operation["content"])
            if meta and (meta.get('id',d['meta'].get('id'))!=d['meta'].get('id') or meta.get('slug',d['meta'].get('slug')) not in (d['meta'].get('slug'),project.get('routes',{}).get(identifier,d['meta'].get('slug')))):
                raise FactoryError("IDENTITY_CHANGE", "Override cannot change id or slug")
            d["meta"].update(meta)
            cleared=operation.get("clear_meta") or []
            if not isinstance(cleared,list) or any(not isinstance(k,str) or k!="sidebar_label" for k in cleared):
                raise FactoryError("OP_UNKNOWN","Unsupported clear_meta field")
            for key in cleared: d["meta"].pop(key,None)
            d.update(body=body, title=d["meta"].get("title", d["title"]), state="added" if identifier.startswith('new_') else "overridden")
        elif kind == "REORDER":
            position = operation.get("position")
            if isinstance(position, bool) or not isinstance(position, int) or not 0 <= position <= 9999:
                raise FactoryError("ORDER_INVALID", "Position must be an integer from 0 to 9999")
            d["meta"]["sidebar_position"] = position
            d["order"][-1] = [position, d["file"]]
        else:
            raise FactoryError("OP_UNKNOWN", "Unsupported overlay operation")
    from .routes import rewrite_links,validate_slug
    for identifier,slug in project.get('routes',{}).items():
        if identifier not in docs: raise FactoryError('DOCUMENT_UNKNOWN','Unknown route document')
        if docs[identifier]['slug']!=slug and docs[identifier]['state'] not in ('removed','added'): docs[identifier]['state']='overridden'
        docs[identifier]['slug']=validate_slug(slug);docs[identifier]['meta']['slug']=validate_slug(slug)
    targets={identifier:d['slug'] for identifier,d in docs.items()}
    from .static_links import normalize_static_links
    for document in docs.values():
        if view_doc_id is not None and document['id']!=view_doc_id:continue
        body=rewrite_links(document['body'],project.get('route_aliases',{}),targets,baseline.get('base_url','/'))
        normalized=normalize_static_links(body,baseline.get('base_url','/'),set(source_files)|set(assets or {})) if render else body
        if normalized!=body:
            diagnostics.append(diagnostic('STATIC_LINK_NORMALIZED','Removed deployment baseUrl from Markdown static asset links','WARNING',document['file']))
        body=normalized
        if body!=document['body'] and document['state'] not in ('removed','added'): document['state']='overridden'
        document['body']=body
    excluded=set(project.get('excluded_document_ids',[]))
    if excluded-set(docs): raise FactoryError('DOCUMENT_UNKNOWN','Unknown document in delivery scope')
    for identifier in excluded: docs[identifier]['state']='removed'
    navigation=None
    if project.get('navigation'):
        from .navigation import resolve as resolve_navigation
        navigation=resolve_navigation(list(docs.values()),baseline,project)
    final, slugs = [], set()
    for d in docs.values():
        if d["state"] == "removed":
            files.pop(d["file"], None)
            continue
        if d["slug"] in slugs:
            raise FactoryError("SLUG_CONFLICT", "Project chapter slug conflict")
        slugs.add(d["slug"])
        if view_doc_id is not None and d['id']!=view_doc_id:continue
        variables = project.get("variables", {})
        if render:
            d["body"] = render_variables(d["body"], variables)
            d["title"] = render_variables(d["title"], variables)
        if d["meta"].get("title"):
            d["meta"]["title"] = d["title"]
        if structure_only:
            files[d["file"]]=b''
            final.append(d)
            continue
        # Preserve byte-identical untouched source, including imports/frontmatter.
        original = next((x for x in baseline["documents"] if x["id"] == d["id"]), None)
        if original is None or d["body"] != original["body"] or d["meta"] != original["meta"]:
            files[d["file"]] = serialize_doc(d).encode("utf-8")
        d["sha256"] = digest(files[d["file"]])
        final.append(d)
    final.sort(key=lambda d: d["order"])
    if navigation:
        from .navigation import present,freeze,sidebar
        ranks={n.get('doc_id'):i for i,n in enumerate(present(navigation,list(docs.values())))}
        final.sort(key=lambda d:ranks[d['id']])
        if not structure_only and view_doc_id is None:
            files[baseline['sidebar_file']]=sidebar(freeze(navigation,final),final,baseline,files)
    replacements = assets or {}
    if structure_only:
        files.update({key:b'' for key in project.get('project_assets',[])})
    else:
        additions=set(project.get('project_assets',[]))
        if any(not re.fullmatch(r'static/img/projects/prj_[0-9a-f]{32}/asset_[0-9a-f]{32}\.(png|jpg|gif|webp)',key) or key in source_files for key in additions):
            raise FactoryError('ASSET_UNKNOWN','Invalid project image registration')
        if additions-set(replacements): raise FactoryError('ASSET_UNKNOWN','Registered project image is missing')
        for key, data in replacements.items():
            key = safe_relative(key)
            if (key not in source_files and key not in additions) or not key.lower().endswith((".png", ".jpg", ".jpeg", ".gif", ".webp")):
                raise FactoryError("ASSET_UNKNOWN", "Image must exist in the baseline or be registered for this project")
            from .images import inspect_image
            inspect_image(data)
            files[key] = data
    removed = {d["slug"] for d in docs.values() if d["state"] == "removed"}
    # Article reads need only this article's rendered/draft body. Full manifest
    # hashing and whole-manual quality checks remain on validation/export paths.
    if view_doc_id is not None:return {'documents':final},files
    for d in final:
        prose = without_code(d["body"])
        urls = re.findall(r"!?\[[^\]]*\]\(<?([^\s)>]+)", prose)
        urls += re.findall(r"(?:href|src)=[\"']([^\"']+)", prose)
        for url in urls:
            parsed = urlsplit(unquote(url))
            if parsed.scheme or parsed.netloc or not parsed.path:
                continue
            route_path = parsed.path
            prefix = baseline.get("base_url", "/").rstrip("/")
            if prefix and route_path.startswith(prefix + "/"): route_path = route_path[len(prefix):]
            route = route_path.rstrip("/") or "/"
            if route in removed:
                continue  # Detailed chapter impact diagnostics are collected below.
            elif not parsed.path.startswith("/") and parsed.path.endswith((".md", ".mdx")):
                resolve_resource(d["file"], url)  # Retain traversal validation.
            elif parsed.path.startswith("/") and route not in slugs and not route.startswith(("/img/", "/assets/")):
                diagnostics.append(diagnostic("ROUTE_UNRESOLVED", "Unresolved internal route: " + url, file=d["file"]))
        images = re.findall(r"!\[[^\]]*\]\(<?([^\s)>]+)", prose) + re.findall(r"<img\b[^>]*src=[\"']([^\"']+)", prose)
        if re.search(r"!\[[^\]]*\]\[", prose):
            diagnostics.append(diagnostic("REFERENCE_IMAGE_UNSUPPORTED", "Reference-style images require an adapter", "BLOCKER", d["file"]))
        for url in images:
            resource = resolve_resource(d["file"], url, baseline.get("base_url", "/"))
            if resource is None or resource not in files:
                diagnostics.append(diagnostic("IMAGE_MISSING", "Image must exist locally: " + url, "BLOCKER", d["file"]))
    if structure_only:return {'documents':final},{}
    from .reference_risks import chapter_reference_risks
    diagnostics.extend(chapter_reference_risks(final,list(docs.values()),files,baseline.get('base_url','/')))
    revision = dict(schema_version=1, baseline_id=baseline["id"], project_name=project.get("name", "Project manual"),
                    documents=final, files=checksums(files), variables=project.get("variables", {}), diagnostics=diagnostics,
                    base_url=baseline.get("base_url", "/"))
    if navigation:
        from .navigation import freeze
        revision['navigation']=freeze(navigation,final)
    from .word_templates import current_template
    revision['word_template'] = project.get('word_template') or current_template()
    revision['word_metadata'] = {key:project.get(key,'') for key in ('customer','platform_name')}
    revision['delivery'] = project.get('delivery',{})
    revision["revision_id"] = "rev_" + digest(canonical(revision))[:32]
    return revision, files
