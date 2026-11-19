const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const {chromium}=require(process.env.FACTORY_PLAYWRIGHT_MODULE);
const x=JSON.parse(fs.readFileSync(0,'utf8'));
(async()=>{
 const browser=await chromium.launch(),page=await browser.newPage({viewport:{width:1600,height:1000}});
 page.setDefaultTimeout(60000);
 const measurements=[],requests=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{window.longTasks=[];new PerformanceObserver(list=>window.longTasks.push(...list.getEntries().map(e=>({start:e.startTime,duration:e.duration})))).observe({type:'longtask',buffered:true});});
 const api=async(route,method='GET',body)=>{const r=await fetch(x.url+'/api/v1'+route,{method,headers:{Authorization:'Bearer '+x.token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});assert.ok(r.ok,await r.clone().text());return r.json()};
 page.on('requestfinished',request=>{if(!request.url().includes('/api/v1/'))return;const t=request.timing();requests.push({path:new URL(request.url()).pathname,method:request.method(),elapsedMs:t.responseEnd,ttfbMs:t.responseStart-t.requestStart});});
 const paint=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 const measure=async(name,action)=>{const start=performance.now(),index=requests.length;await action();await paint();measurements.push({name,ms:performance.now()-start,requestCount:requests.length-index});fs.writeFileSync(path.join(x.work,'progress.json'),JSON.stringify(measurements));};
 try{
  const baseline=await api('/sources/import/local','POST',{display_name:'Thousand fixture',directory:x.source});
  const project=await api('/projects','POST',{name:'千节点性能测试',baseline_id:baseline.baseline_id});
  const root='/projects/'+project.id;
  await page.goto(x.url);await page.getByLabel('用户名',{exact:true}).fill('browser-admin');await page.getByLabel('登录密码',{exact:true}).fill(x.password);await page.getByRole('button',{name:'进入工作空间'}).click();
  await measure('first open',async()=>{await page.getByRole('button',{name:'打开 千节点性能测试',exact:true}).click();await page.getByTestId('rich-editor').waitFor();await page.locator('[aria-label="手册章节目录"] [data-total-rows]').waitFor();});
  const before=await api(root+'/navigation');assert.ok(before.nodes.filter(n=>n.kind==='article').length>=1000);
  const nav=page.locator('[aria-label="手册章节目录"]');assert.ok(await nav.locator('.navigation-flat-row').count()<100,'large tree must render a bounded window');
  for(let i=0;i<Number(process.env.MF_PERF_ROUNDS||5);i++){
   await measure('collapse',async()=>{await nav.getByRole('button',{name:'收起m00',exact:true}).click();});
   await measure('expand',async()=>{await nav.getByRole('button',{name:'展开m00',exact:true}).click();});
   await measure('search',async()=>{await page.getByLabel('搜索章节',{exact:true}).fill('Article-09-09-09');await nav.getByText('Article-09-09-09',{exact:true}).waitFor();});
   await measure('clear search',async()=>{await page.getByLabel('搜索章节',{exact:true}).fill('');await nav.getByText('Article-00-00-00',{exact:true}).waitFor();});
  }
  await measure('scroll',async()=>{await page.locator('.tree-scroll').evaluate(e=>e.scrollTop=e.scrollHeight);await nav.getByText('Article-09-09-09',{exact:true}).waitFor();});
  await nav.getByText('Article-09-09-09',{exact:true}).click();await page.getByRole('heading',{name:'Article-09-09-09',exact:true}).waitFor();
  await page.getByTestId('rich-editor').click();await page.keyboard.press('Control+End');await page.keyboard.insertText('performance-unsaved-marker');
  await page.locator('.tree-scroll').evaluate(e=>e.scrollTop=0);await nav.getByRole('button',{name:'收起m00',exact:true}).click();
  await measure('same-parent drag',async()=>{
   const from=nav.locator('.navigation-group').filter({hasText:/^m00$/}),to=nav.locator('.navigation-group').filter({hasText:/^m01$/});
   const response=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/navigation/move'));
   await from.evaluate(async (source,target)=>{const dt=new DataTransfer();source.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));const rect=target.getBoundingClientRect();target.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt,clientY:rect.bottom-1}));await new Promise(r=>requestAnimationFrame(r));target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt,clientY:target.getBoundingClientRect().bottom-1}));},await to.elementHandle());
   assert.ok((await response).ok());await page.waitForFunction(()=>!document.querySelector('[aria-label="管理目录"]').disabled);const moved=await api(root+'/navigation');const a=moved.nodes.find(n=>n.kind==='group'&&n.title==='m00'&&n.parent_id===null),b=moved.nodes.find(n=>n.kind==='group'&&n.title==='m01'&&n.parent_id===null);assert.ok(a.position>b.position,'drag must actually change order');
  });
  await measure('open manager',async()=>{await page.getByLabel('管理目录',{exact:true}).click();await page.getByRole('dialog').locator('.manage-tree .tree-document').last().waitFor();});
  const dialog=page.getByRole('dialog'),group=dialog.locator('.manage-tree .tree-document').filter({hasText:/^m00$/});
  const initialOrder=await api(root+'/navigation');const groupIndex=initialOrder.nodes.findIndex(n=>n.kind==='group'&&n.title==='m00');await dialog.locator('.manage-tree').evaluate((e,index)=>e.scrollTop=index*40,groupIndex);await group.click();
  for(let i=0;i<Number(process.env.MF_PERF_MOVE_ROUNDS||3);i++){
   for(const label of ['下移','上移'])await measure(label,async()=>{const response=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/navigation/move'));await dialog.getByRole('button',{name:label,exact:true}).click();assert.ok((await response).ok());await dialog.getByRole('button',{name:label,exact:true}).waitFor();await page.waitForFunction(()=>!document.querySelector('[aria-label="关闭对话框"]').disabled);});
  }
  await dialog.getByRole('button',{name:'移动到…',exact:true}).click();await dialog.getByLabel('目标父级',{exact:true}).selectOption({label:'m01'});
  await measure('move preview',async()=>{await dialog.getByRole('button',{name:'预览移动'}).click();await dialog.getByText(/移动前：/).waitFor();});
  await measure('cross parent move',async()=>{await dialog.getByRole('button',{name:'确认移动'}).click();await dialog.getByRole('button',{name:'确认移动'}).waitFor({state:'hidden'});await page.waitForFunction(()=>!document.querySelector('[aria-label="关闭对话框"]').disabled);});
  const after=await api(root+'/navigation');assert.equal(after.nodes.length,before.nodes.length);
  for(const old of before.nodes.filter(n=>n.kind==='article')){const fresh=after.nodes.find(n=>n.id===old.id);assert.equal(fresh.slug,old.slug);assert.equal(fresh.file,old.file);}
  await dialog.getByRole('button',{name:'关闭对话框'}).click();
  await page.getByRole('heading',{name:'Article-09-09-09',exact:true}).waitFor();assert.ok((await page.getByTestId('rich-editor').innerText()).includes('performance-unsaved-marker'));
  const lastDoc=before.nodes.find(n=>n.title==='Article-09-09-09');assert.ok((await api(root+'/docs/'+lastDoc.doc_id)).draft_content.includes('performance-unsaved-marker'));
  assert.deepEqual(errors,[]);
  await measure('warm reopen',async()=>{await page.getByRole('button',{name:'全部项目',exact:true}).click();await page.getByRole('button',{name:'打开 千节点性能测试',exact:true}).click();await page.getByTestId('rich-editor').waitFor();});
  const resources=await page.evaluate(()=>performance.getEntriesByType('resource').filter(e=>e.name.includes('/api/v1/')).map(e=>({path:new URL(e.name).pathname,duration:e.duration,transferSize:e.transferSize,encodedBodySize:e.encodedBodySize})));
  const result={resources,status:'passed',articles:before.nodes.filter(n=>n.kind==='article').length,nodes:before.nodes.length,measurements,requests,longTasks:await page.evaluate(()=>window.longTasks),pageErrors:errors};
  fs.writeFileSync(path.join(x.work,'performance-report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({status:result.status,articles:result.articles,nodes:result.nodes,measurements,longTaskCount:result.longTasks.length}));
 }catch(e){fs.writeFileSync(path.join(x.work,'partial-report.json'),JSON.stringify({measurements,requests,error:String(e)},null,2));await page.screenshot({path:path.join(x.work,'failure.png')});throw e;}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
