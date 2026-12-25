# ThatsWrite

ThatsWrite 是一款基于 CodeMirror 6、Lezer 和 React 19 的 Markdown 编辑器。纯编辑、实时预览和源代码共用一份 Markdown 文档。切换模式、开关插件时，正文、选区和撤销记录都留在原来的编辑器实例中。

## 试用工作台

在仓库根目录运行以下命令，打开 Vite 输出的本地地址。默认端口为 5179。

```bash
pnpm install
pnpm dev
```

- 打开[星空摄影手记](http://localhost:5179/?doc=field-notes)，从「大纲」跳到「拍摄清单」，勾选任务，再打开「分屏对比」检查进度。切换到纯 GFM，按 ⌘/Ctrl + Z 可以撤销刚才的勾选。
- 在[空白文档](http://localhost:5179/?doc=blank)点「工具」插入表格。直接录入字段名，按 Tab 前进，Shift + Tab 后退，末格再按 Tab 添加一行。按 Esc 再按 Tab 可恢复浏览器的焦点导航。
- 在「时间预算」里点击公式修改源码。切到实时预览，可在源码下方看结果。点入 TypeScript 代码，在「工具」里把语言改为 `js`，检查重点行和正文是否保留。
- 切到「双实例联动」，两个编辑器同步模式，各自保存文字。底部「原始 Markdown」显示主稿源码。「插件库」可以逐项开关、切为纯 GFM 或恢复工作台默认组合。

**草稿只在当前页面内存中保留。** 切换示例后可以切回继续写。切换文档会开始新的撤销记录。刷新或关闭页面前请复制源码。主题和非受控模式偏好会保存在浏览器本地。

## 接入 React

不传 `plugins` 时，两个组件使用 CommonMark 和 GFM 解析器。工作台有 11 个插件可选，默认开启其中 10 个，段落专注需手动开启。库的 `recommendedPlugins` 仍只包含七色荧光笔、CJK 标点强调和树状图。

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

`mode` 属性由宿主控制，`onModeChange` 发出切换请求。使用 `defaultMode` 时，具有相同 `storageKey` 的实例会同步偏好。多个独立的服务端渲染根建议分别传不同的 React `identifierPrefix`，客户端水合时沿用同一前缀。

## 插件速查

| 插件工厂 | 使用方法 |
| --- | --- |
| `outlinePlugin()` | 搜索 ATX 与 Setext 标题。普通段落或空行可插入章节链接，如 `[清单](#拍摄清单)`。编辑时按 ⌘/Ctrl 点击或在链接内按 Alt + Enter。只读视图单击跳转。 |
| `focusPlugin()` | 突出光标所在段落、列表项或代码块。跨段选择、失焦和只读时暂停。 |
| `writingStatsPlugin()` | 分别统计全文和主选区。汉字按 Unicode Han 字符计，词按连续拉丁字母和数字计，字符按非空白正文码点计，含标点。保留链接文字和行内代码，忽略围栏、图片数据和链接目标。 |
| `taskListPlugin()` | 在「工具」里查看任务进度，完成或重开当前行、选区内的任务。一次修改可一步撤销。只读视图显示完成数。 |
| `calloutPlugin()` | 识别顶层引用独占首行的 `> [!TIP]`，支持 NOTE、TIP、IMPORTANT、WARNING、CAUTION。选择正文后可直接应用。 |
| `tableEditingPlugin()` | 在顶层等列的 GFM 多列表格中用键盘换格。离开表格显示网格，点击单元格回到源码编辑。源代码模式保留原生 Tab。 |
| `codeBlockPlugin()` | 复制普通围栏正文，保留空行和缩进。用 `ts{1,3-4}` 标记重点行。在普通闭合围栏内可原位修改语言。 |
| `mathBlockPlugin()` | 将顶层闭合 `math` 围栏中的 LaTeX 按需渲染为 MathML。错误、受限命令、加载失败或超过 4096 个 UTF-16 码元时保留原文。 |
| `highlightPlugin()` | `==文字==` 默认黄色，`==文字=={.pink}` 指定颜色。支持七色，未知属性按字面保留。 |
| `cjkEmphasisPlugin()` | 识别紧贴中文标点的强调，例如 `中文**“加粗”**示例`。 |
| `treeBlockPlugin()` | 顶层闭合 `tree` 围栏支持缩进列表、重复短横线及 YAML 风格键值。左列显示层级，右列对齐注释。 |

### 兼容边界

- 文内链接根据标题文本生成片段，重名使用 `-1`、`-2` 等后缀。标题重命名后需自行更新引用。只读端会标出失效链接，编辑器会拦截失效的页内跳转。
- 工具在可能截断表格、列表、代码或其他结构时拒绝写入。插入章节链接时，请先将光标移出标题或选中单行正文。插入提示块时，完整选择表格或列表。
- 编辑器表格预览支持基本的行内排版。链接、图片、HTML 与未知语法在网格内保留文本。只读视图继续按自身的链接与图片规则渲染。单列、嵌套及不规则表格保留可编辑源码。
- 公式插件不解析行内美元符号。KaTeX 使用 `trust: false` 并限制展开次数和尺寸。实际排版依赖浏览器原生 MathML。特殊围栏 `math`、`tree`、`mermaid` 不应用普通代码工具。未启用专用渲染时显示标准代码块。
- 复制功能需要浏览器允许写剪贴板，失败时会提示。组件不执行文稿中的原始 HTML。弹层使用 React Aria，链接和图片检查 URL 协议。

更多产品对照、技术取舍和验收顺序见[插件调研与执行计划](docs/plugin-roadmap.md)。

## 仓库与验证

| 路径 | 内容 |
| --- | --- |
| `packages/core` | `@thatswrite/core` 编辑器内核、解析器、插件和命令 |
| `packages/react` | `@thatswrite/react` 编辑器、只读视图、React Aria 工具栏和亮暗主题 |
| `apps/playground` | Vite、Tailwind CSS 和 daisyUI 工作台 |

```bash
pnpm typecheck
pnpm test
pnpm lint
pnpm build
```

## Cloudflare Workers Static Assets

`apps/playground/wrangler.jsonc` 配置了 `thatswrite.zako.tv`。先运行 `pnpm build`，再用 `pnpm cf:dev` 本地模拟。`pnpm cf:deploy` 会构建并发布到该域名，需先完成 Cloudflare 授权并确认目标域名。
