export interface SampleDoc {
  id: string;
  title: string;
  subtitle: string;
  content: string;
}

/**
 * Inline SVG banner encoded as a safe data:image/svg+xml;base64 URI so the
 * playground image preview works reliably offline without external requests.
 */
const SAMPLE_BANNER_DATA_URI =
  "data:image/svg+xml;base64," +
  "PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2NDAiIGhlaWdodD0iMTYwIiB2aWV3Qm94PSIwIDAgNjQwIDE2MCI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iIzBlYTFlOSIvPjxzdG9wIG9mZnNldD0iNTAlIiBzdG9wLWNvbG9yPSIjNjM2NmYxIi8+PHN0b3Agb2Zmc2V0PSIxMDAlIiBzdG9wLWNvbG9yPSIjOGI1Y2Y2Ii8+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHJlY3Qgd2lkdGg9IjY0MCIgaGVpZ2h0PSIxNjAiIHJ4PSIxNiIgZmlsbD0idXJsKCNnKSIvPjx0ZXh0IHg9IjMyMCIgeT0iNzQiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGZpbGw9IiNmZmZmZmYiIGZvbnQtZmFtaWx5PSJzeXN0ZW0tdWksIC1hcHBsZS1zeXN0ZW0sIHNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iMjgiIGZvbnQtd2VpZ2h0PSI3MDAiPlRoYXRzV3JpdGUgTWFya2Rvd24gU1NPVDwvdGV4dD48dGV4dCB4PSIzMjAiIHk9IjExMCIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZmlsbD0iI2UwZTdmZiIgZm9udC1mYW1pbHk9InN5c3RlbS11aSwgLWFwcGxlLXN5c3RlbSwgc2Fucy1zZXJpZiIgZm9udC1zaXplPSIxNSI+57qv57yW6L6RwrfkuI3ml7bpq5jlsI/Ct+a6kOS7o+eggeS4ieaooeW8j+S4gOS9k+WMlzwvdGV4dD48L3N2Zz4=";

