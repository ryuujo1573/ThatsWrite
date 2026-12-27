# Google Drive 文件与迁出

**保存会在「我的云端硬盘」根目录新建私有副本，原文件不变。** 界面应在操作前说明这一点，成功后展示副本的文件名和 ID。Drive 授权独立于工作台登录，用户可以选另一个 Google 账号。不能据此确认工作台身份、扩大文档权限或自动同步。

## Google Cloud 配置

1. 为 Drive 集成使用独立的 Google Cloud 项目。在同一项目中启用 **Google Drive API** 和 **Google Picker API**，配置应用名称、支持邮箱、受众及测试用户。数据访问权限只声明 `https://www.googleapis.com/auth/drive.file`。此范围允许操作应用创建或用户明确授权的文件，见 [Google Drive 范围说明](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)。
2. 在 Google Auth Platform 创建 Web application OAuth 客户端。Authorized JavaScript origins 只填写独立 Drive 页的准确来源，含协议、域名及非默认端口，不含页面路径。开发环境单列 localhost 来源。把客户端 ID 作为 `clientId`，项目编号的十进制字符串作为 `appId`。浏览器不需要客户端密钥。参见 [GIS 浏览器客户端配置](https://developers.google.com/identity/oauth2/web/guides/get-google-api-clientid)。
3. 创建浏览器 API key 作为 `apiKey`，按网站来源限制到独立页所在域，API 限制到 Picker 和 Drive。三个值均为浏览器公开配置，不得放入服务端密钥或用户令牌。按 [Google Picker 配置及示例](https://developers.google.com/workspace/drive/picker/guides/web-picker-sample) 核对项目归属和来源。
4. 在独立 HTTPS 页面为 GIS、Google API 脚本、Picker 框架和 Drive 请求设置最小必要 CSP，测试弹窗与来源限制。不要在编辑器、登录页、密封库或离线产品预加载这些脚本。仅在用户知情同意后调用 `prepare()`，它动态加载 `https://accounts.google.com/gsi/client` 和 `https://apis.google.com/js/api.js`。卸载 script 元素不会卸载已执行的代码，退出时销毁该页面。独立路径本身不构成浏览器安全边界。若跨窗口传输，限定目标来源，校验消息来源、窗口和请求，限于本次选中的数据。

工作台使用服务端配置 `DRIVE_CLIENT_ID`、`DRIVE_APP_ID`、`DRIVE_API_KEY`。缺少任何一项时不加载 Google SDK。用户可从设备或已同步的云盘目录选择 8 MB 以内的 Markdown，编辑后下载副本，也可以返回文档库生成包含素材与高密归档的 ZIP。系统文件选择器中的云盘可用性由设备和云盘应用决定。不要把 OAuth 客户端密钥放到这些字段中。

独立页 `/drive/` 使用 `Cross-Origin-Opener-Policy: same-origin-allow-popups`，按 [GIS 的 CSP 和 COOP 要求](https://developers.google.com/identity/oauth2/web/guides/get-google-api-clientid) 保留授权窗口通信。当前 CSP 在站点基础策略上使用以下 Google 来源，Picker 的实际加载域名仍需用隔离测试项目验证。

| 指令          | 允许的 Google 来源                                                                        |
| ------------- | ----------------------------------------------------------------------------------------- |
| `script-src`  | `https://accounts.google.com/gsi/client`、`https://apis.google.com`                       |
| `style-src`   | `https://accounts.google.com/gsi/style`                                                   |
| `connect-src` | `https://accounts.google.com/gsi/`、`https://www.googleapis.com`                          |
| `frame-src`   | `https://accounts.google.com/gsi/`、`https://docs.google.com`、`https://drive.google.com` |

## 浏览器接入

`DrivePage({session})` 使用独立的 ThatsWriteEditor，在三种编辑模式下都关闭图片预览和按需代码高亮。打开其他文件、新建或解绑时会提示放弃未保存的更改，离开时通过浏览器的 `beforeunload` 请求确认。浏览器可能不显示退出提示，尤其是移动端强制关闭时。草稿只在内存里，Drive 页不会将编辑内容发送回工作台。页面退出时调用 `dispose()` 中止操作并清理本地授权。

从 `apps/online/src/drive/google.ts` 引用 `createGoogleDrive`，类型和 `DriveError` 在同目录 `types.ts`。每个 Drive 页面创建一个实例。

```ts
const drive = createGoogleDrive({ clientId, apiKey, appId });

// 分别绑定到用户同意加载和点击授权的事件，避免异步加载丢失弹窗所需的用户手势。
const prepare = () => drive.prepare();
const authorize = () => drive.authorize();
const open = () => drive.open();
const saveCopy = (file: DriveFile, markdown: string) => drive.save(file, markdown);
const saveAs = (name: string, markdown: string) => drive.saveAs(name, markdown);
const disconnect = () => drive.disconnect();
```

- `authorize()` 使用 [GIS Token Model](https://developers.google.com/identity/oauth2/web/guides/use-token-model)，关闭增量授权，拒绝错误、缺失或额外的范围。令牌只存在页面内存中，至多保留一小时并提前 30 秒失效。无刷新令牌，无静默续期。过期、401、重新授权或解绑都会终止原会话的请求，迁移不会切换账号继续写。不要把令牌、上传会话 URL、文档内容或原始错误写入日志、存储、工作台后端或消息。
- `open()` 通过 [Picker](https://developers.google.com/workspace/drive/picker/guides/web-picker) 选择本人文件，允许浏览目录。Markdown 的 MIME 可能是普通文本或二进制，选中后按 Drive 元数据核对所有权、回收站、扩展名及原生 Google 文档类型。交互式打开支持不超过 8 MB 的 UTF-8 `.md`、`.markdown`、`.mdown`、`.mkd`，扩展名不区分大小写。用 [files.get 的 alt=media](https://developers.google.com/workspace/drive/api/guides/manage-downloads) 下载，校验大小和读取前后的版本，拒绝非法编码和空字符。返回 `{id, name, version, markdown}`。按不可信内容处理，禁止自动执行 HTML 或拉取外链。
- `save(file, markdown)` 在复制前后复核源版本，副本名加 ` (copy)`。`saveAs(name, markdown)` 用指定文件名另存。两者返回新文件的完整 `DriveDocument`。[Drive 文件元数据](https://developers.google.com/workspace/drive/api/reference/rest/v3/files) 中的 `version` 是递增的 int64 字符串，不能转为 JS 数字。[files.update](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update) 没有给出本实现可依赖的原子条件写入保证。先查版本再覆盖仍有竞态，因此所有写入仅创建新资源。源版本冲突时保留本地草稿，提示重新打开或显式另存。
- `disconnect()` 先清除本地授权并中止操作，再使用 [GIS revoke](https://developers.google.com/identity/oauth2/web/reference/js-reference) 撤销该应用的授权。失效令牌、弹窗失败或撤销未确认时不能宣称已远端解绑。提示到 Google 账号的第三方应用连接管理页检查。退出页面或清理本地状态不会自动撤销 Google 授权。

## 从官方文档库迁出

迁出页只通过 `api.ownedLibrary(signal)` 读取本人索引，不查询共享目录。共享来源暂时不可用或共享列表未加载完时，仍可迁出自己的文档。每次刷新先清空原选择。若本人索引请求失败、返回 `incomplete: true` 或仍有下一页，页面会阻止迁出，直到成功加载完整清单。

页面按当前用户 ID、所有者角色和未删除状态筛选清单。提交勾选项时，`source.ts` 复查文档库登录身份，调用 `client/export.ts` 的 `migrationFiles` 生成版本快照。它把素材链接改为对应的相对路径，密文按 `.twvault` 导出，包含原始 envelope 字符串、账号和文档 ID。每一项的版本必须覆盖全部字节，包括素材。读不到最新版本时应抛错停止。

```ts
import { migrateToDrive } from "./migrate";

const controller = new AbortController();
const result = await migrateToDrive(drive, {
  folderName,
  files: manifest.map((entry) => ({
    path: entry.relativePath,
    version: entry.revision,
    read: (signal) => readExportBlob(entry, signal),
    currentVersion: (signal) => getLatestRevision(entry, signal),
  })),
  signal: controller.signal,
  onProgress: ({ completed, total, path }) => showProgress(completed, total, path),
});
// 取消按钮调用 controller.abort()。只有成功返回后才能显示整批完成。
showVerifiedFiles(result.folderId, result.files);
```

- `read` 返回原始 Blob。例子中的清单及读取函数由官方库适配层提供。普通文档和素材须使用匹配相对引用的路径，如 `笔记/文章.md` 和 `笔记/assets/photo.png`。传输层不解析或改写 Markdown。对[密封库](./vault.md)只传原始密文归档和恢复所需的原账号与文档标识，使用不泄露标题的路径。禁止把解密内容、密钥、Passkey 响应或恢复码交给 Drive 页面。
- 预检拒绝空路径、绝对 POSIX 路径、反斜线、控制字符、点段、文件与目录碰撞及规范化或大小写导致的歧义。不同目录可以有同名文件。已有同名 Drive 文件或目录不参与合并，每次运行都新建文件夹，用 ID 追踪层级，保留原相对路径。不会查找、覆盖或删除任何旧文件。
- 使用 [files.create](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/create) 的 `ignoreDefaultVisibility=true` 跳过域默认可见性。只向本次创建的目录写入，创建后检查所有权、未共享状态、文件名和父目录。父目录权限仍会继承，外部并发更改共享状态与写入之间无法原子隔离。不要在迁移中移动或共享目录。
- 顶层文件夹首次回读时必须能确认唯一的父目录 ID。每次写入前沿本次创建的目录逐级复查，整批结束时再核对一次。即使顶层文件夹仍归本人且未共享，只要父目录变化或无法确认，就停止迁出并提示检查已有副本。校验以首次回读为基准，无法排除两次检查之间发生的移动。
- 按 [Google 上传指南](https://developers.google.com/workspace/drive/api/guides/manage-uploads)，不超过 5,000,000 字节的文件用 multipart，较大文件使用 resumable 会话一次 PUT。只向校验过的 Google 上传地址发送数据。对网络中断、429 和 5xx 使用指数退避和抖动，单次操作最多重试两次。重试沿用 [预分配的文件 ID](https://developers.google.com/workspace/drive/api/guides/create-file)，重试遇 409 仍须实际回读校验。首次 409 直接失败。没有持久化的断点续传。
- 每个文件下载回读，分块逐字节比对，并检查目标版本。进度表示已通过单项校验的数量。整批完成前再次检查目标和源版本。源或目标有变化、权限不足、校验失败或取消时立即停止，前面已写入的副本可能保留。最终检查不是跨服务事务。人工重试会新建另一份目录。**无论成功或失败都不会自动删除原稿。**

## 验证边界

```sh
pnpm exec vitest run apps/online/src/drive/google.test.ts
pnpm exec vitest run apps/online/src/drive/migrate.test.ts
pnpm exec vitest run apps/online/src/drive/{DrivePage,DeviceFile}.test.tsx
```

测试模拟 GIS、Picker、网络及源清单，覆盖脚本加载时机、拒绝授权、失效与撤销、版本冲突、只创建、私有目录、重试、回读不一致、二进制归档、取消和路径碰撞。未连接真实 Google 账号或更改云配置。上线前仍需在隔离测试项目验证实际同意页、弹窗策略、Picker 文件可见性、企业域共享策略、跨域上传响应头、配额及大文件内存占用。
