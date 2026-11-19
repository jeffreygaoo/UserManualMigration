"""Bounded, offline extraction of untrusted materials in a disposable child process."""
import io
import hashlib
import json
from pathlib import Path
import re
import sys
import zipfile
from urllib.parse import unquote

from lxml import etree
from PIL import Image
from .errors import FactoryError
from .images import inspect_image
from .storage import read_archive, safe_relative

PARSER_VERSION = 'material-v1'
FILE_LIMIT = 20 * 1024**2
ZIP_LIMIT = 128 * 1024**2
EXPANDED_LIMIT = 200 * 1024**2
MIMES = {'.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
         '.md':'text/markdown','.txt':'text/plain','.png':'image/png','.jpg':'image/jpeg',
         '.jpeg':'image/jpeg','.webp':'image/webp'}
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'


def xml(data):
    if len(data)>10*1024**2 or b'<!DOCTYPE' in data.upper() or b'<!ENTITY' in data.upper():
        raise FactoryError('MATERIAL_XML_UNSAFE','Unsupported or oversized XML')
    root=etree.fromstring(data,etree.XMLParser(resolve_entities=False,no_network=True,load_dtd=False,huge_tree=False))
    if root.getroottree().docinfo.doctype:raise FactoryError('MATERIAL_XML_UNSAFE','Document types are not permitted')
    return root


