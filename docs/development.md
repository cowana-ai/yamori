# Development

[← Yamori](../README.md) · [Getting started](getting-started.md) · [Reading](reading.md) · [Project guide](project-guide.md) · [Tests](tests.md) · [Models & speed](models.md) · [Agents](agents.md) · [Development](development.md)

The repo is an npm workspace with two packages. `packages/core/` is Yamori's engine
(package name `yamori`, ESM TypeScript, no editor code). `packages/vscode/` is the VS Code
extension (package name `yamori-vscode`; it ships as `cowana-ai.yamori`) and bundles core.
Run everything from the repo root:

```sh
npm ci
npm run lint      # Biome (biome.json)
npm run typecheck # tsc for core and the extension
npm test          # every workspace's tests
```

Core's TypeScript runs directly on Node 22.18+ (type stripping), so its tests need no build.
Its prompts are Markdown under `packages/core/src/prompts/`; `npm run gen --workspace yamori`
writes them into `prompts.gen.ts` (git-ignored), and test, typecheck and build run it first.
The extension imports core through `yamori/internal/*` (source modules that are not part of
the public API), so the two are always built from the same commit.
Modules moved from the extension carry explicit `any` where types were not inferred;
tighten them as you touch them. `engine.cjs`, `graph.cjs` and `cache.cjs` stay CommonJS
with generated `.d.cts` declarations until they are converted.

Core's public API is `openYamori({ root })` from `packages/core/src/index.ts` (types in
`src/types.ts`): the project (scan, find, readSource), cached pseudocode (`explain.get`, and
the costly `explain.generate`), stages, changes, notes, providers and events. Reads never call
a model.

Several processes share one stage store, `<project>/.yamori/yamori.db`: the editor, one MCP
server per agent session and the CLI. `src/stages/sqlite.ts` sets WAL, a 5 s busy timeout and
`synchronous = NORMAL`; every write runs in `BEGIN IMMEDIATE` with its events (the `events`
table, schema v4). A process with listeners polls `PRAGMA data_version` once a second and
reads the events other connections committed; the extension turns them into map updates
(`packages/vscode/src/project/live-map.js`). Migrations are additive, run once under an
exclusive lock, and `min_writer_version` makes an older Yamori open a newer map read-only.

The `yamori` command (`packages/core/src/bin.ts`, commands under `src/cli/`) runs from
source with `node packages/core/src/bin.ts <command>`; `yamori mcp` is the MCP server
(`src/mcp/`). `npm run build --workspace yamori` builds `packages/core/dist/` with tsdown, and
`npm run pack:check --workspace yamori` packs the npm package, checks its files and size, and
runs `npx ./yamori-0.1.0.tgz explain <file>` on a fixture (CI does this on Linux, macOS and
Windows). Set `YAMORI_HOME` to a temp folder when you try commands by hand.

Explanations are cached in `~/.yamori/cache`, shared by every editor, the CLI and the MCP
server. On first start the extension copies its old cache from VS Code's global storage
there once (`migrated-from.json` marks it). Tests set `YAMORI_HOME` to a temp folder.

`npm run typecheck` parses every extension file and fully type-checks the files that
start with `// @ts-check` (types from `@types/vscode` 1.90, the `engines` floor). Add
`// @ts-check` to a file when you change it. Biome lints everything; it formats new files
only, and the existing extension sources keep their layout until they move into core.

The packaged extension needs no dependency installation. CodeMirror, KaTeX,
jsdiff and precompiled Ajv validators are local bundles; no CDN is used.

When changing a schema, install the pinned development dependencies and rebuild
the standalone validators before running the checks:

```sh
npm ci
npm run build:validation
```

The tree-sitter runtime and grammars in `packages/core/assets/tree-sitter/` are copied from the pinned
`@vscode/tree-sitter-wasm` package. After updating it, run `npm run build:parser`
and commit `packages/core/assets/tree-sitter/`. They are about 4.4 MB unpacked; the packaged VSIX grows to about 1 MB.

Only trusted, repository-owned schemas are compiled during the build. The
extension does not load Ajv or compile schemas at runtime. Commit the generated
`packages/core/src/engine/validation.min.cjs` alongside schema changes.

