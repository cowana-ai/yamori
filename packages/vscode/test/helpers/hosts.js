'use strict';
// The two hosts of the map, for tests: VS Code (the extension activated against a fake
// `vscode`) and the browser map host (scripts/map-host.mjs, a child process).
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const Module = require('node:module');
const path = require('node:path');

// VS Code's file search, enough for the extension's globs: "**/*.{py,js}" or
// "**/{package.json,go.mod}" under the folder, minus "**/{node_modules,dist}/**" and what
// files.exclude hides by default (.git).
async function findFiles(root, include, exclude, max = Number.POSITIVE_INFINITY, Uri) {
  const pattern = typeof include === 'string' ? include : include?.pattern || '';
  const base = typeof include === 'string' ? root : include?.base?.fsPath || include?.base || root;
  const choices = (glob) => /\{([^}]*)\}/.exec(glob)?.[1].split(',') ?? [];
  const extensions = /\*\.\{/.test(pattern) ? new Set(choices(pattern)) : undefined;
  const names = extensions ? undefined : new Set(choices(pattern));
  const skipped = new Set(['.git', ...choices(String(exclude || ''))]);
  const found = [];
  const walk = async (dir) => {
    for (const item of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (found.length >= max) return;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (!skipped.has(item.name)) await walk(full);
      } else if (extensions ? extensions.has(path.extname(item.name).slice(1)) : names.has(item.name)) found.push(Uri.file(full));
    }
  };
  await walk(base);
  return found;
}

async function copyDir(from, to) {
  await fs.cp(from, to, { recursive: true });
}

// A fake `vscode` with explicit parts for what activation and the project guide
// use, and a permissive fallback for everything else.
function fakeVscode(root, record, overrides = {}) {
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
  // Settings by name under yamori (agentWatch.enabled is yamori.agentWatch's enabled).
  const settings = { autoNotes: false, chatAutoStart: false, chatInTerminal: false, agentPlanMode: false, ...overrides };
  const configuration = (section = 'yamori') => {
    const name = (key) => (section === 'yamori' ? key : `${section.replace(/^yamori\./, '')}.${key}`);
    return {
      get: (key, fallback) => (name(key) in settings ? settings[name(key)] : fallback),
      inspect: () => ({}),
      update: async () => {},
    };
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
      getConfiguration: (section) => configuration(section),
      getWorkspaceFolder: (uri) => (uri.fsPath.startsWith(root) ? { uri: new Uri(root) } : undefined),
      asRelativePath: (uri) => path.relative(root, uri.fsPath || String(uri)),
      findFiles: async (include, exclude, max) => findFiles(root, include, exclude, max, Uri),
      createFileSystemWatcher: () => ({
        onDidCreate: onEvent,
        onDidDelete: onEvent,
        onDidChange: onEvent,
        dispose() {},
      }),
    }),
    window: withFallback('window', {
      activeTextEditor: undefined,
      terminals: [],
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
async function activate(entry, root, storage, settings = {}) {
  const record = { commands: new Map(), panels: [], errors: [] };
  const vscode = fakeVscode(root, record, settings);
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


// Starts the browser map host for a folder and talks to it as its page does: the page's
// token, the server's events (what the host posts the page), and messages to the host.
async function startMapHost(folder, { args = [], env = {} } = {}) {
  const script = path.join(__dirname, '..', '..', 'scripts', 'map-host.mjs');
  const port = String(47_000 + Math.floor(Math.random() * 2000));
  const child = childProcess.spawn(process.execPath, [script, folder, '--port', port, '--new', ...args], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const url = await new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const found = /(http:\/\/localhost:\d+)\//.exec(output);
      if (found) resolve(found[1]);
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    child.on('exit', (code) => reject(new Error(`the map host stopped (${code}): ${output}`)));
  });
  const page = await (await fetch(`${url}/`)).text();
  const token = JSON.parse(/const __t = ("[^"]+")/.exec(page)?.[1] ?? '""');
  const stop = new AbortController();
  const events = await fetch(`${url}/events?t=${encodeURIComponent(token)}`, { signal: stop.signal });
  const posted = [];
  void (async () => {
    const reader = events.body.getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ done: true }));
      if (done) return;
      buffer += Buffer.from(value).toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) if (line.startsWith('data: ')) posted.push(JSON.parse(line.slice(6)));
    }
  })();
  return {
    url,
    page,
    token,
    posted,
    output: () => output,
    // What the page sends: the map's messages are wrapped as { type: 'stages', message }.
    send: (message) =>
      fetch(`${url}/msg`, { method: 'POST', headers: { 'x-yamori': token }, body: JSON.stringify(message) }),
    // Ends the host and waits for it to go (at most 5 s): on Windows its folder cannot be
    // removed while it runs.
    stop() {
      stop.abort();
      if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
      const gone = new Promise((resolve) => {
        child.once('exit', resolve);
        setTimeout(resolve, 5000).unref();
      });
      child.kill();
      return gone;
    },
  };
}

module.exports = { copyDir, fakeVscode, activate, startMapHost };
