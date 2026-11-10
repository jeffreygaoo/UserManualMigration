# 技术设计｜项目手册工厂（建议架构与接口草案）

> 本文是建议方案；不要假定真实标准仓库只有 `docs/` 或 `sidebars.js`，必须通过 POC 验证 Docusaurus 版本及配置。

## 1. 架构原则

- 标准手册源码仓库**只读**；标准基线快照**不可变**。
- 项目保存**差异**而不是长期维护整套独立标准副本；最终导出时物化完整项目。
- Docusaurus ZIP 与 Word **从同一已渲染、已校验的结构化中间产物**生成。
- 目录选择、Git 下载、文档解析、预览、生成任务与产物下载相互隔离。
- 任何上传、Clone、Node 构建均当作不可信输入处理。

## 2. 推荐技术栈（可根据团队调整）

- 前端：React + TypeScript + Ant Design；编辑器 Tiptap（或其他可定制编辑器）。
- 后端：Python + FastAPI；PostgreSQL；对象存储可先用受控本地文件存储，扩展到 MinIO。
- 源码：Git；静态站点：现有 Docusaurus 工具链；DOCX：Pandoc + Word reference template / python-docx 补充处理。
- 任务：独立后台 worker，V1 使用数据库任务表即可。按文件大小、构建时间、重试条件设置上限。

## 3. 模块划分

```text
backend/
  app/
    api/                  # sources/projects/manuals/exports
    core/                 # settings, security, logging
    models/               # DB models & schemas
    services/
      source_import/      # local / git adapters
      docusaurus/         # project detection, sidebar & MDX analysis
      baseline/           # immutable snapshots
      overlay/            # project change application
      assets/             # image references, uploads
      validation/         # links, images, syntax, build
      export/             # materialize Docusaurus, Word conversion
    workers/              # background generation
frontend/
  src/pages/
    Sources/
    Projects/
    ProjectEditor/
    Export/
  src/components/
    DocsTree/
    ChapterEditor/
    AssetPicker/
    DiffView/
storage/
  baseline/               # normalized read-only snapshots
  project-content/        # overrides & assets
  exports/                # immutable batches
```

上述为建议目录，不是强制模板；Codex 在创建代码前应先列出实际仓库结构并征求技术栈取舍（如果已有代码则优先融入）。

## 4. 源码导入接口

### 4.1 本地目录导入

`POST /api/v1/sources/import/local`

```json
{
  "display_name": "标准云计算平台手册",
  "directory": "/authorized/manuals/cloud-docs"
}
```

`directory` 仅指**服务端可读取且已授权**的路径。必须对路径做规范化、白名单根目录校验、符号链接/路径逃逸检查、文件大小与数量限制，并拒绝将敏感目录作为手册源。

纯 Web 用户想从自己电脑导入目录时，需要另外支持 ZIP 上传：`POST /api/v1/sources/import/upload`，或者使用桌面包装器。ZIP 解包要防 Zip Slip、符号链接及解压炸弹。此项是部署形态适配能力。

### 4.2 Git 导入

`POST /api/v1/sources/import/git`

```json
{
  "display_name": "标准云计算平台手册",
  "repository_url": "https://git.example.com/docs/cloud-manual.git",
  "ref": "v4.10.0",
  "credential_id": null
}
```

- Git URL 限制协议及可信仓库主机、受控网络访问，防止 SSRF。
- 私有仓库用 `credential_id` 引用安全凭据，Token/私钥不入库明文、不出现在日志。
- 限制 Clone 时间/大小/子模块/LFS 行为；默认不自动执行 git hooks、自定义项目脚本。
- 必须 resolve ref → **固定 Commit SHA**；每次导入生成基线 ID。
- Clone 目录为隔离的临时区，成功校验后转为只读快照。

### 4.3 统一导入响应

```json
{
  "source_id": "src_001",
  "baseline_id": "base_001",
  "source_type": "git",
  "resolved_revision": "<commit-sha-or-local-content-hash>",
  "validation": {
    "status": "passed_with_warnings",
    "blocking_errors": [],
    "warnings": ["custom MDX component needs Word adapter"]
  }
}
```

附加接口：

- `GET /api/v1/sources`：来源清单。
- `GET /api/v1/baselines/{id}`：基线信息、章节树、导入报告。
- `POST /api/v1/sources/{id}/refresh`：新增快照（不要原地覆盖旧基线）。

