const fs=require('fs'),assert=require('assert/strict');const{chromium}=require(process.env.FACTORY_PLAYWRIGHT_MODULE);const x=JSON.parse(fs.readFileSync(0,'utf8'));
(async()=>{const b=await chromium.launch();const p=await b.newPage({viewport:{width:1440,height:950}});const errors=[],checks=[];p.on('pageerror',e=>errors.push(e.message));p.on('dialog',d=>d.accept());try{
const api=async(u,m='GET',v)=>{const r=await fetch(x.url+'/api/v1'+u,{method:m,headers:{Authorization:'Bearer '+x.token,'Content-Type':'application/json'},body:v===undefined?undefined:JSON.stringify(v)});assert.ok(r.ok,await r.clone().text());return r.json()};
const base=await api('/sources/import/local','POST',{display_name:'Title fixture',directory:x.source}),manifest=await api('/baselines/'+base.baseline_id),start=manifest.documents.find(d=>d.slug==='/start'),project=await api('/projects','POST',{name:'章节标题测试',baseline_id:base.baseline_id}),root='/projects/'+project.id;
const doc=()=>api(root+'/docs/'+start.id).then(d=>d.draft_content);
const original=await doc();
await p.goto(x.url);await p.getByLabel('用户名',{exact:true}).fill('browser-admin');await p.getByLabel('登录密码',{exact:true}).fill(x.password);await p.getByRole('button',{name:'进入工作空间'}).click();await p.getByRole('button',{name:'打开 章节标题测试',exact:true}).click();
const editor=p.getByTestId('rich-editor');await editor.waitFor();
const settle=async()=>{await p.waitForTimeout(2000);await p.waitForLoadState('networkidle');await editor.waitFor();await p.waitForTimeout(100);};
const titleInput=()=>p.getByRole('textbox',{name:'文章标题',exact:true});
const form=()=>p.locator('form').filter({has:titleInput()});
const openTitle=async()=>{await p.getByRole('button',{name:'修改标题'}).click();await titleInput().waitFor();};
// 1) 弹窗初始化：跟随勾选、标题预填
await openTitle();
assert.ok(await p.getByText('目录名称跟随文章标题').locator('input').isChecked());assert.equal(await titleInput().inputValue(),start.title);
checks.push('dialog opens following the title with the current title prefilled');
// 2) 改标题 + 独立目录名称
await p.getByText('目录名称跟随文章标题').click();await p.getByRole('textbox',{name:'目录名称',exact:true}).fill('快速上手目录');
await titleInput().fill('新上手指南');await form().getByRole('button',{name:'保存'}).click();
await p.getByRole('heading',{name:'新上手指南'}).waitFor();
assert.ok(await p.locator('aside.document-tree').getByText('快速上手目录').first().isVisible());
checks.push('saving updates the page heading and shows the label in the tree');
// 3) 源码往返：front matter 更新、正文原样
await p.getByRole('button',{name:/Markdown 源码/}).click();
const source=await p.getByLabel('章节源码').inputValue();
assert.match(source,/title: "新上手指南"/);assert.match(source,/sidebar_label: "快速上手目录"/);
assert.ok(source.includes(original.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/,'').trim().slice(0,20)));
checks.push('source mode shows the new front matter with the body untouched');
// 3b) 标题保存不得切换编辑模式、滚动页面或重置源码真实光标
const sourceBox=p.getByLabel('章节源码');
await sourceBox.evaluate(el=>{el.focus();el.scrollTop=24;const at=el.value.indexOf('Use the standard platform.');el.setSelectionRange(at+4,at+4);window.scrollTo(0,document.body.scrollHeight);});
const beforeUi=await sourceBox.evaluate(el=>({selection:el.selectionStart,scroll:el.scrollTop,page:window.scrollY,body:el.value.slice(el.selectionStart-4,el.selectionStart+4)}));
await openTitle();await titleInput().fill('源码状态保持标题');await form().getByRole('button',{name:'保存'}).click();await p.getByRole('heading',{name:'源码状态保持标题'}).waitFor();
const afterUi=await sourceBox.evaluate(el=>({selection:el.selectionStart,scroll:el.scrollTop,page:window.scrollY,body:el.value.slice(el.selectionStart-4,el.selectionStart+4)}));
assert.equal(await p.getByRole('button',{name:'Markdown 源码',exact:true}).getAttribute('aria-pressed'),'true');
assert.equal(afterUi.body,beforeUi.body);assert.ok(Math.abs(afterUi.scroll-beforeUi.scroll)<=1);assert.ok(Math.abs(afterUi.page-beforeUi.page)<=1);
checks.push('rename preserves source mode, textarea scroll, page scroll and the real caret context');
// 4) 正文自动保存不覆盖标题（先切回可视化再输入）
await p.getByRole('button',{name:'可视化'}).click();await editor.click();await p.keyboard.type(' appended-body-marker ');
await settle();
let persisted=await doc();
assert.match(persisted,/title: "源码状态保持标题"/);assert.match(persisted,/sidebar_label: "快速上手目录"/);assert.ok(persisted.includes('appended-body-marker'));
checks.push('body autosave keeps the new title and label');
// 5) 未保存正文 + 改名：openDialog flush 协同
await editor.click();await p.keyboard.press('End');await p.keyboard.type(' unsaved-body-marker ');
await openTitle();
await p.getByRole('checkbox',{name:'目录名称跟随文章标题',exact:true}).check();
await titleInput().fill('跟随后标题');await form().getByRole('button',{name:'保存'}).click();
await p.getByRole('heading',{name:'跟随后标题'}).waitFor();await settle();
persisted=await doc();
assert.ok(persisted.includes('unsaved-body-marker'));assert.match(persisted,/title: "跟随后标题"/);assert.doesNotMatch(persisted,/sidebar_label/);
checks.push('unsaved body is flushed before the rename and the label now follows');
// 6) 服务端已提交但响应丢失：输入保留，核对冲突后可再次提交
await openTitle();await titleInput().fill('响应丢失标题');
const titleUrl=`**/api/v1${root}/docs/${start.id}/title`;let dropped=0;
await p.route(titleUrl,async route=>{dropped++;await route.fetch();await route.abort('failed');},{times:1});
await form().getByRole('button',{name:'保存'}).click();await form().getByRole('alert').filter({hasText:'网络连接异常'}).waitFor();
assert.equal(await titleInput().inputValue(),'响应丢失标题');assert.equal(dropped,1);
assert.match(await doc(),/title: "响应丢失标题"/);
await form().getByRole('button',{name:'保存'}).click();await p.getByText('已重新载入最新结构，请重试。').waitFor();
assert.equal(await titleInput().inputValue(),'响应丢失标题');await form().getByRole('button',{name:'保存'}).click();await p.getByRole('heading',{name:'响应丢失标题'}).waitFor();
checks.push('lost rename response retains input, confirms the committed result and can recover without closing');
// 7) 两个真实浏览器窗口并发修改，旧窗口保留输入
const p2=await b.newPage({viewport:{width:1440,height:950}});p2.on('pageerror',e=>errors.push('window2: '+e.message));p2.on('dialog',d=>d.accept());
await p2.goto(x.url);await p2.getByLabel('用户名',{exact:true}).fill('browser-admin');await p2.getByLabel('登录密码',{exact:true}).fill(x.password);await p2.getByRole('button',{name:'进入工作空间'}).click();await p2.getByRole('button',{name:'打开 章节标题测试',exact:true}).click();
await openTitle();await titleInput().fill('窗口一未提交标题');
await p2.getByRole('button',{name:'修改标题'}).click();const p2Title=p2.getByRole('textbox',{name:'文章标题',exact:true});await p2Title.fill('窗口二已提交标题');await p2.locator('form').filter({has:p2Title}).getByRole('button',{name:'保存'}).click();await p2.getByRole('heading',{name:'窗口二已提交标题'}).waitFor();
await form().getByRole('button',{name:'保存'}).click();await p.getByText('已重新载入最新结构，请重试。').waitFor();assert.equal(await titleInput().inputValue(),'窗口一未提交标题');
await p.getByRole('button',{name:'关闭对话框'}).click();await p2.close();checks.push('two browser windows enforce revision conflicts and preserve the stale window input');
// 8) 归档项目页面禁用改名入口
let latest=await api(root);await api(root+'/archive','PUT',{expected_revision:latest.edit_version,archived:true});
await p.reload();await p.getByRole('button',{name:'打开 章节标题测试',exact:true}).click();const archivedRename=p.getByRole('button',{name:'修改标题',exact:true});await archivedRename.waitFor();assert.ok(await archivedRename.isDisabled());
checks.push('archived project disables the rename entry in the real page');
latest=await api(root);await api(root+'/archive','PUT',{expected_revision:latest.edit_version,archived:false});
// 9) 冲突：外部先改名 → 弹窗提交提示重新载入
await p.reload();await p.getByRole('button',{name:'打开 章节标题测试',exact:true}).click();
await openTitle();
const current=(await api(root)).edit_version;
await api(root+'/docs/'+start.id+'/title','PUT',{expected_revision:current,title:'外部标题',sidebar_label:null});
await titleInput().fill('冲突标题');await form().getByRole('button',{name:'保存'}).click();
await p.getByText('已重新载入最新结构，请重试。').waitFor();
checks.push('stale revision shows the reload hint and keeps the dialog open');
// 10) 刷新一致
await p.reload();await p.getByRole('button',{name:'打开 章节标题测试',exact:true}).click();
await p.getByRole('heading',{name:'外部标题'}).waitFor();
const final=await doc();assert.match(final,/title: "外部标题"/);assert.doesNotMatch(final,/sidebar_label/);
checks.push('reload shows the externally saved title and the following label');
console.log(JSON.stringify({status:'passed',checks,pageErrors:errors}));
}catch(e){try{await p.screenshot({path:'failure.png'})}catch{}console.error(e);process.exitCode=1}finally{await b.close()}})();
