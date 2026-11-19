const fs=require('fs'),path=require('path'),assert=require('assert/strict');const{chromium}=require(process.env.FACTORY_PLAYWRIGHT_MODULE);const x=JSON.parse(fs.readFileSync(0,'utf8'));
(async()=>{const b=await chromium.launch();const p=await b.newPage({viewport:{width:1440,height:950}});const errors=[],checks=[];p.on('pageerror',e=>errors.push(e.message));p.on('dialog',d=>d.accept());try{
const api=async(u,m='GET',v)=>{const r=await fetch(x.url+'/api/v1'+u,{method:m,headers:{Authorization:'Bearer '+x.token,'Content-Type':'application/json'},body:v===undefined?undefined:JSON.stringify(v)});assert.ok(r.ok,await r.clone().text());return r.json()};
const base=await api('/sources/import/local','POST',{display_name:'Editor list fixture',directory:x.source}),manifest=await api('/baselines/'+base.baseline_id),start=manifest.documents.find(d=>d.slug==='/start'),project=await api('/projects','POST',{name:'列表行为测试',baseline_id:base.baseline_id}),root='/projects/'+project.id;
const source='## 配置流程\n\n1. 打开设置\n2. 选择网络\n3. 保存更改';await api(root+'/docs/'+start.id,'PUT',{expected_revision:1,content:source});
await p.goto(x.url);await p.getByLabel('用户名',{exact:true}).fill('browser-admin');await p.getByLabel('登录密码',{exact:true}).fill(x.password);await p.getByRole('button',{name:'进入工作空间'}).click();await p.getByRole('button',{name:'打开 列表行为测试',exact:true}).click();
const editor=p.getByTestId('rich-editor');
const items=()=>editor.locator('ol').first().locator('li').allTextContents();
// 自动保存重渲染与点击存在时序竞态：点击后校验光标是否落在目标段落，未落则重试
const clickIn=async text=>{const loc=editor.getByText(text,{exact:true});for(let i=0;i<3;i++){await loc.click();const anchor=await p.evaluate(()=>{const s=window.getSelection();return s&&s.anchorNode?String(s.anchorNode.textContent||'').slice(0,16):''});if(anchor===text)return;await p.waitForTimeout(250);}throw new Error('click failed to place cursor in '+text);};
// 自动保存防抖 1.8s 且保存期间编辑器短暂只读（pending）：等保存与刷新彻底完成后再按键，避免按键被吞
const settle=async()=>{await p.waitForTimeout(2000);await p.waitForLoadState('networkidle');await p.locator('[data-testid="rich-editor"][contenteditable="true"]').waitFor();await p.waitForTimeout(100);};

await settle();await clickIn('打开设置');await p.keyboard.press('Home');
assert.equal(await editor.evaluate(e=>e.contains(document.activeElement)),true);
const before=await editor.innerHTML();await p.keyboard.press('Escape');await p.keyboard.press('Tab');
assert.equal(await editor.evaluate(e=>e.contains(document.activeElement)),false);
assert.ok(await p.evaluate(()=>document.activeElement!==document.body));assert.equal(await editor.innerHTML(),before);
checks.push('Escape then Tab focuses a subsequent control without changing content');
await clickIn('打开设置');await p.keyboard.press('Escape');await clickIn('打开设置');await p.keyboard.press('Tab');
assert.equal(await editor.evaluate(e=>e.contains(document.activeElement)),true);assert.equal(await editor.innerHTML(),before);
checks.push('mouse reposition cancels the one-time escape');
assert.deepEqual(errors,[]);const result={status:'passed',checks,pageErrors:errors};fs.writeFileSync(path.join(x.work,'browser-report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}catch(e){await p.screenshot({path:path.join(x.work,'failure.png')});throw e;}finally{await b.close();}})().catch(e=>{console.error(e);process.exit(1)});
