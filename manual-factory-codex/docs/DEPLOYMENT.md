# Windows 与 Docker Compose 交付

发布版本0.6.19，配置格式1，数据结构版本1。Windows包和服务器镜像共用业务代码与模板。此版本不包含K8s部署，也不自动部署生成的客户网站。

标准手册导入按运行配置展示：Windows 仅“本地目录、Git 仓库”，默认本地目录；Docker 仅“上传 ZIP、Git 仓库”，默认上传 ZIP。后端返回部署能力并对不可用接口返回 403，不依据访问浏览器的操作系统推断。原有基线与项目继续可用。

V1.2.0 的服务器升级、旧镜像固定、Schema 8 与回退条件见 [专项升级手册](SERVER_UPGRADE_V1_2_0.md)。

## Windows

运行ManualManager-0.6.19-setup.exe。安装到当前用户程序目录，创建桌面和开始菜单快捷方式，提供系统卸载入口。首次启动选择独立数据目录、可选的手册源目录，并设置systemuser密码。运行依赖随包提供，不要求另装Python、Node、Git或Office。

启动后浏览器打开工作台，系统托盘提供打开工作台、备份数据、日志目录和退出。配置默认保存在%LOCALAPPDATA%\ManualManager\runtime.json，数据与版本化程序目录分开。使用Windows凭据管理器保存AI和私有Git密钥；升级沿用相同数据目录时无需重配。

升级前从托盘退出工具。安装器会在已有正式安装及配置存在时先运行旧版本的停机备份，再安装到新的版本目录；旧版本程序文件保留以便回退。首次把开发试用数据迁入正式安装，应先停止试用服务、按备份恢复流程恢复到新数据目录，再配置该目录；安装器不猜测或搬动开发目录。

离线便携ZIP也可解压后运行ManualManager.exe。程序未签名；企业分发可对最终安装EXE进行代码签名。卸载只移除程序与快捷方式，不删除项目数据和备份。

## Docker Compose

需要Linux Docker Engine与Compose插件，数据目录使用本机可靠文件系统，SQLite WAL不使用NFS共享。首版限定一个API和一个worker，不提供跨主机多副本扩容。

解压Compose交付包后：

    sh deploy/manage.sh init
    sh deploy/manage.sh start
    sh deploy/manage.sh status

init构建镜像，创建独立主密钥，提示输入systemuser密码；已有管理员不会被覆盖。运行时API和worker均以UID10001运行。默认只绑定服务器127.0.0.1:8765；通过公司HTTPS反向代理访问时，在deploy/.env设置MF_PUBLIC_URL=https://实际域名。需要直接内网访问时明确设置MF_BIND_ADDRESS，随后重新创建容器。

源码交付包首次构建需要访问镜像仓库及依赖源。若使用流水线提供的已验证镜像归档，先执行docker load -i 镜像归档，再创建上述目录，执行docker compose -f deploy/compose.yaml run --rm --no-deps initialize与start，避免现场构建。每个新版本保留原镜像，供回退使用。

源码本地目录指服务器挂载的imports目录，不是浏览器电脑的磁盘。也可在“标准手册源→导入标准手册→上传 ZIP”直接上传浏览器电脑上的完整工程，无需先搬到服务器；单次 64 MiB、展开 256 MiB、最多 20000 项。公司GitLab主机与内部CA可通过现有页面配置。

数据保存于data，备份保存于backups，主密钥保存于secrets/master.key。主密钥不进入镜像、数据库或数据备份；必须单独保管，丢失后无法解密既有凭据。Compose只向所需服务挂载密钥，API/Git凭据在credentials.sqlite3中加密保存，重启仍可读取。不要提交或随交付包分发运行后的secrets、data及backups目录。

    sh deploy/manage.sh backup

备份会暂停新的写请求、等待导出队列排空、停止服务、校验并备份，再恢复服务。运行租约尚未释放时备份会拒绝执行。保留备份输出的目录名。

## 升级与回退

先加载或拉取经过测试、带兼容标签的新镜像，再执行：

    sh deploy/manage.sh upgrade 新镜像:版本

升级流程：维护模式→队列排空→停机备份→切换镜像→校验数据与迁移→启动及健康检查。失败时保持数据和备份，不自动删除原目录；按错误信息处理或执行回退。prepare-upgrade与resume也可分开执行。

    sh deploy/manage.sh rollback 备份目录名 原镜像:版本

回退停止服务，将备份校验恢复到restores下的新目录，再更新部署的数据挂载指针和镜像版本；原数据目录保留。只支持兼容配置格式与数据结构的发布镜像。程序回退与数据回退必须配套考虑，不能直接用旧程序打开更高结构版本的数据。

Windows手工维护使用包内runtime\python\python.exe：

    -m manual_factory.deployment prepare-upgrade --config 配置文件 --offline
    -m manual_factory.deployment rollback --config 配置文件 --backup 备份目录 --destination 新数据目录 --offline

恢复后配置只在校验成功时切换。Windows凭据管理器条目绑定原数据路径，恢复到不同路径或迁移电脑后需重新配置AI/Git凭据；服务器加密凭据可随数据恢复，但仍需原主密钥。账户密码哈希随数据保留。

## 配置与运行

统一配置入口为MF_CONFIG_FILE，JSON只保存非敏感路径、端口、运行模式、允许导入目录/主机和主密钥文件路径。支持环境覆盖，但覆盖后的配置仍完整校验。Windows模式仅监听回环地址；服务器模式必须使用加密持久凭据后端。旧开发环境的MF_*参数保持兼容，旧MF_ACCOUNTS不是登录方式。

发布数据标记.release-state.json防止未初始化或未迁移的数据直接启动。Windows启动器会在发现旧发布数据时先备份再准备；服务器升级通过manage.sh显式完成。遇到较新数据结构会拒绝启动，不降级改写。

日志默认轮转，Docker服务配置健康检查和停止宽限期。不挂载Docker Socket，不执行导入仓库脚本。Docker与LibreOffice仍仅是可选的真实构建/视觉校验工具，与普通源码ZIP和Word生成分开。

## 构建

安装前端依赖并执行npm run build。运行：

    python scripts/build_release.py --windows --compose --output release/0.6.19

Windows包在Windows上构建，使用固定校验和的官方Python/Node/MinGit，下载地址见deploy/runtime-lock.json。使用系统.NET编译启动器及安装器，通过系统IExpress生成安装EXE；不复制开发虚拟环境。Compose包按白名单收集源码，不包含真实数据。SHA256SUMS记录最终交付文件摘要。
