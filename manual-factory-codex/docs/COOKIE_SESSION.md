# 登录会话

登录后刷新页面或打开同一站点的新标签页，会自动恢复当前账户。页面先显示“正在恢复登录”，核验完成后进入项目列表；当前编辑位置和未保存正文不随刷新恢复。连接异常显示重试入口，不将网络故障当成账户退出。

会话从登录起固定8小时有效，刷新不延长有效期。退出登录撤销当前会话并清除Cookie，其他标签页在下次请求时返回登录页。改密、重置密码、禁用、删除和角色变更撤销该用户会话，仍由服务端每次校验。重新登录会替换并撤销当前浏览器原会话。其他浏览器独立登录不受单次退出影响。

会话Cookie：`manual_factory_session`，HttpOnly、SameSite=Strict、Path=/api/v1，无Domain，Max-Age=28800；HTTPS请求增加Secure。本地HTTP试用保留HTTP可用，HTTPS反向代理需正确传递实际请求协议。接口响应设置Cache-Control: no-store。密码登录响应只返回账户及有效期，不再返回会话令牌。浏览器JS不读取Cookie，不在localStorage或sessionStorage保存凭据。

写请求校验Origin必须与服务地址一致，拒绝Sec-Fetch-Site: cross-site；没有Origin的Cookie请求需带X-Requested-With: ManualFactory。前端统一添加该请求头，保持同源请求；未开放跨域凭据访问。命令行登录可通过该请求头和Cookie jar调用，后续携带Cookie及请求头即可。已有通过密码登录签发的Bearer会话仍可供接口调用，配置中的旧静态令牌不被接受。

接口：POST /api/v1/auth/login，GET /api/v1/me，POST /api/v1/auth/logout。logout允许重复执行并清除过期Cookie。登录只使用账号密码；此次无需迁移用户密码或重新初始化systemuser。

验证：完整后端226项、最终接口专项4项、前端17项及生产构建通过；会话浏览器7组、用户管理9组、原工作台28点通过，无页面错误。现有试用服务已更新；用户、项目、成员与更新前备份比对一致。
