import { t } from "../i18n.js";

// The engine's free-form details may quote the document and are English-only.
// Keep the stable rule ID alongside these short, translatable summaries.
export function ruleSummary(rule: string): string {
  switch (rule) {
    case "MD001":
      return t("标题层级不能跳级");
    case "MD003":
      return t("统一标题样式");
    case "MD004":
      return t("统一无序列表标记");
    case "MD005":
      return t("同级列表项的缩进应一致");
    case "MD007":
      return t("检查无序列表缩进");
    case "MD009":
      return t("移除行尾多余的空格");
    case "MD010":
      return t("用空格替换制表符");
    case "MD011":
      return t("链接的方括号和圆括号顺序颠倒");
    case "MD012":
      return t("连续空行过多");
    case "MD013":
      return t("此行过长");
    case "MD014":
      return t("示例只有命令时可省略提示符");
    case "MD018":
      return t("标题井号后缺少空格");
    case "MD019":
      return t("标题井号后的空格过多");
    case "MD020":
      return t("闭合式标题的井号内侧缺少空格");
    case "MD021":
      return t("闭合式标题的井号内侧空格过多");
    case "MD022":
      return t("标题前后应留空行");
    case "MD023":
      return t("标题应从行首开始");
    case "MD024":
      return t("标题内容重复");
    case "MD025":
      return t("文档中有多个顶级标题");
    case "MD026":
      return t("检查标题末尾的标点");
    case "MD027":
      return t("引用标记后的空格过多");
    case "MD028":
      return t("引用块内有空行");
    case "MD029":
      return t("检查有序列表编号");
    case "MD030":
      return t("检查列表标记后的空格数");
    case "MD031":
      return t("围栏代码块前后应留空行");
    case "MD032":
      return t("列表前后应留空行");
    case "MD033":
      return t("检查内嵌 HTML");
    case "MD034":
      return t("请使用链接语法包裹网址");
    case "MD035":
      return t("统一分隔线样式");
    case "MD036":
      return t("检查是否用强调代替了标题");
    case "MD037":
      return t("强调标记内侧有空格");
    case "MD038":
      return t("行内代码标记内侧有多余空格");
    case "MD039":
      return t("链接文字两端有空格");
    case "MD040":
      return t("围栏代码块缺少语言标记");
    case "MD041":
      return t("首行应为顶级标题");
    case "MD042":
      return t("链接地址为空");
    case "MD043":
      return t("检查文档要求的标题结构");
    case "MD044":
      return t("检查专有名词的大小写");
    case "MD045":
      return t("图片缺少替代文字");
    case "MD046":
      return t("统一代码块样式");
    case "MD047":
      return t("文末应保留一个换行符");
    case "MD048":
      return t("统一代码围栏标记");
    case "MD049":
      return t("统一强调标记");
    case "MD050":
      return t("统一加粗标记");
    case "MD051":
      return t("链接指向的锚点不存在");
    case "MD052":
      return t("链接或图片使用了未定义的引用");
    case "MD053":
      return t("检查多余的链接或图片引用定义");
    case "MD054":
      return t("统一链接和图片样式");
    case "MD055":
      return t("统一表格两侧的竖线");
    case "MD056":
      return t("表格列数不一致");
    case "MD058":
      return t("表格前后应留空行");
    case "MD059":
      return t("链接文字应说明链接目标");
    case "MD060":
      return t("统一表格列样式");
    default:
      return t("检查 Markdown 格式");
  }
}