The extension runs from a bundle. `packages/vscode/esbuild.mjs` writes `dist/extension.js`
and `dist/mcp.js` (the knowledge server agents start) and copies `vendor/`, the prompts and
`trace.py` next to them. `src/paths.js` is the one place that knows where those files are,
from `src/` (tests) or from `dist/` (the VSIX). Launch an extension development host with:

```sh
npm run build     # or keep it fresh: npm run watch --workspace yamori-vscode
code --extensionDevelopmentPath=/absolute/path/to/yamori/packages/vscode
```

A development host loads the in-repo manifest, so it runs as `cowana-ai.yamori-vscode`
with its own global storage; installed builds keep `cowana-ai.yamori`.

Build the installer with `npm run package`. `packages/vscode/scripts/package-vsix.mjs`
builds `dist/`, copies what the manifest's `files` lists into `.vsix-stage/` (from `packages/vscode/`,
or the repo root for the README, CHANGELOG, LICENSE, HISTORY and `examples/`), writes a
`package.json` there named `yamori`, and runs vsce from that folder, writing
`yamori-<version>.vsix` at the repo root. It passes `--baseContentUrl`
and `--baseImagesUrl` for this repository on `main`, so relative README links
resolve on the Marketplace and Open VSX. Images in the README are absolute
`raw.githubusercontent.com` URLs, so they still render if those flags are left
off. The demo GIF stays in git and out of the VSIX. Open VSX shows
`CHANGELOG.md` on the extension page.

```
package.json          Private workspace root ("workspaces": ["packages/*"])
packages/core/        Yamori's engine (yamori on npm; ESM TypeScript)
  src/paths.ts        ~/.yamori (or $YAMORI_HOME) and core's assets; the only import.meta.url
  src/engine/         engine.cjs (Claude Code, Codex and Cursor runs), cards, schemas, validators
  src/project/        graph.cjs (tree-sitter scan), find, plan, agent sessions
  src/storage/        cache.cjs (the pseudocode cache) and its one-time migration
  src/stages/         the stage map: SQLite store, generation, review, vault, steer, controller
  src/provider/       Claude Code, Codex and Cursor behind one interface, and their precedence
  src/host/           what a host provides (settings, trust, watcher, logger, ui); the Node host
  src/config/         ~/.yamori/config.json and per-project user config (~/.yamori/projects)
  src/shared/         constants, tokens, text helpers (lineDiff, stepSearch)
  src/prompts/        Markdown prompts, compiled into prompts.gen.ts
  assets/tree-sitter/ the tree-sitter runtime and grammars
  scripts/            gen-prompts, build-parser, build-validation
  test/               core tests and the shared fixtures
packages/vscode/      The VS Code extension (yamori-vscode, ships as cowana-ai.yamori)
  package.json        Extension manifest (main: dist/extension.js)
  esbuild.mjs         Bundles src/ into dist/ and copies the runtime files
  jsconfig.json       Type check of the extension's JavaScript
  scripts/
    package-vsix.mjs  Stages and packages the VSIX under the Marketplace name
    mcp-entry.cjs     Entry for dist/mcp.js
  media/              Icon and toolbar glyph font (shipped)
src/                  (under packages/vscode/)
  paths.js            Where vendor/ and trace.py are, from src/ or dist/
  adapters/           Core's Host for VS Code: user-scope settings, trust, watcher, log channel, UI
  extension.js        Entry point: activation, readers, commands, setup gate, test runs
  ai/
    engine.js         Prompts, Claude Code and Codex processes, parallel parts, review
    schemas.js        JSON Schemas; builds validation.min.js
    verify.js         Fixed-rule checks of pseudocode against its source (no AI)
    validation.min.js Standalone Ajv validators (generated)
  views/
    reader.js         The reading panel and the shared reading styles
    guide.js          Project guide: Start here, the map, search and flows
    setup.js          The Set up Yamori screen
  project/
    graph.js          Scan, imports, ranking, reading paths, layouts, parts, tests
    mcp.js            Read-only knowledge server the AI can query (MCP)
  storage/
    cache.js          Content-hash cache, eviction, source alignment, change analysis
  runner/
    trace.py          Runs one unit test and records how a function ran
vendor/               (under packages/vscode/) KaTeX, CodeMirror, jsdiff and tree-sitter/
test/                 (under packages/vscode/) Offline test suite (no AI requests)
media/                README screenshots, demo GIF, and 25s launch video (not shipped)
examples/             demo.py to try Yamori on (shipped in the VSIX)
docs/                 User and developer documentation
scripts/bench-mcp/    MCP token benchmark
```

