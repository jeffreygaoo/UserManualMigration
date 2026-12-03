# 2026-11-26 前端发布与回退方案

## 当前状态

本地前端26个测试文件、141项测试通过，TypeScript与Vite生产构建通过。远程连接被自动审批拦截，尚未读取本次线上状态或修改服务器。

## 授权操作范围

- 目标仅为10.1.100.104的/opt/manual-manager及manual-manager API、worker容器。
- 先读取Compose状态、实际镜像、挂载与运行配置，不输出密钥或配置中的秘密。
- 基于现场确认的当前镜像构建唯一标签manual-manager:frontend-20261126，镜像只覆盖/app/frontend/dist。
- 发布内容：MDX静态预览、源码分栏预览、组件属性编辑和模板插入、蓝色主题、一册品牌、AI取消响应修复；保留已有帮助功能。
- 不更新后端源码，不迁移数据库，不启用素材功能，不操作其他应用。

## 发布步骤

1. 将本地frontend/dist打包并记录SHA256，上传独立发布目录，验证哈希。
2. 记录原镜像标签和不可变镜像ID、Compose文件哈希、实际数据挂载。原镜像增加唯一保留标签，禁止删除。
3. 在服务器权限受限的独立恢复目录保留Compose和.env副本，凭据文件不下载、不写入源码。
4. 基于原镜像构建仅覆盖前端的新镜像。运行配置、资源限额及挂载不变。
5. 使用现有manage.sh backup：维护模式、等待队列空闲、停止API/worker、完整冷备份并恢复原服务。记录确切备份目录，不仅记录latest。
6. 将Compose实际使用的MF_IMAGE切换为新镜像，启动API/worker并等待健康。
7. 检查health、首页标题、新JS/CSS及帮助截图返回，进行只读页面检查。真实模型效果不由模拟测试代替。

## 回退

触发条件：容器无法健康启动、首页或必要资源错误、关键页面出现阻断性异常。

1. 恢复保存的原镜像选择配置，使用保留的原镜像重建API/worker并等待健康。
2. 保持当前数据卷与数据库，避免丢失发布后保存的业务编辑。
3. 检查health、旧首页及原项目可读性。
4. 仅当前端回退仍不能恢复且确认数据损坏时，才评估停服恢复冷备份；该操作会丢失备份后的数据，需要单独批准，不能自动执行。

## 保留材料

原镜像及其ID、原Compose/.env、确切冷备份目录、更新包SHA256、新镜像ID、验证记录、回退命令应写入最终部署记录。禁止清理历史镜像、备份及其他业务资源。

## 实际发布结果

- 目标：10.1.100.104:8765，前端发布成功，API和worker均健康。
- 新镜像：manual-manager:frontend-20261126，ID c37079b2ac4f4e3140cf47f3d752cd3cbc30561c19eb633749a429ab2a7adebe。
- 原镜像：manual-manager:0.6.23-help-20261119，保留标签manual-manager:rollback-20261126，ID 5f8b76a11295fcaa40b6f40eaa6cb9e1939d013a919bc63ff159b3af8255c6cf。
- 完整冷备份：/opt/manual-manager/backups/20261126-060049-ce2431cd，共2163个文件。
- 发布目录：/opt/manual-manager/releases/frontend-20261126，保留original.env、original-compose.yaml、backup.log、switch.log及rollback.sh。
- 更新包SHA256：20e6ef4cbb4281c6e9285d8d882150168221bd5c3a7f3aadf2be8ed0ebbc6ac4。
- 回退命令：sh /opt/manual-manager/releases/frontend-20261126/rollback.sh。脚本已进行sh -n语法检查，未在正式切换后实际回退演练；回退保留当前数据。
- 发布前发现worker因数据库锁退出，旧容器再次启动出现OCI状态冲突。单独强制重建worker后恢复健康，无需重启Docker。数据库quick_check返回ok，队列无待处理任务；未修改任务记录。数据库锁的原始触发原因尚未定论。
- 首页健康检查通过，标题为“一册・手册编辑交付平台”，引用index-CbHLzQSf.js及index-C9Nf0w5T.css。
- 未调用真实AI模型或修改现有项目做线上写入验收。AI取消功能在本地专项测试中验证，不能将其视为真实服务端模型调用必然终止。
