const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.FACTORY_PLAYWRIGHT_MODULE);
const input=JSON.parse(fs.readFileSync(0,'utf8')),steps=[];
async function api(route,method='GET',body){const r=await fetch(input.url+'/api/v1'+route,{method,headers:{Authorization:'Bearer '+input.token,'Content-Type':'application/json','X-Requested-With':'ManualFactory'},body:body===undefined?undefined:JSON.stringify(body)});assert.ok(r.ok,await r.clone().text());return r.json();}
async function until(fn){const end=Date.now()+25000;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,150));}throw Error('Timed out waiting for navigation');}
(async()=>{
 const browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1600,height:1050}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 try{
  const source=await api('/sources/import/local','POST',{display_name:'Navigation fixture',directory:input.source});
  const project=await api('/projects','POST',{name:'章节移动测试',baseline_id:source.baseline_id}),root='/projects/'+project.id;
  await page.goto(input.url);await page.getByLabel('用户名',{exact:true}).fill('browser-admin');await page.getByLabel('登录密码',{exact:true}).fill(input.password);await page.getByRole('button',{name:'进入工作空间'}).click();
  await page.getByRole('button',{name:'打开 章节移动测试',exact:true}).click();await page.getByRole('heading',{name:'Getting started',exact:true}).waitFor();
  let nodes=(await api(root+'/navigation')).nodes;const start=nodes.find(n=>n.slug==='/start'),billing=nodes.find(n=>n.slug==='/billing');
  const original=await api(root+'/docs/'+start.doc_id);
  await page.getByTestId('rich-editor').click();await page.keyboard.press('Control+End');await page.keyboard.press('Enter');await page.keyboard.type('Before moving saved text');
  await page.getByRole('button',{name:'移动到…',exact:true}).click();await page.getByLabel('目标父级',{exact:true}).selectOption(billing.id);await page.getByRole('button',{name:'预览移动',exact:true}).click();await page.getByRole('button',{name:'确认移动',exact:true}).click();
  await until(async()=>(await api(root+'/navigation')).nodes.find(n=>n.id===start.id).parent_id===billing.id);
  const moved=await api(root+'/docs/'+start.doc_id);assert.ok(moved.draft_content.includes('Before moving saved text'));assert.equal(moved.draft_content.match(/slug:.*/)[0],original.draft_content.match(/slug:.*/)[0]);
  assert.ok(await page.getByRole('heading',{name:'Getting started',exact:true}).isVisible());steps.push('unsaved text saved before moving; article stays open and route unchanged');
  await page.getByRole('button',{name:'新增章节',exact:true}).click();await page.getByLabel('新章节标题',{exact:true}).fill('下级文章');await page.getByLabel('所属模块',{exact:true}).selectOption('guide');await page.getByLabel('上级章节或目录',{exact:true}).selectOption(start.id);await page.getByRole('button',{name:'创建章节并编辑',exact:true}).click();
  await page.getByRole('heading',{name:'下级文章',exact:true}).waitFor();nodes=(await api(root+'/navigation')).nodes;const child=nodes.find(n=>n.title==='下级文章');assert.equal(child.parent_id,start.id);assert.equal(child.depth,3);
  await page.locator('.tree-document').filter({hasText:'Getting started'}).click();await page.getByRole('heading',{name:'Getting started',exact:true}).waitFor();
  await page.getByRole('button',{name:'移动到…',exact:true}).click();assert.equal(await page.getByLabel('目标父级',{exact:true}).locator(`option[value="${child.id}"]`).count(),0);assert.equal(await page.getByLabel('目标父级',{exact:true}).locator(`option[value="${start.id}"]`).count(),0);await page.getByRole('button',{name:'关闭对话框',exact:true}).click();
  await page.getByRole('button',{name:'移出交付范围',exact:true}).click();await until(async()=>(await api(root+'/navigation')).nodes.find(n=>n.id===child.id).state==='removed');
  await page.getByRole('button',{name:'恢复标准章节',exact:true}).click();await until(async()=>(await api(root+'/navigation')).nodes.find(n=>n.id===child.id).state!=='removed');
  assert.ok((await api(root+'/docs/'+start.doc_id)).draft_content.includes('Before moving saved text'));steps.push('nested creation, cycle targets hidden, subtree remove/restore preserves edited text');
  await page.reload();await page.getByRole('button',{name:'打开 章节移动测试',exact:true}).click();await page.locator('.tree-document').filter({hasText:'下级文章'}).click();await page.getByRole('heading',{name:'下级文章',exact:true}).waitFor();
  await page.getByRole('button',{name:'上移',exact:true}).click();await page.getByRole('button',{name:'模块范围',exact:true}).click();await page.getByLabel('包含 Billing',{exact:true}).waitFor();await page.screenshot({path:path.join(input.work,'scope.png')});await page.getByRole('button',{name:'关闭对话框',exact:true}).click();steps.push('navigation survives refresh and scope uses logical hierarchy');
  await page.getByRole('button',{name:'移动到…',exact:true}).click();await page.getByLabel('目标父级',{exact:true}).selectOption('');await page.getByRole('button',{name:'预览移动',exact:true}).click();
  const current=await api(root);await api(root+'/ops','POST',{expected_revision:current.edit_version,operations:[{op:'OVERRIDE',doc_id:billing.doc_id,content:'Updated elsewhere'}]});
  await page.getByRole('button',{name:'确认移动',exact:true}).click();await page.getByText('其他操作已更新项目。你的修改仍保留，请先重新载入服务器版本，再决定如何合并。',{exact:true}).waitFor();assert.equal((await api(root+'/navigation')).nodes.find(n=>n.id===child.id).parent_id,start.id);await page.getByRole('button',{name:'关闭对话框',exact:true}).click();steps.push('concurrent revision rejects movement without changing parent');
  await api(root+'/members','POST',{actor_id:'browser-viewer',access:'read'});
  const viewer=await browser.newPage();await viewer.goto(input.url);await viewer.getByLabel('用户名',{exact:true}).fill('browser-viewer');await viewer.getByLabel('登录密码',{exact:true}).fill(input.viewerPassword);await viewer.getByRole('button',{name:'进入工作空间'}).click();await viewer.getByRole('button',{name:'打开 章节移动测试',exact:true}).click();await viewer.getByRole('button',{name:'移动到…',exact:true}).waitFor();assert.ok(await viewer.getByRole('button',{name:'移动到…',exact:true}).isDisabled());await viewer.close();steps.push('read-only member cannot move');
  await page.screenshot({path:path.join(input.work,'navigation.png')});assert.deepEqual(errors,[]);fs.writeFileSync(path.join(input.work,'browser-report.json'),JSON.stringify({status:'passed',steps,pageErrors:errors},null,2));console.log(JSON.stringify({status:'passed',steps}));
 }catch(e){await page.screenshot({path:path.join(input.work,'failure.png')});throw e;}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
