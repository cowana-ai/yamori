# Security policy

## Reporting a vulnerability

Please report security problems privately through
[GitHub's private vulnerability reporting](https://github.com/cowana-ai/yamori/security/advisories/new),
not in a public issue. Include the steps to reproduce and the versions involved. You
can expect a first reply within a few days.

## What Yamori does with your code

- Yamori sends source code only to the AI you set up (Claude Code, Codex or Cursor,
  running on your machine with your own sign-in), and only for requests you start or
  features you leave on, such as automatic AI notes. It stores no API keys.
- Explanations are cached in `~/.yamori/cache` on your computer; the stage map is in the
  project's `.yamori/` folder.
- In Restricted Mode, Yamori never runs project code and ignores workspace-controlled
  executable paths and settings.
- Running a function with its tests (an extension feature) executes your project's test
  code; Yamori asks before the first run in each folder. Nothing else runs project code.

## Security model

Trusted: you, your home folder (`~/.yamori`), your agent's MCP configuration, and the
CLIs you installed. Not trusted: anything inside the project folder, including
`.yamori/yamori.db`, notes, the Obsidian files a project points at, and source code, which
may contain prompt injection.

1. **No program path or write location from the project.** The provider, model, CLI path
   and notes folder come only from `~/.yamori/config.json`, `~/.yamori/projects/`, the
   editor's user settings, flags, or `YAMORI_<PROVIDER>_PATH` in your agent's MCP
   config. A committed map's `connection:cheap` or `vault_root` entries are ignored.
2. **Core never runs project code:** no test runner, language servers, package scripts or
   git hooks. Git is read with plumbing commands and hooks off.
3. **Reads stay inside the project.** Every path is resolved with `realpath` and must stay
   under the project root; symlinks out are refused, excluded folders (`node_modules`,
   `.git`, …) are never read, and files over the size limit are refused (`too_large`).
4. **Writes are narrow.** The MCP server and the CLI write only to the stage map, the
   project's notes (`.yamori/notes`, or a validated `Yamori/<project>` folder in your
   vault) and `~/.yamori`. They never write source files; applying a change stays in the
   extension and needs a trusted workspace.
5. **Prompt injection.** Notes and source are labeled as data in prompts and tool answers.
   Agent-written notes are tagged with the agent's name and capped at 2,000 characters, so
   you can see who wrote what.
6. **Model calls are bounded.** `propose_change` and generation are rate-limited, logged in
   the map's `model_calls` table, and confirmed in the CLI. Provider runs are read-only.
7. **No secrets on disk.** Errors and logs pass through `redact()`.
8. **Supply chain.** Pinned dependencies and a lockfile; core has four runtime dependencies
   (`@modelcontextprotocol/server`, `zod`, `commander`, `chokidar`); npm releases carry
   provenance; `vsce` and `ovsx` are pinned development dependencies.
