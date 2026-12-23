'use strict';
// The coding agents on this computer: a chip each in the map's bottom bar (its gecko, a dot while
// it works, how much of its usage limit is used when the agent says), and a card docked like
// Compare with its sessions in this project and what is connected to Yamori, with Connect.
// Settings lists them too. What is known comes from core (agentwatch/inventory.ts, through the
// map's map/agents request) and the agent logs (map/agentSessions); nothing here asks a model.
//
// Like the other bins-* parts: createBinsAgents gets what it uses from the map, and the page
// script defines it beside createBinsView (stagesClient), so it uses no other names.

function createBinsAgents({ agentView, announce, dockBranch, h, nextSeq, openSession, plural, refreshAgents, send, ui }) {
  const panel = h('aside', { id: 'bn-agent-panel', class: 'bn-asset-panel bn-agent-card', 'aria-labelledby': 'bn-agent-heading' });
  panel.hidden = true;
  // open: the agent whose card is shown; sessions: its sessions here, as the logs say;
  // confirm: Connect asked once, waiting for the second click; connecting: its request.
  const card = { open: undefined, sessions: new Map(), req: 0, confirm: false, usageConfirm: false, connecting: undefined, asked: 0, own: 0 };
  const REFRESH_MS = 10 * 60_000;
  const STATE = { ready: 'Signed in', signedOut: 'Installed, not signed in', missing: 'CLI not installed', unknown: 'Installed' };

  const list = () => ui.agents?.agents || [];
  const infoOf = id => list().find(agent => agent.id === id);
  const live = () => new Set(agentView.liveAgents?.() || []);
  const seen = () => new Set(agentView.agentsSeen?.() || []);
  // Its chip shows when it is on this computer, or its sessions are on the map.
  const shown = () => { const here = seen(); return list().filter(agent => agent.state !== 'missing' || here.has(agent.id)); };
  const most = usage => usage?.windows?.length ? usage.windows.reduce((a, b) => (b.used > a.used ? b : a)) : undefined;
  const day = ms => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const clock = ms => { const at = new Date(ms); return (new Date().toDateString() === at.toDateString() ? '' : day(ms) + ' ') + at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); };
  const count = n => Number(n).toLocaleString();
  // How much of its limits it used, as the agent said it: Claude Code's numbers are as of its
  // status line's last update.
  const usageWords = usage => {
    const windows = usage?.windows || [];
    if (windows.length && windows.every(window => window.reset)) return 'its usage limits have reset since its last session';
    const words = windows.map(window => window.reset ? 'its ' + window.label + ' limit has reset since'
        : window.used + '% of its ' + window.label + ' limit used' + (window.resetsAt ? ', resets ' + day(window.resetsAt) : '')).join(' · ');
    const old = usage?.from === 'statusline' && Date.now() - usage.asOf > 30 * 60_000;
    return words + (words && old ? ' · as of ' + clock(usage.asOf) : '');
  };
  const minutes = ms => {
    const gone = Math.max(0, Math.round((Date.now() - ms) / 60000));
    if (gone < 1) return 'just now';
    if (gone < 60) return gone + ' min ago';
    if (gone < 48 * 60) return Math.round(gone / 60) + ' h ago';
    return day(ms);
  };
  // A home folder shown as ~ (the files Connect and Show usage change).
  const tilde = file => String(file).replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Z]:\\Users\\[^\\]+)/, '~');
  const icon = id => (agentView.icon ? agentView.icon(id) : h('span', { class: 'bn-av-icon', 'aria-hidden': 'true' }));

  // --- the bottom bar --------------------------------------------------------------------
  function chips() {
    // Asked again now and then, while the map is drawn (usage changes; core keeps it 10 minutes).
    if (!card.own && Date.now() - card.asked > REFRESH_MS) ask();
    const working = live();
    card.drawn = agentsKey();
    return shown().map(agent => {
      const top = most(agent.usage), busy = working.has(agent.id);
      const title = [agent.name, STATE[agent.state], busy ? 'working now' : undefined, usageWords(agent.usage) || undefined,
        !agent.tools ? 'not connected to Yamori' : undefined].filter(Boolean).join(' · ');
      return h('button', {
        type: 'button', class: 'bn-agent-chip' + (busy ? ' live' : '') + (card.open === agent.id ? ' on' : '') + (agent.state === 'missing' ? ' gone' : ''),
        data: { bins: 'agentCard', agent: agent.id }, title, 'aria-pressed': String(card.open === agent.id), 'aria-label': title,
      }, icon(agent.id), h('span', { class: 'bn-agent-chip-name' }, agent.name),
      busy ? h('span', { class: 'bn-agent-live', 'aria-hidden': 'true' }) : undefined,
      top && !top.reset ? h('span', { class: 'bn-agent-chip-use' + (top.used >= 90 ? ' high' : '') }, top.used + '%')
        : top?.reset ? h('span', { class: 'bn-agent-chip-use' }, '0%') : undefined,
      !agent.tools && agent.state === 'ready' ? h('span', { class: 'bn-agent-chip-off', 'aria-hidden': 'true' }, '○') : undefined);
    });
  }
  // Its own request, beside Settings' (which waits on its own answer): only the agents are taken from it.
  // Who works and whose sessions show: the chips are drawn again when that changes.
  const agentsKey = () => [...live()].sort().join() + '|' + [...seen()].sort().join();
  function ask(fresh = false) {
    card.asked = Date.now();
    card.own = nextSeq();
    send('map/agents', { req: card.own, fresh });
  }
  // The answer to ask(): true when it was (Settings' answers go their own way).
  function takeOwn(message) {
    if (!card.own || message?.req !== card.own) return false;
    card.own = 0;
    if (!message.error && Array.isArray(message.agents)) ui.agents = { ...(ui.agents || message), agents: message.agents };
    draw();
    return true;
  }

  // --- the card --------------------------------------------------------------------------
  function open(id) {
    if (card.open === id) { close(); return; }
    card.open = id;
    card.confirm = false;
    card.usageConfirm = false;
    card.notice = undefined;
    card.req = nextSeq();
    send('map/agentSessions', { req: card.req, agent: id });
    if (!card.own) ask(true);
    draw();
    panel.querySelector?.('#bn-agent-heading')?.focus?.({ preventScroll: true });
    announce(infoOf(id)?.name + ': its card is open.');
  }
  function close() {
    card.open = undefined;
    card.confirm = false;
    draw();
  }
  function takeSessions(message) {
    if (!message?.agent) return;
    card.sessions.set(message.agent, message);
    if (card.open === message.agent) draw();
  }
  // The settings reply: the card and the chips follow it; Connect's lines become its notice.
  function takeAgents(message) {
    if (message?.connected && message.connected.agent === card.connecting) {
      card.connecting = undefined;
      card.confirm = false;
      card.usageConfirm = false;
      card.notice = nextSteps(message.connected.agent, message.connected.lines || []);
    } else if (card.connecting && message?.saveError) {
      card.connecting = undefined;
      card.notice = message.saveError;
    }
    draw();
  }
  function nextSteps(id, lines) {
    const name = infoOf(id)?.name || id;
    const done = lines.length ? lines.join(' · ') + '.' : 'Nothing changed.';
    const after = [
      lines.some(line => /connected$/.test(line)) ? 'Start a new ' + name + ' session to use Yamori’s tools.' : undefined,
      lines.some(line => /usage shown/.test(line)) ? 'Its numbers arrive with its next status line update, in any open Claude Code session.' : undefined,
      id === 'codex' && lines.some(line => /hooks added/.test(line)) ? 'Codex asks you to trust a new hook once: open /hooks in Codex.' : undefined,
      id === 'grok' && lines.some(line => /hooks added/.test(line)) ? 'Grok runs these hooks in folders you trust: run /hooks-trust in Grok once per project.' : undefined,
    ].filter(Boolean);
    return [done, ...after].join(' ');
  }
  function connect(id) {
    const agent = infoOf(id);
    if (!agent || ui.agentsReq || ui.agents?.editable === false) return;
    if (!card.confirm) { card.confirm = true; draw(); return; }
    card.connecting = id;
    card.notice = undefined;
    draw();
    refreshAgents(true, undefined, { connect: id });
  }
  // Claude Code's usage: Yamori's relay in front of its status line (asked once, then done), or
  // its status line put back.
  function claudeUsage(stop) {
    if (ui.agentsReq || ui.agents?.editable === false) return;
    if (!stop && !card.usageConfirm) { card.usageConfirm = true; draw(); return; }
    card.connecting = 'claude';
    card.notice = undefined;
    draw();
    refreshAgents(true, undefined, { claudeUsage: stop ? 'stop' : 'show' });
  }
  // Yamori's plain words for this project from this agent (the Pseudocode setting's provider).
  function useForWords(id) {
    if (ui.agentsReq || ui.agents?.editable === false) return;
    const speed = ui.agents?.profile?.speed || 'default';
    (ui.agentDraft ||= {}).pseudocode = { provider: id, model: '', speed };
    refreshAgents(false, { scope: 'pseudocode', value: { provider: id, model: '', speed } });
  }

  function draw() {
    const agent = card.open && infoOf(card.open);
    panel.hidden = !agent;
    dockBranch();
    if (!agent) { panel.replaceChildren(); return; }
    const top = usageWords(agent.usage);
    const head = h('div', { class: 'bn-asset-head' },
      h('div', { class: 'bn-asset-title bn-agent-title' }, icon(agent.id),
        h('div', {}, h('span', { class: 'bn-kicker' }, 'Agent'), h('h3', { id: 'bn-agent-heading', tabindex: '-1' }, agent.name),
          h('p', { class: 'bn-agent-sub' }, [STATE[agent.state], live().has(agent.id) ? 'working now' : undefined, top || undefined].filter(Boolean).join(' · ')))),
      h('div', { class: 'bn-actions' }, h('button', { type: 'button', class: 'bn-btn sm bn-close', data: { bins: 'agentClose' }, 'aria-label': 'Close the agent card', title: 'Close (Esc)' }, '×')));
    panel.replaceChildren(head, ...sessionsPart(agent), ...connectedPart(agent));
  }
  function sessionsPart(agent) {
    const got = card.sessions.get(agent.id);
    const heading = h('h4', { class: 'bn-agent-h' }, 'In this project' + (got?.total ? ' · ' + plural(got.total, 'session') : ''));
    if (agent.reads === false) return [heading, h('p', { class: 'bn-muted' }, 'Yamori doesn’t read its sessions here (turned off in its settings).')];
    if (agent.reads === null) return [heading, h('p', { class: 'bn-muted' }, 'Yamori can’t read ' + agent.name + '’s sessions yet.')];
    if (!got) return [heading, h('p', { class: 'bn-muted', role: 'status' }, 'Reading…')];
    if (!got.reading) return [heading, h('p', { class: 'bn-muted' }, 'Agent logs aren’t read in this map.')];
    if (!got.sessions?.length) return [heading, h('p', { class: 'bn-muted' }, 'No sessions in this project yet.')];
    return [heading, h('ol', { class: 'bn-agent-sessions' }, got.sessions.map(session => h('li', {},
      h('button', { type: 'button', class: 'bn-agent-session' + (session.state === 'live' ? ' live' : ''), data: { bins: 'sessionOpen', id: session.id, agent: agent.id, title: session.title || '' }, title: 'Open this session: what it changed, version by version' },
        h('span', { class: 'bn-agent-dot ' + (session.state === 'live' ? 'live' : session.state === 'done' ? 'done' : 'idle'), 'aria-hidden': 'true' }),
        h('span', { class: 'bn-agent-session-title' }, session.title || 'An untitled session'),
        h('span', { class: 'bn-agent-session-when' }, (session.state === 'live' ? 'working · ' : '') + minutes(session.lastEventAt))))))];
  }
  function connectedPart(agent) {
    const mark = (on, text, off) => h('li', { class: on ? 'on' : 'off' }, h('span', { class: 'bn-agent-mark', 'aria-hidden': 'true' }, on ? '✓' : '○'), on ? text : off);
    if (agent.state === 'missing')
      return [h('h4', { class: 'bn-agent-h' }, 'Connected'), h('p', { class: 'bn-muted' }, agent.name + '’s CLI isn’t on this computer. Install it (in VS Code: Yamori: Set Up AI), then Refresh in Settings.')];
    const rows = [
      agent.reads === null ? undefined : mark(agent.reads, 'Yamori reads its sessions', 'Yamori doesn’t read its sessions (yamori.agentWatch.agents)'),
      mark(agent.tools, 'Yamori’s tools: it can look up the map', 'Yamori’s tools aren’t in its settings'),
      agent.hooks === null ? undefined : mark(agent.hooks, 'Hooks: after a search or read it gets the functions involved', 'Yamori’s hooks aren’t in its settings'),
      mark(agent.ai, 'Writes Yamori’s plain words in this project', 'Yamori’s plain words come from another agent'),
      ...[usageRow(agent, mark)].flat(),
    ].filter(Boolean);
    const locked = !!ui.agentsReq || ui.agents?.editable === false;
    const needs = !agent.tools || agent.hooks === false;
    const files = (agent.files || []).map(tilde);
    const actions = h('div', { class: 'bn-agent-actions' }, ...[
      needs && agent.state !== 'missing' && !card.confirm ? h('button', { type: 'button', class: 'bn-btn sm primary', data: { bins: 'agentConnect', agent: agent.id }, disabled: locked }, 'Connect ' + agent.name) : undefined,
      !agent.ai && agent.state === 'ready'
        ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'agentWords', agent: agent.id }, disabled: locked }, 'Use it for Yamori’s words') : undefined,
    ].filter(Boolean));
    const confirm = card.confirm && needs ? h('div', { class: 'bn-agent-confirm', role: 'group', 'aria-label': 'Connect ' + agent.name },
      h('p', {}, 'Adds Yamori’s tools' + (agent.hooks === null ? '' : ' and hooks') + ' to ' + agent.name + '’s settings: ', ...files.flatMap((file, index) => [index ? ' and ' : '', h('code', {}, file)]), '. Your own settings stay as they are.'),
      h('div', { class: 'bn-agent-actions' },
        h('button', { type: 'button', class: 'bn-btn sm primary', data: { bins: 'agentConnect', agent: agent.id }, disabled: locked }, card.connecting === agent.id ? 'Connecting…' : 'Connect'),
        h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'agentConnectCancel' }, disabled: card.connecting === agent.id }, 'Cancel'))) : undefined;
    const usage = agent.id === 'claude' ? usageActions(agent, locked) : undefined;
    return [h('h4', { class: 'bn-agent-h' }, 'Connected'), h('ul', { class: 'bn-agent-marks' }, rows), confirm, usage, actions.children.length ? actions : undefined,
      card.notice ? h('p', { class: 'bn-agents-message', role: 'status' }, card.notice) : undefined].filter(Boolean);
  }

  // Where its usage comes from: Claude Code's from its status line (through Yamori's relay), Grok's
  // only when its log says it ran out; Codex and Antigravity say theirs (no row needed).
  function usageRow(agent, mark) {
    if (agent.id === 'claude') {
      if (agent.relay && !agent.usage) return mark(false, '', 'Usage: waiting for its status line. Claude Code runs it only in a terminal; sessions in the Claude desktop app don’t send it');
      return mark(agent.relay, 'Usage: from its status line, while a session is open in a terminal', 'Usage: Claude Code gives it only to its status line');
    }
    if (agent.id === 'grok') {
      const last = agent.lastLimit;
      // When it last ran out: a past event (its window rolls), never how much is used now.
      return [mark(false, '', 'Usage: Grok shows it only in its own /usage screen'),
        last ? h('li', { class: 'off note' }, h('span', { class: 'bn-agent-mark', 'aria-hidden': 'true' }, ''),
          'It last ran out of its free allowance' + (last.model ? ' for ' + last.model : '') + ' at ' + clock(last.at)
          + (last.tokens ? ' (' + count(last.tokens.used) + ' of ' + count(last.tokens.limit) + ' tokens over ' + last.hours + ' hours)' : '')
          + '; that frees up as those hours pass.') : undefined];
    }
    return undefined;
  }
  function usageActions(agent, locked) {
    if (card.usageConfirm && !agent.relay) return h('div', { class: 'bn-agent-confirm', role: 'group', 'aria-label': 'Show Claude Code’s usage' },
      h('p', {}, 'Puts a small relay in front of Claude Code’s status line, in ', h('code', {}, tilde((agent.files || [])[1] || '~/.claude/settings.json')),
        '. It keeps the usage Claude Code gives it, in ', h('code', {}, '~/.yamori/usage'), ', then runs your status line as before. Stop showing usage puts yours back.'),
      h('div', { class: 'bn-agent-actions' },
        h('button', { type: 'button', class: 'bn-btn sm primary', data: { bins: 'agentUsage' }, disabled: locked }, card.connecting === 'claude' ? 'Working…' : 'Show usage'),
        h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'agentUsageCancel' }, disabled: card.connecting === 'claude' }, 'Cancel')));
    if (agent.state !== 'ready') return undefined;
    return h('div', { class: 'bn-agent-actions' }, agent.relay
      ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'agentUsageStop' }, disabled: locked }, 'Stop showing usage')
      : h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'agentUsage' }, disabled: locked }, 'Show usage'));
  }

  // --- settings: one row each ------------------------------------------------------------
  function settingsSection(section) {
    const agents = list();
    if (!agents.length) return undefined;
    const working = live();
    return section('Agents', 'On this computer · Click one for its sessions here and Connect',
      h('ul', { class: 'bn-agent-rows' }, agents.map(agent => h('li', {},
        h('button', { type: 'button', class: 'bn-agent-row' + (agent.state === 'missing' ? ' gone' : ''), data: { bins: 'agentCard', agent: agent.id }, disabled: agent.state === 'missing' && !seen().has(agent.id) },
          icon(agent.id), h('span', { class: 'bn-agent-row-name' }, agent.name),
          h('span', { class: 'bn-agent-row-state' }, [STATE[agent.state], working.has(agent.id) ? 'working now' : undefined,
            agent.state === 'missing' ? undefined : agent.tools ? 'connected' : 'not connected',
            most(agent.usage) && !most(agent.usage).reset ? most(agent.usage).used + '% used' : undefined].filter(Boolean).join(' · ')))))));
  }

  // The map's clicks: true when one was this part's.
  function act(what, target) {
    if (what === 'agentCard' && target.dataset.agent) { open(target.dataset.agent); return true; }
    if (what === 'agentClose') { close(); return true; }
    if (what === 'agentConnect' && target.dataset.agent) { connect(target.dataset.agent); return true; }
    if (what === 'agentConnectCancel') { card.confirm = false; draw(); return true; }
    if (what === 'agentWords' && target.dataset.agent) { useForWords(target.dataset.agent); return true; }
    if (what === 'agentUsage') { claudeUsage(false); return true; }
    if (what === 'agentUsageStop') { claudeUsage(true); return true; }
    if (what === 'agentUsageCancel') { card.usageConfirm = false; draw(); return true; }
    return false;
  }

  return { panel, chips, draw, takeAgents, takeOwn, takeSessions, settingsSection, act, close, isOpen: () => !!card.open, stale: () => agentsKey() !== card.drawn, ask };
}

