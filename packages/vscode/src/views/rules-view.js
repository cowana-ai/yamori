'use strict';
// Rules for agents on the map (DESIGN v8 U4): the suggested rule under a problem, the sheet
// that asks once per project before anything is written (the exact diff, where it applies,
// Add to rules or Not now), the rules of a part and of the whole repo (each one plain
// sentence: click to edit, ⋯ Delete / Move, a pin, where it came from), "+ Add a rule in your
// own words", and a small Undo after each change. Everything comes from the host (core
// rules/requests.ts); nothing is written without a click; in Restricted Mode it only reads
// and Add to rules becomes Copy rule. Self-contained: the webview inlines it (stages.js).

/**
 * @param {{ h: Function, s?: Function, send: (type: string, payload?: any) => void, partName: (part: string) => string, onChange: () => void, goTo: (ts: number) => void, copy: (text: string) => void, now?: () => number }} env
 */
function createRulesView({ h, s, send, partName, onChange, goTo, copy, now = () => Date.now() }) {
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = ms => { const d = new Date(ms); return d.getDate() + ' ' + MONTHS[d.getMonth()]; };
  const TOAST_MS = 20_000;
  let view, asked = false;
  // What you are doing here: the sheet, a rule being edited, a ⋯ menu, a rule being written
  // in your own words, suggestions dismissed (until the host's next post), the toast.
  const st = { sheet: undefined, editing: undefined, menu: undefined, adding: undefined, gone: new Set(), toast: undefined, timer: undefined, last: undefined };
  const trusted = () => view?.trusted !== false;
  const folderName = folder => folder.replace(/\/$/, '');
  const scopeName = scope => (scope === 'repo' ? 'the whole repo' : folderName(scope.folder));
  const sameScope = (a, b) => (a === 'repo' ? b === 'repo' : b !== 'repo' && a.folder === b.folder);
  const icon = (d, cls) => (s ? s('svg', { class: cls, viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('path', { d })) : h('span', { class: cls, 'aria-hidden': 'true' }));
  const SHIELD = 'M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z';
  // Icons in place of text symbols (+, ✕, ‹): the map's small stroked ones.
  const PLUS = 'M12 5v14M5 12h14', CLOSE = 'M6 6l12 12M18 6L6 18', LEFT = 'M15 6l-6 6 6 6';
  const PIN = 'M9 3h6l-1.2 6 3.2 3.5H7L10.2 9zM12 12.5V21';
  const button = (label, cls, fn, attrs = {}) => { const node = h('button', { type: 'button', class: cls, ...attrs }, label); node.addEventListener('click', fn); return node; };

  // Where "this part" puts a rule: its folder, if it has one.
  const partScope = part => { const folder = part && view?.parts?.[part]?.folder; return folder ? { folder } : undefined; };
  const scopesFor = part => {
    const own = partScope(part);
    return [...(own ? [{ scope: own, label: 'This part: ' + (view.parts[part].name || partName(part)) + ' (' + folderName(own.folder) + ')' }] : []), { scope: 'repo', label: 'The whole repo' }];
  };

  function request() { asked = true; send('agentView/rules'); }
  function toast(notice, undo) {
    clearTimeout(st.timer);
    st.toast = notice ? { notice, ...(undo ? { undo } : {}) } : undefined;
    if (st.toast) st.timer = setTimeout(() => { st.toast = undefined; onChange(); }, TOAST_MS);
  }
  // Add: the first time in a project, the sheet; after that, one click.
  function add(text, scope, part, source) {
    if (!trusted()) { copy(text); toast('Copied the rule.'); onChange(); return; }
    st.last = { text, scope, part, source };
    if (!view?.confirmed) { openSheet(text, scope, part, source); return; }
    send('agentView/ruleAdd', { text, scope, ...(source ? { source } : {}) });
  }
  function openSheet(text, scope, part, source) {
    st.sheet = { text, scope, part, ...(source ? { source } : {}), diff: undefined, claude: undefined, notice: undefined };
    send('agentView/rulePreview', { text, scope });
    onChange();
  }
  const closeSheet = () => { st.sheet = undefined; onChange(); };

  // --- the suggestion line, under a problem in the panel -------------------------------
  // suggestion: { words, by, again, source }; part: where the problem sits.
  function suggestionLine(suggestion, part) {
    if (!suggestion?.words || st.gone.has(suggestion.words.toLowerCase())) return undefined;
    // Its place ("this part") and whether to ask first come with the rules: read them now.
    if (!asked) request();
    const source = { ...suggestion.source, ...(suggestion.source?.ts ? {} : { ts: now() }) };
    // Where it goes is decided on the click (the rules view may arrive after this line).
    const addButton = trusted()
      ? button('Add to rules', 'bn-rl-act', () => add(suggestion.words, partScope(part) || 'repo', part, source))
      : button('Copy rule', 'bn-rl-act', () => { copy(suggestion.words); toast('Copied the rule.'); onChange(); });
    const dismiss = button('Dismiss', 'bn-rl-act quiet', () => {
      st.gone.add(suggestion.words.toLowerCase());
      send('agentView/suggestionDismiss', { text: suggestion.words });
      onChange();
    });
    return h('div', { class: 'bn-rl-suggest' }, icon(SHIELD, 'bn-rl-shield'),
      h('p', {}, (suggestion.again ? 'This came up again. ' : '') + 'Suggested rule: ', h('span', { class: 'bn-rl-words' }, suggestion.words)),
      h('div', { class: 'bn-rl-sacts' }, addButton, dismiss));
  }

  // --- the sheet: once per project, before the first rule is written -------------------
  function sheet() {
    const sh = st.sheet;
    if (!sh) return undefined;
    const scopes = scopesFor(sh.part);
    const choices = h('fieldset', { class: 'bn-rl-scopes' }, h('legend', {}, 'Where it applies'), scopes.map(choice => {
      const input = h('input', { type: 'radio', name: 'bn-rl-scope', value: choice.scope === 'repo' ? 'repo' : choice.scope.folder });
      input.checked = sameScope(choice.scope, sh.scope);
      input.addEventListener('change', () => { sh.scope = choice.scope; sh.diff = undefined; sh.notice = undefined; send('agentView/rulePreview', { text: sh.text, scope: sh.scope }); onChange(); });
      return h('label', { class: 'bn-rl-scope' }, input, h('span', {}, choice.label));
    }));
    const lines = (sh.diff || '').replace(/\n$/, '').split('\n');
    const diff = sh.diff ? h('pre', { class: 'bn-rl-diff', 'aria-label': 'The exact change to the files' }, lines.map(line =>
      h('span', { class: /^(\+\+\+|---)/.test(line) ? 'file' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : '' }, line + '\n'))) : h('p', { class: 'bn-tl-muted', role: 'status' }, 'Working out the change…');
    const CLAUDE = {
      add: 'Claude Code reads AGENTS.md through one line, @AGENTS.md, added at the end of your CLAUDE.md.',
      none: 'Your CLAUDE.md already has @AGENTS.md, so Claude Code reads these rules too.',
      offer: 'There is no CLAUDE.md here, so Claude Code won’t read these rules. A CLAUDE.md with the line @AGENTS.md would fix that; Yamori doesn’t make one.',
    };
    const yes = button('Add to rules', 'bn-btn bn-av-primary', () => {
      if (!sh.diff) return;
      send('agentView/ruleAdd', { text: sh.text, scope: sh.scope, confirm: true, expect: sh.diff, ...(sh.source ? { source: sh.source } : {}) });
    }, { disabled: !sh.diff });
    const no = button('Not now', 'bn-btn', closeSheet);
    const node = h('section', { class: 'bn-rl-sheet', 'aria-label': 'Add a rule for your agents' },
      h('header', { class: 'bn-tl-fhead' }, h('h2', {}, 'Add a rule for your agents'), button(icon(CLOSE, 'bn-ico'), 'bn-tl-showall bn-tl-iconbtn', closeSheet, { 'aria-label': 'Not now', title: 'Not now' })),
      h('p', { class: 'bn-rl-lead' }, 'Yamori keeps rules for agents in a marked block of AGENTS.md, at the root of this repo. It writes only what is shown here, only when you click Add to rules, and commits nothing.'),
      h('blockquote', { class: 'bn-rl-quote' }, sh.text),
      choices,
      h('h3', { class: 'bn-tl-sub' }, 'What changes'),
      diff,
      sh.claude ? h('p', { class: 'bn-rl-note' }, CLAUDE[sh.claude]) : undefined,
      h('p', { class: 'bn-rl-note' }, 'Codex reads AGENTS.md as it is. You can change or delete the rule later, here or in the file.'),
      sh.notice ? h('p', { class: 'bn-rl-error', role: 'alert' }, sh.notice) : undefined,
      h('div', { class: 'bn-pb-acts' }, yes, no));
    node.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation?.(); closeSheet(); } });
    return [node];
  }

  // --- the rules: one plain sentence each ---------------------------------------------
  function ruleRow(rule, part) {
    const editing = st.editing?.id === rule.id;
    let text;
    if (editing) {
      text = h('input', { type: 'text', class: 'bn-rl-edit', 'aria-label': 'The rule, in plain words (Enter saves, Esc cancels)' });
      text.value = st.editing.text;
      text.addEventListener('input', () => { st.editing.text = text.value; });
      text.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault?.(); const words = text.value.trim(); if (words && words !== rule.text) send('agentView/ruleEdit', { id: rule.id, text: words }); st.editing = undefined; onChange(); }
        if (event.key === 'Escape') { event.preventDefault?.(); event.stopPropagation?.(); st.editing = undefined; onChange(); }
      });
      setTimeout(() => text.focus?.(), 0);
    } else if (trusted()) text = button(rule.text, 'bn-rl-text', () => { st.editing = { id: rule.id, text: rule.text }; st.menu = undefined; onChange(); }, { title: 'Click to change the words' });
    else text = h('p', { class: 'bn-rl-text' }, rule.text);
    const source = rule.by === 'message' && rule.source?.ts
      ? button('From a message to ' + (rule.source.agentName || 'your agent') + ' · ' + day(rule.source.ts), 'bn-rl-src', () => goTo(rule.source.ts), { title: 'That moment in the river' })
      : h('span', { class: 'bn-rl-src plain' }, 'Written by you');
    const acts = trusted() ? [
      button(icon(PIN, 'bn-rl-pin'), 'bn-rl-pinbtn' + (rule.pinned ? ' on' : ''), () => send('agentView/rulePin', { id: rule.id, on: !rule.pinned }),
        { 'aria-pressed': String(!!rule.pinned), 'aria-label': rule.pinned ? 'Unpin' : 'Pin', title: 'Pinned: never offered as the one to remove when the block is full' }),
      button('⋯', 'bn-pb-more', () => { st.menu = st.menu === rule.id ? undefined : rule.id; onChange(); }, { 'aria-haspopup': 'menu', 'aria-expanded': String(st.menu === rule.id), 'aria-label': 'More for this rule' }),
    ] : [];
    const own = partScope(part);
    const moves = [rule.scope !== 'repo' ? { label: 'Move to the whole repo', scope: 'repo' } : undefined,
      own && !sameScope(rule.scope, own) ? { label: 'Move to ' + (view.parts[part].name || partName(part)) + ' (' + folderName(own.folder) + ')', scope: own } : undefined].filter(Boolean);
    const menu = st.menu === rule.id ? h('div', { class: 'bn-pb-menu', role: 'menu', 'aria-label': 'More for this rule' },
      button('Delete', '', () => { st.menu = undefined; send('agentView/ruleDelete', { id: rule.id }); onChange(); }, { role: 'menuitem' }),
      ...moves.map(move => button(move.label, '', () => { st.menu = undefined; send('agentView/ruleMove', { id: rule.id, scope: move.scope }); onChange(); }, { role: 'menuitem' }))) : undefined;
    return h('li', { class: 'bn-rl-rule' + (rule.pinned ? ' pinned' : ''), data: { id: rule.id } },
      h('div', { class: 'bn-rl-body' }, text, source, menu), h('div', { class: 'bn-rl-acts' }, ...acts));
  }
  const list = (rules, part, empty) => (rules.length ? h('ul', { class: 'bn-rl-list' }, rules.map(rule => ruleRow(rule, part))) : h('p', { class: 'bn-tl-muted' }, empty));
  // "+ Add a rule in your own words": a line to write in; Enter adds (the sheet the first time).
  function addRow(scope, label, part) {
    if (!trusted()) return undefined;
    const key = scope === 'repo' ? 'repo' : scope.folder;
    if (st.adding?.key !== key) {
      const add = h('button', { type: 'button', class: 'bn-rl-add' }, icon(PLUS, 'bn-ico'), label);
      add.addEventListener('click', () => { st.adding = { key, text: '' }; onChange(); });
      return add;
    }
    const input = h('input', { type: 'text', class: 'bn-rl-edit', placeholder: 'One plain sentence, e.g. Use date-fns, not moment.js.', 'aria-label': label + ' (Enter adds, Esc cancels)' });
    input.value = st.adding.text;
    input.addEventListener('input', () => { st.adding.text = input.value; });
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault?.(); const words = input.value.trim(); if (words) { st.adding = undefined; add(words, scope, part); onChange(); } }
      if (event.key === 'Escape') { event.preventDefault?.(); event.stopPropagation?.(); st.adding = undefined; onChange(); }
    });
    setTimeout(() => input.focus?.(), 0);
    return h('div', { class: 'bn-rl-adding' }, input);
  }
  const waitOrError = () => (!view ? [h('p', { class: 'bn-tl-muted', role: 'status' }, 'Reading AGENTS.md…')] : view.error ? [h('p', { class: 'bn-rl-error' }, view.error)] : undefined);
  const readOnly = () => (trusted() ? undefined : h('p', { class: 'bn-rl-note' }, 'Restricted Mode: you can read the rules here; Yamori changes nothing in this folder.'));

  // A part (its focus on the map): its rules, then the whole repo's (they apply here too).
  function forPart(spec) {
    if (!asked) request();
    const waiting = waitOrError();
    if (waiting) return waiting;
    const part = spec?.part, info = view.parts?.[part], name = spec?.name || info?.name || partName(part);
    const own = view.rules.filter(rule => rule.scope !== 'repo' && !!info && (info.dirs.some(dir => dir.startsWith(rule.scope.folder)) || (!!info.folder && rule.scope.folder.startsWith(info.folder))));
    const repo = view.rules.filter(rule => rule.scope === 'repo');
    const scope = partScope(part) || 'repo';
    // Nothing here and nothing for the repo: one quiet row, instead of two empty boxes.
    // The fuller sentences stay in the panel for anyone reading it out, off the layout.
    if (!own.length && !repo.length) return [readOnly(), h('div', { class: 'bn-rl-quiet' },
      h('span', { class: 'bn-rl-cap' }, 'Rules'),
      h('span', { class: 'bn-rl-sep', 'aria-hidden': 'true' }, '·'),
      h('span', { class: 'bn-tl-muted' }, 'None yet'),
      addRow(scope, 'Add rule', part),
      h('h3', { class: 'bn-tl-sub bn-rl-quiet-more', 'aria-hidden': 'true' }, 'Whole repo, applies here too'),
      h('p', { class: 'bn-tl-muted bn-rl-quiet-more', 'aria-hidden': 'true' }, 'No rules for ' + name + ' yet.'),
      h('p', { class: 'bn-tl-muted bn-rl-quiet-more', 'aria-hidden': 'true' }, 'No rules for the whole repo yet.'))].filter(Boolean);
    return [readOnly(), list(own, part, 'No rules for ' + name + ' yet.'), addRow(scope, 'Add a rule for ' + name + ', in your own words', part),
      h('h3', { class: 'bn-tl-sub' }, 'Whole repo, applies here too'), list(repo, part, 'No rules for the whole repo yet.')].filter(Boolean);
  }
  // The Rules for agents pill: the whole repo's rules, then each folder's.
  function all() {
    if (!asked) request();
    const close = h('button', { type: 'button', class: 'bn-tl-showall', data: { bins: 'rules' }, title: 'Back to your agents’ logs' }, icon(LEFT, 'bn-ico'), 'Back');
    const head = h('header', { class: 'bn-tl-fhead' }, h('h2', {}, 'Rules for agents'), close);
    const waiting = waitOrError();
    if (waiting) return [head, ...waiting];
    const folders = [...new Set(view.rules.filter(rule => rule.scope !== 'repo').map(rule => rule.scope.folder))];
    const partOfFolder = folder => Object.entries(view.parts || {}).find(([, info]) => info.folder === folder);
    return [head, h('p', { class: 'bn-rl-lead' }, 'In AGENTS.md, at the root of this repo. Each one is a plain sentence your agents read before they start.'), readOnly(),
      h('h3', { class: 'bn-tl-sub' }, 'Whole repo'), list(view.rules.filter(rule => rule.scope === 'repo'), undefined, 'No rules for the whole repo yet. A rule is one plain sentence, such as “Never change prices without asking.”'),
      addRow('repo', 'Add a rule in your own words'),
      ...folders.flatMap(folder => {
        const found = partOfFolder(folder);
        return [h('h3', { class: 'bn-tl-sub' }, 'When working in ' + folderName(folder) + (found ? ' (' + found[1].name + ')' : '')),
          list(view.rules.filter(rule => rule.scope !== 'repo' && rule.scope.folder === folder), found?.[0], '')];
      })].filter(Boolean);
  }
  // The small Undo after a change (at the top of the panel, in its flow; it goes by itself).
  function toastNode() {
    if (!st.toast) return undefined;
    const undo = st.toast.undo ? button('Undo', 'bn-rl-act', () => { send('agentView/ruleUndo', { undo: st.toast.undo }); toast(undefined); onChange(); }) : undefined;
    return h('div', { class: 'bn-rl-toast', role: 'status' }, h('span', {}, st.toast.notice), undo);
  }
  // Settings: which agents read the file.
  function settingsLine() {
    const CLAUDE = { none: 'Here, CLAUDE.md has that line.', add: 'Here, CLAUDE.md does not have that line yet: the first rule you add puts it at its end.', offer: 'There is no CLAUDE.md here, so Claude Code does not read the rules.' };
    return [h('p', { class: 'bn-agents-message' }, 'Codex reads AGENTS.md. Claude Code reads it through the @AGENTS.md line in CLAUDE.md. Codex ignores project files in projects it doesn’t trust.'),
      view?.claude ? h('p', { class: 'bn-agents-message' }, CLAUDE[view.claude]) : undefined].filter(Boolean);
  }

  return {
    request,
    // From the host: the rules as the file has them, and the answer to your last click.
    update(payload) {
      if (payload?.view) view = payload.view;
      const answer = payload?.answer;
      if (answer?.type === 'agentView/rulePreview' && st.sheet) {
        st.sheet.diff = answer.ok ? answer.diff : undefined;
        st.sheet.claude = answer.claude;
        st.sheet.notice = answer.ok && !answer.notice ? undefined : answer.notice;
      } else if (answer?.type === 'agentView/ruleAdd') {
        if (answer.ok) { st.sheet = undefined; toast(answer.notice, answer.undo); }
        else if (answer.needsConfirm && !st.sheet && st.last) openSheet(st.last.text, st.last.scope, st.last.part, st.last.source);
        else if (st.sheet) { st.sheet.notice = answer.notice; if (answer.diff) st.sheet.diff = answer.diff; if (answer.claude) st.sheet.claude = answer.claude; }
        else toast(answer.notice);
      } else if (answer && ['agentView/ruleEdit', 'agentView/ruleDelete', 'agentView/ruleMove', 'agentView/ruleUndo'].includes(answer.type)) toast(answer.notice, answer.ok ? answer.undo : undefined);
      else if (answer && !answer.ok && answer.notice) toast(answer.notice);
      // The host's post: suggestions it no longer offers are gone anyway.
      if (answer?.type === 'agentView/suggestionDismiss') st.gone.clear();
      onChange();
    },
    suggestionLine,
    sheet,
    forPart,
    all,
    toast: toastNode,
    settingsLine,
    get view() { return view; },
    get sheetOpen() { return !!st.sheet; },
  };
}

