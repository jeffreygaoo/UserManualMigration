const {chromium}=require(process.env.FACTORY_PLAYWRIGHT_MODULE);
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const input=JSON.parse(fs.readFileSync(0,'utf8'));

(async()=>{
 const browser=await chromium.launch();
 const page=await browser.newPage({viewport:{width:1440,height:1000}});
 const errors=[],checks=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(()=>{
   window.__helpPrintText='';
   window.__helpPrintLinks=[];
   window.print=()=>{
     const root=document.querySelector('.help-print-root');
     window.__helpPrintText=root?.innerText||'';
     window.__helpPrintLinks=Array.from(root?.querySelectorAll('.help-print-toc a')||[],link=>({href:link.getAttribute('href'),target:!!root.querySelector(link.getAttribute('href'))}));
   };
 });
 const login=async(username,password)=>{
   await page.goto(input.url);
   await page.getByLabel('用户名',{exact:true}).fill(username);
   await page.getByLabel('登录密码',{exact:true}).fill(password);
   await page.getByRole('button',{name:'进入工作空间'}).click();
   await page.getByRole('button',{name:'使用帮助',exact:true}).waitFor();
 };
 try{
   await login('browser-admin',input.password);
   if(process.env.MF_ACCEPT_SUMMARY==='1'){
     const r=await fetch(input.url+'/api/v1/sources/import/local',{method:'POST',headers:{Authorization:'Bearer '+input.token,'Content-Type':'application/json'},body:JSON.stringify({display_name:'推送信息演示',directory:input.source})});assert.ok(r.ok);
     await page.route('**/api/v1/baselines',async route=>{
       const response=await route.fetch();const items=await response.json();
       if(Array.isArray(items)&&items[0])items[0].last_push={repository_url:'https://example.test/docs.git',target_name:'演示仓库',branch:'manual/summary',commit_sha:'a'.repeat(40),finished_at:'2026-12-03T03:00:00Z'};
       await route.fulfill({response,json:items});
     });
     await page.locator('.app-sidebar').getByRole('button',{name:'标准手册源',exact:true}).click();
     await page.getByText('已推送：演示仓库').waitFor();
     await page.evaluate(()=>{
       Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true});
       document.execCommand=command=>{window.__copiedText=document.querySelector('textarea')?.value;return command==='copy';};
     });
     await page.getByRole('button',{name:'复制仓库地址 https://example.test/docs.git',exact:true}).click();
     await page.getByText('已复制',{exact:true}).waitFor();
     assert.equal(await page.evaluate(()=>window.__copiedText),'https://example.test/docs.git');
     assert.deepEqual(errors,[]);
     await page.screenshot({path:path.join(input.work,'source-summary.png'),fullPage:true});
     const result={status:'passed',checks:['latest push repository and branch render','HTTP clipboard fallback and success feedback work'],pageErrors:errors};
     fs.writeFileSync(path.join(input.work,'browser-report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
   }
   if(process.env.MF_ACCEPT_PUBLISH==='1'){
     const api=async(route,body)=>{const r=await fetch(input.url+'/api/v1'+route,{method:'POST',headers:{Authorization:'Bearer '+input.token,'Content-Type':'application/json'},body:JSON.stringify(body)});assert.ok(r.ok,await r.clone().text());return r.json();};
     const baseline=await api('/sources/import/local',{display_name:'验收标准源',directory:input.source});
     await api('/projects',{name:'发布验收项目',baseline_id:baseline.baseline_id});
     await page.reload();
     await page.getByRole('button',{name:'打开 发布验收项目',exact:true}).click();
     await page.getByRole('heading',{name:'Getting started',exact:true}).waitFor();
     await page.getByRole('button',{name:'保存为标准手册源',exact:true}).click();
     const dialog=page.getByRole('dialog');
     await dialog.getByLabel('标准手册源名称',{exact:true}).fill('浏览器发布基线');
     await dialog.getByRole('button',{name:'确认保存为标准手册源',exact:true}).click();
     await dialog.getByText(/已成功保存为新的标准手册源/).waitFor();
     checks.push('project publication completes through the real browser and API');
     await page.keyboard.press('Escape');
     if(await dialog.count())await dialog.getByRole('button',{name:/关闭/}).click();
     await page.locator('.app-sidebar').getByRole('button',{name:'标准手册源',exact:true}).click();
     await page.getByRole('heading',{name:'浏览器发布基线',exact:true}).waitFor();
     const card=page.locator('.source-card').filter({hasText:'浏览器发布基线'});
     await card.getByRole('button',{name:/推送/}).click();
     await page.getByLabel('目标分支名').waitFor();
     assert.ok(await page.getByRole('button',{name:'请先检查远端分支',exact:true}).isDisabled());
     checks.push('published baseline appears and push form requires preflight');
     await page.screenshot({path:path.join(input.work,'publish-push.png'),fullPage:true});
     assert.deepEqual(errors,[]);
     const result={status:'passed',checks,pageErrors:errors};fs.writeFileSync(path.join(input.work,'browser-report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
   }
   if(process.env.MF_CAPTURE_HELP==='1'){
     const output=path.resolve('frontend/public/help');
     const api=async(route,body)=>{const response=await fetch(input.url+'/api/v1'+route,{method:'POST',headers:{Authorization:'Bearer '+input.token,'Content-Type':'application/json'},body:JSON.stringify(body)});assert.ok(response.ok,await response.clone().text());return response.json();};
     const baseline=await api('/sources/import/local',{display_name:'演示标准手册',directory:input.source});
     await api('/projects',{name:'帮助操作演示项目',baseline_id:baseline.baseline_id});
     await page.reload();
     const capture=async(name)=>{await page.locator('.app-main').screenshot({path:path.join(output,name+'.png')});};
     await page.getByRole('heading',{name:'项目手册',exact:true}).waitFor();
     await capture('projects');
     for(const [label,name] of [['标准手册源','sources'],['Word 模板','templates'],['Git 服务配置','git-services'],['AI服务管理','ai-services'],['用户管理','users']]){
       await page.locator('.app-sidebar').getByRole('button',{name:label,exact:true}).click();
       await page.locator('.app-main h1').waitFor();
       await capture(name);
       if(name==='git-services'){
         await page.getByRole('button',{name:/共享推送仓库/}).click();
         await capture('push-targets');
       }
       if(name==='sources'){
         await page.getByRole('button',{name:/推送到 GitLab 演示标准手册/}).click();
         await page.getByLabel('目标分支名').waitFor();
         await page.getByRole('dialog').screenshot({path:path.join(output,'git-push.png')});
         await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();
       }
     }
     await page.locator('.app-sidebar').getByRole('button',{name:'项目手册',exact:true}).click();
     await page.getByRole('button',{name:'打开 帮助操作演示项目',exact:true}).click();
     await page.getByRole('heading',{name:'Getting started',exact:true}).waitFor();
     await capture('editor-overview');
     await page.getByRole('button',{name:'保存为标准手册源',exact:true}).click();
     await page.getByRole('dialog').screenshot({path:path.join(output,'publish-source.png')});
     await page.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click();
     await page.getByRole('button',{name:'Markdown 源码',exact:true}).click();
     const splitPreview=page.getByRole('button',{name:'分栏实时预览',exact:true});
     if(await splitPreview.count())await splitPreview.click();
     await capture('mdx-editor');
     for(const [label,name] of [['平台配置','platform-settings'],['批量替换','batch-replace'],['外部链接','external-links'],['图片资源','images'],['检查与导出','exports']]){
       await page.getByRole('button',{name:label,exact:true}).click();
       const dialog=page.getByRole('dialog');await dialog.waitFor();
       await dialog.screenshot({path:path.join(output,name+'.png')});
       await page.keyboard.press('Escape');
       if(await dialog.count())await dialog.getByRole('button',{name:/关闭/}).click();
     }
     console.log(JSON.stringify({status:'captured',pageErrors:errors}));return;
   }
   await page.getByRole('button',{name:'使用帮助',exact:true}).click();
   await page.getByRole('heading',{name:'使用帮助',exact:true}).waitFor();
   assert.equal(await page.locator('.help-nav button').count(),10);
   checks.push('administrator opens the help center and sees all nine categories');

   const search=page.getByLabel('搜索帮助');
   await search.fill('Windows 本机部署');
   await page.getByRole('button',{name:/Windows 与 Docker 部署下的导入差异/}).click();
   const article=page.locator('.help-article');
   const windowsRule=article.locator('li').filter({hasText:'Windows 本机部署'});
   await windowsRule.waitFor();
   assert.ok((await windowsRule.innerText()).includes('“Git 仓库”'));
   assert.ok(!(await windowsRule.innerText()).includes('上传 ZIP'));
   checks.push('search opens the deployment article and Windows guidance excludes ZIP upload');

   await page.getByRole('button',{name:'导出 PDF',exact:true}).click();
   const pdf=page.getByRole('dialog',{name:'导出帮助 PDF'});
   await pdf.getByLabel('完整帮助手册').check();
   await pdf.getByRole('button',{name:'生成打印版'}).click();
   await page.waitForFunction(()=>window.__helpPrintText.includes('使用帮助手册'));
   const printed=await page.evaluate(()=>window.__helpPrintText);
   assert.ok(printed.includes('导入凭据仍在标准源Git导入表单中配置'));
   for(const title of ['项目保存为标准手册源','配置共享推送仓库','推送标准手册源到 GitLab','MDX 分栏预览与组件编辑'])assert.ok(printed.includes(title));
   assert.ok(await page.locator('.help-print-root img').evaluateAll(images=>images.length>=16&&images.every(img=>img.complete&&img.naturalWidth>0)));
   assert.ok(printed.includes('当前会话和该账户的其他密码登录会话都会被撤销'));
   const printLinks=await page.evaluate(()=>window.__helpPrintLinks);
   assert.ok(printLinks.length>20);
   assert.ok(printLinks.every(link=>link.href.startsWith('#help-print-article-')&&link.target));
   await page.emulateMedia({media:'print'});
   const printLayout=await page.evaluate(()=>({
     host:getComputedStyle(document.querySelector('.help-print-host')).display,
     root:getComputedStyle(document.querySelector('.help-print-root')).display,
     appRoot:getComputedStyle(document.querySelector('#root')).display,
   }));
   assert.notEqual(printLayout.host,'none');
   assert.notEqual(printLayout.root,'none');
   assert.equal(printLayout.appRoot,'none');
   await page.emulateMedia({media:'screen'});
   await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
   checks.push('complete PDF print content is non-empty and the print stylesheet keeps its host visible');
   await pdf.getByRole('button',{name:'取消'}).click();

   await page.getByRole('button',{name:'标准手册源',exact:true}).click();
   await page.getByRole('heading',{name:'标准手册源',exact:true}).waitFor();
   await page.locator('.page-heading button[aria-label="查看帮助"]').click();
   await page.getByRole('heading',{name:'导入标准手册源',exact:true}).waitFor();
   assert.ok((await page.locator('.help-heading').innerText()).includes('返回标准手册源'));
   checks.push('context help opens the matching source-import article and preserves a return path');

   await page.getByRole('button',{name:'退出工作空间',exact:true}).click();
   await login('browser-viewer',input.viewerPassword);
   await page.getByRole('button',{name:'使用帮助',exact:true}).click();
   await page.getByRole('heading',{name:'使用帮助',exact:true}).waitFor();
   await search.fill('生成任务 快照 下载');
   await page.getByRole('button',{name:/生成任务、快照与下载/}).click();
   await page.getByText('只读用户可以查看状态并下载已生成文件',{exact:false}).waitFor();
   checks.push('viewer guidance clearly distinguishes download access from generation permission');

   await page.getByRole('button',{name:'导出 PDF',exact:true}).click();
   const viewerPdf=page.getByRole('dialog',{name:'导出帮助 PDF'});
   assert.ok(await viewerPdf.getByLabel(/包含管理员主题/).isDisabled());
   checks.push('viewer PDF export cannot include administrator-only topics');
   assert.deepEqual(errors,[]);
   await page.screenshot({path:path.join(input.work,'help-center.png'),fullPage:true});
   const result={status:'passed',checks,pageErrors:errors};
   fs.writeFileSync(path.join(input.work,'browser-report.json'),JSON.stringify(result,null,2));
   console.log(JSON.stringify(result));
 }catch(error){
   await page.screenshot({path:path.join(input.work,'failure.png'),fullPage:true});
   throw error;
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exit(1);});
