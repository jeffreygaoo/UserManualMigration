# 导出手册 ZIP 本地部署与验收指南

「一册・手册编辑交付平台」导出的 `manual.zip` 是完整的 **Docusaurus 3.10.2 源码工程**，包含文档、图片、侧边栏配置、`package.json`、`Dockerfile` 及 `docker/nginx.conf`，可以直接在本地电脑（Windows / macOS / Linux）构建并运行验收。

---

## 一、环境要求

| 方式 | 必备环境 |
| --- | --- |
| **方式 A：Node.js 本地运行（推荐，最快）** | Node.js `>= 20.19.0`、pnpm `8.15.3`（或启用 Corepack） |
| **方式 B：Docker 容器运行（最接近生产）** | Docker Desktop / Docker Engine |

> 检查本地 Node 与 pnpm 版本：
> ```bash
> node -v
> pnpm -v
> ```
> 若未安装 pnpm，可执行：
> ```bash
> npm install -g pnpm@8.15.3
> ```
> *(Windows PowerShell 如遇 `pnpm.ps1` 无法加载的权限提示，把命令中的 `pnpm` 替换为 `pnpm.cmd` 即可。)*

---

## 二、解压 ZIP（重要）

**务必解压到一个全新的空目录**，不要覆盖解压到之前的旧目录（否则已移出交付范围的旧 `.md` 文件会残留并被重新构建进站点和 `manifest.json`）。

- **Windows PowerShell**：
  ```powershell
  Expand-Archive -Path .\manual.zip -DestinationPath .\manual-local-preview -Force
  Set-Location .\manual-local-preview
  ```
- **macOS / Linux**：
  ```bash
  mkdir -p manual-local-preview && unzip manual.zip -d manual-local-preview && cd manual-local-preview
  ```

---

## 三、方式 A：Node.js 本地构建与启动（推荐）

### 1. 安装依赖
```bash
pnpm install --frozen-lockfile
```
*(网络较慢时可指定国内镜像源：`pnpm config set registry https://registry.npmmirror.com`)*

### 2. 生产构建并启动本地预览（推荐用于验收）
```bash
pnpm build
pnpm serve
```
启动后在浏览器访问：
- **手册首页**：`http://localhost:3001/help/`
- **浮窗目录索引（检验裁剪结果）**：`http://localhost:3001/help/api/manifest.json`

> **为什么推荐 `pnpm build && pnpm serve` 而不是 `pnpm dev`？**
> - 本地全文搜索索引（`@easyops-cn/docusaurus-search-local`）和浮窗内容插件（`docusaurus-plugin-content-json.js` 生成的 `/help/api/manifest.json` 与 `/help/api/docs/*.json`）**只在 `build` 阶段生成**，用 `serve` 才能验收完整生产效果。

### 3. 仅快速查看页面（开发模式）
如果只想快速预览页面排版、不需要验收搜索与 `manifest.json`：
```bash
pnpm dev
```
同样访问 `http://localhost:3001/help/`。

*(若 `3001` 端口已被占用，可指定其他端口，例如：`pnpm serve -- --port 3002`。)*

---

## 四、方式 B：Docker 本地容器部署（模拟生产 Nginx）

导出的 ZIP 根目录自带 `Dockerfile` 与 `docker/nginx.conf`。

> **注意**：默认 `Dockerfile` 顶部引用了公司内网镜像仓库（`registry.cnbita.com:5000/...`）。如果本机无法访问该内网仓库，请先将 `Dockerfile` 中的两行 `FROM` 临时替换为公开镜像：
> - `FROM node:20.19-alpine AS base`
> - `FROM nginx:1.26-alpine AS runner`

构建并启动容器：
```bash
docker build -t manual-local:latest .
docker run --rm -p 8080:80 --name manual-local manual-local:latest
```

启动后访问：
- **手册首页**：`http://localhost:8080/help/`
- **浮窗索引 JSON**：`http://localhost:8080/help/api/manifest.json`

停止并清理容器：
```bash
docker stop manual-local
```

---

## 五、验收检查清单

启动后建议逐项确认：
1. **首页可正常打开**：访问 `/help/` 不出现 404 或 `Welcome to nginx!`。
2. **侧边栏结构与顺序**：核对左侧目录树与一册平台「管理目录」配置一致，已移出的章节不再出现。
3. **正文与图片加载**：抽查定制章节、截图、代码块、MDX 组件（首页卡片、Tabs、Steps、提示块）显示正常，控制台无 404 图片。
4. **站内搜索**：点击右上角搜索框，确认能搜到保留章节，搜不到已移出章节。
5. **浮窗 JSON 核对**：打开 `/help/api/manifest.json`，确认其中的 `docs` 清单不包含已移出交付范围的章节。

---

## 六、常见问题排查

| 现象 | 原因 | 解决方法 |
| --- | --- | --- |
| 访问 `/help/` 显示 `Welcome to nginx!` 或 404 | 原首页（`slug: /`）被移出交付范围，且没有其他章节将地址设为 `/` | 在一册平台将目标首页文章的「页面地址」修改为 `/`，重新导出构建 |
| PowerShell 报错 `无法加载文件 pnpm.ps1` | Windows 默认限制执行 `.ps1` 脚本 | 将命令中的 `pnpm` 改为 `pnpm.cmd`，或使用 `cmd` 终端执行 |
| `pnpm install` 报 Node 版本不兼容 | 本机 Node 版本低于 `20.19.0` | 升级 Node.js 至 `20.19+`（推荐使用 `nvm` 切换） |
| 页面显示旧章节或旧图片 | 覆盖解压到了旧目录，或浏览器缓存未刷新 | 解压到全新空目录重新构建，浏览器按 `Ctrl + Shift + R` 强制刷新 |
