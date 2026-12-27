# 工作台主题与安装窗口

## 主题切换

工作台在 `app.css` 之后导入 `./native-frame.css`，让样式沿用 `thatswrite.utilities` 层。根组件调用一次 `useNativeFrame(theme)`。它在绘制前设置根元素的 `data-theme`、`dark` 类，并用 `--tw-surface-elevated` 更新已有的 `theme-color`。主题偏好的读取和保存仍由工作台负责。

桌面工具栏与窄屏选项中的主题按钮共用以下处理。鼠标按下时保留编辑器焦点，键盘仍能聚焦和激活按钮。不要拦截触摸、滚动或输入法事件。

```tsx
onPointerDown={(event) => {
  if (event.pointerType === "mouse" && event.button === 0) event.preventDefault();
}}
onClick={(event) =>
  revealTheme(event.currentTarget, () =>
    setTheme((previous) => (previous === "light" ? "dark" : "light")),
  )
}
```

[View Transitions](https://developer.mozilla.org/en-US/docs/Web/API/Document/startViewTransition) 捕获旧画面后，`revealTheme` 在回调里用 `flushSync` 提交新主题。旧画面保持不透明，新画面从按钮中心沿径向渐变展开，直到不透明部分覆盖最远角。动画不复制编辑器 DOM，不操作选区、历史和滚动。连续点击会[跳过上一段动画](https://developer.mozilla.org/en-US/docs/Web/API/ViewTransition/skipTransition)，每次状态更新只执行一次。请保留函数式更新，避免两次点击读到同一个旧值。减少动态效果、页面隐藏、缺少必要 API 或启动失败时直接更新。首次启动画面的明暗取决于入口加载前的 HTML 与 CSS。

## 窗口布局

manifest 优先请求 `window-controls-overlay`，并保留 `standalone` 回退。普通浏览器页面和未开启覆盖层的应用沿用原工具栏。工作台会识别这两个安装模式。

[Window Controls Overlay](https://web.dev/articles/window-controls-overlay) 开启时，`env(titlebar-area-*)` 给出系统按钮之外的矩形。左右边距按物理坐标计算，可容纳 macOS 左侧按钮及 Windows 右侧按钮。控件顺序按文档方向排列。监听 [geometrychange](https://developer.mozilla.org/en-US/docs/Web/API/WindowControlsOverlay/geometrychange_event) 以响应窗口缩放和覆盖层显隐。

- 可用宽度至少 840 CSS 像素时，操作区与窗口按钮同排。标题栏空白处可拖动，链接、表单、按钮、文档区、布局和操作组均为 `no-drag`。
- 空间不足时，操作区移到系统按钮下方。标题栏能容纳品牌链接时在可用区域居中显示，否则只留拖动区。文件和打印弹窗也避开标题栏。
- 复用 `.pg-header`、`.pg-brand`、`.pg-samples`、`.pg-layout`、`.pg-layout-picker`、`.pg-actions`，无需额外 JSX 属性。新增自定义交互控件时检查其拖动区域和无障碍名称。

## 系统快捷入口

直接编辑 `apps/playground/public/manifest.webmanifest` 的 `shortcuts` 数组即可调整顺序、名称和目标。系统可截断列表。保留文件关联、协议处理和原有启动方式。

| 默认名称     | 目标                         | 工作台接入                               |
| ------------ | ---------------------------- | ---------------------------------------- |
| 新建文档     | `/?doc=blank`                | 打开空白文档入口                         |
| 打开本地文件 | `/#open`                     | 沿用打开流程，按浏览器要求由用户选择文件 |
| 最近打开     | `/?doc=blank&library=recent` | 在文件面板展示最近打开记录               |
| 本机草稿     | `/?doc=blank&library=drafts` | 在文件面板展示本机草稿                   |

[WebKit 的 Safari 17.4 说明](https://webkit.org/blog/15063/webkit-features-in-safari-17-4/)确认 macOS Sonoma 的 Web App 可将快捷入口显示在“文件”菜单和 Dock 上下文菜单。入口只能打开指定 URL，网页无法任意注册系统菜单、分配系统快捷键或绕过文件授权。

按 [Web App Manifest 规范](https://www.w3.org/TR/appmanifest/) 为每个入口设置中文 `name` 和 `name_localized` 语言表，阿拉伯语显式声明 `rtl`。支持该字段的浏览器或系统按语言偏好选择名称，其他环境显示默认中文。WebKit 关于快捷入口的说明没有保证支持本地化字段。应用内切换语言不会直接修改已安装的菜单，更新时机由浏览器和系统决定。

## 验证边界

- `pnpm exec vitest run apps/playground/src/native-frame.test.ts` 覆盖按钮坐标、连续点击、降级、文本框焦点与选区、模拟窗口变化、卸载和 manifest 契约。
- 独立无头 Chrome 页面实测了起点、中段、终点的渐变和混合模式。另用简化工具栏、模拟显示模式与矩形，在 320 至 1440 CSS 像素、LTR 和 RTL 下检查控件边界和拖动样式。隔离配置中的 Chrome 已验证实际安装、独立窗口文件打开、按需安装和离线启动。该窗口使用 standalone 模式。
- 仍需在 macOS 和 Windows 桌面上验证覆盖层拖窗、窗口按钮、全屏、缩放及弹窗。Safari 需检查“文件”菜单和 Dock 中实际显示的入口、语言和启动结果。
