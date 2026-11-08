# Phase 1 后端使用说明

本阶段提供本地运行的 FastAPI、SQLite 数据库及独立导出 worker。API 服务默认监听本机，未提供产品经理编辑 UI。Swagger 仅用于接口调试；正式 Web 工作台属于 Phase 2。

## 安装

在项目根目录运行：

```powershell
python -m venv .venv
.venv/Scripts/python.exe -m pip install -e '.[test]'
npm install --ignore-scripts
```

本轮开发环境的 .venv 已安装后端依赖，并继承 Codex 随附的文档依赖；独立电脑应按上面的完整安装方式创建环境。`requirements-backend-tested.txt` 记录本轮验证的后端版本。

## 服务端配置

配置由启动服务的人设置，API 客户端不能指定允许根目录、允许 Git 主机、角色、Node 路径或文件存储位置。

| 环境变量 | 含义 |
| --- | --- |
| MF_STORAGE | 数据库、基线、修订与产物根目录，默认 storage |
| MF_ALLOWED_ROOTS | JSON 数组，允许导入的运行机器目录，默认空 |
| MF_GIT_HOSTS | JSON 数组，允许访问的 HTTPS Git 主机，默认空 |
| MF_ACCOUNTS | JSON 数组，每项为 id、role、token；必填 |
| MF_NODE | 工具可信 Node 可执行文件 |
| MF_NODE_PACKAGES | 安装工具 marked 的 node_modules 目录 |
| MF_GIT | Git 可执行文件，默认 git |

账户角色为 admin、editor、viewer。令牌至少 24 个字符，每个账户和令牌必须唯一。令牌仅从环境读取，不存入数据库或导出内容。不要把真实令牌提交到配置文件或复制进命令日志。

下面在当前 PowerShell 内存中生成一个临时管理员账户，不回显令牌：

```powershell
$env:MF_ACCOUNTS = & .venv/Scripts/python.exe -c "import json,secrets; print(json.dumps([dict(id='local-admin',role='admin',token=secrets.token_urlsafe(32))]))"
$account = ($env:MF_ACCOUNTS | ConvertFrom-Json)[0]
$headers = @{ Authorization = 'Bearer ' + $account.token }
$env:MF_STORAGE = Join-Path (Get-Location) 'storage'
$env:MF_ALLOWED_ROOTS = ConvertTo-Json -InputObject @('D:/authorized/manuals') -Compress
$env:MF_GIT_HOSTS = ConvertTo-Json -InputObject @('git.example.com') -Compress
$env:MF_NODE = 'C:/trusted/node.exe'
$env:MF_NODE_PACKAGES = 'C:/trusted/node_modules'
```

请把目录和运行时改为本机实际路径。开发环境现有 Node/包目录可通过 Codex 依赖定位工具获得，不写死在项目代码里。

启动 API 与 worker：

```powershell
.\scripts\serve.ps1
```

服务地址为 `http://127.0.0.1:8000`，接口文档为 `/docs`，规范为 `/openapi.json`。Swagger 的 Authorize 使用环境中配置的 Bearer 令牌。脚本将 worker 隐藏启动，退出时停止本次 worker；Ctrl+C 可结束服务。

也可分别启动：

```powershell
.venv/Scripts/python.exe -m uvicorn manual_factory.api:create_app --factory --host 127.0.0.1 --port 8000 --no-access-log
.venv/Scripts/python.exe -m manual_factory.worker
# 仅处理一个任务后退出
.venv/Scripts/python.exe -m manual_factory.worker --once
```

API 和 worker 必须指向相同 MF_STORAGE；环境变量需要在对应进程启动前设置。没有 worker 时任务会持续 queued。

## API 闭环

