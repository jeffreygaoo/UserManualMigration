const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require(process.env.FACTORY_PLAYWRIGHT_MODULE);
const input=JSON.parse(fs.readFileSync(0,'utf8'));
async function api(route,method='GET',body){const r=await fetch(input.url+'/api/v1'+route,{method,headers:{Authorization:'Bearer '+input.token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});assert.ok(r.ok,await r.clone().text());return r.json()}
(async()=>{
 const browser=await chromium.launch({headless:true});
 const page=await browser.newPage({viewport:{width:1600,height:1000}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 try{
  const baseline=await api('/sources/import/local','POST',{display_name:'Case fixture',directory:input.source});
  await page.goto(input.url);await page.getByLabel('用户名',{exact:true}).fill('browser-admin');await page.getByLabel('登录密码',{exact:true}).fill(input.password);await page.getByRole('button',{name:'进入工作空间'}).click();
  await page.getByRole('button',{name:'新建项目手册'}).click();
  await page.getByLabel('项目名称',{exact:true}).fill('大小写替换测试');await page.getByLabel('标准基线',{exact:true}).selectOption(baseline.baseline_id);
  await page.getByRole('button',{name:'创建并开始编辑'}).click();await page.getByRole('heading',{name:'Getting started',exact:true}).waitFor();
  const project=(await api('/projects'))[0],pid=project.id;
  const manifest=await api('/baselines/'+baseline.baseline_id),doc=manifest.documents.find(d=>d.slug==='/start');
  const original='Bitahub BitaHub bitahub BITAHUB\n\n`BITAHUB` HTTPS://example.com/BITAHUB';
  await api(`/projects/${pid}/docs/${doc.id}`,'PUT',{expected_revision:project.edit_version,content:original});
  await page.reload();await page.getByRole('button',{name:'打开 大小写替换测试',exact:true}).click();await page.getByRole('heading',{name:'Getting started',exact:true}).waitFor();
  await page.getByRole('button',{name:'批量替换',exact:true}).click();const dialog=page.getByRole('dialog');
  const toggle=dialog.getByRole('checkbox',{name:'忽略大小写',exact:true});assert.equal(await toggle.isChecked(),true);
  await dialog.getByLabel('查找文字',{exact:true}).fill('bitahub');await dialog.getByLabel('替换为',{exact:true}).fill('Project');await dialog.getByRole('button',{name:'预览命中'}).click();
  await dialog.getByText('命中 4 处，涉及 1 篇章节。',{exact:true}).waitFor();
  assert.deepEqual(await dialog.locator('.replacement-results .replacement-match').evaluateAll(rows=>rows.map(r=>r.querySelector('p mark').textContent)),['Bitahub','BitaHub','bitahub','BITAHUB']);
  await toggle.uncheck();assert.equal(await dialog.locator('.replacement-results').count(),0);
  await dialog.getByRole('button',{name:'预览命中'}).click();await dialog.getByText('命中 1 处，涉及 1 篇章节。',{exact:true}).waitFor();
  assert.equal(await dialog.locator('.replacement-results p mark').first().innerText(),'bitahub');
  await toggle.check();assert.equal(await dialog.locator('.replacement-results').count(),0);
  await dialog.getByRole('button',{name:'预览命中'}).click();await dialog.getByText('命中 4 处，涉及 1 篇章节。',{exact:true}).waitFor();
  await dialog.locator('.replacement-results input').last().uncheck();
  await dialog.getByRole('button',{name:'替换选中的 3 处'}).click();await dialog.getByText('替换已保存，可在章节中查看或恢复标准内容。',{exact:true}).waitFor();
  assert.ok((await api(`/projects/${pid}/docs/${doc.id}`)).draft_content.includes('Project Project Project BITAHUB\n\n`BITAHUB` HTTPS://example.com/BITAHUB'));
  await dialog.getByRole('button',{name:'撤销最近一次批量替换'}).click();
  await dialog.getByRole('button',{name:'撤销最近一次批量替换'}).waitFor({state:'hidden'});
  assert.ok((await api(`/projects/${pid}/docs/${doc.id}`)).draft_content.includes(original));assert.equal(await toggle.isChecked(),true);
  assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(input.work,'browser-report.json'),JSON.stringify({status:'passed',checks:['default ignore case','actual matched text','mode resets preview','case sensitive mode','selective apply protects URLs and code','undo'],pageErrors:errors},null,2));
  console.log('replacement-case: passed');
 }catch(e){await page.screenshot({path:path.join(input.work,'failure.png')});throw e}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
