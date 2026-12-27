# 右键菜单插件

`@thatswrite/react` 导出 `contextMenuPlugin(options?)`，插件名为 `context-menu`。它通过 `cmExtensions` 安装在每个编辑器实例上。组件只需传入 `plugins`。直接调用 `createThatsWriteEditor` 的宿主也能用同一个插件，页面需要 React 19、React DOM 和组件库样式。只读渲染组件 `ThatsWriteView` 不创建 CodeMirror 实例。

## 使用默认菜单

```ts
import { createThatsWriteEditor } from "@thatswrite/core";
import { contextMenuPlugin, highlightPlugin } from "@thatswrite/react";
import "@thatswrite/react/styles.css";

const plugins = [highlightPlugin(), contextMenuPlugin()];
const editor = createThatsWriteEditor({
  parent: document.querySelector<HTMLElement>("#editor")!,
  initialValue: "选择这段文字，再单击右键。",
  plugins,
});

// 也可以把 plugins 传给 <ThatsWriteEditor plugins={plugins} />。
// 宿主卸载时调用 editor.destroy()，React 组件会自动处理。
```

`contextMenuPlugin({ items: (defaults) => defaults })` 与省略配置等价。每次打开都会重新计算可用项和翻译，`defaults` 是新数组。若使用 `recommendedPlugins`，里面已包含 `highlightPlugin()`。菜单本身不会改变 Markdown 语法。React 宿主应保持插件实例稳定，更新配置时再创建新实例。

## 按业务定制

`items(defaults, context)` 同步返回最终菜单数组。每项包含唯一的非空字符串 `id`、纯文本 `label`、可选的布尔值 `disabled` 和 `action(context)`。重复 ID 只采用第一项。可以原样返回、修改或组合数组。返回 `[]` 保留系统菜单。默认项随选区变化，请用 ID 查找。

```ts
import { t } from "@thatswrite/core";
import { contextMenuPlugin, type ContextMenuItem } from "@thatswrite/react";

export function reviewMenu(canReview: boolean, inspect: (line: number, text: string) => void) {
  return contextMenuPlugin({
    items(defaults, context) {
      if (context.mode === "source") return [];
      const review: ContextMenuItem = {
        id: "review-line",
        label: t("查看第 {n} 行", { n: context.line }),
        disabled: !canReview,
        action({ view, line, isCurrent }) {
          if (isCurrent()) inspect(line, view.state.doc.line(line).text);
        },
      };
      const formatting = defaults
        .filter((item) => item.id !== "strikethrough")
        .map((item): ContextMenuItem => {
          if (item.id === "bold") return { ...item, label: t("粗体") };
          if (item.id === "italic") return { ...item, disabled: !canReview };
          if (item.id === "inlineCode") {
            return {
              ...item,
              label: t("查看选中文本"),
              action: ({ line, selectedText }) => inspect(line, selectedText),
            };
          }
          return item;
        });
      return [review, ...formatting.reverse()];
    },
  });
}
```

这个例子在没有选区时仍提供行级操作。只想定制默认文字菜单时，可在开头加上 `if (!defaults.length) return []`。如需包裹原命令，先保存原来的 `action`，再在新回调里同步调用它。

## 命中位置与有效期

两个回调都接收同一次打开的 `ContextMenuContext`。打开菜单本身不移动选区。

| 字段                        | 含义                                                                                                                                                 |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `view`、`mode`              | 当前实例的 CodeMirror EditorView，以及打开时的 `pure`、`live` 或 `source`                                                                            |
| `trigger`、`coords`         | `pointer` 使用右键的视口坐标 `{ x, y }`，`keyboard` 使用主选区 head 的左下角，单位为 CSS 像素                                                        |
| `offset`、`line`、`column`  | 指针经 `view.posAtCoords` 映射到 Markdown 文档，键盘使用 head。offset 从 0 开始，行列从 1 开始，偏移和列按 UTF-16 计数，包含隐藏标记，换行按 LF 计算 |
| `node`、`range`、`path`     | 命中的 Lezer Markdown 节点，其范围 `{ from, to }` 左闭右开。路径是从根到该节点的节点数组。边界通常向右解析，行尾或非空选区右端向左解析               |
| `selection`、`selectedText` | 完整的 CM EditorSelection 快照和主选区的 Markdown 原文。选区范围在 `selection.main.from/to`，方向看 `anchor/head`。命中点可以在选区之外              |
| `isCurrent()`               | 本次菜单仍有效、文档与选区没变、编辑器仍可编辑且未开始输入法组合时为真                                                                               |

`items` 只负责构造菜单。执行操作前插件会再次检查有效性。文档、选区、模式或配置变化，开始输入法组合，重置或销毁编辑器，重新打开或关闭菜单，都会使旧会话失效。即使撤销后文本相同，旧操作也不会恢复。操作最多执行一次，回调同步返回时关闭菜单，不等待 Promise。异步操作可先保存要展示的字符串。跨越 `await` 后不要用旧偏移写入，请重新按当前文档定位和确认。业务方直接调用 `view.dispatch` 时需自行保证写入正确。

## 可用范围与交互

- 三种模式共用同一份 Markdown。单一、非空、首尾无空白、同一行内的文字选区才提供默认格式项，命中点要在选区内或端点。代码块、图片、链接地址、结构标记、切断成对标记的选区等不提供默认格式项。
- 默认顺序为 `bold`、`italic`、`highlight`、`strikethrough`、`inlineCode`。荧光笔依赖 `highlightPlugin()`，新增时为黄色。完整选中可识别的高亮内容后再次执行会一并去掉原颜色属性。
- 仅在命令能安全切换时显示该项。例如选中 `one **two**` 时可添加删除线，但不重复加粗或把已有标记转成行内代码。只选中高亮段里的部分文字不会提供会清除整段的荧光笔操作。单反引号行内代码仅支持完整选中后取消。内置命令保留选区方向，撤销、重做使用编辑器原有历史。
- 鼠标右键、菜单键和 Shift+F10 可以打开菜单。只读、输入法组合中、触摸或笔长按、无法映射位置时保留原生行为。没有可显示项目时不拦截。React Aria Popover 处理避边。用上下方向键、Home、End 或输入文字定位选项，用 Enter 或空格执行。Esc 或 Tab 关闭并返回编辑器。操作主动移走焦点时尊重目标控件。
- 外部点击、焦点移出、外部滚动、窗口缩放或失焦、切换语言会关闭菜单。菜单内部可滚动。关闭会移除监听器和挂载点，React 根在微任务中卸载。菜单通过页面级 portal 显示，自定义主题应覆盖该 portal 所在区域。
