// The rules' file layer: block.ts on the repo's root AGENTS.md (and the one `@AGENTS.md`
// line in an existing CLAUDE.md), plus side data outside the repo at
// ~/.yamori/rules/<repo-id>.json (where each rule came from, when, pinned, and tombstones
// for rules you deleted). The md is the source of truth for the words.
//
// Writes happen only when you ask (a click on Add to rules, an edit in the rules view):
// never on its own, never in Restricted Mode (an untrusted workspace), never to a read-only
// file. It writes files and nothing else: no `git add`, no commit, no push. Every write
// returns the exact diff and an undo that restores the bytes, unless the file changed since.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoId } from '../history/capture.ts';
import {
  addRule,
  type Change,
  claudeImport,
  deleteRule,
  editRule,
  FILE,
  moveRule,
  type Rule,
  type RuleSource,
  readRules,
  reconcile,
  type Scope,
  type SideData,
} from './block.ts';

export interface RulesOptions {
  // Yamori's home (~/.yamori, or YAMORI_HOME).
  home?: string;
  // Restricted Mode: false means nothing is written.
  trusted?: () => boolean;
  now?: () => number;
}
export interface FileWrite {
  path: string;
  // undefined: the file was not there (undo removes it).
  before: string | undefined;
  after: string;
}
export interface Undo {
  files: FileWrite[];
}
export interface RulesResult {
  ok: boolean;
  // Why nothing was written.
  reason?: 'restricted' | 'read-only' | 'broken' | 'full' | 'tombstoned' | 'changed' | 'missing';
  message?: string;
  files?: FileWrite[];
  diff?: string;
  undo?: Undo;
  rule?: Rule;
  existing?: boolean;
  droppable?: Rule;
  // CLAUDE.md: nothing to do, the import added, or (none there) one offered.
  claude?: ReturnType<typeof claudeImport>;
}

const CLAUDE = 'CLAUDE.md';

export class AgentRules {
  readonly root: string;
  private readonly sideFile: string;
  private readonly options: RulesOptions;

