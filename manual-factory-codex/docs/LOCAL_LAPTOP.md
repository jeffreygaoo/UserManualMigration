# 笔记本本机运行

首次配置验收补充：`configure-local.ps1 -ConfigFile path/to/new-settings.json` 支持显式新目标，仍不覆盖已有配置。`start-local.ps1 -ConfigFile path/to/settings.json -CheckOnly` 只加载配置并检查运行时/端口，不启动服务、不创建存储目录，也不验证账户；加载会更新当前 PowerShell 进程的相关环境变量。

真实 PowerShell 子进程测试已覆盖输入中文路径、写入并读取配置、重复运行拒绝覆盖、检查模式不创建存储、端口冲突拒绝。测试发现并修复向导的 UTF-8 输入编码问题。配置与向导专项共 2 项通过（4.200 秒），全部使用临时合成目录，没有写入实际用户配置。此结果不等于真实控制台 Ctrl+C 或强杀进程托管已完成验收。

首次配置向导：执行 `./scripts/configure-local.ps1`，按提示输入手册源根目录、独立存储目录、Node 可执行文件和包含 marked 的 node_modules。配置写入已忽略的 `.local/settings.json`，不覆盖已有配置；不保存账户、密码或 Token。启动时 `start-local.ps1` 自动读取并校验，也可用 `-ConfigFile` 指定其他配置文件。配置文件中的这四项覆盖对应启动环境；没有默认配置文件时沿用原环境变量方式。允许的目录必须显式授权，不能选整个磁盘，存储与源必须分开。

向导不安装 Python/Node/依赖，不初始化账户，不检查所有依赖版本，不制作 EXE。MF_ACCOUNTS 仍通过安全启动环境单独提供。配置校验会确认路径存在和 marked 清单存在；实际 Node 版本与启动条件由后续 doctor 检查。新增专项测试通过；交互向导本身尚未完成真实用户输入验收，本轮未写入实际用户配置。

2026-11-06：新增本机启动入口和停机备份恢复工具。继续使用 Python 虚拟环境、Node 与已构建前端，不是免安装桌面 EXE，也不会自动下载依赖。

先按 BACKEND_USAGE.md 设置 MF_ACCOUNTS、MF_STORAGE、MF_ALLOWED_ROOTS、MF_NODE、MF_NODE_PACKAGES。账户只通过安全启动环境注入，不写入脚本或备份说明。保持默认回环地址，不开放局域网。

```powershell
.venv/Scripts/python.exe -m manual_factory.local_tools doctor
./scripts/start-local.ps1
```

启动脚本检查 Python 模块、Python >=3.11、前端、模板、Node >=20.19.0、marked 包路径及指定端口可用性，再调用 serve.ps1 启动 worker 与 Web 服务。浏览器访问 http://127.0.0.1:8000。端口冲突时检查失败，不自动选择其他端口；可使用 `./scripts/start-local.ps1 -Port 18089` 指定端口。尚未实现全部依赖的版本兼容矩阵、安装向导和崩溃托管。停止脚本时改为停止 worker 进程树；备份前仍须确认所有服务已停止。

## 备份与恢复

本机生命周期增量：serve.ps1 现在调用 manual_factory.launcher 统一监督 API 和 worker。任一进程退出时停止另一方；部分启动失败与 Python 收到 KeyboardInterrupt 时清理已启动进程。两项专项测试通过，包含真实受控子进程树清理和模拟 KeyboardInterrupt。任一服务正常退出也结束整组，并向启动脚本返回非零状态，避免剩下半套服务。

这些测试不等于实际 Windows 控制台 Ctrl+C 验收。启动管理器本身被强制结束、已崩溃 worker 留下的脱离进程，仍没有 Windows Job Object 托管保证；备份前必须确认进程已停止，不能把本次改动当成所有异常退出均无残留的保证。

2026-11-06 恢复后应用验收已补充：将合成项目及双格式产物备份到新目录，恢复后新建 API 应用，确认历史可读、ZIP/Word 下载字节与原文件完全一致，再由真实导出子进程重新生成两种产物并确认成功。原存储产物校验保持不变。本机专项测试共 3 项通过，耗时 5.976 秒；API 使用 TestClient，不将其称为独立 HTTP 服务启动验收。

先排空导出队列，停止 API、worker 和导出子进程。备份目标必须是存储目录以外的新目录：

```powershell
.venv/Scripts/python.exe -m manual_factory.local_tools backup path/to/storage path/to/new-backup --offline
.venv/Scripts/python.exe -m manual_factory.local_tools restore path/to/new-backup path/to/new-storage --offline
```

备份完整存储及校验和，包括数据库文件、WAL、基线、修订和产物，不过滤内部数据文件。恢复仅写入新目录，核对全部文件校验和及 SQLite integrity_check，不覆盖当前存储。恢复后手动将 MF_STORAGE 切换到新目录，并单独重新配置账户、允许源目录和运行时路径；这些环境配置不在存储备份内。

offline 是操作者对停机状态的声明，不会自动停止服务。备份检查 queued/running 任务并拒绝未排空的队列，但不能代替停机。备份不是加密归档，包含项目内容，应存放在受控位置。当前不提供在线备份、自动定时备份或备份保留清理。

验证：两项本机专项测试通过，覆盖中文文件、停机声明、已有目标拒绝、损坏备份拒绝、端口冲突与旧 Node 检测。两份 PowerShell 脚本语法检查通过，本机 doctor 指定端口检查通过。尚未完成 Ctrl+C 停止流程的交互验收，不宣称启动生命周期已全部验收；原有站点真实构建和 Word 视觉验收仍单独保留。
