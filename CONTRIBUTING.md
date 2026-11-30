# Contributing to Yamori

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug or asking for a feature

Open an [issue](https://github.com/cowana-ai/yamori/issues/new/choose). For a bug,
please include your editor (VS Code or Cursor) and its version, Yamori's version, which
AI you use (Claude Code or Codex) and what you saw. Please don't paste private source
code; a small example that shows the problem is best.

## Working on the code

The repo is an npm workspace: `packages/core` is Yamori's engine, CLI and MCP server
(TypeScript, published to npm as `yamori`), and `packages/vscode` is the extension, which
bundles core and ships with no runtime dependencies. You need Node.js 22.18 or newer (the
repo pins 24 in `.nvmrc`), and Python 3 for the test-runner tests.

```sh
git clone https://github.com/cowana-ai/yamori.git
cd yamori
npm ci
npm run lint      # Biome: lint, plus formatting for new files
npm run typecheck # tsc over every extension file; full type checks where a file has // @ts-check
npm test          # the full offline test suite; no AI requests
```

Run it in an Extension Development Host:

```sh
npm run build     # or: npm run watch --workspace yamori-vscode
code --extensionDevelopmentPath="$PWD/packages/vscode"
```

The layout, the generated files and how to rebuild them are described in
[docs/development.md](docs/development.md).

## Pull requests

- Keep each pull request to one change, and describe what a reader of Yamori will notice.
- Add or update tests next to the code: `packages/core/test/` for the engine, CLI and MCP
  server, `packages/vscode/test/` for the extension. Tests must not call a real AI or
  depend on what is installed on your machine.
- Update the docs in `docs/` when behaviour changes. If you change an MCP tool, run
  `npm run docs:tools` so `docs/mcp.md` matches (CI checks it).
- Add a changeset: `npm run changeset`, pick `yamori` (core) or `yamori-vscode` (the
  extension), the bump, and one line for the changelog. While core is 0.x, a breaking
  change to a lean MCP tool is a minor bump marked **BREAKING**. Releases are described in
  [docs/development.md](docs/development.md#releases).
- Biome formats and lints the code (`npm run format` fixes what it can).
- `npm run lint`, `npm run typecheck` and `npm test` must pass; CI runs both from the repo root on Linux, macOS and Windows (Windows doesn't block yet), with Node 22 and 24.

## Principles

- **Explain, don't decorate.** Every word in the interface should help someone read code.
- **The user's code and accounts stay theirs.** Nothing leaves the machine except the
  requests the user starts or turns on; Restricted Mode never runs project code.
- **Text is data.** Webviews insert text with `textContent`, never HTML; model output is
  validated before it is shown.
