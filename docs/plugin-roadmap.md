# ThatsWrite 插件调研与执行计划

## 取舍原则

以技术写作者的一篇文档为单位，先解决查找章节、标注风险、复制示例、整理表格和跟进任务。判断依据是多款产品公开支持、能从现有 Markdown 推导、关闭后仍可阅读、可以在本地验证。下表记录公开文档能证明的能力和本项目的选择。没有用文档出现次数推算市场份额，也没有做用户频率调查。

| 写作场景 | 可核对的产品实现 | 本轮选择与边界 |
| --- | --- | --- |
| 提醒评审者注意风险 | [GitHub Alerts](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax#alerts) 有五种提示类型。[GitLab](https://docs.gitlab.com/user/markdown/#alerts) 和 [VitePress](https://vitepress.dev/guide/markdown#github-flavored-alerts) 也可写自定义标题。[Obsidian](https://obsidian.md/help/callouts) 还支持折叠和嵌套。 | 只认顶层引用独占首行的五种标记。选段一键插入，文字标签和颜色同时传达类型。自定义标题、未知类型原样留在普通引用里。 |
| 在长文与附录之间跳转 | [Obsidian](https://obsidian.md/help/plugins/outline) 列出当前笔记标题，[Bear](https://bear.app/faq/how-to-use-the-info-panel-table-of-contents-and-backlinks-in-bear/) 将目录与统计结合，[Joplin](https://joplinapp.org/help/apps/markdown/) 可写入目录占位符。 | 由当前文档标题生成导航，支持标准片段链接。编辑与只读使用同一定位逻辑。重名有序消歧，每个实例单独定位，文档无额外目录标记。 |
| 修改一段中文稿件 | [Typora](https://support.typora.io/Focus-and-Typewriter-Mode/) 和 [iA Writer](https://ia.net/writer/support/editor/focus-mode) 提供专注写作。[Typora 字数统计](https://support.typora.io/Word-Count/) 与 [iA 统计](https://ia.net/writer/support/editor/stats) 均提供选区反馈。 | 段落专注和正文统计独立开关。只提示活动范围，不强制滚动。汉字与连续拉丁字母数字串分开计算，代码块、图片数据和链接目的地不计入正文。 |
| 重用技术示例 | [Typora](https://docs.typora.io/guide/code-blocks) 支持指定代码语言和复制围栏正文。[VitePress](https://vitepress.dev/guide/markdown#line-highlighting-in-code-blocks) 支持重点行。 | 在普通围栏原位修改语言，保留有效的重点行标记。复制保留缩进和空行。无效标记回退普通代码，特殊围栏交给对应插件。 |
| 填写参数表 | [Typora 表格编辑](https://support.typora.io/Table-Editing/) 有行列操作，[GitHub 表格语法](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/organizing-information-with-tables) 支持转义竖线。 | 插入合法 GFM 表格，直接编辑活动格并保持其他格的预览，按 Tab 在单元格间跳转并在末尾加行。源码模式不拦截 Tab，保留离开编辑器的键盘路径。 |
| 整理评审清单 | [Typora 任务清单](https://support.typora.io/Task-List/) 提供任务状态操作，[GitHub 任务列表](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax#task-lists) 使用可移植的复选框标记。 | 保留单项点击，新增按选区批量完成和重开。只改任务标记，可以一次撤销。 |
| 写下计算过程 | [GitHub](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/writing-mathematical-expressions) 支持数学围栏和行内公式，[VS Code](https://code.visualstudio.com/docs/languages/markdown) 使用 KaTeX。 | 选择顶层闭合 `math` 围栏，按需加载 [KaTeX](https://katex.org/docs/options.html) 输出原生 MathML。禁用可信模式，限制输入规模、宏展开和尺寸。加载失败、受限命令或错误公式保持可读和可编辑。 |
| 描述技术流程 | [GitHub](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-diagrams) 支持 Mermaid 围栏。[Mermaid.js](https://mermaid.js.org/config/web-worker.html) 可以在 Web Worker 中渲染。 | 顶层闭合围栏按需渲染为静态 SVG 图片，限制图规模、尺寸和耗时，禁用交互链接与外部图片。在线和离线均在本机处理。 |

## 工作台已接入的扩展

[插件库](plugin-storage.md)将大型资源独立分包，离线安装后可单独移除。选中文本后通过[右键菜单](context-menu.md)调整行内排版，编写技术文稿时可打开[代码语法和重点行](code-blocks.md)或[本机 Markdown 检查](markdown-lint.md)。文稿可按纸面规格[打印或保存 PDF](printing.md)。[界面语言](i18n.md)和[安装窗口](native-frame.md)由宿主管理。

## 执行顺序与验收

1. **保护现有输入。** 先记录改动前测试与构建。用 CodeMirror Compartment 热切换语法、装饰和命令。检查反向选区、撤销重做、只读即时切换、语法卸载、输入法组词边界、现有高亮与 tree 行为。
2. **按场景并行实现。** 识别与命令落在 core，React 复用解析结果和主题。单个插件不能给未启用的实例增加标记、菜单或快捷键。按需启用写作辅助，保留原有推荐集合。
3. **在工作台验证。** 用一份可操作的示例覆盖各功能。切换纯 GFM、分屏、双实例与明暗主题。验证窄容器、失效链接、无剪贴板权限和代码示例中的字面量。分屏切换不应清空主编辑器历史。
4. **独立复核。** 单独会话做代码评审和场景验收。按实际复现修复问题，再跑全仓类型检查、测试、lint 和构建。

## 暂缓项

- [Obsidian 反向链接](https://obsidian.md/help/plugins/backlinks) 依赖宿主提供文件范围、稳定身份及刷新规则。单文档组件先保证篇内跳转可靠。
- 脚注定义可能与 Lezer 现有引用定义重叠，先明确多次引用、回跳和同名定义的兼容方案。
- 不执行原始 HTML。折叠内容若后续加入，使用明确语法和受控组件，保留源码回退。
