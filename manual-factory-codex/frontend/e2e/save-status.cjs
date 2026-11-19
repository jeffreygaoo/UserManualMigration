const fs=require('fs'),path=require('path'),assert=require('assert/strict');const{chromium}=require(process.env.FACTORY_PLAYWRIGHT_MODULE);const x=JSON.parse(fs.readFileSync(0,'utf8'));
(async()=>{const b=await chromium.launch();const p=await b.newPage({viewport:{width:1440,height:950}});const errors=[],checks=[];p.on('pageerror',e=>errors.push(e.message));p.on('dialog',d=>d.accept());try{
const api=async(u,m='GET',v)=>{const r=await fetch(x.url+'/api/v1'+u,{method:m,headers:{Authorization:'Bearer '+x.token,'Content-Type':'application/json'},body:v===undefined?undefined:JSON.stringify(v)});return {ok:r.ok,status:r.status,body:await r.json().catch(()=>null)}};
const ok=async(u,m='GET',v)=>{const r=await api(u,m,v);assert.ok(r.ok,u+' -> '+r.status+' '+JSON.stringify(r.body));return r.body};
const base=await ok('/sources/import/local','POST',{display_name:'Save status fixture',directory:x.source});
const manifest=await ok('/baselines/'+base.baseline_id);
const start=manifest.documents.find(d=>d.slug==='/start'),other=manifest.documents.find(d=>d.slug==='/complex');
const project=await ok('/projects','POST',{name:'保存状态反馈测试',baseline_id:base.baseline_id});
const root='/projects/'+project.id,status=()=>p.locator('.save-status'),banner=()=>p.locator('.save-failure');
await p.goto(x.url);await p.getByLabel('用户名',{exact:true}).fill('browser-admin');await p.getByLabel('登录密码',{exact:true}).fill(x.password);await p.getByRole('button',{name:'进入工作空间'}).click();await p.getByRole('button',{name:'打开 保存状态反馈测试',exact:true}).click();
await p.getByRole('heading',{name:'Getting started',exact:true}).waitFor();await p.getByRole('button',{name:'Markdown 源码',exact:true}).click();
const area=p.getByLabel('章节源码',{exact:true});await area.waitFor();
// 1. Fresh entry with no article-level save history reports server sync.
await status().filter({hasText:'已与服务端同步'}).waitFor();
await p.waitForTimeout(2200);assert.equal((await ok(root)).edit_version,1);
assert.equal((await ok(root+'/docs/'+start.id)).last_saved_at,null);
checks.push('opening an untouched article does not save or increment revision');
// 2. Editing immediately reports unsaved changes and schedules autosave.
const original=await area.inputValue();await area.fill(original+'\n\n保存状态标记一。');
await status().filter({hasText:'有未保存修改 · 将自动保存'}).waitFor();checks.push('input immediately reports pending changes');
// 3. Autosave confirms with a server-provided save time in header and footer.
await status().filter({hasText:/^已保存 · \d{2}:\d{2}:\d{2}$/}).waitFor();
assert.match(await p.locator('.document-footer .save-time').innerText(),/最近保存于 \d{2}:\d{2}:\d{2}/);
assert.ok((await ok(root+'/docs/'+start.id)).draft_content.includes('保存状态标记一'));checks.push('autosave persists content and reports reliable save time');
await p.locator('.tree-document').filter({hasText:'Complex fixture'}).click();
await p.getByRole('heading',{name:'Complex fixture',exact:true}).waitFor();
await status().filter({hasText:'已与服务端同步'}).waitFor();
assert.equal((await ok(root+'/docs/'+other.id)).last_saved_at,null);
assert.doesNotMatch(await p.locator('.document-footer').innerText(),/最近保存于/);
await p.locator('.tree-document').filter({hasText:'Getting started'}).click();
await p.getByRole('heading',{name:'Getting started',exact:true}).waitFor();
await status().filter({hasText:/^已保存 ·/}).waitFor();
await p.getByRole('button',{name:'Markdown 源码',exact:true}).click();await area.waitFor();
checks.push('untouched article clears the previous save time and returning restores its own time');
// 4. Idempotent replays: same identifier and content return the original version; different content is rejected.
const doc=await ok(root+'/docs/'+start.id);const revision=doc.edit_version;const body={expected_revision:revision,content:doc.draft_content,mutation_id:'mut_'+'c'.repeat(32)};
const firstSave=await api(root+'/docs/'+start.id,'PUT',body);assert.ok(firstSave.ok);
const replay=await api(root+'/docs/'+start.id,'PUT',body);assert.ok(replay.ok);assert.equal(replay.body.edit_version,firstSave.body.edit_version);assert.equal(replay.body.save_receipt.saved_at,firstSave.body.save_receipt.saved_at);
const misuse=await api(root+'/docs/'+start.id,'PUT',{...body,content:'tampered'});assert.equal(misuse.status,400);checks.push('mutation replay is idempotent and content mismatch is rejected');
await p.reload();await p.getByRole('button',{name:'打开 保存状态反馈测试',exact:true}).click();await p.getByRole('button',{name:'Markdown 源码',exact:true}).click();await area.waitFor();
// 5. Offline failure keeps the draft and shows persistent recovery actions.
await p.context().setOffline(true);await area.fill(original+'\n\n保存状态标记二。');
await status().filter({hasText:'保存失败 · 修改仍保留'}).waitFor();
await banner().filter({hasText:'网络连接异常'}).waitFor();await banner().getByRole('button',{name:'重试保存'}).waitFor();await banner().getByRole('button',{name:'复制内容'}).waitFor();
checks.push('offline autosave keeps the draft with persistent failure banner and actions');
// 6. Manual retry recovers once connectivity returns.
await p.context().setOffline(false);await banner().getByRole('button',{name:'重试保存'}).click();
await status().filter({hasText:/^已保存 · \d{2}:\d{2}:\d{2}$/}).waitFor();
assert.ok((await ok(root+'/docs/'+start.id)).draft_content.includes('保存状态标记二'));checks.push('manual retry persists the retained draft');
// 7. Revision conflicts surface the recovery panel without losing either side.
await area.fill(original+'\n\n本地冲突草稿。');
const remote=await ok(root+'/docs/'+start.id);const bumped=await ok(root+'/docs/'+start.id,'PUT',{expected_revision:remote.edit_version,content:remote.draft_content+'\n服务器新版本。'});
assert.equal(bumped.edit_version,remote.edit_version+1);
await status().filter({hasText:'保存冲突 · 修改仍保留'}).waitFor();
await p.locator('.save-conflict').getByRole('button',{name:'比较版本'}).click();
await p.getByRole('dialog',{name:'比较版本'}).getByLabel('本地草稿',{exact:true}).waitFor();
assert.ok((await p.getByRole('dialog',{name:'比较版本'}).getByLabel('本地草稿',{exact:true}).inputValue()).includes('本地冲突草稿'));
assert.ok((await p.getByRole('dialog',{name:'比较版本'}).getByLabel('服务器最新版本',{exact:true}).inputValue()).includes('服务器新版本'));
await p.getByRole('dialog',{name:'比较版本'}).getByRole('button',{name:'关闭对话框'}).click();checks.push('conflict panel compares local draft against the latest server version');
// 8. Loading the latest version replaces the local draft only after confirmation.
await p.locator('.save-conflict').getByRole('button',{name:'加载最新版本'}).click();
await status().filter({hasText:/^已保存 · \d{2}:\d{2}:\d{2}$/}).waitFor();
await p.getByRole('button',{name:'Markdown 源码',exact:true}).click();
assert.ok((await area.inputValue()).includes('服务器新版本'));assert.ok(!(await area.inputValue()).includes('本地冲突草稿'));
checks.push('loading the latest version resolves the conflict and resyncs the editor');
// 9. Switching articles flushes pending edits before navigation.
await area.fill(original+'\n\n切换文章标记。');await p.locator('.tree-document').filter({hasText:'Complex fixture'}).click();
await p.getByRole('heading',{name:'Complex fixture',exact:true}).waitFor();
assert.ok((await ok(root+'/docs/'+start.id)).draft_content.includes('切换文章标记'));checks.push('article switch flushes pending edits before navigating');
// 10. Returning to the article restores content and the persisted save time.
await p.locator('.tree-document').filter({hasText:'Getting started'}).click();
await p.getByRole('heading',{name:'Getting started',exact:true}).waitFor();
await p.getByRole('button',{name:'Markdown 源码',exact:true}).click();
assert.ok((await area.inputValue()).includes('切换文章标记'));
await status().filter({hasText:/^已保存 · \d{2}:\d{2}:\d{2}$/}).waitFor();checks.push('returning to an article keeps content and save time consistent');
// Hold an autosave response while editing the same article again.
let release,entered,handled;const gate=new Promise(resolve=>{release=resolve}),started=new Promise(resolve=>{entered=resolve}),completed=new Promise(resolve=>{handled=resolve});
const endpoint='**/api/v1'+root+'/docs/'+start.id;
const hold=async route=>{if(route.request().method()!=='PUT')return route.continue();const response=await route.fetch();entered();await gate;await route.fulfill({response});handled();};
await p.route(endpoint,hold);const baseline=await area.inputValue();await area.fill(baseline+'\n竞态第一波');await started;
await area.fill(baseline+'\n竞态第一波\n竞态第二波');release();await completed;await p.unroute(endpoint,hold);
await status().filter({hasText:/^已保存 ·/}).waitFor();
await p.waitForFunction(()=>document.querySelector('.save-status')?.textContent.includes('已保存'));
const finalDraft=(await ok(root+'/docs/'+start.id)).draft_content;assert.ok(finalDraft.includes('竞态第一波'));assert.ok(finalDraft.includes('竞态第二波'));assert.ok((await area.inputValue()).includes('竞态第二波'));
checks.push('typing during a held autosave response persists both waves without rollback');
await p.getByRole('button',{name:'可视化',exact:true}).click();
const rich=p.getByTestId('rich-editor');await rich.click();await p.keyboard.press('Control+End');
let releaseVisual,enteredVisual,handledVisual;
const visualGate=new Promise(resolve=>{releaseVisual=resolve}),visualStarted=new Promise(resolve=>{enteredVisual=resolve}),visualCompleted=new Promise(resolve=>{handledVisual=resolve});
const holdVisual=async route=>{if(route.request().method()!=='PUT')return route.continue();const response=await route.fetch();enteredVisual();await visualGate;await route.fulfill({response});handledVisual();};
await p.route(endpoint,holdVisual);await p.keyboard.insertText('可视化第一波');await visualStarted;
await p.keyboard.insertText('可视化第二波');releaseVisual();await visualCompleted;await p.unroute(endpoint,holdVisual);
await status().filter({hasText:/^已保存 ·/}).waitFor();
const visualDraft=(await ok(root+'/docs/'+start.id)).draft_content;
assert.ok(visualDraft.includes('可视化第一波'));assert.ok(visualDraft.includes('可视化第二波'));
assert.ok((await rich.innerText()).includes('可视化第二波'));
checks.push('visual editing during a held autosave response preserves both waves and cursor input');
assert.deepEqual(errors,[]);const result={status:'passed',checks,pageErrors:errors};fs.writeFileSync(path.join(x.work,'browser-report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}catch(e){await p.screenshot({path:path.join(x.work,'failure.png')});throw e;}finally{await b.close();}})().catch(e=>{console.error(e);process.exit(1)});
