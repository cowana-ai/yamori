'use strict';
// The bins map (yamori.map.bins, default off; docs/specs/bins-map-ui-spec.md): Your
// System as a nest of bins, system › job › stage › step › file, on one pan / zoom
// canvas. It speaks the map/* messages of the layered map and nothing else, so it can
// move to packages/web as it is. In the webview these functions come from the page
// script (stagesClient); in Node from their modules.
const { createCanvas } = require('./canvas');

// The styles, added to the panel page after STAGES_STYLE. Colours are roles mapped
// onto VS Code tokens (spec §7); no raw hex in the map itself.
const BINS_STYLE = `
#stages-view.st-bins-on:not([hidden]) { padding: 0; overflow: hidden; display: flex; flex-direction: column; min-height: 0; }
.st-bins { flex: 1; min-height: 0; height: 100%; display: flex; flex-direction: column; color: var(--bn-ink); background: var(--bn-chrome); font-family: var(--vscode-font-family, system-ui, sans-serif); font-size: 13px;
  --bn-page: var(--vscode-editor-background, var(--read-page)); --bn-ink: var(--vscode-editor-foreground, var(--read-ink)); --bn-muted: var(--read-muted);
  --bn-chrome: color-mix(in srgb, var(--bn-page) 92%, var(--bn-ink) 0%);
  --bn-surface: color-mix(in srgb, var(--bn-ink) 3.5%, var(--vscode-editorWidget-background, var(--read-surface)));
  --bn-surface-2: color-mix(in srgb, var(--bn-ink) 7%, var(--bn-page));
  --bn-faint: color-mix(in srgb, var(--bn-muted) 72%, var(--bn-page));
  --bn-border: color-mix(in srgb, var(--bn-ink) 9%, var(--vscode-panel-border, var(--read-border)));
  --bn-hair: color-mix(in srgb, var(--bn-ink) 6%, var(--bn-page));
  --bn-focus: var(--vscode-focusBorder, var(--read-link, #4daafc)); --bn-link: var(--vscode-textLink-foreground, var(--read-link, var(--bn-ink)));
  --bn-out: var(--vscode-editorWarning-foreground, var(--st-warn));
  --bn-changed: var(--st-add); --bn-stale: var(--st-warn); --bn-danger: var(--vscode-errorForeground, var(--st-del)); --bn-add: var(--st-add); --bn-del: var(--st-del);
  --bn-changed-bg: color-mix(in srgb, var(--bn-changed) 14%, transparent); --bn-changed-ring: color-mix(in srgb, var(--bn-changed) 45%, transparent);
  --bn-here-bg: color-mix(in srgb, var(--bn-focus) 13%, transparent);
  --bn-btn: var(--vscode-button-background, var(--bn-focus)); --bn-on-btn: var(--vscode-button-foreground, var(--read-on-accent, #fff));
  --bn-mono: var(--vscode-editor-font-family, ui-monospace, Menlo, monospace);
  --bn-glow: 0 0 0 1px var(--bn-changed-ring), 0 0 26px color-mix(in srgb, var(--bn-changed) 20%, transparent); }
body.vscode-light .st-bins, body[data-palette="paper"] .st-bins { --bn-chrome: color-mix(in srgb, var(--bn-page) 96%, var(--bn-ink)); --bn-surface: var(--vscode-editorWidget-background, var(--read-surface)); --bn-glow: 0 0 0 1px var(--bn-changed-ring), 0 0 18px color-mix(in srgb, var(--bn-changed) 14%, transparent); }
.st-bins button, .st-bins input, .st-bins textarea { font: inherit; color: inherit; }
.st-bins :focus { outline: none; }
.st-bins :focus-visible { outline: 1px solid var(--bn-focus); outline-offset: 2px; }
.st-bins .bn-top { display: flex; align-items: center; gap: 12px; padding: 12px 20px 0; min-height: 34px; }
.st-bins .bn-crumbs { display: flex; align-items: center; flex-wrap: wrap; font-size: 13px; color: var(--bn-muted); min-width: 0; }
.st-bins .bn-crumbs button { background: none; border: 0; padding: 2px 1px; color: var(--bn-muted); font-size: 13px; cursor: pointer; border-radius: 3px; }
.st-bins .bn-crumbs button:hover { color: var(--bn-ink); }
.st-bins .bn-crumbs button.now { color: var(--bn-ink); font-weight: 600; cursor: default; }
.st-bins .bn-crumbs .bn-sep { margin: 0 8px; color: var(--bn-faint); }
.st-bins .bn-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 10px 20px 6px; }
.st-bins .bn-search { width: 260px; max-width: 40vw; border: 1px solid var(--bn-border); background: var(--bn-page); color: var(--bn-ink); padding: 6px 10px; font-size: 12.5px; border-radius: 3px; }
.st-bins .bn-search:focus { border-color: var(--bn-focus); }
.st-bins .bn-btn { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--bn-border); background: transparent; color: var(--bn-ink); font-weight: 650; font-size: 12px; padding: 5px 11px; border-radius: 3px; white-space: nowrap; cursor: pointer; }
.st-bins .bn-btn:hover { background: var(--bn-surface-2); }
.st-bins .bn-btn:disabled { opacity: .45; cursor: default; }
.st-bins .bn-btn[aria-pressed="true"] { background: var(--bn-here-bg); border-color: var(--bn-focus); color: var(--bn-link); }
.st-bins .bn-btn.ok { background: var(--bn-changed); border-color: var(--bn-changed); color: var(--bn-page); }
.st-bins .bn-btn.danger { border-color: var(--bn-danger); color: var(--bn-danger); }
.st-bins .bn-btn.primary { background: var(--bn-btn); border-color: var(--bn-btn); color: var(--bn-on-btn); }
.st-bins .bn-spacer { flex: 1; }
.st-bins .bn-hint { font-size: 11px; color: var(--bn-faint); }
.st-bins .bn-legend { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; padding: 0 20px 10px; font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-lg { display: inline-block; width: 13px; height: 9px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; border: 1.5px solid var(--bn-border); }
.st-bins .bn-lg.here { border-color: var(--bn-focus); background: var(--bn-here-bg); }
.st-bins .bn-lg.pend { border-color: var(--bn-changed); background: var(--bn-changed-bg); }
.st-bins .bn-lg.stale { border-style: dashed; border-color: var(--bn-stale); }
.st-bins .bn-notice { margin: 8px 20px 0; padding: 7px 10px; border: 1px solid var(--bn-border); background: var(--bn-surface); font-size: 12px; border-radius: 3px; }
.st-bins .bn-notice.error { border-color: var(--bn-danger); color: var(--bn-danger); }
.st-bins .bn-mapwrap { flex: 1; min-height: 240px; position: relative; margin: 0 12px 8px; border: 1px solid var(--bn-hair); border-radius: 3px; background: var(--bn-page); overflow: hidden; }
.st-bins .st-canvas2.st-canvas-html { position: absolute; inset: 0; overflow: hidden; cursor: grab; touch-action: none; background: var(--bn-page); }
.st-bins .st-canvas2.st-canvas-html.dragging { cursor: grabbing; }
.st-bins .st-world-html { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
.st-bins .bn-status { display: flex; align-items: center; gap: 16px; padding: 4px 14px; border-top: 1px solid var(--bn-hair); font-size: 11.5px; color: var(--bn-muted); }
.st-bins .bn-live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
body.vscode-high-contrast .st-bins { --bn-border: var(--vscode-contrastBorder, var(--bn-ink)); --bn-glow: none; }
@media (prefers-reduced-motion: reduce) { .st-bins * { transition: none !important; animation: none !important; } }
`;