  constructor(root: string, options: RulesOptions = {}) {
    this.root = fs.realpathSync(root);
    this.options = options;
    const home = options.home ?? process.env.YAMORI_HOME ?? path.join(os.homedir(), '.yamori');
    this.sideFile = path.join(home, 'rules', `${repoId(this.root)}.json`);
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
  private file(name: string): string | undefined {
    try {
      return fs.readFileSync(path.join(this.root, name), 'utf8');
    } catch {
      return undefined;
    }
  }

  /** What Yamori keeps outside the repo about the rules. */
  side(): SideData {
    try {
      const data = JSON.parse(fs.readFileSync(this.sideFile, 'utf8'));
      return {
        rules: data.rules ?? {},
        tombstones: data.tombstones ?? [],
        ...(data.confirmed ? { confirmed: data.confirmed } : {}),
      };
    } catch {
      return { rules: {}, tombstones: [] };
    }
  }
  private saveSide(side: SideData): void {
    fs.mkdirSync(path.dirname(this.sideFile), { recursive: true });
    fs.writeFileSync(this.sideFile, `${JSON.stringify(side, null, 2)}\n`);
  }

  /**
   * The rules as AGENTS.md has them now (your hand edits included); rules it knew that are
   * gone become tombstones. Reading works in Restricted Mode too.
   */
  read(): { ok: boolean; rules: Rule[]; error?: string; claude: ReturnType<typeof claudeImport> } {
    const text = this.file(FILE);
    const read = readRules(text);
    const claude = claudeImport(this.file(CLAUDE));
    if ('error' in read) return { ok: false, rules: [], error: read.error, claude };
    const before = this.side();
    const after = reconcile(
      read.rules.filter((rule) => rule.id),
      before,
      this.now(),
    );
    if (JSON.stringify(after) !== JSON.stringify(before)) this.saveSide(after);
    return { ok: true, rules: read.rules, claude };
  }

  /** The exact diff a new rule would make (AGENTS.md, and CLAUDE.md's import), written nowhere. */
  preview(text: string, scope: Scope): RulesResult {
    return this.change((agents) => addRule(agents, { text }, scope, this.blockOptions('click')), {
      dryRun: true,
      adding: true,
    });
  }
  /** Whether you said yes to rules in this project's AGENTS.md (the first sheet). */
  confirmed(): boolean {
    return !!this.side().confirmed;
  }
  add(
    text: string,
    scope: Scope,
    from: { source: 'click' | 'suggestion'; confirm?: boolean } & RuleSource,
  ): RulesResult {
    const result = this.change((agents) => addRule(agents, { text }, scope, this.blockOptions(from.source)), {
      adding: true,
    });
    if (result.ok && result.rule && !result.existing) {
      const side = this.side();
      const source: RuleSource = {
        ...(from.sessionId ? { sessionId: from.sessionId } : {}),
        ...(from.agent ? { agent: from.agent } : {}),
        ...(from.ts ? { ts: from.ts } : {}),
        ...(from.message ? { message: from.message.slice(0, 2000) } : {}),
      };
      side.rules[result.rule.id] = {
        text: result.rule.text,
        created: this.now(),
        ...(Object.keys(source).length ? { source } : {}),
      };
      if (from.confirm && !side.confirmed) side.confirmed = this.now();
      // Your click lifts a tombstone with these words.
      side.tombstones = side.tombstones.filter(
        (stone) => stone.text.trim().toLowerCase() !== result.rule?.text.trim().toLowerCase(),
      );
      this.saveSide(side);
    }
    return result;
  }
  edit(id: string, text: string): RulesResult {
    return this.change((agents) => editRule(agents, id, text, this.blockOptions('click')));
  }
  delete(id: string): RulesResult {
    const side = this.side();
    const result = this.change((agents) => deleteRule(agents, id, this.blockOptions('click')));
    if (result.ok) {
      const info = side.rules[id];
      delete side.rules[id];
      if (info) side.tombstones.push({ id, text: info.text, deletedAt: this.now() });
      this.saveSide(side);
    }
    return result;
  }
  move(id: string, scope: Scope): RulesResult {
    return this.change((agents) => moveRule(agents, id, scope, this.blockOptions('click')));
  }
  /** Pinned rules are never named as the one that could go when the block is full. */
  pin(id: string, on: boolean): void {
    const side = this.side();
    const info = side.rules[id];
    if (!info) return;
    if (on) info.pinned = true;
    else delete info.pinned;
    this.saveSide(side);
  }

  /** Puts back the exact bytes the change replaced, unless a file changed since. */
  undo(undo: Undo): RulesResult {
    const blocked = this.blocked(undo.files.map((file) => file.path));
    if (blocked) return blocked;
    for (const file of undo.files)
      if (this.file(file.path) !== file.after)
        return {
          ok: false,
          reason: 'changed',
          message: `${file.path} has changed since that change, so undoing it would lose your edit. Change it by hand instead.`,
        };
    for (const file of undo.files) {
      const full = path.join(this.root, file.path);
      if (file.before === undefined) fs.rmSync(full, { force: true });
      else fs.writeFileSync(full, file.before);
    }
    this.read();
    return {
      ok: true,
      files: undo.files.map((file) => ({ path: file.path, before: file.after, after: file.before ?? '' })),
    };
  }

  private blockOptions(source: 'click' | 'suggestion') {
    const side = this.side();
    return {
      source,
      tombstoned: side.tombstones,
      pinned: (id: string) => !!side.rules[id]?.pinned,
      created: (id: string) => side.rules[id]?.created,
    };
  }
  // Why nothing may be written to these files now, if anything.
  private blocked(names: string[]): RulesResult | undefined {
    if (this.options.trusted && !this.options.trusted())
      return {
        ok: false,
        reason: 'restricted',
        message:
          'This folder is in Restricted Mode: Yamori writes no file here. Copy the rule instead, or trust the folder.',
      };
    for (const name of names) {
      const full = path.join(this.root, name);
      try {
        fs.accessSync(fs.existsSync(full) ? full : this.root, fs.constants.W_OK);
      } catch {
        return { ok: false, reason: 'read-only', message: `${name} is read-only here: Yamori did not change it.` };
      }
    }
    return undefined;
  }
  // One change to AGENTS.md (and, when a rule is added, the import in an existing CLAUDE.md).
  private change(make: (agents: string | undefined) => Change, { dryRun = false, adding = false } = {}): RulesResult {
    // Your hand edits first: a rule you deleted is a tombstone before anything is added.
    this.read();
    const agents = this.file(FILE);
    const made = make(agents);
    if (!made.ok) {
      // Narrowed by hand: the editor's JS typecheck is not strict.
      const failed = made as Extract<Change, { ok: false }>;
      return {
        ok: false,
        reason: failed.tombstoned
          ? 'tombstoned'
          : failed.droppable
            ? 'full'
            : /markers/.test(failed.error)
              ? 'broken'
              : 'missing',
        message: failed.error,
        ...(failed.droppable ? { droppable: failed.droppable } : {}),
      };
    }
    if (made.existing)
      return { ok: true, files: [], diff: '', ...(made.rule ? { rule: made.rule } : {}), existing: true };
    const claudeText = this.file(CLAUDE);
    const claude = adding ? claudeImport(claudeText) : ({ action: 'none' } as const);
    const files: FileWrite[] = [{ path: FILE, before: agents, after: made.text }];
    if (claude.action === 'add') files.push({ path: CLAUDE, before: claudeText, after: claude.text });
    const diff = made.diff + (claude.action === 'add' ? claude.diff : '');
    const result: RulesResult = {
      ok: true,
      files,
      diff,
      undo: { files },
      ...(made.rule ? { rule: made.rule } : {}),
      claude,
    };
    if (dryRun) return result;
    const blocked = this.blocked(files.map((file) => file.path));
    if (blocked) return blocked;
    for (const file of files) fs.writeFileSync(path.join(this.root, file.path), file.after);
    return result;
  }
}