## Tests

`npm test` from the root runs both packages with `node:test`; nothing calls a real AI.

- `packages/core/test/`: the engine, stages, providers and storage (`*.test.cjs`, moved
  from the extension), and the new surfaces in TypeScript: the MCP contract
  (`mcp-contract.test.ts`, the real `yamori mcp` process driven by the MCP client SDK, with
  a golden file of the tool schemas in `test/golden/`), the CLI (`cli.test.ts`, with fake
  provider CLIs), install, hosts and concurrency. Fixtures: `test/fixtures/agent-repo` and
  `multi-repo`; `test/helpers/mapped.cjs` maps them without a model.
- `packages/vscode/test/`: the extension, its bundle (no npm packages in
  `dist/extension.js`), the staged VSIX manifest and the agent sessions.
- `npm run docs:tools -- --check` fails when `docs/mcp.md` doesn't match the tools.
- `npm run pack:check --workspace yamori` packs the npm package and runs it through `npx`.
- `npm run bench --workspace yamori` times how the map keeps up as a project grows: it makes
  projects of 500 and 4000 code files (`-- --files 500,8000` for others) and reads each cold
  (on the map's threads), reopened (nothing in memory, each file's results kept on disk), again
  with nothing changed, and after one edit. `-- --check` fails when a step grows much
  faster than the project (over 1.5× the growth in files): work that compares everything with
  everything shows there long before it is slow on a real project. The time on a machine is
  not checked, only how it grows.
- `packages/core/test/keep-up.test.ts` edits a made-up project step by step (functions added,
  renamed and deleted, lines shifted, prompts and settings changed, files added and deleted) and
  checks after each edit that the wiring kept up from the read before is the same as a fresh
  read. Anything kept between reads must be checked against what it came from; this test fails
  when a kept result is used without that check.

## Releases

