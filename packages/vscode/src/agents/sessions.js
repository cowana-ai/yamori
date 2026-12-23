'use strict';
// The founder's own Claude Code and Codex, connected to Yamori: the stable MCP
// launcher, Connect/Disconnect, and the one agent session per project in the
// VS Code terminal. Dependencies come from extension.js so tests can swap them.
const fs = require('node:fs/promises');
const path = require('node:path');
const { render, text: promptText } = require('yamori/internal/prompts/index');
const { MCP_SERVER_NAME } = require('yamori/internal/shared/constants');
const { NODE_RUNTIME_ENV, LAUNCHER, AGENT_SESSION } = require('../constants');
const paths = require('../paths');
const install = require('yamori/internal/mcp/install');

module.exports = function agentSessions({ vscode, os, engine, connectionOptions, cliPathFor }) {
  const { PROVIDERS, BINARIES, cliLaunch, findCLI, runProcess } = engine;
  // ---- Your own Claude Code and Codex sessions use Yamori ----
  // A stable launcher in Yamori's storage starts the knowledge server from the
  // installed extension, so extension updates never break the registration.
  async function writeLauncher(context, api = vscode) {
    const bin = path.join(context.globalStorageUri.fsPath, LAUNCHER.dir), cacheRoot = require('yamori/internal/paths').cacheDir();
    await fs.mkdir(bin, { recursive: true });
    const extension = context.extensionUri?.fsPath || paths.PACKAGE_DIR;
    await fs.writeFile(path.join(bin, LAUNCHER.current), JSON.stringify({ extension, cache: cacheRoot, server: paths.mcpServer(), updatedAt: Date.now() }));
    const launcher = path.join(bin, LAUNCHER.script);
    await fs.writeFile(launcher, [
      '#!/usr/bin/env node',
      "// Written by the Yamori extension: starts Yamori's MCP server (the editor tools)",
      '// from the installed extension. Safe to delete; Connect writes it again.',
      "'use strict';",
      "const fs = require('fs'), path = require('path'), { pathToFileURL } = require('url');",
      "const current = JSON.parse(fs.readFileSync(path.join(__dirname, '" + LAUNCHER.current + "'), 'utf8'));",
      "const server = current.server || path.join(current.extension, 'dist', 'yamori.mjs');",
      "process.argv = [process.argv[0], server, 'mcp', '--tools', 'editor', '--cache', current.cache, ...process.argv.slice(2)];",
      "import(pathToFileURL(server).href);",
      ''
    ].join('\n'));
    // The hooks' launcher: `yamori hook` from the same installed extension, on the same
    // cache. Claude Code and Codex run it after each grep and read (see connectAgents).
    const hook = path.join(bin, LAUNCHER.hook);
    await fs.writeFile(hook, [
      '#!/usr/bin/env node',
      "// Written by the Yamori extension: runs `yamori hook` (Claude Code and Codex hooks)",
      '// from the installed extension. Safe to delete; Connect writes it again.',
      "'use strict';",
      "const fs = require('fs'), path = require('path'), { pathToFileURL } = require('url');",
      "const current = JSON.parse(fs.readFileSync(path.join(__dirname, '" + LAUNCHER.current + "'), 'utf8'));",
      "const server = current.server || path.join(current.extension, 'dist', 'yamori.mjs');",
      "if (!process.env.YAMORI_HOME && current.cache && path.basename(current.cache) === 'cache') process.env.YAMORI_HOME = path.dirname(current.cache);",
      "process.argv = [process.argv[0], server, 'hook'];",
      "import(pathToFileURL(server).href);",
      ''
    ].join('\n'));
    return { launcher, hook, runtime: process.execPath, env: { ...NODE_RUNTIME_ENV } };
  }
  // The shell command the agents' hooks run: the editor's runtime as Node.js on the hook
  // launcher (hooks run through a shell, so the variable goes in front).
  function hookCommand(launch) {
    const quoted = value => '"' + String(value).replace(/(["\\$`])/g, '\\$1') + '"';
    const env = Object.entries(launch.env || {}).map(([key, value]) => key + '=' + value).join(' ');
    return (env ? env + ' ' : '') + quoted(launch.runtime) + ' ' + quoted(launch.hook);
  }
  // One agent session per project in the VS Code terminal: Claude Code, Codex or Cursor,
  // connected to Yamori's MCP server, told to look at what the founder has open
  // and to plan onto Yamori's canvas. It survives closing Yamori's panels; with
  // Claude Code the same conversation resumes after a restart.
  const SESSION_RULES = promptText('agent/session-rules');
  // What the terminal agent is told when the founder presses Approve in Yamori.
  const APPROVED_PROMPT = count => render('agent/approved', { count, plural: count === 1 ? '' : 's' });
  // Comments the founder added on the canvas since the last edit, as one line for
  // the agent's prompt. They gather there until the founder sends them.
  function planComments(before, after) {
    const out = [];
    (after?.steps || []).forEach((step, index) => {
      const now = String(step.note || '').trim(), old = String(before?.steps?.find(item => item.id === step.id)?.note || '').trim();
      if (!now || now === old) return;
      const added = old && now.startsWith(old) ? now.slice(old.length).trim() : now;
      if (!added) return;
      const where = step.file + (step.newFile ? '' : ':' + step.startLine + (step.endLine !== step.startLine ? '-' + step.endLine : ''));
      out.push('[Plan comment · step ' + (index + 1) + ' “' + step.title + '” (' + where + ')] ' + added.replace(/\s*\n\s*/g, ' / '));
    });
    return out.length ? out.join(' ') + ' ' : '';
  }
  function createAgentSessions(context, api = vscode, { find = findCLI } = {}) {
    const open = new Map();
    // The Claude Code session each terminal started in this window runs (by its id).
    const sessionOf = new Map();
    const name = entry => AGENT_SESSION.terminalPrefix + path.basename(entry.root.fsPath);
    const alive = entry => {
      const known = open.get(entry.root.toString());
      if (known && !known.exitStatus) return known;
      // A terminal VS Code restored after a reload: same name, same project.
      return (api.window.terminals || []).find(terminal => terminal.name === name(entry) && !terminal.exitStatus);
    };
    // A Grok session exists once Grok has a folder for it (~/.grok/sessions/<project>/<id>).
    const grokSession = id => { try { const dir = path.join(process.env.GROK_HOME || path.join(os.homedir(), '.grok'), 'sessions'); return require('node:fs').readdirSync(dir).some(folder => require('node:fs').existsSync(path.join(dir, folder, id))); } catch { return false; } };
    // A Claude Code conversation exists once it has a transcript on disk.
    const claudeTranscript = id => { try { const dir = path.join(os.homedir(), '.claude', 'projects'); return require('node:fs').readdirSync(dir).some(folder => require('node:fs').existsSync(path.join(dir, folder, id + '.jsonl'))); } catch { return false; } };
    // The chosen AI's CLI, else the first other one installed (Claude Code, Codex,
    // Cursor, Grok, Antigravity), so Chat still opens; you are told which one it used and why.
    async function installedAgent() {
      const chosen = PROVIDERS[context.globalState.get('provider')] ? context.globalState.get('provider') : 'claude';
      for (const provider of [chosen, ...Object.keys(PROVIDERS).filter(id => id !== chosen)]) {
        const binary = await find(provider, connectionOptions(context.globalState, provider, api).cliPath).catch(() => undefined);
        if (binary) return { provider, binary, chosen };
      }
      throw new Error('No agent CLI is installed: ' + PROVIDERS[chosen] + ' needs `' + BINARIES[chosen] + '` on your PATH. Use Yamori: Set Up AI to install one.');
    }
    async function start(entry) {
      const { provider, binary, chosen } = await installedAgent();
      const { model } = connectionOptions(context.globalState, provider, api);
      if (provider !== chosen) api.window.showInformationMessage?.('Yamori: ' + PROVIDERS[chosen] + '’s terminal CLI (`' + BINARIES[chosen] + '`) is not installed, so your chat uses ' + PROVIDERS[provider] + '. Install it or pick another AI in Yamori: Set Up AI.');
      const launcher = await writeLauncher(context, api);
      const server = { command: launcher.runtime, args: [launcher.launcher], env: serverEnv(api) };
      let args, sessionId;
      if (provider === 'claude') {
        const key = AGENT_SESSION.stateKey + entry.root.toString();
        let id = context.globalState.get(key);
        const resume = id && claudeTranscript(id);
        if (!resume) { id = require('node:crypto').randomUUID(); await context.globalState.update(key, id); }
        sessionId = id;
        args = [...(resume ? ['--resume', id] : ['--session-id', id]), '--append-system-prompt', SESSION_RULES, '--mcp-config', JSON.stringify({ mcpServers: { yamori: { type: 'stdio', ...server } } }), ...(model ? ['--model', model] : [])];
      } else if (provider === 'cursor') {
        // Cursor's CLI takes no system prompt or per-run MCP config: the rules are its
        // first message, and Yamori's tools come from ~/.cursor/mcp.json (Connect agents).
        args = ['--approve-mcps', ...(model ? ['--model', model] : []), '--', SESSION_RULES + '\n\nReply only "Ready." now.'];
      } else if (provider === 'grok') {
        // Grok takes Yamori's rules with --rules and a session id of Yamori's choosing, so the
        // session can be resumed and typed into. Its Yamori tools come from Connect agents.
        const key = AGENT_SESSION.stateKey + 'grok:' + entry.root.toString();
        let id = context.globalState.get(key);
        const resume = id && grokSession(id);
        if (!resume) { id = require('node:crypto').randomUUID(); await context.globalState.update(key, id); }
        sessionId = id;
        args = [...(resume ? ['--resume', id] : ['--session-id', id]), '--rules', SESSION_RULES, ...(model ? ['--model', model] : [])];
      } else if (provider === 'antigravity') {
        // agy takes no rules flag or per-run MCP config: as with Cursor, the rules are its first
        // message, and its Yamori tools come from ~/.gemini/config/mcp_config.json (Connect agents).
        args = [...(model ? ['--model', model] : []), '-i', SESSION_RULES + '\n\nReply only "Ready." now.'];
      } else {
        args = ['-c', 'developer_instructions=' + JSON.stringify(SESSION_RULES), '-c', 'mcp_servers.yamori.command=' + JSON.stringify(server.command), '-c', 'mcp_servers.yamori.args=' + JSON.stringify(server.args), '-c', 'mcp_servers.yamori.env={' + Object.entries(server.env).map(([key, value]) => key + '=' + JSON.stringify(value)).join(',') + '}', ...(model ? ['--model', model] : [])];
      }
      const launch = cliLaunch(binary, args);
      const terminal = api.window.createTerminal({ name: name(entry), cwd: entry.root.fsPath, shellPath: launch.command, shellArgs: launch.args, env: launch.env, isTransient: false });
      open.set(entry.root.toString(), terminal);
      if (sessionId) sessionOf.set(terminal, sessionId); else sessionOf.delete(terminal);
      return terminal;
    }
    return {
      alive: entry => !!alive(entry),
      // The Claude Code or Grok session running in Yamori's terminal for this folder (started in
      // this window), or nothing: what Yamori can type into while the agent is still working.
      liveId: entry => { const known = open.get(entry.root.toString()); return known && !known.exitStatus ? sessionOf.get(known) : undefined; },
      // Ready in the background (not shown, no focus taken) so Chat opens at once.
      async ensure(entry) {
        if (api.workspace.isTrusted === false || !api.window.createTerminal || alive(entry)) return;
        if (!PROVIDERS[context.globalState.get('provider')]) return;
        await start(entry);
      },
      // Errors are shown to you (quiet callers handle their own) and passed on.
      async open(entry, { prefill = '', submit = false, preserveFocus = false, quiet = false } = {}) {
        let existing, terminal;
        try {
          if (api.workspace.isTrusted === false) throw new Error('Trust this workspace to start an agent session.');
          if (!api.window.createTerminal) throw new Error('The integrated terminal is unavailable.');
          existing = alive(entry); terminal = existing || await start(entry);
        } catch (error) {
          if (!quiet) api.window.showErrorMessage?.('Yamori: could not open your agent in the terminal. ' + error.message);
          throw error;
        }
        terminal.show(preserveFocus);
        // Puts words on the agent's prompt; without submit they wait there for you to send.
        // Enter goes separately, so the agent's prompt takes the text as typed, not as a paste.
        if (prefill) setTimeout(() => { terminal.sendText(prefill, false); if (submit) setTimeout(() => terminal.sendText('\r', false), AGENT_SESSION.submitDelayMs); }, existing ? 0 : AGENT_SESSION.firstPrefillDelayMs);
        return terminal;
      }
    };
  }
  // Everything Connect changes, described before anything is changed: only the
  // registration of Yamori's knowledge server with each CLI.
  // The CLI locations the user set in VS Code (yamori.claudePath ...), for Yamori's MCP
  // server outside VS Code: YAMORI_<PROVIDER>_PATH in the agent's own MCP config. The
  // server never takes a program path from the project.
  function serverEnv(api = vscode) {
    const env = { ...NODE_RUNTIME_ENV };
    for (const provider of Object.keys(PROVIDERS)) { const value = String(cliPathFor(api, provider) || '').trim(); if (value && path.isAbsolute(value)) env['YAMORI_' + provider.toUpperCase() + '_PATH'] = value; }
    return env;
  }
  // Registration lives in core (mcp/install.ts), shared with `yamori mcp install`.
  function agentPlan(launch, { claude, codex, grok, home = os.homedir(), env = { ...NODE_RUNTIME_ENV } } = {}) {
    return install.installPlan({ command: launch.runtime, args: [launch.launcher], env }, { claude, codex, ...(grok ? { grok } : {}), home });
  }
  const stripRulesBlock = install.stripRulesBlock;
  const stripHooks = settings => install.stripHooks(settings, LAUNCHER.script);
  async function connectAgents(context, api = vscode, { run = runProcess, discover = findCLI, discoverAgent = (agent, home) => require('yamori/internal/agentwatch/agent-clis').findAgentCli(agent, { home }), home = os.homedir(), platform = process.platform, disconnect = false, only, confirm = true } = {}) {
    const launch = await writeLauncher(context, api);
    const [claude, codex] = await Promise.all(['claude', 'codex'].map(owner => discover(owner, cliPathFor(api, owner)).catch(() => undefined)));
    // Grok's grok, found where its installer puts it; Antigravity's config is a file (core mcp/install.ts).
    const grok = (() => { try { return discoverAgent('grok', home); } catch { return undefined; } })();
    const env = serverEnv(api), plan = agentPlan(launch, { claude, codex, grok, home, env });
    const antigravity = plan.antigravity.homes.some(dir => { try { return require('node:fs').statSync(dir).isDirectory(); } catch { return false; } });
    // One agent, from its card on the map: the map already said what changes, so no dialog here.
    if (only?.length && !confirm) {
      const withHooks = api.workspace?.getConfiguration?.('yamori')?.get?.('agentHooks', true) !== false;
      const results = await install.applyInstall(plan, { run, remove: disconnect, only, legacyMarker: LAUNCHER.script, hooks: withHooks && !only.includes('cursor') ? { command: hookCommand(launch) } : false });
      if (results.some(row => /connected$/.test(row))) await context.globalState.update('agentsConnected', !disconnect);
      return results;
    }
    if (!plan.claude && !plan.codex && !plan.grok && !antigravity) { api.window.showWarningMessage?.('Yamori: none of Claude Code, Codex, Grok or Antigravity is installed. Use Yamori: Set Up AI first.'); return; }
    const action = disconnect ? 'Disconnect' : 'Connect';
    // Yamori's grep and read hooks go in with the server unless yamori.agentHooks is off.
    const withHooks = api.workspace?.getConfiguration?.('yamori')?.get?.('agentHooks', true) !== false;
    const hooksLine = withHooks
      ? ' It also adds Yamori\'s hooks to ~/.claude/settings.json, ~/.codex/hooks.json, ~/.grok/hooks/yamori.json and ~/.gemini/config/hooks.json (Antigravity), next to your own: after each search or read, your agent gets the functions involved, who calls them and what they call, so it needs fewer steps, and after each edit the map catches up (Codex asks you to trust a new hook once, in /hooks, and Grok runs hooks in folders you trust with /hooks-trust; turn this off with the yamori.agentHooks setting).'
      : '';
    const choice = await api.window.showWarningMessage(disconnect ? 'Remove Yamori\'s knowledge server and hooks from your Claude Code, Codex, Grok and Antigravity?' : 'Add Yamori to your own Claude Code, Codex, Grok and Antigravity sessions?\n\nThey can then look up the project map, your stages and their notes, and Yamori\'s pseudocode, and save pseudocode for files that have none, so you see it in Yamori without generating it. This registers the server (claude mcp add, codex mcp add, grok mcp add, and the yamori entry in ~/.cursor/mcp.json and ~/.gemini/config/mcp_config.json when Cursor or Antigravity is installed).' + hooksLine + ' Your instruction files are not changed.', { modal: true }, action);
    if (choice !== action) return;
    const results = await install.applyInstall(plan, { run, remove: disconnect, legacyMarker: LAUNCHER.script, hooks: withHooks ? { command: hookCommand(launch) } : false });
    await context.globalState.update('agentsConnected', !disconnect && results.some(row => /connected$/.test(row)));
    api.window.showInformationMessage?.('Yamori · ' + results.join(' · ') + (disconnect ? '' : '. Start a new session of your agent to use it.'));
    return results;
  }

  return { writeLauncher, SESSION_RULES, APPROVED_PROMPT, planComments, createAgentSessions, agentPlan, stripRulesBlock, stripHooks, connectAgents };
};
