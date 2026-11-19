const fs=require('fs'),path=require('path'),assert=require('assert/strict');const{chromium}=require(process.env.FACTORY_PLAYWRIGHT_MODULE);const x=JSON.parse(fs.readFileSync(0,'utf8'));
(async()=>{const b=await chromium.launch();const p=await b.newPage({viewport:{width:1440,height:950}});const errors=[],checks=[];p.on('pageerror',e=>errors.push(e.message));p.on('dialog',d=>d.accept());try{
const api=async(u,m='GET',v)=>{const r=await fetch(x.url+'/api/v1'+u,{method:m,headers:{Authorization:'Bearer '+x.token,'Content-Type':'application/json'},body:v===undefined?undefined:JSON.stringify(v)});assert.ok(r.ok,await r.clone().text());return r.json()};
const base=await api('/sources/import/local','POST',{display_name:'Table editing fixture',directory:x.source}),manifest=await api('/baselines/'+base.baseline_id),start=manifest.documents.find(d=>d.slug==='/start'),project=await api('/projects','POST',{name:'表格编辑测试',baseline_id:base.baseline_id}),root='/projects/'+project.id;

const source='1. Before\n\n![Overview](/img/screen.png)\n\n2. \n\n| Field | Meaning |\n| --- | --- |\n| Name | Project name |';
await api(root+'/docs/'+start.id,'PUT',{expected_revision:1,content:source});
await p.goto(x.url);await p.getByLabel('用户名',{exact:true}).fill('browser-admin');await p.getByLabel('登录密码',{exact:true}).fill(x.password);await p.getByRole('button',{name:'进入工作空间'}).click();await p.getByRole('button',{name:'打开 表格编辑测试',exact:true}).click();
const editor=p.getByTestId('rich-editor');await editor.locator('table').waitFor();

assert.equal(await editor.locator('ol[start="2"] li > p').count(),1);
assert.equal(await editor.locator('li table').count(),0);
await p.getByRole('button',{name:'Markdown 源码',exact:true}).click();await p.getByRole('button',{name:'可视化',exact:true}).click();
await editor.locator('ol[start="2"] li > p').waitFor();
await p.reload();await p.getByRole('button',{name:'打开 表格编辑测试',exact:true}).click();await editor.locator('ol[start="2"] li > p').waitFor();
const empty=editor.locator('ol[start="2"] li > p');
await empty.scrollIntoViewIfNeeded();const rect=await empty.boundingBox();for(const offset of [-12,2]){await p.mouse.click(rect.x+offset,rect.y+rect.height/2);
assert.equal(await p.evaluate(()=>{const n=getSelection()?.anchorNode;const e=n?.nodeType===1?n:n?.parentElement;return !!e?.closest('li')&&!e?.closest('table')}),true);}
await p.keyboard.insertText('Empty item input');assert.equal(await editor.locator('ol[start="2"] li').innerText(),'Empty item input');
assert.equal(await editor.locator('th').first().innerText(),'Field');
await p.locator('.save-status').filter({hasText:/^已保存 ·/}).waitFor();
const saved=await api(root+'/docs/'+start.id);assert.ok(saved.draft_content.includes('Empty item input'));assert.ok(saved.draft_content.includes('/img/screen.png'));
await p.reload();await p.getByRole('button',{name:'打开 表格编辑测试',exact:true}).click();await editor.getByText('Empty item input',{exact:true}).waitFor();
assert.equal(await editor.locator('th').first().innerText(),'Field');
const result={status:'passed',checks:['empty list has paragraph','source roundtrip preserves anchor','empty item remains editable after reload','click stays in item before Field','typing saves and reloads without touching table or image'],pageErrors:errors};fs.writeFileSync(path.join(x.work,'browser-report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
assert.deepEqual(errors,[]);
}catch(e){await p.screenshot({path:path.join(x.work,'failure.png')});throw e;}finally{await b.close();}})().catch(e=>{console.error(e);process.exit(1)});
