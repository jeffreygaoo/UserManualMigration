"""Private, project-scoped temporary visual references; never manual assets."""
import time,io
from PIL import Image
from .database import identifier
from .images import inspect_image
from .errors import FactoryError

class AIScreenshots:
    def __init__(self,service):self.service=service;self.db=service.db
    def _access(self,con,actor,pid):
        project=self.service._project(con,pid,actor,True)
        if project['status']=='archived':raise FactoryError('PROJECT_ARCHIVED','Project archived')
    def list(self,actor,pid):
        with self.db.read() as con:
            self._access(con,actor,pid)
            return [dict(r) for r in con.execute('SELECT id,mime,width,height,length(blob) AS bytes,expires FROM ai_screenshots WHERE project_id=? AND actor=? AND expires>? ORDER BY created,id',(pid,actor.id,time.time()))]
    def upload(self,actor,pid,data):
        with self.db.read() as con:self._access(con,actor,pid)
        if not data or len(data)>10*1024**2:raise FactoryError('AI_SCREENSHOT_LIMIT','单张截图须大于0且不超过10 MB')
        info=inspect_image(data,max_bytes=10*1024**2)
        if info['format'] not in ('PNG','JPEG','WEBP'):raise FactoryError('ASSET_INVALID','截图支持PNG、JPEG和WebP')
        with Image.open(io.BytesIO(data)) as image:
            width,height=image.size;image.thumbnail((320,320));output=io.BytesIO();image.convert('RGBA').save(output,format='WEBP',lossless=True)
        sid=identifier('shot');created=time.time();expires=created+86400
        with self.service.capacity.reserve(len(data)*2+1024**2):
            with self.db.transaction() as con:
                self._access(con,actor,pid)
                con.execute('DELETE FROM ai_screenshots WHERE expires<=?',(created,))
                count,total=con.execute('SELECT COUNT(*),COALESCE(SUM(length(blob)),0) FROM ai_screenshots WHERE project_id=? AND actor=?',(pid,actor.id)).fetchone()
                if count>=100 or total+len(data)>100*1024**2:raise FactoryError('AI_SCREENSHOT_LIMIT','本项目临时截图存储已满（100张或100 MB），请移除不用的截图或等待24小时过期')
                con.execute('INSERT INTO ai_screenshots VALUES(?,?,?,?,?,?,?,?,?,?)',(sid,pid,actor.id,info['mime'],data,output.getvalue(),width,height,created,expires))
        return dict(id=sid,mime=info['mime'],width=width,height=height,bytes=len(data),expires=expires)
    def content(self,actor,pid,sid,thumbnail=True):
        with self.db.read() as con:
            self._access(con,actor,pid)
            r=con.execute('SELECT * FROM ai_screenshots WHERE id=? AND project_id=? AND actor=? AND expires>?',(sid,pid,actor.id,time.time())).fetchone()
            if not r:raise FactoryError('NOT_FOUND','截图不存在、已移除或已过期，请重新上传')
            return (r['thumb'],'image/webp') if thumbnail else (r['blob'],r['mime'])
    def delete(self,actor,pid,sid):
        with self.db.transaction() as con:
            self._access(con,actor,pid)
            con.execute('DELETE FROM ai_screenshots WHERE id=? AND project_id=? AND actor=?',(sid,pid,actor.id))
        return {'deleted':True}
    def load(self,actor,pid,ids):
        if len(ids)>10 or len(set(ids))!=len(ids):raise FactoryError('AI_SCREENSHOT_LIMIT','最多选择10张不同截图')
        return [self.content(actor,pid,sid,False) for sid in ids]
    def cleanup(self):
        with self.db.transaction() as con:
            con.execute("DELETE FROM ai_screenshots WHERE expires<=? OR project_id IN (SELECT id FROM projects WHERE status='deleted')",(time.time(),))
