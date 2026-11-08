import unittest
from manual_factory.image_usage import image_resources,all_drafts


class ImageUsageTests(unittest.TestCase):
    def test_markdown_html_imports_and_base_paths(self):
        doc={'file':'docs/guide/a.md','body':'''![one](/help/img/a.png)
![two](../images/b.png)
![reference][shot]
[shot]: /help/img/c.png
<img src="/help/img/d.png" />
<Image src={'/help/img/e.png'} />
import picture from '@site/static/img/f.png';
<Image src={picture}/>
<Image src={require('/help/img/g.png').default}/>
```md
![example](/help/img/ignored.png)
```
<!-- <img src="/help/img/comment.png"/> -->
![remote](https://example.invalid/img.png)
'''}
        self.assertEqual(image_resources(doc,'/help/'),{'static/img/a.png','docs/images/b.png',*[f'static/img/{letter}.png' for letter in 'cdefg']})

    def test_removed_drafts_keep_latest_content_and_restore_original(self):
        original=dict(id='a',title='Original',file='docs/a.md',body='original')
        operations=[{'op':'OVERRIDE','doc_id':'a','content':'---\ntitle: Changed\n---\nnew content'}, {'op':'REMOVE','doc_id':'a'}]
        docs=all_drafts({'documents':[original]},{'operations':operations})
        self.assertEqual(docs[0]['title'],'Changed');self.assertIn('new content',docs[0]['body'])
        operations.append({'op':'RESTORE','doc_id':'a'})
        self.assertEqual(all_drafts({'documents':[original]},{'operations':operations})[0],original)
