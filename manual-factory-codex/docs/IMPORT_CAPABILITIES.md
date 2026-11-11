# 按部署展示标准手册导入方式

0.6.2 使用同一套前端，由后端返回当前部署能力。Windows 安装版显示“本地目录、Git 仓库”，默认本地目录；Docker 显示“上传 ZIP、Git 仓库”，默认上传 ZIP。浏览器电脑的操作系统和访问域名不影响选择。

登录后访问 GET /api/v1/runtime/capabilities，返回 deployment_mode 和 source_import_methods，不返回服务器目录、密钥或运行配置。页面读取能力后生成入口；加载失败时禁止导入并提供重试，不猜测支持方式。

正式运行以 MF_CONFIG_FILE 指定 JSON 中的 mode 为准，现有安装包写入 windows，Compose 配置为 server，无需用户再设置。它优先于 MF_DEPLOYMENT_MODE。没有统一配置文件的源码运行可设置 MF_DEPLOYMENT_MODE=windows 或 server；默认 development 用于保留开发测试的三种导入方式，不用于正式交付配置。

后端服务同样执行限制：Windows 的 ZIP 导入返回 403/IMPORT_METHOD_DISABLED，Docker 的本地目录导入返回相同错误，即使目录在允许列表中也不开放；ZIP 在读取上传流前拒绝。Git 两种部署均可用，继续遵守 Git 主机和凭据设置。读取已有基线、项目、历史导入与交付不受影响。

验证：tests.test_import_capabilities 覆盖能力、鉴权、配置优先级及绕过页面后的接口拒绝；浏览器 import-modes 场景分别以 windows/server 运行，检查失败重试、入口隐藏、默认项与 Git 表单。部署 smoke 按真实模式选择导入并确认另一种接口被拒绝，再验证导出和备份回退。
