"""Derive a new version without overwriting the retained reference."""
from pathlib import Path
from docx import Document
from docx.shared import Pt
from manual_factory.word_templates import ROOT
from manual_factory.storage import digest,canonical


def main():
    destination=ROOT/'manual-zh-v2'
    if destination.exists(): raise SystemExit('Version already exists')
    reference=ROOT/'manual-zh-v1/reference.docx'
    doc=Document(reference)
    for name in ('Title','Subtitle'):
        style=doc.styles[name]
        style.font.italic=False
        for border in style.element.xpath('.//w:pBdr'): border.getparent().remove(border)
    for paragraph in doc.paragraphs:
        for border in paragraph._p.xpath('./w:pPr/w:pBdr'): border.getparent().remove(border)
        fields=paragraph._p.xpath('.//w:fldSimple')
        if fields and 'TOC' in fields[0].get('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}instr',''):
            paragraph.text='{{CHAPTER_NAVIGATION}}'
        if paragraph.text.startswith('在 Word 中更新目录域'):
            paragraph.text='目录按章节顺序排列，可点击标题跳转；此版目录不显示页码。'
    destination.mkdir(parents=True)
    doc.save(destination/'reference.docx')
    identity={'id':'manual-zh-v2','sha256':digest((destination/'reference.docx').read_bytes()),'renderer_version':3}
    (destination/'manifest.json').write_bytes(canonical({'identity':identity,'design_version':'2.0','reference_sha256':digest(reference.read_bytes()),'visual_qa':'not_run'}))
    print(identity)


if __name__=='__main__':main()
