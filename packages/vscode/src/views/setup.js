'use strict';
// "Set up Yamori": which AI explains code, and one button to make it ready.
// The extension sends finished text (cards, checks, button labels); the page
// only renders it with textContent and sends back action names. Every CLI
// path and terminal command is built by the extension.
const { randomBytes } = require('node:crypto');
const { BASE_STYLES, LOGO } = require('./base');

function setupHTML(initialPalette = 'auto') {
  const nonce = randomBytes(18).toString('base64');
  const palette = ['paper', 'slate'].includes(initialPalette) ? initialPalette : 'auto';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<title>Set up Yamori</title><style nonce="${nonce}">
${BASE_STYLES}
/* The map's own look (views/bins-view.js): the same surfaces, ink, borders and buttons. */
body { --s-page: #0d0f13; --s-surface: #13161d; --s-surface-2: #191d26; --s-ink: #e6ebf5; --s-muted: #8b94a8; --s-border: #2c3344; --s-btn: #58b6f5; --s-on-btn: #0d2230; --s-r: 8px;
  background: var(--s-page); color: var(--s-ink); font: 13px/1.55 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
body[data-palette="paper"], body.vscode-light:not([data-palette="slate"]), body.vscode-high-contrast, body.vscode-high-contrast-light { --s-page: var(--read-page); --s-surface: var(--read-surface); --s-surface-2: var(--read-hover); --s-ink: var(--read-ink); --s-muted: var(--read-muted); --s-border: var(--read-border); --s-btn: var(--read-accent); --s-on-btn: var(--read-on-accent); }
main { max-width: 820px; margin: 0 auto; padding: 32px 20px 56px; }
.brand { display: flex; align-items: center; gap: 9px; }
.brand img { width: 24px; height: 24px; image-rendering: pixelated; filter: brightness(0) invert(1); }
body.vscode-light:not([data-palette="slate"]) .brand img, body.vscode-high-contrast-light .brand img, body[data-palette="paper"] .brand img { filter: brightness(0); }
.wordmark { font-weight: 700; font-size: 14px; }
h1 { font-size: 21px; line-height: 1.25; font-weight: 650; letter-spacing: -.01em; margin: 26px 0 6px; }
.lead { margin: 0; max-width: 62ch; color: var(--s-muted); }
.next { margin: 12px 0 0; }
.next b { font-weight: 650; }
.notice { margin: 18px 0 0; padding: 10px 14px; border: 1px solid var(--s-border); border-radius: var(--s-r); background: var(--s-surface-2); color: var(--s-ink); }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(270px, 1fr)); gap: 12px; margin-top: 22px; }
.card, .done { padding: 16px; border: 1px solid var(--s-border); border-radius: 12px; background: var(--s-surface); }
.card { display: flex; flex-direction: column; gap: 12px; }
.card.ready { border-color: var(--s-btn); }
.card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.card h2 { margin: 0; font-size: 14px; font-weight: 650; }
.product { margin: 2px 0 0; color: var(--s-muted); font-size: 12px; }
.badge { font-size: 11px; font-weight: 600; line-height: 1.6; padding: 1px 8px; border-radius: 999px; background: var(--s-surface-2); color: var(--s-ink); white-space: nowrap; }
.checks { list-style: none; margin: 0; padding: 0; display: grid; gap: 5px; font-size: 12px; }
.checks li { display: grid; grid-template-columns: 1.4em 1fr; gap: 4px; overflow-wrap: anywhere; }
.checks .mark { font-weight: 700; }
.checks li.no, .checks li.unknown { color: var(--s-muted); }
.card .go { margin-top: auto; display: grid; gap: 6px; }
button { font: inherit; min-height: 32px; border: 1px solid var(--s-border); border-radius: var(--s-r); background: transparent; color: var(--s-ink); padding: 4px 12px; font-size: 12.5px; font-weight: 600; cursor: pointer; }
button:hover:not(:disabled) { background: var(--s-surface-2); }
button:focus-visible { outline: 2px solid var(--s-btn); outline-offset: 2px; }
button:disabled { opacity: .55; cursor: default; }
button.primary { background: var(--s-btn); color: var(--s-on-btn); border-color: var(--s-btn); }
button.primary:hover:not(:disabled) { background: color-mix(in oklch, var(--s-btn) 84%, var(--s-on-btn)); }
button.primary.soft { background: transparent; color: var(--s-ink); border-color: var(--s-border); }
button.primary.soft:hover:not(:disabled) { background: var(--s-surface-2); }
button.quiet { justify-self: start; min-height: 24px; padding: 2px 0; border: 0; font-size: 12px; font-weight: 450; color: var(--s-muted); text-decoration: underline; text-underline-offset: 3px; }
button.quiet:hover:not(:disabled) { background: transparent; color: var(--s-ink); }
.hint { margin: 0; color: var(--s-muted); font-size: 12px; }
.foot { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; margin-top: 22px; color: var(--s-muted); font-size: 12px; }
.done { margin-top: 22px; }
.done h2 { margin: 0 0 6px; font-size: 15px; font-weight: 650; }
.done p { margin: 0 0 14px; color: var(--s-muted); }
.done .row { display: flex; flex-wrap: wrap; gap: 8px; }
[hidden] { display: none !important; }
@media (max-width: 520px) { main { padding: 20px 16px 40px; } }
</style></head><body data-palette="${palette}"><main>
<div class="brand"><img src="${LOGO}" alt=""><span class="wordmark">yamori</span></div>
<h1 id="title">Set up Yamori</h1>
<p id="lead" class="lead">Checking which AI is on this computer…</p>
<p id="next" class="next" hidden></p>
<div id="notice" class="notice" role="status" hidden></div>
<div id="done" class="done" hidden></div>
<div id="cards" class="cards" aria-live="polite"></div>
<div class="foot"><button id="check">Check again</button><span id="foot-text"></span></div>
</main><script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const send = (type, extra = {}) => vscode.postMessage({ type, ...extra });
const $ = id => document.getElementById(id);
function node(tag, text, className) { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (className) el.className = className; return el; }
const MARKS = { yes: '✓', no: '✕', unknown: '?' };
function render(s) {
  document.body.setAttribute('data-palette', ['paper', 'slate'].includes(s.readingPalette) ? s.readingPalette : 'auto');
  $('title').textContent = s.title || 'Set up Yamori';
  $('lead').textContent = s.lead || '';
  $('next').hidden = !s.next; $('next').textContent = '';
  if (s.next) $('next').append(node('span', 'Then Yamori will '), node('b', s.next), node('span', '.'));
  $('notice').hidden = !s.notice; $('notice').textContent = s.notice || '';
  const done = $('done'); done.textContent = ''; done.hidden = !s.done;
  if (s.done) {
    done.append(node('h2', s.done.title), node('p', s.done.text));
    const row = node('div', undefined, 'row');
    (s.done.actions || []).forEach((action, index) => { const button = node('button', action.label, index ? '' : 'primary'); button.addEventListener('click', () => send('next', { id: action.id })); row.append(button); });
    done.append(row);
  }
  const cards = $('cards'); cards.textContent = ''; cards.hidden = !!s.done;
  const anyReady = (s.cards || []).some(card => card.ready);
  for (const card of s.cards || []) {
    const el = node('section', undefined, 'card' + (card.ready ? ' ready' : '')); el.setAttribute('aria-label', card.name);
    const head = node('div', undefined, 'card-head'), names = node('div');
    names.append(node('h2', card.name), node('p', card.product, 'product')); head.append(names);
    if (card.badge) head.append(node('span', card.badge, 'badge'));
    const checks = node('ul', undefined, 'checks');
    for (const line of card.lines || []) {
      const item = node('li', undefined, line.state); const mark = node('span', MARKS[line.state] || '·', 'mark'); mark.setAttribute('aria-hidden', 'true');
      item.append(mark, node('span', line.text)); checks.append(item);
    }
    const go = node('div', undefined, 'go');
    if (card.action) {
      const button = node('button', card.action.label, anyReady && !card.ready ? 'primary soft' : 'primary'); button.disabled = !!s.checking && !card.ready;
      button.addEventListener('click', () => send('primary', { provider: card.id })); go.append(button);
      if (card.action.hint) go.append(node('p', card.action.hint, 'hint'));
    }
    if (card.alt) { const alt = node('button', card.alt.label, 'quiet'); alt.addEventListener('click', () => send('alt', { provider: card.id })); go.append(alt); }
    el.append(head, checks, go); cards.append(el);
  }
  $('check').disabled = !!s.checking; $('check').textContent = s.checking ? 'Checking…' : 'Check again';
  $('foot-text').textContent = s.foot || '';
}
$('check').addEventListener('click', () => send('check'));
window.addEventListener('message', event => { if (event.data?.type === 'setup') render(event.data.state); });
send('ready');
</script></body></html>`;
}

module.exports = { setupHTML };
