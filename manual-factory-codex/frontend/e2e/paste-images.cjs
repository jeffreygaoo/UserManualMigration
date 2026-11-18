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
  async function paste(size){await editor.evaluate((el,{base64,size})=>{const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));const data=new DataTransfer();data.items.add(new File([size?new Uint8Array(size):bytes],'clipboard.png',{type:'image/png'}));el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));},{base64:fs.readFileSync(input.replacement).toString('base64'),size});}

  await editor.click();await page.keyboard.press('Control+End');await page.keyboard.press('Enter');await page.keyboard.type('第一张图之前');await page.keyboard.press('Enter');
  await paste();
  await until(async()=>{const d=await api(`/projects/${pid}/docs/${chapter.id}`);return (d.draft_content.match(/!\[/g)||[]).length===1});
  await until(async()=>await page.locator('.rich-document img').evaluateAll(imgs=>imgs.length===1&&imgs.every(img=>img.complete&&img.naturalWidth>0&&img.src.startsWith('blob:'))));
  let content=(await api(`/projects/${pid}/docs/${chapter.id}`)).draft_content;
  assert.ok(content.includes('](/img/projects/'));assert.ok(!content.includes('](/help/img/projects/'));
  assert.ok(content.includes('第一张图之前'));assert.ok(content.indexOf('第一张图之前')<content.indexOf('!['));steps.push('upload at cursor, automatic Markdown reference, blob preview and autosave');
  await editor.click();await page.keyboard.press('Control+End');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await page.keyboard.type('第二张图之前');await page.keyboard.press('Enter');
  await paste();
  await until(async()=>{const d=await api(`/projects/${pid}/docs/${chapter.id}`);return (d.draft_content.match(/!\[/g)||[]).length===2});

  const before=await api(`/projects/${pid}/assets/catalog`);
  await page.reload();await page.getByRole('button',{name:'打开 新增章节图片测试',exact:true}).click();
  await page.locator('.tree-document').filter({hasText:'项目图片说明'}).click();
  await until(async()=>await page.locator('.rich-document img').count()===2);
  steps.push('pasted images survive refresh');
  await editor.click();await page.keyboard.press('Control+a');await page.keyboard.press('Backspace');
  await until(async()=>!(await api(`/projects/${pid}/docs/${chapter.id}`)).draft_content.includes('!['));
  assert.equal((await api(`/projects/${pid}/assets/catalog`)).length,before.length);
  steps.push('deleting image references preserves project resources');
  await page.route('**/assets/upload',r=>r.fulfill({status:500,contentType:'application/json',body:JSON.stringify({error:{code:'TEST_FAILURE',message:'测试上传失败'}})}));
  await paste();await page.getByText('图片未能插入，请检查上传提示后重新粘贴。',{exact:true}).waitFor();
  assert.equal(await page.locator('.rich-document img').count(),0);
  await page.unroute('**/assets/upload');
  await paste(10*1024*1024+1);await page.getByText('请粘贴 PNG、JPEG、GIF 或 WebP 图片，每张不超过 10 MiB。',{exact:true}).waitFor();
  await editor.click();
  await editor.evaluate(el=>{const data=new DataTransfer();data.setData('text/plain','普通粘贴文字');el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));});
  await until(async()=>(await api(`/projects/${pid}/docs/${chapter.id}`)).draft_content.includes('普通粘贴文字'));
  steps.push('upload failure and oversize do not insert; normal text paste works');
  assert.deepEqual(errors,[]);await page.screenshot({path:path.join(input.work,'paste-images.png')});
  fs.writeFileSync(path.join(input.work,'browser-report.json'),JSON.stringify({status:'passed',steps,pageErrors:errors},null,2));console.log(JSON.stringify({status:'passed',steps}));
 }catch(e){await page.screenshot({path:path.join(input.work,'failure.png')});throw e}
 finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