Versions are managed with [changesets](https://github.com/changesets/changesets): core
(`yamori`) and the extension (`yamori-vscode`) each keep their own version.

1. Every pull request that changes a package adds a changeset (`npm run changeset`).
2. When it lands on `main`, `.github/workflows/release.yml` opens or updates a
   **Version packages** pull request: it bumps the versions (`npm run version-packages`),
   writes `packages/core/CHANGELOG.md`, and moves the extension's entry to the top of the
   root `CHANGELOG.md` (the Marketplace page shows that file). Edit the wording there.
3. Merging that pull request publishes: core to npm through trusted publishing, with
   provenance and the tag `yamori@<version>`; then, if the extension's version is newer
   than the Marketplace's or Open VSX's, `scripts/release-extension.mjs` packages the VSIX
   from `.vsix-stage/` and runs the pinned `vsce publish` and `ovsx publish`.

One-time setup: on npmjs.com, add this repository and `release.yml` as the `yamori`
package's trusted publisher; on marketplace.visualstudio.com/manage, add a Trusted
Publishing policy to the `cowana-ai` publisher (owner `cowana-ai`, repository `yamori`,
workflow `release.yml`, no environment): Azure DevOps retired global tokens on
2026-12-01, so the workflow publishes with `vsce publish --oidc` and has no `VSCE_PAT`;
add `OVSX_PAT` (an open-vsx.org access token) as a repository secret. Pre-releases: `npx changeset pre enter next` publishes core under the
npm `next` tag until `npx changeset pre exit`; `node scripts/release-extension.mjs
--pre-release` publishes the extension as a Marketplace pre-release (the Marketplace
suggests odd minor versions for those). `--dry-run` shows what would be published.

## Smoke checklist

Run this for each core milestone and each release, on the packaged VSIX, until it is
automated with `@vscode/test-electron`:

1. `npm run package`, then install `yamori-<version>.vsix` (Extensions → … → Install from VSIX).
   The Extensions view shows it as `cowana-ai.yamori`.
2. Open `test/fixtures/agent-repo` (under `packages/vscode/`) as a folder.
3. Read a file: open any source file and run **Yamori: Read as Pseudocode**; the reader opens
   and shows blocks (or the setup screen when no AI is set up).
4. Open the map: **Yamori: Open System Map** shows the stages without errors.
5. Agent note: from your agent's terminal session, add a note to a stage through Yamori's
   MCP tools; it appears on the stage card without reloading the window.

**Validation:** 107 automated tests cover the project guide and lookups (tree-sitter extraction for
every bundled grammar, import resolution per language, entry points and reading
paths, incremental rescans, deterministic layouts, bounded explanation context,
note validation, folder reading orders, folder boxes that stay structured at any
size, Start here and map messages, glossary links, the MCP server over stdio with
mapped-only and bounded reads, Claude and Codex lookup flags and approvals, the
no-lookup fallback, unit-test discovery and association, the Python runner on real tests (inputs, every executed line, outputs, failures, unittest, fixtures that need pytest, file and image descriptions), real runs gated by trust and a once-per-folder question, AI simulations limited to the function's lines, the notebook cell with emoji values and step highlighting, fast models for quick jobs (a parallel Overview, compact step links, three note batches at a time, Codex's catalog fast model), guide search (whole-word name hits, defining files first, highlighted map nodes with counts, the AI flow explanation as reader-style blocks with links clamped to the searched files, setup first when no AI is ready), parallel parts (local part planning from whole definitions, at most N requests at once, sections kept inside their part, one retry then a whole-file fallback, a draft that never waits long for a slow Overview), background review (draft readable at once, improved blocks swapped in and cached, dropped after edits or refreshes, kept through level switches, fidelity warnings with Retry review, pending drafts resumed), the review model one tier below the writer, the setup screen (Claude Desktop's bundled Claude Code, sign-in status from each CLI without a model request, one action per AI, visible install and sign-in terminals, continuing by itself once sign-in works, setup before the first explanation, switching open readers), automatic AI notes (quiet, changed files only, asks first for large projects, no retry loops, waiting for setup instead of failing, also in Restricted Mode), the map-first guide with Details on demand, inline changes in the reader, project-name links that open the defining block, editor hovers with escaped text and only Yamori's commands trusted, CodeLens that hides on changed code, the plain-language reader controls, the live progress card and its stages (thinking token counts, never thinking text), effort defaults, the folder-grouped file
picker and an end-to-end guide → notes → explanation flow that rejects symlinked
files outside the project), strict schema validation, field-path errors,
cache compatibility, loading without development dependencies or runtime schema
compilation, evaluator-reference repair, incomplete-review caching/retry, meaningful error states, streaming before review, compact context, early completion/plateau stops, Restricted Mode TypeScript opening,
user-only CLI settings, blocked definition lookups, first-use provider selection,
parallel reviewers, fidelity gating, scoped refinement, local caching/drafts,
source changes and cancellation. An isolated native VS Code profile opened and
explained a TypeScript file while remaining untrusted, ignored project-controlled
CLI/usage settings, and activated Yamori automatically. A separate native VS Code check reproduced persistently malformed evaluator
feedback, retained both explanation blocks as an incomplete-review draft, and
reopened them from cache with no inference. Earlier native checks covered file
watching, independent tabs and cache reuse.

Browser fixture checks cover narrow panels, math, editing/undo, navigation,
cache warnings and retained drafts. A live Codex check selected an agreement-count
identity, skipped a seed getter and retained the improved result after one
refinement step. Live Codex also verified DKDM explanations, model/effort selection
and block edits. Live Claude Code 2.1.325 (Haiku) and Codex 0.169 runs generated
explanations with Yamori's lookup server loaded, and forced lookups returned
glossary data through both; the same Claude check confirmed that `--safe-mode`
drops the server. Windows discovery is tested with fixtures; live Windows
sign-in remains unverified.
