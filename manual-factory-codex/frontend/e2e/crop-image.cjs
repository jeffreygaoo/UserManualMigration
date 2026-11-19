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


  const original=(await api(`/projects/${pid}/docs/${chapter.id}`)).draft_content;
  const before=await api(`/projects/${pid}/assets/catalog`);
  await page.locator('.rich-document img').first().dblclick();
  await page.getByRole('button',{name:'裁切图片',exact:true}).click();
  const bounds=await page.getByTestId('image-crop-stage').boundingBox();
  await page.mouse.move(bounds.x+bounds.width*.1,bounds.y+bounds.height*.1);await page.mouse.down();await page.mouse.move(bounds.x+bounds.width*.6,bounds.y+bounds.height*.6);await page.mouse.up();
  await page.screenshot({path:path.join(input.work,'crop-selection.png')});
  await page.route('**/assets/upload',r=>r.fulfill({status:500,contentType:'application/json',body:JSON.stringify({error:{code:'TEST_FAILURE',message:'测试上传失败'}})}));
  await page.getByRole('button',{name:'保存裁切并替换',exact:true}).click();
  await page.getByText('裁切图片上传失败，请重试。',{exact:true}).waitFor();
  assert.equal((await api(`/projects/${pid}/docs/${chapter.id}`)).draft_content,original);
  assert.equal((await api(`/projects/${pid}/assets/catalog`)).length,before.length);
  await page.unroute('**/assets/upload');
  await page.getByRole('button',{name:'保存裁切并替换',exact:true}).click();
  await until(async()=>(await api(`/projects/${pid}/assets/catalog`)).length===before.length+1);
  await page.getByRole('dialog',{name:'图片放大预览'}).waitFor({state:'hidden'});
  await until(async()=>(await api(`/projects/${pid}/docs/${chapter.id}`)).draft_content!==original);
  const after=(await api(`/projects/${pid}/docs/${chapter.id}`)).draft_content;
  const originalReferences=original.match(/!\[[^\]]*\]\(([^)]+)\)/g);
  assert.ok(after.includes(originalReferences[1]));assert.ok(!after.includes(originalReferences[0]));
  assert.equal((after.match(/!\[/g)||[]).length,2);
  const assets=await api(`/projects/${pid}/assets/catalog`),cropped=assets.find(a=>!before.some(b=>b.id===a.id));
  assert.ok(cropped);assert.ok(before.every(a=>assets.some(b=>b.id===a.id)));
  await until(async()=>await page.locator('.rich-document img').evaluateAll(imgs=>imgs.length===2&&imgs.every(i=>i.complete&&i.naturalWidth>0)));
  const sizes=await page.locator('.rich-document img').evaluateAll(imgs=>imgs.map(i=>[i.naturalWidth,i.naturalHeight]));
  assert.ok(sizes[0][0]<sizes[1][0]&&sizes[0][1]<sizes[1][1]);
  steps.push('crop creates smaller image, replaces only clicked occurrence and preserves originals');
  await page.reload();await page.getByRole('button',{name:'打开 新增章节图片测试',exact:true}).click();
  await page.locator('.tree-document').filter({hasText:'项目图片说明'}).click();
  await until(async()=>await page.locator('.rich-document img').count()===2);
  assert.equal((await api(`/projects/${pid}/docs/${chapter.id}`)).draft_content,after);
  await page.locator('.rich-document img').first().dblclick();await page.getByRole('button',{name:'裁切图片',exact:true}).click();
  await page.getByRole('button',{name:'取消裁切',exact:true}).click();await page.getByRole('button',{name:'关闭图片预览',exact:true}).click();
  assert.equal((await api(`/projects/${pid}/assets/catalog`)).length,assets.length);
  steps.push('crop persists after reload; cancel does not upload');
  assert.deepEqual(errors,[]);await page.screenshot({path:path.join(input.work,'crop-result.png')});
  fs.writeFileSync(path.join(input.work,'browser-report.json'),JSON.stringify({status:'passed',steps,pageErrors:errors},null,2));console.log(JSON.stringify({status:'passed',steps}));
 }catch(e){await page.screenshot({path:path.join(input.work,'failure.png')});throw e}
 finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
