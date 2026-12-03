# 标准源推送信息展示：发布记录

2026-12-03，已部署至 `http://10.1.100.104:8765`。

## 内容

- 标准源卡片展示最近一次成功推送的仓库、分支，悬停查看完整地址与提交信息。
- 复制仓库地址及推送弹窗内的复制操作增加HTTP兼容路径，失败时显示提示，成功后显示复制反馈。
- 后端基线列表返回最近成功推送摘要；没有成功记录时返回null。

## 部署

镜像：`manual-manager:0.6.24-push-summary-20261203`。

镜像ID：`sha256:6a9ba4b7e04b94cc2325ee8cce52f213460cf25c2fdb1b81c735359251287d83`。

更新包SHA256：`b4860b4ef43f21624d9f5d419b5847da19de4bd6b63e92cef073e668d1949ea2`。

基于刚修复Git临时路径的运行镜像，仅覆盖service.py和前端构建文件；数据库结构和发布版本标记保持不变，无数据迁移。切换时维护、排空队列并重建API与worker。

发布目录：`/opt/manual-manager/releases/push-summary-20261203`，保留原配置、原service.py、构建/切换日志和验证记录。原镜像另保留为 `manual-manager:rollback-push-summary-20261203`，对应 `sha256:e029c6839b6e4393784f2818fc646a4ad56d13c94822bc470838dcaf53ecb014d`。

本次为无迁移代码更新，未再重复创建整套数据备份；此前完整冷备份 `/opt/manual-manager/backups/20261203-022811-1eb5fb03` 继续保留。

回退命令：`sh /opt/manual-manager/releases/push-summary-20261203/rollback.sh`。脚本等待队列、停服并恢复原镜像配置，保留当前数据。已检查shell语法，未在成功发布后执行线上回退；切换脚本包含失败恢复逻辑。

## 验证

- 前端27个测试文件143项测试通过，生产构建通过。
- 6项后端集成测试通过，新增断言验证基线摘要与真实隔离推送结果的仓库、分支、提交SHA一致。
- 隔离浏览器通过仓库/分支显示、缺少Clipboard API时的复制反馈，页面脚本错误0项。摘要展示数据使用接口夹具，真实Git任务结果由后端集成测试覆盖。
- 线上检查4个基线，其中2个带成功推送摘要，全部与数据库的最新成功记录一致。
- 首页及引用的4个前端资源与发布文件哈希一致。
- 线上测试连接接口HTTP200、accessible=true、默认分支main；未执行真实Git写入或触发CI。
- API与worker均健康，维护关闭，导出/推送待处理任务均为0。临时验证会话已删除。

服务器验证记录：发布目录中的 `online-verification.json`。本地浏览器记录：`.poc/push-summary-accept-20261203/browser-report.json`。