const RULES_STYLE = `
.st-bins .bn-rl-suggest { grid-column: 2 / -1; display: grid; grid-template-columns: 16px minmax(0, 1fr); gap: 4px 8px; align-items: start; margin-top: 8px; padding: 8px 10px; border-radius: var(--bn-r); background: color-mix(in oklch, var(--av-mint, #6cd294) 7%, transparent); }
.st-bins .bn-rl-shield { width: 14px; height: 14px; margin-top: 2px; fill: none; stroke: var(--av-mint, #6cd294); stroke-width: 2; }
.st-bins .bn-rl-suggest p { margin: 0; font-size: 12.5px; line-height: 1.45; color: var(--bn-muted); }
.st-bins .bn-rl-words { color: var(--bn-ink); }
.st-bins .bn-rl-sacts { grid-column: 2; display: flex; flex-wrap: wrap; gap: 4px 14px; }
.st-bins .bn-rl-act { all: unset; box-sizing: border-box; cursor: pointer; display: inline-flex; align-items: center; min-height: 24px; font-size: 12.5px; font-weight: 600; color: var(--bn-link, var(--bn-ink)); }
.st-bins .bn-rl-act.quiet { font-weight: 400; color: var(--bn-muted); }
.st-bins .bn-rl-act:hover { text-decoration: underline; }
.st-bins :is(.bn-rl-act, .bn-rl-text, .bn-rl-src, .bn-rl-pinbtn, .bn-rl-add):focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; border-radius: 3px; }
.st-bins .bn-rl-sheet { display: flex; flex-direction: column; gap: 10px; }
.st-bins .bn-rl-lead { margin: 0; font-size: 12.5px; line-height: 1.5; color: var(--bn-muted); }
.st-bins .bn-rl-quote { margin: 0; padding: 8px 12px; border-left: 2px solid var(--av-mint, #6cd294); font-size: 14px; color: var(--bn-ink); }
.st-bins .bn-rl-scopes { margin: 0; padding: 0; border: 0; display: flex; flex-direction: column; gap: 6px; }
.st-bins .bn-rl-scopes legend { margin-bottom: 6px; padding: 0; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-rl-scope { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--bn-ink); cursor: pointer; }
.st-bins .bn-rl-diff { margin: 0; padding: 8px 10px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r); background: var(--bn-page); white-space: pre-wrap; overflow-wrap: anywhere; font: 11.5px/1.55 var(--bn-mono); color: var(--bn-muted); }
.st-bins .bn-rl-diff .add { color: var(--bn-add, var(--av-mint, #6cd294)); }
.st-bins .bn-rl-diff .del { color: var(--vscode-gitDecoration-deletedResourceForeground, #f38b8b); }
.st-bins .bn-rl-diff :is(.file, .hunk) { opacity: .75; }
.st-bins .bn-rl-note { margin: 0; font-size: 12px; line-height: 1.45; color: var(--bn-muted); }
.st-bins .bn-rl-error { margin: 0; font-size: 12.5px; line-height: 1.45; color: var(--vscode-errorForeground, #f38b8b); }
.st-bins .bn-rl-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.st-bins .bn-rl-rule { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; padding: 10px 8px 10px 12px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r-lg); background: var(--bn-surface); }
.st-bins .bn-rl-body { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; min-width: 0; }
.st-bins .bn-rl-text { all: unset; margin: 0; font-size: 13.5px; line-height: 1.45; color: var(--bn-ink); overflow-wrap: anywhere; cursor: text; }
.st-bins button.bn-rl-text:hover { text-decoration: underline dotted; text-underline-offset: 3px; }
.st-bins .bn-rl-src { all: unset; box-sizing: border-box; cursor: pointer; display: inline-flex; align-items: center; min-height: 24px; font-size: 12px; color: var(--bn-link, var(--bn-muted)); }
.st-bins .bn-rl-src:hover { text-decoration: underline; }
.st-bins .bn-rl-src.plain { cursor: default; color: var(--bn-muted); text-decoration: none; }
.st-bins .bn-rl-acts { display: flex; align-items: flex-start; gap: 2px; }
.st-bins .bn-rl-pinbtn { all: unset; box-sizing: border-box; cursor: pointer; display: inline-grid; place-items: center; width: 28px; height: 28px; border-radius: 6px; }
.st-bins .bn-rl-pin { width: 13px; height: 13px; fill: none; stroke: var(--bn-muted); stroke-width: 1.8; }
.st-bins .bn-rl-pinbtn.on .bn-rl-pin { fill: var(--av-amber, #ffbd5a); stroke: var(--av-amber, #ffbd5a); }
.st-bins .bn-rl-pinbtn:hover { background: var(--bn-surface-2); }
.st-bins .bn-rl-edit { box-sizing: border-box; width: 100%; padding: 6px 8px; border: 1px solid var(--bn-focus); border-radius: var(--bn-r); background: var(--bn-page); color: var(--bn-ink); font: 13.5px/1.45 var(--vscode-font-family, system-ui, sans-serif); }
.st-bins .bn-rl-add { all: unset; box-sizing: border-box; cursor: pointer; display: flex; align-items: center; gap: 6px; min-height: 24px; padding: 0 7px; border: 1px solid transparent; border-radius: 4px; font-size: 11.5px; color: var(--bn-muted); }
.st-bins .bn-rl-add:hover { color: var(--bn-ink); background: var(--bn-surface-2); border-color: var(--bn-hair); }
.st-bins .bn-rl-quiet { display: flex; align-items: center; gap: 8px; min-height: 24px; }
.st-bins .bn-rl-quiet .bn-rl-cap { font-size: 10.5px; font-weight: 500; letter-spacing: .07em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-rl-quiet .bn-rl-sep { color: var(--bn-faint); }
.st-bins .bn-rl-quiet .bn-tl-muted { margin: 0; font-size: 12px; }
.st-bins .bn-rl-quiet .bn-rl-add { margin-left: auto; }
.st-bins .bn-rl-quiet-more { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.st-bins .bn-tl-sub:has(+ .bn-rl-quiet) { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.st-bins .bn-rl-toast { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; padding: 8px 12px; border: 1px solid var(--bn-border); border-radius: var(--bn-r); background: var(--bn-surface-2); font-size: 12.5px; color: var(--bn-ink); }
`;

module.exports = { createRulesView, RULES_STYLE };
