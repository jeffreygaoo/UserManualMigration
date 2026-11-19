"""Immutable style-template versions, normalized onto the trusted manual layout."""
import base64
import binascii
import io
import json
import re

from docx import Document
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor
from docx.enum.section import WD_ORIENT
from lxml import etree

from .database import audit, identifier, now
from .errors import FactoryError
from .storage import canonical, digest, read_archive
from .word_templates import CURRENT, ROOT, BUILTINS, SELECTABLE, current_template, load_template

STYLES = ['Normal','Title','Subtitle',*[f'Heading {i}' for i in range(1,7)],
          'Caption','Factory Table','Factory Code','Factory Metadata']
MAX_UPLOAD = 2*1024**2


def describe(data):
    doc=Document(io.BytesIO(data));section=doc.sections[0]
    styles={}
    for name in STYLES:
        if name not in doc.styles: continue
        s=doc.styles[name];fonts=s.element.find('w:rPr/w:rFonts',s.element.nsmap)
        styles[name]=dict(font=fonts.get(qn('w:eastAsia'),'宋体') if fonts is not None else '宋体',
            latin_font=s.font.name or 'Arial',size=s.font.size.pt if s.font.size else 11,
            bold=bool(s.font.bold),color=str(s.font.color.rgb) if s.font.color.rgb else '202A35',
            space_after=s.paragraph_format.space_after.pt if s.paragraph_format.space_after else 0,
            line_spacing=float(s.paragraph_format.line_spacing) if isinstance(s.paragraph_format.line_spacing,float) else 1.5)
    return dict(page=dict(width=round(section.page_width.cm,2),height=round(section.page_height.cm,2),
        top=round(section.top_margin.cm,2),bottom=round(section.bottom_margin.cm,2),
        left=round(section.left_margin.cm,2),right=round(section.right_margin.cm,2)),styles=styles)


def validate_settings(settings):
    page=settings['page']
    if page['width']-page['left']-page['right']<10 or page['height']-page['top']-page['bottom']<12:
        raise FactoryError('WORD_TEMPLATE_INVALID','Margins leave too little space for manual content')
    if set(settings['styles'])!=set(STYLES):
        raise FactoryError('WORD_TEMPLATE_INVALID','All supported manual styles are required')


def build(settings,base_data=None):
    validate_settings(settings)
    base=base_data if base_data is not None else load_template()[1];doc=Document(io.BytesIO(base))
    if 'Factory Native TOC' not in doc.styles:doc=Document(io.BytesIO(load_template()[1]))
    page=settings['page']
    for section in doc.sections:
        section.orientation=WD_ORIENT.LANDSCAPE if page['width']>page['height'] else WD_ORIENT.PORTRAIT
        section.page_width=Cm(page['width']);section.page_height=Cm(page['height'])
        for key in ('top','bottom','left','right'):setattr(section,key+'_margin',Cm(page[key]))
    from docx.enum.text import WD_TAB_ALIGNMENT,WD_TAB_LEADER
    for level in range(1,4):
        style=doc.styles['TOC '+str(level)]
        style.paragraph_format.tab_stops.clear_all()
        style.paragraph_format.tab_stops.add_tab_stop(Cm(page['width']-page['left']-page['right']),WD_TAB_ALIGNMENT.RIGHT,WD_TAB_LEADER.DOTS)
    for name,values in settings['styles'].items():
        style=doc.styles[name];style.font.name=values['latin_font'];style.font.size=Pt(values['size'])
        style.font.bold=values['bold'];style.font.color.rgb=RGBColor.from_string(values['color'])
        fonts=style.element.get_or_add_rPr().get_or_add_rFonts()
        for key in ('asciiTheme','hAnsiTheme','eastAsiaTheme','cstheme','csTheme'):fonts.attrib.pop(qn('w:'+key),None)
        for key in ('ascii','hAnsi','cs'):fonts.set(qn('w:'+key),values['latin_font'])
        fonts.set(qn('w:eastAsia'),values['font'])
        style.paragraph_format.space_after=Pt(values['space_after']);style.paragraph_format.line_spacing=values['line_spacing']
    # Lists, figures and TOC should inherit the selected body face, not old direct fonts.
    body=settings['styles']['Normal']
    for name in ('List Bullet','List Bullet 2','List Bullet 3','List Number','List Number 2','List Number 3','Factory Figure','TOC Heading'):
        style=doc.styles[name];style.font.name=body['latin_font']
        fonts=style.element.get_or_add_rPr().get_or_add_rFonts()
        for key in list(fonts.attrib):fonts.attrib.pop(key)
        for key in ('ascii','hAnsi','cs'):fonts.set(qn('w:'+key),body['latin_font'])
        fonts.set(qn('w:eastAsia'),body['font'])
        if name!='TOC Heading':style.font.size=Pt(body['size']);style.paragraph_format.line_spacing=body['line_spacing']
    stream=io.BytesIO();doc.save(stream);return stream.getvalue()