def parse(path, extension, output):
    output=Path(output);blocks=[];images=[];image_index={};notes=[];locations={};current_locator=None;characters=0
    def note(code):
        if code not in notes:notes.append(code)
        if current_locator is not None and len(locations.setdefault(code,[]))<1000 and current_locator not in locations[code]:locations[code].append(dict(current_locator))
    def add(kind,content,locator):
        nonlocal characters
        characters+=len(json.dumps(content,ensure_ascii=False))
        if len(blocks)>=20000 or characters>5*1024**2:
            raise FactoryError('MATERIAL_CONTENT_LIMIT','Extracted content exceeds limit')
        blocks.append(dict(kind=kind,content=content,locator=locator))
    def picture(data,locator,caption=''):
        checksum=hashlib.sha256(data).hexdigest()
        if checksum in image_index:
            add('image',dict(image=image_index[checksum],caption=caption),locator);return
        try:
            info=inspect_image(data)
        except FactoryError:
            note('IMAGE_UNSUPPORTED_OR_INVALID');return
        if info['format'] not in ('PNG','JPEG','WEBP'):
            note('IMAGE_FORMAT_UNSUPPORTED');return
        if len(images)>=200:
            raise FactoryError('MATERIAL_IMAGE_LIMIT','Too many embedded images')
        image_index[checksum]=len(images)
        filename=f'image-{len(images)}';(output/filename).write_bytes(data)
        with Image.open(io.BytesIO(data)) as im:
            im.thumbnail((480,480));im.convert('RGB').save(output/(filename+'.webp'),'WEBP',quality=85)
        add('image',dict(image=len(images),caption=caption),locator)
        images.append(dict(file=filename,thumb=filename+'.webp',width=info['width'],height=info['height'],mime=info['mime'],block=len(blocks)-1,caption=caption))
    if Path(path).stat().st_size>FILE_LIMIT:
        raise FactoryError('MATERIAL_FILE_LIMIT','File exceeds 20 MiB')
    if extension in ('.png','.jpg','.jpeg','.webp'):
        data=Path(path).read_bytes();info=inspect_image(data)
        if info['mime']!=MIMES[extension]:raise FactoryError('MATERIAL_TYPE_MISMATCH','Image type does not match file extension')
        picture(data,dict(file=True))
    elif extension in ('.md','.txt'):
        data=Path(path).read_bytes()
        try:text=data.decode('utf-8-sig')
        except UnicodeDecodeError:
            try:text=data.decode('gb18030');note('TEXT_DECODED_GB18030')
            except UnicodeDecodeError:raise FactoryError('MATERIAL_ENCODING','Use UTF-8 or GB18030 text') from None
        if '\x00' in text or data.startswith((b'PK\x03\x04',b'%PDF-',b'\x89PNG',b'\xff\xd8')):raise FactoryError('MATERIAL_TYPE_MISMATCH','Binary content is not text')
        fence=None
        for n,line in enumerate(text.splitlines(),1):
            marker=re.match(r'^\s*(`{3,}|~{3,})',line)
            if marker:
                value=marker.group(1)[0];fence=None if fence==value else value
            heading=re.match(r'^(#{1,6})\s+(.+)$',line) if extension=='.md' and not fence else None
            if line.strip():add('heading' if heading else 'paragraph',dict(text=heading[2] if heading else line,level=len(heading[1]) if heading else None,code=bool(fence) or marker is not None),dict(line=n))

    elif extension=='.docx':
        files=read_archive(path,max_files=3000,max_bytes=100*1024**2)
        if any('vbaproject' in p.lower() for p in files):raise FactoryError('MATERIAL_MACRO_UNSUPPORTED','Macro documents are not supported')
        if 'word/document.xml' not in files or '[Content_Types].xml' not in files:
            raise FactoryError('MATERIAL_DOCX_INVALID','Not a DOCX document')
        document=xml(files['word/document.xml']);styles={};numbered_styles=set();rels={}
        if 'word/styles.xml' in files:
            for style in xml(files['word/styles.xml']).findall(W+'style'):
                if style.find('.//'+W+'numPr') is not None:numbered_styles.add(style.get(W+'styleId'))
                name=style.find(W+'name');outline=style.find('.//'+W+'outlineLvl')
                label=name.get(W+'val','') if name is not None else ''
                match=re.search(r'(?:heading|标题)\s*(\d)',label,re.I)
                level=int(outline.get(W+'val'))+1 if outline is not None else int(match[1]) if match else None
                if level and 1<=level<=9:styles[style.get(W+'styleId')]=level
        if 'word/_rels/document.xml.rels' in files:
            for rel in xml(files['word/_rels/document.xml.rels']):rels[rel.get('Id')]=(rel.get('Target',''),rel.get('TargetMode')=='External')
        def text_of(element):
            return ''.join((e.text or '') if e.tag==W+'t' else '\n' if e.tag in (W+'br',W+'cr') else '\t' if e.tag==W+'tab' else '' for e in element.iter())
        body=document.find(W+'body')
        if body is None:raise FactoryError('MATERIAL_DOCX_INVALID','Missing document body')
        for index,node in enumerate(body):
            locator=dict(body_index=index);current_locator=locator
            if node.tag==W+'p':
                text=text_of(node);style=node.find('./'+W+'pPr/'+W+'pStyle');outline=node.find('./'+W+'pPr/'+W+'outlineLvl')
                level=styles.get(style.get(W+'val')) if style is not None else None
                if outline is not None:level=int(outline.get(W+'val'))+1
                numbered=node.find('./'+W+'pPr/'+W+'numPr') is not None or (style is not None and style.get(W+'val') in numbered_styles)
                if text.strip():add('heading' if level and level<=9 else 'paragraph',dict(text=text,level=level,numbered=numbered),locator)
                if numbered:note('LIST_NUMBERING_NOT_RECONSTRUCTED')
            elif node.tag==W+'tbl':
                rows=[]
                for row in node.findall(W+'tr'):
                    rows.append([text_of(cell) for cell in row.findall(W+'tc')])
                add('table',dict(rows=rows),locator)
                if node.find('.//'+W+'gridSpan') is not None or node.find('.//'+W+'vMerge') is not None:note('MERGED_TABLE_FLATTENED')
                if node.find('.//'+W+'tbl') is not None:note('NESTED_TABLE_FLATTENED')
            elif node.tag!=W+'sectPr':note('DOCUMENT_STRUCTURE_UNSUPPORTED')
            for blip in node.iter(A+'blip'):
                target,external=rels.get(blip.get(R+'embed') or blip.get(R+'link'),('',True))
                if external:note('EXTERNAL_IMAGE_NOT_FETCHED');continue
                try:
                    resource=safe_relative('word/'+unquote(target))
                    if resource not in files:note('IMAGE_REFERENCE_MISSING');continue
                    caption=''
                    if index+1<len(body) and body[index+1].tag==W+'p':
                        following=text_of(body[index+1]).strip()
                        if re.match(r'^(图\s*[0-9一二三四五六七八九十]|Figure\s*\d)',following,re.I):caption=following[:1000]
                    if node.tag==W+'p' and text_of(node).strip():note('INLINE_IMAGE_TEXT_ORDER_APPROXIMATE')
                    picture(files[resource],locator,caption)
                except FactoryError:note('IMAGE_REFERENCE_UNSAFE')
        current_locator=None
        if any('header' in p or 'footer' in p or p.startswith('word/embeddings/') for p in files):note('HEADER_FOOTER_OR_EMBEDDED_OBJECT_NOT_IMPORTED')
        if any(p in files for p in ('word/footnotes.xml','word/endnotes.xml','word/comments.xml')):note('FOOTNOTE_ENDNOTE_OR_COMMENT_NOT_IMPORTED')
        tags={etree.QName(e).localname for e in document.iter() if isinstance(e.tag,str)}
        if tags & {'chart','relIds','graphicFrame','wsp'}:note('CHART_OR_SMARTART_NOT_IMPORTED')
        if 'hyperlink' in tags:note('HYPERLINK_TARGET_REQUIRES_REVIEW')
        if tags & {'anchor','pict','txbxContent','object','altChunk','fldSimple','fldChar','ins','del'}:note('FLOATING_GRAPHIC_FIELD_OR_REVISION_REQUIRES_REVIEW')
    else:raise FactoryError('MATERIAL_TYPE_UNSUPPORTED','Unsupported material file type')
    if not blocks:note('NO_CONTENT_EXTRACTED')
    return dict(blocks=blocks,images=images,diagnostics=notes,diagnostic_locations=locations)


