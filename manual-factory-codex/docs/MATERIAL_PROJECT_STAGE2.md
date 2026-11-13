# 素材上传与后台解析：阶段二

本阶段完成 T04～T07，以及文件夹/ZIP 批量导入后端。仅更新本地 127.0.0.1:8766 测试环境，不部署服务器。素材库列表、上传弹窗和预览页面属于阶段三，当前通过接口测试。

## 实现范围

- 上传 DOCX、Markdown、TXT、PNG、JPEG、WebP；保存不可变原件、校验值和版本。
- 个人素材仅本人可读写；项目素材使用素材编写项目成员权限。管理员不自动读取其他用户的个人素材。
- 上传后返回 queued，由独立 worker 解析，不在上传接口中解析 Word 或解码图片。
- DOCX 提取标题级别、段落、列表标记、常见表格、内嵌图片、相邻题注，保留正文位置索引。
- 文本优先 UTF-8，兼容 GB18030，并记录编码提示；Markdown 保留正文语法和行号，识别标题。
- 图片验证格式、尺寸和完整性，生成缩略预览，原图保留。
- 同一素材上传新版本，旧版本及旧解析结果保持可查询；重新解析生成新的任务和结果快照。
- 支持目录上传批次：每个文件提交相对路径，目录结构存为元数据，不用客户端路径生成磁盘目录。
- ZIP 先保存原件再后台校验解压；保留目录，逐项导入支持格式，不支持项逐项列出；不递归解压嵌套压缩包。
- ZIP 重试复用已导入的文件版本，不重复创建；单文件解析失败可独立重试。
- 同批次 Markdown 常见内联图片引用可定位到图片版本和解析图片 ID，包含 pending/missing/unsafe 等状态；不联网获取外链。

新素材和解析结果不会修改正式文章，也不会改变项目内容修订。将图片采用到文章、依据素材生成文章和 Word 交付仍是后续阶段。

## API

所有接口必须认证。Cookie 写请求要求同源，缺少 Origin 时带 `X-Requested-With: ManualFactory`。

| 方法和路径（省略 /api/v1） | 用途 |
|---|---|
| GET /materials?project_id=… | 列出个人或指定项目素材及版本摘要 |
| POST /materials/upload?filename=… | 原始二进制上传，返回任务；ZIP 返回导入批次 |
| POST /materials/batches | 创建文件夹上传批次，body 为 name、可选 project_id |
| GET /materials/batches/{id} | 查询导入阶段、逐项提示和每个文件最新解析状态 |
| POST /materials/batches/{id}/complete | 结束文件夹上传，关闭后不接受新文件 |
| POST /materials/batches/{id}/retry | 重试失败或部分完成的 ZIP 导入 |
| GET /materials/batches/{id}/original | 下载 ZIP 原件；文件夹没有 ZIP 原件 |
| GET /materials/versions/{id}/original | 下载指定文件原件 |
| GET /materials/versions/{id}/parse | 查询最新任务状态、诊断、内容块、图片摘要 |
| POST /materials/versions/{id}/parse | 创建重新解析任务，已有活动任务时返回 409 |
| GET /materials/versions/{id}/images/{image_id} | 缩略图；thumbnail=false 获取原图 |

单文件上传可附加 `project_id`、`material_id`（上传新版本）、`batch_id` 和 `relative_path`。ZIP 自动创建新批次，不与这些目录参数混用。相同目录批次内路径重复时拒绝，原件不覆盖；不同目录同名文件可共存。没有指定 material_id 的同名独立上传创建新素材。

内容预览支持 `offset`、`limit`（最多 200 块），可指定 `job_id` 查看历史解析快照。诊断返回代码，不返回解析器堆栈、文件正文或服务器绝对路径。

ZIP 批次 state 表示解压导入进度；entries 中的 state 表示文件解析进度，解压完成不代表所有文件已解析完成。文件夹在 complete 前为 open，文件可以同时排队解析。

## 资源与安全边界

