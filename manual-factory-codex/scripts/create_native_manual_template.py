"""New immutable manual edition with native TOC; retained editions stay intact."""
import io,copy
from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.section import WD_SECTION_START
from docx.enum.text import WD_ALIGN_PARAGRAPH,WD_TAB_ALIGNMENT,WD_TAB_LEADER
from docx.shared import Pt
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from manual_factory.word_templates import ROOT,load_template
from manual_factory.template_manager import load_template_id
from manual_factory.storage import canonical,digest

def main():
    destination=ROOT/'manual-zh-v5'
    if destination.exists():raise SystemExit('Immutable template already exists')
    doc=Document(io.BytesIO(load_template(load_template_id('manual-zh-v4'))[1]))
    doc.styles.add_style('Factory Native TOC',WD_STYLE_TYPE.PARAGRAPH)
    title=doc.styles['TOC Heading'];title.font.size=Pt(12);title.font.bold=False;title.paragraph_format.alignment=WD_ALIGN_PARAGRAPH.CENTER
    title.paragraph_format.keep_with_next=True
    width=doc.sections[0].page_width-doc.sections[0].left_margin-doc.sections[0].right_margin
    for level in range(1,4):
        name='TOC '+str(level)
        s=doc.styles[name] if name in doc.styles else doc.styles.add_style(name,WD_STYLE_TYPE.PARAGRAPH)
        s.base_style=doc.styles['Normal'];s.font.size=Pt(12);s.font.bold=False
        pf=s.paragraph_format;pf.first_line_indent=Pt(0);pf.left_indent=Pt(24*(level-1));pf.space_before=Pt(0);pf.space_after=Pt(6);pf.line_spacing=1.5
        pf.keep_with_next=False;pf.tab_stops.add_tab_stop(width,WD_TAB_ALIGNMENT.RIGHT,WD_TAB_LEADER.DOTS)
    numbering=doc.part.numbering_part.element
    nid=doc.styles['Heading 1'].element.xpath('./w:pPr/w:numPr/w:numId')[0].get(qn('w:val'))
    aid=numbering.xpath('./w:num[@w:numId="'+nid+'"]')[0].find(qn('w:abstractNumId')).get(qn('w:val'))
    abstract=numbering.xpath('./w:abstractNum[@w:abstractNumId="'+aid+'"]')[0]
    for level in range(6,9):
        s=doc.styles['Heading '+str(level+1)];base=doc.styles['Heading 6']
        for child in list(s.element):
            if child.tag in (qn('w:pPr'),qn('w:rPr')):s.element.remove(child)
        for tag in ('w:pPr','w:rPr'):
            node=base.element.find(qn(tag))
            if node is not None:s.element.append(copy.deepcopy(node))
        pp=s.element.get_or_add_pPr();pp.get_or_add_numPr().get_or_add_ilvl().val=level;pp.get_or_add_outlineLvl().val=level
        lvl=copy.deepcopy(abstract.findall(qn('w:lvl'))[-1]);lvl.set(qn('w:ilvl'),str(level));lvl.find(qn('w:lvlText')).set(qn('w:val'),'.'.join('%'+str(i+1) for i in range(level+1)));abstract.append(lvl)
    for p in doc.paragraphs:
        if p.text=='{{CHAPTER_NAVIGATION}}':p.text='{{WORD_TOC}}'
    last=doc.paragraphs[-1]
    if last._p.xpath('.//w:br[@w:type="page"]'):last._p.getparent().remove(last._p)
    body_section=doc.add_section(WD_SECTION_START.NEW_PAGE);body_section.different_first_page_header_footer=False
    page_number=OxmlElement('w:pgNumType');page_number.set(qn('w:start'),'1');body_section._sectPr.append(page_number)
    update=doc.settings.element.find(qn('w:updateFields'))
    if update is None:update=OxmlElement('w:updateFields');doc.settings.element.append(update)
    update.set(qn('w:val'),'true')
    destination.mkdir();p=destination/'reference.docx';doc.save(p)
    identity=dict(id=destination.name,sha256=digest(p.read_bytes()),renderer_version=3)
    (destination/'manifest.json').write_bytes(canonical(dict(identity=identity,name='内置用户手册',design_version='1.0',toc='native_multilevel',visual_qa='not_run',content_policy='format-only; neutral slots')))
    print(identity)

if __name__=='__main__':main()
