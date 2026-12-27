# 在线 Markdown 协作

## 选型

一份文档只有一个 `Y.Text("markdown")`，内容为 LF 换行的 Markdown。Pure Edit、Live Preview、Source 共享同一个 CodeMirror 文档。协作只同步文字，标题、权限、评论和在线选区各有独立生命周期。

| 方案                                                                                                             | 并发与断线                                                                                     | 在本项目中的取舍                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| [Yjs](https://docs.yjs.dev/api/document-updates) + [y-codemirror.next](https://github.com/yjs/y-codemirror.next) | 更新可重复应用，状态向量可以计算缺失操作。相对位置能跟随字符移动。                             | 已有 CodeMirror 6 增量绑定和按来源撤销，适合保留现有三模式编辑器。需限制二进制历史大小，服务端还要独立验证每次写入。 |
| [CodeMirror 官方协作扩展](https://github.com/codemirror/collab/blob/main/src/collab.ts)                          | OT 以中心版本和未确认的本地操作为基准。服务端可用 `rebaseUpdates` 将旧版本操作转换到当前版本。 | 单一权威房间可采用此方案。需要管理操作日志、断线时的版本跨度和选区映射。                                             |
| [Automerge](https://automerge.org/docs/reference/under-the-hood/merge-rules/)                                    | 共享历史分叉后可以合并，并为对象、列表和文本提供不同的合并语义。                               | 适合同时维护结构化数据和文本。本项目只协作编辑一个文本序列，使用现成 Yjs 绑定可减少适配工作。                        |

## 宿主接入

1. 用已授权的普通文档调用 [`createRoom(initial, onChange, account)`](../../apps/online/src/collab/room.ts)。构造时即解码快照。格式错误应显示加载失败，禁止拿空字符串补种房间。空白文档也需要有效的 Yjs 快照。
2. 编辑者为该会话创建一次 [`createCollaborationPlugin(room.doc, room.awareness)`](../../apps/online/src/collab/binding.ts)。以 `room.doc.getText("markdown").toString()` 设置 core 的 `initialValue` 或 React 的 `defaultValue`，保留同一个插件对象。挂载时内容必须一致。避免受控回写和 `setValue`，切换文档、账号或恢复版本时销毁旧实例再创建。旁观者从 Y.Text 观察正文，用只读视图呈现。
3. 安装 `room.subscribe(listener)` 后调用 `room.connect()`。监听器读取 `status`、`error`、`dirty`、`version`、`peers`，返回值用于取消订阅。每次握手成功或收到服务端 `changed` 时，房间递增 `metadataGeneration` 并触发 `onChange`，宿主据此重取权限、评论等元数据。重新取得权限后按最新授权决定是否保留编辑器。
4. 需要确认保存时等待 `room.flush()`。断线、被拒绝或关闭时，待确认的请求会失败，宿主应保留可用的本地副本。离开前处理未保存提示，取消订阅、销毁编辑器，最后调用 `room.destroy()`。草稿只在内存中，刷新、关闭页面或销毁房间后没有持久恢复保证。

## 编辑行为

- 使用 0.3.6 的 `ySyncFacet`、`YSyncConfig` 和 `ySync` 绑定 Yjs 13。收到 `ySyncAnnotation` 就在 Pure Edit 过滤前标记 `Transaction.remote`，避免把远端 Markdown 再转义。本机正常输入仍走 Pure Edit。
- [Y.UndoManager](https://docs.yjs.dev/api/undo-manager) 仅跟踪此编辑器绑定的来源。历史项保存编辑前主选区的相对位置，经过其他人插入或删除后再解析。编辑器快捷键、原生历史输入、插件历史接口及导出的 `undo(view)`、`redo(view)` 复用同一撤销栈。
- [Awareness](https://docs.yjs.dev/api/about-awareness) 仅承载临时在线信息。客户端发送 [相对位置](https://docs.yjs.dev/api/relative-positions) 的 `anchor`、`head` 或空值，身份和颜色来自服务端。渲染前检查根名、时钟、方向、姓名、颜色以及两个端点最终所属的 Y.Text。未同步到的端点暂不显示。标签通过 `textContent` 写入隔离方向的元素，光标和选区绘制在 CodeMirror 图层，只有系统允许动态效果时才过渡。失焦清空自己的光标，离开或断线移除同伴。
- 文本收敛无法保证 Markdown 语法与两人的意图始终一致。例如一人删除粗体标记，另一人在中间插入文字，最终原文仍需双方检查。

## 连接、保存与恢复

按 [共享协议](../../apps/online/src/shared/protocol.ts) 使用同源 `/api/libraries/{owner}/documents/{id}/socket?epoch={epoch}`，传入当前账号时附加 `account` 查询参数，由浏览器携带会话 Cookie。URL 中没有登录令牌。服务端验证会话、来源、文档权限、版本和配额。客户端只发送更新、相对光标和心跳。

| 状态         | 处理                                                                                                                                                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connecting` | 等待 `hello`。用独立的 Y.Doc 验证服务端快照，通过后合入本地。握手前的本地输入留在当前文档。                                                                                                                                                       |
| `saving`     | 独写时合并窗口为 1,550 ms，有同伴时为 150 ms。同一时刻最多一批等待确认。[WebSocket.send](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket/send) 仅将消息放入发送队列。只有当前连接中对应序号的 ACK 到达且后续队列为空，才清除 `dirty`。 |
| `synced`     | 已收到快照且当前没有待确认修改。服务端更新直接合入，避免回发。                                                                                                                                                                                    |
| `offline`    | 握手、ACK、心跳超时或普通网络断开后退避重试，也可调用 `retry()`。重连按服务端状态向量重算本地差异，包含只删除文字的操作。已经保存但 ACK 丢失的更新可以安全重复应用。旧连接的迟到消息被忽略。                                                      |
| `blocked`    | 服务端拒绝、超额、协议错误、epoch 不符或[关闭码](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket/close_event) 4001、4003、4009 触发。停止发送和重试，保留本地正文，按产品授权和未保存提示处理，不能自动覆盖恢复后的版本。              |

正文最多 1,000,000 UTF-8 字节。单次更新 Base64 最多 4,200,000 字节，同时遵守共享的 3,000,000 字节二进制上限。持久状态大小和剩余配额以服务端决定为准。

## 合并窗口和光标频率

普通写入从第一笔待发送编辑开始计时。继续输入不会把截止时间往后推。同伴加入时，已排队的独写批次最多再等 150 ms。最后一位同伴离开时，保留当前批次较早的发送时间，下一批恢复独写窗口。若上一批正在等待 ACK，后续编辑先排队，收到确认后再安排下一批。握手或重连时已经有修改的首批差异按 150 ms 发送，即使房间里只有自己。

手动保存和应用内返回调用 `flush()`，跳过合并窗口，等待最后一批确认。有在途批次时，收到 ACK 就立即发送排队的修改。标签页转为隐藏、触发 `pagehide` 或 `beforeunload` 时也会尽力冲刷。浏览器可能在发出更新或收到 ACK 前终止执行，所以未确认时仍保留离开提示。断线时移除页面监听器并取消计时，重连重新注册。销毁房间不会再尝试发送。

光标只发送窗口结束时的最新相对位置。按房间总人数（包括自己和旁观者）计算，独处时不发送，2–9 人每 40 ms 最多一帧，10–24 人每 100 ms 最多一帧，25 人起每 200 ms 最多一帧。相同坐标不重复发送。新同伴加入或重连后会补发当前光标，若独处时已失焦，则在需要时发送空值清除服务端保留的旧位置。

专属测试用虚拟时钟模拟独写 60 秒、每批 ACK 延迟 80 ms。每秒输入 2 次和 5 次时分别发送 30 批和 36 批正文更新，两端最终 Yjs 快照逐字节一致。该模拟不计实际网络、服务器排队或存储费用。

## 可复核范围

运行 `pnpm exec vitest run apps/online/src/collab/binding.test.ts` 验证两个独立编辑器与 Y.Doc 的并发编辑、选择、撤销、模式切换、光标和销毁。运行 `pnpm exec vitest run apps/online/src/collab/room.test.ts` 验证协议、保存、断线与失败路径。测试使用真实 Yjs 二进制更新、模拟 WebSocket 和 jsdom 几何测量。真实浏览器的中文输入法、移动端滚动与光标动画，以及 Worker 与浏览器之间的网络行为需另行验收。
