// Local session discovery/import only. No model turns, shell interpolation or
// cross-project transcript reads. Resume uses the original provider session ID.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { completeLines, PARSERS } from '../agentwatch/normalize.ts';
import { antigravityConversations, logDirs } from '../agentwatch/paths.ts';
import { parseContext } from '../agentwatch/types.ts';
import engineModule from '../engine/engine.cjs';
import { isTransportPrompt, requestOf } from './transport.ts';
const validId = (id: any) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id);
const sameRoot = async (a: any, b: any) => { if (!a || !b) return false; const real = async (value: any) => fs.realpath(value).catch(() => path.resolve(value)); const [x, y] = await Promise.all([real(a), real(b)]); return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y; };
const milliseconds = (value: any) => Number(value) < 100000000000 ? Number(value) * 1000 : Number(value);
// Providers may derive a thread's title/preview from Yamori's full request.
// Those prompts are transport, not something to print into the conversation (transport.ts).
function cleanTitle(value: any, fallback = 'Yamori conversation') {
  let text = typeof value === 'string' ? value : '';
  if (isTransportPrompt(text)) text = requestOf(text) ?? fallback;
  return text.replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim().slice(0, 160) || fallback;
}
function decodeText(text: any) {
  try { const value = JSON.parse(text); const keys = Object.keys(value); if (keys.length === 1 && typeof value.message === 'string') return value.message; if (keys.length === 2 && ['completed', 'blocked'].includes(value.status) && typeof value.summary === 'string') return value.summary; if (keys.length === 2 && 'draft' in value && 'patch' in value) { if (value.draft?.summary) return value.draft.summary; if (value.patch?.message) return value.patch.message; } } catch {}
  return text;
}
function visible(items: any, provider: any) {
  const out = [];
  for (const [index, item] of items.entries()) {
    let role, text, activity = false;
    const type = item.type;
    if (type === 'userMessage') { role = 'user'; text = (item.content || []).filter((part: any) => part.type === 'text').map((part: any) => part.text).join('\n'); }
    else if (type === 'agentMessage') { role = 'assistant'; text = item.text; activity = item.phase === 'commentary' || item.channel === 'commentary'; }
    else if (type === 'commandExecution') { role = 'tool'; text = 'Command: ' + item.command + (item.aggregatedOutput ? '\n' + item.aggregatedOutput : ''); }
    else if (type === 'fileChange') { role = 'tool'; text = 'Changed files: ' + (item.changes || []).map((change: any) => change.path).join(', '); }
    else if (provider === 'claude' && ['user', 'assistant'].includes(type)) {
      const content = item.message?.content;
      role = Array.isArray(content) && content.length && content.every(part => part.type === 'tool_result') ? 'tool' : type;
      text = typeof content === 'string' ? content : (content || []).flatMap((part: any) => part.type === 'text' ? [part.text] : part.type === 'tool_result' ? ['Tool result: ' + (typeof part.content === 'string' ? part.content : JSON.stringify(part.content))] : []).join('\n');
      activity = type === 'assistant' && (item.message?.stop_reason === 'tool_use' || Array.isArray(content) && content.some(part => part.type === 'tool_use'));
      if (!text && activity) { role = 'tool'; text = (content || []).filter((part: any) => part.type === 'tool_use').map((part: any) => 'Tool: ' + part.name).join('\n'); }
    }
    if (!role || typeof text !== 'string' || !text.trim()) continue;
    // Yamori's transport prompts are already represented by real user messages
    // in its journal; don't re-import the prompt wrapper as a new user request.
    if (role === 'user' && isTransportPrompt(text)) continue;
    const transport = role === 'assistant' && decodeText(text) !== text;
    out.push({ ...(activity || role === 'tool' ? { kind: 'activity' } : {}), ...(transport ? { transport: true } : {}), id: item.id || item.uuid || provider + '-' + index, role, text: role === 'assistant' ? decodeText(text) : text, at: item.timestamp ? new Date(item.timestamp).getTime() : undefined });
  }
  return out;
}
async function codexClient(configured: any, work: any, options: any = {}) {
  const engine = options.engine || engineModule, binary = await engine.findCLI('codex', configured), launch = engine.cliLaunch(binary, ['app-server', '--listen', 'stdio://', '-c', 'mcp_servers={}', '--disable', 'apps', '--disable', 'plugins', '--disable', 'hooks']);
  const child = spawn(launch.command, launch.args, { env: launch.env || process.env, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
  let buffer = '', next = 0, stderr = ''; const waiting = new Map();
  const rejectAll = (error: any) => { for (const value of waiting.values()) value.reject(error); waiting.clear(); };
  child.on('error', rejectAll); child.on('close', code => rejectAll(new Error('Codex local history closed (' + code + '). ' + stderr.slice(-400)))); child.stdin.on('error', () => {}); child.stderr.on('data', data => { stderr = (stderr + data).slice(-1000); });
  child.stdout.setEncoding('utf8'); child.stdout.on('data', data => {
    buffer += data; if (buffer.length > 64000000) { rejectAll(new Error('This transcript is too large to import.')); child.kill(); return; }
    let newline; while ((newline = buffer.indexOf('\n')) >= 0) { let message; try { message = JSON.parse(buffer.slice(0, newline)); } catch {} buffer = buffer.slice(newline + 1); if (!message) continue; const pending = waiting.get(message.id); if (!pending || message.method) continue; waiting.delete(message.id); message.error ? pending.reject(new Error(message.error.message || 'Could not read Codex history.')) : pending.resolve(message.result); }
  });
  const request = (method: any, params: any) => new Promise((resolve, reject) => { const id = ++next; waiting.set(id, { resolve, reject }); child.stdin.write(JSON.stringify({ id, method, params }) + '\n'); });
  const timer = setTimeout(() => { rejectAll(new Error('Local session lookup timed out.')); child.kill(); }, 20000); timer.unref();
  try { await request('initialize', { clientInfo: { name: 'yamori_history', version: '0.26.0' }, capabilities: { experimentalApi: true } }); child.stdin.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n'); return await work(request); }
  finally { clearTimeout(timer); child.kill(); }
}
const claudeFolder = (root: any, options: any = {}) => path.join(options.claudeHome || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects', path.resolve(root).replace(/[^A-Za-z0-9]/g, '-'));
async function head(file: any, size = 262144) { const handle = await fs.open(file, 'r'); try { const buffer = Buffer.alloc(size), { bytesRead } = await handle.read(buffer, 0, size, 0); return buffer.subarray(0, bytesRead).toString('utf8'); } finally { await handle.close(); } }
function records(text: any) { return text.split('\n').flatMap((line: any) => { try { return [JSON.parse(line)]; } catch { return []; } }); }
// Grok and Antigravity: their own session logs on disk, read with agent watch's parsers
// (no model, no CLI). Grok keeps ~/.grok/sessions/<encoded project folder>/<id>/updates.jsonl;
// Antigravity's CLI keeps brain/<id>/.system_generated/logs/transcript_full.jsonl, its project
// in conversation_summaries.db. Only the CLI's conversations: agy resumes those, not the editor's.
const SESSION_NAMES: any = { grok: 'Grok conversation', antigravity: 'Antigravity conversation' };
function agentRows(provider: 'grok' | 'antigravity', text: string) {
  const parse = PARSERS[provider].parseLine, ctx = parseContext(), out: any[] = [];
  for (const line of completeLines(text.endsWith('\n') ? text : text + '\n').lines)
    for (const record of parse(line, ctx) as any[]) {
      const id = provider + '-' + record.line + '-' + out.length, at = record.ts;
      // Antigravity's Plan mode puts "/plan " before the person's words.
      const said = record.t === 'prompt' ? String(record.text).replace(/^\/plan\s+/, '') : '';
      if (record.t === 'prompt' && !isTransportPrompt(said)) out.push({ id, role: 'user', text: said, at });
      else if (record.t === 'text') { const decoded = decodeText(record.text); out.push({ ...(decoded !== record.text ? { transport: true } : {}), id, role: 'assistant', text: decoded, at }); }
      else if (record.t === 'run') out.push({ kind: 'activity', id, role: 'tool', text: 'Command: ' + record.cmd, at });
      else if (record.t === 'edit' && record.patch?.path) out.push({ kind: 'activity', id, role: 'tool', text: 'Changed files: ' + record.patch.path, at });
    }
  return out.filter((row) => typeof row.text === 'string' && row.text.trim());
}
async function agentLogs(provider: 'grok' | 'antigravity', root: any, options: any = {}) {
  const dirs = { ...logDirs(), ...(options.dirs || {}) }, found: { id: string; file: string }[] = [];
  if (provider === 'grok') {
    const base = path.join(dirs.grokHome || path.join(os.homedir(), '.grok'), 'sessions');
    for (const folder of await fs.readdir(base).catch(() => [] as string[])) {
      let cwd; try { cwd = decodeURIComponent(folder); } catch { continue; }
      if (!(await sameRoot(cwd, root))) continue;
      for (const id of await fs.readdir(path.join(base, folder)).catch(() => [] as string[])) if (validId(id)) found.push({ id, file: path.join(base, folder, id, 'updates.jsonl') });
    }
  } else {
    const home = (dirs.antigravityHomes || []).find((dir: string) => /antigravity-cli$/.test(dir)) || path.join(os.homedir(), '.gemini', 'antigravity-cli');
    for (const [id, item] of antigravityConversations([home])) if (validId(id) && !item.parent && await sameRoot(item.cwd, root)) found.push({ id, file: path.join(home, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl') });
  }
  const live = await Promise.all(found.map(async (item) => { try { return { ...item, mtime: (await fs.stat(item.file)).mtimeMs }; } catch { return undefined; } }));
  return live.filter(Boolean).sort((a: any, b: any) => b.mtime - a.mtime) as { id: string; file: string; mtime: number }[];
}
async function list(provider: any, root: any, configured: any, options = {}) {
  if (provider === 'grok' || provider === 'antigravity') {
    const logs = (await agentLogs(provider, root, options)).slice(0, 50);
    return Promise.all(logs.map(async (log) => ({ provider, id: log.id, cwd: root, title: cleanTitle(agentRows(provider, await head(log.file)).find((row) => row.role === 'user')?.text, SESSION_NAMES[provider]), updatedAt: log.mtime })));
  }
  if (provider === 'codex') return codexClient(configured, async (rpc: any) => {
    const result = await rpc('thread/list', { cwd: root, currentAccountOnly: true, sourceKinds: ['cli', 'vscode', 'exec', 'appServer'], limit: 50, sortKey: 'updated_at', sortDirection: 'desc' });
    const matches = []; for (const thread of result.data || []) if (!thread.ephemeral && await sameRoot(thread.cwd, root)) matches.push({ provider, id: thread.id, cwd: root, title: cleanTitle(thread.name || thread.preview, 'Codex conversation'), updatedAt: milliseconds(thread.updatedAt), branch: thread.gitInfo?.branch }); return matches;
  }, options);
  if (provider !== 'claude') throw new Error('Choose Codex, Claude Code, Grok or Antigravity.');
  const folder = claudeFolder(root, options); let files; try { files = await fs.readdir(folder); } catch (error: any) { if (error.code === 'ENOENT') return []; throw error; }
  const entries = await Promise.all(files.filter(name => name.endsWith('.jsonl') && validId(name.slice(0, -6))).map(async name => {
    const file = path.join(folder, name), rows = records(await head(file)), cwd = rows.find((row: any) => row.cwd)?.cwd;
    if (cwd && !(await sameRoot(cwd, root))) return undefined;
    const user = visible(rows, provider).find(row => row.role === 'user');
    return { provider, id: name.slice(0, -6), cwd: root, title: cleanTitle(user?.text, 'Claude Code conversation'), updatedAt: (await fs.stat(file)).mtimeMs };
  }));
  return entries.filter(Boolean).sort((a, b) => b!.updatedAt - a!.updatedAt).slice(0, 50);
}
async function read(provider: any, id: any, root: any, configured: any, options = {}) {
  if (!validId(id)) throw new Error('Invalid session ID.');
  if (provider === 'grok' || provider === 'antigravity') {
    const log = (await agentLogs(provider, root, options)).find((item) => item.id === id);
    if (!log) throw new Error('That conversation is not one of this project\'s ' + (provider === 'grok' ? 'Grok sessions.' : 'Antigravity CLI conversations.'));
    if ((await fs.stat(log.file)).size > 64000000) throw new Error('This transcript is too large to import.');
    const messages = agentRows(provider, await fs.readFile(log.file, 'utf8'));
    return { provider, id, cwd: root, title: cleanTitle(messages.find((row) => row.role === 'user')?.text, SESSION_NAMES[provider]), messages };
  }
  if (provider === 'codex') return codexClient(configured, async (rpc: any) => {
    const metadata = (await rpc('thread/read', { threadId: id, includeTurns: false })).thread;
    if (!(await sameRoot(metadata.cwd, root))) throw new Error('That conversation belongs to a different project.');
    const items = []; let cursor, pages = 0;
    try { do { const page: any = await rpc('thread/turns/list', { threadId: id, itemsView: 'full', sortDirection: 'asc', limit: 50, ...(cursor ? { cursor } : {}) }); for (const turn of page.data || []) items.push(...(turn.items || [])); cursor = page.nextCursor; } while (cursor && ++pages < 100); }
    catch (error: any) { if (!/method not found|unknown (?:variant|method)/i.test(error.message)) throw error; const thread = (await rpc('thread/read', { threadId: id, includeTurns: true })).thread; for (const turn of thread.turns || []) items.push(...(turn.items || [])); }
    return { provider, id, cwd: root, title: cleanTitle(metadata.name || metadata.preview, 'Codex conversation'), messages: visible(items, provider), ...(metadata.model ? { model: metadata.model } : {}) };
  }, options);
  if (provider !== 'claude') throw new Error('Choose Codex, Claude Code, Grok or Antigravity.');
  const file = path.join(claudeFolder(root, options), id + '.jsonl'); if ((await fs.stat(file)).size > 64000000) throw new Error('This Claude transcript is too large to import.');
  const rows = records(await fs.readFile(file, 'utf8')), cwd = rows.find((row: any) => row.cwd)?.cwd;
  if (!(await sameRoot(cwd, root))) throw new Error('That conversation belongs to a different project.');
  return { provider, id, cwd: root, title: cleanTitle(visible(rows, provider).find(row => row.role === 'user')?.text, 'Claude Code conversation'), messages: visible(rows, provider) };
}
export { list, read, visible, sameRoot, claudeFolder, cleanTitle, isTransportPrompt };
