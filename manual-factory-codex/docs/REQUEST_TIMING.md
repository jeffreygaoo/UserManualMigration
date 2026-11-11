# 服务端请求分段计时（0.6.7）

图片上传、文章保存、图片预览三个接口自动返回：

- `X-Request-ID`：服务器生成的随机请求编号，不采用客户端传入值。
- `Server-Timing`：阶段耗时，单位毫秒。Chrome Network 选择请求后，可在响应标头及时间面板查看。

接口范围：`POST /api/v1/projects/{id}/assets/upload`、`PUT /api/v1/projects/{id}/docs/{id}`、`GET /api/v1/projects/{id}/images/{id}`。其他接口不增加性能日志。

| 阶段 | 含义 |
| --- | --- |
| body_receive | 应用等待、接收请求体的累计时间；不能等同浏览器完整上传时间 |
| project_access | 读取项目和项目访问权限 |
| capacity_check | 统计容量和磁盘余量 |
| image_decode | 上传图片Base64解码 |
| image_validate | 图片格式、大小、像素等校验 |
| db_wait | 等待并取得项目数据库（factory.sqlite3）写事务 |
| db_write | 已取得写事务后事务体耗时，包含事务中的读取与合并 |
| db_commit | SQLite提交耗时 |
| baseline_read | 读取并验证完整标准基线 |
| project_assets | 从数据库加载项目覆盖图片 |
| content_merge | 执行手册合并 |
| image_read | 读取预览图片、查找资源与校验摘要 |
| image_file_read | 标准图片文件读取及摘要校验，属于image_read的子阶段 |
| preview_cache | 预览缓存查找，可能包含并发生成等待或编码 |
| preview_encode | 缓存未命中时生成预览的耗时；缓存命中或304时不出现 |
| upload_service / save_service / preview_service | 对应服务方法总耗时 |
| server_headers | 从请求进入应用到生成响应标头的耗时 |

阶段会嵌套，不能相加。没有执行的阶段不会返回。server_headers包含接收请求体、认证、参数解析、线程调度及业务处理；阶段之外的差值不能直接认定为网络。图片缓存命中仍执行授权及摘要校验，不会为了计时跳过安全检查。

响应结束后，`uvicorn.error`的INFO日志输出一条JSON，事件名`request_performance`，包含相同请求编号、固定接口名称、HTTP状态、接收和发送的应用正文大小、阶段耗时、headers_ms与total_ms。total_ms包含响应发送调用，既不是客户端实际下载完成时间，也不包含浏览器Stalled、DNS或连接建立。响应头只携带生成标头时已完成的阶段。

不记录账号、原始URL/查询参数、Cookie、Authorization、文章正文、图片数据、原始文件名或异常内容。请求完成/异常时清除请求上下文，进程中不长期保存计时记录。日志沿用Compose既有轮转策略。

服务器查看近期记录：

```sh
cd /opt/manual-manager/deploy
docker compose logs --since 10m --timestamps api | grep request_performance
```

从浏览器复制X-Request-ID，再过滤同一编号，即可对应到具体请求。不需要重放文章保存或重复上传客户图片。若日志中server_headers很短，但浏览器Stalled很长，应继续排查浏览器连接排队、代理和网络；若baseline_read/content_merge很长，则优先精简业务处理范围。

本阶段仅补充观测，不改变上传格式、校验范围、修订控制或缓存策略。下一次出现慢请求时，将Network Timing和相同编号的日志一起比较。

验证结果：后端分组回归共281项通过（项目API51项、管理员及AI模块18项、其余212项）。新增3项计时集成测试覆盖请求关联、日志脱敏、并发隔离、常见错误及缓存命中/304。最初的整体运行未完成；拆分后的API组实际用时102.073秒，超过此前100秒的分组超时设置，最终采用逐项输出完成全部模块验证。

2026-11-11 已备份并更新服务器至0.6.7，API与worker健康，升级前后项目、基线、图片资产及用户等业务摘要一致。响应头请求编号与同编号性能日志已在真实服务器核对。

实际图片只读复测：首次预览image_read为19.10ms、preview_encode为2606.15ms、server_headers为2636.86ms，返回1001856字节；随后条件请求返回304，server_headers为26.89ms，没有重新编码。该次首次预览的主要服务端开销为无损预览编码；不能将304耗时当作完整图片下载耗时，也不能据此推断上传或文章保存的耗时。
