const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require(process.env.FACTORY_PLAYWRIGHT_MODULE);
const input=JSON.parse(fs.readFileSync(0,'utf8')),steps=[];
async function api(route,method='GET',body){const r=await fetch(input.url+'/api/v1'+route,{method,headers:{Authorization:'Bearer '+input.token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});assert.ok(r.ok,await r.clone().text());return r.json()}
async function until(fn){const end=Date.now()+20000;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,120))}throw Error('Timed out waiting for saved image content')}
(async()=>{
 const browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1600,height:1050}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 try{
  const imported=await api('/sources/import/local','POST',{display_name:'Image fixture',directory:input.source});
  await page.goto(input.url);await page.getByLabel('用户名',{exact:true}).fill('browser-admin');await page.getByLabel('登录密码',{exact:true}).fill(input.password);await page.getByRole('button',{name:'进入工作空间'}).click();
  await page.getByRole('button',{name:'新建项目手册'}).click();await page.getByLabel('项目名称',{exact:true}).fill('新增章节图片测试');await page.getByLabel('标准基线',{exact:true}).selectOption(imported.baseline_id);await page.getByRole('button',{name:'创建并开始编辑'}).click();
  await page.getByRole('heading',{name:'Getting started',exact:true}).waitFor();
  await page.getByRole('button',{name:'新增章节',exact:true}).click();await page.getByLabel('新章节标题',{exact:true}).fill('项目图片说明');await page.getByLabel('所属模块',{exact:true}).selectOption('guide');await page.getByRole('button',{name:'创建章节并编辑'}).click();await page.getByRole('heading',{name:'项目图片说明',exact:true}).waitFor();
  const project=(await api('/projects'))[0],pid=project.id;
  const chapter=(await api(`/projects/${pid}/tree`)).modules.flatMap(m=>m.documents).find(d=>d.title==='项目图片说明');
  const editor=page.getByTestId('rich-editor');
  await editor.click();await page.keyboard.press('Control+End');await page.keyboard.press('Enter');await page.keyboard.type('第一张图之前');await page.keyboard.press('Enter');
  await page.getByLabel('上传并插入图片',{exact:true}).setInputFiles(input.replacement);
  await until(async()=>{const d=await api(`/projects/${pid}/docs/${chapter.id}`);return (d.draft_content.match(/!\[/g)||[]).length===1});
  await until(async()=>await page.locator('.rich-document img').evaluateAll(imgs=>imgs.length===1&&imgs.every(img=>img.complete&&img.naturalWidth>0&&img.src.startsWith('blob:'))));
  let content=(await api(`/projects/${pid}/docs/${chapter.id}`)).draft_content;
  assert.ok(content.includes('](/img/projects/'));assert.ok(!content.includes('](/help/img/projects/'));
  assert.ok(content.includes('第一张图之前'));assert.ok(content.indexOf('第一张图之前')<content.indexOf('!['));steps.push('upload at cursor, automatic Markdown reference, blob preview and autosave');
  await editor.click();await page.keyboard.press('Control+End');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await page.keyboard.type('第二张图之前');await page.keyboard.press('Enter');
  await page.getByLabel('上传并插入图片',{exact:true}).setInputFiles(input.replacement);
  await until(async()=>{const d=await api(`/projects/${pid}/docs/${chapter.id}`);return (d.draft_content.match(/!\[/g)||[]).length===2});
  const catalog=await api(`/projects/${pid}/assets/catalog`),uploaded=catalog.filter(a=>a.is_project_asset);
  assert.equal(uploaded.length,2);assert.notEqual(uploaded[0].resource,uploaded[1].resource);assert.ok(uploaded.every(a=>a.resource.startsWith(`static/img/projects/${pid}/`)));steps.push('repeated upload uses unique project paths');
  await page.getByRole('button',{name:'图片资源',exact:true}).click();await page.getByText('项目上传图片',{exact:true}).first().waitFor();assert.equal(await page.getByRole('button',{name:'恢复标准',exact:true}).count(),0);await page.screenshot({path:path.join(input.work,'uploaded-assets.png')});await page.getByRole('button',{name:'关闭对话框',exact:true}).click();steps.push('image catalog distinguishes project uploads from standard images');
  await page.reload();await page.getByLabel('用户名',{exact:true}).fill('browser-admin');await page.getByLabel('登录密码',{exact:true}).fill(input.password);await page.getByRole('button',{name:'进入工作空间'}).click();await page.getByRole('button',{name:'打开 新增章节图片测试',exact:true}).click();await page.getByRole('heading',{name:'Getting started',exact:true}).waitFor();await page.locator('.tree-document').filter({hasText:'项目图片说明'}).click();
  await until(async()=>await page.locator('.rich-document img').evaluateAll(imgs=>imgs.length===2&&imgs.every(img=>img.complete&&img.naturalWidth>0)));
  await page.getByRole('button',{name:'项目预览',exact:true}).click();await until(async()=>await page.locator('.preview-document img').evaluateAll(imgs=>imgs.length===2&&imgs.every(img=>img.complete&&img.naturalWidth>0)));await page.screenshot({path:path.join(input.work,'chapter-image-preview.png')});steps.push('saved image references and preview survive reload');
  const baseline=await api('/baselines/'+imported.baseline_id),complex=baseline.documents.find(d=>d.slug==='/complex'),current=await api('/projects/'+pid);
  await api(`/projects/${pid}/scope`,'PUT',{expected_revision:current.edit_version,excluded_document_ids:[complex.id]});
  const version=(await api('/projects/'+pid)).edit_version,job=await api(`/projects/${pid}/exports`,'POST',{expected_revision:version,outputs:['zip','docx']});
  await until(async()=>{const j=await api('/exports/'+job.id);if(['failed','partial_success'].includes(j.state))throw Error(JSON.stringify(j));return j.state==='succeeded'});
  for(const kind of ['zip','docx']){const r=await fetch(input.url+`/api/v1/exports/${job.id}/artifacts/${kind}`,{headers:{Authorization:'Bearer '+input.token}});assert.ok(r.ok);fs.writeFileSync(path.join(input.work,'manual.'+kind),Buffer.from(await r.arrayBuffer()))}
  steps.push('independent worker exports ZIP and Word with uploaded chapter images');assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(input.work,'browser-report.json'),JSON.stringify({status:'passed',steps,pageErrors:errors,uploadedResources:uploaded.map(a=>a.resource)},null,2));console.log(JSON.stringify({status:'passed',steps}));
 }catch(e){await page.screenshot({path:path.join(input.work,'failure.png')});throw e}
 finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
