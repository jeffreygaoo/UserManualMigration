"""Create a new original template version; existing versions cannot be overwritten."""
import json
from pathlib import Path
from docx import Document
from docx.shared import Cm, Pt, RGBColor
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

from manual_factory.storage import digest, canonical
from manual_factory.word_templates import ROOT, CURRENT, RENDERER


def font(style, size, east='Microsoft YaHei', latin='Arial'):
    style.font.name = latin
    style.font.size = Pt(size)
    style.font.color.rgb = RGBColor(0, 0, 0)
    style.element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), east)


def create():
    destination = ROOT/CURRENT
    if destination.exists():
        raise SystemExit('Template version exists; create a new version instead of overwriting')
    doc = Document()
    section = doc.sections[0]
    section.page_width, section.page_height = Cm(21.59), Cm(27.94)
    section.top_margin = section.bottom_margin = Cm(2)
    section.left_margin, section.right_margin = Cm(2.2), Cm(2)
    section.header_distance = section.footer_distance = Cm(1)
    section.different_first_page_header_footer = True
    for name, size in [('Normal',11),('Title',28),('Subtitle',16),('Caption',9.5),
                       ('TOC Heading',18), *[(f'Heading {i}', size) for i,size in enumerate((22,17,14,12,11,11,11,11,11),1)]]:
        style = doc.styles[name]
        font(style, size)
        pf = style.paragraph_format
        pf.space_after = Pt(6)
        pf.line_spacing = 1.25
        pf.widow_control = True
        if name.startswith('Heading') or name in ('Title','Subtitle','TOC Heading'):
            pf.keep_with_next = True
            pf.space_before = Pt(14 if name.startswith('Heading') else 0)
    doc.styles['Heading 1'].paragraph_format.page_break_before = True
    doc.styles['Normal'].paragraph_format.keep_with_next = False
    for name in ('Factory Code','Factory Table','Factory Metadata','Factory Figure'):
        style = doc.styles.add_style(name, WD_STYLE_TYPE.PARAGRAPH)
        style.base_style = doc.styles['Normal']
        font(style, 9.5 if name != 'Factory Figure' else 11)
        style.paragraph_format.space_after = Pt(5)
    font(doc.styles['Factory Code'], 9.5, latin='Consolas')
    doc.styles['Factory Code'].paragraph_format.line_spacing = 1.1
    doc.styles['Factory Code'].paragraph_format.keep_together = False
    doc.styles['Factory Figure'].paragraph_format.keep_with_next = True
    doc.styles['Factory Figure'].paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER
    doc.styles['Caption'].paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER
    for i in (1,2,3):
        for prefix in ('List Bullet', 'List Number'):
            name = prefix + (f' {i}' if i > 1 else '')
            font(doc.styles[name],11)
            doc.styles[name].paragraph_format.space_after = Pt(5)
    header = section.header.paragraphs[0]
    header.text = '{{PROJECT_NAME}} 用户帮助手册'
    header.style = doc.styles['Factory Metadata']
    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    footer.add_run('第 ')
    field = OxmlElement('w:fldSimple'); field.set(qn('w:instr'), 'PAGE')
    footer._p.append(field); footer.add_run(' 页')
    p = doc.add_paragraph('用户帮助手册', 'Title')
    p.paragraph_format.space_before = Pt(90)
    doc.add_paragraph('{{PROJECT_NAME}}','Subtitle')
    doc.add_paragraph('{{CUSTOMER}}','Factory Metadata')
    doc.add_paragraph('{{PLATFORM}}','Factory Metadata')
    doc.add_paragraph('{{CONTENT_VERSION}}','Factory Metadata')
    doc.add_paragraph('本手册介绍项目所包含的平台功能、操作步骤及常见问题。请按目录查找相应章节，并结合当前项目配置使用。')
    doc.add_page_break()
    doc.add_paragraph('目录','TOC Heading')
    p = doc.add_paragraph()
    field = OxmlElement('w:fldSimple'); field.set(qn('w:instr'), 'TOC \\o "1-3" \\h \\z \\u')
    p._p.append(field)
    doc.add_paragraph('在 Word 中更新目录域，可显示章节链接与页码。','Factory Metadata')
    settings = doc.settings.element
    field_update = OxmlElement('w:updateFields'); field_update.set(qn('w:val'),'true'); settings.append(field_update)
    doc.core_properties.title = '用户帮助手册'
    doc.core_properties.author = ''
    doc.core_properties.last_modified_by = ''
    destination.mkdir(parents=True)
    target = destination/'reference.docx'
    doc.save(target)
    identity = {'id':CURRENT,'sha256':digest(target.read_bytes()),'renderer_version':RENDERER}
    manifest = {'identity':identity,'name':'中文平台用户帮助手册', 'design_version':'1.0',
                'page':'Letter portrait','body_font':'Microsoft YaHei / Arial','body_size_pt':11,
                'max_image_height_cm':12,'table_header_fill':'243B53', 'visual_qa':'not_run'}
    (destination/'manifest.json').write_bytes(canonical(manifest))
    print(json.dumps(identity))


if __name__ == '__main__':
    create()
