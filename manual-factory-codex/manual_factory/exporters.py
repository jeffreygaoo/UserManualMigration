import io
import json
import re
import tempfile
import uuid
import zipfile
from pathlib import Path

from .errors import FactoryError, diagnostic
from .overlay import resolve_resource
from .storage import atomic_json, canonical, checksums, digest, publish_directory


def to_html(body, node, package_root, adapter, timeout=30):
    """Run only our own converter; never import modules from the document repository."""
    import subprocess
    try:
        result = subprocess.run([str(node), str(adapter), str(package_root)], input=body.encode(),
                                capture_output=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise FactoryError('CONVERSION_TIMEOUT','Trusted converter exceeded its deadline') from None
    if result.returncode:
        raise FactoryError("CONVERSION_FAILED", "Trusted Markdown converter failed")
    return json.loads(result.stdout)


def word_export(revision, files, target, node, package_root, template_data=None):
    if revision.get('word_template'):
        from .word_renderer import render_word
        adapter = Path(__file__).with_name('markdown.cjs')
        return render_word(revision, files, target, lambda body: to_html(body,node,package_root,adapter),template_data)
    return _legacy_word_export(revision,files,target,node,package_root)


def _legacy_word_export(revision, files, target, node, package_root):
    from docx import Document
    from docx.shared import Cm, Pt, RGBColor
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from lxml import html
    from PIL import Image
    doc = Document()
    section = doc.sections[0]
    section.page_width, section.page_height = Cm(21.59), Cm(27.94)
    section.top_margin = section.bottom_margin = Cm(2)
    section.left_margin = section.right_margin = Cm(2.2)
    for name in ["Normal", "Title", *[f"Heading {i}" for i in range(1, 10)]]:
        style = doc.styles[name]
        style.font.name = "Arial"
        style.font.color.rgb = RGBColor(0, 0, 0)
        style.element.get_or_add_rPr().append(OxmlElement("w:rFonts"))
        style.element.rPr[-1].set(qn("w:eastAsia"), "Microsoft YaHei")
    doc.styles["Normal"].font.size = Pt(11)
    doc.add_paragraph(revision["project_name"], "Title")
    doc.add_paragraph("User manual")
    doc.add_paragraph("This manual describes the selected project features and operating procedures.")
    doc.add_heading("Contents", 1)
    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), 'TOC \\o "1-3" \\h \\z \\u')
    doc.add_paragraph()._p.append(field)
    doc.add_paragraph("Update the table of contents in Word to display page numbers.")
    diagnostics, index, image_count = [], [], 0
    adapter = Path(__file__).with_name("markdown.cjs")
    for chapter in revision["documents"]:
        converted = to_html(chapter["body"], node, package_root, adapter)
        diagnostics += [dict(d, file=chapter["file"]) for d in converted["diagnostics"]]
        if any(d["severity"] == "BLOCKER" for d in converted["diagnostics"]):
            raise FactoryError("MDX_UNSUPPORTED", "Unsupported MDX in " + chapter["file"])
        doc.add_heading(chapter["title"], 1)
        tree = html.fragment_fromstring(converted["html"], create_parent="div")
        if tree.xpath('.//a[@href]'):
            diagnostics.append(diagnostic("WORD_LINK_TEXT_ONLY", "Hyperlink text is retained; clickable links are not yet implemented", file=chapter["file"]))
        if tree.xpath('.//li//ul|.//li//ol'):
            diagnostics.append(diagnostic("NESTED_LIST_STATIC", "Nested list indentation is flattened in the POC", file=chapter["file"]))
        def inline(paragraph, element, bold=False, italic=False):
            nonlocal image_count
            if element.text:
                r = paragraph.add_run(element.text); r.bold = bold; r.italic = italic
            for child in element:
                if child.tag == "img":
                    key = resolve_resource(chapter["file"], child.get("src", ""), revision.get("base_url", "/"))
                    if key not in files:
                        raise FactoryError("IMAGE_MISSING", "Image is not in frozen snapshot")
                    from .images import inspect_image
                    inspect_image(files[key])
                    image = Image.open(io.BytesIO(files[key]))
                    width = min(16.8, 20 * image.width / max(image.height, 1))
                    paragraph.add_run().add_picture(io.BytesIO(files[key]), width=Cm(width))
                    image_count += 1
                elif child.tag == "br":
                    paragraph.add_run().add_break()
                else:
                    inline(paragraph, child, bold or child.tag in ("strong", "b"), italic or child.tag in ("em", "i"))
                if child.tail:
                    paragraph.add_run(child.tail)
        def blocks(parent):
            for element in parent:
                tag = element.tag
                if tag in ("div", "section", "blockquote"):
                    blocks(element)
                elif tag in ("ul", "ol"):
                    for li in element:
                        p = doc.add_paragraph(style="List Number" if tag == "ol" else "List Bullet")
                        inline(p, li)
                elif tag == "pre":
                    p = doc.add_paragraph()
                    r = p.add_run(element.text_content()); r.font.name = "Consolas"; r.font.size = Pt(9)
                elif tag == "table":
                    rows = element.xpath(".//tr")
                    if not rows: continue
                    if element.xpath(".//*[@rowspan or @colspan]"):
                        raise FactoryError("TABLE_SPAN_UNSUPPORTED", "Merged table cells require an adapter")
                    table = doc.add_table(rows=0, cols=max(len(row) for row in rows))
                    table.style = "Table Grid"
                    for row in rows:
                        cells = table.add_row().cells
                        for i, cell in enumerate(row):
                            inline(cells[i].paragraphs[0], cell, bold=cell.tag == "th")
                elif isinstance(tag, str) and re.fullmatch(r"h[1-6]", tag):
                    inline(doc.add_heading(level=min(6, int(tag[1])+1)), element)
                elif tag == "hr":
                    continue
                else:
                    inline(doc.add_paragraph(), element)
        blocks(tree)
        index.append({"id": chapter["id"], "sha256": chapter["sha256"]})
    doc.core_properties.author = ""
    doc.save(target)
    return dict(documents=index, images=image_count, diagnostics=diagnostics, visual_qa="not_run", toc="update_in_word")


