import { getLocale, t } from "@thatswrite/core";
import { DUAL_SECONDARY_DOC, type SampleDoc } from "./sample-docs.js";

// Localized starters deliberately compose Markdown from translated prose. Only
// pristine samples use this path. Never send a user's source through t().
export function sampleText(sample: SampleDoc) {
  if (getLocale() === "zh-CN") return sample.content;
  const title = "# " + t(sample.title);
  switch (sample.id) {
    case "field-notes":
      return [
        title,
        t("这次计划拍一段 **12 秒的星空延时**。出发前，先确认机位、曝光和拍摄间隔。"),
        "> [!TIP]\n> " +
          t("日落前选好前景。==对焦后切到手动模式=={.cyan}，避免相机在暗处反复对焦。"),
        "## " + t("取景与曝光"),
        t("让地平线落在画面下方三分之一处。试拍后放大检查星点和边角。"),
        [
          "| " + [t("参数"), t("初始值"), t("现场调整")].join(" | ") + " |",
          "| --- | ---: | --- |",
          "| " + t("光圈") + " | f/2.8 | " + t("观察边角星点") + " |",
          "| " + t("快门") + " | 8 s | " + t("出现拖尾时缩短曝光") + " |",
          "| " + t("间隔") + " | 10 s | " + t("为存储留出时间") + " |",
        ].join("\n"),
        "## " + t("拍摄清单"),
        [
          "- [x] " + t("查看月相，标记备选机位"),
          "- [x] " + t("清空存储卡，给备用电池充电"),
          "- [ ] " + t("调平三脚架，拍摄测试片"),
          "- [ ] " + t("检查镜头是否结露"),
        ].join("\n"),
        "## " + t("时间预算"),
        t("每秒 24 帧，12 秒需要 288 张照片。每 10 秒拍一张，需等待约 48 分钟。"),
        "```math\nT = (12 \\times 24 - 1) \\times 10 = 2870 \\;\\text{s}\n```",
        "```ts {2-3}\nfunction minutes(seconds: number, fps = 24, interval = 10) {\n  const frames = seconds * fps;\n  return Math.ceil(((frames - 1) * interval) / 60);\n}\n```",
        "> [!IMPORTANT]\n> " + t("格式化存储卡之前，请先做两份备份。"),
        "## " + t("素材归档"),
        "```tree\nnight-sky/\n  originals/\n    north/\n    ridge/\n  edits/\n  exports/\n```\n",
      ].join("\n\n");
    case "guide":
      return [
        title,
        t("同一份 Markdown，三种写作方式。切换模式时，正文、选区和撤销记录都会保留。"),
        "## " + t("行内格式"),
        [
          "**" + t("加粗") + "**",
          "*" + t("斜体") + "*",
          "~~" + t("删除线") + "~~",
          "`" + t("行内代码") + "`",
        ].join(" · "),
        "## " + t("七色荧光笔"),
        ["yellow", "pink", "purple", "cyan", "red", "orange", "gray"]
          .map((color, index) => "==" + (index + 1) + "=={." + color + "}")
          .join(" · "),
        "## " + t("提示块"),
        "> [!NOTE]\n> " + t("打开底部的 Markdown 面板，看看每一次排版如何反映在源码里。"),
        "## " + t("代码块工具"),
        "```ts {2}\nconst title = 'ThatsWrite';\nconsole.log(title);\n```",
        "[CodeMirror](https://codemirror.net/) · [Lezer](https://lezer.codemirror.net/)\n",
      ].join("\n\n");
    case "prd-review":
      return [
        title,
        "## " + t("核心结论"),
        t("默认使用纯编辑模式。需要精确调整 Markdown 时，可随时切换到源码。"),
        "> [!WARNING]\n> " + t("离开页面前，检查是否有尚未备份的修改。"),
        "## " + t("后续工作"),
        "- [x] " + t("确认排版快捷键") + "\n- [ ] " + t("在手机和平板上检查表格") + "\n",
      ].join("\n\n");
    case "beginner-practice":
      return [
        title,
        t("选中这句话，试试加粗、斜体和荧光笔。"),
        "> [!TIP]\n> " + t("按 ⌘/Ctrl + Z 撤销上一步。"),
        "- [ ] " + t("勾选这个任务") + "\n- [ ] " + t("再添加一行文字") + "\n",
      ].join("\n\n");
    case "mermaid": {
      const draft = t("草稿");
      const review = t("审阅");
      const published = t("已发布");
      return [
        title,
        t("安装并启用 Mermaid 后，点图表旁的编辑按钮修改源码。"),
        "## " + t("流程图"),
        '```mermaid\nflowchart LR\n  A["' +
          draft +
          '"] --> B["' +
          review +
          '"] --> C["' +
          published +
          '"]\n```',
        "## " + t("时序图"),
        "```mermaid\nsequenceDiagram\n  participant A as " +
          t("作者") +
          "\n  participant B as " +
          t("审阅人") +
          "\n  A->>B: " +
          draft +
          "\n  B-->>A: " +
          review +
          "\n```",
        "## " + t("状态图"),
        "```mermaid\nstateDiagram-v2\n  Draft: " +
          draft +
          "\n  Review: " +
          review +
          "\n  Published: " +
          published +
          "\n  [*] --> Draft\n  Draft --> Review\n  Review --> Published\n  Published --> [*]\n```\n",
      ].join("\n\n");
    }
    default:
      return sample.content;
  }
}

export function notesText() {
  return getLocale() === "zh-CN"
    ? DUAL_SECONDARY_DOC
    : [
        "## " + t("侧边速记"),
        t("这里可以记下灵感。两边的编辑模式会同步，正文和撤销记录相互独立。"),
        "> " + t("先点一下要保存的窗格，再按 ⌘/Ctrl + S。") + "\n",
      ].join("\n\n");
}
