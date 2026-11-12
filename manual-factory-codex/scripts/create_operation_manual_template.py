"""Build a clean format-only reference; no source document or content is copied."""
import io
from docx import Document
from docx.shared import Cm, Pt, RGBColor
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from manual_factory.word_templates import ROOT,load_template
from manual_factory.storage import canonical,digest


def create():
    destination=ROOT/'manual-zh-v4'
    if destination.exists():raise SystemExit('Immutable template already exists')
    doc=Document(io.BytesIO(load_template()[1]));section=doc.sections[0]
    section.page_width=Cm(11900/1440*2.54);section.page_height=Cm(16840/1440*2.54)
    section.top_margin=section.bottom_margin=Cm(2.54)
    section.left_margin=section.right_margin=Cm(3.175)
    section.header_distance=section.footer_distance=Cm(850/1440*2.54)
    section.different_first_page_header_footer=True
    def style(name,size,bold=False,latin='Times New Roman',indent=0,before=0,after=0):
        s=doc.styles[name];s.font.name=latin;s.font.size=Pt(size);s.font.bold=bold;s.font.italic=False;s.font.color.rgb=RGBColor(0,0,0)
        fonts=s.element.get_or_add_rPr().get_or_add_rFonts()
        for key in list(fonts.attrib):del fonts.attrib[key]
        for key,value in (('ascii',latin),('hAnsi',latin),('cs',latin),('eastAsia','宋体')):fonts.set(qn('w:'+key),value)
        pf=s.paragraph_format;pf.line_spacing=1.5;pf.space_before=Pt(before);pf.space_after=Pt(after)
        pf.first_line_indent=Pt(indent);pf.left_indent=Pt(0);pf.right_indent=Pt(0);pf.widow_control=True
        pf.keep_with_next=name.startswith('Heading') or name in ('Title','Subtitle','TOC Heading')
        pf.keep_together=False;pf.page_break_before=False
        pf.alignment=WD_ALIGN_PARAGRAPH.LEFT
        for node in s.element.xpath('./w:pPr/w:ind'):
            for key in ('firstLineChars','leftChars','rightChars'):node.attrib.pop(qn('w:'+key),None)
        return s
    style('Normal',12,indent=24)
    for i,size in enumerate((18,15,14,14,14,12),1):
        style(f'Heading {i}',size,bold=i!=4,before=5 if i==1 else (6 if i>=3 else 0),after=5 if i==1 else (6 if i>=3 else 0))
    doc.styles['Heading 1'].paragraph_format.page_break_before=True
    # One automatic outline instance for the entire exported manual.
    numbering=doc.part.numbering_part.element
    aid=max(int(x.get(qn('w:abstractNumId'))) for x in numbering.findall(qn('w:abstractNum')))+1
    nid=max(int(x.get(qn('w:numId'))) for x in numbering.findall(qn('w:num')))+1
    abstract=OxmlElement('w:abstractNum');abstract.set(qn('w:abstractNumId'),str(aid))
    multi=OxmlElement('w:multiLevelType');multi.set(qn('w:val'),'multilevel');abstract.append(multi)
    for level in range(6):
        lvl=OxmlElement('w:lvl');lvl.set(qn('w:ilvl'),str(level))
        for tag,value in (('start','1'),('numFmt','decimal'),('lvlText','.'.join('%'+str(i+1) for i in range(level+1))),('suff','space'),('lvlJc','left')):
            item=OxmlElement('w:'+tag);item.set(qn('w:val'),value);lvl.append(item)
        abstract.append(lvl)
        numpr=doc.styles[f'Heading {level+1}'].element.get_or_add_pPr().get_or_add_numPr()
        numpr.get_or_add_ilvl().val=level;numpr.get_or_add_numId().val=nid
    numbering.append(abstract);num=OxmlElement('w:num');num.set(qn('w:numId'),str(nid))
    ref=OxmlElement('w:abstractNumId');ref.set(qn('w:val'),str(aid));num.append(ref);numbering.append(num)
    style('Title',26,True).paragraph_format.alignment=WD_ALIGN_PARAGRAPH.CENTER
    style('Subtitle',26,True).paragraph_format.alignment=WD_ALIGN_PARAGRAPH.CENTER
    style('Factory Metadata',14).paragraph_format.alignment=WD_ALIGN_PARAGRAPH.CENTER
    style('TOC Heading',18,True)
    doc.styles['TOC Heading'].base_style=doc.styles['Normal']
    outline=doc.styles['TOC Heading'].element.get_or_add_pPr().get_or_add_numPr()
    outline.get_or_add_numId().val=0
    style('Factory Table',10.5)
    style('Factory Code',10.5,latin='Consolas')
    style('Caption',10.5).paragraph_format.alignment=WD_ALIGN_PARAGRAPH.CENTER
    style('Factory Figure',12).paragraph_format.alignment=WD_ALIGN_PARAGRAPH.CENTER
    doc.styles['Factory Figure'].paragraph_format.keep_with_next=True
    for level in (1,2,3):
        for prefix in ('List Bullet','List Number'):style(prefix+(f' {level}' if level>1 else ''),12)
    for name,fill in (('Factory Table Header','FFFFFF'),('Factory Table Alternate','FFFFFF')):
        s=doc.styles.add_style(name,WD_STYLE_TYPE.PARAGRAPH);s.base_style=doc.styles['Factory Table']
        style(name,10.5,bold=name.endswith('Header'))
        shd=OxmlElement('w:shd');shd.set(qn('w:fill'),fill);s.element.get_or_add_pPr().append(shd)
    # Build cover and navigation from neutral editable slots only.
    body=doc.element.body
    for element in list(body):
        if element.tag!=qn('w:sectPr'):body.remove(element)
    p=doc.add_paragraph('{{PROJECT_NAME}}','Title');p.paragraph_format.space_before=Pt(90)
    doc.add_paragraph('用户操作手册','Subtitle')
    p=doc.add_paragraph('{{CUSTOMER}}','Factory Metadata');p.paragraph_format.space_before=Pt(120)
    doc.add_paragraph('{{PLATFORM}}','Factory Metadata');doc.add_paragraph('{{CONTENT_VERSION}}','Factory Metadata')
    doc.add_page_break();doc.add_paragraph('修订记录','TOC Heading')
    table=doc.add_table(rows=2,cols=4);table.style='Table Grid'
    for cell,label in zip(table.rows[0].cells,('日期','版本','修订说明','修订人')):
        cell.text=label;cell.paragraphs[0].style='Factory Table'
        for run in cell.paragraphs[0].runs:run.bold=True
    for cell,value in zip(table.rows[1].cells,('{{RELEASE_DATE}}','{{MANUAL_VERSION}}','','')):
        cell.text=value;cell.paragraphs[0].style='Factory Table'
    doc.add_page_break();doc.add_paragraph('目录','TOC Heading')
    doc.add_paragraph('{{CHAPTER_NAVIGATION}}')
    doc.add_page_break()
    # Generic header and PAGE field only; no organization, logo or source footer.
    for part in (section.header,section.footer,section.first_page_header,section.first_page_footer):
        for p in list(part.paragraphs):p._p.getparent().remove(p._p)
    p=section.header.add_paragraph('{{PROJECT_NAME}} 用户操作手册');p.alignment=WD_ALIGN_PARAGRAPH.RIGHT
    for r in p.runs:r.font.size=Pt(9)
    p=section.footer.add_paragraph();p.alignment=WD_ALIGN_PARAGRAPH.CENTER
    field=OxmlElement('w:fldSimple');field.set(qn('w:instr'),'PAGE');p._p.append(field)
    props=doc.core_properties;props.title='用户操作手册格式模板';props.author='';props.last_modified_by='';props.subject='';props.comments=''
    destination.mkdir();target=destination/'reference.docx';doc.save(target)
    identity=dict(id=destination.name,sha256=digest(target.read_bytes()),renderer_version=3)
    (destination/'manifest.json').write_bytes(canonical(dict(identity=identity,name='内置用户操作手册',design_version='1.0',page='A4 portrait',body_font='宋体 / Times New Roman',body_size_pt=12,heading_sizes_pt=[18,15,14,14,14,12],line_spacing=1.5,table_header_fill='FFFFFF',visual_qa='not_run',content_policy='format-only; neutral slots; no reference text, images or metadata')))
    print(identity)


if __name__=='__main__':create()
