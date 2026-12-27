'use strict';
// The map's search box and its dropdown: jobs and stages by name, steps through map/search, AI calls
// and processes beside them; hits badge their bins.
//
// Moved out of bins-view.js as it was: createBinsSearch gets what it uses from the map, and the
// page script defines it beside createBinsView (stagesClient), so it uses no other names.

function createBinsSearch({
  aiHits, announce, callWords, canvas, counter, data, doc, flowChain, goPath, h, jobsOf, nextSeq,
  openAi, openAiCard, openFlow, openProcess, openSession, patch, plural, results, RULE_SEARCH,
  schedulePrediction, search, searchKey, send, stagesOf, syncAiSearch, timelineView, ui, worktreeHits, openWorktree
}) {
  // --- search: jobs and stages by name here, steps through map/search; hits badge their bins ---
  let searchTimer, searchReq = 0, flowReq = 0, processReq = 0, sessionsReq = 0;
  // Past agent sessions whose words match (map/sessions, from 3 characters): after the changes.
  const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', cursor: 'Cursor' };
  // A day as the map's panel says it (3 Dec), with the year when it is not this one.
  const sessionDay = ts => { const d = new Date(ts); return d.getDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()] + (d.getFullYear() === new Date().getFullYear() ? '' : ' ' + d.getFullYear()); };
  // A hit's words begin a little before the first match, so the match shows in one line.
  const lead = (snippet, start) => {
    const at = snippet.indexOf(start);
    return at > 28 ? '…' + snippet.slice(at - 24).replace(/^\S*\s/, '') : snippet;
  };
  function takeSessions(message) {
    if (message.req !== sessionsReq) return;
    const [start, end] = Array.isArray(message.marks) ? message.marks : ['\uE000', '\uE001'];
    ui.search.sessions = (message.hits || []).map(hit => ({ kind: 'session', title: lead(String(hit.snippet || hit.title || ''), start).split(start).join('').split(end).join(''),
      snippet: lead(String(hit.snippet || hit.title || ''), start), marks: [start, end], where: [sessionDay(hit.ts), AGENT_NAMES[hit.agent] || hit.agent].filter(Boolean).join(' · '),
      keys: [], sessionId: hit.sessionId, agent: hit.agent, sessionTitle: hit.title }));
    showResults();
  }
  // A hit's words with the matched ones marked.
  function marked(hit) {
    const [start, end] = hit.marks;
    return String(hit.snippet).split(start).flatMap((piece, index) => {
      if (!index) return [piece];
      const [match, ...rest] = piece.split(end);
      return [h('mark', { class: 'bn-result-mark' }, match), rest.join(end)];
    }).filter(part => part !== '');
  }
  function runSearch(q) {
    ui.search.q = q;
    if (!q.trim()) { ui.search.hits = []; ui.search.steps = []; ui.search.at = 0; syncAiSearch(); showResults(); return; }
    const words = q.toLowerCase().split(/\s+/).filter(Boolean), matches = text => words.every(word => String(text || '').toLowerCase().includes(word));
    const local = [];
    for (const job of jobsOf()) {
      if (matches(job.title + ' ' + job.gist)) local.push({ kind: 'job', title: job.title, where: 'Job', keys: [job.key], part: job.part });
      for (const stage of stagesOf(job.part)) if (matches(stage.title + ' ' + stage.gist)) local.push({ kind: 'stage', title: stage.title, where: job.title, keys: [job.key, stage.key], part: job.part, stage: stage.stage });
    }
    ui.search.local = local;
    ui.search.steps = [];
    // Changes on the river, by their subject or sentence (a click moves the line there).
    ui.search.changes = timelineView.search(q).map(change => ({ kind: 'change', title: change.text, where: change.when, sha: change.sha, keys: [] }));
    ui.search.sessions = [];
    if (q.trim().length >= 3) { sessionsReq = nextSeq(); send('map/sessions', { req: sessionsReq, q: q.slice(0, 200) }); }
    searchReq = nextSeq();
    send('map/search', { req: searchReq, q: q.slice(0, 200) });
    // The path this runs along, across parts (a Process result at the top).
    ui.search.flow = undefined;
    if (q.trim().length >= 3) { flowReq = nextSeq(); send('map/flow', { req: flowReq, q: q.slice(0, 200) }); }
    syncAiSearch();
    showResults();
  }
  // The path of bins down to a step hit: its job, stage, the steps it sits inside, itself.
  function keysForStep(hit) {
    const payload = data.steps[hit.part], rows = payload?.stages?.[hit.stage] || [], refOf = row => payload.files[row.f] + '#' + row.symbol;
    const chain = [];
    let row = rows.find(item => item.position === hit.position);
    for (let guard = 0; row && guard < 12; guard++) { chain.unshift('step:' + refOf(row)); row = row.parent ? rows.find(item => refOf(item) === row.parent) : undefined; }
    return ['job:' + hit.part, 'stage:' + hit.stage, ...(chain.length ? chain : ['step:' + hit.file + '#' + hit.symbol])];
  }
  function showResults() {
    schedulePrediction();
    const flow = ui.search.flow, q = ui.search.q.trim();
    const saved = q ? (ui.search.processes || []).map(item => ({ kind: 'process', title: item.name, where: 'Named by AI · ' + plural(item.stops, 'stop') + (item.ai ? ' · ' + plural(item.ai, 'AI call') : ''), keys: [], processId: item.id })) : [];
    const process = [...saved, ...(q && flow?.hops?.length ? [{ kind: 'process', title: 'How “' + q + '” runs: ' + flowChain(flow), where: plural(flow.hops.length, 'stop') + (flow.ai ? ' · ' + plural(flow.ai, 'AI call') : ''), keys: [], flow }] : [])];
    // AI calls and models the list beside the map already shows are not repeated here.
    const aiRows = ui.ai.open && ui.ai.fromSearch ? [] : aiHits(ui.search.q.trim());
    // A function's name: its whole process, from the code.
    const traces = traceHits(q);
    // A function named exactly leads; the rest follow the processes the AI named.
    const hits = ui.search.q.trim() ? [...traces.filter(hit => hit.exact), ...process, ...traces.filter(hit => !hit.exact), ...aiRows, ...(ui.search.local || []), ...(ui.search.steps || []), ...worktreeHits(q), ...(ui.search.changes || []), ...(ui.search.sessions || [])] : [];
    ui.search.hits = hits;
    ui.search.at = Math.min(ui.search.at, Math.max(0, hits.length - 1));
    // Every bin on a hit's way down counts it.
    const counts = new Map();
    for (const hit of hits) for (const key of hit.keys || []) counts.set(key, (counts.get(key) || 0) + 1);
    ui.search.counts = ui.search.q.trim() ? counts : new Map();
    counter.textContent = ui.search.q.trim() ? (hits.length ? (ui.search.at + 1) + ' of ' + hits.length : 'No match') : '';
    // An empty search box opens a menu: the map as a list, Map health, suggestions here.
    if (!ui.search.q.trim() && ui.search.menu) {
      results.hidden = false;
      search.setAttribute('aria-expanded', 'true');
      search.removeAttribute?.('aria-activedescendant');
      searchKey.hidden = !!search.value;
      results.replaceChildren(...MENU.map(([action, title, where]) => h('button', { type: 'button', role: 'option', tabindex: '-1', class: 'bn-result bn-menu-item', data: { bins: action } },
        h('span', { class: 'bn-result-ic', 'aria-hidden': 'true' }), h('span', { class: 'bn-kicker' }, 'Open'), h('span', { class: 'bn-result-title' }, title), h('span', { class: 'bn-result-where' }, where))));
      patch(true);
      return;
    }
    results.hidden = !ui.search.q.trim() || !hits.length || ui.search.closed;
    search.setAttribute('aria-expanded', String(!results.hidden));
    if (results.hidden) search.removeAttribute?.('aria-activedescendant');
    else search.setAttribute('aria-activedescendant', 'bn-map-result-' + ui.search.at);
    searchKey.hidden = !!search.value;
    const groupOf = hit => hit.kind === 'worktree' ? 'Everyone’s work' : hit.kind === 'change' ? 'Changes' : hit.kind === 'session' ? 'Sessions' : 'Parts';
    const kindOf = hit => hit.kind === 'worktree' ? 'Feature' : hit.kind === 'trace' || hit.kind === 'process' ? 'Process' : hit.kind === 'ai' ? 'AI call' : hit.kind === 'ml' ? 'Model' : hit.kind === 'aiPanel' ? 'AI & models' : hit.kind === 'job' ? 'Job' : hit.kind === 'stage' ? 'Stage' : hit.kind === 'change' ? 'Change' : hit.kind === 'session' ? 'Session' : 'Step';
    let group = '';
    const rows = hits.flatMap((hit, index) => {
      const name = groupOf(hit);
      const count = String(hits.filter(item => groupOf(item) === name).length);
      const note = name === 'Sessions' ? h('span', { class: 'bn-result-note' }, 'from past agent sessions') : undefined;
      const head = name === group ? [] : [h('div', { class: 'bn-result-group', role: 'presentation' }, name, h('span', {}, count), note)];
      group = name;
      return [...head, h('button', { id: 'bn-map-result-' + index, type: 'button', role: 'option', tabindex: '-1', class: 'bn-result kind-' + (hit.kind || 'step') + (index === ui.search.at ? ' on' : ''), 'aria-selected': String(index === ui.search.at), data: { bins: 'hit', index } },
        h('span', { class: 'bn-result-ic', 'aria-hidden': 'true' }), h('span', { class: 'bn-kicker' }, kindOf(hit)), h('span', { class: 'bn-result-title' }, ...(hit.kind === 'session' ? marked(hit) : [hit.title])), h('span', { class: 'bn-result-where' }, hit.where))];
    });
    const foot = h('div', { class: 'bn-result-foot' }, h('span', {}, h('kbd', {}, '↑'), h('kbd', {}, '↓'), ' Move'), h('span', {}, h('kbd', {}, '↵'), ' Open'), h('span', {}, h('kbd', {}, 'esc'), ' Close'), h('span', { class: 'bn-result-note' }, 'Searches parts, changes and past sessions'));
    results.replaceChildren(...rows, foot);
    if (!results.hidden) results.querySelector?.('#bn-map-result-' + ui.search.at)?.scrollIntoView?.({ block: 'nearest' });
    patch(true);
  }
  async function goHit(index) {
    const hit = ui.search.hits[index];
    if (!hit) return;
    ui.search.at = index; ui.search.closed = true;
    showResults();
    if (hit.kind === 'worktree') { openWorktree(hit.worktree); return; }
    if (hit.kind === 'change') { timelineView.go(hit.sha); announce('The map as it was after: ' + hit.title); return; }
    if (hit.kind === 'session') { openSession(hit.sessionId, { id: hit.sessionId, agent: hit.agent, title: hit.sessionTitle || hit.title }); announce('Opening the session from ' + hit.where); return; }
    if (hit.kind === 'aiPanel') { if (!ui.ai.open) openAi({ fromSearch: true }); return; }
    if (hit.kind === 'trace') { openProcess({ file: hit.file, symbol: hit.symbol }); return; }
    if (hit.kind === 'ai' || hit.kind === 'ml') { if (!ui.ai.open) openAi({ fromSearch: true }); openAiCard(hit.kind, hit.id); announce('Going to ' + hit.title); await goPath(hit.keys); return; }
    if (hit.kind === 'process') { if (hit.processId) { processReq = nextSeq(); send('map/flow', { req: processReq, q: ui.search.q.trim(), process: hit.processId }); } else await openFlow(hit.flow); return; }
    announce('Going to ' + hit.title);
    await goPath(hit.keys);
  }
  // Steps whose function name fits the words (make_report, "make report"), with AI calls or models
  // first: each opens its whole process.
  function traceHits(q) {
    const words = String(q || '').toLowerCase().replace(/[_.-]+/g, ' ').split(/\s+/).filter(Boolean);
    if (!data.logic?.steps || !words.length || words.join('').length < 4 || RULE_SEARCH.test(words.join(' '))) return [];
    const found = [];
    for (const [ref, counts] of Object.entries(data.logic.steps)) {
      const at = ref.lastIndexOf('#'), file = ref.slice(0, at), symbol = ref.slice(at + 1);
      const name = symbol.toLowerCase().replace(/[_.-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
      if (!words.every(word => name.includes(word))) continue;
      found.push({ kind: 'trace', title: 'How ' + symbol + ' works, step by step', where: callWords(counts) + ' · ' + file.split('/').pop(), keys: [], file, symbol, exact: name === words.join(' '), rank: (name === words.join(' ') ? 0 : 2) - (counts.ai || counts.ml ? 1 : 0) });
    }
    return found.sort((a, b) => a.rank - b.rank).slice(0, 3);
  }
  // The search box's menu: what used to be tabs, two clicks away at most.
  const MENU = [['list', 'The map as a list', 'Every job, stage and step (L)'], ['health', 'Map health', 'How reliable the map is'], ['suggestions', 'Suggestions', 'A path through this part']];
  function closeMenu() { if (!ui.search.menu) return; ui.search.menu = false; showResults(); }
  search.addEventListener('focus', () => { if (!search.value) { ui.search.menu = true; showResults(); } });
  search.addEventListener('blur', () => setTimeout(() => { if (!results.contains?.(doc().activeElement)) closeMenu(); }, 150));
  search.addEventListener('input', () => { searchKey.hidden = !!search.value; ui.search.closed = false; ui.search.at = 0; clearTimeout(searchTimer); searchTimer = setTimeout(() => runSearch(search.value), 120); });
  search.addEventListener('keydown', event => {
    const hits = ui.search.hits;
    if (event.key === 'Escape') { event.preventDefault?.(); event.stopPropagation?.(); if (search.value) { search.value = ''; runSearch(''); } else { closeMenu(); canvas.el.focus?.(); } return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault?.(); if (hits.length) { ui.search.closed = false; ui.search.at = (ui.search.at + (event.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length; showResults(); } return; }
    if (event.key === 'Enter') {
      event.preventDefault?.();
      clearTimeout(searchTimer);
      if (search.value !== ui.search.q) runSearch(search.value);
      if (!ui.search.hits.length) return;
      // Enter goes to the hit; again goes to the next (Shift: the previous).
      const next = ui.search.closed ? (ui.search.at + (event.shiftKey ? -1 : 1) + ui.search.hits.length) % ui.search.hits.length : ui.search.at;
      void goHit(next);
    }
  });

  return {
    closeMenu, goHit, keysForStep, showResults, takeSessions,
    get flowReq() { return flowReq; }, set flowReq(value) { flowReq = value; },
    get processReq() { return processReq; }, set processReq(value) { processReq = value; },
    get searchReq() { return searchReq; }, set searchReq(value) { searchReq = value; }
  };
}

module.exports = { createBinsSearch };