def export_batch(storage, baseline, revision, files, outputs, node=None, package_root=None, template_data=None):
    identity_input = {k:v for k,v in revision.items() if k != 'revision_id'}
    if revision.get('revision_id') != 'rev_' + digest(canonical(identity_input))[:32]:
        raise FactoryError('REVISION_CHANGED', 'Frozen revision manifest checksum mismatch')
    if checksums(files) != revision["files"]:
        raise FactoryError("REVISION_CHANGED", "Frozen file hashes do not match export input")
    if any(d["severity"] == "BLOCKER" for d in revision["diagnostics"]):
        raise FactoryError("VALIDATION_BLOCKED", "Resolve blocking diagnostics before export")
    if not outputs or set(outputs) - {"zip", "docx"}:
        raise FactoryError("OUTPUT_INVALID", "Select zip and/or docx")
    job_id = "job_" + uuid.uuid4().hex
    root = Path(storage) / "exports"
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root, prefix="export-") as tmp:
        stage = Path(tmp) / "batch"; stage.mkdir()
        atomic_json(stage / "revision.json", revision)
        if template_data is not None:(stage/'word-template.docx').write_bytes(template_data)
        result = dict(id=job_id, revision_id=revision["revision_id"], baseline_id=baseline["id"], artifacts={},
                      diagnostics=revision["diagnostics"], build_validation="not_run_no_sandbox")
        # Persist the exact frozen inputs so future retries do not consult mutable project files.
        with zipfile.ZipFile(stage / "frozen-input.zip", "w", zipfile.ZIP_DEFLATED) as frozen:
            for key, data in sorted(files.items()): frozen.writestr(key, data)
        for kind in dict.fromkeys(outputs):
            target = stage / ("manual.zip" if kind == "zip" else "manual.docx")
            try:
                if kind == "zip":
                    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
                        for key, data in sorted(files.items()): archive.writestr(key, data)
                        archive.writestr("manual-build-manifest.json", canonical(revision))
                        archive.writestr("MANUAL_BUILD_README.md", build_readme(baseline))
                else:
                    if not node or not package_root:
                        raise FactoryError("CONVERTER_RUNTIME", "DOCX requires trusted Node executable and package directory")
                    result["word_report"] = word_export(revision, files, target, node, package_root,template_data)
                result["artifacts"][kind] = dict(state="succeeded", file=target.name, sha256=digest(target.read_bytes()))
            except Exception as exc:
                target.unlink(missing_ok=True)
                error = exc.as_dict() if isinstance(exc, FactoryError) else {"code": "EXPORT_FAILED", "message": "Export failed; inspect converter compatibility"}
                result["artifacts"][kind] = dict(state="failed", error=error)
        states = [v["state"] for v in result["artifacts"].values()]
        result["state"] = "succeeded" if all(s == "succeeded" for s in states) else "failed" if all(s == "failed" for s in states) else "partial_success"
        issues=[dict(issue,scope='source') for issue in revision['diagnostics']]
        issues += [dict(issue,scope='word') for issue in result.get('word_report',{}).get('diagnostics',[])]
        for kind,artifact in result['artifacts'].items():
            if artifact['state']=='failed': issues.append(dict(artifact['error'],scope=kind,severity='BLOCKER'))
        quality={'schema_version':1,'batch_id':job_id,'content_revision_id':revision['revision_id'],
                 'reference_risk_acceptance':revision.get('reference_risk_acceptance'),
                 'baseline_id':baseline['id'],'project_name':revision['project_name'],'delivery':revision.get('delivery',{}),
                 'summary':{level:sum(i.get('severity')==level for i in issues) for level in ('BLOCKER','WARNING','INFO')},
                 'issues':issues,'outputs':result['artifacts'],'build_validation':result['build_validation'],
                 'visual_qa':'not_run','word_check':'exported' if 'word_report' in result else 'failed' if 'docx' in outputs else 'not_requested'}
        atomic_json(stage/'quality-report.json',quality)
        result['quality_report_sha256']=digest((stage/'quality-report.json').read_bytes())
        atomic_json(stage / "result.json", result)
        publish_directory(stage, root / job_id)
    return result


