# 参与 ThatsWrite 开发

使用 Node.js 24 和根目录 `package.json` 指定的 pnpm 版本。首次执行 `pnpm install --frozen-lockfile` 会通过 Husky 安装 Git hooks。已有工作区更新后，若 `git config --get core.hooksPath` 没有返回 `.husky/_`，运行 `pnpm run prepare`。

## 提交规范

每个提交只处理一个主题。提交标题和 PR 标题遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/v1.0.0/)，格式为 `type(scope)!: 描述`。范围可省略，破坏性变更使用 `!` 或 `BREAKING CHANGE:` 页脚。

```text
feat(core): 支持表格单元格导航
fix(react): preserve selection when closing the toolbar
docs: 更新安装指南
feat(core)!: remove the legacy mode option
```

- 类型可选 `feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`build`、`ci`、`chore`、`revert`。
- 范围可用 `core`、`react`、`playground` 或功能名。标题最多 100 个字符，英文描述以小写动词开头，末尾不加英文句号。正文、页脚前留空行。
- `commit-msg` 使用严格模式。常见 Git 自动合并标题除外，版本号、临时 fixup 和普通回滚消息也要符合规范。回滚可用 `revert(core): restore keyboard navigation`。

## 验证与提交

1. 从最新的 `main` 创建工作分支。编辑时遵守 [AGENTS.md](AGENTS.md) 中的 Markdown 状态和样式约束，为行为变化补充回归测试。
2. 运行 `pnpm format` 并检查差异。提交后运行 `pnpm check`，校验完整提交历史、类型、lint、格式、发布脚本语法、测试、构建和包入口。单独检查历史可运行 `pnpm lint:commits`。
3. 推送工作分支并创建 PR。等待 GitHub Actions 的 `verify` 通过。CI 会额外检查带 `(#编号)` 的 squash 标题。GitHub 上临时填写的正文在 PR 检查时不可见。合并前将准备提交的完整消息保存到临时文件，以 `pnpm lint:message < /tmp/squash-message.txt` 检查并原样提交。正文每行不超过 100 个字符。

PR #2 已发布的合并说明有一行超长。历史检查仅对该提交的完整 SHA 在句间换行后检查，保留公开历史。其他提交、消息预检和本地钩子都按原文执行。
