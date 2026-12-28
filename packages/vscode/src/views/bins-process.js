'use strict';
// A process on the map: what a search runs along across the parts (map/flow), a whole process from
// what starts it (map/process), How it works as a picture (the prompt's anatomy, where it comes from,
// the flow at a glance), and the lanes a part's stages or a stage's steps run in.
//
// Moved out of bins-view.js as it was: createBinsProcess gets what it uses from the map, and the
// page script defines it beside createBinsView (stagesClient), so it uses no other names.
const { stepSearch } = require('yamori/internal/shared/text');
const { markdownNodes } = require('./markdown');
const { binGrid, fitRect } = require('./bins-group');
const { createRuleWords } = require('./rule-words');

function createBinsProcess({
  ago, aiPanel, announce, callWords, canvas, classParts, closeAi, closeAiCard, closeFile, currentBins, data,
  dockBranch, draw, drawAi, env, filesRoom, flowPanel, goPath, h, hasSheet, icon, isClass, isLeaf,
  jumpButton, layoutKids, linReads, methodsOf, nextSeq, openAi, place, placeFiles, plural,
  readableHeight, readyProcess, richH, ROLE_LABEL, search, send, showProcess, slotted, targetBin, ui
}) {
  // --- a process: what a search runs along, stop by stop across the parts (map/flow). The
  // panel docks like Compare's; on the map the stops get their numbers, the rest steps back,
  // and the lines between the stops light up. Nothing here is written by a model.
  const { checkedWords, guardLine, knownWords, ruleWords, short, split } = createRuleWords();
  const searchWords = stepSearch();
  const matchesWords = (text, words) => !!words?.length && searchWords.matches(text, words);
  const flowChain = flow => flow.hops.filter(hop => hop.role !== 'related').map(hop => hop.role === 'here' && hop.stageName ? hop.partName + ' · ' + hop.stageName : hop.partName).join(' → ');
  const ROLE_WORDS = { start: 'Starts here', 'on the way': 'On the way', here: 'Where it happens', then: 'Then', related: 'Related: reads the same files' };
  async function openFlow(flow, focus) {
    if (!flow) return;
    if (ui.ai.open) { Object.assign(ui.ai, { open: false, fromSearch: false, scope: undefined, entry: undefined, card: undefined }); drawAi(); }
    ui.flow = { flow, ...(focus ? { focus } : {}) };
    askStory();
    closeFile();
    await goPath([]);
    draw();
    drawFlow();
    flowPanel.querySelector?.('#bn-flow-heading')?.focus?.({ preventScroll: true });
    announce('Showing how ' + flow.q + ' runs: ' + flowChain(flow));
  }
  // A search's path gets a short account in plain words from the AI CLI, asked when it opens.
  function askStory() {
    const state = ui.flow;
    if (!state || state.flow.story || state.flow.process) return;
    state.storyReq = nextSeq();
    state.storyStatus = 'asking';
    send('map/flowStory', { req: state.storyReq, q: state.flow.q, ...(state.focus ? { focusPart: state.focus.part, focusStage: state.focus.stage } : {}) });
  }
  function closeFlow(focusBack) {
    if (!ui.flow) return false;
    ui.flow = undefined;
    drawFlow();
    draw();
    if (focusBack) search.focus?.({ preventScroll: true });
    return true;
  }
  const fileChip = file => {
    const name = String(file).split('/').pop();
    return /\{|\*/.test(file) || !String(file).includes('/') ? h('span', { class: 'bn-flow-file', title: file + ' (made while it runs)' }, name)
      : h('button', { type: 'button', class: 'bn-flow-file bn-link', data: { bins: 'assetOpen', file }, title: 'Read ' + file }, name);
  };
  function drawFlow() {
    const state = ui.flow;
    flowPanel.hidden = !state;
    dockBranch();
    if (!state) { flowPanel.replaceChildren(); return; }
    const flow = state.flow;
    const close = h('button', { type: 'button', class: 'bn-btn sm bn-close', data: { bins: 'flowClose' }, 'aria-label': 'Close the process', title: 'Close (Esc)' }, '×');
    const aiCount = flow.ai ? plural(flow.ai, 'AI call') + ' on the way.' : 'no AI calls found on the way.';
    const head = h('div', { class: 'bn-asset-head' },
      h('div', { class: 'bn-asset-title' }, h('span', { class: 'bn-kicker' }, 'Process'), h('h3', { id: 'bn-flow-heading', tabindex: '-1' }, flow.process ? flow.process.name : '“' + flow.q + '”'),
        h('div', { class: 'bn-muted' }, flow.process ? 'Named by AI from the calls the code shows; ' + aiCount : 'Found in the code and config, by the words you typed; ' + aiCount)),
      close);
    // The account: text with its stops' numbers as small marks that take you to the stop.
    const cites = text => String(text).split(/(\[\d+\])/).filter(Boolean).map(piece => {
      const n = /^\[(\d+)\]$/.exec(piece)?.[1], hop = n && flow.hops[Number(n) - 1];
      return hop ? h('button', { type: 'button', class: 'bn-flow-cite', data: { bins: 'flowGo', path: JSON.stringify(['job:' + hop.part, ...(hop.stage ? ['stage:' + hop.stage] : [])]) }, title: hop.partName + (hop.stageName ? ' · ' + hop.stageName : ''), 'aria-label': 'Stop ' + n + ': ' + hop.partName }, n) : piece;
    });
    const storyWords = { asking: 'Writing a short account with your AI CLI…', failed: 'No account: your AI CLI did not answer.', untrusted: 'Accounts are written by your AI CLI only in a trusted folder.' };
    const story = flow.story ? h('section', { class: 'bn-flow-story', 'aria-label': 'In plain words' }, h('div', { class: 'bn-kicker' }, 'In plain words ', h('span', { class: 'bn-tag bn-flow-tag' }, 'written by AI')), h('p', {}, ...cites(flow.story)))
      : storyWords[state.storyStatus] ? h('div', { class: 'bn-muted bn-flow-story-wait', role: 'status' }, storyWords[state.storyStatus]) : undefined;
    // Which AI calls belong to the question: every one where it happens and at related stops;
    // elsewhere only those whose words fit (Desk's own edit assistant is not about pictures).
    const fits = item => matchesWords([item.step, item.symbol, item.note, ...item.prompts, ...item.models.map(model => model.key + ' ' + model.value)].join(' '), flow.words);
    const shown = hop => flow.process || hop.role === 'here' || hop.role === 'related' ? hop.ai : hop.ai.filter(fits);
    const aiRow = (hop, item) => h('li', { class: 'bn-flow-ai' },
      h('div', {}, h('span', { class: 'bn-tag bn-flow-tag' }, item.output === 'image' ? 'AI · picture' : 'AI'), ' ', h('span', { class: 'bn-muted' }, hop.partName + ': '), jumpButton(item.file, item.line, '', item.step, { class: 'bn-link', title: item.file + ':' + item.line })),
      item.models.length ? h('div', { class: 'bn-flow-model' }, ...modelWords(item.models), item.likely ? h('span', { class: 'bn-muted', title: 'Matched by the names of the function and the setting, not read from the code' }, ' · likely') : undefined) : h('div', { class: 'bn-muted bn-flow-model' }, 'Which AI model answers depends on your setup'),
      item.prompts.length ? h('div', { class: 'bn-flow-model' }, 'Prompt ', ...item.prompts.slice(0, 2).flatMap((file, at) => [at ? ', ' : '', fileChip(file)])) : undefined);
    // The AI on this path at a glance: the calls with a model or a prompt first.
    const summary = flow.hops.flatMap(hop => shown(hop).filter(item => item.models.length || item.prompts.length).map(item => ({ hop, item })));
    const glance = summary.length ? h('section', { class: 'bn-flow-glance', 'aria-label': 'AI on this path' }, h('div', { class: 'bn-kicker' }, 'AI on this path'),
      h('ul', { class: 'bn-flow-ais' }, summary.slice(0, 6).map(({ hop, item }) => aiRow(hop, item)))) : undefined;
    const stops = flow.hops.map((hop, index) => {
      const keys = ['job:' + hop.part, ...(hop.stage ? ['stage:' + hop.stage] : [])];
      const hidden = hop.ai.length - shown(hop).length;
      const ai = shown(hop).map(item => h('li', { class: 'bn-flow-ai' },
        h('div', {}, h('span', { class: 'bn-tag bn-flow-tag' }, item.output === 'image' ? 'AI · picture' : 'AI'), ' ', jumpButton(item.file, item.line, '', item.step, { class: 'bn-link', title: item.file + ':' + item.line })),
        item.note ? h('div', { class: 'bn-muted' }, item.note) : undefined,
        item.models.length ? h('div', { class: 'bn-flow-model' }, 'Model: ', ...modelWords(item.models, model => (model.key || 'written') + ' in ' + model.file.split('/').pop()), item.likely ? h('span', { class: 'bn-muted', title: 'Matched by the names of the function and the setting, not read from the code' }, ' · likely') : undefined) : undefined,
        item.prompts.length ? h('div', { class: 'bn-flow-model' }, 'Prompt: ', ...item.prompts.slice(0, 3).flatMap((file, at) => [at ? ', ' : '', fileChip(file)])) : undefined));
      return h('li', { class: 'bn-flow-stop role-' + hop.role.replace(/ /g, '-') },
        h('div', { class: 'bn-flow-num', 'aria-hidden': 'true' }, String(index + 1)),
        h('div', { class: 'bn-flow-body' },
          h('div', { class: 'bn-kicker' }, ROLE_WORDS[hop.role] || hop.role),
          h('button', { type: 'button', class: 'bn-flow-where', data: { bins: 'flowGo', path: JSON.stringify(keys) }, title: 'Go there on the map' }, h('b', {}, hop.partName), hop.stageName ? ' · ' + hop.stageName : ''),
          hop.via ? h('div', { class: 'bn-muted', title: hop.via.label }, 'Reached by: ' + (flow.hops.find(item => item.part === hop.via.from?.part)?.partName || flow.hops[index - 1]?.partName || '') + ' ' + ((data.parts?.wired || []).find(link => link.from === hop.via.from?.part && link.to === hop.part)?.say || hop.via.label + ((alsoMatching => alsoMatching.length ? ' (also ' + alsoMatching.slice(0, 2).join(', ') + ')' : '')(hop.via.names.slice(1).filter(name => matchesWords(name.replace(/[_/-]/g, ' '), flow.words)))))) : undefined,
          hop.shares?.length ? h('div', { class: 'bn-muted' }, 'Reads the same: ', ...hop.shares.slice(0, 3).flatMap((file, at) => [at ? ', ' : '', fileChip(file)])) : undefined,
          ai.length ? h('ul', { class: 'bn-flow-ais' }, ai.slice(0, 6), ai.length > 6 ? h('li', { class: 'bn-muted' }, '+' + (ai.length - 6) + ' more AI calls in this stage') : undefined) : undefined,
          hidden > 0 ? h('div', { class: 'bn-muted' }, plural(hidden, 'other AI call') + ' in this stage, about other things') : undefined,
          hop.reads.length ? h('div', { class: 'bn-flow-files' }, h('span', { class: 'bn-muted' }, 'Reads '), ...hop.reads.slice(0, 6).flatMap((file, at) => [at ? ' ' : '', fileChip(file)])) : undefined,
          hop.writes.length ? h('div', { class: 'bn-flow-files' }, h('span', { class: 'bn-muted' }, 'Writes '), ...hop.writes.slice(0, 6).flatMap((file, at) => [at ? ' ' : '', fileChip(file)])) : undefined));
    });
    const others = flow.alternatives?.length ? h('div', { class: 'bn-flow-alts' }, h('span', { class: 'bn-muted' }, state.req ? 'Finding…' : 'Not this? Also matches: '),
      ...flow.alternatives.flatMap((alt, at) => [at ? ', ' : '', h('button', { type: 'button', class: 'bn-link', data: { bins: 'flowAlt', part: alt.part, stage: alt.stage } }, alt.stageName + ' in ' + alt.partName)])) : undefined;
    flowPanel.replaceChildren(...[head, story, glance, h('div', { class: 'bn-kicker bn-flow-stops-head' }, 'Stop by stop'), h('ol', { class: 'bn-flow-stops' }, stops), others].filter(Boolean));
  }
  // The stops on the map: their number on the bins, the other bins stepping back.
  function markFlow() {
    for (const node of currentBins()) { node.classList.remove('bn-on-path', 'bn-off-path'); node.querySelector?.('.bn-path-n')?.remove?.(); }
    const flow = ui.flow?.flow;
    if (!flow) return;
    const level = ui.path.at(-1), keyOf = hop => !level ? 'job:' + hop.part : level.kind === 'job' && level.part === hop.part && hop.stage ? 'stage:' + hop.stage : undefined;
    // A part with several stops says them all: 4–6, or 2, 5.
    const numbers = new Map();
    flow.hops.forEach((hop, index) => { const key = keyOf(hop), target = key && targetBin(key); if (target) numbers.set(target.item.key, [...(numbers.get(target.item.key) || []), index + 1]); });
    if (!numbers.size) return;
    const label = list => list.length > 1 && list.at(-1) - list[0] === list.length - 1 ? list[0] + '–' + list.at(-1) : list.join(', ');
    for (const node of currentBins()) {
      const list = numbers.get(node.dataset.bin);
      node.classList.add(list ? 'bn-on-path' : 'bn-off-path');
      if (list) node.append(h('span', { class: 'bn-path-n', 'aria-hidden': 'true' }, label(list)));
    }
  }

  // --- a whole process (map/process; read from the code, no AI): what starts it, then each read,
  // rule, AI call with the first lines it is told, ML model, call into more and write, in the order
  // of the code. Calls that lead to an AI call or a model open by themselves; any call opens in
  // place or becomes the start (⤢); Back walks the way you came.
  const backWords = () => { const last = ui.ai.trail?.at(-1); return last?.process ? '← Back to ' + (last.process.result?.process?.symbol || 'the process') : last?.card ? '← Back to the AI call' : ui.ai.process?.back ? '← ' + ui.ai.process.back.label : '← All AI & models'; };
  // back: the card it was opened from ({ label, focus }), still open under it.
  function openProcess(root, back) {
    if (ui.ai.card || ui.ai.process) ui.ai.trail = [...(ui.ai.trail || []), { card: ui.ai.card, process: ui.ai.process }].slice(-12);
    const req = nextSeq();
    ui.ai.card = undefined;
    ui.ai.process = { root, req, open: new Set(), runs: new Set(), ...(back ? { back } : {}) };
    const ahead = readyProcess?.(root);
    send('map/process', { req, ...root });
    // Read before it was pressed: shown now, and once more if the code says something else by then.
    if (ahead) { ui.ai.process.ahead = ahead; showProcess(ahead); }
    if (!ui.ai.open) openAi(); else { drawAi(); draw(); }
    aiPanel.querySelector?.('#bn-ai-heading')?.focus?.({ preventScroll: true });
    announce('Showing the whole process');
  }
  // A step the account points at: the calls holding it open, and it comes into view, lit.
  // One that Flow only counts is shown in All details. `focus`: the keyboard goes with it.
  function showProcessStep(id, focus) {
    const state = ui.ai.process;
    if (!state?.result?.process || !id) return;
    // Every call holding it opens: a lane un-shut, a helper's chip opened.
    const holders = [];
    for (let at = id.indexOf('>', 1); at > 0; at = id.indexOf('>', at + 1)) holders.push(id.slice(0, at));
    const cut = Math.max(id.lastIndexOf('>'), id.lastIndexOf('|'));
    if (id[cut] === '|' && cut > 0) holders.push(id.slice(0, cut));
    for (const holder of holders) { state.shut.delete(holder); state.open.add(holder); }
    state.lit = id;
    drawAi();
    const find = () => [...(aiPanel.querySelectorAll?.('[data-prid]') || [])].find(node => node.dataset?.prid === id);
    let row = find();
    if (!row && ui.ai.view !== 'all') { ui.ai.view = 'all'; drawAi(); row = find(); }
    row?.scrollIntoView?.({ block: 'center' });
    if (focus) row?.querySelector?.('button')?.focus?.({ preventScroll: true });
  }
  // Where a function first appears in the process, by its key.
  function idOfKey(steps, parent, key) {
    for (const step of steps || []) {
      if (step.kind !== 'call') continue;
      const id = stepIdOf(parent, step);
      if (step.key === key) return id;
      const inner = idOfKey(step.steps, id, key);
      if (inner) return inner;
    }
    return undefined;
  }
  function aiBack() {
    const last = ui.ai.trail?.pop();
    if (last) { ui.ai.card = last.card; ui.ai.process = last.process; drawAi(); aiPanel.querySelector?.('#bn-ai-heading')?.focus?.({ preventScroll: true }); return; }
    if (ui.ai.process?.back) { closeAi({ focus: true }); return; }
    if (ui.ai.process) { ui.ai.process = undefined; drawAi(); return; }
    closeAiCard();
  }
  // --- How it works, as a picture: what starts it and the files it uses on top; then each part
  // that asks AI as a lane with its decisions as forks (an outcome that names a prompt file opens
  // it), its AI call as a card with the prompts as pages and the checks and retries on the answer
  // as badges; helpers that only prepare things fold into one row of chips; the files it leaves at
  // the end. A short account by AI heads it. Everything opens what it shows.
  const FLOW_ICON = {
    ai: 'M12 3l1.8 4.7 4.7 1.8-4.7 1.8L12 16l-1.8-4.7-4.7-1.8 4.7-1.8zM19 15l.7 1.8 1.8.7-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7z',
    decide: 'M12 3l9 9-9 9-9-9z',
    check: 'M12 3l7 3v6c0 4.4-3 7.6-7 9-4-1.4-7-4.6-7-9V6zM9 12l2 2 4-4',
    retry: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v6h-6',
    file: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5',
    start: 'M7 4l12 8-12 8z',
    parallel: 'M7 5v14M12 5v14M17 5v14',
    limit: 'M4 15a8 8 0 0 1 16 0M12 15l4-5',
    ml: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
    helper: 'M4 7h16M4 12h10M4 17h7',
    follow: 'M7 17L17 7M9 7h8v8',
    more: 'M6 9l6 6 6-6',
  };
  const flowIcon = (name, size = 16) => icon(FLOW_ICON[name], size);
  const fileBase = file => String(file || '').split('/').pop().replace(/\.[^.]+$/, '').toLowerCase();
  const modelName = value => String(value || '').split('/').pop();
  // Every model a call may ask, by name (four at most, the rest counted), or how many there are.
  const modelNames = models => models.slice(0, 4).map(one => modelName(one.value)).join(', ') + (models.length > 4 ? ' +' + (models.length - 4) + ' more' : '');
  const modelTitle = models => models.map(one => one.value).join(', ');
  const stepIdOf = (parent, step) => (step.kind === 'call' ? parent + '>' + step.key + '@' + step.line : parent + '|' + step.line);
  const clipText = (text, size) => (String(text).length > size ? String(text).slice(0, size - 1) + '…' : String(text));
  // Every prompt file in the process by its name, so a decision's outcome ("intro-notes") opens it.
  function flowPrompts(steps, out = new Map()) {
    for (const step of steps || []) {
      if (step.kind === 'ai') for (const piece of step.prompts) if (piece.kind === 'file') out.set(fileBase(piece.file), piece.file);
      if (step.kind === 'call') flowPrompts(step.steps, out);
    }
    return out;
  }
  // The files it reads and writes anywhere in it, each once, the real ones first.
  function flowFiles(steps, kind, out = new Map()) {
    for (const step of steps || []) {
      if (step.kind === kind) { const key = step.latest?.file || step.pattern; if (!out.has(key)) out.set(key, step); }
      // Every file an AI call is told is used, wherever it is read (a checklist its caller loads).
      if (kind === 'read' && step.kind === 'ai') for (const latest of step.told || []) if (!out.has(latest.file)) out.set(latest.file, { kind: 'read', pattern: latest.file, latest });
      if (step.kind === 'call') flowFiles(step.steps, kind, out);
    }
    return [...out.values()].sort((a, b) => Number(!!b.latest) - Number(!!a.latest));
  }
  function pageEl(piece, aiId) {
    const name = piece.file.split('/').pop(), open = piece.kind === 'file' && !/[{*]/.test(piece.file);
    return h('button', { type: 'button', class: 'bn-fl-page', data: open ? { bins: 'assetOpen', file: piece.file } : { bins: 'logicAi', id: aiId }, title: (open ? 'Read ' : 'See ') + name + ' · ' + plural(piece.lines, 'line') },
      h('span', { class: 'bn-fl-page-role' }, ROLE_LABEL[piece.role] || piece.role),
      h('span', { class: 'bn-fl-page-text' }, piece.first ? slotted(piece.first) : 'Built while it runs'),
      h('span', { class: 'bn-fl-page-name' }, flowIcon('file', 12), h('span', {}, name)));
  }
  function docEl(item) {
    const file = item.latest?.file, name = (file || item.pattern).split('/').pop();
    return h(file ? 'button' : 'span', { ...(file ? { type: 'button', data: { bins: 'assetOpen', file } } : {}), class: 'bn-fl-doc' + (file ? '' : ' faint'), title: file ? 'Read ' + file : item.pattern + ' (named while it runs)' },
      flowIcon('file', 18), h('span', { class: 'bn-fl-doc-name' }, name), h('span', { class: 'bn-fl-doc-when' }, file ? ago(item.latest.at) : 'made while it runs'));
  }
  const lineEl = step => jumpButton(step.file, step.line, step.end || '', String(step.line), { class: 'bn-link bn-fl-line', title: step.file.split('/').pop() + ':' + step.line + ' · open in the editor' });
  const nodeAttrs = (kind, id, state, extra = '') => ({ class: 'bn-fl-node k-' + kind + extra + (state.lit === id ? ' lit' : ''), data: { prid: id } });
  // A rule in a few words: what it decides on, and a check's message as a quote.
  function guardWords(rule) {
    const quoted = /^(.*?):\s*"(.*)"\s*$/.exec(rule.text);
    return quoted ? [h('span', {}, quoted[1]), h('q', { class: 'bn-fl-quote' }, clipText(quoted[2], 90))] : [h('span', {}, clipText(rule.text, 140))];
  }
  function decisionEl(rule, id, state, prompts) {
    const head = rule.cases?.length && rule.text.includes(': ') ? rule.text.slice(0, rule.text.indexOf(': ')) : rule.text;
    const outcome = value => {
      const file = prompts.get(String(value).replace(/["'`]/g, '').toLowerCase().replace(/\.[^.]+$/, ''));
      return file ? h('button', { type: 'button', class: 'bn-fl-chip doc', data: { bins: 'assetOpen', file }, title: 'Read ' + file }, flowIcon('file', 12), file.split('/').pop()) : h('span', { class: 'bn-fl-chip' }, clipText(value, 60));
    };
    return h('li', nodeAttrs('decide', id, state), h('span', { class: 'bn-fl-dot' }, flowIcon('decide')),
      h('div', { class: 'bn-fl-body' }, h('div', { class: 'bn-fl-title' }, clipText(head, 120)),
        rule.cases?.length ? h('div', { class: 'bn-fl-fork' }, rule.cases.map(one => h('div', { class: 'bn-fl-branch' }, h('span', { class: 'bn-fl-when' }, clipText(one.when, 40)), h('span', { class: 'bn-fl-arrow', 'aria-hidden': 'true' }, '→'), outcome(one.outcome)))) : undefined),
      lineEl(rule));
  }
  // A retry in a few words: "Retries to fix an answer that fails a check · up to repair_rounds".
  function retryWords(rule) {
    const found = /up to (.+?) (rounds|times)\b/i.exec(rule.text);
    const raw = found ? found[1].replace(/`/g, '').trim() : '';
    const count = raw && /[^\w\s]/.test(raw) ? raw.split(/[.(]/).filter(Boolean).pop().replace(/[^\w]/g, '') : raw;
    return (/fix|fails? (its|a) check/i.test(rule.text) ? 'Retries to fix an answer that fails a check' : 'Tries again when it fails') + (count ? ' · up to ' + count : '');
  }
  // The models a call asks, with where they are set: those one setting holds share its name
  // (gpt-5.2, grok-4 (PANEL)), four at most, the rest counted.
  function modelWords(models, label = model => model.key || 'in the code', lead = '') {
    const shown = models.slice(0, 4), out = [];
    shown.forEach((model, at) => {
      const next = shown[at + 1], same = next && next.key && next.key === model.key && next.file === model.file;
      out.push(at ? ', ' : '', h('b', {}, model.value));
      if (!same) out.push(' (' + (model.key ? lead : ''), jumpButton(model.file, model.line, '', label(model), { class: 'bn-link', title: 'Set in ' + model.file + ':' + model.line }), ')');
    });
    if (models.length > shown.length) out.push(h('span', { class: 'bn-muted', title: models.slice(4).map(model => model.value).join(', ') }, ' +' + (models.length - shown.length) + ' more'));
    return out;
  }
  // The rule as it is in the code: only All details says it.
  const exactly = rule => (ui.ai.view === 'all' ? rule.text : undefined);
  function aiNodeEl(step, id, state, extras) {
    const outOf = one => ({ id: one.id, output: one.output, json: one.json, usedBy: one.usedBy, answer: one.answer, writes: writesAfter(state.result?.process?.steps, one), retries: extras?.retry, ...(extras?.checks?.length ? { guards: tag => guardEls(extras.checks, id, state, tag) } : {}) });
    const model = step.models[0], asked = state.story?.asks?.[id];
    // With the picture, retries and checks are drawn in its "Out"; the helper it asks through stays here.
    const inPicture = step.got || step.lineage?.rows.length;
    const badges = [...(inPicture ? [] : extras?.retry || []).map(rule => h('span', { class: 'bn-fl-badge retry', title: exactly(rule) }, flowIcon('retry', 13), retryWords(rule))),
      ...(extras?.via || []).map(call => h('button', { type: 'button', class: 'bn-fl-chip fn', data: { bins: 'processRoot', key: call.key }, title: (call.what || state.story?.names?.[call.key] || call.symbol) + ' · ' + callWords(call.counts || {}) + ' · start here' }, 'through ', h('code', {}, call.symbol), call.counts?.rules ? h('span', { class: 'bn-fl-mini rule' }, String(call.counts.rules)) : undefined)),
      ...(inPicture || !extras?.checks?.length ? [] : guardEls(extras.checks, id, state, 'span'))];
    return h('li', nodeAttrs('ai', id, state), h('span', { class: 'bn-fl-dot' }, flowIcon('ai')),
      h('div', { class: 'bn-fl-body bn-fl-ai' },
        h('div', { class: 'bn-fl-ai-head' }, h('span', { class: 'bn-fl-kicker' }, 'Asks AI'), h('b', { class: 'bn-fl-model', title: model ? modelTitle(step.models) : OPEN_MODEL_WHY }, model ? modelNames(step.models) : OPEN_MODEL),
          step.json ? h('span', { class: 'bn-tag bn-flow-tag' }, 'JSON') : undefined, step.output === 'image' ? h('span', { class: 'bn-tag bn-flow-tag' }, 'picture') : undefined,
          model?.key ? (model.file ? jumpButton(model.file, model.line, '', model.key, { class: 'bn-link bn-fl-setting', title: 'The setting that names the model' + (step.likely ? ' (matched by name)' : '') }) : h('span', { class: 'bn-fl-setting' }, model.key)) : undefined),
        asked?.about ? h('p', { class: 'bn-fl-why' }, asked.about, ' ', h('span', { class: 'bn-pr-ai-mark', title: 'Written by your AI CLI from the code', 'aria-label': ', written by AI' }, 'AI')) : step.does ? h('div', { class: 'bn-fl-sub' }, step.does) : undefined,
        step.got || step.lineage?.rows.length ? lineageEl(step.lineage, step.models, true, outOf(step), step.got, step.id)
          : step.traced ? tracedEl(step.traced)
          : step.prompts.length ? h('div', { class: 'bn-fl-pages', 'aria-label': 'What it is told' }, step.prompts.map(piece => pageEl(piece, step.id)))
          : h('div', { class: 'bn-muted' }, 'Its question is put together fresh each time, and no past run saved a copy to show.'),
        step.inputs.length && !step.got && !step.traced && !step.lineage?.rows.length ? h('div', { class: 'bn-fl-pasted' }, h('span', { class: 'bn-fl-label' }, 'Pasted in'), ...step.inputs.map(file => h('button', { type: 'button', class: 'bn-fl-chip doc', data: { bins: 'assetOpen', file }, title: 'Read ' + file }, flowIcon('file', 12), file.split('/').pop()))) : undefined,
        badges.length ? h('div', { class: 'bn-fl-badges', 'aria-label': 'On its answer' }, badges) : undefined,
        h('button', { type: 'button', class: 'bn-link bn-fl-open', data: { bins: 'logicAi', id: step.id } }, 'Open everything it is told')),
      lineEl(step));
  }
  // --- What a call got last run, as a picture (prompt-anatomy.ts): the message it was really sent,
  // read from the copy a run saved, one row per part in the order sent (system, then user). Each row
  // has its size as a bar, the file its text came from and the helper that made it; a row opens that
  // part of the copy. A bar across the top shows where the words go.
  const gotKind = block => (block.kind === 'image' ? 'image' : block.kind === 'tag' ? (block.name ? 'ref' : 'input') : /^[A-Z][A-Z0-9 &/_-]{2,}$/.test(block.heading || '') ? 'task' : 'text');
  const GOT_WORDS = { text: 'Instructions', ref: 'Reference file', input: 'Input', task: 'Task', image: 'Image' };
  const tagWords = tag => String(tag || '').replace(/[_-]+/g, ' ');
  const wordsOf = n => (n >= 10000 ? Math.round(n / 1000) + 'k' : n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n)) + ' words';
  const gotName = block => {
    const kind = gotKind(block);
    if (kind === 'image') return 'Image';
    if (block.kind === 'tag') return block.name ? tagWords(block.tag) + ' · ' + block.name : tagWords(block.tag);
    if (kind === 'task') return block.heading.charAt(0) + block.heading.slice(1).toLowerCase();
    return block.role === 'system' ? 'Instructions' : block.heading || 'Text';
  };
  // A part as it was sent: its open tag, its first lines, its close tag.
  const gotSample = (block, lines = 5) => [...(block.kind === 'tag' ? ['<' + block.tag + (block.name ? ' name="' + block.name + '"' : '') + '>'] : []), ...block.sample.slice(0, lines), ...(block.sample.length > lines || block.words > 80 ? ['…'] : []), ...(block.kind === 'tag' ? ['</' + block.tag + '>'] : [])].join('\n');
  const GOT_ROLES = { system: 'System · how to act', user: 'User · this job', assistant: 'Assistant', prompt: 'Prompt' };
  // --- What a call is sent, traced from the code, for a call no run saved a copy of: the same rows,
  // dashed; the gaps filled while it runs hatched; prompt files a rule picks between marked "one of".
  function tracedEl(traced, inProcess = true) {
    const most = Math.max(1, ...traced.parts.map(part => part.words || 0));
    const row = part => {
      const kind = part.kind === 'gap' ? 'input' : part.kind, open = part.file ? { bins: 'assetOpen', file: part.file, ...(part.line ? { line: part.line, end: part.end || part.line, label: part.label } : {}) } : undefined;
      const name = part.kind === 'gap' ? ['Each input it is given, in ', h('code', {}, slotted(part.label)), '…'] : [part.label];
      return h('li', { class: 'bn-got-row k-' + kind + (part.words ? '' : ' gap') },
        h(open ? 'button' : 'span', { ...(open ? { type: 'button', data: open } : {}), class: 'bn-got-open', style: '--bn-got-w:' + (part.words ? Math.max(2, Math.round(100 * part.words / most)) : 0) + '%',
          title: (part.kind === 'gap' ? 'Filled while it runs' : part.label) + (part.file ? '\n' + part.file + (part.line ? ':' + part.line : '') : '') + (part.sample?.length ? '\n\n' + part.sample.slice(0, 4).join('\n') : '') },
          h('span', { class: 'bn-got-name' }, ...name), part.alt ? h('span', { class: 'bn-got-alt', title: 'A rule picks one of ' + part.alt + ' prompt files while it runs' }, 'one of ' + part.alt) : undefined,
          h('span', { class: 'bn-got-words' }, part.words ? wordsOf(part.words) : 'filled while it runs')),
        part.slots?.length ? h('span', { class: 'bn-got-slots', title: 'Gaps filled while it runs' }, part.slots.slice(0, 5).map(slot => h('span', { class: 'bn-ai-slot' }, slot)), part.slots.length > 5 ? h('span', { class: 'bn-muted' }, '+' + (part.slots.length - 5)) : undefined) : undefined,
        part.by ? h(inProcess ? 'button' : 'span', { ...(inProcess ? { type: 'button', data: { bins: 'processKey', key: part.by.key }, title: 'Show ' + part.by.symbol + ' and what it makes' } : { title: 'Made by ' + part.by.symbol }), class: 'bn-fl-chip fn' }, h('code', {}, part.by.symbol)) : undefined);
    };
    const shown = new Set(traced.parts.map(part => (part.kind === 'gap' ? 'input' : part.kind)));
    return h('section', { class: 'bn-got traced', 'aria-label': 'Traced from code: what it is sent' },
      h('div', { class: 'bn-got-head' }, h('span', { class: 'bn-got-badge traced', title: 'No run saved what this call sent: Yamori traced it from the code. The order and the values are only known when it runs.' }, 'Traced from code'),
        h('span', { class: 'bn-muted' }, 'what the code puts in · no run saved a copy')),
      h('div', { class: 'bn-got-legend', 'aria-hidden': 'true' }, Object.keys(GOT_WORDS).filter(kind => shown.has(kind)).map(kind => h('span', { class: 'k-' + kind }, GOT_WORDS[kind]))),
      h('ol', { class: 'bn-got-rows' }, traced.parts.map(row)));
  }
  // --- Where its prompt comes from (lineage-view.ts; traced through the code, no AI): each part
  // of the prompt, in the order sent, with what its text comes from on the left: a prompt file, a
  // file it reads (with the newest real one), another AI call's answer (opens that call's process),
  // a value its caller hands in, a setting, a helper that builds it, text written in the code.
  // Every chip opens what it names. All of it goes to the model at the bottom.
  const LIN_WORDS = { ai: "Another AI call's answer", prompt: 'Prompt file', file: 'File it reads', caller: 'Handed in by a caller', config: 'Setting', built: 'Built by a helper', constant: 'Fixed value', text: 'Written in the code', image: 'Image', computed: 'Worked out in code' };
  // With nothing to show, why.
  const WHY_WORDS = { default: 'Left empty: no caller hands it in', budget: 'Too many steps to follow', loop: 'Comes back to itself' };
  const LIN_ICON = { ai: 'ai', prompt: 'file', file: 'file', caller: 'follow', config: 'limit', built: 'helper', text: 'helper', image: 'file', computed: 'helper' };
  const linAt = chip => ({ bins: 'jump', file: chip.file, line: chip.line || 1, end: '' });
  // A chip in a few words, for the gaps of a template ("research ← read_notes").
  function chipWords(chip) {
    switch (chip.kind) {
      case 'ai': return 'the answer of ' + chip.symbol;
      case 'prompt': return (chip.files[0] || '').split('/').pop() + (chip.files.length > 1 ? ' (1 of ' + chip.files.length + ')' : '');
      case 'file': return (chip.example?.file || chip.pattern).split('/').pop();
      case 'caller': return 'handed in by ' + chip.symbol + (chip.value ? ' (' + chip.value + ')' : '');
      case 'config': return 'the setting ' + chip.key;
      case 'built': return 'built by ' + chip.symbol;
      case 'constant': return (chip.name ? chip.name + ' = ' : '') + chip.value;
      case 'text': return 'text written in the code';
      case 'image': return 'an image';
      default: return chip.code || '';
    }
  }
  function linChip(chip, inProcess, fills) {
    const base = name => name.split('/').pop();
    const attrs = (data, title) => ({ type: 'button', class: 'bn-fl-chip bn-lin-chip k-' + chip.kind, data, title });
    switch (chip.kind) {
      case 'ai': return h('button', attrs({ bins: 'processRoot', key: chip.key }, "The answer of the AI call in " + chip.symbol + ' · open how it works'), flowIcon('ai', 12), 'answer of ', h('code', {}, chip.symbol));
      case 'prompt': {
        const first = chip.files[0] || '', alt = chip.files.length;
        return h('button', attrs({ bins: 'assetOpen', file: first }, (alt > 1 ? 'A rule picks one of:\n' + chip.files.join('\n') : first) + (chip.field ? '\nIts ' + chip.field + ' part' : '') + (chip.via ? '\nloaded by ' + chip.via : '')),
          flowIcon('file', 12), h('span', { class: 'bn-lin-name' }, base(first)), alt > 1 ? h('span', { class: 'bn-fl-mini' }, '1 of ' + alt) : undefined);
      }
      case 'file': {
        const real = chip.example?.file;
        if (real) return h('button', attrs({ bins: 'assetOpen', file: real }, chip.pattern + (chip.via ? ' · read by ' + chip.via : '') + '\nNewest: ' + real + ' · ' + ago(chip.example.at)),
          flowIcon('file', 12), h('span', { class: 'bn-lin-name' }, base(real)));
        // No such file in the project yet: say so in the reader, not jump to code.
        const at = linReads.push({ kind: 'missing', title: base(chip.pattern).replace(/[{}]/g, ''), pattern: chip.pattern, via: chip.via, file: chip.file, line: chip.line }) - 1;
        return h('button', attrs({ bins: 'linRead', at }, chip.pattern + ' · no such file in the project yet'), flowIcon('file', 12), h('span', { class: 'bn-lin-name' }, base(chip.pattern).replace(/[{}]/g, '')), h('span', { class: 'bn-fl-mini' }, 'none yet'));
      }
      case 'caller': return h('button', attrs({ bins: inProcess ? 'processRoot' : 'jump', key: chip.key, file: chip.file, line: chip.line, end: '' }, chip.symbol + ' hands in ' + chip.param + (chip.value ? ' = ' + chip.value : '') + ' · ' + (inProcess ? 'start from it' : 'open where')), flowIcon('follow', 12), 'from ', h('code', {}, chip.symbol), chip.value ? [h('span', { class: 'bn-muted' }, ': '), h('b', {}, clipText(chip.value, 30))] : undefined);
      case 'config': return h('button', attrs(linAt(chip), 'The setting ' + chip.key + ' · open where it is read'), flowIcon('limit', 12), h('code', {}, chip.key.split('.').slice(-2).join('.')));
      case 'built': return h('button', attrs(chip.key && inProcess ? { bins: 'processRoot', key: chip.key } : chip.file ? linAt(chip) : { bins: 'processRoot', key: chip.key }, chip.symbol + ' builds it · see how'), flowIcon('helper', 12), h('code', {}, chip.symbol));
      case 'text': {
        // Opens as the text it makes, to read; the code is a link from there.
        const at = linReads.push({ kind: 'text', title: clipText((chip.read || chip.text).replace(/\\n|\n/g, ' ').replace(/⟨([^⟩]*)⟩/g, '$1').trim(), 60), text: chip.read || chip.text.replace(/\\n/g, '\n'), file: chip.file, line: chip.line, end: chip.end || chip.line, ...(fills ? { fills } : {}) }) - 1;
        return h('button', attrs({ bins: 'linRead', at }, 'Written in the code · read it'), h('span', { class: 'bn-lin-quote' }, slotted(clipText(chip.text.replace(/\\n|\n/g, ' ⏎ '), 46))));
      }
      case 'image': return h('button', attrs(linAt(chip), 'A picture in the message'), flowIcon('file', 12), 'image');
      case 'computed': return h('button', attrs(linAt(chip), 'Worked out in the code: ' + chip.code + ' · open the line'), h('code', {}, clipText(chip.code, 36)));
      case 'constant': return h('button', attrs(linAt(chip), 'A fixed value written in the code · open the line'), h('code', {}, chip.name ? [h('span', {}, chip.name), h('span', { class: 'bn-muted' }, ' = '), h('b', {}, chip.value)] : h('b', {}, chip.value)));
    }
    return undefined;
  }
  // The model, the part that turns all of it into its answer.
  const OUTPUT_WORDS = { image: 'A picture', text: 'Text' };
  function lineageEl(view, models, inProcess = true, after = {}, got, key) {
    view = view || { rows: [], unresolved: 0 };
    const shown = new Set(view.rows.flatMap(row => row.chips.map(chip => chip.kind)));
    const roles = [];
    for (const row of view.rows) { const last = roles.at(-1); if (last?.role === row.role) last.rows.push(row); else roles.push({ role: row.role, rows: [row] }); }
    const fnChip = (by, words) => [h('span', { class: 'bn-muted' }, words), h(inProcess ? 'button' : 'span', { ...(inProcess ? { type: 'button', data: { bins: 'processRoot', key: by.key }, title: 'See how ' + by.symbol + ' builds it' } : { title: words + ' ' + by.symbol }), class: 'bn-fl-chip fn' }, h('code', {}, by.symbol))];
    const model = models?.[0];
    let unused = 0;
    // A run saved what it sent: the parts as they were sent, with their real sizes; else as traced.
    const recorded = got ? recordedIn(got, key, inProcess, view) : undefined;
    const parts = recorded ? got.blocks.length : view.rows.length;
    return h('section', { class: 'bn-lin' + (got ? ' bn-got' : ''), 'aria-label': (got ? 'Recorded in a run' : 'Traced from code') + ': what goes in, the model, what comes out' },
      got
        ? h('div', { class: 'bn-got-head' }, h('span', { class: 'bn-got-badge recorded', title: 'The exact message, from a copy your program saved: ' + got.file }, 'Recorded in a run'),
          h('span', { class: 'bn-muted' }, 'what it was sent · ' + ago(got.at) + ' · ' + wordsOf(got.words)),
          h('button', { type: 'button', class: 'bn-link bn-got-whole', data: { bins: 'assetOpen', file: got.file }, title: got.file }, 'The whole prompt'))
        : h('div', { class: 'bn-got-head' }, h('span', { class: 'bn-got-badge traced', title: 'Yamori followed each part of what this call is sent back through the code, with no AI. The values are only known when it runs.' }, 'Traced from code'),
          h('span', { class: 'bn-muted' }, 'what goes in, and what comes out')),
      h('div', { class: 'bn-lin-stage in' },
        h('div', { class: 'bn-lin-stage-head' }, h('span', { class: 'bn-lin-step' }, 'In'), h('span', {}, 'What it is sent'), h('span', { class: 'bn-muted' }, plural(parts, 'part') + (got ? ' · ' + wordsOf(got.words) : ''))),
        ...(recorded || [h('div', { class: 'bn-got-legend bn-lin-legend', 'aria-hidden': 'true' }, Object.keys(LIN_WORDS).filter(kind => shown.has(kind)).map(kind => h('span', { class: 'k-' + kind }, LIN_WORDS[kind]))),
        ...roles.map(group => {
          const makers = [...new Map(group.rows.filter(row => row.from).map(row => [row.from.key, row.from])).values()];
          const wrappers = [...new Map(group.rows.filter(row => row.wrap && row.each).map(row => [row.wrap.key, row.wrap])).values()];
          // The gaps in this role's templates ({brief}, ⟨research⟩), each filled by the row of that name.
          const gaps = new Set(group.rows.flatMap(row => row.chips.filter(chip => chip.kind === 'text').flatMap(chip => [...String(chip.read || chip.text).matchAll(/⟨([^⟩]{1,40})⟩|\{([A-Za-z_]\w{0,30})\}/g)].map(found => found[1] || found[2]))));
          const fills = Object.fromEntries(group.rows.filter(row => gaps.has(row.name)).map(row => [row.name, row.chips.length ? row.chips.slice(0, 2).map(chipWords).join(', ') : row.why ? WHY_WORDS[row.why] : 'not followed']));
          // A template filled by name (.format(brief=…, k=…)): a value it is handed that has no gap
          // in the text is never sent.
          const named = group.rows.filter(row => !row.chips.every(chip => chip.kind === 'text') || !row.chips.length);
          const byName = Object.keys(fills).length >= 2 && Object.keys(fills).length * 2 >= named.length;
          if (byName) unused += named.filter(row => !gaps.has(row.name)).length;
          return h('div', { class: 'bn-lin-role' },
            h('div', { class: 'bn-got-role-head' }, h('b', {}, GOT_ROLES[group.role] || group.role),
              makers.length || wrappers.length ? h('span', { class: 'bn-got-by' }, ...makers.flatMap(by => fnChip(by, 'made by')), ...wrappers.flatMap(by => fnChip(by, 'each wrapped by'))) : undefined),
            h('ol', { class: 'bn-lin-rows' }, group.rows.map(row => h('li', { class: 'bn-lin-row' },
              h('div', { class: 'bn-lin-srcs' }, row.chips.length ? row.chips.map(chip => linChip(chip, inProcess, Object.keys(fills).length ? fills : undefined)) : h('span', { class: 'bn-muted bn-lin-why' }, row.why ? WHY_WORDS[row.why] : 'Not followed'), row.more ? h('span', { class: 'bn-muted' }, '+' + row.more) : undefined),
              h('span', { class: 'bn-lin-arrow', 'aria-hidden': 'true' }, '→'),
              // A row that fills a gap of the template shows as that gap.
              gaps.has(row.name)
                ? h('span', { class: 'bn-lin-part gap', title: 'Fills the gap {' + row.name + '} in the text above' }, h('span', { class: 'bn-ai-slot filled' }, row.name))
                : byName && named.includes(row)
                ? h('span', { class: 'bn-lin-part unused', title: 'Handed to the text, but the text has no {' + row.name + '} gap: it is never sent' }, h('s', {}, row.name), h('span', { class: 'bn-muted' }, ' not in the text'))
                : h('span', { class: 'bn-lin-part', title: (row.each ? 'One of several made the same way' : 'A part of what it is sent') + (row.wrap && !row.each ? ' · wrapped by ' + row.wrap.symbol : '') }, tagWords(row.name), row.wrap && !row.each ? h('code', { class: 'bn-muted' }, row.wrap.symbol) : undefined)))));
        })])),
      // Every part flows into the model.
      after.only === 'in' ? undefined : env.s('svg', { class: 'bn-lin-funnel', viewBox: '0 0 100 24', preserveAspectRatio: 'none', 'aria-hidden': 'true', focusable: 'false' },
        ...[8, 29, 50, 71, 92].map(x => env.s('path', { d: 'M' + x + ' 0 C ' + x + ' 12, 50 10, 50 22', fill: 'none', 'vector-effect': 'non-scaling-stroke' }))),
      after.only === 'in' ? undefined : h('div', { class: 'bn-lin-model' },
        h('span', { class: 'bn-lin-model-icon' }, flowIcon('ai', 20)),
        h('div', { class: 'bn-lin-model-text' }, h('span', { class: 'bn-lin-step' }, models?.length > 1 ? 'Models' : 'Model'),
          h('b', { title: model ? modelTitle(models) : OPEN_MODEL_WHY }, model ? modelNames(models) : OPEN_MODEL),
          h('span', { class: 'bn-muted' }, (unused ? 'reads the ' + plural(parts - unused, 'part') + ' in its text' : parts === 1 ? 'reads the part above' : 'reads all ' + plural(parts, 'part') + ' above') + (!got && view.unresolved ? ' · ' + plural(view.unresolved, 'value') + ' not followed' : '')))),
      ...(after.only === 'in' ? [] : [h('div', { class: 'bn-lin-down', 'aria-hidden': 'true' }, '↓'), ...outStage(after)]));
  }
  // The parts a run really sent, as In rows: on the right each part as it was sent, its size a bar
  // (opens its real text); on the left where its text comes from: the file it was taken from and,
  // traced through the code, the part of that name (its builder, files, settings, other calls' answers).
  function recordedIn(got, key, inProcess, view) {
    const shown = new Set(got.blocks.map(gotKind));
    const bar = h('div', { class: 'bn-got-bar', role: 'img', 'aria-label': 'Where its ' + wordsOf(got.words) + ' go' },
      got.blocks.map(block => h('span', { class: 'k-' + gotKind(block), style: 'flex-grow:' + Math.max(block.words, got.words / 300), title: gotName(block) + ' · ' + wordsOf(block.words) })));
    const legend = h('div', { class: 'bn-got-legend', 'aria-hidden': 'true' }, Object.keys(GOT_WORDS).filter(kind => shown.has(kind)).map(kind => h('span', { class: 'k-' + kind }, GOT_WORDS[kind])));
    // The traced part of the same name: <structure> ↔ structure, <skill> ↔ skills, TASK ↔ task.
    const norm = name => String(name || '').toLowerCase().replace(/[\s-]+/g, '_').replace(/s$/, '');
    const traced = view?.rows || [];
    const fromOf = block => {
      const names = block.kind === 'tag' ? [block.tag] : gotKind(block) === 'task' ? ['task'] : block.role === 'system' ? ['system', 'instructions'] : [block.heading, 'instructions'];
      for (const name of names) {
        const found = traced.find(row => row.role === block.role && norm(row.name) === norm(name)) || traced.find(row => norm(row.name) === norm(name));
        if (found) return found;
      }
      return undefined;
    };
    const most = Math.max(1, ...got.blocks.map(block => block.words));
    const row = block => {
      const kind = gotKind(block), name = gotName(block), from = fromOf(block);
      const chips = [
        // Every file its text comes from, in the order they appear in it (judge.md, tests.md, the stage's file).
        ...(block.sources || (block.source ? [block.source] : [])).map(one => h('button', { type: 'button', class: 'bn-fl-chip bn-lin-chip k-file bn-got-src', data: { bins: 'assetOpen', file: one.file }, title: (one.likely ? 'Likely from ' : 'Its text comes from ') + one.file }, flowIcon('file', 12), h('span', { class: 'bn-lin-name' }, one.file.split('/').pop()))),
        ...(() => {
          // Its real sources; else the code that works it out (topic.viewer), not just its wrapper.
          const all = (from?.chips || []).filter(chip => !(block.source && (chip.kind === 'prompt' || chip.kind === 'file')));
          const real = all.filter(chip => chip.kind !== 'text' && chip.kind !== 'computed');
          return (real.length ? real : block.source ? [] : all).slice(0, 3).map(chip => linChip(chip, inProcess));
        })(),
      ];
      return h('li', { class: 'bn-lin-row got k-' + kind },
        h('div', { class: 'bn-lin-srcs' }, chips.length ? chips : h('span', { class: 'bn-muted' }, block.by ? 'made by ' + block.by.symbol : 'written in the code')),
        h('span', { class: 'bn-lin-arrow', 'aria-hidden': 'true' }, '→'),
        h('button', { type: 'button', class: 'bn-got-open', style: '--bn-got-w:' + Math.max(2, Math.round(100 * block.words / most)) + '%', data: { bins: 'assetOpen', file: got.file, line: block.line, end: block.end, label: name }, title: name + ' · ' + wordsOf(block.words) + (block.by ? ' · made by ' + block.by.symbol : '') + '\nRead it as it was sent (lines ' + block.line + '–' + block.end + ')\n\n' + gotSample(block, 4) },
          h('span', { class: 'bn-got-name' }, name), h('span', { class: 'bn-got-words' }, wordsOf(block.words))));
    };
    const makers = blocks => [...blocks.reduce((all, block) => (block.by ? all.set(block.by.key, { ...block.by, n: (all.get(block.by.key)?.n || 0) + 1 }) : all), new Map()).values()];
    const more = ui.gotMore || (ui.gotMore = new Set());
    const roles = got.roles.map(role => {
      const blocks = got.blocks.filter(block => block.role === role.role), id = key + ':' + role.role, open = more.has(id) || blocks.length <= 9;
      const by = makers(blocks);
      return h('div', { class: 'bn-lin-role' }, h('div', { class: 'bn-got-role-head' }, h('b', {}, GOT_ROLES[role.role] || role.role), h('span', { class: 'bn-muted' }, plural(blocks.length, 'part') + ' · ' + wordsOf(role.words)),
          by.length ? h('span', { class: 'bn-got-by' }, h('span', { class: 'bn-muted' }, 'made by'), ...by.map(one => h(inProcess ? 'button' : 'span', { ...(inProcess ? { type: 'button', data: { bins: 'processKey', key: one.key }, title: 'Show ' + one.symbol + ' and what it makes' } : { title: 'Made by ' + one.symbol }), class: 'bn-fl-chip fn' }, h('code', {}, one.symbol), h('span', { class: 'bn-fl-mini made' }, '×' + one.n)))) : undefined),
        h('ol', { class: 'bn-lin-rows bn-got-rows' }, (open ? blocks : blocks.slice(0, 7)).map(row)),
        blocks.length > 9 ? h('button', { type: 'button', class: 'bn-link bn-got-more', data: { bins: 'gotMore', key: id }, 'aria-expanded': String(open) }, open ? 'Fewer' : 'All ' + blocks.length + ' parts') : undefined);
    });
    return [bar, legend, ...roles, got.more ? h('p', { class: 'bn-muted' }, plural(got.more, 'more part') + ' in the file.') : undefined];
  }
  // What comes back: its kind, the checks and retries on it, where it is saved, the AI calls it goes on to.
  // What comes back, in plain words: the answer itself as a card under the model, then where it goes
  // (the AI calls that take it, the files it is saved to), then what happens if it goes wrong.
  const OUT_ICON = { image: 'M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5M15 9.5a1.5 1.5 0 1 0 0-.01', json: 'M8 4c-2 0-3 1-3 3v2c0 1.5-1 2.5-2 3 1 .5 2 1.5 2 3v2c0 2 1 3 3 3M16 4c2 0 3 1 3 3v2c0 1.5 1 2.5 2 3-1 .5-2 1.5-2 3v2c0 2-1 3-3 3', text: FLOW_ICON.helper };
  // The checks on an AI call's answer, no two saying the same: each that has words of its own (the AI CLI's
  // label, its message, its cases) is a line; the small ones are one, "3 limit checks", that opens to say what
  // each looks at, against which number, and where it is.
  function guardGroups(rules, idOf, state) {
    const lines = new Map(), rest = [];
    for (const rule of rules) {
      const told = state?.story?.rules?.[idOf(rule)];
      if (!told?.label && !ruleWords(rule)) { rest.push(rule); continue; }
      const { lead, quote } = told?.label ? { lead: told.label } : guardLine(rule), key = lead + (quote || '');
      if (lines.has(key)) lines.get(key).rules.push(rule); else lines.set(key, { lead, quote, about: told?.label ? told.about : undefined, rules: [rule] });
    }
    // One small check that can be said needs no opening.
    if (rest.length === 1 && checkedWords(rest[0])) { const { lead } = guardLine(rest[0]); lines.set(lead, { lead, rules: rest.splice(0) }); }
    return { lines: [...lines.values()], rest };
  }
  function guardEls(rules, id, state, tag) {
    const parent = id.slice(0, Math.max(0, id.lastIndexOf('|'))), { lines, rest } = guardGroups(rules, rule => stepIdOf(parent, rule), state), open = !!state.guardsOpen?.has(id);
    const hint = (one, exact) => [one.about, exact].filter(Boolean).join('\n\n') || undefined;
    const said = lines.map(one => h(tag, { class: 'bn-fl-badge check', title: hint(one, one.rules.map(exactly).filter(Boolean).join('\n')) }, flowIcon('check', 13), h('span', {}, one.lead, one.quote ? h('q', { class: 'bn-fl-quote' }, one.quote) : undefined, one.rules.length > 1 ? h('span', { class: 'bn-muted' }, ' · in ' + one.rules.length + ' places') : undefined)));
    if (!rest.length) return said;
    const word = (lines.length ? 'more ' : '') + (rest.every(rule => rule.rule === 'limit') ? 'limit check' : 'check'), list = 'bn-guards-' + id.replace(/[^\w-]/g, '_');
    const row = rule => { const seen = checkedWords(rule), known = knownWords(rule), words = seen ? seen.what.charAt(0).toUpperCase() + seen.what.slice(1) + (seen.line ? '; the limit is ' + seen.line : '') + '.' : known.length ? 'Set in the code: ' + known.join(', ') + '.' : 'No plain words for this one yet.'; return h('li', {}, h('span', {}, words), ' ', ui.ai.view === 'all' ? h('code', { class: 'bn-muted' }, clipText(rule.text, 140)) : undefined, ' ', jumpButton(rule.file, rule.line, rule.end || '', 'line ' + rule.line, { class: 'bn-link', title: 'Open it in ' + rule.file })); };
    return [...said, h(tag, { class: 'bn-fl-guards' },
      h('button', { type: 'button', class: 'bn-fl-badge check', data: { bins: 'guardsOpen', id }, 'aria-expanded': String(open), 'aria-controls': open ? list : undefined, title: open ? 'Fold them' : 'What each one looks at' }, flowIcon('check', 13), plural(rest.length, word), flowIcon('more', 11)),
      open ? h('div', { class: 'bn-fl-guard-list', id: list }, h('p', { class: 'bn-muted' }, 'Small safety checks: they stop or trim things before the program goes on.'), h('ul', {}, rest.map(row))) : undefined)];
  }
  // What an AI call is asked for: the AI CLI's words, else what the code names its answer.
  const anAnswer = (name, step) => (name ? (/s$/.test(name) && !/ss$/.test(name) ? name : (/^[aeiou]/i.test(name) ? 'an ' : 'a ') + name) : step.output === 'image' ? 'a picture' : step.json ? 'data it can work with' : 'some text');
  // Which model answers is not in the code when a setting or the caller picks it: said so, nothing guessed.
  const OPEN_MODEL = 'the AI model your setup picks', OPEN_MODEL_WHY = 'The code doesn’t name one model here: which one answers depends on how the program is set up.';
  // A function in plain words: the map's; a comment in the code only until the AI CLI has said it plainly.
  function wordsFor(step, state) {
    const told = state.story?.names?.[step.key];
    return step.what && !(step.doc && told) ? { text: step.what } : told ? { text: told, byAi: true } : undefined;
  }
  function retryPlain(rule) {
    const count = (/· up to (.+)$/.exec(retryWords(rule)) || [])[1];
    return (/fix|fails? (its|a) check/i.test(rule.text) ? 'If the answer fails its check, it asks the model again' : 'If the call fails, it tries again') + (count ? ' (up to ' + count + ')' : '');
  }
  // What an answer is, in plain words (map/answerMeaning), asked once per call by the AI CLI.
  const meaningsAsked = new Map();
  function meaningFor(id) {
    if (!id) return undefined;
    const known = meaningsAsked.get(id);
    if (known) return known.status === 'written' ? known : undefined;
    meaningsAsked.set(id, { status: 'asking' });
    send('map/answerMeaning', { req: nextSeq(), id });
    return undefined;
  }
  function outStage(after) {
    const used = after.usedBy || [];
    const kind = after.output === 'image' ? 'image' : after.json ? 'json' : 'text';
    const what = { image: 'A picture', json: 'JSON', text: 'Text' }[kind];
    // Each destination as a row like In's, read left to right: this answer → where it lands.
    const goes = [
      ...used.map(one => h('li', { class: 'bn-lin-row bn-lin-goes' },
        h('span', { class: 'bn-lin-part gap', title: 'This answer becomes the input “' + tagWords(one.part) + '” of that call' }, h('span', { class: 'bn-ai-slot filled' }, tagWords(one.part))),
        h('span', { class: 'bn-lin-arrow', 'aria-hidden': 'true' }, '→'),
        h('span', { class: 'bn-lin-goes-to' }, h('span', { class: 'bn-muted' }, 'an input of'),
          h('button', { type: 'button', class: 'bn-fl-chip bn-lin-chip k-ai', data: { bins: 'processAi', id: one.id }, title: 'Open how ' + (one.symbol || 'that call') + ' works' }, flowIcon('ai', 12), h('code', {}, one.symbol || 'another AI call'))))),
      ...(after.writes || []).map(item => {
        const file = item.latest?.file, name = (file || item.pattern).split('/').pop();
        return h('li', { class: 'bn-lin-row bn-lin-goes' },
          h('span', { class: 'bn-lin-part' }, 'saved as a file'),
          h('span', { class: 'bn-lin-arrow', 'aria-hidden': 'true' }, '→'),
          h('span', { class: 'bn-lin-goes-to' }, h(file ? 'button' : 'span', { ...(file ? { type: 'button', data: { bins: 'assetOpen', file }, title: 'Read ' + file } : { title: item.pattern + ' (named while it runs)' }), class: 'bn-fl-chip bn-lin-chip k-file' }, flowIcon('file', 12), h('span', { class: 'bn-lin-name' }, name)),
            file ? h('span', { class: 'bn-muted' }, ago(item.latest.at)) : undefined));
      })];
    const wrong = [...(after.retries || []).map(rule => h('li', {}, flowIcon('retry', 13), h('span', {}, retryPlain(rule)))), ...(after.guards?.('li') || [])];
    const answer = after.answer, last = answer?.last;
    // "Text" says little: Markdown when its prompt asks for it.
    const shaped = kind === 'text' && answer?.asked?.some(one => /markdown/i.test(one)) ? 'Markdown text' : what;
    // What it is, in plain words: written by the AI CLI from the code and instructions (asked once),
    // else the name the code gives it and the function's or the prompt's own words.
    const meant = meaningFor(after.id);
    const title = meant?.what || (answer?.name ? 'A ' + answer.name : undefined);
    const cap = text => text.charAt(0).toUpperCase() + text.slice(1);
    return [
      h('div', { class: 'bn-lin-product k-' + kind + (answer || meant ? ' told' : '') },
        h('div', { class: 'bn-lin-product-top' }, h('span', { class: 'bn-lin-product-icon' }, icon(OUT_ICON[kind], 20)),
          h('div', { class: 'bn-lin-model-text' }, h('span', { class: 'bn-lin-step' }, 'Out'), h('b', {}, title ? cap(title) : shaped),
            h('span', { class: 'bn-muted' }, (title ? shaped + (last?.keys?.length ? ' with ' + last.keys.slice(0, 4).join(', ') : '') + ' · ' : '') + 'what the model sends back'))),
        meant ? h('p', { class: 'bn-lin-meaning' }, meant.meaning, h('span', { class: 'bn-pr-ai-mark', title: 'Written by your AI CLI from this call\'s code and instructions, not from an answer it gave', 'aria-label': ', written by AI' }, 'AI'))
          : answer?.about ? h('p', { class: 'bn-lin-meaning' }, answer.about.text, h('span', { class: 'bn-muted bn-lin-from' }, answer.about.from === 'doc' ? ' · its docstring' : ' · its prompt'))
          : undefined,
        meaningsAsked.get(after.id)?.status === 'asking' && !meant ? h('p', { class: 'bn-muted bn-lin-meaning' }, 'Explaining it with your AI CLI…') : undefined,
        // What its prompt asks it to send back, in the prompt's own words.
        answer?.asked?.length ? h('div', { class: 'bn-lin-asked' }, h('span', { class: 'bn-fl-label' }, 'Its prompt asks for'), ...answer.asked.map(one => h('q', { class: 'bn-fl-quote' }, slotted(one)))) : undefined,
        // The last real answer a run saved: its first lines; the whole of it a click away.
        last ? h('button', { type: 'button', class: 'bn-lin-last', data: { bins: 'assetOpen', file: last.file }, title: 'Read the whole answer: ' + last.file },
          h('span', { class: 'bn-fl-label' }, 'Its last answer · ' + ago(last.at) + ' · ' + wordsOf(last.words)),
          h('div', { class: 'bn-md bn-lin-last-text' }, markdownNodes(last.sample.join('\n'), richH)),
          h('span', { class: 'bn-link' }, 'Read the whole answer')) : undefined),
      h('div', { class: 'bn-lin-down out', 'aria-hidden': 'true' }, '↓'),
      h('div', { class: 'bn-lin-stage out' },
        h('div', { class: 'bn-lin-stage-head' }, h('span', {}, 'Where it goes'),
          h('span', { class: 'bn-muted bn-lin-head-note' }, used.length ? 'it becomes part of what ' + plural(used.length, 'other AI call') + ' ' + (used.length > 1 ? 'are' : 'is') + ' sent' : writesWord(after))),
        h('ul', { class: 'bn-lin-rows bn-lin-goes-list' }, goes.length ? goes : h('li', { class: 'bn-lin-goes' }, h('span', { class: 'bn-muted' }, 'Back to the code that asked for it; no other AI call is sent it'))),
        wrong.length ? h('div', { class: 'bn-lin-wrong' }, h('span', { class: 'bn-fl-label' }, 'If it goes wrong'), h('ul', {}, wrong)) : undefined)];
  }
  const writesWord = after => (after.writes?.length ? 'it is saved to a file' : '');
  // The files written after an AI call and before the next one, anywhere later in the process
  // (an image saved by the function that asked for it, one step up).
  function writesAfter(steps, target) {
    const flat = [];
    const walk = list => { for (const step of list || []) { flat.push(step); if (step.kind === 'call') walk(step.steps); } };
    walk(steps);
    const from = flat.indexOf(target);
    if (from < 0) return [];
    const out = new Map();
    for (const step of flat.slice(from + 1)) {
      if (step.kind === 'ai') break;
      if (step.kind === 'write') { const key = step.latest?.file || step.pattern; if (!out.has(key)) out.set(key, step); }
    }
    return [...out.values()].slice(0, 4);
  }
  // The parts a helper made in the last runs of this process's AI calls.
  function madeBy(key, steps, out = []) {
    for (const step of steps || []) {
      if (step.kind === 'ai' && step.got) for (const block of step.got.blocks) if (block.by?.key === key && !out.some(one => gotName(one.block) === gotName(block))) out.push({ file: step.got.file, block });
      if (step.kind === 'call') madeBy(key, step.steps, out);
    }
    return out;
  }
  // What a helper makes: its template, the gaps it fills marked; beside it, one it made last run.
  function makesEl(step, made) {
    const example = made[0];
    return h('div', { class: 'bn-makes' },
      h('div', { class: 'bn-makes-col' }, h('span', { class: 'bn-fl-kicker' }, 'Makes'), h('div', { class: 'bn-makes-page' }, slotted(step.makes))),
      example ? h('div', { class: 'bn-makes-col' }, h('span', { class: 'bn-fl-kicker' }, made.length > 1 ? 'Last run · 1 of ' + made.length + ' it made' : 'Last run'),
        h('button', { type: 'button', class: 'bn-makes-page real', data: { bins: 'assetOpen', file: example.file, line: example.block.line, end: example.block.end, label: gotName(example.block) }, title: 'Read it as it was sent' }, gotSample(example.block, 4)),
        made.length > 1 ? h('div', { class: 'bn-fl-chips' }, made.slice(1, 12).map(one => h('button', { type: 'button', class: 'bn-fl-chip', data: { bins: 'assetOpen', file: one.file, line: one.block.line, end: one.block.end, label: gotName(one.block) }, title: wordsOf(one.block.words) }, one.block.name || tagWords(one.block.tag) || gotName(one.block))), made.length > 12 ? h('span', { class: 'bn-muted' }, '+' + (made.length - 12)) : undefined) : undefined) : undefined);
  }
  // Calls that only prepare things: one row of chips; a chip opens what it does in place.
  function helpersEl(list, state, depth) {
    const open = list.filter(one => state.open.has(one.id));
    return h('li', { class: 'bn-fl-node k-helpers' }, h('span', { class: 'bn-fl-dot' }, flowIcon('helper')),
      h('div', { class: 'bn-fl-body' },
        h('div', { class: 'bn-fl-chips' }, h('span', { class: 'bn-fl-label' }, list.length > 1 ? 'Prepares with' : 'Then'), ...list.map(({ step, id }) => {
          const words = wordsFor(step, state)?.text;
          const made = step.makes ? madeBy(step.key, state.result?.process?.steps).length : 0;
          return h('button', { type: 'button', class: 'bn-fl-chip fn' + (state.open.has(id) ? ' on' : '') + (state.lit === id ? ' lit' : ''), data: { bins: 'processToggle', id, prid: id }, 'aria-expanded': String(state.open.has(id)), title: (words ? words + ' · ' : '') + (step.makes ? 'makes a piece of text' + (made ? ', ' + plural(made, 'part') + ' of the last prompts' : '') + ' · ' : '') + callWords(step.counts || {}) + (step.seen ? ' · shown above' : '') },
            step.makes ? flowIcon('file', 12) : undefined, h('code', {}, step.symbol), made ? h('span', { class: 'bn-fl-mini made' }, '×' + made) : undefined, step.counts?.rules ? h('span', { class: 'bn-fl-mini rule' }, String(step.counts.rules)) : undefined);
        })),
        open.map(({ step, id }) => h('div', { class: 'bn-fl-helper' },
          h('div', { class: 'bn-fl-helper-head' }, h('code', {}, step.symbol), (said => said ? h('span', { class: 'bn-fl-sub' + (said.byAi ? ' by-ai' : '') }, said.text, !said.byAi ? undefined : h('span', { class: 'bn-pr-ai-mark', 'aria-label': ', written by AI' }, 'AI')) : undefined)(wordsFor(step, state)),
            h('button', { type: 'button', class: 'bn-link bn-fl-follow', data: { bins: 'processRoot', key: step.key }, title: 'Start from ' + step.symbol }, flowIcon('follow', 13), 'Start here')),
          step.makes ? makesEl(step, madeBy(step.key, state.result?.process?.steps)) : undefined,
          step.steps?.length ? flowList(step.steps, id, state, depth + 1) : step.makes ? undefined : h('div', { class: 'bn-muted' }, step.seen ? 'Shown above.' : 'Goes deeper: start here to follow it.')))));
  }
  // --- the flow at a glance (Flow): what happens, in the order of the code, one small node each:
  // an AI call (its model, what it makes, from how many parts; ↻ when it retries), a decision with
  // its branches, a check that stops it, a file it saves, a model; the calls they happen in as
  // groups that fold. A node opens its full detail in place; helpers that only prepare are left out.
  function aiExtras(steps) {
    const ais = steps.filter(step => step.kind === 'ai'), owned = new Set(), extras = new Map();
    ais.forEach((ai, at) => {
      const next = ais[at + 1]?.line ?? Infinity, mine = { retry: [], checks: [], via: [] };
      for (const step of steps) {
        if (owned.has(step)) continue;
        if (step.kind === 'call' && step.line === ai.line && !(step.counts?.ai || step.counts?.ml)) { mine.via.push(step); owned.add(step); }
        else if (step.kind === 'rule' && step.rule === 'retry' && Math.abs(step.line - ai.line) <= 2) { mine.retry.push(step); owned.add(step); }
        else if (step.kind === 'rule' && (step.rule === 'check' || step.rule === 'limit') && step.line > ai.line && step.line < next) { mine.checks.push(step); owned.add(step); }
      }
      extras.set(ai, mine);
    });
    return { extras, owned };
  }
  // What a rule says in Flow: the few words the AI CLI gave it (process-story.ts), else what can be said
  // of it without code (rule-words.js). Undefined: a small check, counted here and shown in All details.
  function said(step, id, state) {
    const own = ruleWords(step), told = state.story?.rules?.[id];
    if (told && !told.label && !own?.message) return undefined;
    return told?.label ? { ...own, label: told.label, about: told.about, byAi: true } : own;
  }
  const isSmall = (step, id, state) => step.kind === 'rule' && step.rule !== 'retry' && !eachOf(step) && !said(step, id, state);
  // "Runs one for each of parts at the same time": a mark on the call it runs, not a row of its own.
  const eachOf = step => (step.kind === 'rule' && step.rule === 'parallel' ? /^Runs\s+(\S+)\s+for each of\s+(.+?)(\s+at the same time)?$/i.exec(step.text) : null);
  // A call worth a place of its own: one on the way to an AI call or a model; where there are none, one with
  // a decision in it that can be said.
  const leads = (step, id, state) => {
    const all = state.result?.process?.counts;
    if (step.counts?.ai || step.counts?.ml) return true;
    if (all?.ai || all?.ml || !step.counts?.rules || step.seen) return false;
    return (step.steps || []).some(one => (one.kind === 'rule' ? one.rule !== 'retry' && !isSmall(one, stepIdOf(id, one), state) : one.kind === 'call' && leads(one, stepIdOf(id, one), state)));
  };
  // `inside`: what the call holding these steps is for.
  function chartList(steps, parent, state, inside) {
    const { extras, owned } = aiExtras(steps);
    const items = [];
    let helpers = 0, small = 0;
    const loops = new Map();
    for (const step of steps) { const found = eachOf(step); if (found && steps.some(one => one.kind === 'call' && one.symbol === found[1])) { loops.set(found[1], { over: found[2], together: !!found[3] }); owned.add(step); } }
    // What guards an AI call's answer is on its row; a limit there that says nothing is a small check.
    for (const { checks } of extras.values()) small += checks.filter(one => isSmall(one, stepIdOf(parent, one), state)).length;
    for (const step of steps) {
      if (owned.has(step) || step.kind === 'read') continue;
      const id = stepIdOf(parent, step);
      if (step.kind === 'call') {
        if (!leads(step, id, state)) { helpers++; continue; }
        const loop = loops.get(step.symbol);
        items.push(step.seen || !step.steps?.length ? chartNode('seen', step, id, state, undefined, loop) : chartGroup(step, id, state, loop));
        continue;
      }
      if (step.kind === 'rule' && step.rule === 'retry') continue;
      if (isSmall(step, id, state)) { small++; continue; }
      const kind = step.kind !== 'rule' ? step.kind : step.rule === 'parallel' ? 'parallel' : step.rule === 'check' ? 'check' : 'decide';
      items.push(chartNode(kind, step, id, state, extras.get(step), undefined, inside));
    }
    if (helpers && !items.length) items.push(h('li', { class: 'bn-ch-item k-quiet' }, h('span', { class: 'bn-muted' }, plural(helpers, 'helper') + ' that only prepare things')));
    if (small) items.push(h('li', { class: 'bn-ch-item k-quiet' }, h('button', { type: 'button', class: 'bn-link bn-ch-small', data: { bins: 'flowView', view: 'all', id: parent }, title: 'Technical details: a missing value, a list’s length, a counter. See them in All details' }, '+' + plural(small, 'small check'))));
    return h('ol', { class: 'bn-ch-list' }, items);
  }
  const loopMark = loop => (loop ? h('span', { class: 'bn-ch-badge loop', title: 'It runs once for each of ' + loop.over + (loop.together ? ', all at the same time' : '') }, flowIcon('parallel', 11), 'for each of ' + clipText(loop.over, 24) + (loop.together ? ', at once' : '')) : undefined);
  function chartGroup(step, id, state, loop) {
    // A call that only holds another call (a runner around the one that works) shares its header.
    const chain = [step];
    let at = step, inner = id;
    for (let guard = 0; guard < 4; guard++) {
      const kids = (at.steps || []).filter(one => one.kind !== 'read' && !(one.kind === 'call' && !leads(one, stepIdOf(inner, one), state)) && !eachOf(one) && !isSmall(one, stepIdOf(inner, one), state));
      const only = kids.length === 1 && kids[0].kind === 'call' && !kids[0].seen && kids[0].steps?.length ? kids[0] : undefined;
      if (!only) break;
      // Run once for each of something: the merged header says so.
      const each = (at.steps || []).map(eachOf).find(found => found && found[1] === only.symbol);
      if (each && !loop) loop = { over: each[2], together: !!each[3] };
      inner = stepIdOf(inner, only);
      chain.push(only);
      at = only;
    }
    const last = chain.at(-1), shut = !!state.chartShut?.has(id), words = wordsFor(last, state)?.text || wordsFor(step, state)?.text;
    const body = shut ? undefined : chartList(last.steps, inner, state, words || split(last.symbol));
    return h('li', { class: 'bn-ch-item k-group', data: { prid: id } },
      h('div', { class: 'bn-ch-group' + (shut ? ' shut' : '') },
        h('button', { type: 'button', class: 'bn-ch-group-head', data: { bins: 'chartShut', id }, 'aria-expanded': String(!shut), title: (shut ? 'Open ' : 'Fold ') + chain.map(one => one.symbol).join(' › ') },
          h('span', { class: 'bn-ch-fold', 'aria-hidden': 'true' }, flowIcon('more', 12)),
          ...chain.flatMap((one, index) => [index ? h('span', { class: 'bn-muted', 'aria-hidden': 'true' }, '›') : undefined, h('code', { class: index < chain.length - 1 ? 'bn-muted' : '' }, one.symbol)]),
          words ? h('span', { class: 'bn-ch-what' }, clipText(words, 80)) : undefined, loopMark(loop),
          step.counts?.ai ? h('span', { class: 'bn-fl-mini ai' }, 'AI ' + step.counts.ai) : undefined),
        body));
  }
  // A rule opened in Flow, still in plain words: which one it is and what comes of each case, with the real
  // values behind its names. What only the code can say is not made up: it is a press away, as the exact rule.
  function plainRule(step, id, state, words, inside) {
    const known = knownWords(step), prompt = one => state.prompts?.get(String(one.raw).replace(/["'`]/g, '').toLowerCase().replace(/\.[^.]+$/, ''));
    const outcome = one => { const file = prompt(one); return file ? h('button', { type: 'button', class: 'bn-fl-chip doc', data: { bins: 'assetOpen', file }, title: 'Read ' + file }, flowIcon('file', 12), one.outcome) : one.outcome; };
    const branches = words.branches || [], nothing = !words.about && !words.message && !branches.length && !known.length;
    return h('div', { class: 'bn-ch-detail bn-ch-plain', id: detailId(id), role: 'group', 'aria-label': words.label },
      words.about ? h('p', {}, words.about, ' ', h('span', { class: 'bn-pr-ai-mark', title: 'Written by your AI CLI from the rule in the code', 'aria-label': ', written by AI' }, 'AI')) : undefined,
      words.message ? h('p', {}, 'It stops with this message: ', h('q', { class: 'bn-fl-quote' }, words.message)) : undefined,
      branches.length ? h('ul', { class: 'bn-ch-cases' }, branches.map(one => h('li', {}, h('span', { class: 'when' }, one.when), h('span', { 'aria-hidden': 'true' }, '→'), h('span', { class: 'then' }, outcome(one)))), words.more > 0 ? h('li', { class: 'bn-muted' }, '+' + plural(words.more, 'more case') + ' in the exact rule') : undefined) : undefined,
      known.length ? h('p', {}, 'Set in the code: ' + known.join(', ') + '.') : undefined,
      nothing ? h('p', { class: 'bn-muted' }, 'Which one, and when, is only in the code so far.') : undefined,
      inside ? h('p', { class: 'bn-muted' }, 'Part of: ' + short(inside, 90)) : undefined,
      h('p', { class: 'bn-ch-deeper' }, h('button', { type: 'button', class: 'bn-link', data: { bins: 'flowView', view: 'all', id } }, 'See the exact rule'), jumpButton(step.file, step.line, step.end || '', step.file.split('/').pop() + ':' + step.line, { class: 'bn-link', title: 'Open its line in the editor' })));
  }
  const detailId = id => 'bn-ch-detail-' + id.replace(/[^\w-]/g, '_');
  function chartNode(kind, step, id, state, extras, loop, inside) {
    const open = state.flowOpen === id, words = step.kind === 'rule' ? said(step, id, state) : undefined;
    const label = [];
    let icon_ = kind;
    if (kind === 'ai') {
      const checks = (extras?.checks || []).map(rule => said(rule, stepIdOf(id.slice(0, id.lastIndexOf('|')), rule), state)).filter(Boolean);
      const many = step.models?.length > 1, model = step.models?.[0], parts = step.got?.blocks?.length || step.lineage?.rows?.length, asked = state.story?.asks?.[id];
      // What it is asked for first; which model answers, and from how much, after it.
      label.push(h('span', { class: 'bn-ch-asks' }, ...(asked ? ['Asks AI to ', h('b', {}, asked.label)] : ['Asks AI for ', h('b', {}, anAnswer(step.answer?.name, step))])),
        model ? h('span', { class: 'bn-muted' }, ' · ') : undefined, model ? h('span', { class: 'bn-ch-model', title: modelTitle(step.models) }, many ? 'asks ' + step.models.length + ' models' : modelName(model.value)) : undefined,
        parts ? h('span', { class: 'bn-muted' }, ' · sent ' + plural(parts, 'part')) : undefined,
        extras?.retry?.length ? h('span', { class: 'bn-ch-badge', title: retryPlain(extras.retry[0]) }, flowIcon('retry', 11), 'retries') : undefined,
        checks.length ? h('span', { class: 'bn-ch-badge', title: checks.map(one => one.label).join('\n') }, flowIcon('check', 11), plural(checks.length, 'check')) : undefined);
    } else if (words) {
      if (kind === 'parallel') icon_ = 'parallel';
      const cases = (words.branches || []).filter(one => !one.same), shown = words.byAi && step.rule !== 'table' ? [] : cases.filter(one => (one.when + one.outcome).length <= 40).slice(0, 3);
      label.push(h('span', {}, words.label));
      if (shown.length) label.push(h('span', { class: 'bn-ch-fork' }, shown.map(one => h('span', { class: 'bn-ch-branch' }, one.when, ' → ', one.outcome))));
    }
    else if (kind === 'write') { icon_ = 'file'; label.push(h('span', {}, 'saves ', h('b', {}, (step.latest?.file || step.pattern).split('/').pop()))); }
    else if (kind === 'ml') label.push(h('span', {}, clipText(step.text, 90)));
    else if (kind === 'seen') { icon_ = 'follow'; label.push(h('code', {}, step.symbol), loopMark(loop), h('span', { class: 'bn-muted' }, ' · shown above')); }
    const iconName = { ai: 'ai', decide: 'decide', check: 'check', parallel: 'parallel', file: 'file', ml: 'ml', follow: 'follow' }[icon_] || 'helper';
    return h('li', { class: 'bn-ch-item k-' + kind + (open ? ' open' : ''), data: { prid: id } },
      h('button', { type: 'button', class: 'bn-ch-node k-' + kind + (state.lit === id ? ' lit' : ''), data: { bins: kind === 'seen' ? 'processKey' : 'flowPick', id, key: step.key || '' }, 'aria-expanded': kind === 'seen' ? undefined : String(open), 'aria-controls': words && open ? detailId(id) : undefined, title: words ? (open ? 'Fold it' : 'What it means, and what happens in each case') : (step.does || step.what || step.text || '') + (kind === 'seen' ? '' : ' · ' + (open ? 'fold' : 'open') + ' its detail') },
        h('span', { class: 'bn-ch-icon' }, flowIcon(iconName, 14)), h('span', { class: 'bn-ch-label' }, ...label),
        words ? h('span', { class: 'bn-ch-open', 'aria-hidden': 'true' }, flowIcon('more', 12)) : h('span', { class: 'bn-ch-line' }, String(step.line || ''))),
      open ? words ? plainRule(step, id, state, words, inside) : h('div', { class: 'bn-ch-detail' }, kind === 'ai' || kind === 'ml' ? h('ol', { class: 'bn-fl-list' }, flowNodeEl(step, id, state, 1, extras))
        : h('p', { class: 'bn-muted' }, jumpButton(step.file, step.line, '', 'Open its line in the code', { class: 'bn-link' }))) : undefined);
  }
  function flowList(steps, parent, state, depth) {
    const items = [], helpers = [];
    // Rules that belong to an AI call: retries on its line, checks after it and before the next.
    const ais = steps.filter(step => step.kind === 'ai'), owned = new Set(), extras = new Map();
    ais.forEach((ai, at) => {
      const next = ais[at + 1]?.line ?? Infinity, mine = { retry: [], checks: [], via: [] };
      for (const step of steps) {
        if (owned.has(step)) continue;
        // The helper it asks through (on its line) and the retries there join the card.
        if (step.kind === 'call' && step.line === ai.line && !(step.counts?.ai || step.counts?.ml)) { mine.via.push(step); owned.add(step); }
        else if (step.kind === 'rule' && step.rule === 'retry' && Math.abs(step.line - ai.line) <= 2) { mine.retry.push(step); owned.add(step); }
        else if (step.kind === 'rule' && (step.rule === 'check' || step.rule === 'limit') && step.line > ai.line && step.line < next) { mine.checks.push(step); owned.add(step); }
      }
      extras.set(ai, mine);
    });
    const flush = () => { if (helpers.length) items.push(helpersEl(helpers.splice(0), state, depth)); };
    // Work run at the same time says so first: it is how the rest runs.
    const ordered = [...steps.filter(step => step.kind === 'rule' && step.rule === 'parallel'), ...steps.filter(step => !(step.kind === 'rule' && step.rule === 'parallel'))];
    for (const step of ordered) {
      if (step.kind === 'read' || step.kind === 'write' || owned.has(step)) continue;
      const id = stepIdOf(parent, step);
      if (step.kind === 'call' && !(step.counts?.ai || step.counts?.ml)) { helpers.push({ step, id }); continue; }
      flush();
      items.push(flowNodeEl(step, id, state, depth, extras.get(step)));
    }
    flush();
    return h('ol', { class: 'bn-fl-list' }, items);
  }
  function flowNodeEl(step, id, state, depth, extras) {
    const prompts = state.prompts;
    if (step.kind === 'ai') return aiNodeEl(step, id, state, extras);
    if (step.kind === 'ml') return h('li', nodeAttrs('ml', id, state), h('span', { class: 'bn-fl-dot' }, flowIcon('ml')), h('div', { class: 'bn-fl-body' }, h('button', { type: 'button', class: 'bn-link bn-fl-title', data: { bins: 'logicMl', id: step.id } }, step.text)), lineEl(step));
    if (step.kind === 'rule') {
      if (step.rule === 'table' || step.rule === 'choice') return decisionEl(step, id, state, prompts);
      const kind = step.rule === 'parallel' ? 'parallel' : step.rule === 'retry' ? 'retry' : step.rule === 'limit' ? 'limit' : 'check';
      return h('li', nodeAttrs(kind, id, state), h('span', { class: 'bn-fl-dot' }, flowIcon(kind)), h('div', { class: 'bn-fl-body' }, h('div', { class: 'bn-fl-title' }, ...guardWords(step))), lineEl(step));
    }
    // A call on the way to an AI call or a model: a lane with what happens inside it.
    const words = wordsFor(step, state);
    const shut = state.shut.has(id) || !step.steps;
    return h('li', nodeAttrs('lane', id, state, shut ? ' shut' : ''),
      h('div', { class: 'bn-fl-lane-head' },
        step.steps ? h('button', { type: 'button', class: 'bn-fl-fold', data: { bins: 'processShut', id }, 'aria-expanded': String(!shut), 'aria-label': (shut ? 'Open ' : 'Close ') + step.symbol }, flowIcon('more', 14)) : undefined,
        h('code', {}, step.symbol), words ? h('span', { class: 'bn-fl-lane-what' + (words.byAi ? ' by-ai' : '') }, words.text, !words.byAi ? undefined : h('span', { class: 'bn-pr-ai-mark', 'aria-label': ', written by AI' }, 'AI')) : undefined,
        step.counts?.ai ? h('span', { class: 'bn-fl-mini ai' }, 'AI ' + step.counts.ai) : undefined,
        step.seen ? h('span', { class: 'bn-muted' }, 'shown above') : undefined,
        h('button', { type: 'button', class: 'bn-link bn-fl-follow', data: { bins: 'processRoot', key: step.key }, title: 'Start from ' + step.symbol }, flowIcon('follow', 13), step.more ? 'Goes deeper: start here' : 'Start here'),
        lineEl(step)),
      shut ? undefined : flowList(step.steps, id, state, depth + 1));
  }
  // The map's words for the whole process; else the AI CLI's; else the comment in the code, or its name.
  const titleOf = (it, state) => (it.what && !it.doc ? it.what : state.story?.title || it.what || it.symbol);
  function processNodes(close) {
    const state = ui.ai.process, result = state.result, it = result?.process;
    const bar = h('div', { class: 'bn-ai-cardbar' }, h('button', { type: 'button', class: 'bn-link bn-ai-back', data: { bins: 'aiBack' } }, backWords()), close);
    if (!result) return [bar, h('h3', { id: 'bn-ai-heading', tabindex: '-1', class: 'bn-pr-loading' }, 'How it works'), h('p', { class: 'bn-muted', role: 'status' }, 'Following it through the code…')];
    if (result.missing) return [bar, h('h3', { id: 'bn-ai-heading', tabindex: '-1' }, 'How it works'), h('p', { class: 'bn-muted', role: 'status' }, 'Yamori found no AI calls, models or rules to follow from here.')];
    state.prompts = flowPrompts(it.steps);
    const keys = it.part ? ['job:' + it.part, ...(it.stage ? ['stage:' + it.stage] : [])] : [];
    const counts = it.counts || {};
    const head = h('div', { class: 'bn-asset-head bn-fl-head' },
      h('div', { class: 'bn-asset-title' }, h('span', { class: 'bn-kicker' }, 'How it works'), h('h3', { id: 'bn-ai-heading', tabindex: '-1' }, titleOf(it, state)),
        h('div', { class: 'bn-muted bn-ai-where' }, (it.partName || '') + (it.stageName ? ' › ' + it.stageName : '') + (it.partName ? ' · ' : ''), jumpButton(it.file, it.line, it.end, it.symbol, { class: 'bn-link', title: it.file + ':' + it.line }))),
      keys.length ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'flowGo', path: JSON.stringify(keys) } }, 'Show on the map') : undefined);
    // The account: its first sentence leads; the rest, each pointing at its steps, on request.
    const sentences = state.story?.story || [];
    const storyWords = { asking: 'Writing a short account with your AI CLI…', failed: 'No account: your AI CLI did not answer.', untrusted: 'Accounts are written by your AI CLI only in a trusted folder.' };
    const cite = one => h('button', { type: 'button', class: 'bn-flow-cite bn-pr-cite', data: { bins: 'processCite', id: one }, title: 'Show this step' }, 'show');
    const story = sentences.length ? h('section', { class: 'bn-fl-story', 'aria-label': 'In short' },
      h('p', { class: 'bn-fl-lead' }, sentences[0].text, ' ', sentences[0].ids[0] ? cite(sentences[0].ids[0]) : undefined, h('span', { class: 'bn-tag bn-flow-tag' }, 'written by AI'),
        state.storyStale ? h('span', { class: 'bn-muted bn-fl-stale' }, ' · written before the last change') : undefined),
      sentences.length > 1 ? h('button', { type: 'button', class: 'bn-link bn-fl-more', data: { bins: 'processStoryMore' }, 'aria-expanded': String(!!state.storyOpen) }, state.storyOpen ? 'Less' : 'The rest in ' + plural(sentences.length - 1, 'sentence')) : undefined,
      state.storyOpen ? h('ol', { class: 'bn-fl-story-rest' }, sentences.slice(1).map(one => h('li', {}, one.text, ' ', one.ids[0] ? cite(one.ids[0]) : undefined))) : undefined)
      : storyWords[state.storyStatus] ? h('p', { class: 'bn-muted bn-flow-story-wait', role: 'status' }, storyWords[state.storyStatus]) : undefined;
    const stats = h('div', { class: 'bn-pr-sum' }, counts.ai ? h('span', { class: 'bn-lg-pill ai' }, flowIcon('ai', 12), plural(counts.ai, 'AI call')) : undefined,
      counts.ml ? h('span', { class: 'bn-lg-pill ml' }, plural(counts.ml, 'ML model')) : undefined, counts.rules ? h('span', { class: 'bn-lg-pill rule' }, flowIcon('decide', 12), plural(counts.rules, 'rule')) : undefined);
    const callers = it.callers || [];
    const starts = callers.length || it.programs?.length ? h('div', { class: 'bn-fl-row bn-fl-starts' }, h('span', { class: 'bn-fl-row-icon' }, flowIcon('start')), h('span', { class: 'bn-fl-label' }, 'Starts from'),
      // One chip per program, with everything it does to start this in its title.
      ...[...(it.programs || []).reduce((all, item) => all.set(item.partName, [...(all.get(item.partName) || []), item]), new Map()).values()].map(group => jumpButton(group[0].file, group[0].line, '', group[0].partName, { class: 'bn-fl-chip app', title: group.map(item => item.partName + ' ' + (item.say || item.label) + (item.say ? ' (' + item.label + ')' : '')).join('\n') })),
      // A function that starts it, by what it does (the map's words); its name on hover.
      ...callers.filter(item => item.depth === 1).map(item => h('button', { type: 'button', class: 'bn-fl-chip fn', data: { bins: 'processRoot', key: item.key }, title: (item.what ? item.what + ' · ' : '') + 'start from ' + item.symbol + '()' }, item.what ? (item.what.length > 48 ? item.what.slice(0, 47).trimEnd() + '…' : item.what).replace(/[.]$/, '') : h('code', {}, item.symbol)))) : undefined;
    const reads = flowFiles(it.steps, 'read'), writes = flowFiles(it.steps, 'write');
    const uses = reads.length ? h('div', { class: 'bn-fl-row' }, h('span', { class: 'bn-fl-row-icon' }, flowIcon('file')), h('span', { class: 'bn-fl-label' }, 'Uses'), h('div', { class: 'bn-fl-docs' }, reads.slice(0, 8).map(docEl))) : undefined;
    const leaves = writes.length ? h('div', { class: 'bn-fl-row bn-fl-leaves' }, h('span', { class: 'bn-fl-row-icon' }, flowIcon('file')), h('span', { class: 'bn-fl-label' }, 'Leaves'), h('div', { class: 'bn-fl-docs' }, writes.slice(0, 8).map(docEl))) : undefined;
    // The flow at a glance first; every detail of every step a switch away.
    // The view picked last time stays (someone who reads every detail keeps reading them).
    const detailed = ui.ai.view === 'all';
    const views = it.steps.length ? h('div', { class: 'bn-ch-views', role: 'group', 'aria-label': 'How to show it' },
      h('button', { type: 'button', class: 'bn-ch-view' + (detailed ? '' : ' on'), data: { bins: 'flowView', view: 'flow' }, 'aria-pressed': String(!detailed) }, 'Flow'),
      h('button', { type: 'button', class: 'bn-ch-view' + (detailed ? ' on' : ''), data: { bins: 'flowView', view: 'all' }, 'aria-pressed': String(detailed) }, 'All details')) : undefined;
    const body = !it.steps.length ? h('p', { class: 'bn-muted' }, 'Nothing to follow inside it.')
      : detailed ? h('section', { class: 'bn-fl', 'aria-label': 'Step by step' }, flowList(it.steps, '', state, 1),
        it.cut ? h('p', { class: 'bn-muted' }, 'Shortened here: it goes on. Start from a step to follow it further.') : undefined)
      : h('section', { class: 'bn-ch', 'aria-label': 'The flow, in order' }, chartList(it.steps, '', state, it.what || state.story?.title ? titleOf(it, state) : split(it.symbol)),
        Object.values(state.story?.rules || {}).some(one => one.label) ? h('p', { class: 'bn-muted bn-ch-by' }, 'Short labels are written by your AI CLI from the code. Open one to see what it means.') : undefined,
        it.cut ? h('p', { class: 'bn-muted' }, 'Shortened here: it goes on. Start from a step to follow it further.') : undefined);
    return [bar, head, story, stats, starts, uses, views, body, leaves];
  }

  // --- lanes: the order the code runs a part's stages, or a stage's steps (map/logic order) ------
  // Each lane starts where the work starts (a tool, a command, a route, or a box nothing here
  // calls) and lists what it runs, in the order of the code. The boxes on screen stand for the
  // ids in the lanes: a stage by its id; a step by its ref, or the step it was folded into; a group
  // for its members. Lanes of one box sit side by side in one row.
  function lanesFor(node, all) {
    if (!node || (node.kind !== 'job' && node.kind !== 'stage')) return undefined;
    const order = data.logic?.order;
    const lanes = node.kind === 'job' ? order?.parts?.[node.part] : order?.stages?.[node.part + '/' + node.stage];
    if (!lanes?.length) return undefined;
    const idsOf = item => item.kind === 'group' || item.group ? (item.members || []).flatMap(idsOf) : node.kind === 'job' ? [item.stage] : [item.ref, ...(item.entries || []).map(entry => entry.file + '#' + entry.symbol)];
    const byId = new Map();
    for (const item of all) for (const id of idsOf(item)) if (id && !byId.has(id)) byId.set(id, item);
    const placed = new Map(), out = [];
    for (const lane of lanes) {
      // A lane that starts at a box already in another lane (a command folded into the step its tool
      // also runs) is that lane: what starts it, and what else it runs, join it.
      const host = placed.get(byId.get(lane.items[0]));
      const items = host ? host.items : [];
      for (const id of lane.items) { const item = byId.get(id); if (item && !placed.has(item)) { items.push(item); placed.set(item, host || undefined); } }
      if (host) {
        for (const one of lane.from || []) if (!host.from.some(two => two.kind === one.kind && two.name === one.name)) host.from.push(one);
        continue;
      }
      if (!items.length) continue;
      const uses = [...new Set((lane.uses || []).map(id => byId.get(id)).filter(item => item && !items.includes(item)))];
      const entry = { items, from: [...(lane.from || [])], uses, alone: !!lane.alone };
      for (const item of items) placed.set(item, entry);
      out.push(entry);
    }
    // Anything the lanes do not name (a box read since) goes with the ones on their own.
    for (const item of all) if (!placed.has(item)) out.push({ items: [item], from: [], uses: [], alone: true });
    for (const lane of out) lane.alone = lane.alone && lane.items.length === 1;
    // Lanes only say something when one runs two boxes or more.
    return out.some(lane => lane.items.length > 1) ? out : undefined;
  }
  const LANE_HEAD = 22, LANE_PAD = 8, LANE_GAP = 12, LANE_SAID = 20, LANE_TABS = 12;
  function laneLayout(all, lanes, inner, options, container) {
    const { gap = 14, aspect = 2, maxW = 560, maxH = 300, minH = 84, minW = 190 } = options;
    const long = lanes.filter(lane => lane.items.length > 1), single = lanes.filter(lane => lane.items.length === 1);
    // Rows a choice of columns needs: each long lane wraps on its own; the single ones share rows.
    const rowsFor = cols => long.reduce((n, lane) => n + Math.ceil(lane.items.length / cols), 0) + Math.ceil(single.length / cols);
    // The single boxes carry a line each saying what starts them; ones nothing starts share a heading.
    const told = single.some(lane => lane.from.length || lane.uses.length);
    let best, score = Infinity;
    for (let cols = 1; cols <= Math.max(1, options.maxCols || 4); cols++) {
      const rows = rowsFor(cols), cw = Math.min(maxW, (inner.w - LANE_PAD * 2 - gap * (cols - 1)) / cols);
      // A little narrower than the grid's cards, so a lane keeps its boxes on few rows.
      if (cols > 1 && cw < minW * 0.8) continue;
      const over = long.reduce((n, lane) => n + LANE_HEAD + LANE_PAD + LANE_GAP + (lane.items.slice(0, cols).some(item => item.entries?.length) ? LANE_TABS : 0), 0) + (single.length ? (told ? Math.ceil(single.length / cols) : 1) * LANE_SAID : 0);
      const room = (inner.h - over - (gap + LANE_TABS) * Math.max(0, rows - 1)) / Math.max(1, rows);
      const ch = Math.max(56, Math.min(maxH, room, cw / aspect * 1.35));
      const value = Math.abs(Math.log(cw / ch / aspect)) + (room < minH ? 3 + (minH - room) / minH : 0) + 0.05 * cols;
      if (value < score) { score = value; best = { cols, cw, ch }; }
    }
    const { cols, cw, ch } = best || { cols: 1, cw: Math.min(maxW, inner.w), ch: minH };
    const gridW = cols * cw + (cols - 1) * gap, x0 = inner.x + Math.max(0, (inner.w - gridW) / 2);
    const kids = [], labels = [], frames = [], edges = [];
    const put = (item, x, y) => {
      const saved = ui.layout[container + '>' + item.key];
      const at = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? { x: inner.x + saved.x / 10000 * inner.w, y: inner.y + saved.y / 10000 * inner.h } : { x, y };
      kids.push({ item, rect: { x: at.x, y: at.y, w: cw, h: ch }, home: { x, y }, saved: !!saved });
    };
    let y = inner.y + 2;
    for (const lane of long) {
      const rows = Math.ceil(lane.items.length / cols), top = y;
      const keys = lane.items.map(item => item.key);
      // The lane's title inside its frame, over its first row (and over the via tabs a box of that
      // row carries on its top edge).
      const head = LANE_HEAD + (lane.items.slice(0, cols).some(item => item.entries?.length) ? LANE_TABS : 0);
      labels.push({ lane, keys, head });
      y += head;
      // A lane that wraps turns back on its next row, so the arrow at the turn is a short one down
      // and no line crosses the boxes.
      const rowGap = gap + (lane.items.some(item => item.entries?.length) ? LANE_TABS : 0);
      lane.items.forEach((item, index) => { const row = Math.floor(index / cols), col = row % 2 ? cols - 1 - (index % cols) : index % cols; put(item, x0 + col * (cw + gap), y + row * (ch + rowGap)); });
      for (let index = 0; index + 1 < lane.items.length; index++) edges.push([lane.items[index].key, lane.items[index + 1].key]);
      y += rows * ch + (rows - 1) * rowGap + LANE_PAD;
      frames.push({ lane, keys, head });
      y = Math.max(y, top) + LANE_GAP;
    }
    if (single.length) {
      // Boxes started on their own (another tool or command), side by side, each saying what
      // starts it; boxes nothing here starts, under one heading.
      if (!told) { labels.push({ others: single, keys: single.map(lane => lane.items[0].key) }); y += LANE_SAID; }
      const said = told ? LANE_SAID : 0;
      single.forEach((lane, index) => {
        const x = x0 + (index % cols) * (cw + gap), row = Math.floor(index / cols), top = y + row * (ch + gap + said);
        put(lane.items[0], x, top + said);
        if (told) labels.push({ one: lane, keys: [lane.items[0].key] });
      });
    }
    return { kids, labels, lanes: frames, edges };
  }
  // Where a lane's frame and titles go: around and over its boxes as they are now, so they follow a
  // box that is dragged.
  function laneRect(layout, item) {
    const rects = (item.keys || []).map(key => layout.kids.find(kid => kid.item.key === key)?.rect).filter(Boolean);
    if (!rects.length) return undefined;
    const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y));
    const box = { x, y, w: Math.max(...rects.map(r => r.x + r.w)) - x, h: Math.max(...rects.map(r => r.y + r.h)) - y };
    if (item.one) return { x: rects[0].x, y: rects[0].y - LANE_SAID, w: rects[0].w, h: 20 };
    if (item.others) return { x: box.x, y: box.y - LANE_SAID, w: box.w, h: 20 };
    const head = item.head || LANE_HEAD;
    if (item.label) return { x: box.x, y: box.y - head + 1, w: box.w, h: 20 };
    return { x: box.x - LANE_PAD, y: box.y - head - 2, w: box.w + LANE_PAD * 2, h: box.h + head + LANE_PAD + 2 };
  }
  function placeLanes() {
    const layout = ui.frame?.frame?.layout;
    if (!layout?.lanes) return;
    for (const { node, item } of ui.laneEls || []) { const rect = laneRect(layout, item); if (rect) place(node, rect); }
  }
  // What starts a lane, as words: "tool write_report", "command run".
  // What starts a lane, in words: a tool by what it is asked to do, a command by the name you type.
  const nameWords = name => String(name).replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  const fromWords = from => from.map(one => one.kind === 'tool' ? 'asked to ' + nameWords(one.name) : one.kind === 'command' ? 'the “' + one.name + '” command' : one.kind === 'route' ? 'a request to ' + one.name : one.kind + ' ' + one.name);
  function laneLabelEl(label) {
    const chips = list => [h('span', { class: 'bn-lane-from' }, list.slice(0, 3).join(' or ') + (list.length > 3 ? ' or ' + (list.length - 3) + ' more' : ''))];
    const usesEl = uses => (uses.length ? h('span', { class: 'bn-lane-uses', title: 'It also calls into ' + uses.map(item => item.title).join(', ') }, 'also uses ' + uses.slice(0, 3).map(item => item.title).join(', ') + (uses.length > 3 ? ' +' + (uses.length - 3) : '')) : undefined);
    if (label.others) return h('div', { class: 'bn-lane-label others' }, h('span', { class: 'bn-lane-title' }, label.others.some(lane => lane.from.length) ? 'Started on their own' : 'On their own'));
    if (label.one) return h('div', { class: 'bn-lane-label one', title: [...fromWords(label.one.from), ...label.one.uses.map(item => 'uses ' + item.title)].join(' · ') }, label.one.from.length ? [h('span', { class: 'bn-lane-title' }, 'Starts when'), ...chips(fromWords(label.one.from))] : label.one.uses.length ? usesEl(label.one.uses) : h('span', { class: 'bn-lane-title' }, 'On its own'));
    const lane = label.lane, first = lane.items[0];
    const head = lane.from.length ? [h('span', { class: 'bn-lane-title' }, 'Starts when'), ...chips(fromWords(lane.from))]
      : [h('span', { class: 'bn-lane-title' }, first.kind === 'step' ? h('code', {}, first.symbol || first.title) : first.title), h('span', { class: 'bn-muted' }, first.kind === 'step' ? ' runs these, in order' : ' runs first, then the rest')];
    const said = [lane.from.length ? 'Starts when ' + fromWords(lane.from).join(' or ') : '', lane.items.length + ' in order', lane.uses.length ? 'also uses ' + lane.uses.map(item => item.title).join(', ') : ''].filter(Boolean).join(' · ');
    return h('div', { class: 'bn-lane-label', title: said }, ...head, h('span', { class: 'bn-lane-count' }, lane.items.length + ' in order'), usesEl(lane.uses));
  }
  // A class: "How it runs" (its parts, wired as its main method uses them) over its methods.
  function classLayout(node, R) {
    const { flow, edges, runs, inputs } = classParts(node), methods = methodsOf(node);
    const pad = 22, head = node.what || node.gist ? 104 : 80, label = 26;
    const inner = { x: R.x + pad, y: R.y + head, w: Math.max(60, R.w - pad * 2), h: Math.max(60, R.h - head - pad) };
    const container = node.key, labels = [], kids = [];
    const split = flow.length && methods.length ? Math.max(0.5, Math.min(0.72, flow.length / (flow.length + methods.length * 0.7))) : 1;
    const place = (items, area, options) => {
      const grid = binGrid(items.length, area.w, area.h, options);
      items.forEach((item, index) => {
        const cell = grid.cells[index], home = { x: area.x + cell.x, y: area.y + cell.y }, saved = ui.layout[container + '>' + item.key];
        const at = saved && Number.isFinite(saved.x) ? { x: inner.x + saved.x / 10000 * inner.w, y: inner.y + saved.y / 10000 * inner.h } : home;
        kids.push({ item, rect: { x: at.x, y: at.y, w: cell.w, h: cell.h }, home, saved: !!saved });
      });
    };
    let y = inner.y;
    if (flow.length) {
      const h = (methods.length ? inner.h * split : inner.h) - label;
      labels.push({ text: 'How it runs' + (runs ? ': ' + runs + '(' + inputs.join(', ') + ')' : ''), x: inner.x, y });
      place(flow, { x: inner.x, y: y + label, w: inner.w, h }, { aspect: 2.2, gap: 26, maxCols: 4, maxW: 340, maxH: 150, minH: 58 });
      y += h + label + 12;
    }
    if (methods.length) {
      labels.push({ text: 'Methods · ' + methods.length, x: inner.x, y });
      place(methods, { x: inner.x, y: y + label, w: inner.w, h: inner.y + inner.h - y - label }, { aspect: 3.2, gap: 12, maxCols: 4, maxW: 420, maxH: 96, minH: 52 });
    }
    return { level: 'class', kids, inner, groups: [], container, edges, labels, loading: !data.layers[node.part] };
  }
  function viewport() { const { w, h: height } = canvas.size(); return { w: Math.max(200, w), h: Math.max(160, height) }; }
  // Every frame from the system down to the path's end: the rect of the entered bin
  // (fitted), its laid-out children and the map from the frame above to this one.
  function frames(path) {
    const { w, h: height } = viewport();
    const chain = [{ node: undefined, R: { x: 32, y: 32, w: w - 64, h: height - 64 }, T: { s: 1, x: 0, y: 0 } }];
    chain[0].layout = layoutKids(undefined, chain[0].R);
    for (const node of path) {
      const above = chain.at(-1), found = above.layout.kids.find(entry => entry.item.key === node.key);
      const r = found ? found.rect : { x: above.R.x + above.R.w * 0.3, y: above.R.y + above.R.h * 0.3, w: above.R.w * 0.4, h: above.R.h * 0.4 };
      let frame;
      if (isLeaf(node)) {
        // The document: as wide as reads well (about 80 characters), as tall as the canvas;
        // the step's bin grows into it from its middle.
        const inset = w < 650 ? 12 : 24;
        const R = { w: Math.min(w - inset * 2, 920), h: height - inset * 2 }, sc = R.w / r.w;
        R.x = (w - R.w) / 2; R.y = inset;
        frame = { node, R, r, sheet: true, T: { s: sc, x: R.x - r.x * sc, y: R.y + R.h / 2 - (r.y + r.h / 2) * sc }, item: found?.item };
        frame.layout = { level: 'file', kids: [], inner: R, groups: [], container: node.key };
      } else if (isClass(node) || hasSheet(node)) {
        // A class is a diagram, and a stage with a plan sheet needs the room for it (kept
        // to its bin's shape, a narrow window left the sheet a sliver): either takes the whole
        // canvas, its bin growing into it from its middle.
        const room = filesRoom(node, w), R = { x: 32 + room.left, y: 24 + room.top, w: w - 64 - room.left - room.right, h: height - 48 - room.top - room.bottom };
        // Its cards stay readable: the box grows below the canvas when it must (pan to see it).
        if (hasSheet(node)) {
          const wide = R.w - 44 >= 900, side = wide ? Math.min(560, Math.max(360, (R.w - 44) * 0.42)) + 18 : 0;
          R.h = Math.max(R.h, readableHeight(node, R.w - side) + (wide ? 0 : 14 + 220));
        }
        const sc = Math.min(R.w / r.w, R.h / r.h);
        frame = { node, R, r, T: { s: sc, x: R.x + R.w / 2 - (r.x + r.w / 2) * sc, y: R.y + R.h / 2 - (r.y + r.h / 2) * sc }, item: found?.item };
        frame.layout = layoutKids(node, R);
        frame.files = room.files ? placeFiles(node, room, R) : [];
      } else {
        const room = filesRoom(node, w), availW = w - room.left - room.right, availH = height - room.top - room.bottom;
        let R = fitRect(r.w / r.h, availW, availH, 32);
        // Too small to read at the bin's shape: the whole width, and taller than the canvas
        // when it must be (pan or scroll to see the rest).
        if (readableHeight(node, R.w) > R.h) R = { x: 32, y: 24, w: availW - 64, h: Math.max(availH - 48, readableHeight(node, availW - 64)) };
        R.x += room.left; R.y += room.top;
        const sc = R.w / r.w;
        frame = { node, R, r, T: { s: sc, x: R.x - r.x * sc, y: R.y - r.y * sc }, item: found?.item };
        frame.layout = layoutKids(node, R);
        frame.files = room.files ? placeFiles(node, room, R) : [];
      }
      chain.push(frame);
    }
    return chain;
  }
  const fitK = rect => { const { w, h: height } = viewport(); return Math.min((w - 64) / rect.w, (height - 64) / rect.h); };
  const fitCamera = rect => { const { w, h: height } = viewport(), k = fitK(rect); return { k, x: (w - rect.w * k) / 2 - rect.x * k, y: (height - rect.h * k) / 2 - rect.y * k }; };

  return {
    aiBack, askStory, backWords, classLayout, clipText, closeFlow, drawFlow, fileChip, fitCamera,
    fitK, FLOW_ICON, flowChain, flowIcon, frames, idOfKey, laneLabelEl, laneLayout, lanesFor,
    lineageEl, markFlow, meaningsAsked, modelWords, openFlow, openProcess, placeLanes, processNodes,
    showProcessStep, tracedEl, viewport
  };
}

module.exports = { createBinsProcess };