function createBinsView(env) {
  const { h, send } = env;
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : callback => setTimeout(callback, 16);
  const shell = () => env.getState() || {};
  const webState = env.webState || { get: () => undefined, set() {} };
  const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Where the view is: [] is the system; later levels add { kind, id } nodes.
  const ui = { path: [] };

  // --- chrome: breadcrumb, toolbar, legend, the canvas, a status line ---
  const crumbs = h('nav', { class: 'bn-crumbs', 'aria-label': 'Location' });
  const notices = h('div', { class: 'bn-notices' });
  const back = h('button', { class: 'bn-btn', type: 'button', data: { bins: 'back' }, title: 'Zoom out one level (Esc)' }, 'Back');
  const reset = h('button', { class: 'bn-btn', type: 'button', data: { bins: 'reset' }, title: 'Put every bin back where Yamori placed it' }, 'Reset layout');
  const search = h('input', { id: 'st-map-search', class: 'bn-search', type: 'search', placeholder: 'Find a job, stage, or step…', 'aria-label': 'Find a job, stage, or step', autocomplete: 'off', spellcheck: 'false' });
  const toolbar = h('div', { class: 'bn-toolbar', role: 'toolbar', 'aria-label': 'Map tools' }, search, back, reset);
  const legend = h('div', { class: 'bn-legend' },
    h('span', {}, h('i', { class: 'bn-lg here' }), 'You are here'), h('span', {}, h('i', { class: 'bn-lg pend' }), 'Pending change'), h('span', {}, h('i', { class: 'bn-lg stale' }), 'Needs update'),
    h('span', { class: 'bn-spacer' }), h('span', { class: 'bn-hint' }, 'Drag a bin to rearrange · drag empty space to pan · scroll to zoom'));
  const status = h('div', { class: 'bn-status' }, h('span', { class: 'bn-where' }), h('span', { class: 'bn-spacer' }), h('span', { class: 'bn-hint' }, 'system › job › stage › step › file'));
  const live = h('div', { class: 'bn-live', role: 'status', 'aria-live': 'polite' });
  const canvas = createCanvas({ h, s: env.s, html: true, label: 'Map of the system', minZoom: 0.15, maxZoom: 8, reducedMotion,
    onTap: () => goBack() });
  canvas.onFit = () => fitLevel(true);
  const el = h('div', { class: 'st-bins' }, notices, h('div', { class: 'bn-top' }, crumbs), toolbar, legend, h('div', { class: 'bn-mapwrap' }, canvas.el), status, live);

  const announce = text => { live.textContent = text; };
  const levelName = () => ui.path.length ? ui.path[ui.path.length - 1].kind : 'system';
  function drawCrumbs() {
    const parts = [{ label: 'System', depth: 0 }];
    crumbs.replaceChildren(...parts.flatMap((part, index) => {
      const last = index === parts.length - 1;
      const button = h('button', { type: 'button', class: last ? 'now' : undefined, data: last ? undefined : { bins: 'crumb', depth: part.depth }, 'aria-current': last ? 'location' : undefined }, part.label);
      return index ? [h('span', { class: 'bn-sep', 'aria-hidden': 'true' }, '›'), button] : [button];
    }));
    back.disabled = !ui.path.length;
  }
  function drawNotices() {
    const st = shell();
    notices.replaceChildren(...[st.error ? h('p', { class: 'bn-notice error', role: 'alert' }, st.error) : undefined,
      st.notice ? h('p', { class: 'bn-notice' }, st.notice) : undefined,
      st.busy ? h('p', { class: 'bn-notice', role: 'status' }, st.busy) : undefined].filter(Boolean));
  }
  function drawStatus() {
    status.querySelector('.bn-where').textContent = (shell().repo || 'This project') + '  ·  ' + (ui.path.length ? levelName() : 'System');
  }
  // The current level fills the canvas (32 px padding, as fit).
  function fitLevel(animate = false) {
    const { w, h: height } = canvas.size();
    return canvas.setView({ k: 1, x: 0, y: 0 }, { animate: animate && !reducedMotion(), ms: 280 }).then(() => ({ w, h: height }));
  }
  function goBack() {
    if (!ui.path.length) return;
    ui.path = ui.path.slice(0, -1);
    drawCrumbs(); drawStatus(); void fitLevel(true);
    announce('Showing ' + levelName());
  }
  el.addEventListener('click', event => {
    const target = event.target.closest?.('[data-bins]');
    if (!target) return;
    const what = target.dataset.bins;
    if (what === 'back') goBack();
    else if (what === 'crumb') { ui.path = ui.path.slice(0, Number(target.dataset.depth) || 0); drawCrumbs(); drawStatus(); void fitLevel(true); }
    else if (what === 'reset') { announce('Layout reset'); void fitLevel(true); }
  });
  el.addEventListener('keydown', event => {
    if (event.target?.matches?.('input, textarea')) return;
    if (event.key === 'Escape' || (event.key === 'ArrowLeft' && event.altKey)) { event.preventDefault?.(); goBack(); }
  });

  let mounted = false;
  return {
    el,
    // Shown in the panel (root), kept across shell updates: never rebuilt by render().
    mount(root) {
      if (root.children?.[0] !== el || root.children.length !== 1) root.replaceChildren(el);
      root.classList?.add('st-bins-on');
      this.update();
      if (!mounted) { mounted = true; raf(() => void fitLevel(false)); }
    },
    unmount(root) { root.classList?.remove('st-bins-on'); },
    update() { drawNotices(); drawCrumbs(); drawStatus(); },
    receive(message) { void message; },
    // For tests: where the view is and what it shows.
    probe: () => ({ path: ui.path.slice(), level: levelName(), view: canvas.view, canvas, webState })
  };
}

module.exports = { createBinsView, BINS_STYLE };
