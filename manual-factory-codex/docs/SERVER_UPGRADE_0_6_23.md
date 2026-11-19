# 0.6.23 服务端发布记录

2026-11-19，基于 main 合并提交 854af534 构建，另含发布版本号及隔离烟测修正。服务器 10.1.100.104，目录 /opt/manual-manager。

隔离 Compose 项目 manual-manager-release-0623、回环端口 18765 完成镜像构建、启动、真实 ZIP/DOCX 生成、加密凭据重启保留、备份、同版本升级及恢复、Cookie 重启验证。此验证由服务器执行，未产生 GitHub CI 记录。

生产 API 和 worker 均运行 manual-manager:0.6.23，镜像 ID 488ea1a531bf。schema 2，维护模式关闭，pending_jobs 0，两个容器健康，外部首页 HTTP 200。API 0.75 CPU/1.5 GiB、worker 1.25 CPU/2.5 GiB，沿用原限制。

原始冷备份：/opt/manual-manager/backups/20261119-025352-ddbd9061（700 文件）。已校验恢复到 /opt/manual-manager/restores/verify-0.6.23-20261119。旧版本迁移命令更新发布标记后，新版本拒绝复用该备份；补取 /opt/manual-manager/backups/20261119-030025-305ad7bb 后迁移成功。

升级前后 factory.sqlite3 46 张业务表及 credentials.sqlite3 2 张表原字段数据一致；两个数据库 integrity_check 均 ok，foreign_key_check 均无错误。比较不含运行状态/租约表。未使用真实用户凭据执行线上登录或修改真实项目；真实交付验证使用隔离合成项目。

独立恢复配置与主密钥保存在 /root/.manual-manager-recovery/release-0.6.23-20261119。密钥不包含在源码或镜像中。旧 0.6.22 镜像及原数据保留。

镜像归档：/opt/manual-manager-release-0.6.23/artifacts/ManualManager-0.6.23-image.tar.gz

SHA256：47d07e29d3e0e1aeceb7f167688eca5437a1949a952b782ab26a8157db61dbd9

如需完整回退（会回到原始备份时点）：

    cd /opt/manual-manager
    sh deploy/manage.sh rollback 20261119-025352-ddbd9061 manual-manager:0.6.22

恢复材料仍位于同一台服务器，尚未制作异机灾备副本。
