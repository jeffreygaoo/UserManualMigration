# 一册（ManualManager）｜应用源码与研发说明

> 当前正式版本：**V1.2.0**（`VERSION=1.2.0` · `Schema 8` · `配置格式 1`）

本目录包含 **一册** 平台的完整后端服务、前端工作台、Word 渲染引擎、Docker Compose / Windows 交付脚本及自动化测试套件。

---

## 核心模块一览

| 模块 | 后端主要文件 | 前端主要目录/文件 |
|---|---|---|
| 认证、权限与项目容器 | `api.py`、`auth.py`、`service.py`、`database.py` | `frontend/src/App.tsx`、`ProjectHub.tsx`、`Projects.tsx` |
| 需求规格说明（PRD） | `prd_api.py`、`prd_library.py`、`prd_project.py`、`prd_parser.py`、`prd_ai.py`、`prd_toc_normalize.py`、`prd_word.py`、`prd_worker.py` | `frontend/src/prd/`（`PrdLibrary.tsx`、`PrdImportReview.tsx`、`PrdWorkspace.tsx`、`PrdDeliveryPanel.tsx`、`PrdDictionary.tsx` 等） |
| 用户手册定制与交付 | `service.py`、`worker.py`、`word_renderer.py`、`word_fields.py`、`zip_import.py`、`git_push.py` | `frontend/src/Editor.tsx`、`Sources.tsx`、`ReleaseHistory.tsx`、`HistoricalComparison.tsx` |
| AI 服务与加密凭据 | `ai_service.py`、`ai_credentials.py`、`git_credentials.py`、`encrypted_secrets.py` | `frontend/src/AiServices.tsx`、`GitServices.tsx` |
| 帮助中心与运维工具 | `deployment.py`、`config.py` | `frontend/src/help/`、`deploy/manage.sh`、`scripts/` |

---

## 常用开关与环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `MF_CONFIG_FILE` | 空（开发模式） | 统一 JSON 配置文件路径（服务端默认 `/app/deploy/server.json`） |
| `MF_STORAGE` | 本地默认目录 | 数据存储根目录（数据库、快照、上传资产与导出产物） |
| `MF_ENABLE_PRD` | `1`（默认开启） | 控制「标准需求库 / 需求规格说明」模块开关（设为 `0` 关闭） |
| `MF_ENABLE_MATERIALS` | `0`（默认关闭） | 历史素材库模块开关（设为 `true` 恢复） |
| `MF_SKIP_WORD_FIELD_REFRESH` | `0`（默认开启刷新） | 设为 `1` 时跳过 LibreOffice 后台 Word 目录页码刷新 |

---

## 本地运行与测试

### 1. 运行后端测试

```bash
cd manual-factory-codex
python -m unittest discover -s tests -p "test_prd_*.py" -v
```

### 2. 运行前端测试与生产构建

```bash
cd manual-factory-codex/frontend
npm ci
npm test -- --maxWorkers=4
npm run build
```

### 3. 本地开发启动

```bash
cd manual-factory-codex
python -m manual_factory.launcher --host 127.0.0.1 --port 8000
```

---

## 打包与服务端部署

- **构建 Compose / Windows 发布包**：
  ```bash
  python scripts/build_release.py --compose --output release/1.2.0
  ```
- **Linux 服务端运维**：
  ```bash
  sh deploy/manage.sh init                        # 首次初始化与构建镜像
  sh deploy/manage.sh start                       # 启动 api + worker
  sh deploy/manage.sh backup                      # 停机全量备份
  sh deploy/manage.sh upgrade manual-manager:1.2.0 # 平滑升级（含备份与 Schema 迁移）
  sh deploy/manage.sh rollback <备份目录> <旧镜像>  # 应急回退
  ```

---

## 详细文档

- [部署与运维说明](docs/DEPLOYMENT.md)
- [V1.2.0 发布说明](docs/RELEASE_V1_2_0.md)
- [V1.2.0 服务器升级与回退手册](docs/SERVER_UPGRADE_V1_2_0.md)
- [版本管理规范](docs/VERSION_MANAGEMENT.md)
- [PRD 多级章节层级设计方案](docs/PRD_CHAPTER_HIERARCHY_DESIGN.md)
- [平台待办与迭代规划（Backlog）](docs/BACKLOG.md)
