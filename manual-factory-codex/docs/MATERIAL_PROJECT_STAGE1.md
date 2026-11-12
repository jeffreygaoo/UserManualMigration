# 素材编写项目：阶段一基础

本阶段完成 T01～T03：项目类型、数据库结构、独立内容服务。仅本地开发测试，不发布服务器，不修改服务器数据库。

## 已实现

- `standard`：既有标准手册项目，继续使用固定基线和 Overlay。
- `material`：无标准基线，使用独立章节表，交付能力声明仅为 `docx`。
- 两类项目共用创建者、成员、项目改名、归档和删除能力。
- 默认 `/projects` 仍只列标准项目，素材项目通过 `/material-projects` 单独查询。
- 独立章节内容读写、稳定 ID、多级父子关系、循环与跨项目校验、项目修订冲突、事务审计。
- 素材项目调用现有标准目录、标准正文、AI、图片和交付服务时返回 `PROJECT_KIND_UNSUPPORTED`，不尝试读取不存在的基线。

阶段一不提供素材上传/解析、文件夹和 ZIP 导入、完整项目工作台、AI 素材编写或 Word 导出。`outputs=['docx']` 表示规划中的交付边界，不代表本阶段已能生成交付。

## 数据结构

数据库升级至 schema 2。`projects` 新增 `project_kind`，`baseline_id` 可空；CHECK 约束保证 standard 必须有基线、material 必须没有基线。

新增表：

| 表 | 用途 |
|---|---|
| materials | 素材归属、个人/项目范围、名称和删除标记 |
| material_versions | 原文件版本、校验值、大小及受控存储键 |
| material_parse_jobs | 解析器版本、任务状态、租约及重试次数 |
| material_blocks | 按解析任务固定的文字/表格/图片块及定位信息 |
| material_images | 图片位置、校验值、尺寸及题注 |
| project_materials | 项目关联的文件版本及解析批次 |
| material_chapters | 独立章节、正文、层级、排序和修订号 |
| material_generation_sources | 模型调用、章节、素材版本和内容块的关联 |

当前没有开放素材版本更新接口。后续版本及解析结果应采用新增记录，不原地覆盖；文件访问、解析和版本管理属于阶段二及三。

旧库首次启动升级前，自动通过 SQLite backup 生成 `before-material-schema-*.sqlite3`。重建 projects 表、创建新表、外键检查和版本更新在同一事务完成。失败回滚；重复启动不重复迁移。保留原项目、基线、修订、成员、资产和交付的 ID。

旧 schema 1 程序拒绝 schema 2 数据。不要使用此分支启动生产数据库。回退应恢复匹配的升级前备份与旧代码，不用旧程序直接打开新库。包及镜像的 schema 元数据已同步为 2；本阶段不制作、不部署正式发布包，正式发布前仍需验证离线升级/回退。

## 本地测试环境

在项目目录执行：

```powershell
.\.venv\Scripts\python.exe scripts\start-material-test.py
```

默认地址 `http://127.0.0.1:8766`，交互式接口文档 `http://127.0.0.1:8766/docs`。

专用数据库、运行日志及进程信息存放在 `.local/material-phase1/`。不读取现有 trial-storage、服务器配置、源目录和密钥；仅监听本机，不启动导出 worker，不连接模型。

登录现有首页后可在同源接口文档中测试 Cookie 会话。写请求需要 `X-Requested-With: ManualFactory`，或使用已授权会话的 API 调用方式。Swagger 对 Cookie 写请求不会自动补该头，建议通过首页登录后在浏览器控制台执行下面示例。

```javascript
const response = await fetch('/api/v1/material-projects', {
  method: 'POST',
  headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ManualFactory'},
  body: JSON.stringify({name: '运营手册测试', audience: '运营人员', purpose: '操作指导'})
});
const project = await response.json();
console.log(project);
```

可通过 `GET /api/v1/material-projects` 查询项目，`GET /api/v1/material-projects/{id}/content` 查询空内容树。

`PUT /api/v1/material-projects/{id}/content` 使用整树保存作为阶段一服务接口：

```json
{
  "expected_revision": 1,
  "chapters": [
    {
      "id": "mch_11111111111111111111111111111111",
      "parent_id": null,
      "title": "用户管理",
      "node_kind": "article",
      "position": 0,
      "content": "测试正文"
    }
  ]
}
```

遗漏的旧节点逻辑移除，重新提交相同 ID 可恢复；不允许跨项目复用 ID。最多 1000 个节点，最多 9 层；分组节点不带正文。保存必须提交最新项目修订，过期返回 409。后续工作台可以在此内容服务上增加单节点操作和更细粒度历史。

停止本地测试时先读取 `.local/material-phase1/status.json` 并核对本次 PID，再执行 `taskkill /PID <pid> /T`。不要按端口停止其他试用服务。保留测试存储可继续使用同一数据库。

## 验证

```powershell
.\.venv\Scripts\python.exe -m unittest tests.test_material_projects -q
.\.venv\Scripts\python.exe -m unittest discover -s tests -q
```

完整测试涉及转换功能时，按现有开发环境配置 `FACTORY_TEST_NODE` 和 `FACTORY_TEST_PACKAGES`。不调用真实付费 AI，不修改客户原始手册。

本次验证：完整后端350项通过；新增及最终加强的阶段一专项7项通过；前端27项通过；既有标准工作台章节移除/恢复浏览器验证通过；127.0.0.1:8766实际HTTP创建、保存、冲突及隔离验证通过。未执行服务器部署、真实AI调用或正式安装包验证。