def main():
    source,extension,destination=sys.argv[1:]
    if sys.platform!='win32':
        import resource
        resource.setrlimit(resource.RLIMIT_AS,(768*1024**2,768*1024**2))
        resource.setrlimit(resource.RLIMIT_CPU,(50,50))
    output=Path(destination)
    try:result=dict(ok=True,result=extract_zip(source,output) if extension=='.zip' else parse(source,extension,output))
    except Exception as exc:
        result=dict(ok=False,error_code=exc.code if isinstance(exc,FactoryError) else 'MATERIAL_PARSE_FAILED')
    (output/'result.json').write_text(json.dumps(result,ensure_ascii=False),encoding='utf-8')


def extract_zip(source,output):
    with zipfile.ZipFile(source) as archive:
        if any(e.compress_type not in (zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED) for e in archive.infolist()):
            raise FactoryError('ARCHIVE_INVALID','Unsupported compression method')
    files=read_archive(source,max_files=500,max_bytes=EXPANDED_LIMIT)
    if len(files)>200:raise FactoryError('MATERIAL_BATCH_LIMIT','ZIP contains more than 200 files')
    entries=[]
    for n,(relative,data) in enumerate(files.items()):
        code=None
        if Path(relative).suffix.lower() not in MIMES:code='MATERIAL_TYPE_UNSUPPORTED'
        elif len(data)>FILE_LIMIT or len(relative.split('/'))>12:code='MATERIAL_FILE_OR_PATH_LIMIT'
        entry=dict(path=relative,code=code)
        if not code:
            entry['file']=f'entry-{n}';(Path(output)/entry['file']).write_bytes(data)
        entries.append(entry)
    return entries


if __name__=='__main__':main()
