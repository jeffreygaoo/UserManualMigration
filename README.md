# 一册（ManualManager）｜项目手册与需求规格交付平台

> 当前正式版本：**V1.2.0**（数据结构 `Schema 8` · 配置格式 `1`）

**一册**面向企业交付团队，将**标准文档资产维护**与**客户项目定制交付**统一到同一工作台，支持「**需求规格说明书（PRD）**」与「**用户操作手册（Docusaurus / Word）**」两条交付主线，所有交付均基于不可变内容快照，保障版本可追溯、同源一致、不污染标准基线。

---

## 核心能力

### 1. 统一项目管理（Project Hub）
- 同一客户项目容器内集中管理 **需求规格**、**用户手册** 与 **成员权限**；
- 支持独立创建需规项目、用户手册项目，或在同一项目下按需联动开启两套工作台；
- 内置角色与项目成员权限控制（超级管理员、管理员、编辑、只读查看），HttpOnly Cookie 会话与同源保护。

### 2. 需求规格说明（PRD）全流程
- **标准需求库**：按产品线与多级子模块路径维护标准子功能，支持多版本发布与只读历史回溯、未引用条目批量安全删除、自定义产品线字典管理；
- **Word 导入与审核**：上传历史 PRD `.docx` 后台异步解析，提供原文大纲预览、三段式内容缺失检测、跨模块同名冲突识别、**AI 智能拆分**、碎片合并与一键批量发布；
- **项目选配与沉浸式编写**：可折叠三态树形选配（支持选定历史版本与已纳入防重复）、左侧目录拖拽排序/跨级移动/移除本层上提/一键整理章节层级；右侧三段式一体化富文本编辑器支持复杂合并单元格表格、粘贴截图、`Ctrl+S` 保存、跨需求批量替换、来源版本对比升级与专注模式；
- **评审校验与冻结 Word 交付**：阻断项校验与一键跳转定位、按草稿修订号绑定评审记录、草稿版/正式版冻结快照生成 `.docx`，支持 1～8 级多级目录自动缩进与 LibreOffice 后台自动刷新页码。

### 3. 用户手册定制与交付
- **标准手册源**：支持上传 Docusaurus 工程 ZIP 或接入 Git 仓库固定标准基线，项目修改永不写回原仓库；
- **章节编辑与工具**：支持 Markdown/MDX 可视化与源码编辑、跨目录移动章节、批量替换、外部链接集中排查与替换、图片资源库、以及项目成果一键另存为新标准手册源；
- **同源导出与推送**：基于同一冻结快照输出 Docusaurus **源码 ZIP** 与多级目录 **Word DOCX**（支持自定义 Word 模板），支持历史交付版本对比与一键推送至目标 GitLab 仓库。

### 4. 共享 AI 辅助写作
- 管理员统一维护共享 AI 服务与模型列表（加密凭据持久化存储）；
- 支持用户手册 AI 新增/改写文章，以及 PRD 候选需求 AI 智能拆分与三段式正文 AI 补写。

---

## 界面预览

| 项目管理总览 | PRD 需求规格工作台 |
| :---: | :---: |
| ![项目管理](manual-factory-codex/frontend/public/help/projects.png) | ![PRD 工作台](manual-factory-codex/frontend/public/help/prd-workspace.png) |

| Word 导入与审核 | 用户手册编辑工作台 |
| :---: | :---: |
| ![Word 导入审核](manual-factory-codex/frontend/public/help/prd-import.png) | ![用户手册编辑器](manual-factory-codex/frontend/public/help/editor-overview.png) |

---

## 技术栈与目录结构

- **后端**：Python 3.14 · FastAPI · SQLite（WAL 模式，Schema 8）· `python-docx` · `lxml` · LibreOffice UNO（可选目录页码自动刷新）
- **前端**：React · TypeScript · Vite · TipTap 富文本与表格引擎 · Vitest
- **交付形态**：Docker Compose（Linux 服务端 `api + worker` 双容器）与 Windows 桌面安装包

```text
.
├── manual-factory-codex/          # 应用主工程
│   ├── manual_factory/            # FastAPI 后端、Worker、PRD/手册业务与 Word 渲染引擎
│   ├── frontend/                  # React + Vite 前端工作台与帮助中心
│   ├── deploy/                    # Docker Compose、server.json、manage.sh 运维脚本
│   ├── scripts/                   # 发布打包、校验与升级演练脚本
│   ├── tests/                     # 后端单元与集成测试套件
│   ├── docs/                      # 部署手册、版本规范、架构设计与 Backlog
│   └── VERSION                    # 当前正式版本号（1.2.0）
└── .github/workflows/             # CI 版本校验与打包流水线
```

---

## 快速开始

### 方式一：Docker Compose 服务端部署（推荐）

需要 Linux Docker Engine 与 Docker Compose 插件：

```bash
cd manual-factory-codex
sh deploy/manage.sh init    # 构建镜像、生成独立主密钥并初始化管理员密码
sh deploy/manage.sh start   # 启动 api 与 worker 容器
sh deploy/manage.sh status  # 检查服务健康状态
```

日常备份、在线升级与回退详见 [部署与运维文档](manual-factory-codex/docs/DEPLOYMENT.md) 及 [应用开发说明](manual-factory-codex/README.md)。

### 方式二：本地开发环境启动

```bash
# 1. 安装后端依赖
cd manual-factory-codex
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements-release.txt

# 2. 构建前端
cd frontend
npm ci
npm run build

# 3. 启动本地工作台（含内置 Worker）
cd ..
.venv/Scripts/python -m manual_factory.launcher --host 127.0.0.1 --port 8000
```

---

## 文档索引

- [应用开发与架构说明](manual-factory-codex/README.md)
- [Windows 与 Docker Compose 部署文档](manual-factory-codex/docs/DEPLOYMENT.md)
- [版本管理规范](manual-factory-codex/docs/VERSION_MANAGEMENT.md)
- [V1.2.0 发布说明](manual-factory-codex/docs/RELEASE_V1_2_0.md)
- [V1.2.0 服务器升级与回退手册](manual-factory-codex/docs/SERVER_UPGRADE_V1_2_0.md)
- [平台待办与迭代规划（Backlog）](manual-factory-codex/docs/BACKLOG.md)

---

## 开发协作约定

- `main` 保存经过验证的稳定代码，新功能与修复在独立分支开发并通过测试后合入；
- 提交信息遵循 `feat:` / `fix:` / `docs:` / `test:` / `chore:` 约定；
- 严禁向仓库提交任何 API Key、服务器凭据、主密钥（`master.key`）、`.env`、数据库文件（`.sqlite3`）或客户真实业务数据。
