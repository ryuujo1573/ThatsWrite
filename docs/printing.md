# 打印当前文稿与保存 PDF

在插件库启用「打印与 PDF」，从标题栏或「文件」菜单打开打印设置。双栏时，先点入主稿或速记，再核对设置窗口中的文稿名。未保存的编辑和只读文稿都可以打印。选择纸张、方向和四边统一的页边距后，点「打印」。若系统提供「另存为 PDF」，在打印窗口选择该目标即可。需要纯正文时，请关闭浏览器的页眉和页脚。

支持 A3、A4、A5、ISO B5、Letter 和 Legal。默认为 A4 纵向，四边各 16 mm。设置里的缩略图展示纸张比例与边距。最终页数、缩放、无边距能力和 PDF 文件名由浏览器及打印设备决定。

## React 接入

```tsx
import { PrintButton, printPlugin, type ThatsWritePlugin } from "@thatswrite/react";
import "@thatswrite/react/styles.css";

const localImages: ThatsWritePlugin = {
  name: "local-images",
  allowImagePreview: (src) => /^data:image\//i.test(src.trim()),
};

const plugins = [printPlugin(), localImages];

function CurrentDocument({ text, title }: { text: string; title: string }) {
  return plugins.some((plugin) => plugin.name === "print") ? (
    <PrintButton markdown={text} title={title} plugins={plugins} />
  ) : null;
}
```

- `printPlugin()` 注册名为 `print` 的可选工具。宿主决定是否挂载按钮、是否注册快捷键。组件本身不拦截全局按键。
- 传入当前文稿完整的 Markdown 字符串和与预览相同的插件数组。上例对本地文件和速记额外限制图片来源。所有 `allowImagePreview` 否决规则和内核 URL 校验都生效。被策略禁止的图片保留原始 Markdown，不会为打印读取磁盘、请求远端图片或申请文件权限。允许外链的宿主可能产生正常的图片请求。
- 标题栏可常驻一个 `PrintButton`，传入可选的 `isOpen` 和 `onOpenChange`。从文件菜单打开时，同时关闭菜单并将 `isOpen` 设为 `true`。关闭、切换正文或标题、卸载按钮会中止准备中的任务。
- 保留标准样式入口。打印框架从宿主文档复制样式表，按纸张与方向写入独立的 `@page`，不更改宿主打印样式。

## 内容和资源

打印使用独立的浅色只读视图，继承文字方向。只复制渲染后的文章，去掉大纲按钮、统计、代码复制及图表控制，复选框转为静态标记。编辑器状态、选区、历史与文件保持原样。超宽表格会按列分组，保留表头并重复首列。长代码会折行，图片按可打印区域缩放。

准备期间可以取消。代码高亮、公式和 Mermaid 并行等待，分别最多 800 毫秒、4 秒和 20 秒，失败或超时保留可读源码。图片解码最多等待 12 秒，失败时保留图注或替代文字。样式表及字体各自最多等待 10 秒，超时可重试。

交给系统后，请在系统窗口取消。组件在收到 `afterprint` 后移除临时框架，对缺少事件的浏览器设有两分钟清理上限。浏览器不会告知网页用户最终选择了打印、保存还是取消。
