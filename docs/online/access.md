# 单文档授权

[共享规则](../../apps/online/src/shared/access.ts)只做同步计算。Worker 从已验证的会话和最新文档状态取值，浏览器按服务端返回的 `PublicAccess.permissions` 展示操作。新文档只有所有者能读，持有普通文档地址的已登录用户可以发起申请。申请本身不授予读取权。

## 设计依据

- [腾讯文档介绍](https://wecityx.tencent.com/app/lab/articles/202647?lang=en-us)描述了链接分享和指定好友的访问、编辑权限。[腾讯文档企业版管理员手册](https://cloud.tencent.com/document/product/1663/103165)说明了指定成员、成员或管理员审批、取消分享和粘贴保护。[腾讯会议接入腾讯文档的权限说明](https://cloud.tencent.com/document/product/1095/53492)还列出复制、导出、附件下载、打印和申请编辑等限制。不同产品入口的能力有差异，下文的五级角色、邀请期限和撤权规则是 ThatsWrite 的选择。
- [OpenFGA 角色和权限](https://openfga.dev/docs/modeling/roles-and-permissions)区分直接授予的角色与派生操作。[Google Drive 分享指南](https://developers.google.com/workspace/drive/api/guides/manage-sharing)按文件设置及当前用户动态计算能力。这里按单文档计算，无组织继承或匿名访问。
- 按 [OpenID Connect Core §5.7](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability)，身份层将验证后的 `(iss, sub)` 二元组映射到不可变、不复用的内部 ID。邮箱、昵称和头像均不参与授权。规则只检查 ID 形状，无法证明调用者已登录。

## 接口与默认权限

| 函数                                                   | 约定                                                                                                                                                                                                                         |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initialAccess(ownerId, options?)`                     | 只在创建文档时使用。个人高密文档若使用此 ACL，必须由可信存储层传 `{ personalVault: true }`，此后所有者也无法开启分享。                                                                                                       |
| `permissions(access, actorId, now)`                    | 返回 `Permissions`，含 `role: Role \| null` 与各项布尔值。过期时间按服务端 Unix 毫秒计算，到期瞬间即失效。                                                                                                                   |
| `applyAccessAction(access, { id, name }, action, now)` | 校验 JSON 形状、身份和当前权限，成功返回新 `Access`，输入按只读快照处理。失败抛 `AccessError`，错误码为 `invalid_action`、`invalid_state`、`forbidden` 或 `limit_reached`。失败时不写回，不重建旧 ACL。                      |
| `publicAccess(access, actorId, now)`                   | 返回 `PublicAccess`。只有成员管理者可见有效协作者、待审队列和有效链接的 ID、角色、到期时间。其他用户只看到自己的待审记录。仅管理者或可改设置者收到文档设置。所有者单独存储，不出现在成员列表。任何人都拿不到摘要和拒绝名单。 |

| 最低角色  | 默认新增能力                                       |
| --------- | -------------------------------------------------- |
| viewer    | 阅读                                               |
| commenter | 评论                                               |
| editor    | 编辑、复制、导出、打印、下载、查看历史             |
| manager   | 分享、管理低于管理者的成员、处理申请、管理链接     |
| owner     | 配置文档、任免管理者。所有者无法被移除、替换或降级 |

`AccessSettings` 的 `comment / copy / export / print / download / history / share` 各自指定最低角色。`share` 允许转发普通地址。新增授权、批准申请或签发邀请还需要 `manageMembers`。例如开放编辑者分享后，编辑者可以转发地址，收件人仍须有自己的访问权。仅有成员管理权时仍可执行移除、拒绝和撤销。

## 动作与撤权

`AccessAction` 是领域层的判别联合。下表列出 `type` 以外的字段。除明确列出的可选字段外，都要传入。账号和链接 ID 限 1 至 128 个 ASCII 字母、数字、下划线或连字符，区分大小写。显示名限 128 个 UTF-16 码元，禁止空白名、控制字符和双向文本控制符。

| type       | 字段                               | 语义                                                                                                                                                                                        |
| ---------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| grant      | userId, name, role                 | 直接授予或调整账号权限。Worker 从可信账号目录解析目标 ID 和显示名。只有所有者可授予或调整 manager。                                                                                         |
| remove     | userId                             | 清除直接授权、已兑换的权限和待审申请，对该账号封锁当前所有邀请。                                                                                                                            |
| createLink | id, digest, role, expiresAt        | 仅 Worker 构造，期限大于零且最多 30 天。可授 viewer、commenter 或 editor。                                                                                                                  |
| redeemLink | digest                             | 仅 Worker 构造，绑定当前登录账号。只有提升当前角色时才新增临时授权。无效、过期、已撤销或被封锁的链接统一拒绝。                                                                              |
| revokeLink | id                                 | 同时撤回该链接产生的临时权限，不影响独立账号授权。                                                                                                                                          |
| request    | role, reason?                      | 非成员可申请 viewer 或 editor，已有低权限成员可申请 editor。每人最多一条待审记录，原因最长 500 个 UTF-16 码元。                                                                             |
| review     | userId, approve, createdAt?, role? | 拒绝只清除申请。批准只授予待审角色。界面和路由应传回所见申请的 createdAt 和 role，两者会分别校验，省略时仅按当前账号待审记录处理，无法识别旧页面操作。                                      |
| settings   | patch                              | 仅所有者可修改。关闭 allowRequests 会清空待审记录。普通文档开启 privateOnly 会清空成员、申请和邀请，再关闭也不会恢复。界面应明确提示影响。个人高密标志独立于可改设置，无法通过 patch 关闭。 |

例如小林被直接授予 commenter，随后通过链接临时提升为 editor。链接过期、被撤销或签发者丧失邀请权后，小林恢复 commenter。若管理员在有效期内直接将小林降级或移除，现存邀请全部对小林失效，包括尚未使用的链接。其他用户仍可使用有效邀请。重新直接授权或签发新邀请可以恢复协作。已独立授予的账号权限随文档保留，移除原管理员时应一并审查。

每份文档最多 100 位有效协作者、100 条待审申请和 16 条有效邀请。每条邀请的封锁账号与有效协作者并集最多 256 人，达到上限仍可降级或移除成员。撤销旧链接可释放对应记录。以上为本模块的容量选择，存储层还要按序列化后的实际字节数控制写入。

## Worker 接入边界

1. 只接受已登录会话。按文档 ID 读取最新 ACL，在同一串行操作中授权、修改和持久化，写入成功后再返回投影。对旧页面更新可加文档版本前置条件。不要把客户端提供的 actor、时间、权限或完整 Access 写入存储。
2. 为签发与兑换单独构造内部动作。使用 [Web Crypto](https://www.w3.org/TR/webcrypto/) 的 `crypto.getRandomValues` 生成全新 32 字节随机令牌，另生成独立链接 ID。以 `crypto.subtle.digest("SHA-256", ...)` 计算令牌摘要，固定使用小写十六进制或无填充 base64url。令牌只在成功创建时交付一次，推荐放在 URL 片段中，兑换时通过 HTTPS 请求体提交并及时清理片段。禁止复用令牌、记录原文或直接接受客户端提供的摘要，否则摘要本身就能用来兑换权限。
3. 按 [OWASP 授权指南](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) 对正文、附件、历史、搜索结果、导出和协作连接逐次检查。没有 read 时不返回标题、正文、预览或成员元数据。申请与兑换应限流。长连接在到期、撤权和会话失效时应停止下发数据，并在每次写入前复核相应权限。评论写入检查 comment，正文写入检查 edit，不能用评论权写正文。
4. 已经发送到浏览器的 Markdown 可能被另存、截图或通过系统打印。复制、打印等设置约束产品操作，不能保证阻止已获阅读权的人保留内容。此模块不实现身份验证、网络路由、令牌生成、审计、存储或加密。

专属回归命令为 `pnpm exec vitest run apps/online/src/shared/access.test.ts`。
