const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.FACTORY_PLAYWRIGHT_MODULE);
const input=JSON.parse(fs.readFileSync(0,'utf8'));
(async()=>{
 const browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(input.url);await page.getByLabel('用户名',{exact:true}).fill('browser-admin');await page.getByLabel('登录密码',{exact:true}).fill(input.password);await page.getByRole('button',{name:'进入工作空间'}).click();
  await page.getByRole('button',{name:'标准手册源',exact:true}).click();await page.getByRole('button',{name:'导入标准手册',exact:true}).click();await page.getByRole('button',{name:'上传 ZIP',exact:true}).click();
  await page.getByLabel('手册名称',{exact:true}).fill('浏览器上传手册');
  await page.getByLabel('手册工程 ZIP',{exact:true}).setInputFiles({name:'bad.zip',mimeType:'application/zip',buffer:Buffer.from('invalid archive')});await page.getByRole('button',{name:'校验并导入',exact:true}).click();await page.getByRole('alert').filter({hasText:'ZIP 已损坏'}).first().waitFor();
  await page.getByLabel('手册工程 ZIP',{exact:true}).setInputFiles(path.join(input.work,'upload.zip'));await page.getByRole('button',{name:'校验并导入',exact:true}).click();await page.getByRole('heading',{name:'浏览器上传手册',exact:true}).waitFor();
  await page.getByRole('heading',{name:'浏览器上传手册',exact:true}).click();await page.getByRole('heading',{name:'基线信息与导入报告',exact:true}).waitFor();await page.getByText('3 篇文档',{exact:true}).waitFor();
  await page.screenshot({path:path.join(input.work,'zip-import.png'),fullPage:true});assert.deepEqual(errors,[]);
  const result={passed:5,steps:['account login','ZIP upload entry and helper text','invalid ZIP rejected in UI','wrapped project uploaded from browser','baseline report opened'],page_errors:errors};fs.writeFileSync(path.join(input.work,'browser-report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }catch(e){await page.screenshot({path:path.join(input.work,'failure.png'),fullPage:true});throw e;}finally{await browser.close();}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