1. 管理员调用 `POST /api/v1/sources/import/local`，提交 display_name、directory；或调用 `/sources/import/git`，提交 display_name、repository_url、ref。
2. 查看 `/baselines`，新建 `/projects`，提交 name、baseline_id，可附 customer、platform_name、remove_modules。
3. 使用 `/projects/{id}/tree` 获取章节 ID；`GET /docs/{doc_id}` 返回基线和最终源码；`PUT` 携带 expected_revision 和 content 保存覆盖。
4. `/ops` 接收带 expected_revision 的操作列表，支持 ADD、REMOVE、RESTORE、OVERRIDE、REORDER。新增 ID 由调用方生成并持久保存 `new_` 加 UUID 十六进制编号。
5. `/variables` 更新显式占位符映射；`/modules` 更新排除模块清单。project 的 customer/platform_name 当前是项目元数据，变量渲染需显式调用 variables 接口，不会自动替换标准品牌名称。
6. `/assets` POST 提交 expected_revision、resource、data_base64，定向替换已有 PNG/JPEG/GIF/WebP 资源。图片最多 10 MiB。GET 查看当前替换；DELETE `/assets/{asset_id}` 并提交 expected_revision 恢复标准图片。
7. `/validation` 分别返回通用诊断和 Word 兼容诊断，以及 can_export_zip/can_export_docx。它是内容预检，不代表站点构建或 Word 视觉审核通过。
8. POST `/projects/{id}/exports`，提交 expected_revision、outputs（zip/docx）；返回 202 和 queued 任务。worker 在独立进程处理。
9. GET `/exports/{job_id}` 查看各产物状态；GET `/artifacts/{zip|docx}` 下载成功产物。历史在 `/projects/{id}/exports`，冻结修订在 `/projects/{id}/revisions`。
10. POST `/exports/{job_id}/retry`，默认只重试失败产物。重试引用相同 snapshot，产生新 job，不读取当前草稿。

普通 Markdown 当前通过源码接口编辑；还没有安全的 HTML/富文本预览。复杂 MDX 原样保留，不能假定任何富文本编辑器都能无损重写。返回的 final_content 必须经过前端安全渲染，不要直接作为 HTML 注入。

## 权限与版本

- admin 可导入来源、管理所有项目并通过 `/projects/{id}/members` 授予已配置账户 read/write 权限。
- editor 可创建项目，管理自己创建或获得 write 授权的项目。
- viewer 只能访问获得授权的项目，不能编辑或提交导出任务。
- 所有已认证账户可查看标准基线；来源管理限管理员。无权访问的项目和对应产物返回 404。
- 编辑版本从 1 开始，每次成功内容、变量、范围或图片变更加 1。过期 expected_revision 返回 409 REVISION_CONFLICT；失败变更回滚。

错误统一为 `{ "error": { "code": "...", "message": "..." } }`。常见 HTTP 状态为 401 未认证、403 只读或角色限制、404 不可见、409 版本冲突/产物未就绪、413 请求过大、422 字段格式错误。部分产物失败不会删除成功产物。

## 持久化与任务

SQLite 使用 WAL、外键和 BEGIN IMMEDIATE 事务。project 保存差异配置，overrides/variables/assets/audit_events 保存对应记录。jobs 与 artifacts 分开记录状态，项目草稿状态不跟随导出任务混用。

任务提交时创建不可变 revisions/snapshot_ID；ZIP 和 DOCX 都从其中读取。worker 使用可续租 claim 获取任务，过期运行任务可被重新领取；旧 worker 不能覆盖新 claim 的结果。磁盘上的历史文件仍可被本机管理员修改；读取和下载时会进行摘要校验。

当前文件快照先落盘，再提交数据库，进程在两步之间退出可能产生无引用快照；尚未实现自动清理。SQLite 版本为 1，只提供新建结构；升级迁移工具、PostgreSQL、完整 SSO、长期令牌轮换和公网部署加固不在本轮完成范围。

## 测试与演示

```powershell
$env:FACTORY_TEST_NODE = $env:MF_NODE
$env:FACTORY_TEST_PACKAGES = $env:MF_NODE_PACKAGES
.venv/Scripts/python.exe -m unittest discover -s tests -v
$env:PYTHONPATH = (Get-Location).Path
.venv/Scripts/python.exe scripts/http_demo.py --work .poc/phase1-demo-new --node $env:MF_NODE --node-packages $env:MF_NODE_PACKAGES
```

HTTP 演示会在随机本机端口短暂启动 API，使用临时令牌，通过独立 worker 完成合成样例导出与双文件下载；结束后自动停止 API。结果仅记录任务 ID、状态和校验结果，不保存令牌。演示 .poc 目录被版本管理忽略。它不运行 Docusaurus 构建，DOCX 也未做视觉验收。