| 项目 | 限制 |
|---|---|
| 单文件 | 20 MiB，空文件拒绝 |
| ZIP 原件 | 128 MiB |
| 单个目录/ZIP 批次 | 200 文件、原文件合计 200 MiB、最多 12 层路径 |
| ZIP 目录及文件条目 | 总计最多 500 条 |
| DOCX 解压 | 100 MiB、3000 条目 |
| XML 单部分 | 10 MiB，禁用 DTD、实体及联网解析 |
| 图片 | 40MP，最多 200 种 DOCX 插图，相同二进制去重存储，不支持动画、多帧或不受支持格式 |
| 解析内容 | 最多 20000 块、5 MiB 内容字符预算 |
| 解析并发 | 全进程共享最多 1 个素材任务 |
| 单文件解析及 ZIP 解压 | 独立可信 Python 子进程，60 秒超时；Linux 限制地址空间及 CPU |

上传按实际接收字节计数，不信任 Content-Length；先鉴权，再流式落盘，使用应用磁盘预算，出错删除临时文件并释放预算。所有真实文件地址使用平台生成的存储键，拒绝链接路径、目录穿越、重复别名、加密 ZIP 和特殊文件。

DOCX 不执行宏、嵌入对象或脚本；不启动 Word/LibreOffice；外链图片只提示、不联网。压缩包中的嵌套 ZIP、可执行文件等跳过并列出原因。API 下载原件使用 attachment 和 nosniff。

worker 持有数据库租约并核对 claim；任务失去租约或上传者失去写权限时，不提交解析结果。过期解析任务标记 MATERIAL_INTERRUPTED，可手动重试；ZIP 中断后最多自动尝试 3 次，已导入项保持幂等。

## 格式限制

此功能提取编写依据，不复刻原 Word 排版。列表编号、合并/嵌套表格、浮动图形、修订、域、页眉页脚、脚注、批注、图表和嵌入对象等需要人工核对，返回明确诊断；unsupported 图像保留在原件中。部分内容提取成功时状态为 partial，严重损坏或超限为 failed。

Markdown 首期按文字块和标题保存，常见内联图片关联同批次资源；复杂引用式图片、HTML 和代码保留在原文，不执行，也不承诺转换为完整富文本。

阶段二未实现素材重命名、删除、个人素材复制到协作项目、搜索筛选和完整预览 UI（T08～T10）。目前只能由上传时确定个人/项目归属，不会悄悄公开个人资料。

## 本地启动与停止

```powershell
.\.venv\Scripts\python.exe scripts\start-material-test.py
```

延续阶段一的 `.local/material-phase1/storage`，保存既有本地项目；启动 API 和独立素材 worker。地址 `http://127.0.0.1:8766`，接口文档 `/docs`。默认不继承服务器配置、源目录、账户令牌或密钥，不启动网站构建或真实模型调用。

状态文件 `.local/material-phase1/status.json` 包含 API pid 和 worker_pid。停止前核对对应进程确实为本次本地 API/素材 worker，再分别执行 `taskkill /PID <pid> /T`，保留存储可继续测试。

现有通用 worker 在没有待执行交付时也可处理素材任务；专用素材 worker 用于本地独立开发。数据库 claim 避免两者重复处理。正式发布前另行验证部署资源和进程编排，本阶段不更新服务器。

## 验证命令

```powershell
.\.venv\Scripts\python.exe -m unittest tests.test_material_ingestion tests.test_material_projects -q
.\.venv\Scripts\python.exe -m unittest discover -s tests -q
```

测试使用合成 DOCX、图片和压缩包，覆盖内容、原件、版本、权限、路径、实体、ZIP 特殊条目、超时、失去租约、伪造长度及配额释放，不调用真实模型。

本次验证：完整后端363项通过；阶段一与二专项25项通过；ZIP隔离后的最终素材专项18项通过；本地API与独立worker的实际HTTP ZIP上传、解压、Word文字/插图/题注、缩略图、Markdown相对图片和原件一致性验证通过。未调用真实模型，未部署服务器。
