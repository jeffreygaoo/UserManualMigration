const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.FACTORY_PLAYWRIGHT_MODULE),input=JSON.parse(fs.readFileSync(0,'utf8'));
(async()=>{
 const browser=await chromium.launch({headless:true}),page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(input.url);await page.getByLabel('用户名',{exact:true}).fill('browser-admin');await page.getByLabel('登录密码',{exact:true}).fill(input.password);await page.getByRole('button',{name:'进入工作空间'}).click();
  await page.route('**/api/v1/runtime/capabilities',r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{message:'能力加载失败'}})}));
  await page.getByRole('button',{name:'标准手册源',exact:true}).click();await page.getByRole('button',{name:'重试加载导入方式',exact:true}).waitFor();assert.ok(await page.getByRole('button',{name:'导入标准手册',exact:true}).isDisabled());
  await page.unroute('**/api/v1/runtime/capabilities');await page.getByRole('button',{name:'重试加载导入方式',exact:true}).click();await page.getByRole('button',{name:'导入标准手册',exact:true}).click();
  const windows=input.deploymentMode==='windows',first=windows?'本地目录':'上传 ZIP',hidden=windows?'上传 ZIP':'本地目录';
  assert.equal(await page.getByRole('button',{name:hidden,exact:true}).count(),0);assert.ok((await page.getByRole('button',{name:first,exact:true}).getAttribute('class')).includes('active'));
  assert.equal(await page.getByRole('button',{name:'Git 仓库',exact:true}).count(),1);
  assert.equal(await page.getByLabel(windows?'目录路径':'手册工程 ZIP',{exact:true}).count(),1);
  await page.getByRole('button',{name:'Git 仓库',exact:true}).click();await page.getByLabel('Git 仓库地址',{exact:true}).waitFor();
  await page.screenshot({path:path.join(input.work,'import-modes.png'),fullPage:true});assert.deepEqual(errors,[]);
  const result={passed:5,mode:input.deploymentMode,steps:['failed capabilities disable importing','retry loads capabilities','only deployment-specific methods shown','correct default form','Git remains available'],page_errors:errors};fs.writeFileSync(path.join(input.work,'browser-report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }catch(e){await page.screenshot({path:path.join(input.work,'failure.png'),fullPage:true});throw e;}finally{await browser.close();}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
