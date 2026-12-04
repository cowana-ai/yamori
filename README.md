<p align="center">
  <img src="packages/vscode/media/yamori.png" width="104" alt="Yamori's gecko samurai mascot">
</p>

<h1 align="center">Yamori</h1>

<p align="center">
  <strong>Map your project. Read code as pseudocode. Review changes before your agent applies them.</strong><br>
  Available in VS Code, Cursor, the terminal and MCP clients.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=cowana-ai.yamori"><strong>Install for VS Code</strong></a>
  &nbsp;·&nbsp;
  <a href="https://open-vsx.org/extension/cowana-ai/yamori"><strong>Install for Cursor</strong></a>
  &nbsp;·&nbsp;
  <a href="https://try-yamori.dev">Project website</a>
</p>

<p align="center">
  <img src="media/demo.gif" width="960" alt="Yamori in VS Code showing numbered Logic steps, the Your System map, and a proposed change on the plan canvas">
</p>

<p align="center">
  <a href="https://github.com/cowana-ai/yamori/blob/main/media/yamori-launch.mp4">Watch the 25-second nanoGPT demo</a>
  &nbsp;·&nbsp;
  Music by <a href="https://ende.app">Sascha Ende</a> (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>)
</p>

## Quick start

The editor extension and the `yamori` command share the project map and
pseudocode cache. For AI generation, Yamori uses your existing Claude Code,
Codex, or Cursor CLI sign-in. No API key is required.

### In VS Code or Cursor

1. Search for **Yamori** (`cowana-ai.yamori`) in Extensions or use the install
   link for your editor above. In VS Code, you can also run
   `code --install-extension cowana-ai.yamori`.
2. Open a source file and click the gecko in the editor toolbar or **Yamori**
   in the status bar.
3. If prompted, follow **Set up Yamori** to choose, sign in to, or install a
   provider. Open **Overview** or **Logic** to read the file, or choose
   **Your System** to map the project.

Try the [logistic regression example](examples/demo.py), or see the
[setup guide](docs/getting-started.md) for more installation options.

### In Claude Code, Codex and Cursor

From the editor, run **Yamori: Connect Claude Code, Codex &amp; Cursor**. To
connect from a terminal, install the CLI with Node.js 22.13 or later and run
the command for your agent.

```sh
npm install -g yamori
yamori mcp install claude    # Claude Code
yamori mcp install codex     # Codex
yamori mcp install cursor    # Cursor
```

Start a new agent session after connecting. Claude Code and Codex also get
hooks that supply relevant functions, callers, and callees after searches and
file reads. In Codex, open `/hooks` to trust the new hook. Use `--print` to
preview the configuration, `--no-hooks` to register only the server, or
`--remove` to undo the registration. Details for other MCP clients are in
the [agent integration guide](docs/agents.md).

To register the MCP server directly, use [Add Yamori to Cursor](https://cursor.com/install-mcp?name=yamori&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInlhbW9yaSIsIm1jcCIsIi0tcm9vdCIsIiR7d29ya3NwYWNlRm9sZGVyfSJdfQ%3D%3D) or run the command for your agent.

```sh
claude mcp add --scope user yamori -- npx -y yamori mcp
codex mcp add yamori -- npx -y yamori mcp
```

Standalone CLI binaries are available for macOS, Linux, and Windows. You can
also install with `brew install cowana-ai/tap/yamori`. [GitHub Releases](https://github.com/cowana-ai/yamori/releases)

### From the terminal

```sh
yamori find "where is the loss computed"
yamori explain src/train.py
yamori stages
```

Use `yamori changes` to review updates or `yamori doctor` to check your setup.
[CLI reference](docs/cli.md)

## What you can do

- **Explore the system map.** **Your System** discovers workflows and shows their
  stages, inputs, outputs, and shared code. Open a stage to see its steps or a
  class to see its structure. **File links** shows file dependencies and where
  to start reading. [System map guide](docs/stages.md)
- **Read code at two levels.** **Overview** explains the goal and main stages.
  **Logic** gives numbered steps with rendered formulas. Click a step to jump
  to its source, or use the block titles above the code to navigate the
  explanation. You can refine individual blocks or edit the steps for an agent
  to apply. [Reading guide](docs/reading.md)
- **Plan and review changes.** In **Chat &amp; plan**, discuss a goal, edit or
  comment on proposed steps, and choose **Approve &amp; implement** when ready.
  **Steer** previews which stages a change will touch, and **What changed**
  shows the resulting behavior changes for review. [Planning guide](docs/project-guide.md#plan-a-change)
- **Step through a test.** **Run with a test** shows the function's inputs,
  output, and executed lines. Python tests can run in trusted workspaces.
  JavaScript and TypeScript tests, as well as tests in Restricted Mode, use
  labeled AI simulations. [Test walkthroughs](docs/tests.md)
- **Share project knowledge with agents.** Connected agents can find functions,
  inspect stages, and read project notes. The editor integration also lets
  agents save plans and explanations you can open in Yamori.
  [MCP tool reference](docs/mcp.md)

## Compatibility and data

- **Languages and editors.** Yamori supports Python, JavaScript, TypeScript,
  Go, Rust, and Java. In VS Code, the extension requires 1.90 or later, and
  the SQLite system map requires 1.101 or later.
- **Local storage.** The editor, CLI, and MCP server share cached explanations
  in `~/.yamori/cache`. The project map, layouts, and review history are kept in
  the project's `.yamori/` directory. Opening a saved map or cached explanation
  uses no model call.
- **AI requests and workspace trust.** Yamori sends source context for AI
  requests to the provider you select. Running project code, using **Steer**, or
  applying a plan requires a trusted workspace. [Security policy](SECURITY.md)

## Project resources

- [Project guide](docs/project-guide.md) · [Models and performance](docs/models.md) · [Agent benchmarks](docs/bench/performance.md)
- [Architecture](docs/architecture.md) · [Development](docs/development.md) · [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md) · [CI status](https://github.com/cowana-ai/yamori/actions/workflows/ci.yml)

## License

The application code is licensed under [MIT](LICENSE). The gecko samurai mascot
is separate artwork. For artwork credits and bundled third-party licenses, see
[Credits](docs/credits.md).
