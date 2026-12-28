'use strict';
// Sending something on the map to an agent open in Orca that the person chooses, for bins-worktrees.js: what
// two features do to each other, or a question about one of them. A quiet button; a press opens the choice
// under it: who is open, the message, filled in and theirs to change, and Send. Nothing is sent without that
// press, and core sends the same words to one agent once (core stages/send-desk.ts), which also adds where to
// look in the code: the page never names a file. An agent in a terminal is listed but cannot be written to.
//
// A subject is { key, names, first, note, label, prefer, strong }. names: the features it is about, one or two; first: the
// words of a meeting, by which core finds it; note: what the message starts as; label: the button's words;
// prefer: the feature whose agent is chosen at first; strong: it is what to do next, so it looks like a button.

function createBinsSend({ agentIcon, announce, boxOf, copyText, h, icon, join, names: NAMES, nextSeq, redraw, send, stands: STANDS }) {
  // open: the one choice that is open. subjects: those with a button now; sent: to whom each was sent;
  // sends: those on their way; drafts: a message the person changed and has not sent.
  // kept: a message sent about something no longer said there, so that it is seen that it was sent.
  const st = { open: undefined, kept: undefined, subjects: new Map(), sent: new Map(), sends: new Map(), drafts: new Map() };
  const agentName = one => NAMES[one.agent] || one.agent;
  const whoIs = one => agentName(one) + (one.place ? ' · ' + one.place : '');
  const openIn = (key, where) => (st.open?.where === where && st.open.subject.key === key ? st.open : undefined);
  const writable = () => (st.open?.agents || []).filter(agent => agent.chat);
  // What is drawn there, for a caller that draws again only when something changed.
  const state = (key, where) => { const open = openIn(key, where); return [(st.sent.get(key) || []).map(whoIs), open && [open.status, open.agents, open.picked, open.said, open.busy, open.again, open.copied]]; };

  function part(subject, where) {
    if (!subject) return undefined;
    const { key, label = 'Send to agent' } = subject, open = openIn(key, where), sent = st.sent.get(key) || [], link = { key, where };
    st.subjects.set(key, subject);
    if (open) open.drawn = true;
    if (st.kept?.where === where && st.kept.subject.key === key) st.kept.drawn = true;
    const done = sent.length ? h('p', { class: 'bn-wt-sent', role: 'status' }, icon('M5 12.5l4.5 4.5L19 7.5', 13), h('span', {}, 'Sent to ' + join(sent.map(whoIs))),
      h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeSendSeen', ...link }, 'aria-label': 'Put away: sent to ' + join(sent.map(whoIs)) }, '×')) : undefined;
    if (!open) return h('div', { class: 'bn-wt-send' }, done, h('button', { type: 'button', class: subject.strong ? 'bn-btn sm bn-wt-sendbtn' : 'bn-wt-link bn-wt-sendto', data: { bins: 'worktreeSendTo', ...link }, 'aria-expanded': 'false', 'aria-haspopup': 'dialog' }, sent.length ? 'Send to another agent' : label));
    const list = open.agents || [], chats = writable(), one = chats.find(agent => agent.id === open.picked);
    // Only one of the list is a stop for the Tab key; the arrow keys go through it.
    const choice = agent => h('button', { type: 'button', class: 'bn-wt-agent' + (agent === one ? ' on' : ''), role: 'radio', 'aria-checked': String(agent === one), 'aria-disabled': agent.chat ? undefined : 'true', tabindex: agent === (one || chats[0]) ? '0' : '-1', data: { bins: 'worktreePick', id: agent.id } },
      agentIcon(agent.agent), h('span', { class: 'who' }, h('b', {}, whoIs(agent)), agent.chat ? agent.title && h('small', {}, agent.title) : h('small', {}, 'In a terminal: Yamori does not write there')),
      h('span', { class: 'bn-wt-stand ' + agent.state }, { waiting: 'waiting', working: 'working', failed: 'failed' }[agent.state] || STANDS[agent.state] || agent.state));
    const none = open.status === 'none' || (open.status === 'read' && !list.length);
    const status = open.status === 'reading' ? 'Finding agents in Orca…' : none ? 'No active Orca agents found.' : open.status === 'untrusted' ? 'This folder is not trusted, so nothing is sent from it.' : open.status === 'missing' ? 'This has changed meanwhile. Close this and look again.' : open.status !== 'read' ? 'Yamori could not ask Orca.' : !chats.length ? 'These agents are in terminals, so copy the message and paste it there.' : '';
    return h('div', { class: 'bn-wt-send open', role: 'dialog', 'aria-label': 'Send to an agent in Orca', tabindex: '-1' }, done,
      list.length ? h('div', { class: 'bn-wt-agents', role: 'radiogroup', 'aria-label': 'Which agent' }, list.map(choice)) : undefined,
      status ? h('p', { class: 'bn-wt-quiet', role: 'status' }, status) : undefined,
      open.area,
      open.said ? h('p', { class: 'bn-wt-sendsaid', role: 'alert' }, open.said) : undefined,
      h('div', { class: 'bn-wt-sendend' },
        h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'worktreeSendClose' } }, 'Cancel'),
        open.said || (open.status !== 'reading' && !chats.length) ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'worktreeSendCopy' } }, open.copied ? 'Copied' : 'Copy message') : undefined,
        chats.length || open.status === 'reading' ? h('button', { type: 'button', class: 'bn-btn sm primary', data: { bins: 'worktreeSend' }, disabled: !one || !!open.busy }, open.busy ? 'Sending…' : open.again ? 'Ask again' : 'Send message') : undefined));
  }

  // What it is about can change while a message is being written: it is not taken away for that. `start`
  // before a place is drawn; then, what is open there and was not drawn, to be put at the top of it.
  const start = () => { for (const one of [st.open, st.kept]) if (one) one.drawn = false; };
  const left = where => { const one = [st.open, st.kept].find(one => one && one.where === where && !one.drawn); return one && part(one.subject, where); };

  // --- the keyboard ------------------------------------------------------------------------------------
  const find = (box, bins, fits = () => true) => [...box.querySelectorAll('button')].find(node => node.dataset.bins === bins && fits(node.dataset));
  const focus = node => { node?.focus?.({ preventScroll: true }); return !!node; };
  // The box is drawn anew around the message: what the keyboard was on in it gets it back, with the
  // place in the text. Undefined: the keyboard is not here.
  function hold(box) {
    const { open } = st, on = box.ownerDocument?.activeElement;
    if (!open || !on || boxOf(open.where) !== box || !box.contains?.(on)) return undefined;
    if (on === open.area) { const { selectionStart: from, selectionEnd: to, scrollTop } = on; return () => { if (!box.contains(open.area)) return false; focus(open.area); open.area.setSelectionRange?.(from, to); open.area.scrollTop = scrollTop; return true; }; }
    if (on.classList?.contains('open') && on.classList.contains('bn-wt-send')) return () => focus(box.querySelector('.bn-wt-send.open'));
    if (!on.closest?.('.bn-wt-send.open')) return undefined;
    const { bins, id } = on.dataset;
    return () => focus(find(box, bins, data => data.id === id)) || focus(box.querySelector('.bn-wt-send.open'));
  }
  const inMessage = () => { const { area } = st.open || {}; return !!area && area.ownerDocument?.activeElement === area; };
  // Arrow keys, Home and End go through the agents that can be written to; Escape puts the choice away and
  // nothing else that is open. In the message the keys are the text's.
  function keys(event) {
    const box = event.target?.closest?.('.bn-wt-send.open');
    if (!box || !st.open || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Escape') { event.preventDefault?.(); event.stopPropagation?.(); close(); return; }
    const list = writable(), now = list.findIndex(one => one.id === event.target.closest('.bn-wt-agent')?.dataset.id), by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    const next = now < 0 ? undefined : by ? list[(now + by + list.length) % list.length] : { Home: list[0], End: list.at(-1) }[event.key];
    if (!next) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    pick(next.id);
  }

  // --- opening, choosing, sending ------------------------------------------------------------------------
  function to(key, where) {
    const subject = st.subjects.get(key), before = st.open;
    if (!subject) return;
    const area = h('textarea', { class: 'bn-wt-note-text', rows: '4', 'aria-label': 'Message to the agent', spellcheck: 'true' });
    area.value = st.drafts.get(key) ?? subject.note;
    area.addEventListener('input', () => { if (area.value === subject.note) st.drafts.delete(key); else st.drafts.set(key, area.value); });
    st.kept = undefined;
    st.open = { subject, where, area, req: nextSeq(), status: 'reading' };
    send('map/worktreeAgents', { req: st.open.req, names: subject.names, ...(subject.first ? { first: subject.first } : {}) });
    if (before && before.where !== where) redraw(before.where);
    redraw(where);
    focus(boxOf(where).querySelector('.bn-wt-send.open'));
  }
  // `where`: only one that is open there. Without a redraw when the caller draws anyway.
  function drop(where) { if (st.kept && (!where || st.kept.where === where)) st.kept = undefined; if (st.open && (!where || st.open.where === where)) st.open = undefined; }
  function close() {
    if (!st.open) return;
    const { subject, where } = st.open;
    st.open = undefined;
    redraw(where);
    focus(find(boxOf(where), 'worktreeSendTo', data => data.key === subject.key));
  }
  function takeAgents(message) {
    const { open } = st;
    if (!open || message.req !== open.req) return;
    open.status = message.status || 'failed';
    open.agents = message.agents || [];
    // Whose work it is about, else the first: core lists who sits in one of the features first.
    const chats = writable();
    open.picked = (chats.find(agent => agent.on && agent.on === open.subject.prefer) || chats[0])?.id;
    const typing = inMessage();
    redraw(open.where);
    announce(chats.length ? chats.length + (chats.length === 1 ? ' agent' : ' agents') + ' to choose from' : '');
    if (!typing && open.picked) focus(find(boxOf(open.where), 'worktreePick', data => data.id === open.picked));
  }
  function pick(id) {
    const { open } = st;
    if (!open || open.busy || !writable().some(agent => agent.id === id)) return;
    Object.assign(open, { picked: id, said: undefined, again: false });
    redraw(open.where);
    focus(find(boxOf(open.where), 'worktreePick', data => data.id === id));
  }
  function now() {
    const { open } = st, agent = writable().find(one => one.id === open?.picked), note = String(open?.area.value || '');
    if (!agent || open.busy) return;
    if (!note.trim()) { open.said = 'Could not send: the message is empty.'; redraw(open.where); focus(open.area); return; }
    const req = nextSeq(), { key, names, first } = open.subject;
    Object.assign(open, { busy: true, said: undefined, copied: false });
    open.area.readOnly = true;
    st.sends.set(req, { key, agent });
    send('map/worktreeSend', { req, names, ...(first ? { first } : {}), note, agent: agent.id });
    redraw(open.where);
  }
  // Sent: said where the button was, and the choice is put away. Not sent, or not known: it stays with its
  // message, and says so.
  function takeSend(message) {
    const { key, agent } = st.sends.get(message.req) || {}, open = st.open?.subject.key === key ? st.open : undefined;
    if (!agent) return;
    st.sends.delete(message.req);
    const who = whoIs(agent);
    if (message.status === 'sent') {
      st.sent.set(key, [...(st.sent.get(key) || []).filter(one => one.id !== agent.id), agent]);
      st.drafts.delete(key);
      if (open) { st.kept = { subject: open.subject, where: open.where }; close(); } else redraw();
      announce('Sent to ' + who + '.');
      return;
    }
    if (!open) return;
    open.area.readOnly = false;
    const NO = { gone: who + ' is not open any more.', failed: who + ' did not take it.', untrusted: 'this folder is not trusted.', missing: 'this has changed meanwhile.', empty: 'the message is empty.' };
    Object.assign(open, { busy: false, again: message.status === 'unsure' && !!message.again, said: message.status === 'unsure'
      ? 'Orca did not say whether ' + who + ' got it. ' + (message.again ? 'Asking again never sends it twice.' : 'Look in its chat before you send it again.') : 'Could not send: ' + (NO[message.status] || 'Orca did not answer.') });
    if (message.status === 'gone') { open.agents = open.agents.filter(one => one.id !== agent.id); open.picked = writable()[0]?.id; }
    redraw(open.where);
  }
  function act(what, { key, where, id }) {
    if (what === 'worktreeSendTo') to(key, where);
    else if (what === 'worktreePick') pick(id);
    else if (what === 'worktreeSend') now();
    else if (what === 'worktreeSendClose') close();
    else if (what === 'worktreeSendSeen') { st.sent.delete(key); st.kept = undefined; redraw(where); focus(find(boxOf(where), 'worktreeSendTo', data => data.key === key)); }
    else if (what === 'worktreeSendCopy' && st.open) { const { open } = st; copyText(open.area.value); open.copied = true; announce('Copied'); redraw(open.where); }
    else return false;
    return true;
  }
  return { act, close, drop, hold, left, start, isOpen: (where, key) => !!st.open && st.open.where === where && (key === undefined || st.open.subject.key === key), keys, openKey: () => st.open?.subject.key, part, state, takeAgents, takeSend };
}