## 5. Docusaurus 解析策略

1. 检测 Docusaurus 项目根、配置及 `package.json`，识别多文档插件和自定义文档路径。
2. 解析 `docs` 的 Markdown/MDX 元数据、标题、文档 ID、图片路径、相对链接。
3. 解析 Sidebar 配置/自动生成目录以得到真实导航顺序；不能仅按文件路径排序。
4. 识别模块归属：优先显式模块映射规则，不能保证从目录自动准确推断。
5. 为文档和图片建立稳定内部 ID 与引用索引，保留未识别组件的原样数据。
6. 建立受支持 MDX 组件矩阵；转换不了 Word 的内容必须出具明确警告/阻断，禁止悄悄丢弃。

## 6. 数据模型（逻辑实体）

```text
Source(id, name, type, url_or_reference, created_by)
Baseline(id, source_id, version_label, commit_or_hash, storage_ref, parsed_manifest, status)
ProjectManual(id, name, customer, platform_name, baseline_id, status, updated_at)
ProjectVariable(id, project_id, key, value)
DocumentOverride(id, project_id, doc_id, op, content_ref, order_info, revision)
AssetOverride(id, project_id, asset_id, blob_ref, mime_type, checksum)
ProjectRevision(id, project_id, revision_no, manifest_ref, created_at)
ExportJob(id, project_id, revision_id, requested_outputs, state, started_at, finished_at)
ExportArtifact(id, job_id, kind, storage_ref, checksum, state, diagnostics_ref)
AuditEvent(id, actor_id, project_id, action, object_ref, timestamp)
```

约束：`Baseline` 快照不可变；`ExportJob` 引用固定 `ProjectRevision`；项目内容修改时不会重写历史导出批次。新增章节的 doc_id 必须唯一。

## 7. 项目编辑 API 草案

- `POST /api/v1/projects`：创建项目，指定 `baseline_id`。
- `GET /api/v1/projects/{id}`：项目元数据及当前 revision。
- `GET /api/v1/projects/{id}/tree`：最终目录，包含继承/覆盖/新增/移除标记。
- `GET /api/v1/projects/{id}/docs/{doc_id}`：原始基线内容、项目覆盖、最终预览。
- `PUT /api/v1/projects/{id}/docs/{doc_id}`：编辑覆盖内容，携带 `expected_revision` 避免覆盖他人编辑。
- `POST /api/v1/projects/{id}/ops`：提交 REMOVE / ADD / REORDER / RESTORE 等操作。
- `PUT /api/v1/projects/{id}/variables`：项目变量。
- `POST /api/v1/projects/{id}/assets`：资源上传，返回资源 ID。
- `GET /api/v1/projects/{id}/validation`：预览与检查结果。
- `POST /api/v1/projects/{id}/exports`：固定快照并启动导出任务。
- `GET /api/v1/exports/{job_id}`：任务和各产物状态。
- `GET /api/v1/exports/{job_id}/artifacts/{kind}`：下载，须校验权限。

以上路径/字段为设计草案，需在 OpenAPI 中正式定义请求、响应及错误码。

## 8. 合并引擎与统一中间层

建议的处理顺序：

```text
加载固定 Baseline
  → 解析文档与真实 sidebar
  → 应用模块移除、章节 ADD/REMOVE/OVERRIDE/REORDER
  → 渲染项目变量（不能盲改代码和 URL）
  → 合并项目资源映射
  → 构建最终导航/章节 AST 和引用索引
  → 检查缺图、断链、无法映射组件
  → 固定 ProjectRevision
  ├── Docusaurus 工程物化与 ZIP
  └── Word 专用静态化/映射与 DOCX
```

V1 推荐保留 Markdown/MDX 源与解析 AST 的双重表示：源码导出优先保留组件兼容性，Word 使用已定义映射适配器。不要强迫一个普通富文本编辑器无损还原所有 MDX 代码。

## 9. Docusaurus 导出策略

