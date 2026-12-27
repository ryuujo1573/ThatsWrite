# ThatsWrite

[在线文档](https://write.zako.tv/) · [本地工作台](https://thatswrite.zako.tv/) · [空白草稿](https://thatswrite.zako.tv/?doc=blank) · [版本下载](https://github.com/ryuujo1573/ThatsWrite/releases) · [构建状态](https://github.com/ryuujo1573/ThatsWrite/actions/workflows/ci.yml) · [BSD-3-Clause](LICENSE)

ThatsWrite 是一款基于 CodeMirror 6、Lezer 和 React 19 的 Markdown 编辑器。纯编辑、实时预览和源代码共用一份 Markdown 文档。切换模式、开关插件时，正文、选区和撤销记录都留在原来的编辑器实例中。

## 和伙伴一起写

在[在线文档](https://write.zako.tv/)用 Zako 账号登录，选择「协作指南」。从右上角的「分享」邀请伙伴，给他评论或编辑权限。选中一句话就能发起讨论，双方可以同时改稿、看到彼此的选区，并且分别撤销自己的编辑。

![海岸声音采集计划中的协作者光标、行内选区、评论回复和录音排期表](docs/images/online-review.png)

每个免费账号有 **100 MB** 空间，包含素材、版本、评论、密文和回收站。普通文档由服务器处理正文。需要保密时，请从文档库另建仅供本人使用的高密文档，在设备上加密标题、正文和附件，并单独保存恢复码。

- [使用、限额与设计取舍](docs/online/README.md) · [分享权限](docs/online/access.md) · [断线与冲突](docs/online/collaboration.md) · [高密文档](docs/online/vault.md)
- 「备份文档库」生成 ZIP。配置 [Google Drive](docs/online/google-drive.md) 后还可授权选择自己的 Markdown，或把官方库迁出为私有副本。未连接 Google 时可通过系统文件选择器打开本机或云盘目录中的文件。
- 本地工作台与云端文档库分开。工作台的草稿不会自动上传。在本机试用协作功能可执行 `pnpm online`，从两个独立的浏览器配置访问 [localhost:8789](http://localhost:8789/)，选择不同测试账号。

![ThatsWrite 工作台中的星空摄影手记、参数表、提示块和插件库](docs/images/workbench.png)

## 试用工作台

- 打开[星空摄影手记](https://thatswrite.zako.tv/?doc=field-notes)，从「大纲」跳到「拍摄清单」，勾选任务，再打开「分屏对比」检查进度。切换到纯 GFM，按 ⌘/Ctrl + Z 撤销刚才的勾选。
- 在[空白文档](https://thatswrite.zako.tv/?doc=blank)点「工具」插入表格。录入字段名，按 Tab 前进，Shift + Tab 后退，末格再按 Tab 添加一行。按 Esc 再按 Tab 让焦点离开。触屏可以用表格上方的按钮换格、加行和另起一段。
- 从插件库安装「数学公式」和「代码语法高亮」。在「时间预算」里点公式的「编辑」修改源码。切到实时预览，可在源码下方看结果。点入 TypeScript 代码，在「工具」里把语言改为 `js`，检查重点行和正文是否保留。
- 切到「双实例联动」，主稿和侧边速记同步编辑模式，各自保留文字。查看源码、复制和行数跟随当前窗格。窗口变窄后可以在同一位置切换两份文稿。

工作台会在此浏览器中自动备份未保存的修改。要把内容写入文件，请分别保存主稿和侧边速记。切换文档或刷新页面会开始新的撤销记录。

[手机、平板与外接键盘操作指南](docs/mobile.md) · [三模式体验指南](https://thatswrite.zako.tv/?doc=guide)

## 用作本地 Markdown 编辑器

安装依赖后执行 `pnpm editor`，用桌面 Chrome 或 Edge 打开 [本机工作台](http://127.0.0.1:48179/)。在「文件」里安装 ThatsWrite，看到「已可离线使用」后即可离线启动。开发服务器 `pnpm dev` 不注册离线缓存。正式部署需使用 HTTPS。

- 拖入 Markdown 或按 ⌘/Ctrl + O 打开。按 ⌘/Ctrl + S 保存当前窗格，首次写回需浏览器授权。若磁盘内容有变化，请用「另存为」或「下载副本」。不支持文件句柄的浏览器可导入文件和下载副本。
- 安装后，在支持文件关联的系统中用「打开方式 → ThatsWrite」打开 `.md`、`.markdown`、`.mdown` 或 `.mkd`。macOS 也可以执行 `open -a ThatsWrite "/path/to/notes.md"`。文件使用 UTF-8，保留 BOM 和常用换行格式。本地文稿中的外部图片及相对路径图片保留源码。
- 选「文件 → 复制本机链接」获得 `/#open=<id>`，或「复制 PWA 链接」获得 `web+thatswrite://open?id=<id>`。在同一台设备、同一浏览器配置和站点下可重新读取磁盘文件。浏览器可能要求再次授权。「解除此链接的关联」会删除该链接记录。
- 从其他应用传路径时，可使用 `web+thatswrite://open?path=%2FUsers%2Fme%2FMy%20Notes.md` 或 `http://127.0.0.1:48179/#open=%2FUsers%2Fme%2FMy%20Notes.md`。路径用 `encodeURIComponent(path)` 编码一次。首次需核对目录并选择同名文件，浏览器无法从绝对路径直接读取磁盘。链接关联记录只包含标识和用户授权的文件句柄。需要避免暴露路径时，请使用应用生成的 ID 链接。

### 插件、打印和语言

- 点标题栏的拼图打开插件库。数学公式、Mermaid、代码语法高亮和 Markdown 检查与格式化均超过 50 KB，首次打开和安装 PWA 时不下载。单点「安装」会下载并启用该项。「全部安装」只补齐本地缺少的包，保留所有开关状态。
- 关闭开关会保留下载。点击垃圾桶会停用该项并移除它的离线缓存，插件仍留在列表中，可重新安装。内置小工具随编辑器提供，可以关闭。详见[插件安装与离线存储](docs/plugin-storage.md)。
- 选中一行里的几个字，右键或按 Shift + F10 使用加粗、斜体、荧光笔、删除线或行内代码。业务组件可在[右键菜单回调](docs/context-menu.md)中读取位置、选区和 Markdown 节点，返回定制的菜单。
- 通过打印图标、「文件 → 打印或保存为 PDF」或 ⌘/Ctrl + P 打印当前窗格。可选 A3、A4、A5、B5、Letter、Legal，设置方向和页边距，在系统对话框中选择 PDF。详见[打印插件](docs/printing.md)。
- 在标题栏或窄屏「工作台选项」中选择[界面语言](docs/i18n.md)。点击太阳或月亮，页面从按钮中心逐渐切换主题。开启系统的减少动态效果设置后会直接切换。安装窗口和系统入口见[桌面标题栏](docs/native-frame.md)。

### 刷新与草稿恢复

- 刷新同一标签页会恢复当前文档、未保存的正文和侧边速记。看到「草稿已备份」后，即使关闭窗口，也能在同一浏览器和站点的「文件 → 本机草稿」里继续写。用新链接打开文稿时，已有草稿会保留。
- 「文件 → 最近打开」保留最近 20 份文件。支持文件句柄的浏览器可重新读取磁盘文件，权限过期时需重新授权。通过普通文件输入框导入的文稿会保留一份独立副本。清空最近记录不会删除草稿、链接关联或磁盘文件。
- 草稿在本机 IndexedDB 中保存编辑内容及原始版本，刷新时会用标签页存储暂存尚未完成备份的修改。只有手动保存才会写回原文件。如果原文件被其他程序修改，请另存为或下载副本。
- 清除站点数据、浏览器回收存储空间或退出隐私浏览都可能导致本机记录丢失。看到「备份失败」时，请先保存文件或下载副本，再从「文件」中重试备份。

### 编辑 Mermaid 图表

打开[本机图表示例](http://127.0.0.1:48179/?doc=mermaid)，安装并启用「Mermaid 图表」后查看流程图、时序图和状态图。点「工具 → 插入 Mermaid 图表」可插入一张简单流程图。有选区时，工具会用 `mermaid` 围栏包裹选中的源码。也可以直接输入以下 Markdown。

````markdown
```mermaid
flowchart LR
  A[开始] --> B[完成]
```
````

纯编辑模式下点「编辑」回到源码，移出围栏后显示图表。实时预览模式还会在正在编辑的源码下方显示结果。宽图可横向滚动或点「适应宽度」。保存时只写 Markdown。PWA 缓存就绪且图表插件安装完成后可以离线绘图。

## 接入 React

要使用本次新增的 API，请从当前工作区构建两个包。要使用已发布的版本，可在已有 React 和 React DOM 19.3 的应用中从 [v0.1.0](https://github.com/ryuujo1573/ThatsWrite/releases/tag/v0.1.0) 下载两个 `.tgz`，在同一次安装中指定它们。只用 CodeMirror 内核时可单独安装 core。

```bash
npm install ./thatswrite-core-0.1.0.tgz ./thatswrite-react-0.1.0.tgz
```

不传 `plugins` 时，两个组件使用 CommonMark 和 GFM 解析器。当前源码的工作台有 16 个插件，默认开启 11 个。段落专注默认关闭，另有四个需要安装的扩展。Markdown 检查与格式化也默认关闭。库的 `recommendedPlugins` 仍只包含七色荧光笔、CJK 标点强调和树状图。

```tsx
import { useState } from "react";
import {
  ThatsWriteEditor, ThatsWriteView, recommendedPlugins,
  outlinePlugin, calloutPlugin, writingStatsPlugin, taskListPlugin,
  tableEditingPlugin, codeBlockPlugin, mathBlockPlugin,
} from "@thatswrite/react";
import "@thatswrite/react/styles.css";

const plugins = [
  ...recommendedPlugins, outlinePlugin(), calloutPlugin(),
  writingStatsPlugin(), taskListPlugin(), tableEditingPlugin(),
  codeBlockPlugin(), mathBlockPlugin(),
];

export function Document() {
  const [markdown, setMarkdown] = useState("# 计划\n\n- [ ] 写初稿");
  return (
    <>
      <ThatsWriteEditor value={markdown} onChange={setMarkdown} plugins={plugins} />
      <ThatsWriteView value={markdown} plugins={plugins} />
    </>
  );
}
```

将插件实例保存在组件外或用 `useMemo` 缓存。框架无关的 `createThatsWriteEditor` 也接受 `plugins`，可在同一实例调用 `setPlugins(nextPlugins)`。需要通过宿主更新只读文档时用 `setValue(markdown)`。完全替换文档并清空历史时用 `setValue(markdown, { resetHistory: true })`。

使用本仓库构建的新版包时，可从 `@thatswrite/react` 导入 `mermaidBlockPlugin` 并将 `mermaidBlockPlugin()` 加入上面的数组。v0.1.0 发布包不包含此插件。宿主打包工具需要识别 `new Worker(new URL(..., import.meta.url))` 并生成 ES 模块 Worker，Vite 的配置见[工作台](apps/playground/vite.config.ts)。

`mode` 属性由宿主控制，`onModeChange` 发出切换请求。使用 `defaultMode` 时，具有相同 `storageKey` 的实例会同步偏好。多个独立的服务端渲染根建议分别传不同的 React `identifierPrefix`，客户端水合时沿用同一前缀。

## 插件速查

| 插件工厂 | 使用方法 |
| --- | --- |
| `contextMenuPlugin()` | [React 右键菜单](docs/context-menu.md)。支持按命中位置增删或替换操作，返回空列表时保留浏览器菜单。 |
| `printPlugin()` | 通过 [PrintButton](docs/printing.md) 获取当前文稿并设置打印参数。 |
| `markdownLintPlugin()` | [在本机检查 Markdown](docs/markdown-lint.md)，支持单处修复、同规则批量修复和整篇格式化预览。确认后可一步撤销。 |
| `outlinePlugin()` | 搜索 ATX 与 Setext 标题。普通段落或空行可插入章节链接，如 `[清单](#拍摄清单)`。编辑时按 ⌘/Ctrl 点击或在链接内按 Alt + Enter。只读视图单击跳转。 |
| `focusPlugin()` | 突出光标所在段落、列表项或代码块。跨段选择、失焦和只读时暂停。 |
| `writingStatsPlugin()` | 分别统计全文和主选区。中文分开统计汉字和拉丁字母数字串，其他语言优先使用系统分词。字符按非空白正文码点计，含标点。保留链接文字和行内代码，忽略围栏、图片数据和链接目标。 |
| `taskListPlugin()` | 在「工具」里查看任务进度，完成或重开当前行、选区内的任务。一次修改可一步撤销。只读视图显示完成数。 |
| `calloutPlugin()` | 识别顶层引用独占首行的 `> [!TIP]`，支持 NOTE、TIP、IMPORTANT、WARNING、CAUTION。选择正文后可直接应用。 |
| `tableEditingPlugin()` | [实时预览和纯编辑都可直接在格内修改](docs/table-editing.md)。Tab 换格，末格增行。源代码模式保留原生 Tab。 |
| `codeBlockPlugin()` | [在右上角复制代码，用 `ts {1,3-4}` 或 `ts{1,3-4}` 标记重点行](docs/code-blocks.md)。切换语言时保留元数据。代码着色可单独安装。 |
| `mathBlockPlugin()` | 将顶层闭合 `math` 围栏中的 LaTeX 按需渲染为 MathML。错误、受限命令、加载失败或超过 4096 个 UTF-16 码元时保留原文。 |
| `mermaidBlockPlugin()` | 按需渲染顶层闭合、语言标记仅为 `mermaid` 的围栏。支持亮暗主题、只读和分屏。语法错误或渲染失败时保留源码。 |
| `highlightPlugin()` | `==文字==` 默认黄色，`==文字=={.pink}` 指定颜色。支持七色，未知属性按字面保留。 |
| `cjkEmphasisPlugin()` | 识别紧贴中文标点的强调，例如 `中文**“加粗”**示例`。 |
| `treeBlockPlugin()` | 顶层闭合 `tree` 围栏支持缩进列表、重复短横线及 YAML 风格键值。左列显示层级，右列对齐注释。 |

### 兼容边界

- 文内链接根据标题文本生成片段，重名使用 `-1`、`-2` 等后缀。标题重命名后需自行更新引用。只读端会标出失效链接，编辑器会拦截失效的页内跳转。
- 工具在可能截断表格、列表、代码或其他结构时拒绝写入。插入章节链接时，请先将光标移出标题或选中单行正文。插入提示块时，完整选择表格或列表。
- 编辑器表格预览支持基本的行内排版。链接、图片、HTML 与未知语法在网格内保留文本。只读视图继续按自身的链接与图片规则渲染。单列、嵌套及不规则表格保留可编辑源码。
- 公式插件不解析行内美元符号。KaTeX 使用 `trust: false` 并限制展开次数和尺寸。实际排版依赖浏览器原生 MathML。特殊围栏 `math`、`tree`、`mermaid` 不应用普通代码工具。未启用专用渲染时显示标准代码块。
- Mermaid.js 13 在本地 Worker 中生成静态 SVG 图片，禁用交互链接与外部图片。每张图限 16384 个 UTF-16 码元、300 个节点、500 条边，渲染超过 8 秒或尺寸过大时显示源码。未闭合、嵌套、空白或带额外标记的围栏按普通代码处理。
- 复制功能需要浏览器允许写剪贴板，失败时会提示。组件不执行文稿中的原始 HTML。弹层使用 React Aria，链接和图片检查 URL 协议。

更多产品对照、技术取舍和验收顺序见[插件调研与执行计划](docs/plugin-roadmap.md)。

## 仓库与验证

| 路径 | 内容 |
| --- | --- |
| `packages/core` | `@thatswrite/core` 编辑器内核、解析器、插件和命令 |
| `packages/react` | `@thatswrite/react` 编辑器、只读视图、React Aria 工具栏和亮暗主题 |
| `apps/playground` | Vite、Tailwind CSS 和 daisyUI 工作台 |
| `apps/online` | 登录、文档库、实时协作、个人高密文档和 Google Drive |

使用 Node.js 24 和仓库指定的 pnpm 12.23.0。在根目录运行 `pnpm install --frozen-lockfile` 和 `pnpm dev`，打开 Vite 输出的本地地址，默认端口为 5179。完整检查可按以下顺序运行。

```bash
pnpm typecheck
pnpm test
pnpm lint
pnpm format:check
pnpm build
node apps/playground/scripts/verify-build.mjs
pnpm online:bundle
```

## 构建与发布

[GitHub Actions](.github/workflows/ci.yml) 在拉取请求、`main` 推送和 `v*` 标签上执行检查。非拉取请求的构建会保留以提交 SHA 命名的工作台、在线版和两个可安装的库包。两个站点各自附带项目许可证与依赖声明。在线版使用独立的 [Worker、身份服务和发布流程](docs/online/deployment.md)。

工作台通过 Cloudflare Workers Static Assets 提供服务。`pnpm cf:dev` 可在构建后本地预览。仓库维护者使用已授权的 `gh` 和 Wrangler、本机的 `curl` 及 Node.js 24.4 以上版本进行正式发布。

```bash
pnpm cf:release
pnpm cf:release --deploy
```

第一条命令核对干净工作区、远端 `main` 和成功的 CI 提交，下载该次构建并运行 Wrangler 预演。第二条会重新检查并发布，通过公网逐字节核对入口 HTML、启动脚本、样式和许可文件。合并代码不会自动覆盖生产站点，CI 不保存 Cloudflare 令牌。

自行部署时可以直接下载 Release 中的工作台 ZIP，将解压后的内容发布到站点根目录。使用 Wrangler 部署自己的站点时，先把 [wrangler.jsonc](apps/playground/wrangler.jsonc) 中的 Worker 名与域名换成自己的配置。`pnpm cf:deploy` 会直接构建并上传本地工作区。

## 参与开发

请阅读[提交规范与验证流程](CONTRIBUTING.md)。
