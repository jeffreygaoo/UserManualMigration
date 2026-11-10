import base64
import unittest
import zipfile
from tests import test_api
from tests.support import png
from manual_factory.worker import Worker
from manual_factory.platform_settings import validate,apply
from manual_factory.errors import FactoryError

class PlatformTests(unittest.TestCase):
    setUp=test_api.ApiTests.setUp
    tearDown=test_api.ApiTests.tearDown
    request=test_api.ApiTests.request
    def test_project_name_assets_export_restore_and_conflict(self):
        data=png('red');asset={'format':'png','data':base64.b64encode(data).decode()}
        config=self.source/'docusaurus.config.js'
        config.write_text(config.read_text().replace("title:","favicon:'favicon.ico',title:")+"\nmodule.exports.themeConfig={navbar:{logo: {src: 'img/logo.svg', srcDark: 'img/logo-dark.svg'}}};\n",encoding='utf-8')
        baseline=self.request('POST','/sources/import/local',{'display_name':'Platform fixture','directory':str(self.source)},'a',201)
        project=self.request('POST','/projects',{'name':'Platform','baseline_id':baseline['baseline_id']},status=201);url='/projects/'+project['id']
        body=dict(expected_revision=1,platform_name='客户平台',logo=asset,logo_dark=asset,favicon=asset,logo_href='')
        updated=self.request('PUT',url+'/platform-settings',body)
        self.assertEqual(updated['platform_name'],'客户平台');self.assertEqual(updated['config']['platform_settings']['logo'],asset)
        self.request('PUT',url+'/platform-settings',body,status=409)
        job=self.request('POST',url+'/exports',{'expected_revision':2,'outputs':['zip']},status=202);Worker(self.settings).run_once()
        with zipfile.ZipFile(self.service.artifact(self.alice,job['id'],'zip')) as z:
            self.assertEqual(z.read('static/img/platform-logo.png'),data)
            self.assertIn(b'img/platform-logo.png',z.read('docusaurus.config.js'))
        self.request('PUT',url+'/platform-settings',{'expected_revision':2,'platform_name':'客户平台'})
        with self.service.db.read() as con:
            _,revision,files=self.service._merge(con,self.service._project(con,project['id'],self.alice))
        self.assertNotIn('static/img/platform-logo.png',files)
        self.assertEqual(revision['word_metadata']['platform_name'],'客户平台')
    def test_svg_and_link_validation(self):
        good='<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>'
        def value(text):return {'logo':{'format':'svg','data':base64.b64encode(text.encode()).decode()}}
        validate(value(good))
        for text in ['<?xml-stylesheet href="https://example.com/style.css"?><svg/>','<svg><script/></svg>','<svg onload="alert(1)"/>','<!DOCTYPE svg><svg/>','<svg><image href="https://example.com"/></svg>']:
            with self.assertRaises(FactoryError):validate(value(text))
        for href in ['javascript:alert(1)','//example.com','https://u:p@example.com','/a\\b']:
            with self.assertRaises(FactoryError):validate({'logo_href':href})
    def test_custom_component_link(self):
        files={'config.ts':b"logo:{src:'img/logo.svg'}",'src/theme/Navbar/Logo/index.tsx':b'<a href="/">Logo</a>'}
        self.assertIsNot(apply(files,{},{}),files)
        actual=apply(files,{'platform_settings':{'logo_href':'https://platform.example/'}},{'config_file':'config.ts'})
        self.assertIn(b'href={"https://platform.example/"}',actual['src/theme/Navbar/Logo/index.tsx'])
        self.assertEqual(files['src/theme/Navbar/Logo/index.tsx'],b'<a href="/">Logo</a>')