export const SAMPLE_DOCS: readonly SampleDoc[] = [
  {
    id: "field-notes",
    title: "星空摄影手记",
    subtitle: "用「大纲」跳转章节，用「工具」插入提示、表格和公式",
    content: `# 星空摄影手记

这次想拍一段 **12 秒的星空延时**。在出发前，先把机位、曝光和时间算清楚，再对照[拍摄清单](#拍摄清单)逐项确认。

> [!TIP]
> 日落前到场，趁天还亮选好前景。==对焦完成后切到手动模式=={.cyan}，避免相机在暗处反复寻找焦点。

## 取景与曝光

让地平线落在画面下方三分之一处，保留远处山脊的轮廓。先拍一张测试片，放大检查星点和边角，再锁定**“第一帧”**的参数。

| 参数 | 初始值 | 现场调整 |
| --- | ---: | --- |
| 光圈 | f/2.8 | 观察边角星点 |
| 快门 | 8 秒 | 星点拖尾时缩短 |
| 间隔 | 10 秒 | 为存储留出时间 |

## 拍摄清单

- [x] 查过月相，标记了两处备选机位
- [x] 清空存储卡，充好备用电池
- [ ] 校准三脚架，拍摄第一张测试片
- [ ] 检查镜头是否结露

## 时间预算

按每秒 24 帧输出，12 秒的成片需要 288 张照片。每 10 秒拍一张，从第一张到最后一张开始曝光，需等待约 48 分钟。

\`\`\`math
T = (12 \\times 24 - 1) \\times 10 = 2870 \\;\\text{s}
\`\`\`

改变成片长度后，可以用下面的函数重新估算等待时间。

\`\`\`ts{2-3}
function minutes(seconds: number, fps = 24, interval = 10) {
  const frames = seconds * fps;
  return Math.ceil(((frames - 1) * interval) / 60);
}
\`\`\`

> [!IMPORTANT]
> 还要留出测试、收纳和最后一帧曝光的时间。回去后先做双份备份，再格式化存储卡。

## 素材归档

\`\`\`tree
night-sky/
  originals/  # 原始照片
    north/   # 北侧机位
    ridge/   # 山脊机位
  edits/     # 调色预设
  exports/   # 延时成片
\`\`\`

[返回开头](#星空摄影手记)
`,
  },
  {
    id: "guide",
    title: "三模式体验指南",
    subtitle: "覆盖全部排版语法、CJK 标点强调与七色荧光笔",
    content: `# ThatsWrite 三模式体验指南

欢迎体验 **ThatsWrite** —— 一款以 **Markdown 为唯一事实来源（SSOT）** 的三模式编辑器。点击工具栏右上角即可在 **纯编辑**、**实时预览** 与 **源代码** 之间无缝切换，切换过程完整保留文档内容、光标位置与撤销历史。

## 1. 行内排版与 CJK 标点强调

支持常见的 **粗体**、*斜体*、~~删除线~~ 以及 \`行内代码\`，并针对中文标点做了强调解析增强：

- 中文**“加粗”**示例：无需在引号前后手动插入空格
- 支持*「斜体」*、**【重点标注】**与（~~已废弃方案~~）组合排版
- 混合使用 \`CodeMirror 6\` 与 **@lezer/markdown** 保持 AST 实时同步

## 2. 七色荧光笔与非法属性字面保留

ThatsWrite 内置七色荧光笔语法，默认黄色可省略属性，其余颜色通过白名单属性指定：

- ==默认黄色荧光笔（核心结论）== 与 ==显式黄色标注=={.yellow}
- ==粉色荧光笔（用户反馈）=={.pink}
- ==紫色荧光笔（架构决策）=={.purple}
- ==青色荧光笔（待验证数据）=={.cyan}
- ==红色荧光笔（高风险项）=={.red}
- ==橙色荧光笔（排期提醒）=={.orange}
- ==灰色荧光笔（背景补充）=={.gray}
- 安全白名单示例：不在七色白名单内的属性会字面保留，例如 ==非法颜色属性不会被吞掉=={.neon}。

## 3. 列表、任务清单与引用

> 所有三种编辑模式共享同一份 CodeMirror 文档状态，不存在富文本与 Markdown 之间的双向转换损耗。

### 今日验收清单

- [x] 验证纯编辑模式下语法标记隐藏且排版所见即所得
- [x] 验证实时预览模式下光标进入语法节点时铺设弱底色并轻量展开标记
- [ ] 切换至源代码模式或展开底部「查看原始 Markdown（SSOT）」核对源码

### 有序步骤

1. 在工具栏中点击荧光笔按钮，体验 React Aria 无障碍弹层
2. 尝试在顶部切换「亮/暗主题」观察语义化 \`oklch\` 色彩适配
3. 打开「双实例联动」观察两个编辑器模式实时同步与窄容器工具栏自适应

## 4. 树状图代码块（\`tree\` 插件）

在插件库开启「树状图」后，\`tree\` 代码块会在左列展示目录层级，右列对齐注释。点击任意一行或「编辑」可修改源码。关闭插件后，同一段文字会显示为普通代码块。

\`\`\`tree
viking://resources/
  - INDEX.md	# L0: 索引规则
  - architecture/	# L1: 整体架构
  - - dome	# L2: 平台细节
  - - ota
  - - ...
\`\`\`

同时兼容无符号纯缩进与 YAML 对象/列表树写法：

\`\`\`tree
workspace:
  name: thatswrite	# 项目名称
  packages:
    - core	# 纯 GFM 内核与插件
    - react	# React 19 组件与只读视图
  deploy:
    target: cloudflare-workers
    domain: thatswrite.zako.tv	# 线上自定义域名
\`\`\`

## 5. 代码块、链接与安全图片

\`\`\`ts
import { createThatsWriteEditor } from "@thatswrite/core";

const editor = createThatsWriteEditor({
  parent: document.getElementById("editor")!,
  initialMode: "pure",
  initialValue: "# Hello ThatsWrite",
});
\`\`\`

参考文档：[CodeMirror 6 官网](https://codemirror.net/) · [Lezer 解析系统](https://lezer.codemirror.net/)

![ThatsWrite Markdown SSOT 示意图](${SAMPLE_BANNER_DATA_URI})

---

底部可随时展开 **原始 Markdown（SSOT）** 面板，实时验证所见即源码。
`,
  },
  {
    id: "prd-review",
    title: "需求评审纪要",
    subtitle: "模拟真实研发评审文档，含风险高亮与待办分工",
    content: `# Q3 编辑器体验升级需求评审纪要

**时间**：周四 14:30 - 15:30 · **主持人**：林溪 · **记录人**：陈默

> 本次评审核心目标：让非技术同学默认在「纯编辑」模式下零门槛写作，同时保留研发同学偏爱的「实时预览」与「源代码」双视角。

## 一、核心结论

1. 默认入口统一为 ==纯编辑模式=={.yellow}，首次聚焦显示单行模式引导条，点击「知道了」后本地持久化不再打扰。
2. 同一浏览器标签页或多个标签页内的编辑器实例 ==共享模式记忆=={.cyan}，避免用户在多处面板反复切换。
3. 链接与图片统一执行协议校验，==严禁渲染 javascript: 等不安全协议=={.red}。

## 二、重点关注与风险

- ==性能风险=={.red}：超长文档（5000 行以上）在实时预览模式下需确保装饰器按可见视口增量计算。
- ==交互细节=={.orange}：侧边栏等窄容器场景中，工具栏必须保持单行不换行，模式按钮自动折叠文字仅留图标。
- ==视觉统一=={.purple}：所有主题令牌统一使用 \`oklch\` 色彩空间与 \`4px\` 间距网格，杜绝硬编码色值。

## 三、行动项（Action Items）

- [x] 完成 \`@thatswrite/core\` 三模式装饰器引擎与 AST 自愈保护
- [x] 完成 \`@thatswrite/react\` 无障碍 Popover 工具栏与只读渲染视图
- [ ] 补充中文标点相邻**“加粗”**与*《书名号斜体》*的端到端回归用例
- [ ] 本周五前输出暗色主题下的对比度自检报告

## 四、接口约定快照

\`\`\`ts
export type EditorMode = "pure" | "live" | "source";

export interface ModeSyncEventDetail {
  storageKey: string;
  mode: EditorMode;
}
\`\`\`

相关资料：[设计规范草案](https://example.com/design-spec)
`,
  },
  {
    id: "beginner-practice",
    title: "纯编辑新手练习",
    subtitle: "适合体验所见即所得排版与快捷键操作",
    content: `# 纯编辑新手练习页

这里是一张可以放心涂改的练习纸。你现在可以直接像使用普通文档工具一样选中文字，再用上方工具栏为它设置样式。

## 试试这些小练习

1. 选中下面括号里的词，点击工具栏 **B** 或按 \`Cmd/Ctrl + B\` 给它加粗：请把（这句话里的重点）变成粗体。
2. 选中下面这一段，点击荧光笔图标选一个你喜欢的颜色：==这是一段已经涂上荧光笔的示例文字=={.pink}。
3. 把光标移动到下方任务清单的某一行，体验直接勾选或继续回车新增待办：

- [x] 我已经打开了练习文档
- [ ] 试着把右上角切换到「实时预览」，把光标移进 **加粗文字** 看看发生了什么
- [ ] 再切到「源代码」，看看刚才的排版其实都是干净的 Markdown

## 给新手的防误触保护

在纯编辑模式下，即使你直接输入普通的 \`*\` 号或 \`=\` 号，也不用担心破坏整段排版；如果你误删了某段内容，随时可以按 \`Cmd/Ctrl + Z\` 撤销。

> 小提示：如果你希望一边编辑一边对照最终只读展示效果，可以点击页面顶部的 **「分屏对比」**。
`,
  },
  {
    id: "blank",
    title: "空白文档",
    subtitle: "草稿仅保留在当前页面。刷新或关闭前，请复制源码保存。",
    content: "",
  },
];

export const DUAL_SECONDARY_DOC = `## 侧边栏速记（窄容器演示）

本编辑器刻意放置于较窄的容器中，用于演示：

- **单行工具栏自适应**：窄宽度下右侧三模式按钮自动折叠文字、仅保留图标，不换行、不溢出。
- **跨实例模式联动**：在左侧或右侧任意切换 ==纯编辑 / 实时预览 / 源代码=={.cyan}，另一侧会立即同步切换。

> 试着在两侧分别点击右上角模式按钮，观察即时联动效果！
`;
