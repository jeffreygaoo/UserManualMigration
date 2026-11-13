# 从浏览器上传标准手册

0.6.2 起，此入口用于 Docker/server 部署；Windows 安装版显示本地目录和 Git，不开放 ZIP 上传。两者由后端部署能力区分，见 [说明](IMPORT_CAPABILITIES.md)。下文的 Windows/服务器统一入口描述记录 0.6.1 的行为。

管理员进入“标准手册源 → 导入标准手册 → 上传 ZIP”，填写手册名称并选择当前电脑上的 ZIP。上传阶段显示百分比，完成后提示正在校验并建立基线。成功后在标准手册源列表查看报告，再基于该基线创建项目；失败时保留表单，可以更换文件重试。

压缩完整 Docusaurus 源码工程，包含 package.json、docusaurus.config.js/ts/mjs/cjs、侧边栏配置、docs、static 及工程所需资源。文件可以直接放在 ZIP 根目录，也可以统一放在一层目录中。只支持一套工程，不支持多层套目录或同时打包多套工程。仅有 Markdown 或部署后的 build 目录不属于源码工程。

单次上传最多 128 MiB，压缩包最多 20000 项，全部展开数据不超过 256 MiB。打包前移除 node_modules、build、.git、缓存及密钥文件。上传不要求服务器配置 imports 目录，也不使用用户电脑路径作为服务器路径；Windows 和 Docker 使用同一个入口。

服务先鉴权，再将上传流写入受控临时文件，随后静态解析工程。拒绝路径穿越、绝对路径、Windows 特殊路径、大小写重复、文件与目录冲突、符号链接、加密 ZIP、损坏压缩包及超限内容。沿用目录导入的敏感文件排除、潜在私钥/令牌检测和图片校验。不执行配置 JS、不安装依赖、不执行任何工程脚本。

上传副本及解压目录在成功、失败或断开连接后清理。基线保存独立快照与 ZIP SHA256，同一压缩包重复上传复用基线；原 ZIP 不长期保存，不会修改已有项目。原有目录/Git 导入继续可用。

如果服务器前有 Nginx 等代理，需要同时允许 128 MiB 请求体并为校验保留足够超时，例如 Nginx 配置 client_max_body_size 128m 和 proxy_read_timeout 300s；否则请求可能在到达应用前被代理拒绝。

验证命令：运行 tests.test_zip_import；配置 FACTORY_TEST_NODE 与 FACTORY_TEST_PACKAGES 后执行包含实际 ZIP/Word 导出的测试。浏览器用 scripts/browser_demo.py --scenario zip-import。部署 smoke 也通过上传 ZIP 创建基线，覆盖 Windows 与 Linux Compose 的真实运行环境。

0.6.1 验证结果：后端 258 项、前端 17 项、ZIP 上传浏览器 5 项通过。Windows 发布包验证实际上传、双格式导出、维护、备份与回退；Linux Compose 完成相同上传导入、导出、重启、升级与回退验证，见 [运行记录](https://github.com/jeffreygaoo/UserManualMigration/actions/runs/42796357771)。Windows 安装器沿用 0.6.0 的交互，此次未增加安装进度条。
