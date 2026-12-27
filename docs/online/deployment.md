# 在线文档部署与验收

在线版运行在 [write.zako.tv](https://write.zako.tv/)，与[本地工作台](https://thatswrite.zako.tv/)使用不同的域名、Worker 和构建产物。部署其中一个不会修改另一个。身份入口、Google 登录和个人 Drive 分别配置。没有配置 Drive 的站点仍支持从设备打开 Markdown、下载副本和打包备份。

## 本地调试

使用 Node.js 24 和仓库指定的 pnpm 版本。

```sh
pnpm install --frozen-lockfile
pnpm online
```

通过 `http://localhost:8789/` 访问。只在本机回环地址使用开发账号。分两个浏览器配置文件分别登录，用「分享」邀请另一位作者，修改同一段，测试断网重连、个人撤销、撤权和历史恢复。开发入口在 [local.ts](../../apps/online/src/server/local.ts)，数据在本机 Wrangler 工作目录。正式入口仅导出 [worker.ts](../../apps/online/src/server/worker.ts) 中的对象与处理器。不要发布本地配置、复制本地数据库到生产或转发开发端口。

## 身份服务

[Ory Kratos](https://www.ory.com/docs/kratos/guides/production) 管理身份和登录凭据。[Ory Hydra](https://www.ory.com/docs/hydra/self-hosted/production) 签发令牌。站点通过标准 OIDC 接入，不持有身份库和管理 API 的访问权。

1. 配置独立的持久化数据库、随机服务密钥、HTTPS 和反向代理。只转发公开端点，管理端口、数据库和本地调试界面留在内网。关闭开发模式、测试邮箱和示例凭据。限制受信代理来源，禁止把 Cookie、查询串和回调参数写入访问日志。
2. 在 [登录与同意页面](https://www.ory.com/docs/oauth2-oidc/custom-login-consent/flow) 校验当前 Kratos 会话、Hydra 请求的客户端与主体。新注册的写作账号只访问此应用。禁止用显示名或未经验证的邮箱关联历史用户。为登录域单独配置[通行密钥](https://www.ory.com/docs/oel/kratos/passwordless/passkeys)。变更 RP ID、签发者或主体分配方案前先验证原用户仍能进入原文档库。
3. 为在线版注册机密 Web 客户端。仅允许授权码流程、响应类型 `code`、范围 `openid profile`、客户端认证 `client_secret_basic` 和精确回调 `https://write.zako.tv/auth/callback`。身份端使用 RS256。线上签发者是 `https://hydra.zako.tv/`，末尾斜杠属于签发者标识。其发现文档、授权端点、令牌端点和 JWKS 须同源。
4. 在 `thatswrite-online` 的 Worker Secrets 中写入 `OIDC_CLIENT_ID` 与 `OIDC_CLIENT_SECRET`。使用密钥管理界面或 Wrangler 的交互式输入。不要把值放进 Git、构建变量、命令参数或公开产物。首次配置先创建无公开路由的空 Worker，再配置凭据。缺少凭据时线上登录不可用。
5. 需要第三方登录时，在身份服务分别配置 [GitHub](https://www.ory.com/docs/kratos/social-signin/github) 和 [Google](https://www.ory.com/docs/kratos/social-signin/google)。向上游注册 Kratos 回调 `https://login.zako.tv/self-service/methods/oidc/callback/github` 或相应的 `/google`。实际授权、拒绝、重试及账号关联逐个验收后再公开对应按钮。个人 [Drive 授权](google-drive.md) 使用独立的浏览器客户端与最小文件范围，文档服务不接收 Drive 访问令牌。

## CI 与发布

[CI](../../.github/workflows/ci.yml) 只读检出，验证 PR 标题并运行 `pnpm check`。该命令覆盖提交历史、类型检查、lint、格式、测试、构建、包入口与 Worker 集成测试。[发布测试](../../apps/online/scripts/verify-worker.mjs) 在本地 workerd 中载入打包后的模块和两个 SQLite 对象，模拟外部签发者，验证授权码登录、协作、撤权与注销。该测试需要回环网络，不使用生产凭据。

合并后使用主分支 push 事件生成的 `online-<完整提交 SHA>`，其中 `site/` 是公开资源，`server/` 和 `wrangler.json` 仅供部署使用。CI 产物保留 14 天。发布机需有只读仓库和 Actions 访问权、目标 Worker 与域名所需的 Cloudflare 权限，并已登录 gh 和 Wrangler。先检查域名归属与路由冲突。

```sh
pnpm online:release
pnpm online:release --deploy
```

首条命令仅验证。第二条需交互终端，会核对工作树、GitHub 主分支提交、成功的 CI、凭据名称、产物与生产配置，再部署已构建模块与站点。完成后比对线上会话响应中的 `X-ThatsWrite-Revision`、缓存策略及公开文件内容。若 DNS 或证书尚未就绪，先核对实际部署和域名状态，再决定是否重试，避免重复部署。

入口 HTML 和接口使用 `private, no-store, no-transform`，并通过 CSP 限制脚本来源。身份服务反向代理也要发送相同的缓存指令。部分 CDN 会按浏览器类型[自动插入统计脚本](https://developers.cloudflare.com/web-analytics/get-started/)，命令行默认响应未必能反映浏览器收到的页面。发布校验对两份 HTML 使用浏览器请求头，复验时还要在浏览器检查登录及授权页。若存在注入，先关闭对应域的边缘改写，勿向 CSP 添加统计脚本域名。

**上线验收**

- 未登录时 `/api/session` 返回 `login: "oidc"`、空用户和空 Drive 配置，`/api/library` 拒绝匿名访问，无本地登录入口。检查登录、取消、切换账号与退出后旧连接失效，使用测试身份，不传递真实用户凭据。
- 两位测试作者分别核对编辑、评论、受限下载、撤权、断线合并、标题冲突和恢复提醒。再用手机竖屏、横屏、平板分屏与外接键盘复验。浏览器触摸模拟不能替代原生输入法、软键盘及生物识别验证。
- 用一次性内容创建个人高密文档，保存、上锁、解锁、下载密文、还原到独立副本。检查网络与存储中不出现测试明文。启用 Drive 后要验证账号切换、取消授权、私有副本回读和迁出失败时保留原稿。
- 故障时暂停新写入，核对版本和数据格式。代码可通过兼容旧数据的修复或回退提交走相同 CI 发布。回退代码不会还原 SQLite 数据。保留原对象类名与迁移历史，涉及数据格式变化时先在隔离环境演练恢复。身份库的数据库备份、配置及服务密钥分开保管。用户高密文档恢复码不属于服务端备份。

## 容量与运行边界

每个所有者的 `Library` 串行提交配额、版本和授权变更。回收站也占配额。共享地址经持久队列和 Alarm 投递，授权仍按来源库实时判断。一个应用会话同时登记最多 40 个活跃库，闲置租约约两分钟释放。所有者列表首屏也会触发待投递检查。持续故障后应核查失败率、重试队列和告警，不能把收件箱记录当成授权依据。

按 [Durable Objects 的计量方式](https://developers.cloudflare.com/durable-objects/platform/pricing/) 和[运行限制](https://developers.cloudflare.com/durable-objects/platform/limits/)评估全站容量。每人 100 MB 是产品限额，账户总存储、请求量、CPU 与日写入量需单独核算。独写时客户端最长约 1.55 秒合并一批，协作时约 150 毫秒。按单人持续输入五分钟、每批约四行写入粗估，100 份这样的会话仅正文提交就可能需要数万次写入，另需计入授权、会话、历史、索引、重试和存储内部计量。该估算不能替代实测账单。

发布后监控按状态码聚合的拒写、租约失效、连接重建、投递失败及 CPU、存储和写入用量。绑定的[边缘速率限制](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)用于减缓突发请求，文档总量由服务端事务严格检查。扩量前评估长期 Yjs 快照增长、单库热点及平台套餐。不要采集文档正文或密钥来排查问题。
