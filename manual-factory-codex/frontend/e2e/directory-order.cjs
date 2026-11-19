const fs=require('fs'),path=require('path'),assert=require('assert/strict');const{chromium}=require(process.env.FACTORY_PLAYWRIGHT_MODULE);const x=JSON.parse(fs.readFileSync(0,'utf8'));
(async()=>{const b=await chromium.launch();const p=await b.newPage({viewport:{width:1600,height:1050}});const errors=[],checks=[];p.on('pageerror',e=>errors.push(e.message));p.on('dialog',d=>d.accept());try{
const api=async(u,m='GET',v)=>{const r=await fetch(x.url+'/api/v1'+u,{method:m,headers:{Authorization:'Bearer '+x.token,'Content-Type':'application/json'},body:v?JSON.stringify(v):undefined});assert.ok(r.ok,await r.clone().text());return r.json()};
const revision=async()=>(await api('/projects/'+x.projectId)).edit_version;
const baseline=await api('/sources/import/local','POST',{display_name:'DirectoryOrder',directory:x.source});const project=await api('/projects','POST',{name:'目录排序测试',baseline_id:baseline.baseline_id});x.projectId=project.id;
await p.goto(x.url);await p.getByLabel('用户名',{exact:true}).fill('browser-admin');await p.getByLabel('登录密码',{exact:true}).fill(x.password);await p.getByRole('button',{name:'进入工作空间'}).click();await p.getByRole('button',{name:'打开 目录排序测试',exact:true}).click();await p.getByRole('heading',{name:'Getting started',exact:true}).waitFor();
const dialog=p.getByRole('dialog');
// Guide is the fixture's only real group; the Billing folder has no group node
// because its single intro article (price.md, titled Billing) carries the label.
const groupByName=(scope,name)=>scope.locator('.tree-document').filter({has:p.locator('svg.lucide-folder')}).filter({hasText:name});
const articleByName=(scope,name)=>scope.locator('.tree-document').filter({has:p.locator('svg.lucide-file-text')}).filter({hasText:name});
// 1. Opening the manager with unsaved body flushes first; the complete view lists the directory beside articles.
await p.getByTestId('rich-editor').fill('目录排序前未保存的正文内容。');
await p.getByLabel('管理目录').click();await dialog.waitFor();
assert.ok((await groupByName(dialog,'Guide').count())>=1&&(await articleByName(dialog,'Billing').count())>=1);checks.push('manager lists the pure directory beside articles');
assert.equal(await revision(),2);checks.push('unsaved body is flushed before the manager opens');
// 2. Guide is first: up disabled, down moves it after the Billing article; a repeat click is refused client-side.
await groupByName(dialog,'Guide').first().click();
assert.match(await dialog.locator('.manage-counts').innerText(),/下级目录\s*0/);checks.push('selected directory shows derived subtree counts');
assert.ok(await dialog.getByRole('button',{name:'上移'}).isDisabled());
await p.route('**/navigation/move',async route=>{await new Promise(r=>setTimeout(r,700));await route.continue();});
await dialog.getByRole('button',{name:'下移'}).click();
let locked=false;for(let i=0;i<20;i++){if(await dialog.getByRole('button',{name:'关闭对话框'}).isDisabled()){locked=true;break;}await p.waitForTimeout(50);}
assert.ok(locked);checks.push('dialog close is locked while a move request is in flight');
for(let i=0;i<30;i++){if(await revision()===3)break;await p.waitForTimeout(100);}
await p.unroute('**/navigation/move');await p.waitForTimeout(400);
assert.equal(await revision(),3);checks.push('directory down-move bumps exactly one revision');
assert.ok(await dialog.getByRole('button',{name:'下移'}).isDisabled());assert.equal(await revision(),3);checks.push('repeat move on the last directory is refused without a new revision');
// 3. Closing returns to the open article; the workbench tree follows the new order.
await dialog.getByRole('button',{name:'关闭对话框'}).click();
await p.getByRole('heading',{name:'Getting started',exact:true}).waitFor();
const treeData=await api('/projects/'+project.id+'/tree');
assert.deepEqual(treeData.navigation.filter(n=>n.depth===1).map(n=>n.title),['Billing','Guide']);checks.push('workbench tree follows the moved order');
const content=(await api('/projects/'+project.id+'/docs/'+treeData.navigation.find(n=>n.slug==='/start').doc_id)).draft_content;
assert.ok((content||'').includes('目录排序前未保存的正文内容'));checks.push('closing returns to the same article with the flushed body');
// 4. Same-parent drag reorders in the workbench; cross-parent drag is refused with guidance.
const nav=p.locator('[aria-label="手册章节目录"]');
const drag=async(source,target)=>{const s=await source.elementHandle(),t=await target.elementHandle();await p.evaluate(([s,t])=>{const dt=new DataTransfer();s.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:dt}));t.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt,clientY:t.getBoundingClientRect().top+1}));t.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));},[s,t]);};
const guideRow=nav.locator('.tree-document.navigation-group').filter({hasText:'Guide'}).first();
const priceRow=articleByName(nav,'Billing').first();
const startRow=nav.locator('.tree-document').filter({hasText:'Getting started'}).first();
await drag(guideRow,priceRow);await p.waitForTimeout(500);
assert.equal(await revision(),4);assert.equal(await p.locator('.error-box[role="alert"]').count(),0);checks.push('same-parent drag reorders the directory');
await drag(priceRow,startRow);await p.waitForTimeout(500);
assert.ok((await p.getByText('跨父级拖动已取消').count())>=1);assert.equal(await revision(),4);checks.push('cross-parent drag is refused with guidance to the manager');
// 5. Search disables drag handles; clearing restores them.
await p.getByLabel('搜索章节',{exact:true}).fill('Billing');
assert.equal(await nav.locator('.tree-document[draggable="true"]').count(),0);
await p.getByLabel('搜索章节',{exact:true}).fill('');
assert.ok((await nav.locator('.tree-document[draggable="true"]').count())>0);checks.push('search and filter views disable ordering');
// 6. Move-to inside the manager with preview: the directory subtree commits under the Billing article.
await p.getByLabel('管理目录').click();await dialog.waitFor();
await groupByName(dialog,'Guide').first().click();
await dialog.getByRole('button',{name:'移动到…'}).click();
await dialog.getByLabel('目标父级',{exact:true}).selectOption({label:'Billing（作为该文章下级）'});
await dialog.getByRole('button',{name:'预览移动'}).click();
await dialog.getByText(/下级 0 个目录、2 篇文章（纳入 2、排除 0）一起移动/).waitFor();
await dialog.getByRole('button',{name:'确认移动'}).click();await p.waitForTimeout(500);
assert.equal(await revision(),5);checks.push('move-to preview confirms subtree counts and commits');
// 7. Excluded articles stay visible in the complete view but cannot be moved.
await dialog.getByRole('button',{name:'关闭对话框'}).click();
await nav.locator('.tree-document').filter({hasText:'Complex'}).first().click();
await p.getByRole('heading',{name:'Complex fixture',exact:true}).waitFor();
await p.getByRole('button',{name:'移出交付范围',exact:true}).click();await p.waitForTimeout(600);
assert.equal(await revision(),6);checks.push('excluding an article from delivery bumps one revision');
await p.getByLabel('管理目录').click();await dialog.waitFor();
await groupByName(dialog,'Guide').first().click();
assert.match(await dialog.locator('.manage-counts').innerText(),/排除交付\s*1/);checks.push('excluded article stays listed with delivery counts');
await dialog.locator('.tree-document.removed').filter({hasText:'Complex'}).first().click();
assert.ok(await dialog.getByRole('button',{name:'移动到…'}).isDisabled());checks.push('excluded article cannot be moved from the manager');
// 8. Stale revisions surface a conflict instead of silently overwriting.
const manifest=await api('/baselines/'+baseline.baseline_id);const complex=manifest.documents.find(d=>d.slug==='/complex');
await api('/projects/'+project.id+'/ops','POST',{expected_revision:6,operations:[{op:'RESTORE',doc_id:complex.id}]});
await groupByName(dialog,'Guide').first().click();
await dialog.getByRole('button',{name:'移动到…'}).click();
await dialog.getByRole('button',{name:'预览移动'}).click();
await dialog.getByText('已重新载入最新结构').waitFor();
assert.equal(await revision(),7);checks.push('stale revision surfaces a conflict and reloads the structure');
await dialog.getByLabel('目标父级',{exact:true}).selectOption('');
await dialog.getByRole('button',{name:'预览移动'}).click();
await dialog.getByText(/移动前：/).waitFor();await dialog.getByRole('button',{name:'确认移动'}).click();
for(let i=0;i<30;i++){if(await revision()===8)break;await p.waitForTimeout(100);}
assert.equal(await revision(),8);checks.push('retry after reload succeeds without leaving the dialog');
await p.screenshot({path:path.join(x.work,'directory-order.png')});assert.deepEqual(errors,[]);
const result={status:'passed',checks,pageErrors:errors};fs.writeFileSync(path.join(x.work,'browser-report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}catch(e){await p.screenshot({path:path.join(x.work,'failure.png')});throw e}finally{await b.close()}})().catch(e=>{console.error(e);process.exit(1)});
