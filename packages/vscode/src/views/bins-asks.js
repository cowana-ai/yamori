'use strict';
// Yamori asks: the questions from the local agent and a commit's behaviour change, folded into a
// pill in the top bar and dropped over the map's corner.
//
// Moved out of bins-view.js as it was: createBinsAsks gets what it uses from the map, and the
// page script defines it beside createBinsView (stagesClient), so it uses no other names.

function createBinsAsks({
  agentStill, announce, askBox, askPill, data, el, env, flash, goPath, h, hueOf, nextSeq,
  openPlanView, partOf, plural, send, shell, textNode
}) {
  // --- questions from the local agent ---
  // The local agent asks only after checking a change and finding a likely problem. Each
  // question flows in word by word when it is new; the oldest drifts back. Click to fly to its place; Yes / Ask my agent /
  // Dismiss on hover or focus.
  const asks = { shown: new Map(), leaving: new Set(), open: false, timer: undefined, primed: false, code: new Set() };
  const askWhere = place => {
    const part = partOf(place?.part), stage = place?.stage ? (data.sys[place.part]?.stages || []).find(item => item.id === place.stage)?.name : undefined;
    return [part?.name, stage, place?.file ? place.file.split('/').pop() + (place.line ? ':' + place.line : '') : undefined].filter(Boolean).join(' · ');
  };
  // When a commit was made, and what changed in a function's code (read without AI), for See the code.
  const askWhen = at => { const date = new Date(Number(at)); return Number.isFinite(date.getTime()) && at ? date.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''; };
  const names = list => list.flatMap((name, index) => [index ? ', ' : '', h('code', {}, name)]);
  function askFacts(change) {
    if (!change) return [];
    return [
      change.takes?.gone?.length ? ['No longer takes ', ...names(change.takes.gone)] : undefined,
      change.takes?.came?.length ? ['Now takes ', ...names(change.takes.came)] : undefined,
      change.returns ? ['What it returns changed'] : undefined,
      change.raises ? ['The errors it raises changed'] : undefined,
      change.uses?.came?.length ? ['Now uses ', ...names(change.uses.came)] : undefined,
      change.uses?.gone?.length ? ['No longer uses ', ...names(change.uses.gone)] : undefined,
    ].filter(Boolean);
  }
  // A commit's change in how the program behaves (behaviour.ts): whose commit, then the casual words (the
  // plain sentence while they are written), the parts it touches, how many functions run it and the AI
  // calls it reaches, each opening that place. The code is one click away, under See the code.
  // The agent session the commit came from (map/commitSession: timeline/match.ts), one line that
  // opens it; nothing when no session matches or two do.
  const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor' };
  function askSession(origin) {
    const found = origin?.commit ? asks.commits?.get(origin.commit) : undefined;
    if (!found) return undefined;
    const said = String(found.prompt || '').replace(/\s+/g, ' ').trim();
    const short = said.length > 80 ? said.slice(0, 79).trimEnd() + '…' : said;
    return h('button', { type: 'button', class: 'bn-ask-session bn-link', data: { bins: 'sessionOpen', id: found.sessionId, agent: found.agent, title: said }, title: 'Open this session' },
      (AGENT_NAMES[found.agent] || found.agent) + (short ? ', asked to “' + short + '”' : ''));
  }
  function takeCommitSession(message) {
    if (!message?.sha || !(asks.commits ||= new Map()).has(message.sha)) return;
    asks.commits.set(message.sha, message.session || null);
    drawAsks();
  }
  const askWho = origin => [origin?.mine ? 'You' : origin?.author || 'A teammate', askWhen(origin?.at)].filter(Boolean).join(' · ');
  const ASK_RULE = { added: 'New rule: ', removed: 'Rule gone: ', changed: 'Rule changed: ' };
  function askBehaviour(question, fresh) {
    const { origin, behaviour, words } = question.detail || {};
    const changes = behaviour?.changes || [];
    const parts = [...new Map(changes.flatMap(change => change.parts || []).map(part => [part.id, part])).values()];
    const ai = [...new Map(changes.flatMap(change => change.ai || []).map(one => [one.id, one])).values()];
    const most = Math.max(0, ...changes.map(change => change.affects || 0));
    let i = 0;
    const flow = text => String(text).split(/(\s+)/).filter(Boolean).map(word => /^\s+$/.test(word) ? textNode(' ') : h('span', { class: 'bn-w', style: '--i:' + (i++) }, word));
    const short = text => text.length > 34 ? text.slice(0, 33).trimEnd() + '…' : text;
    const card = h('div', { class: 'bn-ask bn-ask-b' + (fresh ? ' new flowing' : ''), data: { ask: question.id }, role: 'group', 'aria-label': 'What changed with ' + (origin?.subject || 'a commit') },
      h('div', { class: 'bn-ask-from' }, h('i', { 'aria-hidden': 'true' }, '⎇'), askWho(origin)),
      askSession(origin),
      origin?.subject ? h('div', { class: 'bn-ask-title' }, origin.subject) : undefined,
      h('p', { class: 'bn-ask-say' + (words ? '' : ' writing'), 'aria-busy': String(!words) },
        ...(words ? [...flow(words.message), ...(words.question ? [textNode(' '), h('strong', {}, ...flow(words.question))] : [])] : flow(question.text))),
      h('div', { class: 'bn-ask-chips' },
        parts.map(part => h('button', { type: 'button', class: 'bn-ask-chip part', data: { bins: 'askPart', part: part.id }, title: 'Open ' + part.name + ' on the map' }, part.name)),
        most ? h('span', { class: 'bn-ask-chip count', title: plural(most, 'function') + ' run the changed code' }, plural(most, 'function')) : undefined,
        ai.slice(0, 3).map(one => h('button', { type: 'button', class: 'bn-ask-chip ai', data: { bins: 'logicAi', id: one.id }, title: (one.words || 'An AI call') + (one.models?.length ? ' · ' + one.models.join(', ') : '') + ': how it works' }, 'AI · ' + short(one.words || one.models?.[0] || 'an AI call'))),
        ai.length > 3 ? h('span', { class: 'bn-ask-chip count' }, '+' + plural(ai.length - 3, 'AI call')) : undefined),
      h('div', { class: 'bn-ask-acts' },
        h('button', { type: 'button', data: { bins: 'question', id: question.id, action: 'yes' }, title: 'That is what you meant: clear it' }, 'Looks right'),
        h('button', { type: 'button', data: { bins: 'question', id: question.id, action: 'ask' }, title: 'Type this, with the commit, into your agent’s prompt' }, 'Ask my agent'),
        h('button', { type: 'button', data: { bins: 'question', id: question.id, action: 'dismiss' }, title: 'Clear it without an answer' }, 'Dismiss')),
      changes.length ? h('details', { class: 'bn-ask-code', data: { askcode: question.id }, open: asks.code.has(question.id) || undefined }, h('summary', {}, 'See the code'),
        changes.map(change => {
          const facts = [...(change.decisions || []).map(one => [ASK_RULE[one.change] + (one.change === 'changed' ? one.before + ' → ' + one.after : one.after || one.before)]), ...askFacts(change.code)];
          return h('div', { class: 'bn-ask-item' },
            h('button', { type: 'button', class: 'bn-ask-fn', data: { bins: 'askPart', part: change.part || '', stage: change.stage || '' }, title: 'Show it on the map' },
              h('code', {}, change.code?.fn || change.symbol + '()'), h('span', { class: 'bn-ask-in' }, change.file)),
            facts.length ? h('ul', { class: 'bn-ask-facts' }, facts.map(fact => h('li', {}, ...fact))) : h('p', { class: 'bn-ask-facts-none' }, 'Its code changed.'),
            change.code?.diff?.length ? h('pre', {}, change.code.diff.map(line => h('span', { class: line.startsWith('+') ? 'add' : 'del' }, line + '\n'))) : undefined);
        })) : undefined);
    const hue = question.place?.part !== undefined ? hueOf(question.place.part) : undefined;
    if (hue !== undefined) card.style.setProperty?.('--hue', String(hue));
    return card;
  }
  // A commit's behaviour change: the casual words once the map's quick model has written them, the
  // plain sentence until then.
  function askText(question) {
    const said = question.detail?.words;
    return said ? [said.message, said.question].filter(Boolean).join(' ') : String(question.text);
  }
  // The words are asked for (map/asksWords, once per question) only while the Yamori asks box is
  // open: a question folded into the pill costs no AI call until you look.
  function askForWords() {
    if (!asks.open) return;
    for (const question of (shell().questions || []).filter(one => !asks.leaving.has(one.id)).slice(0, 3)) {
      if (question.kind !== 'behaviour' || question.detail?.words || !question.detail?.behaviour) continue;
      if (!(asks.words ||= new Set()).has(question.id)) { asks.words.add(question.id); send('map/asksWords', { req: nextSeq(), id: question.id }); }
    }
    // The session each shown commit came from: asked once per commit.
    for (const question of (shell().questions || []).slice(0, 3)) {
      const sha = question.kind === 'behaviour' ? question.detail?.origin?.commit : undefined;
      if (!sha || (asks.commits ||= new Map()).has(sha)) continue;
      asks.commits.set(sha, undefined);
      send('map/commitSession', { req: nextSeq(), sha });
    }
  }
  function askCard(question, fresh) {
    const words = askText(question).split(/(\s+)/).filter(Boolean);
    let i = 0;
    const card = h('div', { class: 'bn-ask' + (fresh ? ' new flowing' : ''), data: { ask: question.id }, role: 'group', 'aria-label': 'Question from Yamori' },
      h('button', { type: 'button', class: 'bn-ask-text', data: { bins: 'askGo', id: question.id }, title: 'Go to the place this question is about' },
        words.map(word => /^\s+$/.test(word) ? textNode(' ') : h('span', { class: 'bn-w', style: '--i:' + (i++) }, word))),
      askWhere(question.place) ? h('span', { class: 'bn-ask-where' }, askWhere(question.place)) : undefined,
      // A suggested stage move (a new step, placed by the local model): only you move it.
      question.kind === 'stage-move' && question.facts ? h('span', { class: 'bn-ask-where' }, question.facts) : undefined,
      question.kind === 'stage-move'
        ? h('div', { class: 'bn-ask-acts' },
          h('button', { type: 'button', data: { bins: 'question', id: question.id, action: 'yes' }, title: 'Move the step to that stage' }, 'Move it'),
          h('button', { type: 'button', data: { bins: 'question', id: question.id, action: 'dismiss' }, title: 'Leave it where it is' }, 'Keep it here'))
        : h('div', { class: 'bn-ask-acts' },
          h('button', { type: 'button', data: { bins: 'question', id: question.id, action: 'yes' }, title: 'It is intended' }, 'Yes, intended'),
          h('button', { type: 'button', data: { bins: 'question', id: question.id, action: 'ask' }, title: 'Type this question into your agent’s prompt' }, 'Ask my agent'),
          h('button', { type: 'button', data: { bins: 'question', id: question.id, action: 'dismiss' } }, 'Dismiss')));
    const hue = question.place?.part !== undefined ? hueOf(question.place.part) : undefined;
    if (hue !== undefined) card.style.setProperty?.('--hue', String(hue));
    return card;
  }
  // Open: the stack drops down over the map's corner. auto: a new question opened it; it
  // folds back after a few seconds unless the pointer or focus is on it.
  function setAsksOpen(open, { auto = false } = {}) {
    asks.open = open && asks.shown.size > 0;
    clearTimeout(asks.timer);
    askBox.hidden = !asks.open;
    askPill.setAttribute('aria-expanded', String(asks.open));
    if (asks.open) askPill.classList.remove('new');
    askForWords();
    if (asks.open && auto) {
      const fold = () => { if (askBox.matches?.(':hover, :focus-within')) asks.timer = setTimeout(fold, 3000); else setAsksOpen(false); };
      asks.timer = setTimeout(fold, 8000);
      asks.timer?.unref?.();
    }
  }
  function drawAsks() {
    const list = (shell().questions || []).filter(question => !asks.leaving.has(question.id)).slice(0, 3);
    if (!list.length) { askBox.hidden = true; askPill.hidden = true; askBox.replaceChildren(); asks.shown.clear(); asks.open = false; clearTimeout(asks.timer); if (Array.isArray(shell().questions)) asks.primed = true; return; }
    const still = agentStill();
    el.classList.toggle('bn-still', still);
    // Only a question that arrives while the map is open drops down; the ones already
    // there when it opens wait in the pill.
    const arrived = list.some(question => !asks.shown.has(question.id));
    const drop = arrived && asks.primed;
    asks.primed = true;
    // A commit's behaviour change as its own card; other questions as before.
    const cards = list.map(question => {
      const said = question.detail?.words?.message || question.text;
      const fresh = !still && asks.shown.get(question.id) !== said;
      asks.shown.set(question.id, said);
      return question.kind === 'behaviour' ? askBehaviour(question, fresh) : askCard(question, fresh);
    });
    for (const id of [...asks.shown.keys()]) if (!list.some(question => question.id === id)) asks.shown.delete(id);
    askBox.replaceChildren(h('div', { class: 'bn-asks-head' }, env.logo ? h('img', { src: env.logo, alt: '' }) : undefined, 'Yamori asks'), ...cards);
    askPill.replaceChildren(...[env.logo ? h('img', { src: env.logo, alt: '' }) : undefined, textNode('Yamori asks'), h('span', { class: 'bn-asks-count' }, String(list.length))].filter(Boolean));
    askPill.setAttribute('aria-label', 'Yamori asks ' + plural(list.length, 'question'));
    askPill.hidden = false;
    if (arrived) askPill.classList.add('new');
    if (drop) setAsksOpen(true, { auto: true });
    else { askBox.hidden = !asks.open; askForWords(); }
  }
  // Looks right / Dismiss on a commit's card: every question on it.
  function settleAsks(ids, action, card) {
    for (const id of ids) { asks.leaving.add(id); send('watchQuestion', { id, action }); }
    announce((action === 'yes' ? 'Noted' : 'Dismissed') + (ids.length > 1 ? ': ' + plural(ids.length, 'question') : ''));
    if (card && !agentStill()) { card.classList.add('leaving'); setTimeout(drawAsks, 340); } else drawAsks();
  }
  function settleAsk(id, action, card) {
    asks.leaving.add(id);
    send('watchQuestion', { id, action });
    const move = (shell().questions || []).find(item => item.id === id)?.kind === 'stage-move';
    announce(action === 'ask' ? 'Sent to your agent' : move ? (action === 'yes' ? 'Moved' : 'Kept where it is') : action === 'yes' ? 'Noted' : 'Dismissed');
    if (card && !agentStill()) { card.classList.add('leaving'); setTimeout(drawAsks, 340); } else drawAsks();
  }
  async function goAsk(id) {
    const question = (shell().questions || []).find(item => item.id === id), place = question?.place;
    if (!place) return;
    setAsksOpen(false);
    if (place.planStep && typeof openPlanView === 'function' && data.plan?.plan) { openPlanView(); return; }
    const keys = place.part ? ['job:' + place.part, ...(place.stage ? ['stage:' + place.stage] : [])] : [];
    if (!keys.length) return;
    await goPath(keys);
    flash([keys.at(-1)], 'Here is what the question is about');
  }
  return {
    asks, drawAsks, goAsk, setAsksOpen, settleAsk, settleAsks, takeCommitSession
  };
}

module.exports = { createBinsAsks };
