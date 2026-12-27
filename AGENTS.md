# ThatsWrite

Markdown-SSOT WYSIWYG editor built on CodeMirror 6 and `@lezer/markdown` with three-mode editing (Pure Edit / Live Preview / Source).

## Workspace Layout

- `packages/core` (`@thatswrite/core`): Framework-agnostic CodeMirror 6 editor kernel, Lezer syntax extensions, three-mode decoration engine, Pure Edit AST self-healing, and formatting commands.
- `packages/react` (`@thatswrite/react`): React 19 components (`ThatsWriteEditor`, `ThatsWriteView`), React Aria popovers, `oklch` semantic design tokens, and `layers.css`.
- `apps/playground`: Interactive Vite + Tailwind CSS + daisyUI demo workbench.
- `apps/online`: Authenticated document library, collaborative editor, Drive adapter and private encrypted archives. See [online architecture](docs/online/README.md) and [deployment](docs/online/deployment.md).

## Engineering Rules

- **Markdown as SSOT**: All three modes operate on the same CodeMirror document state; switching modes preserves document content, selection, and undo history.
- **Online documents**: Bind one Y.Text per ordinary document. Check authorization and storage limits on the server. Keep private archives out of collaboration, logs, previews and third-party scripts. Use only the local entry point with test identities for development.
- **Styling**: Use semantic CSS tokens with `oklch`, 4px spacing scale, and `layers.css`; avoid hardcoded hex/rgb/hsl colors and `!important`. Use React Aria for popovers instead of native `showPopover()`.
- **Verification**: Run `pnpm typecheck`, `pnpm test`, `pnpm lint`, and `pnpm build` before concluding changes.
- **Commits**: Follow Conventional Commits as described in CONTRIBUTING.md. Run `pnpm check` before pushing a topic branch. Never bypass commit hooks.
