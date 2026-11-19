// Browser integration with deterministic model responses; provider protocol tested separately.
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const {chromium}=require(process.env.FACTORY_PLAYWRIGHT_MODULE);const x=JSON.parse(fs.readFileSync(0,'utf8'));
(async()=>{const b=await chromium.launch();const p=await b.newPage();const errors=[],steps=[];p.on('pageerror',e=>errors.push(e.message));
const api=async(u,m='GET',v)=>{const r=await fetch(x.url+'/api/v1'+u,{method:m,headers:{Authorization:'Bearer '+x.token,'Content-Type':'application/json'},body:v?JSON.stringify(v):undefined});assert.ok(r.ok,await r.clone().text());return r.json()};
try{
 const baseline=await api('/sources/import/local','POST',{display_name:'AI fixture',directory:x.source});const project=await api('/projects','POST',{name:'AI写作测试',baseline_id:baseline.baseline_id});const pid=project.id;
 await p.goto(x.url);await p.getByLabel('用户名',{exact:true}).fill('browser-admin');await p.getByLabel('登录密码',{exact:true}).fill(x.password);await p.getByRole('button',{name:'进入工作空间'}).click();await p.getByRole('button',{name:'打开 AI写作测试',exact:true}).click();await p.getByRole('heading',{name:'Getting started',exact:true}).waitFor();
 assert.ok(await p.getByRole('button',{name:'AI 新增文章',exact:true}).isDisabled());assert.ok(await p.getByRole('button',{name:'AI 改写文章',exact:true}).isDisabled());steps.push('AI writing disabled without a credential');

 const shared=await api('/ai/connections','POST',{name:'Browser fixture',provider:'custom',base_url:'https://93.184.216.34/v1',api_key:'browser-shared-fixture-not-a-real-key',models:['deepseek-flash'],default_model:'deepseek-flash',enabled:true});await api(`/projects/${pid}/ai/preference`,'PUT',{connection_id:shared.id,model:'deepseek-flash',expected_version:0});
 await p.reload();await p.getByRole('button',{name:'打开 AI写作测试',exact:true}).click();await p.getByRole('heading',{name:'Getting started',exact:true}).waitFor();let d;


 await p.getByRole('button',{name:'AI 新增文章',exact:true}).click();d=p.getByRole('dialog',{name:'AI 新增文章',exact:true});
 await d.getByLabel('上传参考截图').setInputFiles(x.replacement);
 await d.getByRole('button',{name:'放大参考截图1',exact:true}).waitFor();
 await d.getByRole('button',{name:'放大参考截图1',exact:true}).click();
 const preview=p.getByRole('dialog',{name:'参考截图预览',exact:true});await preview.waitFor();
 await preview.getByRole('img',{name:'参考截图原图',exact:true}).evaluate(img=>img.decode());await preview.getByRole('button',{name:'关闭对话框',exact:true}).click();
 let ids=[];await p.route('**/api/v1/projects/*/ai/stream',async route=>{const body=route.request().postDataJSON();ids=body.screenshot_ids;assert.equal(ids.length,1);await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({type:'complete',result:{content:'# 截图说明\n\n候选正文。',expected_revision:1,doc_id:null,model:'vision-test'}})+'\n\n'});});
 await d.getByLabel('文章标题',{exact:true}).fill('截图说明');await d.getByLabel('写作要求',{exact:true}).fill('根据截图编写说明。');await d.getByRole('button',{name:'生成候选文章',exact:true}).click();await d.getByLabel('候选内容',{exact:true}).waitFor();assert.equal(ids.length,1);
 await d.getByRole('button',{name:'重新生成',exact:true}).click();await d.getByLabel('候选内容',{exact:true}).waitFor();assert.equal(ids.length,1);
 await d.getByRole('button',{name:'保存候选草稿',exact:true}).click();await d.getByText('候选草稿已保存，可关闭窗口或刷新后继续。',{exact:true}).waitFor();
 await d.getByRole('button',{name:'关闭对话框',exact:true}).click();
 await p.getByRole('button',{name:'AI 新增文章',exact:true}).click();d=p.getByRole('dialog',{name:'AI 新增文章',exact:true});
 assert.equal(await d.getByRole('button',{name:'放大参考截图1',exact:true}).count(),0);
 assert.equal((await api(`/projects/${pid}/ai/screenshots`)).length,1);
 await d.locator('.ai-drafts summary').click();await d.getByRole('button',{name:'载入草稿',exact:true}).first().click();
 await d.getByRole('button',{name:'放大参考截图1',exact:true}).waitFor();
 await d.getByRole('button',{name:'移除参考截图1',exact:true}).click();await d.getByRole('button',{name:'放大参考截图1',exact:true}).waitFor({state:'detached'});
 assert.equal((await api(`/projects/${pid}/ai/screenshots`)).length,0);assert.equal((await api(`/projects/${pid}`)).edit_version,1);
 await p.screenshot({path:path.join(x.work,'ai-screenshots.png')});assert.deepEqual(errors,[]);console.log(JSON.stringify({status:'passed',steps:['upload','full preview','generation IDs','remove','project unchanged'],pageErrors:errors}));
}catch(e){await p.screenshot({path:path.join(x.work,'failure.png')});throw e;}finally{await (async()=>{const catalog=await api('/ai/connections');for(let service of catalog.services){if(service.enabled){await api('/ai/connections/'+service.id+'/availability','PUT',{expected_version:service.version,enabled:false});service.version++;}await api('/ai/connections/'+service.id,'DELETE',{expected_version:service.version,confirmation:service.name});}})().catch(()=>{});await b.close();}})().catch(e=>{console.error(e);process.exit(1)});
