"""Native TOC cache and isolated optional LibreOffice field refresh."""
import os,shutil,subprocess,tempfile,uuid
from zipfile import BadZipFile
from pathlib import Path
from docx.enum.style import WD_STYLE_TYPE
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt


def field_run(paragraph,kind,instruction=None,text=None):
    run=OxmlElement('w:r')
    if kind=='instruction':
        node=OxmlElement('w:instrText');node.set(qn('xml:space'),'preserve');node.text=instruction
    elif kind=='text':node=OxmlElement('w:t');node.text=text
    else:
        node=OxmlElement('w:fldChar');node.set(qn('w:fldCharType'),kind)
        if kind=='begin':node.set(qn('w:dirty'),'true')
    run.append(node);paragraph._p.append(run)


def native_toc(doc,marker,*,max_level=3):
    counters=[0]*9
    entries=[]
    styles = doc.styles
    default_style = styles.default(WD_STYLE_TYPE.PARAGRAPH)
    heading_levels = {f'Heading {level}': level for level in range(1, 10)}
    default_level = heading_levels.get(default_style.name) if default_style is not None else None
    levels_by_id = {}
    for style in styles:
        level = heading_levels.get(style.name) if style.type == WD_STYLE_TYPE.PARAGRAPH else default_level
        levels_by_id.setdefault(style.style_id, level)
    for i,p in enumerate(doc.paragraphs):
        level = levels_by_id.get(p._p.style, default_level)
        if level is None:continue
        counters[level-1]+=1;counters[level:]=[0]*(9-level)
        if level>max_level:continue
        marks=p._p.xpath('./w:bookmarkStart')
        anchor=marks[0].get(qn('w:name')) if marks else 'toc_heading_'+str(i)
        if not marks:
            begin=OxmlElement('w:bookmarkStart');begin.set(qn('w:id'),str(100000+i));begin.set(qn('w:name'),anchor)
            end=OxmlElement('w:bookmarkEnd');end.set(qn('w:id'),str(100000+i));p._p.insert(1 if p._p.pPr is not None else 0,begin);p._p.append(end)
        entries.append((p.text,anchor,level,'.'.join(str(n) for n in counters[:level])))
    first=doc.add_paragraph();marker._p.addprevious(first._p)
    field_run(first,'begin');field_run(first,'instruction',f' TOC \\o "1-{max_level}" \\h \\z \\u ');field_run(first,'separate')
    toc_style_ids = {}
    for title,anchor,level,number in entries:
        if level not in toc_style_ids:
            style_name = 'TOC ' + str(level)
            if style_name not in styles:
                style = styles.add_style(style_name, WD_STYLE_TYPE.PARAGRAPH)
                base_toc = styles['TOC 3'] if 'TOC 3' in styles else styles['Normal']
                style.base_style = base_toc
                if level > 3:
                    base_indent = base_toc.paragraph_format.left_indent
                    base_emu = int(base_indent) if base_indent is not None else int(Pt(48))
                    style.paragraph_format.left_indent = base_emu + int(Pt(14)) * (level - 3)
            toc_style_ids[level] = styles.get_style_id(style_name, WD_STYLE_TYPE.PARAGRAPH)
        p = doc.add_paragraph()
        p._p.style = toc_style_ids[level]
        marker._p.addprevious(p._p)
        link=OxmlElement('w:hyperlink');link.set(qn('w:anchor'),anchor)
        run=OxmlElement('w:r');t=OxmlElement('w:t');t.text=number+'  '+title;run.append(t);link.append(run);p._p.append(link)
        p.add_run('\t');field_run(p,'begin');field_run(p,'instruction',' PAGEREF '+anchor+' \\h ');field_run(p,'separate');field_run(p,'text',text='更新目录');field_run(p,'end')
    end=doc.add_paragraph();marker._p.addprevious(end._p);field_run(end,'end');marker._p.getparent().remove(marker._p)


def refresh(target):
    soffice=shutil.which('soffice') or shutil.which('libreoffice')
    if not soffice and os.name=='nt':
        candidate=Path(os.environ.get('PROGRAMFILES','C:/Program Files'))/'LibreOffice/program/soffice.com'
        if candidate.is_file():soffice=str(candidate)
    if not soffice:return 'unavailable'
    python=Path(soffice).parent/'python.exe' if os.name=='nt' else Path('/usr/bin/python3')
    if not python.is_file():return 'unavailable'
    try:
        check=subprocess.run([str(python),'-c','import uno'],capture_output=True,timeout=10,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        if check.returncode:return 'unavailable'
        with tempfile.TemporaryDirectory(prefix='manual-fields-',ignore_cleanup_errors=True) as temp:
            temp=Path(temp);output=temp/'updated.docx';pipe='manual_'+uuid.uuid4().hex
            cmd=[soffice,'-env:UserInstallation='+(temp/'profile').resolve().as_uri(),'--headless','--norestore','--nodefault','--nofirststartwizard','--accept=pipe,name='+pipe+';urp;StarOffice.ServiceManager']
            proc=subprocess.Popen(cmd,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),start_new_session=os.name!='nt')
            try:
                run=subprocess.run([str(python),str(Path(__file__).with_name('word_fields_uno.py')),pipe,str(Path(target).resolve()),str(output.resolve())],capture_output=True,timeout=180,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
                if run.returncode or not output.is_file():return 'failed'
                from zipfile import ZipFile
                with ZipFile(output) as z:
                    if b'TOC ' not in z.read('word/document.xml'):return 'failed'
                Path(target).write_bytes(output.read_bytes());return 'updated'
            finally:
                try:proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    if os.name=='nt':subprocess.run(['taskkill','/PID',str(proc.pid),'/T','/F'],capture_output=True,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
                    else:
                        import signal
                        try:os.killpg(proc.pid,signal.SIGTERM)
                        except ProcessLookupError:pass
                    proc.wait(timeout=10)
    except (OSError,subprocess.SubprocessError,ValueError,BadZipFile):return 'failed'