const BINS_SEND_STYLE = `
/* The choice of an agent: opened under its button, as wide as what it is in. */
.st-bins .bn-wt-send { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; font-size: 12px; }
.st-bins .bn-wt-send.open { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; padding: 8px; border: 1px solid var(--bn-border); border-radius: 8px; background: var(--bn-surface); outline: none; }
.st-bins .bn-wt-send.open:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -1px; }
.st-bins .bn-wt-send p { margin: 0; }
.st-bins .bn-wt-send .bn-wt-sendto { font-weight: 600; color: var(--bn-link); }
.st-bins .bn-wt-send .bn-wt-sendbtn { border-color: var(--bn-border); background: var(--bn-surface); }
.st-bins .bn-wt-send .bn-wt-sendbtn:hover:not(:disabled) { background: var(--bn-surface-2); }
.st-bins .bn-wt-sent { display: inline-flex; align-items: center; gap: 5px; min-width: 0; font-size: 12px; color: var(--bn-ink); }
.st-bins .bn-wt-sent > span { min-width: 0; overflow-wrap: anywhere; }
.st-bins .bn-wt-sent svg { flex: none; color: var(--br-new-c); }
.st-bins .bn-wt-sent .bn-wt-link { flex: none; min-width: 18px; text-align: center; font-size: 13px; }
.st-bins .bn-wt-agents { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; max-height: 164px; overflow: auto; overscroll-behavior: contain; }
.st-bins .bn-wt-agent { all: unset; box-sizing: border-box; cursor: pointer; width: 100%; display: flex; align-items: center; gap: 8px; padding: 5px 8px; border: 1px solid transparent; border-radius: 6px; line-height: 1.35; }
.st-bins button.bn-wt-agent:hover:not(:disabled, [aria-disabled]) { background: color-mix(in oklch, var(--bn-ink) 6%, transparent); }
.st-bins .bn-wt-agent.on { border-color: var(--bn-link); background: color-mix(in srgb, var(--bn-link) 12%, transparent); }
.st-bins .bn-wt-agent[aria-disabled] { cursor: default; opacity: .6; }
.st-bins .bn-wt-agent:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -1px; }
.st-bins .bn-wt-agent .bn-av-icon { flex: none; width: 14px; height: 14px; }
.st-bins .bn-wt-agent .who { flex: 1 1 0; min-width: 0; display: grid; }
.st-bins .bn-wt-agent :is(b, small) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-wt-agent b { font-weight: 600; color: var(--bn-ink); }
.st-bins .bn-wt-agent small { font-size: 11px; color: var(--bn-muted); }
#stages-view .bn-wt-note-text { box-sizing: border-box; width: 100%; min-height: 132px; max-height: 40vh; resize: vertical; padding: 7px 8px; border: 1px solid var(--bn-border); border-radius: 6px; background: var(--bn-page); color: var(--bn-ink); font: inherit; font-size: 12.5px; line-height: 1.45; }
.st-bins .bn-wt-note-text:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -1px; }
.st-bins .bn-wt-note-text[readonly] { opacity: .7; }
.st-bins .bn-wt-send .bn-wt-sendsaid { padding: 5px 8px; border-radius: 6px; background: color-mix(in srgb, var(--bn-danger) 12%, transparent); color: var(--bn-ink); overflow-wrap: anywhere; }
.st-bins .bn-wt-sendend { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
`;

module.exports = { createBinsSend, BINS_SEND_STYLE };
