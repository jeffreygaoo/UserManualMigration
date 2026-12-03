# Git测试连接存储错误修复

日期：2026-12-03，已部署到10.1.100.104:8765。

## 原因和变更

连接检查及推送任务原先在数据目录的同级创建临时目录。服务器数据目录为 `/data`，因此尝试创建 `/data-push-tmp`。容器使用UID10001运行，根目录不可写，实际复现 `PermissionError 13 /data-push-tmp`；API将其转为通用STORAGE_ERROR。

两条路径现在共用 `_temporary_root()`，在可写数据卷中的 `/data/git-push-work` 创建任务临时子目录，任务结束后自动删除。未提升容器权限，也未放宽根目录权限。

## 验证和部署

- 本地6项发布与Git推送集成测试通过。
- 新增POSIX非root回归测试：上级目录设为0555，旧同级路径实际拒绝创建，修复后真实本地Git ls-remote成功，临时子目录自动清理。该测试在生产镜像UID10001下通过。
- 修复镜像使用服务器已保存的共享目标凭据执行真实GitLab只读连接检查成功。
- 发布后对页面所用 `POST /api/v1/system/git-push-targets/{id}/test` 再次验证，HTTP200、accessible=true、默认分支main。
- API和worker均健康，维护关闭，待处理导出/推送任务均为0；临时根目录内残留任务数为0。
- 未执行真实Git推送或触发CI；验证短时会话已撤销，未记录令牌。

当前镜像：`manual-manager:0.6.24-gitfix-20261203`。

镜像ID：`sha256:e029c6839b6e4393784f2818fc646a4ad56d13c94822bc470838dcaf53ecb014d`。

本次镜像只覆盖git_push.py，无数据库迁移。此前完整冷备份仍保留在 `/opt/manual-manager/backups/20261203-022811-1eb5fb03`。原应用镜像、配置和源码另保存在本次修复目录。

## 回退

发布目录：`/opt/manual-manager/releases/git-temp-fix-20261203`。

原镜像保留标签：`manual-manager:rollback-git-temp-20261203`，对应修复前的0.6.24镜像。

执行 `sh /opt/manual-manager/releases/git-temp-fix-20261203/rollback.sh` 可等待任务排空、停止服务并恢复原镜像配置，再启动。保留当前数据；脚本已进行语法检查，未在成功发布后执行线上回退。回退也会恢复原临时路径缺陷，仅用于本修复出现其他阻断问题的情况。

服务器保留 `storage-test.log`、`connection-verification.json`、`cutover.log` 和构建记录。