const BINS_AGENTS_STYLE = `
.st-bins .bn-status-context { min-width: 0; }
.st-bins .bn-status-where { display: inline-flex; align-items: center; gap: 10px; min-width: 0; flex-wrap: wrap; }
.st-bins .bn-agent-chips { display: inline-flex; align-items: center; gap: 4px; padding-left: 10px; border-left: 1px solid var(--bn-hair); }
.st-bins .bn-agent-chip { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; height: 20px; padding: 0 7px 0 4px; border-radius: 6px; font: 11.5px var(--bn-font, inherit); color: var(--bn-muted); }
.st-bins .bn-agent-chip:hover, .st-bins .bn-agent-chip.on { background: color-mix(in oklch, var(--bn-ink) 8%, transparent); color: var(--bn-ink); }
.st-bins .bn-agent-chip:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-agent-chip.gone { opacity: .55; }
.st-bins .bn-agent-chip .bn-av-icon { width: 16px; height: 16px; }
.st-bins .bn-agent-chip-use { font: 11px var(--bn-mono); color: var(--bn-muted); }
.st-bins .bn-agent-chip-use.high { color: var(--av-amber, #e3b341); }
.st-bins .bn-agent-chip-off { font-size: 10px; color: var(--bn-muted); }
.st-bins .bn-agent-live { width: 6px; height: 6px; border-radius: 50%; background: var(--av-mint, #6cd294); box-shadow: 0 0 0 0 color-mix(in oklch, var(--av-mint, #6cd294) 60%, transparent); animation: bn-agent-pulse 1.6s ease-out infinite; }
@keyframes bn-agent-pulse { 0% { box-shadow: 0 0 0 0 color-mix(in oklch, var(--av-mint, #6cd294) 55%, transparent); } 100% { box-shadow: 0 0 0 6px transparent; } }
.st-bins .bn-agent-card { z-index: 29; display: flex; flex-direction: column; gap: 10px; }
.st-bins .bn-agent-title { display: flex; align-items: flex-start; gap: 10px; }
.st-bins .bn-agent-title > .bn-av-icon { width: 32px; height: 32px; flex: none; margin-top: 2px; }
.st-bins .bn-agent-sub { margin: 2px 0 0; font-size: 12px; color: var(--bn-muted); text-wrap: pretty; }
.st-bins .bn-agent-h { margin: 8px 0 0; font: 600 11px/1.4 var(--bn-mono); letter-spacing: .06em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-agent-card > p { margin: 0; }
.st-bins .bn-agent-sessions { list-style: none; margin: 0 -8px; padding: 0; display: grid; gap: 2px; }
.st-bins .bn-agent-session { all: unset; box-sizing: border-box; cursor: pointer; width: 100%; display: grid; grid-template-columns: 8px minmax(0, 1fr) auto; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 6px; font-size: 12.5px; color: var(--bn-ink); }
.st-bins .bn-agent-session:hover { background: color-mix(in oklch, var(--bn-ink) 7%, transparent); }
.st-bins .bn-agent-session:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-agent-session-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-agent-session-when { font: 11px var(--bn-mono); color: var(--bn-muted); white-space: nowrap; }
.st-bins .bn-agent-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--bn-hair); }
.st-bins .bn-agent-dot.live { background: var(--av-mint, #6cd294); }
.st-bins .bn-agent-dot.done { background: color-mix(in oklch, var(--bn-muted) 60%, transparent); }
.st-bins .bn-agent-marks { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; font-size: 12.5px; }
.st-bins .bn-agent-marks li { display: flex; gap: 8px; align-items: baseline; color: var(--bn-ink); }
.st-bins .bn-agent-marks li.off { color: var(--bn-muted); }
.st-bins .bn-agent-marks li.note { font-size: 12px; }
.st-bins .bn-agent-mark { width: 12px; flex: none; text-align: center; }
.st-bins .bn-agent-marks li.on .bn-agent-mark { color: var(--av-mint, #6cd294); }
.st-bins .bn-agent-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.st-bins .bn-agent-confirm { margin: 0; padding: 10px 12px; display: grid; gap: 8px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r-lg, 8px); }
.st-bins .bn-agent-confirm p { margin: 0; font-size: 12.5px; overflow-wrap: anywhere; }
.st-bins .bn-agent-card > .bn-agents-message { margin: 0; }
.st-bins .bn-agent-rows { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.st-bins .bn-agent-row { all: unset; box-sizing: border-box; cursor: pointer; width: 100%; display: grid; grid-template-columns: 18px auto minmax(0, 1fr); align-items: center; gap: 8px; padding: 6px 8px; border-radius: 6px; font-size: 12.5px; color: var(--bn-ink); }
.st-bins .bn-agent-row:hover:not(:disabled) { background: color-mix(in oklch, var(--bn-ink) 7%, transparent); }
.st-bins .bn-agent-row:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-agent-row:disabled { cursor: default; }
.st-bins .bn-agent-row.gone { opacity: .55; }
.st-bins .bn-agent-row .bn-av-icon { width: 18px; height: 18px; }
.st-bins .bn-agent-row-state { justify-self: end; font-size: 11.5px; color: var(--bn-muted); text-align: right; }
@media (prefers-reduced-motion: reduce) { .st-bins .bn-agent-live { animation: none; } }
`;

module.exports = { createBinsAgents, BINS_AGENTS_STYLE };
