"""Static Word renderer for the original Chinese manual template, renderer v2."""
import io
import re
from urllib.parse import urlsplit

from docx.shared import Cm, Pt, RGBColor
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from lxml import html
from PIL import Image, UnidentifiedImageError

from .errors import FactoryError, diagnostic
from .overlay import resolve_resource
from .word_templates import open_template, load_template


def render_word(revision, files, target, convert, template_data=None):
    if revision.get('navigation') and revision['word_template']['renderer_version']==2:
        raise FactoryError('NAVIGATION_TEMPLATE_UNSUPPORTED','当前历史Word模板不支持目录树，请选择现行模板后重新生成')
    if revision['word_template']['renderer_version']==2:
        from .word_renderer_v2 import render_word as render_old
        return render_old(revision,files,target,convert)
    identity, _ = load_template(revision['word_template'],template_data)
    doc = open_template(identity,template_data)
    hierarchical='Factory Native TOC' in doc.styles or bool(revision.get('navigation'))
    if revision.get('navigation'):
        from .navigation import active_outline
        chapters=active_outline(revision['navigation'],revision['documents'])
    elif hierarchical and revision.get('project_kind')!='material':
        from .word_outline import outline
        chapters=outline(revision['documents'],files)
    else:chapters=revision['documents']
    # Optional trusted style markers survive "save as new version" and leave
    # all existing template bytes and their default palette unchanged.
    def shade_style(name,default):
        if name not in doc.styles:return default
        nodes=doc.styles[name].element.xpath('./w:pPr/w:shd')
        return nodes[0].get(qn('w:fill'),default) if nodes else default
    header_fill=shade_style('Factory Table Header','243B53')
    stripe_fill=shade_style('Factory Table Alternate','F3F6F9')
    header_color=doc.styles['Factory Table Header'].font.color.rgb if 'Factory Table Header' in doc.styles else None
    metadata = revision.get('word_metadata', {})
    delivery=revision.get('delivery',{})
    version_text='；'.join(label+delivery[key] for key,label in (('manual_version','手册版本：'),('release_date','发布日期：'),('platform_version','适用平台版本：')) if delivery.get(key))
    replacements = {'{{PROJECT_NAME}}':revision['project_name'],
                    '{{CUSTOMER}}':'客户：'+metadata['customer'] if metadata.get('customer') else '',
                    '{{PLATFORM}}':'平台：'+metadata['platform_name'] if metadata.get('platform_name') else '',
                    '{{CONTENT_VERSION}}':(version_text+'\n' if version_text else '')+'内容版本：'+revision['revision_id'][4:16],
                    '{{RELEASE_DATE}}':delivery.get('release_date',''), '{{MANUAL_VERSION}}':delivery.get('manual_version','')}
    for paragraph in [*doc.paragraphs, *doc.sections[0].header.paragraphs,*[p for table in doc.tables for row in table.rows for cell in row.cells for p in cell.paragraphs]]:
        for key, value in replacements.items():
            if key in paragraph.text:
                paragraph.text = paragraph.text.replace(key,value)
                if not paragraph.text and paragraph._p.getparent().tag!=qn('w:tc'):
                    paragraph._p.getparent().remove(paragraph._p)
                break
    diagnostics, index = [], []
    images = 0
    width_cm = (doc.sections[0].page_width-doc.sections[0].left_margin-doc.sections[0].right_margin)/360000
    bookmarks = {chapter['id']:'chapter_'+str(i) for i,chapter in enumerate(chapters)}
    routes = {chapter['slug'].rstrip('/') or '/':bookmarks[chapter['id']] for chapter in revision['documents']}
    by_file = {chapter['file']:bookmarks[chapter['id']] for chapter in revision['documents']}
    for paragraph in list(doc.paragraphs):
        if paragraph.text=='{{CHAPTER_NAVIGATION}}':
            for number,chapter in enumerate(revision['documents'],1):
                entry=doc.add_paragraph()
                entry.paragraph_format.space_after=Pt(2)
                entry.paragraph_format.line_spacing=1.15
                link=OxmlElement('w:hyperlink');link.set(qn('w:anchor'),bookmarks[chapter['id']])
                run=OxmlElement('w:r');value=OxmlElement('w:t');value.text=str(number)+'  '+chapter['title'];run.append(value);link.append(run);entry._p.append(link)
                paragraph._p.addprevious(entry._p)
            paragraph._p.getparent().remove(paragraph._p)
    previous_navigation=False
    previous_module=None
    for chapter_index, chapter in enumerate(chapters):
        converted = convert(chapter['body']) if not chapter.get('_directory') else {'html':'','diagnostics':[]}
        diagnostics += [dict(d,file=chapter['file']) for d in converted['diagnostics']]
        if any(d['severity']=='BLOCKER' for d in converted['diagnostics']):
            raise FactoryError('MDX_UNSUPPORTED','Unsupported MDX in '+chapter['file'])
        chapter_level=chapter.get('_word_level',1)
        heading = doc.add_heading(chapter['title'],chapter_level)
        # A navigation-only index and its first child should share the page flow.
        if previous_navigation and chapter.get('module')==previous_module:
            heading.paragraph_format.page_break_before=False
        body=chapter['body']
        remaining=re.sub(r'\[[^\]]+\]\([^)]*\)','',body)
        remaining=re.sub(r'[#\s*\-\d.、]+','',remaining)
        previous_navigation=bool(re.search(r'\[[^\]]+\]\(',body)) and len(remaining)<150 and not re.search(r'!\[|<img|```|~~~|<table',body)
        previous_module=chapter.get('module')
        start = OxmlElement('w:bookmarkStart'); start.set(qn('w:id'),str(chapter_index)); start.set(qn('w:name'),bookmarks[chapter['id']])
        end = OxmlElement('w:bookmarkEnd'); end.set(qn('w:id'),str(chapter_index))
        heading._p.insert(0,start); heading._p.append(end)
        if chapter.get('_directory'):
            previous_navigation=True
            continue
        tree = html.fragment_fromstring(converted['html'] or '<p></p>',create_parent='div')
        if hierarchical:
            children=list(tree)
            if children and re.fullmatch(r'h[1-6]',children[0].tag) and children[0].text_content().strip() in (chapter['title'].strip(),chapter.get('_article_title','').strip()):tree.remove(children[0])
            heading_levels=[int(e.tag[1]) for e in tree.iter() if isinstance(e.tag,str) and re.fullmatch(r'h[1-6]',e.tag)]
            first_level=min(heading_levels,default=1)

        def warn(code, message):
            diagnostics.append(diagnostic(code,message,file=chapter['file']))

        def text(paragraph, value, bold=False, italic=False, code=False):
            run = paragraph.add_run(value or '')
            if 'Factory Table Header' in doc.styles:
                run.bold,run.italic=True if bold else None,True if italic else None
            else:run.bold, run.italic = bold, italic
            if code:
                run.font.name = 'Consolas'; run.font.size = Pt(10)
            return run

        def hyperlink(paragraph, element):
            url = element.get('href','')
            parsed = urlsplit(url)
            link = OxmlElement('w:hyperlink')
            if parsed.scheme in ('http','https','mailto') and not parsed.username and not parsed.password:
                link.set(qn('r:id'),paragraph.part.relate_to(url, RT.HYPERLINK, is_external=True))
            elif not parsed.scheme and not parsed.netloc:
                route = parsed.path.rstrip('/') or '/'
                prefix = revision.get('base_url','/').rstrip('/')
                if prefix and route.startswith(prefix+'/'):
                    route = route[len(prefix):]
                anchor = None if parsed.fragment else routes.get(route)
                if not anchor and not parsed.fragment:
                    anchor = by_file.get(resolve_resource(chapter['file'],url))
                if anchor:
                    link.set(qn('w:anchor'),anchor)
                else:
                    warn('WORD_LINK_TEXT_ONLY','Unresolved or section-level link retained as text: '+url)
                    text(paragraph,element.text_content()); return
            else:
                warn('WORD_LINK_REJECTED','Unsupported link scheme retained as text')
                text(paragraph,element.text_content()); return
            run = OxmlElement('w:r'); prop = OxmlElement('w:rPr')
            color = OxmlElement('w:color'); color.set(qn('w:val'),'245D8C'); prop.append(color)
            underline = OxmlElement('w:u'); underline.set(qn('w:val'),'single'); prop.append(underline)
            run.append(prop); value = OxmlElement('w:t'); value.text = element.text_content(); run.append(value)
            link.append(run); paragraph._p.append(link)

        def picture(paragraph, element, available):
            nonlocal images
            key = resolve_resource(chapter['file'],element.get('src',''),revision.get('base_url','/'))
            if key not in files:
                raise FactoryError('IMAGE_MISSING','Image absent from frozen input')
            data = files[key]
            from .images import inspect_image
            try: inspect_image(data)
            except FactoryError as exc:
                raise FactoryError('IMAGE_LIMIT' if exc.code=='ASSET_LIMIT' else 'IMAGE_INVALID',str(exc)) from None
            if len(data)>20*1024*1024:
                raise FactoryError('IMAGE_LIMIT','Word image exceeds 20 MiB')
            try:
                with Image.open(io.BytesIO(data)) as image:
                    if image.width*image.height>40_000_000:
                        raise FactoryError('IMAGE_LIMIT','Word image exceeds 40 million pixels')
                    width = min(available,12*image.width/max(1,image.height),image.width/96*2.54)
                    image.load()
                    resize = max(image.size)>2400
                    if resize:
                        image.thumbnail((2400,2400))
                        warn('WORD_IMAGE_DOWNSAMPLED','Large screenshot fitted to 2400 pixels for print: '+key)
                    if resize or image.format not in ('PNG','JPEG'):
                        buffer=io.BytesIO(); image.convert('RGBA' if 'A' in image.getbands() else 'RGB').save(buffer,format='PNG'); data=buffer.getvalue()
            except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
                raise FactoryError('IMAGE_INVALID','Word image is invalid or unsafe') from None
            paragraph.add_run().add_picture(io.BytesIO(data),width=Cm(width))
            images+=1

        def inline(paragraph, element, bold=False, italic=False, code=False, available=width_cm):
            text(paragraph,element.text,bold,italic,code)
            for child in element:
                if child.tag in ('ul','ol','table'):
                    continue
                if child.tag=='img':
                    picture(paragraph,child,available)
                elif child.tag=='a':
                    hyperlink(paragraph,child)
                elif child.tag=='br':
                    paragraph.add_run().add_break()
                else:
                    inline(paragraph,child,bold or child.tag in ('b','strong'),italic or child.tag in ('i','em'),code or child.tag=='code',available)
                text(paragraph,child.tail,bold,italic,code)

        def listing(element, container, depth=0, available=width_cm):
            if depth>8:
                raise FactoryError('LIST_DEPTH_LIMIT','Word lists support up to nine levels')
            number_id = None
            if element.tag=='ol':
                try: start_value=int(element.get('start','1'))
                except ValueError: raise FactoryError('LIST_START_INVALID','Invalid list start') from None
                if not 1<=start_value<=1000000:
                    raise FactoryError('LIST_START_INVALID','Invalid list start')
                numbering=doc.part.numbering_part.element
                abstract_id=max((int(e.get(qn('w:abstractNumId'))) for e in numbering.findall(qn('w:abstractNum'))),default=0)+1
                abstract=OxmlElement('w:abstractNum'); abstract.set(qn('w:abstractNumId'),str(abstract_id))
                lvl=OxmlElement('w:lvl'); lvl.set(qn('w:ilvl'),'0')
                for tag,value in (('start',str(start_value)),('numFmt','decimal'),('lvlText','%1.'),('lvlJc','left')):
                    child=OxmlElement('w:'+tag); child.set(qn('w:val'),value); lvl.append(child)
                abstract.append(lvl); numbering.append(abstract)
                number_id=numbering.add_num(abstract_id).numId
            for item in element:
                if item.tag!='li': continue
                level=min(depth+1,3)
                style=('List Number' if element.tag=='ol' else 'List Bullet')+(f' {level}' if level>1 else '')
                p=container.add_paragraph(style=style)
                p.paragraph_format.left_indent=Cm(.55*(depth+1))
                p.paragraph_format.first_line_indent=Cm(-.2)
                if number_id is not None:
                    props=p._p.get_or_add_pPr().get_or_add_numPr()
                    props.get_or_add_ilvl().val=0; props.get_or_add_numId().val=number_id
                def continuation():
                    paragraph=container.add_paragraph()
                    paragraph.paragraph_format.left_indent=Cm(.55*(depth+1))
                    return paragraph
                def flow(node,current):
                    if node.text and node.text.strip():
                        if current is None: current=continuation()
                        text(current,node.text)
                    for child in node:
                        if child.tag in ('ul','ol'):
                            listing(child,container,depth+1,available)
                            current=None
                        elif child.tag=='table':
                            table(child,container,max(.6,available-.55*(depth+1)))
                            current=None
                        elif child.tag in ('p','div'):
                            if current is not None and current.text: current=None
                            current=flow(child,current if current is not None else continuation())
                            current=None
                        else:
                            if current is None: current=continuation()
                            if child.tag=='a': hyperlink(current,child)
                            elif child.tag=='img': picture(current,child,max(.6,available-.55*(depth+1)))
                            elif child.tag=='br': current.add_run().add_break()
                            else: inline(current,child,bold=child.tag in ('b','strong'),italic=child.tag in ('i','em'),code=child.tag=='code',available=max(.6,available-.55*(depth+1)))
                        if child.tail and child.tail.strip():
                            if current is None: current=continuation()
                            text(current,child.tail)
                    return current
                flow(item,p)

        def table(element, container, available):
            from .word_tables import table_plan
            rows,placements,count=table_plan(element)
            if not rows: return
            result=container.add_table(rows=len(rows), cols=count)
            result.alignment=WD_TABLE_ALIGNMENT.CENTER
            result.autofit=False
            # Allocate more width to narrative columns using source text lengths.
            weights=[max(6,min(45,max((len(c.text_content())/max(1,cs) for _,x,_,cs,c in placements if x==col),default=6)**.5*5)) for col in range(count)]
            widths=[available*w/sum(weights) for w in weights]
            for column,width in zip(result.columns,widths): column.width=Cm(width)
            borders=OxmlElement('w:tblBorders')
            for side in ('top','left','bottom','right','insideH','insideV'):
                border=OxmlElement('w:'+side); border.set(qn('w:val'),'single'); border.set(qn('w:sz'),'4'); border.set(qn('w:color'),'000000' if 'Factory Table Header' in doc.styles else 'D9D9D9'); borders.append(border)
            result._tbl.tblPr.append(borders)
            if any(c.tag=='th' for c in rows[0]):
                repeat=OxmlElement('w:tblHeader'); result.rows[0]._tr.get_or_add_trPr().append(repeat)
            for y,x,rs,cs,source in placements:
                cell=result.cell(y,x)
                if rs>1 or cs>1: cell=cell.merge(result.cell(y+rs-1,x+cs-1))
                cell.width=Cm(sum(widths[x:x+cs])); cell.vertical_alignment=WD_CELL_VERTICAL_ALIGNMENT.CENTER
                props=cell._tc.get_or_add_tcPr()
                shade=OxmlElement('w:shd'); shade.set(qn('w:fill'),header_fill if source.tag=='th' else (stripe_fill if y%2 else 'FFFFFF')); props.append(shade)
                margins=OxmlElement('w:tcMar')
                for side in ('top','left','bottom','right'):
                    margin=OxmlElement('w:'+side); margin.set(qn('w:w'),'100'); margin.set(qn('w:type'),'dxa'); margins.append(margin)
                props.append(margins)
                # Keep source paragraph/list structure in the cell.
                if len(source) and any(child.tag in ('p','div','ul','ol','table') for child in source):
                    blocks(source,cell,max(1,sum(widths[x:x+cs])-.4))
                    if not cell.paragraphs[0].text: cell.paragraphs[0]._p.getparent().remove(cell.paragraphs[0]._p)
                else: inline(cell.paragraphs[0],source,available=max(1,sum(widths[x:x+cs])-.4))
                for paragraph in cell.paragraphs:
                    paragraph.style=doc.styles['Factory Table']
                    if source.tag=='th':
                        for run in paragraph.runs: run.font.color.rgb=header_color if header_color is not None else RGBColor(255,255,255); run.bold=True
            container.add_paragraph()

        def blocks(parent, container=doc, available=width_cm):
            if parent.text and parent.text.strip():
                container.add_paragraph(parent.text)
            for element in parent:
                tag=element.tag
                if tag in ('div','section','blockquote'):
                    blocks(element,container,available)
                elif tag in ('ul','ol'):
                    listing(element,container,available=available)
                elif tag=='table':
                    table(element,container,available)
                elif tag=='pre':
                    lines=element.text_content().splitlines(keepends=True)
                    # Keep a short command with its introduction instead of leaving
                    # the command alone on the next page.
                    if len(lines)<=3 and container.paragraphs:
                        container.paragraphs[-1].paragraph_format.keep_with_next=True
                    groups=max(1,(len(lines)+14)//15);size,extra=divmod(len(lines),groups);offset=0
                    for group in range(groups):
                        count=size+(group<extra)
                        paragraph=container.add_paragraph(''.join(lines[offset:offset+count]).rstrip('\n'),'Factory Code')
                        paragraph.paragraph_format.keep_together=True
                        paragraph.paragraph_format.space_after=Pt(3)
                        offset+=count
                elif isinstance(tag,str) and re.fullmatch(r'h[1-6]',tag):
                    if hierarchical and element.text:
                        from .word_outline import clean_title
                        element.text=clean_title(element.text)
                    if tag=='h1' and element.text_content().strip()==chapter['title'].strip(): continue
                    level=chapter_level+1+int(tag[1])-first_level if hierarchical else max(2,int(tag[1]))
                    if level>9:raise FactoryError('WORD_OUTLINE_DEPTH','文章内部标题超过Word九级标题限制，请减少嵌套')
                    paragraph=container.add_paragraph(style='Heading '+str(level))
                    inline(paragraph,element,available=available)
                elif tag=='hr':
                    container.add_paragraph()
                else:
                    only_image=bool(element.xpath('.//img')) and not element.text_content().strip()
                    paragraph=container.add_paragraph(style='Factory Figure' if only_image else 'Normal')
                    inline(paragraph,element,available=available)
                    if only_image:
                        captions=[i.get('alt','').strip() for i in element.xpath('.//img') if i.get('alt','').strip()]
                        captions=[caption for caption in captions if not re.fullmatch(r'(?i)(?:image[\w-]*|\d+)\.(png|jpe?g|gif|webp)',caption)]
                        if revision.get('project_kind')=='material':captions=[re.sub(r'^图\s*\d+\s*','',caption) for caption in captions]
                        container.add_paragraph('图 '+str(images)+('  '+'；'.join(captions) if captions else ''),'Caption')
                if element.tail and element.tail.strip(): container.add_paragraph(element.tail)
        blocks(tree)
        if not chapter.get('_directory'):index.append({'id':chapter['id'],'sha256':chapter['sha256']})
    doc.core_properties.title=revision['project_name']+' 用户帮助手册'
    doc.core_properties.author=''; doc.core_properties.last_modified_by=''
    if hierarchical:
        from .word_fields import native_toc
        for paragraph in list(doc.paragraphs):
            if paragraph.text=='{{WORD_TOC}}':native_toc(doc,paragraph)
    doc.save(target)
    toc='static_chapter_links_no_page_numbers'
    if hierarchical:
        from .word_fields import refresh
        status=refresh(target);toc='native_multilevel_'+status
        if status!='updated':diagnostics.append(diagnostic('WORD_TOC_UPDATE_REQUIRED','目录为原生Word目录，自动排版不可用或失败；请在Word中选择更新整个目录以显示准确页码','WARNING'))
    return {'documents':index,'images':images,'diagnostics':diagnostics,'template':identity,
            'visual_qa':'not_run','toc':toc}