def import_settings(encoded):
    try:data=base64.b64decode(encoded,validate=True)
    except (ValueError,binascii.Error):raise FactoryError('WORD_TEMPLATE_INVALID','Invalid Word upload') from None
    if len(data)>MAX_UPLOAD:raise FactoryError('WORD_TEMPLATE_LIMIT','Word upload must be at most 2 MiB')
    parts=read_archive(io.BytesIO(data),max_files=512,max_bytes=20*1024**2)
    if not {'[Content_Types].xml','word/document.xml','word/styles.xml','_rels/.rels'}<=parts.keys():
        raise FactoryError('WORD_TEMPLATE_INVALID','Upload a valid DOCX style reference')
    parser=etree.XMLParser(resolve_entities=False,no_network=True,load_dtd=False)
    for key,value in parts.items():
        if re.search(r'(?:vba|activex|embeddings|afchunk)',key,re.I):
            raise FactoryError('WORD_TEMPLATE_INVALID','Macros and embedded objects are not accepted')
        if not key.endswith(('.xml','.rels')):continue
        if b'<!DOCTYPE' in value or b'<!ENTITY' in value:raise FactoryError('WORD_TEMPLATE_INVALID','XML entities are not accepted')
        try:root=etree.fromstring(value,parser)
        except etree.XMLSyntaxError:raise FactoryError('WORD_TEMPLATE_INVALID','Invalid Word XML') from None
        if b'macroEnabled' in value or b'vbaProject' in value or b'altChunk' in value:
            raise FactoryError('WORD_TEMPLATE_INVALID','Active Word content is not accepted')
        for element in root.iter():
            if element.tag.endswith('}Relationship') and element.get('TargetMode')=='External' and not element.get('Type','').endswith('/hyperlink'):
                raise FactoryError('WORD_TEMPLATE_INVALID','External template or image references are not accepted')
            if element.tag.endswith('}instrText') and re.search(r'\b(DDE|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE|DATABASE|LINK)\b',element.text or '',re.I):
                raise FactoryError('WORD_TEMPLATE_INVALID','Active Word fields are not accepted')
    try:incoming=describe(data)
    except Exception:raise FactoryError('WORD_TEMPLATE_INVALID','Cannot read the Word style reference') from None
    # Missing styles inherit trusted defaults. No source OOXML, text, headers or relationships survive.
    defaults=describe(load_template()[1])
    defaults['page']=incoming['page'];defaults['styles'].update(incoming['styles'])
    return defaults


