# 管理员与实施说明

本工具当前适用于可信管理员维护的本机试点。启动 API、账户与目录配置见 [BACKEND_USAGE.md](BACKEND_USAGE.md)，操作流程见 [WORKBENCH_USAGE.md](WORKBENCH_USAGE.md)。

## 配置与运行边界

使用服务端环境变量设置 MF_STORAGE、MF_ALLOWED_ROOTS、MF_GIT_HOSTS、MF_ACCOUNTS、MF_NODE、MF_NODE_PACKAGES 和 MF_GIT。允许目录和主机只由管理员配置，客户端不能扩大权限。允许目录应指向具体手册目录，不能使用整个磁盘。存储目录与源目录必须分开。

MF_ACCOUNTS 必须由本机安全的启动环境注入，每个账户使用不同的高强度随机凭证；禁止将真实值写入仓库、示例文件或命令历史。UI 仅在页面内存保存访问凭证。当前没有统一身份认证或私有 Git 凭据库；不要把 Git Token 填入 URL。

Git 仅允许白名单主机的 HTTPS 443，不跟随重定向，不加载用户凭据助手，不继承 GIT_* 环境配置，不启用 LFS smudge。离线 file 适配器只供测试；API 不接受它。错误不包含远端 stderr。主机白名单不等于完整的 SSRF 隔离，生产环境仍须在网络出口限制可达地址；当前没有 DNS 重绑定防御或 Git 拉取时的磁盘配额。

源码最多 20,000 个文件、512 MiB 总内容；API 请求体默认 16 MiB。已有图片替换为受限栅格格式，具体限额见 API。冻结 ZIP 与失败重试共用安全读取器，不做直接解压：拒绝路径穿越、Windows 设备名称、重复及大小写冲突路径、加密、符号链接与特殊文件；读取前验证条目数和声明大小，读取时验证实际字节数。不是通用源码 ZIP 上传接口。

## 隔离构建

不在 API 内运行导入仓库的脚本。新增入口：

```powershell
.venv/Scripts/python.exe -m manual_factory.sandbox path/to/manual.zip --image "registry.example/manual-builder@sha256:<64位管理员确认的摘要>" --timeout 180
```

这是手动验收命令，不会把成功状态自动写回已有任务。管理员须预先在独立构建机器安装 Docker、准备并本地载入可信镜像；命令不拉镜像。镜像须包含对应 Docusaurus 版本与锁文件的依赖，并提供可由 UID 65534 运行的 `/factory/build`。入口将 `/input` 的工程复制到 `/work`，使用镜像内的已有依赖构建，构建失败必须返回非零；不进行在线安装。依赖、配置与构建脚本版本不匹配时应失败。

容器禁网、源挂载只读、根文件系统只读、去除 capabilities、禁止提权，以非 root 用户运行；限制 2 CPU、2 GiB 内存、128 进程，临时构建空间 1 GiB。默认 180 秒，上限 600 秒；超时后按独立随机名称强制移除容器。输出丢弃，避免脚本打印凭据。缺少引擎或镜像时失败，绝不回退宿主机 Node。代码测试仅验证参数及模拟超时清理，尚未完成真实容器验收，不能因此宣称 ZIP 已构建成功。

## 备份与清理

停止 API 和所有 worker 后再备份整个 MF_STORAGE，包括数据库、基线、修订和导出目录；恢复时同样停机。不能只备份 SQLite 主文件而忽略 WAL 或文件快照。

清理命令默认仅列出超过七天的暂存目录及字节数：

```powershell
.venv/Scripts/python.exe -m manual_factory.maintenance --storage path/to/storage
```

确认服务全部停止并完成备份后，使用相同 storage 和 `--apply --offline` 执行。仅清理名称匹配的 import-/export-/manual-git- 暂存目录，重新检查路径、修改时间和链接；基线 ID、修订、完成的 job 和数据库记录不删除。`--offline` 是管理员对停机状态的声明，命令不会代替进程管理器停止服务。不要在运行期间执行。

0.5.0 已增加导出子进程总时限、应用级磁盘预留预算、管理员存储用量查询，以及显式停机历史保留/孤立目录回收。没有默认定时删除，应用预算也不等同于文件系统硬配额。配置和操作命令见 [任务与存储治理](RESOURCE_GOVERNANCE.md)。清理前必须区分 API 存储和早期 CLI 存储，不得混用。

## Word 验收

只读结构比较：

```powershell
python -m scripts.audit_word_styles path/to/reference.docx path/to/generated.docx --report path/to/style-audit.json
```

比较第一页节的页面尺寸、边距和六种显式样式字体/字号，不等于完整模板一致性或视觉验收。0.4.0 已根据现有手册重新设计内置模板 manual-zh-v1，新任务自动使用，无需 UI 上传模板。用户已确认公司没有正式 Word 模板；旧目录中的模板仅为早期试作样例，本轮未覆盖。新版生成样例与新版参考模板的这部分结构比较为零差异。

新修订固定模板 ID、SHA256 与渲染器版本；旧修订保持原转换路径。升级时保留旧模板和对应渲染器，不覆盖旧版本目录。模板缺失或变更时 Word 明确失败，ZIP 仍可独立生成。pip wheel 打包已包含模板文件。完整设计与维护方式见 WORD_TEMPLATE_DESIGN.md。

正式交付仍需使用 documents 技能的 render_docx.py 渲染，逐页检查图片、表格、分页及中文字体；目前缺少 LibreOffice，视觉验收未通过。Word 中还需要更新目录域。真实站点构建按用户安排延后，不因此阻止当前 Word 开发。
