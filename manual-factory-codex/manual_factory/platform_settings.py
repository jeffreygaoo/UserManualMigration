"""Project-local platform assets. Imported configuration is never executed."""
import base64
import io
import json
import re
from urllib.parse import urlsplit
from PIL import Image
from lxml import etree
from .errors import FactoryError

def validate(value):
    value=dict(value)
    name=value.get('platform_name','')
    if len(name)>200 or any(ord(c)<32 for c in name):raise FactoryError('INPUT_INVALID','Invalid platform name')
    href=value.get('logo_href','')
    if href:
        url=urlsplit(href)
        if any(c in href for c in '\r\n\\') or not ((href.startswith('/') and not href.startswith('//')) or (url.scheme=='https' and url.hostname and not url.username and not url.password)):
            raise FactoryError('INPUT_INVALID','Use a root-relative or HTTPS logo link')
    for key in ('logo','logo_dark','favicon'):
        item=value.get(key)
        if not item:continue
        try:
            data=base64.b64decode(item['data'],validate=True)
            if not data or len(data)>1024*1024:raise ValueError()
            if item['format']=='svg':
                if b'<!' in data or b'<?xml-stylesheet' in data.lower():raise ValueError()
                tree=etree.fromstring(data,etree.XMLParser(resolve_entities=False,no_network=True))
                allowed={'svg','g','path','rect','circle','ellipse','line','polyline','polygon','title','desc','defs','linearGradient','radialGradient','stop','clipPath','text','tspan'}
                if etree.QName(tree).localname!='svg':raise ValueError()
                for node in tree.iter():
                    if etree.QName(node).localname not in allowed:raise ValueError()
                    for attr,text in node.attrib.items():
                        if etree.QName(attr).localname.lower().startswith('on') or etree.QName(attr).localname in ('href','style') or re.search(r'url\s*\(|javascript:|data:',text,re.I):raise ValueError()
            else:
                with Image.open(io.BytesIO(data)) as image:
                    if image.format!= {'png':'PNG','ico':'ICO'}[item['format']] or image.width*image.height>16000000:raise ValueError()
                    image.verify()
        except Exception:raise FactoryError('INPUT_INVALID','Use a valid PNG, ICO or static SVG without scripts, external references or styles') from None
    return value

def apply(files,config,baseline):
    settings=config.get('platform_settings')
    if not settings:return dict(files)
    files=dict(files);changes={}
    key=baseline['config_file'];text=files[key].decode('utf-8')
    logo_block=re.search(r'\blogo\s*:\s*\{([^{}]*)\}',text,re.S)
    for key,original in [('logo','img/logo.svg'),('logo_dark','img/logo-dark.svg'),('favicon','favicon.ico')]:
        item=settings.get(key)
        if not item:continue
        field={'logo':'src','logo_dark':'srcDark','favicon':'favicon'}[key]
        match=re.search(r'\b'+field+r'\s*:\s*(["\'])([^"\']+)\1',text if key=='favicon' else logo_block[1] if logo_block else '')
        if not match:raise FactoryError('INPUT_INVALID','Static '+field+' configuration is required for this manual')
        original=match[2]
        destination='img/platform-'+key+'.'+item['format']
        files['static/'+destination]=base64.b64decode(item['data'])
        changes[original]=destination
    key=baseline['config_file']
    for old,new in changes.items():
        text=re.sub(r'(["\'])'+re.escape(old)+r'\1',lambda m:json.dumps(new),text)
        if old=='favicon.ico':text=text.replace('/help/favicon.ico',baseline.get('base_url','/').rstrip('/')+'/'+new)
    files[key]=text.encode('utf-8')
    href=settings.get('logo_href')
    if href:
        component='src/theme/Navbar/Logo/index.tsx'
        if component in files:
            source=files[component].decode('utf-8')
            source,count=re.subn(r'href=["\']/["\']',lambda m:'href={'+json.dumps(href)+'}',source)
            if not count:raise FactoryError('INPUT_INVALID','Custom logo component is not supported for link replacement')
            files[component]=source.encode('utf-8')
        else:
            text=files[key].decode('utf-8')
            def link(m):
                body=m[1]
                if re.search(r'\bhref\s*:',body):
                    body,count=re.subn(r'\bhref\s*:\s*(["\'])[^"\']*\1',lambda n:'href:'+json.dumps(href),body,count=1)
                    if not count:raise FactoryError('INPUT_INVALID','Dynamic logo link is not supported')
                    return 'logo:{'+body+'}'
                return 'logo:{href:'+json.dumps(href)+','+body+'}'
            text,count=re.subn(r'\blogo\s*:\s*\{([^{}]*)\}',link,text,count=1,flags=re.S)
            if not count:raise FactoryError('INPUT_INVALID','Logo configuration not found')
            files[key]=text.encode('utf-8')
    return files
