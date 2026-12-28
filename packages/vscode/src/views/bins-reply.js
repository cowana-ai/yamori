'use strict';
// Answering a feature's agent from its Chat tab, for bins-worktrees.js: a line to write in under the
// messages. Only an agent whose chat is open in Orca in that feature's folder can be written to; for one in a
// terminal, or with none open, a line says so in its place. The words go as they were typed. Core checks
// all of it again and sends them once (core stages/send-desk.ts).

function createBinsReply({ announce, h, icon, names: NAMES, nextSeq, onSent, onSize, redraw, send }) {
  // by: what is known and written for each feature; sends: those on their way. composing: letters are being
  // put together (Korean, Japanese …), when nothing may be drawn anew; waiting: what to draw after that.
  const st = { by: new Map(), sends: new Map(), composing: false, waiting: undefined };
  const TALLEST = 96;
  const agentName = one => NAMES[one.agent] || one.agent;
  const chatsOf = one => one.agents.filter(agent => agent.chat);
  const target = one => chatsOf(one).find(agent => agent.id === one.picked);

  function of(name) {
    if (st.by.has(name)) return st.by.get(name);
    const area = h('textarea', { id: 'bn-wt-reply', class: 'bn-wt-reply-text', rows: '1', spellcheck: 'true', title: 'Enter sends, Shift+Enter starts a new line' });
    area.value = '';
    // once: what makes this message one message, however often it is sent.
    const one = { name, area, go: undefined, status: 'reading', agents: [], picked: undefined, req: 0, busy: false, said: undefined, again: false, once: undefined, sent: undefined };
    area.addEventListener('input', () => {
      grow(one);
      if (one.go) one.go.disabled = !area.value.trim();
      if (!one.said && !one.sent) return;
      Object.assign(one, { said: undefined, again: false, sent: undefined });
      draw(one);
    });
    area.addEventListener('keydown', event => {
      // Enter that ends a word being put together is not a send.
      if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.isComposing || event.keyCode === 229) return;
      event.preventDefault?.();
      now(one);
    });
    area.addEventListener('compositionstart', () => { st.composing = true; });
    area.addEventListener('compositionend', () => { st.composing = false; const { waiting } = st; st.waiting = undefined; waiting?.(); });
    st.by.set(name, one);
    return one;
  }
  // As tall as its words, up to a few lines.
  function grow(one) {
    const { area } = one, before = area.style.height;
    area.style.height = 'auto';
    area.style.height = area.value && area.scrollHeight ? Math.min(area.scrollHeight + 2, TALLEST) + 'px' : '';
    if (area.style.height !== before) onSize();
  }
  // Letters being put together would be lost with the box they are in: `drawing` comes after them.
  function later(drawing) { if (st.composing) st.waiting = drawing; return st.composing; }
  const draw = one => redraw(one.name);

  function part(name) {
    const one = of(name), { area } = one, chats = chatsOf(one), to = target(one);
    const note = chats.length ? undefined
      : one.status === 'reading' ? 'Looking for its chat in Orca…'
      : one.status === 'untrusted' ? 'This folder is not trusted, so nothing is sent from here.'
      : one.status === 'none' ? 'Orca is not open, so there is no chat to answer in.'
      : one.status !== 'read' ? 'Yamori could not ask Orca.'
      : one.agents.length ? agentName(one.agents[0]) + ' is in a terminal, and Yamori does not write there. Answer it in Orca.'
      : 'No agent’s chat is open here in Orca.';
    // What was written stays in sight when its chat has gone.
    const writes = !!to || !!area.value.trim();
    area.setAttribute('aria-label', to ? 'Message to ' + agentName(to) : 'Message');
    area.setAttribute('placeholder', to ? 'Message ' + agentName(to) : '');
    one.go = writes ? h('button', { type: 'button', class: 'bn-btn sm primary', data: { bins: 'worktreeReply' }, disabled: !to || one.busy || !area.value.trim() }, one.busy ? 'Sending…' : one.again ? 'Ask again' : 'Send') : undefined;
    let pick;
    if (chats.length > 1) {
      pick = h('select', { id: 'bn-wt-reply-to', class: 'bn-wt-reply-to', 'aria-label': 'Who it goes to', disabled: one.busy }, chats.map(agent => h('option', { value: agent.id, ...(agent === to ? { selected: true } : {}) }, [agentName(agent), agent.title].filter(Boolean).join(' · '))));
      pick.addEventListener('change', () => { Object.assign(one, { picked: pick.value, said: undefined, again: false, sent: undefined }); draw(one); });
    }
    return h('div', { class: 'bn-wt-reply', role: 'group', 'aria-label': 'Answer in the chat' },
      one.sent ? h('p', { class: 'bn-wt-sent' }, icon('M5 12.5l4.5 4.5L19 7.5', 13), h('span', {}, 'Sent to ' + one.sent.to + '. It shows here once ' + one.sent.to + ' reads it.')) : undefined,
      one.said ? h('p', { class: 'bn-wt-replysaid', role: 'alert' }, one.said) : undefined,
      note ? h('p', { class: 'bn-wt-quiet', role: 'status' }, note, one.status === 'reading' || one.status === 'untrusted' ? undefined : [' ', h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeReplyLook' } }, 'Look again')]) : undefined,
      pick,
      writes ? h('div', { class: 'bn-wt-replyrow' }, area, one.go) : undefined);
  }

  // The card is drawn anew around the box: the keyboard, and the place in the text, stay.
  function hold(box) {
    const area = box.ownerDocument?.activeElement;
    if (!area || ![...st.by.values()].some(one => one.area === area)) return undefined;
    const { selectionStart: from, selectionEnd: to, scrollTop } = area;
    return () => {
      if (!box.contains(area)) return false;
      area.focus?.({ preventScroll: true });
      area.setSelectionRange?.(from, to);
      area.scrollTop = scrollTop;
      return true;
    };
  }

  // Who is there: asked as the chat opens, and as the agents work while it is open.
  function ask(name) {
    const one = of(name);
    one.req = nextSeq();
    send('map/worktreeAgents', { req: one.req, names: [name] });
  }
  function takeAgents(message) {
    const one = [...st.by.values()].find(one => one.req === message.req);
    if (!one) return;
    const state = () => JSON.stringify([one.status, one.agents.map(agent => [agent.id, agent.agent, agent.title, agent.chat]), one.picked, one.said]), before = state(), had = target(one);
    one.status = message.status || 'failed';
    one.agents = (one.status === 'read' ? message.agents || [] : []).filter(agent => agent.on === one.name);
    // It stays with who it was being written to; the latest otherwise, and said when words were written.
    if (!one.busy && !target(one)) {
      const next = chatsOf(one)[0];
      one.picked = next?.id;
      if (had && next && one.area.value.trim()) one.said = agentName(had) + '’s chat is closed. This now goes to ' + [agentName(next), next.title].filter(Boolean).join(' · ') + '.';
    }
    if (state() !== before) draw(one);
  }
  function now(one) {
    const to = target(one), note = one.area.value;
    if (!to || one.busy || !note.trim()) return;
    const req = nextSeq();
    one.once ||= Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    Object.assign(one, { busy: true, said: undefined, sent: undefined });
    one.area.readOnly = true;
    st.sends.set(req, { one, to });
    send('map/worktreeSend', { req, names: [one.name], note, agent: to.id, reply: one.once });
    // Before the button is off: the keyboard is not left on nothing.
    one.area.focus?.({ preventScroll: true });
    draw(one);
  }
  // Sent: the box is empty again. Not sent, or not known: the words stay, and it says why.
  function takeSend(message) {
    const { one, to } = st.sends.get(message.req) || {};
    if (!one) return;
    st.sends.delete(message.req);
    const who = agentName(to), { status } = message;
    one.area.readOnly = false;
    Object.assign(one, { busy: false, again: status === 'unsure' && !!message.again });
    if (status === 'sent') {
      one.area.value = '';
      Object.assign(one, { once: undefined, sent: { to: who, at: Date.now() } });
      grow(one);
      announce('Sent to ' + who + '.');
      onSent(one.name);
      return;
    }
    const NO = { gone: who + '’s chat is not open here any more.', failed: who + ' did not take it.', untrusted: 'this folder is not trusted.', missing: 'this feature is gone.', empty: 'the message is empty.', long: 'the message is too long.' };
    one.said = status === 'unsure' ? 'Orca did not say whether ' + who + ' got it. ' + (message.again ? 'Asking again never sends it twice.' : 'Look above, or in Orca, before you send it again.') : 'Could not send: ' + (NO[status] || 'Orca did not answer.');
    if (status === 'gone') { one.agents = one.agents.filter(agent => agent.id !== to.id); one.picked = chatsOf(one)[0]?.id; ask(one.name); }
    draw(one);
  }
  // What was sent is in the chat now: that says it.
  function heard(name, messages) {
    const one = st.by.get(name);
    if (one?.sent && messages.some(message => message.kind === 'asked' && message.from === 'you' && message.at >= one.sent.at - 5000)) one.sent = undefined;
  }
  function act(what, name) {
    if (what === 'worktreeReply') now(of(name));
    else if (what === 'worktreeReplyLook') { const one = of(name); one.status = 'reading'; one.said = undefined; ask(name); draw(one); }
    else return false;
    return true;
  }
  return { act, ask, heard, hold, later, part, takeAgents, takeSend };
}

const BINS_REPLY_STYLE = `
/* Under the messages, never over them. By the page's id, as its own rule for every text box is. */
.st-bins .bn-wt-reply { flex: none; display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; padding: 8px 14px 10px; border-top: 1px solid var(--bn-hair); font-size: 12px; }
.st-bins .bn-wt-replyrow { display: flex; align-items: flex-end; gap: 8px; }
.st-bins .bn-wt-replyrow .bn-btn { flex: none; min-height: 30px; }
#stages-view .bn-wt-reply-text { flex: 1 1 0; min-width: 0; box-sizing: border-box; min-height: 30px; max-height: 96px; resize: none; padding: 5px 9px; border: 1px solid var(--bn-border); border-radius: 8px; background: var(--bn-page); color: var(--bn-ink); font: inherit; font-size: 13px; line-height: 1.4; }
#stages-view .bn-wt-reply-text::placeholder { color: var(--bn-muted); }
#stages-view :is(.bn-wt-reply-text, .bn-wt-reply-to):focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -1px; }
#stages-view .bn-wt-reply-text[readonly] { opacity: .7; }
.st-bins .bn-wt-reply-to { justify-self: start; max-width: 100%; padding: 2px 4px; border: 1px solid var(--bn-border); border-radius: 6px; background: var(--bn-page); color: var(--bn-ink); font: inherit; }
.st-bins .bn-wt-replysaid { padding: 5px 8px; border-radius: 6px; background: color-mix(in srgb, var(--bn-danger) 12%, transparent); color: var(--bn-ink); }
@container bn-wt (max-height: 340px) { .st-bins .bn-wt-reply { padding-block: 5px 6px; } #stages-view .bn-wt-reply-text { max-height: 50px; } }
`;

module.exports = { createBinsReply, BINS_REPLY_STYLE };
