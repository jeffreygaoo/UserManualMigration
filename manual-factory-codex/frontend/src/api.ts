const messages: Record<string, string> = {
    MATERIAL_COPY_REQUIRED:'请先将个人素材复制到项目，再关联使用。',MATERIAL_NOT_READY:'素材还未完成解析，请等待或检查解析结果。',MATERIAL_NOT_LINKED:'请先关联对应的素材版本，再采用插图。',MATERIAL_CONTENT_LIMIT:'章节数量或正文总量超过限制，请拆分手册。',

    MATERIAL_FILE_LIMIT:'文件为空或超过上传大小限制。',MATERIAL_TYPE_UNSUPPORTED:'不支持此素材格式，请选择Word、文本、图片或ZIP。',
    MATERIAL_BATCH_LIMIT:'批次超过文件数量或总体积限制。',MATERIAL_DUPLICATE_PATH:'批次中已有同名路径，原件未覆盖。',
    MATERIAL_CHANGED:'素材校验失败，请刷新后重新上传。',MATERIAL_PARSE_TIMEOUT:'解析超时，可缩小文件后重试。',

    WORD_TEMPLATE_IN_USE:'仍有项目使用此模板，请先切换关联项目的模板。',WORD_TEMPLATE_DELETED:'模板已删除，历史交付仍保留。',WORD_OUTLINE_DEPTH:'目录或正文标题超过Word九级限制，请减少嵌套后再导出。',
    IMPORT_METHOD_DISABLED:'当前部署不支持该导入方式，请重新加载页面并选择可用方式。',
    ZIP_UPLOAD_LIMIT:'ZIP 文件不能超过 128 MiB，请移除 node_modules、build 等生成目录后重新压缩。',
    ZIP_PROJECT_ROOT:'未找到唯一的完整 Docusaurus 工程。请将 package.json、docusaurus.config 和 docs 等一起打包，可保留一层外目录。',
    ARCHIVE_INVALID:'ZIP 已损坏、加密或包含重复路径、特殊文件，请重新打包。',PATH_ESCAPE:'ZIP 中含有不安全的文件路径，已拒绝导入。',
    SOURCE_LIMIT:'工程文件数量或展开大小超过限制，请移除依赖和构建目录。',
    MAINTENANCE:'系统正在升级或备份，暂时不能保存或创建任务，请稍后重试。',
    JOB_BUSY:'项目仍有排队或运行中的交付任务，请等待任务结束后再操作。',
    LINK_PREFIX_INVALID:'前缀需为有效外部网址，可包含目录路径，但不能包含查询参数或锚点。',LINK_NO_MATCH:'选中的引用没有匹配该前缀，或替换后网址未变化，请调整前缀和选择范围。',
    LINK_URL_INVALID:'请输入不含空白和凭据的有效外部网址，且须与原地址不同。',LINK_STALE:'链接引用或预览已变化，请重新扫描并预览。',LINK_LIMIT:'链接数量或文章大小超出限制，请减少单次修改范围。',
    USER_PROTECTED:'系统超级管理员受保护，不允许修改、禁用、重置或删除。',
    USER_EXISTS:'该用户名已存在，请使用其他名称。', LOGIN_RATE_LIMIT:'登录尝试过多，请等待5分钟后重试。',
    GIT_SERVER_INVALID:'请填写不含协议和路径的有效主机名与端口。',GIT_CA_INVALID:'CA 证书无效，请提供 PEM 格式的公开证书，不要填写私钥。',
    AI_MODELS_UNAVAILABLE:'该服务未提供模型列表，请手动填写模型ID。', AI_MODELS_INVALID:'模型列表格式不兼容，可手动填写模型ID。', AI_MODELS_LIMIT:'模型列表超出查询限制，可重试或手动填写。',
    AI_SCREENSHOT_LIMIT:'最多上传10张截图，每张须大于0且不超过10 MB；请移除不用的截图后重试。',
    AI_BODY_BOUNDARY:'模型修正后仍包含行动说明，请调整提示词或模型后重试。', AI_VISION_UNSUPPORTED:'模型拒绝图片输入，请确认模型支持视觉输入及图片限制，或移除截图重试。',
    AI_SELECTION_REQUIRED:'请选择共享AI服务和模型。',AI_SERVICE_UNAVAILABLE:'服务已停用或删除，请重新选择。',AI_MODEL_UNAVAILABLE:'模型未开放或已移除，请重新选择。',AI_SERVICE_CHANGED:'服务配置已变化，请重新选择后重试。',AI_MODEL_IN_USE:'模型仍被项目偏好使用，请先调整关联项目选择。',AI_SERVICE_EXISTS:'服务名称已存在。',AI_SERVICE_ENABLED:'请先停用服务，再确认删除。',AI_SERVICE_LIMIT:'共享AI服务数量已达到上限。',AI_CONFIGURATION_MOVED:'请前往AI服务管理配置共享服务。',
    AI_ENDPOINT_DENIED:'服务地址未通过网络安全检查，请由管理员检查AI服务管理中的地址与内网访问设置。',
    AI_REFERENCE_LIMIT:'参考文章内容过多，请减少篇数或选择较短的文章。', AI_CANCELLED:'已停止生成，文章未修改。',
    AI_DRAFT_LIMIT:'草稿达到数量或大小上限，请删除不再需要的候选后重试。', AI_DRAFT_CONFLICT:'其他窗口已修改这份草稿，请重新载入或另存一份。',
    WORD_TEMPLATE_INVALID:'模板格式或样式设置不受支持，请检查文件和填写内容。', WORD_TEMPLATE_LIMIT:'模板文件超过 2 MiB，请缩小文件后再上传。',
    WORD_TEMPLATE_MISSING:'模板版本不存在或冻结文件缺失，请检查模板存储。', WORD_TEMPLATE_CHANGED:'模板校验失败，已停止生成，请检查模板文件是否被修改。',
    WORD_TEMPLATE_ARCHIVED:'该模板已停用，请选择其他版本。',
    AI_NOT_CONFIGURED:'尚无可用共享服务或密钥不可用，请联系管理员配置AI服务。', AI_KEY_INVALID:'API Key 格式不正确，请重新填写。',
    AI_AUTH:'模型服务拒绝了密钥，请检查 API Key 是否有效。', AI_BALANCE:'模型账户余额不足，请充值后重试。',
    AI_RATE_LIMIT:'模型服务请求频繁，请稍后重试。', AI_PROVIDER_ERROR:'模型服务暂时不可用，或模型名称不正确。请检查配置后重试。',
    AI_TIMEOUT:'模型响应超时，文章未修改。可缩短要求后重试。', AI_NETWORK:'无法连接模型服务，请检查网络。',
    AI_BUSY:'已有 AI 请求正在执行，请等待完成后再试。', AI_OUTPUT_INVALID:'生成结果为空、不完整或格式不正确，请缩短要求后重新生成。',
    AI_STRUCTURE_CHANGED:'模型改动了受保护语法，结果未采用。请简化要求后重新生成。',
    AI_INPUT_LIMIT:'文章过长，暂不能整篇改写。', AI_CREDENTIAL_STORE:'无法访问系统凭据管理器，请检查当前 Windows 用户环境。',
    REFERENCE_CONFIRMATION_REQUIRED:'章节引用风险已变化，请重新检查后确认是否继续生成。',
    DELETE_CHANGED:'删除范围已变化，请重新预览并确认。', DELETE_CONFIRMATION:'请完整输入提示的删除确认文字。', ARTIFACT_DELETED:'该批次已删除，无法下载或重试生成。',
    UNAUTHORIZED: '登录已失效，请重新登录。', FORBIDDEN: '当前账户没有执行此操作的权限。', NOT_FOUND: '内容不存在，或你没有访问权限。',
    REVISION_CONFLICT: '其他操作已更新项目。你的修改仍保留，请先重新载入服务器版本，再决定如何合并。',
    MUTATION_CONFLICT: '保存请求标识已被使用且内容不同，请重新编辑后再保存。',
    NETWORK_ERROR: '网络连接异常，请检查网络后重试。',
    PATH_DENIED: '该目录不在管理员允许导入的范围内。', SOURCE_MISSING: '运行服务的电脑上找不到这个目录。',
    GIT_HOST_DENIED: '该 Git 主机尚未获得管理员授权。', GIT_URL_DENIED: '请使用不含凭据的 HTTPS Git 地址。',
    GIT_FETCH_FAILED: 'Git 访问失败，请检查仓库地址、分支或提交、网络，以及令牌的有效期和读取权限。',
    GIT_CREDENTIAL_INVALID:'Git 凭据格式不正确，用户名不能含冒号，凭据不能含换行。',
    GIT_BRANCH_INVALID:'分支名不合法，请使用字母、数字、/、-、_、. 组合且不要包含空格或特殊字符。',
    GIT_PUSH_CONFLICT:'远端分支存在更新提交，发生冲突，请切换新分支名或重试。',
    GIT_PUSH_CONFIRMATION_REQUIRED:'请先完成远端分支状态确认后再推送。',
    GIT_PUSH_FORBIDDEN:'当前凭证没有该仓库或目标分支的推送权限（可能为受保护分支）。',
    GIT_AUTH_FAILED:'Git 认证失败，请检查访问令牌是否有效、未过期且具备写入权限。',
    GIT_PUSH_TIMEOUT:'连接或推送远程仓库超时，请检查网络后重试。',
    GIT_TARGET_NOT_FOUND:'所选共享推送仓库不存在或已停用，请刷新后重试。',
    GIT_TARGET_CHANGED:'共享推送仓库配置在排队期间已变更，请重新检查远端分支后再提交推送。',
    JOB_LEASE_LOST:'推送任务租约已失效，系统已中止重复执行，请查看推送记录。',
    GIT_PUSH_FAILED:'Git 推送失败，请检查仓库地址、网络或服务证书配置。',
    VALIDATION_BLOCKED: '项目存在阻断问题，请先查看内容检查。', INPUT_INVALID: '填写内容不符合要求，请检查必填项和字段格式。',
    ASSET_INVALID: '图片无效或已损坏，请选择有效的 PNG、JPEG、GIF 或 WebP。', ASSET_LIMIT: '图片超过允许的大小。',
    PROJECT_ARCHIVED: '项目已归档，请先恢复项目。', SECRET_DETECTED: '内容疑似包含凭据，已停止保存。',
    RESTORE_ADDED: '新增章节没有标准版本，可从编辑器撤销本地修改或重新编辑。',
    REPLACEMENT_INVALID: '查找内容须为单行文字，替换前后不能相同；替换值不能含 Markdown 标记，可留空删除。',
    REPLACEMENT_STALE: '命中内容已变化，请重新预览后再替换。',
    REPLACEMENT_LIMIT: '命中超过 2000 处或章节过大，请缩小查找范围。',
    DOCUMENT_UNKNOWN: '选择的章节不在当前可操作范围内，请刷新项目后重试。',
    ASSET_NO_STANDARD: '这是项目上传图片，没有可恢复的标准版本。',
    SLUG_INVALID: '文章地址须以 / 开头，仅使用英文字母、数字、斜杠、连字符和下划线。',
    SLUG_CONFLICT: '文章地址已被使用，或属于其他文章的历史地址。请选择其他地址。',
    PRD_CANDIDATE_PUBLISHED: '该候选条目已发布，无法修改。',
    PRD_VERSION_IMMUTABLE: '已发布版本已锁定，不可直接修改，请先新建草稿版本。',
    PRD_IMPORT_VALIDATION_FAILED: '所选候选存在关键正文缺失等阻断问题，请补齐后再确认导入。',
    PRD_IMPORT_CONFLICT: '所选候选存在未确认的重名冲突，请在抽屉中确认更新目标或修改标题后再导入。',
    PRD_IMPORT_TARGET_CHANGED: '更新目标标准需求已发生版本变更，请核对最新版本后重新确认导入。',
    PRD_IMPORT_BATCH_BUSY: '批次正在排队或解析中，暂不可删除。',
    PRD_VERSION_CONFLICT: '编辑期间已有他人发布了新版本。你的当前输入已完整保留，请先查看最新已发布版本后再决定如何发布。',
    PRD_AI_SPLIT_STALE: '预览后候选正文块已发生变化，请重新生成拆分方案后再确认应用。',
    PRD_CODE_PREFIX_IMMUTABLE: '编号前缀创建后已锁定，不可修改。',
    PRD_PRODUCT_LINE_EXISTS: '产品线名称或编号前缀已存在，请更换后重试。',
    PRD_PRODUCT_LINE_IN_USE: '该产品线已关联标准需求、导入批次或目录节点，无法删除，请改为停用。',
    PRD_RULE_BUILTIN: '内置默认导入规则模板受保护，不可修改或删除，可复制为自定义模板后编辑。',
    PRD_RULE_IN_USE: '该导入规则模板已被历史导入批次引用，无法删除，请改为停用。',
    PRD_RULE_EXISTS: '导入规则模板名称已存在，请使用其他名称。',
    PRD_REQUIREMENT_IN_USE: '该标准需求已被项目引用，暂不支持物理删除，请改用归档。',
    WORKSPACE_ALREADY_ENABLED: '该工作区已开启，无需重复创建。',
    PROJECT_KIND_UNSUPPORTED: '当前项目类型不支持该工作区操作。',
    FEATURE_DISABLED: '当前部署未启用该功能。',
};
export class ApiError extends Error {
    public details?: Record<string, unknown> | null;
    constructor(
        public code: string,
        public status: number,
        message: string,
        details?: Record<string, unknown> | null,
    ) {
        super(messages[code] || message || '操作失败，请稍后重试。');
        this.details = details ?? null;
    }
}
export type DownloadProgress={loaded:number;total?:number};
export class Api {
    private imageCache = new Map<string, Blob>();
    private imageRequests = new Map<string, Promise<Blob>>();
    private imageBytes = 0;
    private imageActive = 0;
    private interactiveImages=new Set<string>();
    private imageQueue: {key:string;interactive:boolean;run:()=>void}[] = [];
    constructor(_token?: string) { }
    async raw(path: string, init: RequestInit = {}) {
        let response: Response;
        try {
            response = await fetch('/api/v1' + path, { ...init, credentials:'same-origin', headers: { 'X-Requested-With':'ManualFactory', ...init.headers } });
        }
        catch {
            if(init.signal?.aborted)throw new DOMException('Generation stopped','AbortError');
            throw new ApiError('NETWORK_ERROR', 0, '连接失败，请确认后端服务正在运行。');
        }
        if (!response.ok) {
            const data = await response.json().catch(() => null);
            if(response.status===401&&path!=='/me'&&!path.startsWith('/auth/'))window.dispatchEvent(new Event('session-expired'));
            throw new ApiError(
                data?.error?.code || 'HTTP_ERROR',
                response.status,
                data?.error?.message || '请求失败',
                data?.error?.details ?? null,
            );
        }
        return response;
    }
    async get<T>(path: string) { return (await this.raw(path)).json() as Promise<T>; }
    async send<T>(path: string, method: string, data: unknown, signal?: AbortSignal) { return (await this.raw(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal })).json() as Promise<T>; }
    uploadZip<T>(name:string,file:File,onProgress:(percent:number)=>void):Promise<T>{
        return new Promise((resolve,reject)=>{
            const xhr=new XMLHttpRequest();xhr.open('POST','/api/v1/sources/import/zip?display_name='+encodeURIComponent(name));
            xhr.setRequestHeader('Content-Type','application/zip');xhr.setRequestHeader('X-Requested-With','ManualFactory');xhr.timeout=300000;
            xhr.upload.onprogress=e=>{if(e.lengthComputable)onProgress(Math.round(e.loaded/e.total*100));};
            xhr.onerror=()=>reject(new ApiError('NETWORK_ERROR',0,'上传连接中断，请检查网络后重试。'));
            xhr.ontimeout=()=>reject(new ApiError('UPLOAD_TIMEOUT',0,'上传或校验超时，请稍后检查基线列表后再重试。'));
            xhr.onload=()=>{let data;try{data=JSON.parse(xhr.responseText);}catch{reject(new ApiError('HTTP_ERROR',xhr.status,'上传失败，请检查服务器上传大小限制。'));return;}
                if(xhr.status>=200&&xhr.status<300)resolve(data as T);
                else{if(xhr.status===401)window.dispatchEvent(new Event('session-expired'));reject(new ApiError(data?.error?.code||'HTTP_ERROR',xhr.status,data?.error?.message));}
            };xhr.send(file);
        });
    }
    uploadMaterial<T>(params:Record<string,string>,file:File,onProgress:(percent:number)=>void,signal:AbortSignal):Promise<T>{
        return new Promise((resolve,reject)=>{
            const xhr=new XMLHttpRequest();xhr.open('POST','/api/v1/materials/upload?'+new URLSearchParams(params));
            xhr.setRequestHeader('Content-Type','application/octet-stream');xhr.setRequestHeader('X-Requested-With','ManualFactory');xhr.timeout=300000;
            const abort=()=>xhr.abort();signal.addEventListener('abort',abort,{once:true});
            const finish=()=>signal.removeEventListener('abort',abort);
            xhr.upload.onprogress=e=>{if(e.lengthComputable)onProgress(Math.round(e.loaded/e.total*100));};
            xhr.onerror=()=>{finish();reject(new ApiError('NETWORK_ERROR',0,'上传连接中断；已完成的文件会保留，请刷新列表后再重试。'));};
            xhr.ontimeout=()=>{finish();reject(new ApiError('UPLOAD_TIMEOUT',0,'上传超时，请先刷新素材列表，确认是否已入库。'));};
            xhr.onabort=()=>{finish();reject(new DOMException('Upload stopped','AbortError'));};
            xhr.onload=()=>{finish();let data;try{data=JSON.parse(xhr.responseText);}catch{reject(new ApiError('HTTP_ERROR',xhr.status,'上传响应无法读取，请刷新列表检查结果。'));return;}
                if(xhr.status>=200&&xhr.status<300)resolve(data as T);
                else{if(xhr.status===401)window.dispatchEvent(new Event('session-expired'));reject(new ApiError(data?.error?.code||'HTTP_ERROR',xhr.status,data?.error?.message));}
            };if(signal.aborted){finish();reject(new DOMException('Upload stopped','AbortError'));}else xhr.send(file);
        });
    }
    async stream<T>(path:string,data:unknown,onEvent:(event:{type:string;text?:string;segment?:number;segments?:number;stage?:string})=>void,signal:AbortSignal):Promise<T>{
        const response=await this.raw(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal});
        if(!response.body)throw new ApiError('AI_NETWORK',0,'无法读取生成结果。');
        const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',result:T|undefined;
        const onAbort=()=>{void reader.cancel().catch(()=>{});};
        if(signal.aborted){onAbort();throw new DOMException('Generation stopped','AbortError');}
        signal.addEventListener('abort',onAbort,{once:true});
        try{while(true){
            let readResult:ReadableStreamReadResult<Uint8Array>;
            try{readResult=await reader.read();}
            catch(e){if(signal.aborted)throw new DOMException('Generation stopped','AbortError');throw e;}
            if(signal.aborted)throw new DOMException('Generation stopped','AbortError');
            const {value,done}=readResult;
            buffer+=decoder.decode(value,{stream:!done});buffer=buffer.replace(/\r\n/g,'\n');
            let end:number;while((end=buffer.indexOf('\n\n'))>=0){const frame=buffer.slice(0,end);buffer=buffer.slice(end+2);const data=frame.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');if(!data)continue;
                const event=JSON.parse(data);if(event.type==='error')throw new ApiError(event.error.code,400,event.error.message);if(event.type==='complete')result=event.result as T;else onEvent(event);
            }if(done)break;
        }if(signal.aborted)throw new DOMException('Generation stopped','AbortError');
        if(!result)throw new ApiError('AI_OUTPUT_INVALID',0,'生成中断，未返回完整候选文章。');return result;
        }finally{signal.removeEventListener('abort',onAbort);void reader.cancel().catch(()=>{});}
    }
    async image(project: string, id: string, standard = false, checksum = '', retry = false, full = false, thumbnail = false, interactive = false): Promise<Blob> {
        const key=JSON.stringify([project,id,standard,checksum,full,thumbnail]);
        if (retry && this.imageCache.has(key)) { this.imageBytes-=this.imageCache.get(key)!.size;this.imageCache.delete(key); }
        const cached=this.imageCache.get(key);if(cached)return cached;
        if(interactive)this.interactiveImages.add(key);
        const pending=this.imageRequests.get(key);if(pending){if(interactive){const queued=this.imageQueue.find(item=>item.key===key);if(queued){queued.interactive=true;this.wakeImages();}}return pending;}
        const task=(async()=>{
            if(full&&!retry){const reused=await this.reusableOriginal(project,id,standard,checksum);if(reused)return reused;}
            return this.loadImage(project,id,standard,full,thumbnail,interactive||this.interactiveImages.has(key),key);
        })().then(blob=>{
            const budget=16*1024*1024;
            if(blob.size<=budget){
                while(this.imageCache.size && (this.imageCache.size>=128 || this.imageBytes+blob.size>budget)){
                    const oldest=this.imageCache.keys().next().value!;this.imageBytes-=this.imageCache.get(oldest)!.size;this.imageCache.delete(oldest);
                }
                this.imageCache.set(key,blob);this.imageBytes+=blob.size;
            }
            return blob;
        }).finally(()=>{this.imageRequests.delete(key);this.interactiveImages.delete(key);});
        this.imageRequests.set(key,task);return task;
    }
    cachedImage(project:string,id:string,standard:boolean,checksum:string):Blob|undefined{
        for(const [full,thumbnail] of [[true,false],[false,false],[false,true]]){
            const found=this.imageCache.get(JSON.stringify([project,id,standard,checksum,full,thumbnail]));if(found)return found;
        }
    }
    private async reusableOriginal(project:string,id:string,standard:boolean,checksum:string):Promise<Blob|undefined>{
        if(typeof createImageBitmap!=='function')return undefined;
        for(const [thumbnail,limit] of [[false,1600],[true,480]] as const){
            const blob=this.imageCache.get(JSON.stringify([project,id,standard,checksum,false,thumbnail]));if(!blob)continue;
            try{const image=await createImageBitmap(blob);const original=image.width>0&&image.height>0&&Math.max(image.width,image.height)<limit;image.close();if(original)return blob;}catch{/* Invalid or unsupported cached images fall back to a fresh request. */}
        }
    }
    private wakeImages(){
        while(this.imageActive<4&&this.imageQueue.length){
            let index=this.imageQueue.findIndex(item=>item.interactive);
            if(index<0){if(this.imageActive>=3)return;index=0;}
            this.imageActive++;this.imageQueue.splice(index,1)[0].run();
        }
    }
    private async loadImage(project: string,id: string,standard: boolean,full: boolean,thumbnail: boolean,interactive:boolean,key:string): Promise<Blob> {
        await new Promise<void>(resolve=>{this.imageQueue.push({key,interactive,run:resolve});this.wakeImages();});
        const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
        try { return await (await this.raw(`/projects/${project}/images/${id}?standard=${standard}${full?'&full=true&compact=true':thumbnail?'&thumbnail=true':'&compact=true'}`,{signal:controller.signal})).blob(); }
        catch(e){if(controller.signal.aborted)throw new ApiError('IMAGE_TIMEOUT',408,'图片加载超时，请重试。');throw e;}
        finally {this.imageActive--;this.wakeImages();}
    }
    async downloadFile(path:string,fileName:string,onProgress:(p:DownloadProgress)=>void,init:RequestInit={}) {
        const response=await this.raw(path,init),length=Number(response.headers.get('Content-Length'));
        const encoding=response.headers.get('Content-Encoding');
        const total=length>0&&Number.isFinite(length)&&(!encoding||encoding==='identity')?length:undefined;
        let blob:Blob;
        if(response.body){
            const reader=response.body.getReader(),chunks:BlobPart[]=[];let loaded=0;onProgress({loaded,total});
            try{while(true){const {done,value}=await reader.read();if(done)break;chunks.push(value);loaded+=value.byteLength;onProgress({loaded,total});}}
            catch(e){await reader.cancel().catch(()=>{});throw e;}
            finally{reader.releaseLock();}
            blob=new Blob(chunks,{type:response.headers.get('Content-Type')||'application/octet-stream'});
        }else{blob=await response.blob();onProgress({loaded:blob.size,total});}
        if(init.signal?.aborted)throw new DOMException('Download stopped','AbortError');
        if(!blob.size)throw new ApiError('DOWNLOAD_EMPTY',502,'返回的文件为空，请重试或重新生成。');
        const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=fileName;a.hidden=true;document.body.appendChild(a);
        try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
    }
    async download(job:string,kind:string){return this.downloadFile(`/exports/${job}/artifacts/${kind}`,`用户手册.${kind}`,()=>{});}
}