- 从固定基线创建独立构建工作区，再应用差异和资源变更。
- 保留构建所需 `package.json`、锁文件、配置、主题、插件和静态资源；生成项目 README。
- 忽略 `.git`、`node_modules`、构建缓存、凭据、内部 CI token、私有测试资源等非交付内容；建立可审计排除/包含清单。
- 导出包内部可包含 `manual-build-manifest.json`（源基线、项目修订、构建说明、不含密钥）。
- 可选在受控容器/沙箱中安装已有依赖、执行构建验证。**执行项目脚本等于执行代码，必须有隔离、资源和网络限制**；不要在 API 主进程直接运行未知脚本。
- 不假设任何客户机器都具备同一 Node/包管理器环境；README 指明实际环境需求。

## 10. Word 导出策略

- 从统一章节树导出 Word 专用的 Markdown/Pandoc AST 或中间表示，不直接转换线上 HTML 页面截图。
- 使用参考 DOCX 控制样式；图、表、代码块、提示框提供显式映射。
- Tabs 展开为子标题/分节；无法静态化的交互组件记录不兼容项。
- 目录、页眉、页脚、封面、图表标题由模板与后处理实现并验证。
- 保证章节顺序、关键文本、图片与 Docusaurus 项目一致。

## 11. 校验、错误分级与日志

- **BLOCKER**：源码不完整、路径越界、配置不可解析、缺失必须资源、结构冲突、生成不可用。
- **WARNING**：可能存在未替换的标准截图、无法完整还原的交互 MDX、被移除模块的外部引用、某些格式降级。
- **INFO**：导入源、Commit/hash、变更摘要、文件大小与数量。
- 错误对象包含：`code`、`severity`、`message`、`file`、`doc_id`、`suggested_action`。
- 产物各自独立结果，允许只重试失败项，但必须使用原先的 ProjectRevision。
- 不在日志记录 Git Token、SSH 私钥、内部页面凭据或客户敏感数据。

## 12. POC 验证清单

- [ ] 用真实标准仓库成功导入本地目录。
- [ ] 用同一仓库 Git URL 导入并固定 Commit。
- [ ] 检测真实 Docusaurus 版本、docs 目录和 sidebar。
- [ ] 枚举 MDX/React 自定义组件、提示框、Tabs、图片路径。
- [ ] 移除模块、修改章节、替换图片后成功构建 Docusaurus。
- [ ] 生成可打开的 Word，标题、目录、表格、截图位置可接受。
- [ ] 测试源码包不泄漏密钥、仓库历史、内部构建产物。

账号登录：仅使用密码登录签发的8小时数据库会话，MF_ACCOUNTS 仅保留历史身份登记用途。users.is_system 标识内置 systemuser，所有账户变更路径拒绝修改此身份；密码通过本机交互初始化一次，不提供远程初始化或修改接口。

项目删除通过 projects.status=deleted 保留身份与审计归属，统一项目授权入口拒绝访问，列表过滤已删除项目。project_deletions 持久化交付目录清理队列；先提交逻辑删除，再安全清理文件，worker重试未完成清理。

浏览器认证采用HttpOnly/SameSite=Strict Cookie，HTTPS时Secure；/me返回当前身份供启动恢复，登录响应不暴露令牌。写请求校验Origin/Fetch Metadata，无Origin的Cookie写请求要求应用自定义头。数据库会话摘要、有效期与逐请求用户状态校验沿用原实现。

外部链接管理采用静态源码范围定位，不执行MDX或发起网络请求。引用ID绑定文章源码摘要及位置，预览与应用重新计算并检查项目修订号，写入沿用原子覆盖操作和历史快照机制。引用式链接按用法转换为独立内联目标以隔离共用定义和图片。
## Windows 与 Compose 运行边界（0.6.0）

统一入口 `MF_CONFIG_FILE` 读取格式版本为 1 的非敏感 JSON，环境覆盖后重新校验；账号密码不放入配置。Windows 只监听回环地址，启动器用 Job Object 管理 API、worker 及导出子进程；服务器以独立容器运行 API 与 worker，共享本机数据目录，首版不支持多主机写 SQLite。

凭据接口沿用按用户隔离的读取、写入、删除能力，Windows 使用系统凭据管理器，服务器使用外置 Fernet 主密钥加密的独立凭据数据库。主密钥不进入镜像或数据备份。运行进程持共享租约，停机维护需独占租约；维护模式先拒绝新写请求，再排空队列。备份记录文件摘要，恢复校验后写入新目录并切换数据指针，保留旧目录。较新数据结构拒绝由旧程序打开。
