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

await groupByName(dialog,'Guide').first().click();
// A committed write with a lost response is reconciled immediately, not resubmitted.
await p.route('**/navigation/move',async route=>{await route.fetch();await route.abort('failed')},{times:1});
await dialog.getByRole('button',{name:'下移'}).click();await dialog.getByText('已重新读取服务端，目标位置已保存。',{exact:true}).waitFor();
assert.equal(await revision(),3);assert.ok((await p.locator('body').innerText()).includes('修订 3'));
checks.push('lost response reads back committed state without another mutation');
await p.route('**/navigation/move',route=>route.abort('failed'),{times:1});
await dialog.getByRole('button',{name:'上移'}).click();await dialog.getByText('已重新读取最新结构，当前未处于目标位置；请重新预览后再操作。',{exact:true}).waitFor();
assert.equal(await revision(),3);checks.push('uncommitted failure reads back unchanged state without automatic retry');
// If readback fails too, writes and selection stay locked until explicit read succeeds.
await p.route('**/navigation/move',async route=>{await route.fetch();await route.abort('failed')},{times:1});
await p.route('**/navigation',route=>route.abort('failed'));
await dialog.getByRole('button',{name:'上移'}).click();await dialog.getByText('暂时无法确认保存结果，已暂停位置调整。请重新读取服务端状态。',{exact:true}).waitFor();
assert.equal(await revision(),4);assert.ok(await dialog.getByRole('button',{name:'关闭对话框'}).isDisabled());
assert.ok(await articleByName(dialog,'Billing').first().isDisabled());assert.ok(await dialog.getByRole('button',{name:'下移'}).isDisabled());
await p.unroute('**/navigation');await dialog.getByRole('button',{name:'重新读取服务端状态'}).click();
await dialog.getByText('已重新读取服务端，目标位置已保存。',{exact:true}).waitFor();
assert.ok((await p.locator('body').innerText()).includes('修订 4'));
checks.push('failed readback pauses mutations; explicit read restores latest revision');
// Selection cannot unmount the moving component and release its close lock.
await dialog.getByRole('button',{name:'移动到…'}).click();
await dialog.getByLabel('目标父级',{exact:true}).selectOption({label:'Billing（作为该文章下级）'});
await dialog.getByRole('button',{name:'预览移动'}).click();await dialog.getByText(/移动前：/).waitFor();
let release,started,handled;const gate=new Promise(r=>release=r),start=new Promise(r=>started=r),done=new Promise(r=>handled=r);
await p.route('**/navigation/move',async route=>{started();await gate;await route.continue();handled()});
await dialog.getByRole('button',{name:'确认移动'}).click();await start;
await p.waitForFunction(()=>document.querySelector('[aria-label="关闭对话框"]:disabled'));
const other=articleByName(dialog,'Billing').first();assert.ok(await other.isDisabled());
await other.evaluate(e=>e.click());
assert.ok(await dialog.getByRole('button',{name:'关闭对话框'}).isDisabled());
assert.ok(await dialog.getByRole('button',{name:'取消，返回目录列表'}).isDisabled());
assert.equal(await dialog.getByRole('button',{name:'确认移动'}).count(),1);
release();await done;await p.unroute('**/navigation/move');
await dialog.getByRole('button',{name:'确认移动'}).waitFor({state:'hidden'});
assert.equal(await revision(),5);
await dialog.getByRole('button',{name:'移动到…'}).click();await dialog.getByLabel('目标父级',{exact:true}).selectOption('');
await dialog.getByRole('button',{name:'预览移动'}).click();await dialog.getByText(/移动前：/).waitFor();
await p.route('**/navigation/move',async route=>{await route.fetch();await route.abort('failed')},{times:1});
await dialog.getByRole('button',{name:'确认移动'}).click();await dialog.getByText('已重新读取服务端，目标位置已保存。',{exact:true}).waitFor();
assert.equal(await revision(),6);assert.ok(await dialog.getByRole('button',{name:'确认移动'}).isDisabled());
checks.push('move-to lost response refreshes structure and invalidates old preview');
await dialog.getByRole('button',{name:'关闭对话框'}).click();
checks.push('in-flight nested move locks selection, cancel and close until refresh completes');
assert.deepEqual(errors,[]);const result={status:'passed',checks,pageErrors:errors};
fs.writeFileSync(path.join(x.work,'browser-report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}catch(e){await p.screenshot({path:path.join(x.work,'failure.png')});throw e}finally{await b.close()}})().catch(e=>{console.error(e);process.exit(1)});
