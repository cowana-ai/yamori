// The bundled extension (dist/) behaves like the source it is built from.
// Builds into a temp folder, activates src/extension.js and dist/extension.js
// against the same fake `vscode`, and runs dist/yamori.mjs next to core's bin.ts.
// child_process is stubbed during activation, so no real AI CLI ever starts.
const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { stagesHTML } = require('../src/views/stages');

const PACKAGE_DIR = path.join(__dirname, '..');
const FIXTURE = path.join(__dirname, '..', '..', 'core', 'test', 'fixtures', 'agent-repo');
const realSpawn = childProcess.spawn;

async function copyDir(from, to) {
  await fs.cp(from, to, { recursive: true });
}

// A fake `vscode` with explicit parts for what activation and the project guide
// use, and a permissive fallback for everything else.
function fakeVscode(root, record) {
  const noop = () => ({ dispose() {} });
  const loose = (name) =>
    new Proxy(function stub() {}, {
      get: (_, key) => {
        if (key === 'then') return undefined;
        if (key === Symbol.toPrimitive || key === 'toString') return () => '';
        if (key === Symbol.iterator) return function* empty() {};
        if (key === 'dispose') return () => {};
        return loose(`${name}.${String(key)}`);
      },
      apply: () => loose(`${name}()`),
      construct: () => loose(`new ${name}`),
    });
  const withFallback = (name, object) =>
    new Proxy(object, {
      get: (target, key) =>
        key in target || typeof key === 'symbol' || key === 'then' ? target[key] : loose(`${name}.${key}`),
    });
  class Uri {
    constructor(fsPath, scheme = 'file') {
      this.fsPath = fsPath;
      this.path = fsPath;
      this.scheme = scheme;
    }
    toString() {
      return `${this.scheme}://${this.fsPath}`;
    }
    static file(p) {
      return new Uri(p);
    }
    static parse(v) {
      return new Uri(decodeURIComponent(String(v).replace(/^[a-z-]+:\/\//, '')), String(v).match(/^([a-z-]+):/)?.[1]);
    }
    static joinPath(base, ...parts) {
      return new Uri(path.join(base.fsPath, ...parts));
    }
    static from(parts) {
      return new Uri(parts.path, parts.scheme);
    }
    with() {
      return this;
    }
  }
  class Range {
    constructor(a, b, c, d) {
      this.start = { line: a, character: b };
      this.end = { line: c, character: d };
    }
  }
  const onEvent = () => noop();
  const panel = (type) => {
    const webview = {
      html: '',
      options: {},
      cspSource: 'vscode-resource:',
      asWebviewUri: (uri) => uri,
      // What the extension sends the page, and the page's way in (the river's request below).
      postMessage: async (message) => {
        created.posted.push(message);
        return true;
      },
      onDidReceiveMessage: (handler) => {
        created.handlers.push(handler);
        return noop();
      },
    };
    const created = {
      type,
      webview,
      posted: [],
      handlers: [],
      visible: true,
      reveal() {},
      dispose() {},
      onDidDispose: onEvent,
      onDidChangeViewState: onEvent,
    };
    record.panels.push(created);
    return created;
  };
  const settings = { autoNotes: false, chatAutoStart: false, chatInTerminal: false, agentPlanMode: false };
  const configuration = {
    get: (key, fallback) => (key in settings ? settings[key] : fallback),
    inspect: () => ({}),
    update: async () => {},
  };
  return withFallback('vscode', {
    Uri,
    Range,
    Position: class {
      constructor(line, character) {
        this.line = line;
        this.character = character;
      }
    },
    Selection: class extends Range {},
    RelativePattern: class {
      constructor(base, pattern) {
        this.base = base;
        this.pattern = pattern;
      }
    },
    EventEmitter: class {
      constructor() {
        this.event = onEvent;
      }
      fire() {}
      dispose() {}
    },
    Disposable: class {
      static from() {
        return { dispose() {} };
      }
      dispose() {}
    },
    MarkdownString: class {
      appendMarkdown() {
        return this;
      }
      appendText() {
        return this;
      }
    },
    ThemeColor: class {},
    ThemeIcon: class {},
    CodeLens: class {},
    Hover: class {},
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
    commands: withFallback('commands', {
      registerCommand(id, fn) {
        record.commands.set(id, fn);
        return noop();
      },
      executeCommand: async () => undefined,
    }),
    workspace: withFallback('workspace', {
      isTrusted: true,
      workspaceFolders: [{ uri: new Uri(root), name: path.basename(root), index: 0 }],
      textDocuments: [],
      getConfiguration: () => configuration,
      getWorkspaceFolder: (uri) => (uri.fsPath.startsWith(root) ? { uri: new Uri(root) } : undefined),
      asRelativePath: (uri) => path.relative(root, uri.fsPath || String(uri)),
      findFiles: async () => [],
      createFileSystemWatcher: () => ({
        onDidCreate: onEvent,
        onDidDelete: onEvent,
        onDidChange: onEvent,
        dispose() {},
      }),
    }),
    window: withFallback('window', {
      activeTextEditor: undefined,
      visibleTextEditors: [],
      createWebviewPanel: (type) => panel(type),
      createOutputChannel: () => ({ appendLine() {}, append() {}, show() {}, dispose() {} }),
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
      showErrorMessage: async (message) => {
        record.errors.push(message);
      },
      showWarningMessage: async () => undefined,
      showInformationMessage: async () => undefined,
    }),
  });
}

// Loads one extension entry with `vscode` resolved to the fake, then activates it.
async function activate(entry, root, storage) {
  const record = { commands: new Map(), panels: [], errors: [] };
  const vscode = fakeVscode(root, record);
  const load = Module._load;
  Module._load = function patched(request, ...rest) {
    return request === 'vscode' ? vscode : load.call(this, request, ...rest);
  };
  try {
    const extension = require(entry);
    const state = new Map([['launcherHintShown', true]]);
    const memento = {
      get: (k, f) => state.get(k) ?? f,
      update: async (k, v) => state.set(k, v),
      keys: () => [...state.keys()],
    };
    const context = {
      subscriptions: [],
      extensionUri: vscode.Uri.file(path.dirname(path.dirname(entry))),
      extensionPath: path.dirname(path.dirname(entry)),
      globalStorageUri: vscode.Uri.file(storage),
      storageUri: vscode.Uri.file(path.join(storage, 'workspace')),
      globalState: memento,
      workspaceState: memento,
      secrets: { get: async () => undefined, store: async () => {}, delete: async () => {} },
      environmentVariableCollection: { replace() {}, clear() {} },
    };
    await extension.activate(context);
    record.context = context;
    record.vscode = vscode;
    return record;
  } finally {
    Module._load = load;
  }
}

// Every inline <script> in a webview must parse.
function inlineScripts(html) {
  return [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1])
    .filter((code) => code.trim());
}

// Starts a knowledge server script and returns its replies to the given requests.
function talk(script, args, requests) {
  return new Promise((resolve, reject) => {
    const child = realSpawn(process.execPath, [script, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.on('error', reject);
    child.on('close', () =>
      resolve(
        out
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      ),
    );
    child.stdin.end(`${requests.map((request) => JSON.stringify(request)).join('\n')}\n`);
  });
}

test('the bundle has no npm packages inside, activates like the source, and renders parseable webviews', async (t) => {
  const { build } = await import('../esbuild.mjs');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'yamori-bundle-'));
  const pkg = path.join(temp, 'pkg');
  const spawn = childProcess.spawn;
  const execFile = childProcess.execFile;
  const env = { HOME: process.env.HOME, PATH: process.env.PATH };
  let pages = [];
  try {
    const metafile = await build({ outdir: path.join(pkg, 'dist') });
    await fs.copyFile(path.join(PACKAGE_DIR, 'package.json'), path.join(pkg, 'package.json'));
    await copyDir(path.join(PACKAGE_DIR, 'media'), path.join(pkg, 'media'));
    // The extension itself bundles no npm package; dist/yamori.mjs (the MCP server)
    // bundles exactly core's three dependencies and what they need (the MCP wire is
    // core's own, not the SDK's).
    const packagesIn = (output) =>
      [
        ...new Set(
          Object.keys(metafile.outputs[output].inputs)
            .filter((input) => input.includes('node_modules/'))
            .map((input) => {
              const rest = input.split('node_modules/').at(-1).split('/');
              return rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
            }),
        ),
      ].sort();
    const outputOf = (name) => Object.keys(metafile.outputs).find((output) => output.endsWith(name));
    assert.deepEqual(packagesIn(outputOf('dist/extension.js')), [], 'zero runtime npm dependencies in the extension');
    assert.deepEqual(packagesIn(outputOf('dist/yamori.mjs')), ['chokidar', 'commander', 'readdirp', 'zod']);
    for (const output of Object.values(metafile.outputs)) {
      const external = [...new Set(output.imports.filter((item) => item.external).map((item) => item.path))];
      for (const id of external)
        assert.ok(
          id.startsWith('node:') ||
            ['vscode', 'esbuild', 'yamori/internal/bin'].includes(id) ||
            /^(ajv|@vscode\/tree-sitter-wasm)(\/|$)/.test(id),
          `unexpected external ${id}`,
        );
    }

    // No real CLI may start while the extension activates without an AI.
    const refuse = (command) => {
      throw Object.assign(new Error(`spawn ${command} ENOENT (blocked in test)`), { code: 'ENOENT' });
    };
    childProcess.spawn = refuse;
    childProcess.execFile = refuse;
    process.env.HOME = path.join(temp, 'home');
    process.env.PATH = path.join(temp, 'empty-bin');
    await fs.mkdir(process.env.HOME, { recursive: true });

    const results = {};
    const river = {};
    for (const [name, entry] of [
      ['src', path.join(PACKAGE_DIR, 'src', 'extension.js')],
      ['dist', path.join(pkg, 'dist', 'extension.js')],
    ]) {
      const root = path.join(temp, `${name}-project`);
      await copyDir(FIXTURE, root);
      const record = await activate(entry, root, path.join(temp, `${name}-storage`));
      await record.commands.get('yamori.map')(record.vscode.Uri.file(root));
      for (let i = 0; i < 200 && !record.panels.some((panel) => panel.webview.html); i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      results[name] = record;
      t.after(() => Promise.all(record.context.subscriptions.map((item) => item?.dispose?.())));
      // Your System opens in its own tab from the project panel's button, with the very page
      // the browser map serves (map-host.mjs), so the two look and work the same. The project
      // panel's page holds no map of its own any more.
      const guide = record.panels.find((panel) => panel.type === 'yamoriMap');
      assert.doesNotMatch(guide.webview.html, /id="stages-view"/, `${name}: the project panel holds no map`);
      for (const handler of guide.handlers) await handler({ type: 'openSystem' });
      for (
        let i = 0;
        i < 200 && !record.panels.some((panel) => panel.type === 'yamoriSystem' && panel.webview.html);
        i++
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
      const map = record.panels.find((panel) => panel.type === 'yamoriSystem');
      assert.ok(map, `${name}: Your System opened in its own tab`);
      const nonceFree = (html) => html.replace(/nonce-[^']+'/g, "nonce-'").replace(/nonce="[^"]*"/g, 'nonce=""');
      if (name === 'src')
        assert.equal(nonceFree(map.webview.html), nonceFree(stagesHTML()), "Your System is the browser map's page");
      // The river's first request. Core's timeline once read import.meta.url, which is empty
      // in this CommonJS bundle: the module threw, the error was swallowed, and in VS Code the
      // river stayed on "reading…".
      const from = map.posted.length;
      for (const handler of map.handlers) await handler({ type: 'stages', message: { type: 'agentView/timeline' } });
      for (let i = 0; i < 300 && !map.posted.slice(from).some((message) => message.type === 'map/timeline'); i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      river[name] = map.posted.slice(from).map((message) => message.type);
    }
    assert.ok(river.src.includes('map/timeline'), 'the river gets its first page');
    assert.deepEqual(river.dist, river.src, 'the bundle answers the river like the source');

    const manifest = require('../package.json');
    const contributed = manifest.contributes.commands.map((item) => item.command).sort();
    const src = [...results.src.commands.keys()].sort();
    const dist = [...results.dist.commands.keys()].sort();
    assert.deepEqual(dist, src, 'the bundle registers the same commands');
    for (const id of contributed) assert.ok(dist.includes(id), `${id} is registered`);
    assert.deepEqual(results.dist.errors, results.src.errors);

    for (const name of ['src', 'dist']) {
      const panels = results[name].panels.filter((panel) => panel.webview.html);
      assert.ok(panels.length > 0, `${name}: the project guide opened`);
      for (const panel of panels) {
        const scripts = inlineScripts(panel.webview.html);
        assert.ok(scripts.length > 0, `${name}: ${panel.type} has scripts`);
        for (const code of scripts)
          assert.doesNotThrow(() => new vm.Script(code), `${name}: ${panel.type} script parses`);
      }
    }
    // The bundle-names prelude (src/views/bundle-names.js) depends on what the bundle renamed.
    const pageScripts = (html) =>
      inlineScripts(html.replace(/<script\b[^>]*\bdata-bundle-names\b[^>]*>[\s\S]*?<\/script>/g, ''));
    assert.deepEqual(
      results.dist.panels.map((panel) => [panel.type, pageScripts(panel.webview.html).length]),
      results.src.panels.map((panel) => [panel.type, pageScripts(panel.webview.html).length]),
    );
    pages = results.dist.panels.map((panel, index) => ({
      type: panel.type,
      dist: panel.webview.html,
      src: results.src.panels[index].webview.html,
    }));
  } finally {
    childProcess.spawn = spawn;
    childProcess.execFile = execFile;
    process.env.HOME = env.HOME;
    process.env.PATH = env.PATH;
  }

  // Pages are written partly from functions' source, and in dist/ esbuild renames a helper
  // another module also declares (stepSearch → stepSearch2): the map in VS Code once stopped
  // at "Scanning project…" on "stepSearch2 is not defined". Biome lists each page's undeclared
  // names; the bundle's page may only add ones its bundle-names prelude binds.
  const biome = require.resolve('@biomejs/biome/bin/biome');
  const lintDir = path.join(temp, 'lint');
  await fs.mkdir(lintDir, { recursive: true });
  await fs.writeFile(
    path.join(lintDir, 'biome.json'),
    JSON.stringify({
      files: { maxSize: 16_000_000 },
      formatter: { enabled: false },
      assist: { enabled: false },
      linter: { enabled: true, rules: { preset: 'none', correctness: { noUndeclaredVariables: 'error' } } },
    }),
  );
  const undeclared = async (html, file) => {
    await fs.writeFile(path.join(lintDir, file), inlineScripts(html).join('\n;\n'));
    const run = childProcess.spawnSync(process.execPath, [biome, 'lint', '--max-diagnostics=10000', file], {
      cwd: lintDir,
      encoding: 'utf8',
    });
    const output = run.stdout + run.stderr;
    assert.match(output, /Checked 1 file/, `Biome read ${file}`);
    return new Set([...output.matchAll(/The (\S+) variable is undeclared/g)].map((match) => match[1]));
  };
  // The source page has its own few, behind `typeof` checks (`typeof flowText !== 'undefined' ?
  // flowText : flowWords()`, `typeof require === 'function' ? require('./guide') : …`); in the
  // bundle they read flowWords2 and require_guide.
  const inSource = (name, fromSource) =>
    fromSource.has(name) || fromSource.has(name.replace(/\d+$/, '')) || /^require_\w+$/.test(name);
  assert.ok(pages.length > 0);
  for (const page of pages) {
    const bound = new Set([...page.dist.matchAll(/defineProperty\(globalThis, "([^"]+)"/g)].map((match) => match[1]));
    const fromSource = await undeclared(page.src, 'src.js');
    const unbound = [...(await undeclared(page.dist, 'dist.js'))].filter(
      (name) => !inSource(name, fromSource) && !bound.has(name),
    );
    assert.deepEqual(unbound, [], `${page.type}: the bundled page calls names it never binds`);
  }

  // dist/yamori.mjs answers exactly like core's bin.ts, both as a script and through a
  // launcher written the way "Connect agents" writes it.
  const requests = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ];
  try {
    const project = path.join(temp, 'mcp-project');
    await copyDir(FIXTURE, project);
    const args = ['mcp', '--tools', 'editor', '--root', project, '--cache', path.join(temp, 'mcp-cache')];
    const fromSource = await talk(require.resolve('yamori/internal/bin'), args, requests);
    const fromBundle = await talk(path.join(pkg, 'dist', 'yamori.mjs'), args, requests);
    assert.equal(fromSource.length, 2);
    assert.ok(
      fromSource[1].result.tools.some((tool) => tool.name === 'get_view'),
      'the editor tools are listed',
    );
    assert.deepEqual(fromBundle, fromSource);
    const launcher = path.join(temp, 'launcher.js');
    const server = path.join(pkg, 'dist', 'yamori.mjs');
    await fs.writeFile(
      launcher,
      [
        "const { pathToFileURL } = require('url');",
        `process.argv = [process.argv[0], ${JSON.stringify(server)}, 'mcp', '--tools', 'editor', '--cache', ${JSON.stringify(path.join(temp, 'mcp-cache'))}, ...process.argv.slice(2)];`,
        `import(pathToFileURL(${JSON.stringify(server)}).href);`,
        '',
      ].join('\n'),
    );
    assert.deepEqual(await talk(launcher, ['--root', project], requests), fromSource);
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
