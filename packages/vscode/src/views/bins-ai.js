'use strict';
// AI & models on the map: the list and the marks a search lights up, the logic marks on parts,
// stages and steps (map/logic, map/logicFor), and the docked cards: what one AI call is told, how one
// ML model is made, and the reader for one project file.
//
// Moved out of bins-view.js as it was: createBinsAi gets what it uses from the map, and the
// page script defines it beside createBinsView (stagesClient), so it uses no other names.
const { markdownNodes } = require('./markdown');
const { yamlNodes, yamlSource } = require('./yaml');
const { BIN_CAPS, binGrid, groupBins } = require('./bins-group');

function createBinsAi({
  aiPanel, announce, assetPanel, canvas, currentBins, data, dockBranch, draw, drawLinks, fileCard,
  fileRows, GRID, h, hasSheet, HEAD, icon, isClass, jumpButton, kidsOf, levelOf, nextSeq, partOf,
  plural, search, send, sharedOf, stagesOf, targetBin, ui, world, processPart
}) {
  // Made after this part of the map: reached through processPart() when called.
  const closeFlow = (...args) => processPart().closeFlow(...args);
  const processNodes = (...args) => processPart().processNodes(...args);
  const backWords = (...args) => processPart().backWords(...args);
  const flowIcon = (...args) => processPart().flowIcon(...args);
  const modelWords = (...args) => processPart().modelWords(...args);
  const lineageEl = (...args) => processPart().lineageEl(...args);
  const tracedEl = (...args) => processPart().tracedEl(...args);
  const fileChip = (...args) => processPart().fileChip(...args);
  const viewport = (...args) => processPart().viewport(...args);
  const classLayout = (...args) => processPart().classLayout(...args);
  const lanesFor = (...args) => processPart().lanesFor(...args);
  const laneLayout = (...args) => processPart().laneLayout(...args);
  // --- AI & models: every place the code asks a model, and every ML model, found as you search.
  // From the code with no AI (map/models): a search that matches them lists them in the popover
  // and lights up the bins that hold them; picking a result, or a part's mark, opens the list.
  // A row opens its card and takes you to its stage; its model, setting and prompt files open.
  let modelsReq = 0, modelsRev;
  function askModels() {
    if (modelsRev !== undefined && modelsRev === data.rev) return;
    modelsRev = data.rev;
    modelsReq = nextSeq();
    // The list held already: only its tag comes back when nothing in it changed.
    send('map/models', { req: modelsReq, ...(data.models?.tag ? { have: data.models.tag } : {}) });
  }
  // --- logic on the map (map/logic, map/logicFor; read from the code, no AI): what each part,
  // stage and step holds (AI calls, ML models, and rules: choices, tables, limits, checks, retries,
  // runs at the same time), counting what its functions call; one function's marks line by line.
  let logicReq = 0, logicRev;
  function askLogic() {
    if (logicRev !== undefined && logicRev === data.rev) return;
    logicRev = data.rev;
    logicReq = nextSeq();
    send('map/logic', { req: logicReq, ...(data.logic?.tag ? { have: data.logic.tag } : {}) });
  }
  const logicForReqs = new Map();
  // One function's marks: asked once per version of the map, then kept.
  function wantLogicFor(file, symbol, line) {
    if (!file || !symbol) return undefined;
    const key = file + '#' + symbol + (line ? '@' + line : '');
    const hit = data.logicFor[key];
    if (hit && (hit.rev === data.rev || hit.asked === data.rev)) return hit.result;
    const req = nextSeq();
    data.logicFor[key] = { ...hit, asked: data.rev };
    logicForReqs.set(req, key);
    send('map/logicFor', { req, file, symbol, ...(line ? { line } : {}) });
    return hit?.result;
  }
  // What a bin holds (map/logic): its own code and what that calls. A group ("3 more steps")
  // holds what its members do, each AI call and model once.
  function logicOf(item) {
    const index = data.logic;
    if (!index || !item) return undefined;
    if (item.kind === 'group' || item.group) {
      const all = (item.members || []).map(logicOf).filter(Boolean);
      if (!all.length) return undefined;
      const aiIds = [...new Set(all.flatMap(one => one.aiIds || []))], mlIds = [...new Set(all.flatMap(one => one.mlIds || []))];
      return { ai: aiIds.length, ml: mlIds.length, rules: all.reduce((sum, one) => sum + (one.rules || 0), 0), aiIds, mlIds, models: [...new Set(all.flatMap(one => one.models || []))].slice(0, 4) };
    }
    if (item.kind === 'job' && item.part) return index.parts?.[item.part];
    if (item.kind === 'stage' && item.part) return index.stages?.[item.part + '/' + item.stage];
    if (item.kind === 'step' && item.file) return index.steps?.[item.file + '#' + item.symbol];
    return undefined;
  }
  // The AI calls and models a scope holds: by what its code reaches (map/logic), else by where
  // they sit on the map.
  function scopeIds(scope) {
    if (!scope || !data.logic) return undefined;
    const counts = scope.step ? data.logic.steps?.[scope.step] : scope.stage ? data.logic.stages?.[scope.part + '/' + scope.stage] : data.logic.parts?.[scope.part];
    return new Set([...(counts?.aiIds || []), ...(counts?.mlIds || [])]);
  }
  const inScope = (entry, scope, ids = scopeIds(scope)) => !scope || (ids ? ids.has(entry.id) : !scope.step && entry.part === scope.part && (!scope.stage || entry.stage === scope.stage));
  // What the search narrows AI calls and models to: its words, or none for words that mean all
  // of them ("ai", "prompt", "models").
  function aiQuery() {
    const q = String(ui.search.q || '').trim();
    const all = AI_WORDS.test(q.toLowerCase());
    return { q, all, words: !q || all ? [] : q.toLowerCase().split(/\s+/).filter(Boolean) };
  }
  const aiWords = entry => [entry.partName, entry.stageName, entry.symbol, entry.does, entry.file, entry.name, entry.framework, entry.lib, entry.base, entry.args, ...(entry.parts || []), ...(entry.models || []).flatMap(model => [model.value, model.key]), ...(entry.prompts || [])].filter(Boolean).join(' ').toLowerCase();
  const aiFits = (entry, words) => words.every(word => aiWords(entry).includes(word));
  // How many AI calls and models a part or a stage holds; while a search shows them, the ones it matches.
  function aiCounts(part, stage, step) {
    const index = data.models;
    if (!index) return { ai: 0, ml: 0 };
    const words = (ui.ai.open || aiSearchActive()) ? aiQuery().words : [];
    const scope = { part, stage, step }, ids = scopeIds(scope);
    const here = entry => inScope(entry, scope, ids) && aiFits(entry, words);
    return { ai: index.ai.filter(here).length, ml: index.ml.filter(here).length };
  }
  // A part's mark, or picking a search result, opens the list. Typing stays in the popover.
  function openAi({ scope, fromSearch = false } = {}) {
    ui.ai.open = true;
    ui.ai.fromSearch = fromSearch;
    ui.ai.scope = scope;
    if (scope) Object.assign(ui.ai, { card: undefined, process: undefined, trail: [] });
    askModels();
    if (ui.flow) closeFlow(false);
    drawAi();
    draw();
    if (!fromSearch) aiPanel.querySelector?.('#bn-ai-heading')?.focus?.({ preventScroll: true });
    announce(fromSearch ? 'AI calls and models that match: listed beside the map' : 'Showing AI calls and models');
  }
  function closeAi({ focus = false } = {}) {
    if (!ui.ai.open) return false;
    // Closed by hand during a search: it stays closed until the search is cleared.
    if (ui.ai.fromSearch && aiQuery().q) ui.ai.closedFor = true;
    // Opened from a card that is still under it: back to that card.
    const back = [ui.ai.process, ...(ui.ai.trail || []).map(one => one.process)].find(one => one?.back)?.back;
    Object.assign(ui.ai, { open: false, fromSearch: false, scope: undefined, entry: undefined, card: undefined, process: undefined, trail: [] });
    drawAi();
    draw();
    if (focus && back) back.focus();
    else if (focus) search.focus?.({ preventScroll: true });
    return true;
  }
  // "rules", "decisions", "logic": the bins whose code makes decisions light up, with how many.
  const RULE_SEARCH = /^(rules?|decisions?|logic|checks?|retry|retries|limits?|thresholds?|deterministic)$/;
  function syncAiSearch() {
    const rulesLit = !!data.logic && RULE_SEARCH.test(String(ui.search.q || '').trim().toLowerCase());
    if (rulesLit !== !!ui.rulesLit) { ui.rulesLit = rulesLit; draw(); }
    // Those words are about rules, not about the AI calls whose prompts happen to say "rules".
    if (rulesLit) { if (ui.ai.open && ui.ai.fromSearch && !ui.ai.card) closeAi(); return; }
    const index = data.models, { q } = aiQuery();
    if (!index) return;
    if (!q) {
      ui.ai.closedFor = undefined;
      if (ui.ai.open && ui.ai.fromSearch && !ui.ai.card) closeAi();
      else { if (ui.ai.open) drawAi(); draw(); }
      return;
    }
    // Matches stay in the search popover. The list beside the map opens when a result is picked.
    if (!ui.ai.open) { draw(); return; }
    if (ui.ai.fromSearch) ui.ai.scope = undefined;
    if (!ui.ai.card) drawAi();
    draw();
  }
  // Texts a chip in the AI panel opens in the reader (a prompt kept in code, a file not made yet).
  const linReads = [];
  // The map's run marks follow the card: on while a call's run is shown, off when it is not.
  let runOnMap = '';
  function drawAi() {
    const runNow = runShown() ? (ui.ai.card || ui.ai.trail?.at(-1)?.card)?.id || '' : '';
    if (runNow !== runOnMap) { runOnMap = runNow; drawLinks(); }
    linReads.length = 0;
    aiPanel.hidden = !ui.ai.open;
    const wrap = aiPanel.parentNode;
    // Opened from a feature's card, it takes the card's place and its width: the map stays as wide as it was.
    const wide = !!(ui.ai.open && ui.ai.process && !ui.ai.process.back && !ui.ai.trail?.some(one => one.process?.back));
    if (wrap?.classList && wrap.classList.contains('bn-pr-wide') !== wide) { wrap.classList.toggle('bn-pr-wide', wide); setTimeout(() => canvas.onFit?.(), 160); }
    dockBranch();
    if (!ui.ai.open) { aiPanel.replaceChildren(); return; }
    const index = data.models;
    const close = h('button', { type: 'button', class: 'bn-btn sm bn-close', data: { bins: 'aiClose' }, 'aria-label': 'Close AI & models', title: 'Close (Esc)' }, '×');
    const { q, words } = aiQuery();
    const shown = index ? [...index.ai, ...index.ml].filter(entry => aiFits(entry, words)) : [];
    const parts = new Set(shown.map(entry => entry.partName)).size;
    const calls = shown.filter(entry => entry.output).length, models = shown.length - calls;
    const head = h('div', { class: 'bn-asset-head' },
      h('div', { class: 'bn-asset-title' }, h('span', { class: 'bn-kicker' }, 'Found in the code'), h('h3', { id: 'bn-ai-heading', tabindex: '-1' }, 'AI & models'),
        h('div', { class: 'bn-muted', role: 'status' }, !index ? 'Reading the code…' : plural(calls, 'AI call') + ' and ' + plural(models, 'model') + (words.length ? ' match “' + q + '”' : '') + ' in ' + plural(parts, 'part') + '.')),
      close);
    // Empty sections are left out (replaceChildren would print them as "undefined").
    if (ui.ai.process) {
      // What was read has come: the keyboard stays on the title it was given, now drawn anew.
      const titled = aiPanel.ownerDocument?.activeElement?.id === 'bn-ai-heading';
      aiPanel.replaceChildren(...processNodes(close).filter(Boolean));
      if (titled) aiPanel.querySelector?.('#bn-ai-heading')?.focus?.({ preventScroll: true });
      return;
    }
    if (ui.ai.card) { aiPanel.replaceChildren(...aiCardNodes(close).filter(Boolean)); return; }
    const list = h('div', { id: 'bn-ai-list', class: 'bn-ai-list' });
    aiPanel.replaceChildren(head, list);
    drawAiList();
  }

  // --- a card: what one AI call is told, or how one model is made (map/aiCall, map/mlModel).
  function openAiCard(kind, id) {
    const req = nextSeq();
    // From a process, Back returns to it.
    if (ui.ai.process) { ui.ai.trail = [...(ui.ai.trail || []), { process: ui.ai.process }].slice(-12); ui.ai.process = undefined; }
    ui.ai.card = { kind, id, req, more: new Set() };
    ui.ai.entry = id;
    send(kind === 'ml' ? 'map/mlModel' : 'map/aiCall', { req, id });
    // The run around it (map/aiRun): asked apart, so the card does not wait for it.
    if (kind === 'ai') { ui.ai.card.runReq = nextSeq(); send('map/aiRun', { req: ui.ai.card.runReq, id }); }
    drawAi();
    aiPanel.querySelector?.('#bn-ai-heading')?.focus?.({ preventScroll: true });
  }
  function closeAiCard() {
    const id = ui.ai.card?.id;
    ui.ai.card = undefined;
    drawAi();
    aiPanel.querySelector?.('#bn-ai-' + id + ' .bn-ai-name')?.focus?.({ preventScroll: true });
  }
  // Text with its slots (⟨name⟩, what is filled in when it is sent) as small marks.
  const slotted = text => String(text).split(/⟨([^⟩]{1,40})⟩/).map((piece, index) => index % 2 ? h('span', { class: 'bn-ai-slot', title: 'Filled in when it is sent' }, piece) : piece).filter(piece => piece !== '');
  // A long text folds after its first lines; "Show all" opens it.
  function foldedText(key, text, lines = 40) {
    const all = String(text).split('\n'), open = ui.ai.card.more.has(key) || all.length <= lines + 4;
    return [h('div', { class: 'bn-ai-text' }, slotted(open ? text : all.slice(0, lines).join('\n'))),
      all.length > lines + 4 ? h('button', { type: 'button', class: 'bn-link bn-ai-more', data: { bins: 'aiMore', key }, 'aria-expanded': String(open) }, open ? 'Show less' : 'Show all ' + all.length + ' lines') : undefined];
  }
  const ROLE_LABEL = { system: 'System', template: 'Template', text: 'Text', file: 'Prompt file' };
  const when = at => { try { return new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); } catch { return at; } };
  const codeLine = item => h('li', { class: 'bn-ai-code' }, jumpButton(item.file, item.line, '', item.file.split('/').pop() + ':' + item.line, { class: 'bn-link', title: item.file + ':' + item.line }), h('code', {}, item.code || ''));
  function aiCardNodes(close) {
    const card = ui.ai.card, result = card.result;
    const back = h('button', { type: 'button', class: 'bn-link bn-ai-back', data: { bins: 'aiBack' } }, backWords());
    if (!result) return [h('div', { class: 'bn-ai-cardbar' }, back, close), h('p', { class: 'bn-muted', role: 'status' }, 'Reading the code…')];
    if (result.missing) return [h('div', { class: 'bn-ai-cardbar' }, back, close), h('p', { class: 'bn-muted', role: 'status' }, 'This is no longer in the code. The list is up to date again.')];
    const it = result.card, keys = it.part ? ['job:' + it.part, ...(it.stage ? ['stage:' + it.stage] : [])] : [];
    const showOnMap = card.run?.stops?.length ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'runShow' }, title: 'Its stage, with every step of the run numbered in the order it runs' }, 'Show the run on the map')
      : keys.length ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'flowGo', path: JSON.stringify(keys) } }, 'Show on the map') : undefined;
    const where = h('div', { class: 'bn-muted bn-ai-where' }, it.partName + (it.stageName ? ' › ' + it.stageName : ' · not on the map') + ' · ', jumpButton(it.file, it.line, '', (it.symbol || it.name || it.file.split('/').pop()), { class: 'bn-link', title: it.file + ':' + it.line }));
    if (card.kind === 'ml') {
      const head = h('div', { class: 'bn-asset-head' }, h('div', { class: 'bn-asset-title' }, h('span', { class: 'bn-kicker' }, 'ML model · ' + it.framework), h('h3', { id: 'bn-ai-heading', tabindex: '-1' }, it.name), where), showOnMap);
      const what = h('p', { class: 'bn-ai-what' }, it.kind === 'class' ? 'A model class' + (it.base ? ' made from ' + it.base : '') + '.' : it.kind === 'loaded' ? 'A model read from a file with ' + it.lib + ', then asked.' : 'Built by ' + (it.lib || it.framework) + (it.args ? ' with ' : '.'), it.kind === 'library' && it.args ? h('code', {}, it.args) : undefined, it.doc ? h('span', { class: 'bn-muted' }, ' ' + it.doc) : undefined);
      const layers = it.layers?.length ? h('section', { class: 'bn-ai-sec' }, h('div', { class: 'bn-kicker' }, 'Made of' + (it.runs ? ' · run by ' + it.runs : '')),
        h('ul', { class: 'bn-ai-layers' }, it.layers.map(layer => h('li', {}, h('b', {}, layer.name), ': ', h('code', {}, layer.type + (layer.args ? '(' + layer.args + ')' : '')), layer.times ? ' ×' + layer.times : '', layer.plain || layer.doc ? h('div', { class: 'bn-muted' }, layer.plain || layer.doc) : undefined))),
        Array.isArray(it.defaults) && it.defaults.length ? h('div', { class: 'bn-muted' }, 'Sizes from the defaults of ' + it.defaults.join(', ') + '; a run can pass others.') : undefined) : it.parts?.length ? h('section', { class: 'bn-ai-sec' }, h('div', { class: 'bn-kicker' }, 'Made of'), h('p', {}, it.parts.join(', '))) : undefined;
      const section = (title, list, extra) => list.length ? h('section', { class: 'bn-ai-sec' }, h('div', { class: 'bn-kicker' }, title), h('ul', { class: 'bn-ai-codes' }, list.map(extra || codeLine))) : undefined;
      return [h('div', { class: 'bn-ai-cardbar' }, back, close), head, what, layers,
        section('Built', it.lines.built),
        section('Weights', it.lines.weights, item => h('li', { class: 'bn-ai-code' }, h('span', { class: 'bn-tag bn-flow-tag' }, item.mode === 'write' ? 'saved' : 'loaded'), ' ', jumpButton(item.file, item.line, '', item.file.split('/').pop() + ':' + item.line, { class: 'bn-link' }), item.file2 ? h('b', {}, ' ' + item.file2) : undefined, h('code', {}, item.code))),
        section('Trained', it.lines.trained, item => h('li', { class: 'bn-ai-code' }, jumpButton(item.file, item.line, '', item.file.split('/').pop() + ':' + item.line, { class: 'bn-link' }), item.data.length ? ' on ' + item.data.join(', ') : '', h('code', {}, item.code))),
        section('Asked', it.lines.used, item => h('li', { class: 'bn-ai-code' }, jumpButton(item.file, item.line, '', item.file.split('/').pop() + ':' + item.line, { class: 'bn-link' }), h('code', {}, item.code), item.next ? h('div', { class: 'bn-muted' }, 'Its answer is used: ', h('code', {}, item.next.code)) : undefined))].filter(Boolean);
    }
    const tag = h('span', { class: 'bn-tag bn-flow-tag' }, it.output === 'image' ? 'AI · picture' : it.json ? 'AI · JSON' : 'AI');
    const whole = data.logic ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'processOpen', id: it.id }, title: 'Everything around this call in the order it runs, as a picture: what starts it, its prompt, its rules, what it writes' }, flowIcon('start', 12), 'See how it works') : undefined;
    const head = h('div', { class: 'bn-asset-head' }, h('div', { class: 'bn-asset-title' }, h('span', { class: 'bn-kicker' }, 'AI call ', tag), h('h3', { id: 'bn-ai-heading', tabindex: '-1' }, it.does || it.symbol), where), h('div', { class: 'bn-pr-actions' }, whole, showOnMap));
    const model = it.models.length ? h('div', { class: 'bn-flow-model' }, it.models.length > 1 ? 'Models: ' : 'Model: ', ...modelWords(it.models, one => one.key || 'written in the code', 'set by '), it.likely ? h('span', { class: 'bn-muted', title: 'Matched by the names of the function and the setting, not read from the code' }, ' · likely') : undefined) : h('div', { class: 'bn-muted bn-flow-model' }, 'Which AI model answers depends on your setup');
    // Every file it is told, at a glance: its instructions', then the ones pasted into its message.
    const fileList = (label, list) => list.length ? [h('span', { class: 'bn-muted' }, label), ...list.flatMap((file, at) => [at ? ' ' : '', fileChip(file)])] : [];
    const filesAtGlance = it.prompts.length || it.inputs.length ? h('div', { class: 'bn-flow-model bn-ai-files' }, ...fileList('Told by ', it.prompts), it.prompts.length && it.inputs.length ? h('span', { class: 'bn-muted' }, ' · ') : undefined, ...fileList('Pasted in ', it.inputs)) : undefined;
    // Sent through a function other AI calls share (each judge through ask_judge): which, and how many.
    const shared = it.shared ? h('div', { class: 'bn-flow-model bn-muted bn-flow-shared' }, 'Sent through ', jumpButton(it.shared.file, it.shared.line, '', it.shared.symbol, { class: 'bn-link', title: it.shared.file + ':' + it.shared.line }), ', which ' + it.shared.count + ' AI calls share; each hands it its own prompt.') : undefined;
    const direct = it.callers.filter(item => item.depth === 1), further = it.callers.filter(item => item.depth === 2);
    // A caller by what it does (the map's words), its name on hover; no words: its name.
    const callerWords = item => item.what ? (item.what.length > 60 ? item.what.slice(0, 59).trimEnd() + '…' : item.what).replace(/[.]$/, '') : item.name;
    const callers = direct.length || it.from.length ? h('section', { class: 'bn-ai-sec' }, h('div', { class: 'bn-kicker' }, 'Who calls it'),
      direct.length ? h('div', {}, 'Called by ', ...direct.flatMap((item, at) => [at ? ', ' : '', jumpButton(item.file, item.line, '', callerWords(item), { class: 'bn-link', title: item.name + ' · ' + item.file + ':' + item.line })]), further.length ? h('span', { class: 'bn-muted' }, ', which ' + (direct.length > 1 ? 'are' : 'is') + ' called by ', ...further.flatMap((item, at) => [at ? ', ' : '', jumpButton(item.file, item.line, '', callerWords(item), { class: 'bn-link', title: item.name + ' · ' + item.file + ':' + item.line })])) : undefined) : undefined,
      it.from.length ? h('div', {}, 'Reached from ', ...it.from.flatMap((item, at) => [at ? '; ' : '', h('b', {}, item.partName), ', which ', jumpButton(item.file, item.line, '', item.say || item.label, { class: 'bn-link', title: (item.say ? item.label + ' · ' : '') + item.file + ':' + item.line })])) : undefined) : undefined;
    const runEl = runSection(card, it);
    // What it is told, piece by piece, in the order sent (system first); by the caller that sends it.
    // In short: the AI CLI's points, each with marks that open the lines it comes from.
    const summaryWords = { asking: 'Writing a short summary with your AI CLI…', failed: 'No summary: your AI CLI did not answer.', untrusted: 'Summaries are written by your AI CLI only in a trusted folder.' };
    const range = line => line.from === line.to ? String(line.from) : line.from + '–' + line.to;
    const summary = it.summary?.length ? h('section', { class: 'bn-ai-sec bn-flow-story bn-ai-summary', 'aria-label': 'In short' }, h('div', { class: 'bn-kicker' }, 'In short ', h('span', { class: 'bn-tag bn-flow-tag' }, 'written by AI')),
      h('ul', { class: 'bn-ai-points' }, it.summary.map(point => h('li', {}, point.text, ' ', ...point.lines.map(line => h('button', { type: 'button', class: 'bn-flow-cite bn-ai-cite', data: { bins: 'aiCite', piece: line.piece }, title: 'Piece ' + (line.piece + 1) + ', lines ' + range(line), 'aria-label': 'Show piece ' + (line.piece + 1) + ', lines ' + range(line) }, (it.pieceList.length > 1 ? (line.piece + 1) + ':' : '') + range(line)))))))
      : summaryWords[card.summaryStatus] ? h('p', { class: 'bn-muted bn-flow-story-wait', role: 'status' }, summaryWords[card.summaryStatus]) : undefined;
    const told = it.pieceList.length ? h('section', { class: 'bn-ai-sec' }, h('div', { class: 'bn-kicker' }, 'What it is told'),
      ...it.pieceList.map((piece, index) => h('div', { id: 'bn-ai-piece-' + index, class: 'bn-ai-piece role-' + piece.role },
        h('div', { class: 'bn-ai-piece-head' }, h('span', { class: 'bn-tag bn-flow-tag' }, ROLE_LABEL[piece.role] || piece.role), ' ', piece.symbol ? h('b', {}, piece.symbol) : undefined, ' ',
          piece.kind === 'file' ? fileChip(piece.file) : jumpButton(piece.file, piece.line, piece.end, piece.file.split('/').pop() + ':' + piece.line + '–' + piece.end, { class: 'bn-link', title: piece.file }),
          piece.via ? h('span', { class: 'bn-muted' }, ' · sent by ' + piece.via) : undefined),
        piece.text ? foldedText('p' + index, piece.text) : h('p', { class: 'bn-muted' }, 'No text in this piece: it is built while it runs.'),
        piece.truncated ? h('div', { class: 'bn-muted' }, 'Cut at 40,000 characters.') : undefined)))
      : h('section', { class: 'bn-ai-sec' }, h('div', { class: 'bn-kicker' }, 'What it is told'), h('p', { class: 'bn-muted' }, 'Yamori found no text for this call in the code: its prompt is built while it runs, or comes from another program.'));
    const pasted = it.inputs.length ? h('section', { class: 'bn-ai-sec' }, h('div', { class: 'bn-kicker' }, 'Files pasted in'), h('div', { class: 'bn-flow-files' }, ...it.inputs.flatMap((file, at) => [at ? ' ' : '', fileChip(file)]))) : undefined;
    // The newest copies its program saved of what it sent (or wrote), each with its date.
    const saved = it.lastPrompts.length ? h('section', { class: 'bn-ai-sec' }, h('div', { class: 'bn-kicker' }, 'Latest saved copy'),
      ...it.lastPrompts.map((copy, index) => h('div', { class: 'bn-ai-saved' },
        h('div', { class: 'bn-ai-piece-head' }, fileChip(copy.file), h('span', { class: 'bn-muted' }, ' · ' + when(copy.at) + (copy.key ? ' · its ' + copy.key + ' field' : '') + ' · ' + (copy.linked ? 'saved by this call’s code' : copy.named ? 'named for this call' : 'saved by ' + it.partName + '; it may come from another of its AI calls') + (copy.copies > 1 ? ' · newest of ' + copy.copies : ''))),
        foldedText('s' + index, copy.text, 20),
        copy.reply ? h('details', { class: 'bn-ai-reply' }, h('summary', {}, 'Its reply'), h('div', { class: 'bn-ai-text' }, copy.reply.text.slice(0, 20000))) : undefined)))
      : it.savedPatterns.length ? h('section', { class: 'bn-ai-sec' }, h('div', { class: 'bn-kicker' }, 'Latest saved copy'), h('p', { class: 'bn-muted' }, 'Its program saves ' + it.savedPatterns.join(', ') + ', but none is in the project yet.')) : undefined;
    const got = it.got || it.lineage?.rows.length ? h('section', { class: 'bn-ai-sec' }, lineageEl(it.lineage, it.models, false, { id: it.id, output: it.output, json: it.json, usedBy: it.usedBy, answer: it.answer }, it.got, 'card:' + it.id)) : it.traced ? h('section', { class: 'bn-ai-sec' }, tracedEl(it.traced, false)) : undefined;
    // Past agent sessions that changed its prompt files (newest first), each opening that session.
    const agentNames = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', cursor: 'Cursor' };
    const past = it.pastSessions?.length ? h('section', { class: 'bn-ai-sec bn-ai-past' }, h('div', { class: 'bn-kicker' }, 'Changed in past sessions'),
      h('ul', { class: 'bn-ai-points' }, it.pastSessions.map(one => h('li', {}, h('button', { type: 'button', class: 'bn-link', data: { bins: 'sessionOpen', id: one.sessionId, agent: one.agent, title: one.title }, title: 'Open this session' },
        when(one.ts) + ' · ' + (agentNames[one.agent] || one.agent) + (one.title ? ': ' + (one.title.length > 70 ? one.title.slice(0, 69).trimEnd() + '…' : one.title) : '')),
        h('span', { class: 'bn-muted' }, ' · ' + one.files.map(file => file.split('/').pop()).join(', ')))))) : undefined;
    return [h('div', { class: 'bn-ai-cardbar' }, back, close), head, model, filesAtGlance, shared, runEl, summary, callers, got, told, pasted, saved, past].filter(Boolean);
  }
  // The rows, by part: AI calls first, then models; the filter and a part or stage narrow them.
  function drawAiList() {
    const list = aiPanel.querySelector?.('#bn-ai-list');
    const index = data.models;
    if (!list || !index) return;
    const { words } = aiQuery();
    const scope = ui.ai.scope;
    const ids = scopeIds(scope);
    const keep = entry => inScope(entry, scope, ids) && aiFits(entry, words);
    const ai = index.ai.filter(keep), ml = index.ml.filter(keep);
    const goKeys = entry => JSON.stringify(entry.part ? ['job:' + entry.part, ...(entry.stage ? ['stage:' + entry.stage] : [])] : []);
    const modelLine = entry => entry.models.length
      ? h('div', { class: 'bn-flow-model' }, ...modelWords(entry.models), entry.likely ? h('span', { class: 'bn-muted', title: 'Matched by the names of the function and the setting, not read from the code' }, ' · likely') : undefined)
      : h('div', { class: 'bn-muted bn-flow-model' }, 'Which AI model answers depends on your setup');
    const aiRow = entry => h('li', { id: 'bn-ai-' + entry.id, class: 'bn-flow-ai bn-ai-row' + (ui.ai.entry === entry.id ? ' on' : '') },
      h('div', { class: 'bn-ai-line' }, h('span', { class: 'bn-tag bn-flow-tag' }, entry.output === 'image' ? 'AI · picture' : entry.json ? 'AI · JSON' : 'AI'), ' ',
        h('button', { type: 'button', class: 'bn-ai-name', data: { bins: 'aiGo', kind: 'ai', id: entry.id, path: goKeys(entry) }, title: 'What it is told, and where it is' }, entry.does || entry.symbol)),
      h('div', { class: 'bn-muted bn-ai-where' }, entry.stageName ? entry.stageName + ' · ' : h('span', { title: 'No step on the map holds this function yet' }, 'Not on the map · '), jumpButton(entry.file, entry.line, '', entry.symbol || entry.file.split('/').pop(), { class: 'bn-link', title: entry.file + ':' + entry.line })),
      modelLine(entry),
      entry.prompts.length ? h('div', { class: 'bn-flow-model' }, 'Told by ', ...entry.prompts.slice(0, 3).flatMap((file, at) => [at ? ', ' : '', fileChip(file)]), entry.prompts.length > 3 ? ' +' + (entry.prompts.length - 3) : '') : entry.pieces ? h('div', { class: 'bn-muted bn-flow-model' }, 'Told by text written in the code') : undefined,
      data.logic ? h('button', { type: 'button', class: 'bn-btn sm bn-fl-how', data: { bins: 'processOpen', id: entry.id }, title: 'The whole process around this call, as a picture' }, flowIcon('start', 12), 'See how it works') : undefined);
    const where = (file, line, label) => jumpButton(file, line, '', label || file.split('/').pop() + ':' + line, { class: 'bn-link', title: file + ':' + line });
    const mlRow = entry => {
      const reads = entry.weights.filter(item => item.mode === 'read'), writes = entry.weights.filter(item => item.mode === 'write');
      const files = list => [...new Set(list.map(item => item.file).filter(Boolean))];
      return h('li', { id: 'bn-ai-' + entry.id, class: 'bn-flow-ai bn-ai-row' + (ui.ai.entry === entry.id ? ' on' : '') },
        h('div', { class: 'bn-ai-line' }, h('span', { class: 'bn-tag bn-flow-tag' }, entry.framework), ' ',
          h('button', { type: 'button', class: 'bn-ai-name', data: { bins: 'aiGo', kind: 'ml', id: entry.id, path: goKeys(entry) }, title: 'How it is made and used' }, entry.name)),
        h('div', { class: 'bn-muted bn-ai-where' }, entry.kind === 'class' ? 'Model class' + (entry.base ? ' (' + entry.base + ')' : '') + ' · ' : entry.kind === 'loaded' ? 'Loaded with ' + entry.lib + ' · ' : (entry.args ? '(' + entry.args.slice(0, 80) + (entry.args.length > 80 ? '…' : '') + ') · ' : ''), where(entry.file, entry.line)),
        entry.parts?.length ? h('div', { class: 'bn-flow-model' }, 'Made of ', entry.parts.join(', ')) : undefined,
        writes.length || reads.length ? h('div', { class: 'bn-flow-model' }, ...(writes.length ? ['Saved to ', files(writes).join(', ') || where(writes[0].at.file, writes[0].at.line)] : []), writes.length && reads.length ? ' · ' : '', ...(reads.length ? ['loaded from ', files(reads).join(', ') || where(reads[0].at.file, reads[0].at.line)] : [])) : undefined,
        entry.trained.length ? h('div', { class: 'bn-flow-model' }, 'Trained in ', ...entry.trained.slice(0, 2).flatMap((item, at) => [at ? ', ' : '', where(item.file, item.line)]), entry.trained[0].data.length ? ' on ' + entry.trained[0].data.slice(0, 3).join(', ') : '') : undefined,
        entry.used.length ? h('div', { class: 'bn-flow-model' }, 'Asked in ', ...entry.used.slice(0, 3).flatMap((item, at) => [at ? ', ' : '', where(item.file, item.line)]), entry.used.length > 3 ? ' +' + (entry.used.length - 3) : '') : undefined);
    };
    const byPart = (entries, row) => {
      const groups = new Map();
      for (const entry of entries) (groups.get(entry.partName) ?? groups.set(entry.partName, { part: entry.part, list: [] }).get(entry.partName)).list.push(entry);
      return [...groups].map(([name, group]) => h('section', { class: 'bn-ai-group' },
        h('h4', { class: 'bn-ai-part' }, group.part ? h('button', { type: 'button', class: 'bn-flow-where', data: { bins: 'flowGo', path: JSON.stringify(['job:' + group.part]) }, title: 'Go to this part' }, h('b', {}, name)) : h('b', {}, name), h('span', { class: 'bn-muted' }, ' ' + group.list.length)),
        h('ul', { class: 'bn-flow-ais' }, group.list.map(row))));
    };
    const scopeChip = scope ? h('div', { class: 'bn-ai-scope' }, h('span', { class: 'bn-muted' }, 'In '), h('b', {}, (partOf(scope.part)?.name || scope.part) + (scope.stage ? ' › ' + (stagesOf(scope.part).find(item => item.stage === scope.stage)?.title || scope.stage) : '') + (scope.step ? ' › ' + (scope.title || scope.step.split('#').pop()) : '')), ' ', h('button', { type: 'button', class: 'bn-link', data: { bins: 'aiScopeClear' } }, 'Show all')) : undefined;
    const empty = !ai.length && !ml.length ? h('p', { class: 'bn-muted', role: 'status' }, words.length || scope ? 'Nothing here matches.' : 'No AI calls or models found in this project’s code.') : undefined;
    list.replaceChildren(...[scopeChip,
      ai.length ? h('div', { class: 'bn-kicker bn-ai-head' }, plural(ai.length, 'AI call')) : undefined, ...(ai.length ? byPart(ai, aiRow) : []),
      ml.length ? h('div', { class: 'bn-kicker bn-ai-head' }, plural(ml.length, 'ML model')) : undefined, ...(ml.length ? byPart(ml, mlRow) : []),
      empty].filter(Boolean));
    if (ui.ai.entry) list.querySelector?.('#bn-ai-' + ui.ai.entry)?.scrollIntoView?.({ block: 'nearest' });
  }
  // A bin's mark: its AI calls and models listed; a step with one goes straight to its card.
  function openAiFor(scope) {
    openAi({ scope });
    const index = data.models, ids = scopeIds(scope);
    const here = index && scope.step && ids ? [...index.ai.map(entry => ['ai', entry]), ...index.ml.map(entry => ['ml', entry])].filter(([, entry]) => ids.has(entry.id)) : [];
    if (here.length === 1) openAiCard(here[0][0], here[0][1].id);
  }
  // While the panel is open, the jobs and stages holding AI calls or models stay out of the
  // groups ("3 more jobs"), as a process's stops do: a row can always take you there.
  function aiKeep(part, stage) { if (!ui.ai?.open || !data.models) return false; const counts = aiCounts(part, stage); return counts.ai + counts.ml > 0; }
  // How many a job, a stage or a group of them ("3 more jobs") holds.
  function countsOf(item) {
    if (!item || !data.models) return { ai: 0, ml: 0 };
    if (item.kind === 'group' || item.group) {
      // Each AI call and model once, when the map says which they are.
      const ids = data.logic ? new Set((item.members || []).flatMap(member => [...(scopeIds(scopeOfItem(member)) || [])])) : undefined;
      if (ids) { const words = (ui.ai.open || aiSearchActive()) ? aiQuery().words : [], here = entry => ids.has(entry.id) && aiFits(entry, words); return { ai: data.models.ai.filter(here).length, ml: data.models.ml.filter(here).length }; }
      return (item.members || []).map(countsOf).reduce((sum, one) => ({ ai: sum.ai + one.ai, ml: sum.ml + one.ml }), { ai: 0, ml: 0 });
    }
    const scope = scopeOfItem(item);
    if (!scope || (scope.step && !data.logic)) return { ai: 0, ml: 0 };
    return aiCounts(scope.part, scope.stage, scope.step);
  }
  const scopeOfItem = item => !item?.part ? undefined : item.kind === 'job' ? { part: item.part } : item.kind === 'stage' ? { part: item.part, stage: item.stage }
    : item.kind === 'step' && item.file ? { part: item.part, stage: item.stage, step: item.file + '#' + item.symbol } : undefined;
  function binItem(key) { return (ui.frame?.frame?.layout?.kids || []).find(kid => kid.item?.key === key)?.item; }
  // A search that matches AI calls or models (the popover holds the rows; the side list stays shut).
  function aiSearchActive() {
    if (ui.ai.card || ui.rulesLit || !data.models) return false;
    const { q, words, all } = aiQuery();
    if (!q) return false;
    if (all) return true;
    return data.models.ai.some(entry => aiFits(entry, words)) || data.models.ml.some(entry => aiFits(entry, words));
  }
  // --- the run around the open AI call (map/aiRun: read from the calls, no model). On the map its boxes
  // carry their numbers in the order they run, the call's own box is ringed and the rest step back;
  // drawLinks draws the way from box to box. The card lists the same steps, each taking you to its box.
  const RUN_ROLE = { start: 'Starts it', way: 'Runs', before: 'Just before', call: 'The AI call', after: 'Then', next: 'Uses its answer' };
  // The card's run, also while its "How it works" is open (the card waits on the way back).
  function runShown() {
    const card = ui.ai.card || (ui.ai.process ? ui.ai.trail?.at(-1)?.card : undefined);
    return ui.ai.open && card?.kind === 'ai' && card.run?.stops?.length ? card.run : undefined;
  }
  // A step's box at the level shown: its part, its stage, or itself.
  function runKey(stop, level = ui.path.at(-1)) {
    if (!level?.part) return 'job:' + stop.part;
    if (level.part !== stop.part) return undefined;
    if (level.kind === 'job' || !level.stage) return 'stage:' + stop.stage;
    return level.stage === stop.stage ? 'step:' + stop.ref : undefined;
  }
  // The box that shows a step at this level: itself, else the box it is folded into (an inner step's).
  function runTarget(stop) {
    const key = runKey(stop);
    if (!key) return undefined;
    let target = targetBin(key);
    if (target || !key.startsWith('step:')) return target;
    const payload = data.steps?.[stop.part], rows = payload?.stages?.[stop.stage] || [], refOf = row => payload.files[row.f] + '#' + row.symbol;
    let row = rows.find(item => refOf(item) === stop.ref);
    for (let guard = 0; row?.parent && !target && guard < 12; guard++) { target = targetBin('step:' + row.parent); row = rows.find(item => refOf(item) === row.parent); }
    return target;
  }
  // 4, 7–9, 11: a box's numbers, runs of them joined.
  function runLabel(list) {
    const out = [];
    for (const n of list) { const last = out.at(-1); if (last && n === last[1] + 1) last[1] = n; else out.push([n, n]); }
    return out.map(([a, b]) => a === b ? String(a) : b === a + 1 ? a + ', ' + b : a + '–' + b).join(', ');
  }
  // The boxes of this level: in run order (a box once per visit) for drawLinks to join, and each with its
  // numbers, which drawLinks puts on its corner (over the box: a box clips what it holds).
  function markRun() {
    for (const node of currentBins()) node.classList.remove('bn-on-run', 'bn-off-run', 'bn-run-call');
    const run = runShown();
    if (!run) return { way: [], boxes: [] };
    const numbers = new Map(), way = [];
    let call;
    run.stops.forEach((stop, index) => {
      const target = runTarget(stop);
      if (!target) return;
      const bin = target.item.key, n = index + 1;
      numbers.set(bin, [...(numbers.get(bin) || []), n]);
      const last = way.at(-1);
      if (last?.bin === bin) last.last = n; else way.push({ bin, first: n, last: n, rect: target.rect });
      if (stop.role === 'call') call = bin;
    });
    if (!numbers.size) return { way: [], boxes: [] };
    for (const node of currentBins()) {
      const list = numbers.get(node.dataset.bin);
      node.classList.remove('bn-ai-has', 'bn-ai-off');
      node.classList.add(list ? 'bn-on-run' : 'bn-off-run');
      if (list && node.dataset.bin === call) node.classList.add('bn-run-call');
    }
    const boxes = [...numbers].map(([bin, list]) => ({ bin, label: runLabel(list), call: bin === call, rect: targetBin(bin)?.rect })).filter(box => box.rect);
    return { way, boxes, key: run.stops.length + '|' + run.stops.find(stop => stop.role === 'call')?.ref + '|' + (ui.path.at(-1)?.key || '') };
  }
  // The card's account of the run: a few sentences by the AI CLI, each with the numbers of its steps
  // (a click shows them on the map), then every step in a fold. Without an account, the steps show open.
  const RUN_STORY_WAIT = { asking: 'Writing how it runs with your AI CLI…', failed: 'Your AI CLI did not answer; the steps are below.', untrusted: 'Written by your AI CLI only in a trusted folder; the steps are below.' };
  function runSection(card, it) {
    const run = card.run;
    if (!run?.stops?.length) return card.runReq && run === undefined ? h('p', { class: 'bn-muted bn-run-wait', role: 'status' }, 'Finding how it runs…') : undefined;
    const callPart = it.part, story = card.runStory;
    const stop = (item, index) => h('li', { class: 'bn-run-stop role-' + item.role },
      h('span', { class: 'bn-run-dot', 'aria-hidden': 'true' }, String(index + 1)),
      h('button', { type: 'button', class: 'bn-run-go', data: { bins: 'runStop', part: item.part, stage: item.stage, ref: item.ref }, title: item.symbol + ' · ' + item.file + ':' + item.line + ' · show it on the map' },
        h('span', { class: 'bn-run-role' }, item.entry ? 'Starts it · ' + item.entry.kind + ' ' + item.entry.name : RUN_ROLE[item.role] || item.role),
        h('span', { class: 'bn-run-what' }, (item.role === 'call' ? it.does || item.what : item.what) || item.symbol),
        h('span', { class: 'bn-run-where' }, [item.part !== callPart ? item.partName + ' › ' + item.stageName : item.stageName,
          item.gives?.length ? 'gives it its ' + item.gives.map(name => name.replace(/[_-]+/g, ' ')).join(', ') : '', item.takes ? 'takes its answer as its ' + item.takes.replace(/[_-]+/g, ' ') : '', item.ai ? 'asks AI too' : ''].filter(Boolean).join(' · '))));
    const told = story?.length ? h('ul', { class: 'bn-ai-points bn-run-story' }, story.map(line => h('li', {}, line.text, ' ',
      h('button', { type: 'button', class: 'bn-flow-cite bn-ai-cite bn-run-cite', data: { bins: 'runCite', steps: line.steps.join(',') }, title: 'Show ' + (line.steps.length > 1 ? 'these steps' : 'this step') + ' on the map', 'aria-label': 'Show steps ' + runLabel(line.steps) + ' on the map' }, runLabel(line.steps)))))
      : RUN_STORY_WAIT[card.runStoryStatus] ? h('p', { class: 'bn-muted bn-flow-story-wait', role: 'status' }, RUN_STORY_WAIT[card.runStoryStatus]) : undefined;
    const steps = [h('ol', { class: 'bn-run-list' }, run.stops.map(stop)),
      run.also?.length ? h('div', { class: 'bn-muted bn-run-also' }, 'Also started by ' + run.also.map(one => one.kind + ' ' + one.name).join(', ')) : undefined];
    return h('section', { class: 'bn-ai-sec bn-run', 'aria-label': 'How it runs' },
      h('div', { class: 'bn-kicker' }, 'How it runs', story?.length ? [' ', h('span', { class: 'bn-tag bn-flow-tag' }, 'written by AI')] : undefined),
      told,
      story?.length ? h('details', { class: 'bn-run-all' }, h('summary', {}, 'Every step, numbered as on the map (' + run.stops.length + ')'), ...steps)
        : [h('div', { class: 'bn-run-hint' }, plural(run.stops.length, 'step') + ', numbered as on the map'), ...steps]);
  }
  // While a search matches, or the panel is open, the bins that hold AI calls or models stand out.
  // A search for rules lights the bins whose code makes decisions instead.
  function markAi() {
    for (const node of currentBins()) node.classList.remove('bn-ai-has', 'bn-ai-off', 'bn-rules-has');
    if (ui.flow) return;
    const rules = !!ui.rulesLit && !ui.ai.open;
    if (!rules && !ui.ai.open && !aiSearchActive()) return;
    if (!rules && !data.models) return;
    const level = ui.path.at(-1);
    if (!rules && !data.logic && level && level.kind !== 'job') return;
    for (const node of currentBins()) {
      const item = binItem(node.dataset.bin || '');
      if (!item || !['job', 'stage', 'group', 'step'].includes(item.kind)) continue;
      if (rules) { node.classList.add((logicOf(item)?.rules || 0) > 0 ? 'bn-rules-has' : 'bn-ai-off'); continue; }
      const counts = countsOf(item);
      node.classList.add(counts.ai + counts.ml ? 'bn-ai-has' : 'bn-ai-off');
    }
  }
  // A bin's mark: how many AI calls and models it holds; a click lists them.
  // With the map's logic (map/logic) it counts what the bin's code calls too, names the models,
  // and says how many rules (choices, tables, limits, checks, retries) its code holds.
  function aiBadge(item) {
    const counts = countsOf(item), logic = logicOf(item), marks = [];
    // A step that only hands the work on (a tool or a command around a step of another stage) has no
    // AI or rules of its own: one quiet mark says where they are, not counts it seems to hold.
    const passed = item.kind === 'step' && item.handsTo && logic?.own && !logic.own.ai && !logic.own.ml;
    if (passed && (logic.ai || logic.ml || logic.rules)) {
      const words = 'No AI of its own: it hands the work to ' + item.handsTo.symbol + (logic.ai ? ', which reaches ' + plural(logic.ai, 'AI call') : '');
      return [h('button', { type: 'button', class: 'bn-badge ai passed', data: { bins: 'handsTo', part: item.handsTo.part, stage: item.handsTo.stage, ref: item.handsTo.ref }, title: words, 'aria-label': words }, '→ ' + (logic.ai ? 'AI ' + logic.ai : logic.ml ? 'ML ' + logic.ml : plural(logic.rules, 'rule')))];
    }
    if (counts.ai || counts.ml) {
      const models = counts.ai && logic?.models?.length ? ' (' + logic.models.join(', ') + ')' : '';
      const words = [counts.ai ? plural(counts.ai, 'AI call') + models : '', counts.ml ? plural(counts.ml, 'model') : ''].filter(Boolean).join(', ') + (logic ? ' in its code or what it calls' : '');
      const scope = scopeOfItem(item);
      // A step's mark shows how it works; a part's or a stage's lists what it holds.
      const how = item.kind === 'step' && item.file && data.logic;
      marks.push(h('button', { type: 'button', class: 'bn-badge ai', data: how ? { bins: 'processOpen', file: item.file, symbol: item.symbol, line: item.lines?.[0] || '' } : scope ? { bins: 'aiFor', part: scope.part, stage: scope.stage || '', step: scope.step || '', name: item.kind === 'step' ? item.title : '' } : { bins: 'aiPanel' },
        title: words + (how ? ': see how it works' : ': list them'), 'aria-label': words + (how ? ': see how it works' : ': list them') },
        [counts.ai ? 'AI ' + counts.ai : '', counts.ml ? 'ML ' + counts.ml : ''].filter(Boolean).join(' · ')));
    }
    const rules = logic?.rules || 0;
    if (rules && (!ui.ai.open || ui.rulesLit)) marks.push(h('span', { class: 'bn-badge rules' + (ui.rulesLit ? ' lit' : ''), title: plural(rules, 'rule') + ' in its code and what it calls: choices, lookup tables, limits, checks, retries, runs at the same time. Found in the code, no AI.' }, icon(processPart().FLOW_ICON.decide, 9), String(rules), h('span', { class: 'bn-badge-word' }, rules === 1 ? ' rule' : ' rules')));
    return marks.length ? marks : undefined;
  }
  // Search: every AI call and model whose words fit, by its plain words, model or prompt.
  const AI_WORDS = /^(ai|llm|llms|prompts?|models?|ml|ai calls?|machine learning|neural|networks?)$/;
  function aiHits(q) {
    const index = data.models, words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!index || !words.length) return [];
    if (AI_WORDS.test(q.trim().toLowerCase())) return [{ kind: 'aiPanel', title: 'Every AI call and model', where: plural(index.ai.length, 'AI call') + ' · ' + plural(index.ml.length, 'model'), keys: [] }];
    const keysOf = entry => entry.part ? ['job:' + entry.part, ...(entry.stage ? ['stage:' + entry.stage] : [])] : [];
    return [...index.ai.filter(entry => aiFits(entry, words)).map(entry => ({ kind: 'ai', title: entry.does || entry.symbol, where: entry.partName + (entry.stageName ? ' › ' + entry.stageName : '') + (entry.models[0] ? ' · ' + entry.models[0].value : ''), keys: keysOf(entry), id: entry.id })),
      ...index.ml.filter(entry => aiFits(entry, words)).map(entry => ({ kind: 'ml', title: entry.name, where: entry.partName + ' · ' + entry.framework, keys: keysOf(entry), id: entry.id }))].slice(0, 8);
  }
  // Markdown with a prompt's own marks: ⟨gaps⟩ filled when it is sent, and <tags> around its parts.
  const PROSE_MARK = /(⟨[^⟩]{1,40}⟩|<\/?[A-Za-z_][\w.-]*(?:\s[^<>\n]{0,60})?>|\{[A-Za-z_]\w{0,30}\})/;
  // A short line ending in a colon ("Layout:", "What it explains:") is a prompt's own heading.
  // While a prompt is drawn: what fills each of its gaps, by the gap's name.
  let proseFills;
  const gapEl = piece => { const name = piece.replace(/^[⟨{]|[⟩}]$/g, ''), fill = proseFills?.[name]; return h('span', { class: 'bn-ai-slot' + (fill ? ' filled' : ''), title: fill ? name + ' ← ' + fill : 'Filled in when it is sent' }, name); };
  const marked = text => text.split(PROSE_MARK).map((piece, index) => (index % 2 ? (piece.startsWith('<') ? h('span', { class: 'bn-md-tag' }, piece) : gapEl(piece)) : piece)).filter(piece => piece !== '');
  // Above a template: each gap it has, and what fills it.
  function fillsEl(prose) {
    const named = [...new Set([...String(prose.text).matchAll(/⟨([^⟩]{1,40})⟩|\{([A-Za-z_]\w{0,30})\}/g)].map(found => found[1] || found[2]))].filter(name => prose.fills[name]);
    if (!named.length) return undefined;
    return h('div', { class: 'bn-lin-fills' }, h('span', { class: 'bn-fl-label' }, 'What fills its gaps'),
      h('ul', {}, named.map(name => h('li', {}, h('span', { class: 'bn-ai-slot filled' }, name), h('span', { class: 'bn-lin-arrow', 'aria-hidden': 'true' }, '←'), h('span', {}, prose.fills[name])))));
  }
  function richH(tag, attrs, ...kids) {
    if (tag === 'p' && kids.length === 1 && typeof kids[0] === 'string' && /^[^.!?\n]{2,60}:$/.test(kids[0].trim())) return h('p', { ...attrs, class: (attrs?.class || '') + ' bn-md-label' }, kids[0]);
    if (tag === 'code' || tag === 'pre') return h(tag, attrs, ...kids);
    return h(tag, attrs, ...kids.flatMap(kid => (typeof kid === 'string' ? marked(kid) : [kid])));
  }
  // --- the reader: one project file in the docked panel. Markdown reads as Markdown; other
  // text shows with line numbers. Opening another file replaces it; Escape closes it.
  function openAsset(file, range) {
    if (!file) return;
    ui.asset = { file, req: nextSeq(), ...(range?.line > 0 ? { range } : {}) };
    send('map/asset', { req: ui.asset.req, file });
    drawAsset();
    assetPanel.querySelector?.('#bn-asset-heading')?.focus?.({ preventScroll: true });
  }
  // A text to read that is not a file of its own: a prompt kept in code (read as the text it makes,
  // its gaps marked), or a file the code reads that the project doesn't have yet.
  function openProse(item) {
    const text = item.kind === 'missing'
      ? '**There is no such file in the project yet.**\n\nThe code reads `' + item.pattern + '`' + (item.via ? ' (through `' + item.via + '`)' : '') + ', so this part of the prompt is empty until someone writes that file.'
      : item.text;
    ui.asset = { file: item.file, req: nextSeq(), prose: { ...item, text }, result: { status: 'found', text } };
    drawAsset();
    assetPanel.querySelector?.('#bn-asset-heading')?.focus?.({ preventScroll: true });
  }
  function closeAsset(focusBack) {
    if (!ui.asset) return false;
    const file = ui.asset.file;
    ui.asset = undefined;
    drawAsset();
    if (focusBack) (fileCard.hidden ? canvas.el : fileCard.querySelector?.('[data-file="' + file + '"]') || canvas.el)?.focus?.({ preventScroll: true });
    return true;
  }
  function drawAsset() {
    const asset = ui.asset;
    assetPanel.hidden = !asset;
    dockBranch();
    if (!asset) { assetPanel.replaceChildren(); return; }
    const result = asset.result, name = asset.file.split('/').pop(), ext = (name.split('.').pop() || '').toLowerCase();
    const close = h('button', { type: 'button', class: 'bn-btn sm bn-close', data: { bins: 'assetClose' }, 'aria-label': 'Close the file', title: 'Close (Esc)' }, '×');
    const prose = asset.prose;
    if (prose) {
      proseFills = prose.fills;
      const where = prose.file.split('/').pop() + ':' + prose.line;
      assetPanel.replaceChildren(
        h('div', { class: 'bn-asset-head' },
          h('div', { class: 'bn-asset-title' }, h('span', { class: 'bn-kicker' }, prose.kind === 'missing' ? 'A file it reads' : 'Prompt written in the code'), h('h3', { id: 'bn-asset-heading', tabindex: '-1' }, prose.title),
            h('div', { class: 'bn-fc-path' }, prose.kind === 'missing' ? prose.pattern : 'In ' + prose.file + (prose.end > prose.line ? ', lines ' + prose.line + '–' + prose.end : ', line ' + prose.line)),
            jumpButton(prose.file, prose.line, prose.end || '', prose.kind === 'missing' ? 'Where it is read · ' + where : 'The code · ' + where, { class: 'bn-link' })),
          h('div', { class: 'bn-actions' }, close)),
        ...(prose.fills ? [fillsEl(prose)] : []),
        h('div', { class: 'bn-md prompt' }, markdownNodes(prose.text, richH)));
      proseFills = undefined;
      return;
    }
    // YAML as a readable page (its comment as an introduction, its entries as cards), or as written.
    const yaml = /^ya?ml$/.test(ext) && result?.status === 'found' && !asset.range;
    const readable = yaml ? yamlNodes(result.text || '', richH, value => markdownNodes(value, richH)) : null;
    const head = h('div', { class: 'bn-asset-head' },
      h('div', { class: 'bn-asset-title' }, h('span', { class: 'bn-kicker' }, asset.range ? 'Part of a file' : 'File'), h('h3', { id: 'bn-asset-heading', tabindex: '-1' }, asset.range?.label || name),
        h('div', { class: 'bn-fc-path' }, asset.range ? 'Lines ' + asset.range.line + '–' + asset.range.end + ' of ' + asset.file : asset.file),
        asset.range ? h('button', { type: 'button', class: 'bn-link', data: { bins: 'assetWhole' } }, 'The whole file') : undefined),
      h('div', { class: 'bn-actions' }, readable ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'assetRaw' }, title: asset.raw ? 'Show it as a readable page' : 'Show the file as it is written' }, asset.raw ? 'Readable' : 'As written') : undefined,
        h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'assetEditor' } }, 'Open in editor'), close));
    const status = h('p', { class: 'bn-muted', role: 'status' }, asset.message || '');
    let body;
    if (!result) body = [h('p', { class: 'bn-muted' }, 'Reading…')];
    else if (result.status === 'binary') body = [h('p', { class: 'bn-muted' }, 'This file is not text. Open it in the editor.')];
    else if (result.status === 'hidden') body = [h('p', { class: 'bn-muted' }, 'Yamori doesn’t show hidden or private files. Use “Open in editor” to read it.')];
    else if (result.status !== 'found') body = [h('p', { class: 'bn-muted' }, 'Yamori couldn’t read this file.')];
    else {
      const all = result.text || '', range = asset.range;
      const text = range ? all.split('\n').slice(range.line - 1, range.end).join('\n') : all;
      body = readable && !asset.raw ? [h('div', { class: 'bn-yaml' }, ...readable)]
        : yaml ? [yamlSource(text, richH)]
        : /^(md|mdx|markdown)$/.test(ext)
        ? [h('div', { class: 'bn-md' }, markdownNodes(text, richH))]
        : [h('div', { class: 'bn-source-code bn-asset-text', tabindex: '0', role: 'region', 'aria-label': 'File text' },
          h('div', { class: 'bn-source-lines' }, text.split('\n').slice(0, 4000).map((line, index) => h('div', { class: 'bn-source-row' }, h('span', { class: 'bn-source-gutter', 'aria-hidden': 'true' }, index + (range?.line || 1)), h('code', {}, line)))))];
      if (result.truncated) body.push(h('p', { class: 'bn-muted' }, 'Showing the first 256 KB. Open it in the editor for the rest.'));
    }
    assetPanel.replaceChildren(head, status, ...body);
  }
  function drawFileCard() {
    const frame = ui.frame?.frame, entry = (frame?.files || []).find(item => item.drag === ui.fileOpen);
    for (const node of currentBins()) node.classList.remove('uses');
    for (const node of world.children ? [...world.children] : []) if (node.classList?.contains('bn-data')) node.classList.toggle('open', !!entry && node.dataset.id === entry.drag);
    if (!entry) { ui.fileOpen = undefined; fileCard.hidden = true; return; }
    const close = h('button', { type: 'button', class: 'bn-fc-x', data: { bins: 'fileClose' }, 'aria-label': 'Close', title: 'Close (Esc)' }, '×');
    const kicker = entry.more ? (entry.side === 'out' ? 'More written files' : 'More read files') : entry.side === 'out' ? (entry.readers.length ? 'Written file · also read' : 'Written file') : 'Read file';
    fileCard.replaceChildren(h('div', { class: 'bn-fc-head' }, h('span', { class: 'bn-kicker' }, kicker), close),
      ...(entry.more ? entry.list.map(item => h('div', { class: 'bn-fc-item' }, fileRows(frame, item))) : fileRows(frame, entry)));
    fileCard.hidden = false;
    const users = new Set(entry.more ? entry.list.flatMap(item => [...item.readers, ...item.writers]) : [...entry.readers, ...entry.writers]);
    for (const node of currentBins()) node.classList.toggle('uses', users.has(node.dataset.bin));
    placeFileCard(entry);
  }
  // Beside the box on screen (it follows pan and zoom), kept inside the canvas.
  function placeFileCard(entry = (ui.frame?.frame?.files || []).find(item => item.drag === ui.fileOpen)) {
    if (!entry || fileCard.hidden) return;
    const view = canvas.view || { k: 1, x: 0, y: 0 }, { w, h: height } = viewport(), r = entry.rect, width = Math.min(340, w - 24);
    const left = r.x * view.k + view.x, right = left + r.w * view.k, top = r.y * view.k + view.y;
    let x = right + 12;
    if (x + width > w - 12) x = left - 12 - width;
    if (x < 12) x = Math.max(12, Math.min(w - width - 12, left));
    fileCard.style.left = Math.round(x) + 'px'; fileCard.style.width = Math.round(width) + 'px';
    fileCard.style.top = Math.round(Math.max(12, Math.min(top, height - 12 - Math.min(height * 0.7, fileCard.offsetHeight || 240)))) + 'px';
  }
  function toggleFileCard(id) { ui.fileOpen = ui.fileOpen === id ? undefined : id; drawFileCard(); drawLinks(); }
  function closeFile() { if (!ui.fileOpen) return false; ui.fileOpen = undefined; drawFileCard(); drawLinks(); return true; }
  // The height a job or stage needs for its cards to stay readable (at least minW x readH)
  // at this width; 0 when it has no such cards.
  function readableHeight(node, width) {
    const level = levelOf(node), options = GRID[level], caps = BIN_CAPS[level] || BIN_CAPS.job;
    if (!node || !options?.readH) return 0;
    const count = groupBins(kidsOf(node), { ...caps, level }).visible.length;
    if (!count) return 0;
    const cols = Math.max(1, Math.min(options.maxCols || 4, count, Math.floor((width - 44 + options.gap) / (options.minW + options.gap))));
    const rows = Math.ceil(count / cols);
    return (HEAD[node.kind] || 74) + 22 + rows * options.readH + (rows - 1) * options.gap + 8;
  }
  function layoutKids(node, R) {
    if (isClass(node)) return classLayout(node, R);
    const level = levelOf(node), kids = kidsOf(node), caps = BIN_CAPS[level] || BIN_CAPS.job;
    const grouped = groupBins(kids, { ...caps, level });
    const pad = node ? 22 : 0, head = node ? HEAD[node.kind] || 74 : 0;
    const inner = { x: R.x + pad, y: R.y + head, w: Math.max(60, R.w - pad * 2), h: Math.max(60, R.h - head - pad) };
    // A stage the plan will change shows the plan's steps beside its own: the sheet on its right.
    let review;
    if (hasSheet(node)) {
      if (inner.w >= 900) {
        const side = Math.min(560, Math.max(360, inner.w * 0.42));
        review = { x: inner.x + inner.w - side, y: inner.y, w: side, h: inner.h };
        inner.w = Math.max(60, inner.w - side - 18);
      } else {
        // Narrow: the steps on top, with the rows they need to stay readable (cards at least
        // 190 wide and 84 tall), the sheet under them with the rest.
        const options = GRID[levelOf(node)] || GRID.stage, count = Math.max(1, grouped.visible.length);
        const cols = Math.max(1, Math.min(options.maxCols || 4, count, Math.floor((inner.w + options.gap) / (190 + options.gap))));
        const rows = Math.ceil(count / cols), need = rows * (options.readH || 84) + (rows - 1) * options.gap + 8;
        const top = Math.max(140, Math.min(Math.max(need, inner.h * 0.42), inner.h - 220));
        review = { x: inner.x, y: inner.y + top + 14, w: inner.w, h: Math.max(160, inner.h - top - 14) };
        inner.h = top;
      }
    }
    const extra = node ? [] : sharedOf();
    const all = [...grouped.visible.map(item => item.group ? { ...item, kind: 'group' } : item), ...extra];
    const options = GRID[level] || GRID.job;
    const lanes = lanesFor(node, all);
    if (lanes) {
      // Places dragged in lanes are kept apart from the grid's: a box moved in one does not land
      // somewhere odd in the other.
      const container = node.key + '|lanes';
      const laid = laneLayout(all, lanes, inner, { ...options, maxCols: level === 'job' ? 3 : options.maxCols || 4 }, container);
      return { level, kids: laid.kids, inner, groups: grouped.groups, container, review, labels: laid.labels, lanes: laid.lanes, edges: laid.edges };
    }
    // A feature's card takes some of the width: the parts get narrower and stay where they are.
    const kept = !node && ui.partsStay?.() ? ui.partCols : undefined;
    const grid = binGrid(all.length, inner.w, inner.h, { maxCols: all.length <= 9 && level !== 'stage' && level !== 'step' ? 3 : 4, ...options, cols: kept });
    if (!node && !kept) ui.partCols = grid.cols;
    const container = node ? node.key : 'system';
    const placed = all.map((item, index) => {
      const cell = grid.cells[index], home = { x: inner.x + cell.x, y: inner.y + cell.y }, saved = ui.layout[container + '>' + item.key];
      const at = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? { x: inner.x + saved.x / 10000 * inner.w, y: inner.y + saved.y / 10000 * inner.h } : home;
      // The first look has every part in view, also one that was dragged past the edge.
      if (!node && at !== home) { at.x = Math.max(inner.x, Math.min(inner.x + inner.w - cell.w, at.x)); at.y = Math.max(inner.y, Math.min(inner.y + inner.h - cell.h, at.y)); }
      return { item, rect: { x: at.x, y: at.y, w: cell.w, h: cell.h }, home, saved: !!saved };
    });
    return { level, kids: placed, inner, groups: grouped.groups, container, review };
  }
  return {
    aiBadge, aiHits, aiKeep, askLogic, askModels, closeAi, closeAiCard, closeAsset, closeFile,
    drawAi, drawAiList, drawAsset, drawFileCard, layoutKids, linReads, logicForReqs, markAi, markRun, openAi,
    openAiCard, openAiFor, openAsset, openProse, placeFileCard, readableHeight, richH, ROLE_LABEL,
    RULE_SEARCH, runKey, runLabel, runShown, runTarget, slotted, syncAiSearch, toggleFileCard, wantLogicFor,
    get logicReq() { return logicReq; }, set logicReq(value) { logicReq = value; },
    get logicRev() { return logicRev; }, set logicRev(value) { logicRev = value; },
    get modelsReq() { return modelsReq; }, set modelsReq(value) { modelsReq = value; },
    get modelsRev() { return modelsRev; }, set modelsRev(value) { modelsRev = value; }
  };
}

module.exports = { createBinsAi };
