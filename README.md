# ThatsWrite

基于 **CodeMirror 6**、**`@lezer/markdown`** 与 **React 19** 构建的三模式 Markdown 编辑器，坚持 **Markdown 为唯一事实来源（SSOT）**，采用 **纯 CommonMark + GFM 内核 + 可插拔语法扩展** 架构。

## 核心特性

### 1. 三种编辑模式无缝切换
所有模式共享同一份 CodeMirror 文档状态，切换模式时完整保留文档内容、光标选区与撤销/重做历史，并通过 `localStorage` 与同页事件实现多实例实时联动：

- **纯编辑（Pure Edit，默认）**：面向普通写作的所见即所得体验，语法标记全程隐藏，内置 AST 自愈与最小转义防误触保护。
- **实时预览（Live Preview）**：类 Typora 体验，光标进入语法节点时铺设弱底色并轻量展开语法标记，离开后自动折叠。
- **源代码（Source）**：原始 Markdown 源码视图，搭配比正文更轻的语义化语法着色。

### 2. 纯 GFM 内核与插件化扩展
- **默认纯 GFM**：不传 `plugins` 时，`@thatswrite/core` 与 `@thatswrite/react` 严格遵循标准 CommonMark + GFM，无任何非标准语法侵入。
- **官方内置插件**：
  - `highlightPlugin()`：七色荧光笔语法（`==text==` / `==text=={.color}`，严格七色白名单，非法属性字面保留），启用后工具栏自动显示基于 React Aria 的七色荧光笔弹层。
  - `cjkEmphasisPlugin()`：CJK 标点相邻强调增强（支持 `中文**“加粗”**示例` 等紧贴中文标点的强调解析）。
  - `treeBlockPlugin()`：将 ` ```tree ` 代码块渲染为表格形态的树状视图（兼容 `- -` 多级重复、标准缩进列表、Tab/空格纯缩进、YAML 对象与列表树及右列注释对齐）。
  - `recommendedPlugins`：一键启用上述推荐插件组合。

### 3. 现代样式与无障碍体验
- 全量使用语义化 CSS 变量、`oklch` 色彩空间、`4px` 间距网格与 CSS `@layer` 分层，内置亮/暗双主题适配。
- 工具栏采用 CSS Container Query（`@container`），窄容器下自动折叠模式文字、保持单行不换行。
- 所有弹层均基于 `react-aria-components` 构建，链接与图片统一执行安全协议校验（拒绝 `javascript:` 等不安全协议）。

## 仓库结构

- `packages/core`（`@thatswrite/core`）：框架无关的 CodeMirror 6 编辑器内核、三模式装饰引擎、Pure Edit 自愈与官方语法插件。
- `packages/react`（`@thatswrite/react`）：React 19 编辑器组件（`ThatsWriteEditor`）、只读渲染视图（`ThatsWriteView`）、无障碍工具栏与主题令牌。
- `apps/playground`（`@thatswrite/playground`）：基于 Vite + Tailwind CSS v4 + daisyUI 5 的交互式演示工作台，含纯 GFM 与插件热切换演示。

## 快速开始

### 本地开发

```bash
pnpm install
pnpm dev
```

### 质量检查与构建

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

## 部署到 Cloudflare（Workers Static Assets）

`apps/playground` 已内置 `wrangler.jsonc`（已配置自定义域名 `thatswrite.zako.tv`）与 `public/_headers`，可直接通过根目录脚本本地模拟或一键部署：

```bash
# 构建并在本地启动 Wrangler Workers Static Assets 预览
pnpm cf:dev

# 构建并部署到 Cloudflare Workers（绑定 https://thatswrite.zako.tv）
pnpm cf:deploy
```

> 首次部署前请先执行 `pnpm --filter @thatswrite/playground exec wrangler login` 完成 Cloudflare 账号授权，并确保域名 `zako.tv` 已托管在当前 Cloudflare 账号下；部署完成后将自动绑定 `https://thatswrite.zako.tv`。