def build_readme(baseline):
    package = baseline["package"]
    return f"""# Project manual source

This is a source archive. The implementation team supplies its deployment configuration.

- Node requirement: {package.get('node') or 'not declared; confirm before building'}
- Package manager: {package.get('package_manager') or 'not declared; inspect lockfile'}
- Build script: {package['scripts'].get('build', 'not declared')}
- Baseline: {baseline['id']}

Review repository scripts, config and network access before installing dependencies.
For pnpm projects: pnpm install --frozen-lockfile, then pnpm run build.
These commands execute repository code. Use an isolated build worker.
Build validation has NOT run in this POC. Word TOC fields require an update in Word.
"""


def retry_batch(storage, job_id, outputs=None, node=None, package_root=None):
    from .storage import read_snapshot, read_archive
    if not re.fullmatch(r"job_[0-9a-f]{32}", job_id):
        raise FactoryError("INVALID_ID", "Invalid export identifier")
    batch = Path(storage) / "exports" / job_id
    previous = json.loads((batch / "result.json").read_text(encoding="utf-8"))
    revision = json.loads((batch / "revision.json").read_text(encoding="utf-8"))
    baseline, _ = read_snapshot(storage, previous["baseline_id"])
    files = read_archive(batch / "frozen-input.zip")
    requested = outputs or [k for k,v in previous["artifacts"].items() if v["state"] == "failed"]
    if not requested:
        raise FactoryError("NOTHING_TO_RETRY", "All requested artifacts already succeeded")
    template_path=batch/'word-template.docx'
    template_data=template_path.read_bytes() if template_path.exists() and template_path.stat().st_size<=2*1024**2 else None
    return export_batch(storage, baseline, revision, files, requested, node, package_root,template_data)