class TemplateManager:
    def __init__(self,service):self.service=service;self.db=service.db

    def resolve(self,template_id,con=None):
        if re.fullmatch(r'manual-zh-v[1-9][0-9]*',template_id):return load_template(load_template_id(template_id))
        if not re.fullmatch(r'wt_[0-9a-f]{32}',template_id):raise FactoryError('WORD_TEMPLATE_INVALID','Invalid template identifier')
        if con is None:
            with self.db.read() as connection:return self.resolve(template_id,connection)
        row=con.execute('SELECT * FROM word_template_versions WHERE id=?',(template_id,)).fetchone()
        if not row:raise FactoryError('NOT_FOUND','Word template version not found')
        identity=dict(id=row['id'],sha256=row['sha256'],renderer_version=3)
        return load_template(identity,row['blob'])

    def list(self,actor):
        result=[]
        # Only the current built-in is selectable; frozen editions stay on disk.
        for template_id,name in BUILTINS:
            identity,data=self.resolve(template_id)
            result.append(dict(id=identity['id'],identity=identity,name=name,family='builtin' if template_id==CURRENT else 'builtin-operation',version=1,
                builtin=True,active=True,settings=describe(data),parent_id=None,created_at=None))
        with self.db.read() as con:
            for row in con.execute('SELECT * FROM word_template_versions WHERE id NOT IN (SELECT template_id FROM word_template_deletions) ORDER BY created_at,id'):
                item={k:row[k] for k in ('id','family','version','name','parent_id','created_at','created_by','active')}
                item.update(builtin=False,active=bool(row['active']),settings=json.loads(row['settings']),identity=dict(id=row['id'],sha256=row['sha256'],renderer_version=3))
                result.append(item)
            projects=[dict(r) for r in con.execute("SELECT id,name,config FROM projects WHERE status!='deleted'")]
            for item in result:
                linked=[dict(id=p['id'],name=p['name']) for p in projects if json.loads(p['config']).get('word_template',{}).get('id')==item['id']]
                item['usage_count']=len(linked);item['projects']=linked if actor.role=='admin' else []
        return dict(templates=result,default_id=CURRENT,can_manage=actor.role=='admin')

    def selectable(self,template_id,con):
        if template_id.startswith('manual-') and template_id not in SELECTABLE:raise FactoryError('WORD_TEMPLATE_ARCHIVED','历史内置模板不可供新选择，请使用当前内置用户手册')
        if con.execute('SELECT 1 FROM word_template_deletions WHERE template_id=?',(template_id,)).fetchone():raise FactoryError('WORD_TEMPLATE_DELETED','模板已删除，历史交付仍保留')

    def visible(self,template_id):
        with self.db.read() as con:
            if con.execute('SELECT 1 FROM word_template_deletions WHERE template_id=?',(template_id,)).fetchone():raise FactoryError('NOT_FOUND','Template removed from management; archived deliveries retained')

    def deletion_preview(self,actor,template_id,scope='version',con=None):
        self.service.require_role(actor,'admin')
        if scope not in ('version','family'):raise FactoryError('INPUT_INVALID','Unknown deletion scope')
        if con is None:
            with self.db.read(snapshot=True) as db:return self.deletion_preview(actor,template_id,scope,db)
        if template_id.startswith('manual-'):raise FactoryError('WORD_TEMPLATE_INVALID','内置模板不能删除')
        row=con.execute('SELECT * FROM word_template_versions WHERE id=?',(template_id,)).fetchone()
        if not row:raise FactoryError('NOT_FOUND','Template not found')
        self.selectable(template_id,con)
        rows=list(con.execute('SELECT id,name,version FROM word_template_versions WHERE family=? AND id NOT IN (SELECT template_id FROM word_template_deletions)',(row['family'],))) if scope=='family' else [row]
        ids=sorted(r['id'] for r in rows)
        projects=[dict(id=r['id'],name=r['name']) for r in con.execute("SELECT id,name,config FROM projects WHERE status!='deleted'") if json.loads(r['config']).get('word_template',{}).get('id') in ids]
        confirmation=row['name']
        token=digest(canonical(dict(ids=ids,projects=projects,scope=scope,confirmation=confirmation)))
        return dict(template_id=template_id,scope=scope,version_count=len(ids),projects=projects,can_delete=not projects,confirmation=confirmation,plan_token=token,ids=ids,history_preserved=True)

    def delete(self,actor,template_id,values):
        with self.db.transaction() as con:
            plan=self.deletion_preview(actor,template_id,values['scope'],con)
            if values['plan_token']!=plan['plan_token']:raise FactoryError('DELETE_CHANGED','模板或项目引用已变化，请重新确认')
            if values['confirmation'].strip()!=plan['confirmation'].strip():raise FactoryError('DELETE_CONFIRMATION','请输入模板名称确认删除')
            if not plan['can_delete']:raise FactoryError('WORD_TEMPLATE_IN_USE','仍有项目使用此模板，请先切换关联项目的模板')
            for tid in plan['ids']:
                con.execute('INSERT INTO word_template_deletions VALUES(?,?,?)',(tid,actor.id,now()))
                con.execute('UPDATE word_template_versions SET active=0 WHERE id=?',(tid,))
                audit(con,actor.id,None,'word_template.delete',tid)
        return dict(deleted=True,deleted_count=len(plan['ids']),history_preserved=True)

    def create(self,actor,values):
        self.service.require_role(actor,'admin')
        if values.get('parent_id'):
            with self.db.read() as con:self.selectable(values['parent_id'],con)
        settings=values['settings']
        if values.get('data_base64'):
            if settings is not None:raise FactoryError('WORD_TEMPLATE_INVALID','Choose upload or edited settings')
            settings=import_settings(values['data_base64'])
            # Validate extracted styles exactly like browser input.
            from .schemas import WordSettings
            try:settings=WordSettings.model_validate(settings).model_dump()
            except ValueError:raise FactoryError('WORD_TEMPLATE_INVALID','Uploaded page or styles are outside supported ranges') from None
        if settings is None:raise FactoryError('WORD_TEMPLATE_INVALID','Provide styles or a Word reference')
        from .service import check_secret
        check_secret([values['name'],settings])
        with self.service.capacity.reserve(16*1024**2):
            data=build(settings,self.resolve(values['parent_id'])[1] if values.get('parent_id') else None)
            with self.db.transaction() as con:
                parent=values.get('parent_id');family=identifier('wf');version=1
                if parent:
                    self.selectable(parent,con)
                    if parent.startswith('manual-') and parent not in SELECTABLE:
                        raise FactoryError('WORD_TEMPLATE_ARCHIVED','This historical built-in template is no longer selectable')
                    self.resolve(parent,con)
                    previous=con.execute('SELECT family FROM word_template_versions WHERE id=?',(parent,)).fetchone()
                    if previous:
                        family=previous['family'];version=con.execute('SELECT MAX(version)+1 FROM word_template_versions WHERE family=?',(family,)).fetchone()[0]
                template_id=identifier('wt')
                con.execute('INSERT INTO word_template_versions(id,family,version,name,parent_id,settings,blob,sha256,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
                    (template_id,family,version,values['name'],parent,canonical(settings).decode(),data,digest(data),actor.id,now()))
                audit(con,actor.id,None,'word_template.create',template_id)
        return next(t for t in self.list(actor)['templates'] if t['id']==template_id)

    def availability(self,actor,template_id,active):
        self.service.require_role(actor,'admin')
        with self.db.transaction() as con:
            self.selectable(template_id,con)
            self.resolve(template_id,con)
            if template_id.startswith('manual-'):raise FactoryError('WORD_TEMPLATE_INVALID','Built-in templates are retained')
            con.execute('UPDATE word_template_versions SET active=? WHERE id=?',(int(active),template_id))
            audit(con,actor.id,None,'word_template.activate' if active else 'word_template.archive',template_id)
        return {'active':active}

    def sample(self,actor,template_id):
        self.visible(template_id)
        from pathlib import Path
        import tempfile
        from PIL import Image,ImageDraw
        from .word_renderer import render_word
        identity,data=self.resolve(template_id)
        image=Image.new('RGB',(840,180),'#F1F5F7');draw=ImageDraw.Draw(image)
        for index,label in enumerate(('PROJECT','MANUAL','EXPORT')):
            x=30+index*270;draw.rounded_rectangle((x,35,x+230,145),radius=12,fill='#DDEAE6',outline='#46745A',width=2)
            draw.text((x+75,85),label,fill='#20352A')
        stream=io.BytesIO();image.save(stream,format='PNG')
        chapters=[dict(id='sample1',title='开始使用',slug='/start',file='docs/start.md',module='guide',body='first'),
                  dict(id='sample2',title='常见问题',slug='/faq',file='docs/faq.md',module='faq',body='second')]
        sample_files={'static/img/template-sample.png':stream.getvalue()}
        if 'Factory Native TOC' in Document(io.BytesIO(data)).styles:
            chapters[0]['file']='docs/guide/index.md';chapters[1]['file']='docs/guide/advanced/faq.md'
            sample_files.update({'docs/guide/_category_.json':canonical({'label':'开始使用'}),'docs/guide/advanced/_category_.json':canonical({'label':'进阶操作'})})
        for chapter in chapters:chapter['sha256']=digest(chapter['body'].encode())
        html={'first':'<h2>准备工作</h2><p>打开项目手册，确认平台名称与适用版本。本样例展示正文、标题、列表、表格、代码和截图样式。</p><h3>编辑与保存</h3><ol><li>选择需要编辑的文章。</li><li>修改正文，检查图片及链接。</li><li>保存后生成交付文件。</li></ol><table><thead><tr><th>内容</th><th>说明</th></tr></thead><tbody><tr><td>项目名称</td><td>用于识别本次交付手册</td></tr><tr><td>手册版本</td><td>保存本次发布的版本信息</td></tr></tbody></table><pre><code>project: manual-demo\nversion: 1.0</code></pre><p><img src="/img/template-sample.png" alt="手册制作流程" /></p>',
              'second':'<h2>如何修改模板</h2><p>在模板管理中调整样式，保存为新版本，再为项目选择该版本。已有交付文件保持原样。</p><h3>检查字体与页面</h3><p>请在生成的样例中核对中文字体、标题层级、页面边距和图片尺寸。</p>'}
        revision=dict(word_template=identity,project_name='项目手册模板样例',revision_id='rev_'+'0'*32,
            word_metadata={'platform_name':'示例平台','customer':'示例项目'},delivery={'manual_version':'1.0'},documents=chapters)
        with self.service.capacity.reserve(32*1024**2):
            work=self.service.settings.storage/'work';work.mkdir(exist_ok=True)
            with tempfile.TemporaryDirectory(dir=work,prefix='template-sample-') as tmp:
                target=Path(tmp)/'sample.docx'
                render_word(revision,sample_files,target,lambda body:{'html':html[body],'diagnostics':[]},data)
                return target.read_bytes()


def load_template_id(template_id):
    try:return json.loads((ROOT/template_id/'manifest.json').read_text(encoding='utf-8'))['identity']
    except (OSError,ValueError,KeyError):raise FactoryError('WORD_TEMPLATE_MISSING','Built-in template is unavailable') from None
