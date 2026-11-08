"""Optional real-provider smoke test. Key comes from hidden input, never a file.

Run from project root with PYTHONPATH set. Uses only synthetic article content.
"""
import getpass
import json
from pathlib import Path
import tempfile

from manual_factory.ai_writing import AIWriting
from manual_factory.parser import frontmatter
from manual_factory.settings import Principal


def main():
    with tempfile.TemporaryDirectory() as work:
        ai=AIWriting(Path(work))
        actor=Principal('temporary-live-test','editor')
        key=getpass.getpass('Temporary DeepSeek test credential: ')
        try:
            ai.configure(actor,key,'deepseek-flash')
            key=None
            connected=ai.generate(actor,'',test=True)['connected']
            new_events=[]
            new=ai.generate(actor,'已知事实：用户在文章编辑页修改正文，点击保存。仅根据事实写一个简短步骤说明。',title='编辑文章',on_event=new_events.append)
            source='---\ntitle: 编辑文章\nslug: /editor\n---\n\n用户在文章编辑页修改正文，然后点击保存。\n\n![截图](/img/editor.png)\n\n<Note>保存后检查正文。</Note>\n\n```text\n示例内容\n```\n'
            rewrite_events=[]
            rewritten=ai.generate(actor,'将正文改写为清晰简洁的操作步骤。所有 MFKEEP 占位符逐个原样保留且顺序不变。',title='编辑文章',source=source,on_event=rewrite_events.append)
            assert frontmatter(source)[0]==frontmatter(rewritten['content'])[0]
            for fragment in ['![截图](/img/editor.png)','<Note>','</Note>','```text\n示例内容\n```']:
                assert fragment in rewritten['content']
            print(json.dumps(dict(connection=connected,new_article=bool(new['content']),rewrite=True,
                protected_fragments_preserved=True,model=new['model'],new_characters=len(new['content']),
                rewrite_characters=len(rewritten['content']),streaming=True,
                delta_events=sum(e['type']=='delta' for e in new_events+rewrite_events)),ensure_ascii=False))
        finally:
            ai.clear(actor)
            print('Temporary credential removed')


if __name__=='__main__': main()
