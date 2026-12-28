'use strict';
// The bins map (yamori.map.bins, default on; docs/specs/bins-map-ui-spec.md): Your
// System as a nest of bins, system › job › stage › step › file, on one pan / zoom
// canvas. It speaks the map/* messages of the layered map and nothing else, so it can
// move to packages/web as it is. In the webview these functions come from the page
// script (stagesClient); in Node from their modules.
const { createCanvas } = require('./canvas');
const { BIN_CAPS, groupBins, binGrid, fitRect, pseudoTokens } = require('./bins-group');
const { createInsideView } = require('./inside-view');
const { sourceTokens } = require('./source-syntax');
const { markdownNodes } = require('./markdown');
const { stepSearch } = require('yamori/internal/shared/text');
const { pathOf } = require('./map-view');
const { createAgentView, GECKO_FRAMES, AGENT_VIEW_STYLE } = require('./agent-view');
const { createSearchParty, jobTitle } = require('./search-party');
const { createTimelineView, TIMELINE_STYLE } = require('./timeline-view');
const { createRulesView, RULES_STYLE } = require('./rules-view');
const { createBinsAi } = require('./bins-ai');
const { createBinsProcess } = require('./bins-process');
const { createBinsSearch } = require('./bins-search');
const { createBinsAsks } = require('./bins-asks');
const { createBinsAgents, BINS_AGENTS_STYLE } = require('./bins-agents');
const { BINS_LANDING_STYLE } = require('./bins-landing');
const { BINS_REPLY_STYLE } = require('./bins-reply');
const { BINS_SEND_STYLE } = require('./bins-send');
const { createBinsWorktrees, BINS_WORKTREES_STYLE } = require('./bins-worktrees');
const { createBinsEdges, BINS_EDGES_STYLE } = require('./bins-edges');

// The styles, added to the panel page after STAGES_STYLE. Colours are roles mapped
// onto VS Code tokens (spec §7); no raw hex in the map itself.
const BINS_STYLE = `
#stages-view.st-bins-on:not([hidden]) { padding: 0; overflow: hidden; display: flex; flex-direction: column; min-height: 0; }
.st-bins { flex: 1; min-height: 0; height: 100%; display: flex; flex-direction: column; color: var(--bn-ink); background: var(--bn-chrome); font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; font-size: 12px; letter-spacing: -.003em; color-scheme: dark;
  /* Cool obsidian, pinned so VS Code's warm editor gray and the reader's charcoal cannot wash the map. Paper and high contrast override below. */
  --bn-page: #0d0f13;
  --bn-ink: #e6ebf5;
  --bn-muted: #8b94a8;
  --bn-faint: #5c6578;
  --bn-chrome: #13161d;
  --bn-surface: #13161d;
  --bn-surface-2: #191d26;
  --bn-border: #2c3344;
  --bn-hair: #232836;
  --bn-grid: radial-gradient(circle, #2a3142 1px, transparent 1.15px);
  --bn-shadow: 0 1px 2px rgba(0, 0, 0, .28);
  --bn-popover: 0 16px 40px rgba(0, 0, 0, .5), 0 0 0 1px rgba(0, 0, 0, .3);
  --bn-focus: #58b6f5; --bn-link: #58b6f5;
  --bn-out: #e5a93c;
  --bn-changed: #e5a93c; --bn-stale: #e5a93c; --bn-danger: var(--st-del, #e0706a); --bn-add: var(--st-add, #6cd294); --bn-del: var(--st-del, #e0706a);
  --bn-changed-bg: color-mix(in srgb, var(--bn-changed) 14%, transparent); --bn-changed-ring: color-mix(in srgb, var(--bn-changed) 45%, transparent);
  --bn-here-bg: color-mix(in srgb, var(--bn-focus) 14%, #191d26);
  --bn-btn: #58b6f5; --bn-on-btn: #0d2230;
  --bn-mono: 'JetBrains Mono', 'Geist Mono', var(--vscode-editor-font-family, ui-monospace), Menlo, monospace;
  --bn-glow: 0 0 0 1px var(--bn-changed-ring), 0 0 26px color-mix(in srgb, var(--bn-changed) 20%, transparent);
  --av-cyan: #58b6f5; --av-amber: #e5a93c; --av-mint: #6cd294; }
body:has(#stages-view.st-bins-on) { background: #0d0f13; }
body.vscode-high-contrast .st-bins, body.vscode-high-contrast-light .st-bins { color-scheme: light dark; --bn-page: var(--vscode-editor-background); --bn-chrome: var(--vscode-sideBar-background, var(--bn-page)); --bn-surface: var(--vscode-editorWidget-background, var(--bn-page)); --bn-surface-2: var(--vscode-editorWidget-background, var(--bn-page)); --bn-ink: var(--vscode-editor-foreground); --bn-muted: var(--vscode-descriptionForeground, var(--bn-ink)); --bn-faint: var(--bn-muted); --bn-focus: var(--vscode-focusBorder, var(--bn-ink)); --bn-link: var(--vscode-textLink-foreground, var(--bn-focus)); --bn-grid: none; --bn-hair: var(--bn-border); --bn-border: var(--vscode-contrastBorder, var(--bn-ink)); }
body.vscode-high-contrast:has(#stages-view.st-bins-on), body.vscode-high-contrast-light:has(#stages-view.st-bins-on) { background: var(--vscode-editor-background); }
.st-bins { --bn-r: 8px; --bn-r-lg: 12px; --bn-gutter: 16px; container-type: inline-size; line-height: 1.45; }
.st-bins button, .st-bins input, .st-bins textarea { font: inherit; color: inherit; }
.st-bins :focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; }
.st-bins .bn-top { position: relative; z-index: 40; overflow: visible; display: flex; align-items: center; gap: 10px; min-width: 0; min-height: 40px; padding: 0 10px 0 8px; border-bottom: 1px solid var(--bn-hair); background: var(--bn-chrome); }
.st-bins .bn-headbranch { flex: none; display: inline-flex; align-items: center; gap: 6px; max-width: 260px; height: 24px; padding: 0 8px; border: 1px solid var(--bn-hair); border-radius: 5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 500 11.5px/1 var(--bn-mono); color: var(--bn-ink); background: var(--bn-page); }
.st-bins .bn-headbranch[hidden] { display: none; }
.st-bins .bn-headbranch i { font-style: normal; color: var(--av-cyan, #72e4ff); }
.st-bins .bn-crumbs { flex: 1; display: flex; align-items: center; flex-wrap: wrap; gap: 0 6px; color: var(--bn-muted); min-width: 0; overflow-wrap: anywhere; }
.st-bins .bn-crumbs button { background: none; border: 0; padding: 4px 3px; color: inherit; cursor: pointer; border-radius: 4px; text-align: left; }
.st-bins .bn-crumbs button:hover { background: var(--bn-surface-2); color: var(--bn-ink); }
.st-bins .bn-crumbs .now { color: var(--bn-ink); font-weight: 680; }
.st-bins .bn-crumbs .bn-sep { color: var(--bn-faint); }
.st-bins .bn-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 0 var(--bn-gutter) 10px; }
.st-bins .bn-modes, .st-bins .bn-toolbar-actions, .st-bins .bn-zoom, .st-bins .bn-status-tools { display: flex; align-items: center; gap: 4px; }
.st-bins .bn-modes { border: 1px solid var(--bn-hair); padding: 3px; border-radius: 10px; background: var(--bn-page); }
.st-bins .bn-toolbar-actions { position: relative; margin-left: auto; flex-wrap: wrap; }
.st-bins .bn-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 32px; border: 1px solid transparent; background: transparent; color: var(--bn-ink); font-size: 12.5px; font-weight: 600; padding: 4px 10px; border-radius: var(--bn-r); white-space: nowrap; cursor: pointer; transition: background-color .16s ease, border-color .16s ease; }
.st-bins .bn-btn:hover:not(:disabled) { background: var(--bn-surface-2); }
.st-bins .bn-btn:active:not(:disabled) { background: var(--bn-border); }
.st-bins .bn-btn:disabled { opacity: .5; cursor: default; }
.st-bins .bn-btn[hidden], .st-bins .bn-zoom[hidden], .st-bins .bn-legend[hidden] { display: none; }
.st-bins .bn-btn[aria-pressed="true"], .st-bins .bn-btn.comparing { background: var(--bn-here-bg); color: var(--bn-link); }
.st-bins .bn-modes .bn-btn { min-height: 28px; color: var(--bn-muted); padding: 3px 9px; border-radius: 7px; }
.st-bins .bn-modes .bn-btn[aria-pressed="true"] { color: var(--bn-ink); background: var(--bn-surface-2); border-color: var(--bn-border); box-shadow: var(--bn-shadow); }
.st-bins .bn-btn.ok { background: var(--bn-add); border-color: var(--bn-add); color: #0d0f13; }
.st-bins .bn-btn.danger { border-color: var(--bn-danger); color: var(--bn-danger); }
.st-bins .bn-btn.primary { background: var(--bn-btn); border-color: var(--bn-btn); color: var(--bn-on-btn); }
.st-bins .bn-btn.primary:hover:not(:disabled) { background: color-mix(in oklch, var(--bn-btn) 84%, var(--bn-on-btn)); }
.st-bins .bn-icon-btn { padding: 0; width: 26px; height: 26px; min-height: 26px; flex: none; border-radius: 5px; }
.st-bins .bn-btn svg { flex: none; }
.st-bins .bn-pl-confirm { font-size: 12.5px; color: var(--bn-ink); max-width: 46ch; }
.st-bins .bn-spacer { flex: 1; }
.st-bins .bn-hint { font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-searchwrap { position: relative; display: flex; align-items: center; flex: 1 1 180px; min-width: 0; max-width: 34rem; }
.st-bins .bn-searchwrap > svg { position: absolute; left: 10px; pointer-events: none; color: var(--bn-muted); }
.st-bins .bn-search { width: 100%; height: 26px; box-sizing: border-box; border: 1px solid var(--bn-hair); background: var(--bn-page); color: var(--bn-ink); padding: 0 28px 0 28px; font-size: 12px; border-radius: 5px; }
.st-bins .bn-search::placeholder { color: var(--bn-muted); }
.st-bins .bn-search-key { position: absolute; right: 6px; padding: 0 5px; line-height: 15px; font: 500 10.5px/15px var(--bn-mono); color: var(--bn-muted); background: var(--bn-surface); border: 1px solid var(--bn-border); border-radius: 3px; pointer-events: none; }
.st-bins .bn-searchwrap:focus-within .bn-search { border-color: color-mix(in oklch, var(--av-cyan, #5cc8ff) 55%, var(--bn-hair)); box-shadow: 0 0 0 2px color-mix(in oklch, var(--av-cyan, #5cc8ff) 16%, transparent); }
.st-bins .bn-searchwrap:focus-within .bn-search-key { display: none; }
.st-bins .bn-legend { position: relative; }
.st-bins .bn-legend summary { padding: 6px; cursor: pointer; white-space: nowrap; border-radius: 4px; }
.st-bins .bn-legend-body { position: absolute; right: 0; bottom: calc(100% + 8px); z-index: 35; width: min(218px, 65cqi); display: grid; gap: 8px; padding: 12px; border: 1px solid var(--bn-border); border-radius: var(--bn-r); background: var(--bn-surface); box-shadow: var(--bn-popover); }
.st-bins .bn-legend-body p { margin: 4px 0 0; padding-top: 8px; border-top: 1px solid var(--bn-border); }
.st-bins .bn-lg { display: inline-block; width: 11px; height: 8px; border-radius: 3px; margin-right: 8px; border: 1.5px solid var(--bn-border); }
.st-bins .bn-lg.here { border-color: var(--bn-focus); background: var(--bn-here-bg); }
.st-bins .bn-lg.stale { border-style: dashed; border-color: var(--bn-stale); }
.st-bins .bn-notice { margin: 8px 20px 0; padding: 7px 10px; border: 1px solid var(--bn-border); background: var(--bn-surface); font-size: 12px; border-radius: 3px; }
.st-bins .bn-notes-move { display: grid; gap: 6px; }
.st-bins .bn-notes-move p { margin: 0; }
.st-bins .bn-notes-move-row { display: flex; flex-wrap: wrap; gap: 6px; }
.st-bins .bn-notice.error { border-color: var(--bn-danger); color: var(--bn-danger); }
.st-bins .bn-status-context { display: flex; align-items: center; gap: 12px; flex: 1 1 12ch; min-width: 0; min-height: 0; }
.st-bins .bn-prediction[hidden], .st-bins .bn-pred-clock[hidden], .st-bins .bn-pred-time[hidden] { display: none; }
.st-bins .bn-suggestions { min-height: 38px; padding-inline: 14px; gap: 8px; color: var(--bn-ink); background: var(--bn-changed-bg); border-color: var(--bn-changed-ring); font-size: 14px; }
.st-bins .bn-suggestions svg { color: var(--bn-ink); }
.st-bins .bn-prediction { position: absolute; z-index: 4; inset-inline-start: 10px; bottom: 10px; box-sizing: border-box; width: fit-content; max-width: min(292px, calc(100% - 20px)); min-height: 46px; display: flex; align-items: center; gap: 4px; padding: 4px 4px 5px 10px; border-radius: 10px; border: 1px solid var(--bn-changed-ring); background: color-mix(in oklch, var(--bn-changed) 9%, var(--bn-page)); box-shadow: 0 3px 12px rgb(0 0 0 / .18); }
.st-bins .bn-pred-time { margin-inline-start: 6px; font-variant-numeric: tabular-nums; }
@media (prefers-reduced-motion: no-preference) { .st-bins .bn-prediction:not([hidden]) { animation: bn-guide-in .18s ease-out; } }
@keyframes bn-guide-in { from { opacity: 0; transform: translateY(4px); } }
.st-bins .bn-pred-follow { min-width: 0; flex: 1; display: flex; align-items: center; gap: 9px; text-align: start; padding: 0; border: 0; border-radius: 5px; background: transparent; cursor: pointer; }
.st-bins .bn-pred-copy { display: grid; min-width: 0; flex: 1; }
.st-bins .bn-pred-by { font-size: 11.5px; font-weight: 600; color: var(--bn-muted); }
.st-bins .bn-pred-title { font-size: 14px; font-weight: 650; line-height: 1.3; color: var(--bn-ink); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
.st-bins .bn-pred-action { flex: none; display: inline-flex; align-items: center; gap: 3px; padding: 6px 9px; border-radius: 6px; background: var(--bn-btn); color: var(--bn-on-btn); font-size: 12px; font-weight: 650; }
.st-bins .bn-pred-follow:hover .bn-pred-action { background: color-mix(in oklch, var(--bn-btn) 85%, var(--bn-on-btn)); }
.st-bins .bn-pred-message { flex: 1; line-height: 1.35; }
.st-bins .bn-pred-close { flex: none; display: grid; place-items: center; width: 28px; min-height: 32px; background: transparent; color: var(--bn-muted); border: 0; border-radius: 6px; cursor: pointer; }
.st-bins .bn-pred-close:hover { background: var(--bn-surface-2); color: var(--bn-ink); }
.st-bins .bn-pred-clock { position: absolute; bottom: 0; left: 10px; right: 10px; height: 2px; background: var(--bn-changed); transform-origin: left; animation: bn-guide-clock 12s linear forwards; }
@keyframes bn-guide-clock { to { transform: scaleX(0); } }
.st-bins .bn-bin.bn-predicted { outline: 2px dashed var(--bn-changed); outline-offset: 2px; }
.st-bins .bn-bin.bn-predicted:focus-visible { outline: 2px solid var(--bn-focus); }
@container (max-width: 680px) {
  .st-bins .bn-top { flex-wrap: wrap; }
}
@container (max-width: 480px) { .st-bins .bn-status-context { flex-basis: 100%; } .st-bins .bn-status-tools { margin-left: auto; } }
.st-bins .bn-mapwrap { flex: 1; min-height: 0; position: relative; margin: 0; border: 0; border-radius: 0; background: var(--bn-page); overflow: hidden; }
.st-bins .st-canvas2.st-canvas-html { position: absolute; inset: 0; overflow: hidden; cursor: grab; touch-action: none; background: var(--bn-grid) 0 0 / 22px 22px var(--bn-page); }
.st-bins .st-canvas2.st-canvas-html.dragging { cursor: grabbing; }
.st-bins .st-world-html { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
.st-bins .bn-status { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; column-gap: 12px; min-height: 22px; padding: 0 8px 0 10px; border-top: 1px solid var(--bn-hair); background: var(--bn-chrome); font-size: 11px; color: var(--bn-muted); }
/* The footer: the project name, then each fact after a hairline ("ledgerly │ Past sessions indexed · 223"). */
.st-bins .bn-status-where { display: inline-flex; align-items: center; min-width: 0; overflow: hidden; line-height: 14px; white-space: nowrap; }
.st-bins .bn-status-where > * + * { margin-left: 9px; padding-left: 9px; border-left: 1px solid var(--bn-hair); }
.st-bins .bn-status-repo { font-family: var(--bn-mono); color: var(--bn-ink); }
.st-bins .bn-status-ok, .st-bins .bn-status-idx { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.st-bins .bn-status-ok::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--av-mint, #6cd294); opacity: .85; }
.st-bins .bn-status-tools .bn-btn, .st-bins .bn-zoom .bn-btn { min-height: 18px; height: 18px; padding: 0 6px; border-radius: 3px; font-size: 11px; font-weight: 450; color: var(--bn-muted); }
.st-bins .bn-zoom .bn-icon-btn { width: 18px; min-height: 18px; }
.st-bins .bn-zoom .bn-btn { min-height: 28px; }
.st-bins .bn-zoom .bn-icon-btn { width: 28px; }
.st-bins .bn-zoom-value { min-width: 4ch; text-align: center; font-variant-numeric: tabular-nums; }
.st-bins .bn-live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.st-bins .bn-bin { position: absolute; box-sizing: border-box; display: flex; flex-direction: column; gap: 5px; overflow: hidden; padding: 11px 13px 10px; background: var(--bn-surface); border: 1px solid var(--bn-border); border-radius: 3px; color: var(--bn-ink); text-align: left; cursor: pointer; transform-origin: 0 0;
  transition: left .2s ease, top .2s ease, box-shadow .2s ease, border-color .15s ease, background-color .15s ease, opacity .2s ease; }
.st-bins .bn-bin:hover { border-color: color-mix(in srgb, var(--bn-ink) 32%, var(--bn-border)); background: color-mix(in srgb, var(--bn-ink) 3%, var(--bn-surface)); }
.st-bins .bn-bin:focus-visible { outline: 1px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-kicker { font: 600 10.5px/1.6 var(--bn-mono); letter-spacing: .08em; text-transform: uppercase; color: var(--bn-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.st-bins .bn-head { display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: baseline; min-width: 0; }
.st-bins .bn-head > .bn-title { flex: 1 1 60%; }
.st-bins .bn-badges { flex-wrap: wrap; justify-content: flex-end; }
.st-bins .bn-title { font-weight: 650; font-size: 14.5px; line-height: 1.25; letter-spacing: -.01em; color: var(--bn-ink); min-width: 0; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.st-bins .bn-gist { font-size: 12.5px; line-height: 1.45; color: var(--bn-muted); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.st-bins .bn-meta { display: flex; gap: 8px; align-items: center; margin-top: auto; font-size: 11px; color: var(--bn-muted); white-space: nowrap; min-width: 0; }
.st-bins .bn-file { font-family: var(--bn-mono); font-size: 11px; overflow: hidden; text-overflow: ellipsis; }
.st-bins .bn-badges { margin-left: auto; display: flex; gap: 6px; flex: none; align-items: center; }
.st-bins .bn-badge { font-weight: 600; font-size: 10.5px; line-height: 1; padding: 3px 6px; border-radius: 2px; border: 1px solid var(--bn-border); color: var(--bn-muted); white-space: nowrap; background: transparent; }
.st-bins .bn-badge.here { border-color: var(--bn-focus); color: var(--bn-link); background: var(--bn-here-bg); }
.st-bins .bn-badge.stale { border-color: var(--bn-stale); color: var(--bn-stale); border-style: dashed; }
/* An update on its way in the background: quiet, with a slow pulse. */
.st-bins .bn-badge.soon { color: var(--bn-muted); display: inline-flex; align-items: center; gap: 5px; }
.st-bins .bn-badge.soon::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--bn-stale); opacity: .7; animation: bn-soon 2.4s ease-in-out infinite; }
@keyframes bn-soon { 50% { opacity: .2; } }
.st-bins .bn-logic-sheet { padding: 16px 22px; gap: 12px; }
.st-bins .bn-logic-sheet .bn-sheet-head { cursor: default; }
.st-bins .bn-logic-sheet .bn-sheet-title { font-size: 24px; letter-spacing: -.035em; overflow-wrap: anywhere; }
.st-bins .bn-logic-purpose { margin: 0; max-width: 72ch; font-size: 14px; }
.st-bins .bn-logic-sheet .bn-meta { margin: 0; flex-wrap: wrap; white-space: normal; overflow-wrap: anywhere; }
.st-bins .bn-logic-heading { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 6px 12px; }
.st-bins .bn-logic-heading h3 { margin: 0; }
.st-bins .bn-logic-tabs { display: flex; width: fit-content; flex-wrap: wrap; gap: 3px; border: 1px solid var(--bn-hair); border-radius: 9px; padding: 3px; background: var(--bn-page); }
.st-bins .bn-logic-tabs .bn-btn { min-height: 28px; padding: 4px 10px; color: var(--bn-muted); }
.st-bins .bn-logic-tabs .bn-btn[aria-pressed="true"] { color: var(--bn-ink); background: var(--bn-surface-2); border-color: var(--bn-border); box-shadow: var(--bn-shadow); }
.st-bins .bn-logic-count { color: var(--bn-stale); font-variant-numeric: tabular-nums; }
.st-bins .bn-logic-content { min-height: 0; flex: 1; overflow: auto; padding: 12px 3px 12px; border-top: 1px solid var(--bn-hair); overscroll-behavior: contain; touch-action: pan-y; }
.st-bins .bn-logic-content[hidden] { display: none; }
.st-bins .bn-pseudocode-split { display: grid; grid-template-columns: minmax(0, 1fr); flex: 1; min-height: 0; }
.st-bins .bn-pseudocode-split[hidden], .st-bins .bn-function-pane[hidden] { display: none; }
.st-bins .bn-pseudocode-split.has-reference { grid-template-columns: minmax(0, 1fr) minmax(220px, 32%); gap: 14px; }
.st-bins .bn-pseudocode-split.has-source { grid-template-columns: minmax(0, 1fr) minmax(290px, 48%); }
.st-bins .bn-source-meta { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 5px 12px; margin: 4px 0 8px; }
.st-bins .bn-source-location { font: 11.5px/1.4 var(--bn-mono); color: var(--bn-muted); }
.st-bins .bn-source-code { overflow-x: auto; max-width: 100%; padding: 5px 0; border-radius: var(--bn-r); border: 1px solid var(--bn-hair); background: var(--bn-chrome); font: 12px/1.6 var(--bn-mono); }
.st-bins .bn-source-lines { width: max-content; min-width: 100%; }
.st-bins .bn-source-row { display: grid; grid-template-columns: 5ch 1fr; gap: 10px; padding: 0 8px; }
.st-bins .bn-source-row { transition: background-color .16s ease-out; }
.st-bins .bn-source-row:hover { background: var(--bn-surface-2); }
.st-bins .bn-source-row.is-match { background: var(--bn-here-bg); }
.st-bins .bn-pseudocode-split.has-source.has-expanded-source { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
.st-bins .bn-pseudocode-split.has-expanded-source > .bn-doc { display: none; }

.st-bins .bn-value-work { display: grid; grid-template-columns: minmax(145px, 21%) minmax(0, 1fr); gap: 16px; align-items: start; }
.st-bins .bn-value-picker { display: grid; gap: 6px; min-width: 0; }
.st-bins .bn-value-picker input { min-width: 0; width: 100%; padding: 6px 8px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r); background: var(--bn-page); }
.st-bins .bn-value-list { display: grid; gap: 3px; max-height: min(44vh, 440px); overflow: auto; overscroll-behavior: contain; }
.st-bins .bn-value-list [hidden] { display: none; }
.st-bins .bn-value-option { display: flex; align-items: baseline; justify-content: space-between; width: 100%; gap: 6px; text-align: left; white-space: normal; overflow-wrap: anywhere; }
.st-bins .bn-value-option code, .st-bins .bn-value-node code { font-family: var(--bn-mono); }
.st-bins .bn-value-option small { flex: none; color: var(--bn-muted); }
.st-bins .bn-value-inner { min-width: 0; display: grid; gap: 10px; }
.st-bins .bn-value-trail { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 11px; }
.st-bins .bn-value-trail > * { overflow-wrap: anywhere; }
.st-bins .bn-value-result { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; align-items: start; }
.st-bins .bn-value-result.with-source { grid-template-columns: minmax(0, 1.65fr) minmax(175px, 1fr); }
.st-bins .bn-value-graph { display: grid; grid-template-columns: minmax(0, 1fr) minmax(68px, .68fr) minmax(0, 1fr); gap: 8px; align-items: start; min-width: 0; }
.st-bins .bn-value-lane { display: grid; gap: 6px; min-width: 0; }
.st-bins .bn-value-lane h3, .st-bins .bn-value-source h3 { margin: 0 0 3px; font-size: 12px; }
.st-bins .bn-value-node { position: relative; display: grid; gap: 4px; padding: 10px 8px; margin-top: 20px; border: 1px solid var(--bn-focus); border-radius: var(--bn-r); background: var(--bn-here-bg); font-weight: 650; text-align: center; overflow-wrap: anywhere; animation: bn-value-in .2s ease-out; }
.st-bins .bn-value-node::before, .st-bins .bn-value-node::after { content: ''; position: absolute; width: 8px; top: 50%; border-top: 1px solid var(--bn-focus); }
.st-bins .bn-value-node::before { right: 100%; }
.st-bins .bn-value-node::after { left: 100%; }
.st-bins .bn-value-node small { font-weight: 400; color: var(--bn-muted); }
.st-bins .bn-value-edge { display: grid; border: 1px solid var(--bn-hair); border-radius: var(--bn-r); background: var(--bn-page); min-width: 0; transition: border-color .15s ease-out, background-color .15s ease-out; }
.st-bins .bn-value-edge.indirect { border-style: dashed; }
.st-bins .bn-value-edge.selected, .st-bins .bn-value-edge:has(.bn-value-edge-main:hover) { border-color: var(--bn-focus); background: var(--bn-here-bg); }
.st-bins .bn-value-edge-main { display: grid; gap: 4px; width: 100%; min-width: 0; padding: 9px; border: 0; border-radius: inherit; background: transparent; color: var(--bn-ink); text-align: left; font: inherit; cursor: pointer; overflow-wrap: anywhere; }
.st-bins .bn-value-edge strong { font-size: 11.5px; }
.st-bins .bn-value-edge small { color: var(--bn-muted); }
.st-bins .bn-value-edge-cite { color: var(--bn-link); font-size: 11px; }
.st-bins .bn-value-edge .bn-value-edge-follow { padding: 7px 9px; border-top: 1px solid var(--bn-hair); font-size: 11px; overflow-wrap: anywhere; }
.st-bins .bn-value-source { min-width: 0; display: grid; gap: 6px; padding: 8px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r); background: var(--bn-page); }
.st-bins .bn-value-source .bn-source-code { max-height: min(36vh, 360px); overflow: auto; }
.st-bins .bn-value-source.expanded { grid-column: 1 / -1; }
.st-bins .bn-value-result:has(.bn-value-source.expanded) { grid-template-columns: minmax(0, 1fr); }
.st-bins .bn-value-source-meta { display: flex; gap: 8px; flex-wrap: wrap; justify-content: space-between; align-items: baseline; }
.st-bins .bn-value-source-context { margin: 0; color: var(--bn-muted); overflow-wrap: anywhere; }
/* Viewport-sized layer so a pin stays readable while the map zooms underneath it. */
.st-bins .bn-yamori { position: absolute; inset: 0; z-index: 5; pointer-events: none; --yamori-accent: var(--av-mint, #6cd294); }
.st-bins .bn-yamori[hidden], .st-bins .bn-yamori-pin[hidden], .st-bins .bn-yamori-trail[hidden] { display: none; }
.st-bins .bn-yamori-trail { position: absolute; inset: 0; width: 100%; height: 100%; overflow: hidden; fill: none; stroke: var(--yamori-accent); stroke-width: 1.2; opacity: .57; }
.st-bins .bn-yamori-trail path { stroke-dasharray: 3 5; }
.st-bins .bn-yamori-trail .bn-yamori-edge { stroke-dasharray: none; stroke-width: 1.8; }
.st-bins .bn-yamori-edge[hidden] { display: none; }
.st-bins .bn-yamori-trail circle { fill: var(--yamori-accent); stroke: var(--bn-page); }
.st-bins .bn-yamori-dock { position: absolute; right: 14px; bottom: 14px; box-sizing: border-box; max-width: calc(100% - 28px); display: flex; align-items: flex-end; gap: 14px; pointer-events: none; }
.st-bins .bn-yamori-dock > button { flex: none; pointer-events: auto; }
.st-bins .bn-yamori-dock .bn-btn { min-height: 37px; gap: 7px; padding: 3px 10px 3px 5px; border-radius: 12px; background: var(--bn-surface); color: var(--bn-ink); box-shadow: 0 3px 12px #0003; }
.st-bins .bn-yamori-dock .bn-btn:hover { border-color: var(--yamori-accent); }
/* Sprite strip: resting, six crawling poses, blinking. */
.st-bins .bn-yamori-gecko { display: inline-block; flex: none; width: 32px; height: 24px; image-rendering: pixelated; transform-origin: 50% 50%; background: 0 0 / 800% 100% no-repeat url("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAANAAAAAUCAYAAAD83bPWAAACNElEQVR42u2aO04EMQyG9wj0iJYbcAA4DwU3oaGmoqPhFByAg0BFyyAjWYqCk9jxYza7thStlp3xN/ljk2TiwyEtLS0tLS0tLe3c7O37dcN2Skxvxin0IePa4ObL25vt/uNpg8+IBwTOLFPK8WRY+e/pGMGwSNKoRI+Ia9HN8Pvd88MUZOYBkcdlapJ0tl/R/ns6WnFGDG2SSnxoki0irkUOcDZotb05KBhXDG1/uIOr5XD0GzFa9+zBOZV4E4sGwQkNAgY+v37et3qJNQpwZHhx8DdvDidhrTijMZrhjMbbmxMRb7Oc0jfJGQVf2dBh3QB2cX3112poj9PKcg1H8l9lBU7k+PQSZUWOu269zlCZSH0vWwkq15tRnNHssBonUjeKtSrHWre6/ZuBSlidkZRjuL51DUytnE55clqircqJ0I1aVq/MsdatmUT12y38Tk1nnOykprwoDiXaypzI8aGCe2VOqG4lYAQs/9ZaQwLo8+Wxuc715NQDszoncnxaM8SqHGvdoPX6w3otWW++ehsyyUaO8/qQw6EEOzaOhW6UDw6Lu6eL5hxTvM1yRIdO9TUzZxkzB3XcM6DWHsWTI9ENlw9S3SQHjyUrgqM500ItPOMtLK4lp7YW5SLep90cP5xBtNRNUykh0WP2jEmqRZ2sHmU22lgIi2uJgBaBN/ITwbCoybJ6Tg8GBgXnXm2toqcGGv9hcS0R0KoY0LtoMaJw8dirrM+9kn2PuE5LS0tLS7O3X8PVUM+h3hD7AAAAAElFTkSuQmCC"); }
.st-bins .bn-yamori-dock button:is(:hover, :focus-visible) .bn-yamori-gecko { animation: bn-yamori-peek 570ms steps(1, end); }
.st-bins .bn-yamori[data-working="true"] .bn-yamori-dock .bn-yamori-gecko { animation: bn-yamori-thinking 2.6s steps(1, end) infinite; }
.st-bins .bn-yamori:is(.is-visiting, .is-out, .is-perched) .bn-yamori-dock .bn-yamori-gecko { opacity: 0; animation: none; }
.st-bins .bn-yamori-traveller { position: absolute; display: grid; inset: 0 auto auto 0; z-index: 2; pointer-events: none; transform-origin: 50% 50%; }
.st-bins .bn-yamori-traveller[hidden] { display: none; }
@keyframes bn-yamori-peek { 0%, 100% { background-position: 0 0; transform: none; } 19% { transform: translateY(-2px) rotate(-7deg); } 57% { transform: translateY(-1px); background-position: 100% 0; } 72% { background-position: 0 0; transform: translateY(-1px); } }
@keyframes bn-yamori-thinking { 0%, 100% { background-position: 0 0; } 46% { background-position: 100% 0; } 50% { background-position: 0 0; } }
.st-bins .bn-yamori-count:empty { display: none; }
.st-bins .bn-yamori-step { margin-inline-start: auto; padding: 0 2px; width: 22px; height: 20px; flex: none; border: 0; border-radius: 4px; background: transparent; color: var(--bn-changed); cursor: pointer; opacity: 0; }
.st-bins .bn-yamori-step svg { width: 15px; height: 15px; vertical-align: middle; }
.st-bins .bn-bin:hover .bn-yamori-step, .st-bins .bn-bin:focus-within .bn-yamori-step, .st-bins .bn-yamori-step[aria-expanded="true"] { opacity: 1; }
.st-bins .bn-yamori-step:hover { background: var(--bn-changed-bg); }
@media (hover: none) { .st-bins .bn-yamori-step { opacity: 1; } }
.st-bins .bn-yamori-count { min-width: 15px; text-align: center; font-size: 10px; color: var(--yamori-accent); font-variant-numeric: tabular-nums; }
.st-bins .bn-yamori-pin { position: absolute; top: 0; left: 0; box-sizing: border-box; width: min(282px, calc(100% - 24px)); max-height: calc(100% - 62px); overflow: auto; overscroll-behavior: contain; pointer-events: auto; padding: 11px 13px 12px; border: 1px solid color-mix(in srgb, var(--yamori-accent) 30%, var(--bn-border)); border-radius: 13px; background: var(--bn-surface); box-shadow: 0 8px 27px #0004; color: var(--bn-ink); }
.st-bins .bn-yamori-pin.show-evidence, .st-bins .bn-yamori-pin.show-reference { width: min(410px, calc(100% - 24px)); }
.st-bins .bn-yamori-pin.show-guide { width: min(470px, calc(100% - 24px)); }
.st-bins .bn-yamori-guide { display: grid; gap: 9px; margin-top: 12px; padding-top: 11px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-yamori-pin .bn-yamori-intro,
.st-bins .bn-yamori-pin .bn-yamori-guide p { margin: 0; font-size: 13px; line-height: 1.55; color: var(--bn-ink); overflow-wrap: anywhere; }
.st-bins .bn-yamori-pin .bn-yamori-intro { margin-top: 6px; }
.st-bins .bn-yamori-evidence h4 { margin: 0; font-size: 13px; font-weight: 650; }
.st-bins .bn-yamori-inline { padding: 0; border: 0; color: var(--bn-link); background: none; cursor: pointer; text-decoration: underline dotted; text-underline-offset: 3px; overflow-wrap: anywhere; }
.st-bins .bn-yamori-inline:hover, .st-bins .bn-yamori-inline[aria-pressed="true"] { text-decoration-style: solid; }
.st-bins .bn-yamori-references { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 9px; }
.st-bins .bn-yamori-ref-chip { min-height: 25px; max-width: 100%; padding: 2px 7px; font-size: 11px; white-space: normal; overflow-wrap: anywhere; }
.st-bins .bn-yamori-ref-chip svg { width: 13px; height: 13px; flex: none; }
.st-bins .bn-yamori-ref-chip[aria-pressed="true"] { border-color: var(--bn-focus); color: var(--bn-link); }
.st-bins .bn-yamori-context { display: grid; gap: 6px; margin-top: 11px; padding: 10px 0 0; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-yamori-context h4 { margin: 0; font-size: 13px; overflow-wrap: anywhere; }
.st-bins .bn-yamori-context .bn-yamori-note-actions { align-items: baseline; justify-content: space-between; flex-wrap: nowrap; }
.st-bins .bn-yamori-context .bn-yamori-path { font: 11px/1.4 var(--bn-mono); overflow-wrap: anywhere; color: var(--bn-muted); }
.st-bins .bn-yamori-context pre { max-height: 28vh; margin: 0; padding: 8px; background: var(--bn-page); border: 1px solid var(--bn-hair); border-radius: 6px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--bn-ink); font: 12px/1.55 var(--bn-mono); }
.st-bins .bn-yamori-context-links { display: grid; gap: 4px; justify-items: start; }
.st-bins .bn-yamori-context .bn-link { font-size: 11px; text-align: start; }
.st-bins .bn-yamori-note-actions { display: flex; flex-wrap: wrap; gap: 4px 10px; }
.st-bins .bn-yamori-note-actions .bn-link[aria-expanded="true"] { color: var(--bn-ink); }
.st-bins .bn-yamori-pin:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -2px; }
.st-bins .bn-yamori-paper { animation: bn-yamori-settle 270ms cubic-bezier(.2,.7,.2,1) both; }
@keyframes bn-yamori-settle { from { opacity: .22; transform: translateY(7px) scale(.98); } to { opacity: 1; transform: none; } }
.st-bins .bn-yamori-bar, .st-bins .bn-yamori-actions, .st-bins .bn-yamori-pages { display: flex; align-items: center; gap: 7px; }
.st-bins .bn-yamori-bar { justify-content: space-between; margin-bottom: 5px; }
.st-bins .bn-yamori-pin.show-guide .bn-yamori-bar { position: sticky; top: -11px; z-index: 1; padding-block: 5px; margin-block-start: -5px; background: var(--bn-surface); }
.st-bins .bn-yamori-guide, .st-bins .bn-yamori-evidence h4 { scroll-margin-top: 39px; }
.st-bins .bn-yamori-handle { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; min-height: 24px; padding: 0 1px; border: 0; color: var(--bn-muted); background: none; text-align: left; font-size: 11px; font-weight: 600; line-height: 1.3; cursor: grab; touch-action: none; user-select: none; }
.st-bins .bn-yamori-handle:hover { color: var(--bn-ink); }
.st-bins .bn-yamori-pin.dragging .bn-yamori-handle { cursor: grabbing; }
.st-bins .bn-yamori-icon { display: inline-grid; place-items: center; flex: none; width: 26px; height: 26px; padding: 0; }
.st-bins .bn-yamori-icon svg, .st-bins .bn-yamori-handle svg { width: 14px; height: 14px; }
.st-bins .bn-yamori-pin h3 { margin: 0; font-size: 15px; line-height: 1.25; letter-spacing: -.012em; overflow-wrap: anywhere; }
.st-bins .bn-yamori-pin p { margin: 6px 0 0; font-size: 12px; line-height: 1.5; color: var(--bn-muted); overflow-wrap: anywhere; }
.st-bins .bn-yamori-actions { margin-top: 9px; justify-content: space-between; }
.st-bins .bn-yamori-actions .bn-link { font-size: 11px; }
.st-bins .bn-yamori-pages { color: var(--bn-muted); font-size: 10px; font-variant-numeric: tabular-nums; }
.st-bins .bn-yamori-evidence { display: grid; gap: 8px; min-width: 0; margin-top: 10px; padding-top: 9px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-yamori-evidence section { min-width: 0; }
.st-bins .bn-yamori-cite { display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px 7px; padding-bottom: 4px; font-size: 11px; overflow-wrap: anywhere; }
.st-bins .bn-yamori-evidence .bn-source-code { max-width: 100%; max-height: 17vh; }
.st-bins.bn-still .bn-yamori .bn-yamori-gecko, .st-bins.bn-still .bn-yamori-paper { animation: none !important; }
.st-bins.bn-still .bn-yamori:is(.is-visiting, .is-out) .bn-yamori-dock .bn-yamori-gecko { opacity: 1; }
.st-bins.bn-still .bn-yamori-traveller { display: none; }
@media (prefers-reduced-motion: reduce) {
  .st-bins .bn-yamori-gecko, .st-bins .bn-yamori-paper { animation: none !important; }
  .st-bins .bn-yamori:is(.is-visiting, .is-out) .bn-yamori-dock .bn-yamori-gecko { opacity: 1; }
  .st-bins .bn-yamori-traveller { display: none; }
}
@keyframes bn-value-in { from { opacity: .45; transform: translateY(3px); } }
@container (max-width: 1000px) {
  .st-bins .bn-value-result.with-source { grid-template-columns: minmax(0, 1fr); }
  .st-bins .bn-value-result.with-source .bn-value-source { grid-row: 1; }
}
@container (max-width: 650px) {
  .st-bins .bn-value-work { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .st-bins .bn-value-list { max-height: 142px; }
}
@container (max-width: 460px) {
  .st-bins .bn-value-graph { grid-template-columns: minmax(0, 1fr); }
  .st-bins .bn-value-node { grid-row: 1; margin-top: 0; text-align: left; }
  .st-bins .bn-value-node::before, .st-bins .bn-value-node::after { display: none; }
}
.st-bins .bn-source-tools { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 4px; }
.st-bins .bn-source-tools .bn-btn { min-height: 28px; }
.st-bins .bn-source-status { margin: 6px 0 0; color: var(--bn-muted); font-size: 12px; }
.st-bins .bn-source-status:empty { margin: 0; }
.st-bins .bn-source-gutter { text-align: right; color: var(--bn-muted); user-select: none; }
.st-bins .bn-source-row.is-match .bn-source-gutter { color: var(--bn-link); font-weight: 650; }
.st-bins .bn-source-row code { font: inherit; white-space: pre; tab-size: 4; }

.st-bins .bn-function-pane { min-height: 0; min-width: 0; overflow: auto; overscroll-behavior: contain; touch-action: pan-y; overflow-wrap: anywhere; padding: 10px 14px 14px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r); background: var(--bn-page); color: var(--bn-ink); cursor: auto; }
.st-bins .bn-reference-head { display: flex; align-items: start; justify-content: space-between; gap: 8px; margin-bottom: 2px; }
.st-bins .bn-reference-head h3 { margin: 4px 0; font: 650 14px/1.4 var(--bn-mono); }
.st-bins .bn-reference-head .bn-icon-btn { min-height: 26px; width: 26px; }
.st-bins .bn-function-pane > .bn-file { font-size: 11px; }
.st-bins .bn-reference-summary { margin: 10px 0; font-size: 13px; line-height: 1.55; }
.st-bins .bn-reference-details { margin: 10px 0; padding-inline-start: 16px; font-size: 12.5px; }
.st-bins .bn-reference-details li + li { margin-top: 5px; }
.st-bins .bn-reference-walk { margin-top: 12px; padding-top: 8px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-reference-walk summary { cursor: pointer; color: var(--bn-ink); font-weight: 600; }
.st-bins .bn-reference-line { margin-top: 5px; white-space: pre-wrap; font: 11.5px/1.55 var(--bn-mono); }
@container (max-width: 670px) {
  .st-bins .bn-pseudocode-split.has-reference, .st-bins .bn-pseudocode-split.has-source { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1.25fr) minmax(0, 1fr); gap: 8px; }
}

.st-bins .bn-behavior { display: grid; grid-template-columns: minmax(0, 1fr) minmax(150px, 25%); align-items: start; gap: 24px; }
.st-bins .bn-behavior-main { min-width: 0; }
.st-bins .bn-logic-aside { min-width: 0; padding-left: 14px; border-left: 1px solid var(--bn-hair); }
.st-bins .bn-logic-aside:empty { display: none; }
.st-bins .bn-behavior:has(.bn-logic-aside:empty) { grid-template-columns: minmax(0, 1fr); }
.st-bins .bn-logic-section + .bn-logic-section { margin-top: 18px; }
.st-bins .bn-logic-section h3 { font-size: 14px; margin: 0 0 7px; }
.st-bins .bn-logic-heading h3 { margin-bottom: 0; }
.st-bins .bn-logic-caption { max-width: 65ch; margin: 4px 0 8px; color: var(--bn-muted); font-size: 12px; }
.st-bins .bn-decision-outcome { margin: 8px 0; border: 1px solid var(--bn-hair); background: var(--bn-chrome); border-radius: var(--bn-r); }
.st-bins .bn-decision-outcome .bn-logic-heading { padding: 2px 10px; border-bottom: 1px solid var(--bn-hair); }
.st-bins .bn-decision-outcome h4, .st-bins .bn-decision-outcome dl, .st-bins .bn-decision-outcome dd { margin: 0; }
.st-bins .bn-decision-outcome dl > div { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 4px 16px; padding: 8px 10px; overflow-wrap: anywhere; }
.st-bins .bn-decision-outcome dl > div + div { border-top: 1px solid var(--bn-hair); }
.st-bins .bn-decision-outcome dt { color: var(--bn-muted); }
.st-bins .bn-decision-outcome dd { font-weight: 600; }
.st-bins .bn-walkthrough-title { margin: 0 0 8px; font-size: 14px; }
.st-bins .bn-rule-limits > div { display: grid; align-items: baseline; gap: 8px; }
.st-bins .bn-rule-limits dt { color: var(--bn-muted); font-weight: 600; }
.st-bins .bn-rule-limits dd { margin: 0; overflow-wrap: anywhere; }
.st-bins .bn-rule-list { display: grid; border: 1px solid var(--bn-hair); border-radius: var(--bn-r); background: var(--bn-chrome); }
.st-bins .bn-rule:not([hidden]) ~ .bn-rule:not([hidden]) { border-top: 1px solid var(--bn-hair); }
.st-bins .bn-rule-list:not(:has(.bn-rule:not([hidden]))) { display: none; }
.st-bins .bn-logic-search { display: flex; align-items: center; gap: 4px; width: min(100%, 320px); margin-bottom: 8px; }
.st-bins .bn-logic-filter { flex: 1; min-width: 0; box-sizing: border-box; padding: 5px 8px; background: var(--bn-page); border: 1px solid var(--bn-border); border-radius: var(--bn-r); }
#stages-view .st-bins .bn-rule summary { min-height: 34px; color: var(--bn-ink); display: grid; align-items: center; grid-template-columns: 1em minmax(0, 1fr) auto; gap: 8px; padding: 5px 9px; cursor: pointer; }
.st-bins .bn-rule summary::before { content: '›'; color: var(--bn-muted); font-size: 15px; text-align: center; }
.st-bins .bn-rule[open] summary::before { transform: rotate(90deg); }
.st-bins .bn-rule summary:hover, .st-bins .bn-related:hover { background: var(--bn-surface-2); }
.st-bins .bn-rule-name { font-weight: 620; overflow-wrap: anywhere; }
.st-bins .bn-rule-labels { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 3px; }
.st-bins .bn-rule-level { display: inline-block; flex: none; white-space: nowrap; width: fit-content; color: var(--bn-link); border-radius: 999px; background: color-mix(in oklch, currentColor 10%, transparent); padding: 1px 6px; font-size: 11px; font-weight: 650; }
.st-bins .bn-rule-level.failure { color: var(--bn-danger); }
.st-bins .bn-rule-level.warning { color: var(--bn-stale); }
.st-bins .bn-rule-body { padding: 0 12px 10px 28px; overflow-wrap: anywhere; }
.st-bins .bn-rule-body p, .st-bins .bn-helper p { margin: 3px 0; color: var(--bn-muted); }
.st-bins .bn-rule-body .bn-rule-when { color: var(--bn-ink); }
.st-bins .bn-rule-limits { margin: 8px 0; }
.st-bins .bn-rule-limits > div { grid-template-columns: minmax(0, 1fr) auto; padding: 3px 0; }
.st-bins .bn-rule-limits dd { font-variant-numeric: tabular-nums; }
.st-bins .bn-outcomes, .st-bins .bn-reports { list-style: none; padding: 0; margin: 0; }
.st-bins .bn-outcomes li, .st-bins .bn-reports li { display: flex; align-items: baseline; gap: 8px; padding: 6px 0; overflow-wrap: anywhere; }
.st-bins .bn-outcomes li > div { min-width: 0; }
.st-bins .bn-outcomes li + li, .st-bins .bn-reports li + li { border-top: 1px solid var(--bn-hair); }
.st-bins .bn-reports b { color: var(--bn-muted); flex: 0 0 8ch; }
.st-bins .bn-related { position: relative; display: grid; gap: 2px; background: none; width: 100%; margin: 0; padding: 7px 18px 7px 7px; border: 0; border-bottom: 1px solid var(--bn-hair); border-radius: 4px; text-align: left; overflow-wrap: anywhere; cursor: pointer; }
.st-bins .bn-related code { color: var(--bn-link); font-size: 11px; }
.st-bins .bn-related-arrow { position: absolute; right: 5px; top: 7px; color: var(--bn-muted); }
.st-bins .bn-helper { padding: 5px 0; border-bottom: 1px solid var(--bn-hair); overflow-wrap: anywhere; }
.st-bins .bn-source { color: var(--bn-link); }
.st-bins .bn-open-logic { align-self: start; max-width: 100%; }
.st-bins .bn-logic-request { display: grid; gap: 8px; max-width: 72ch; padding: 14px; border: 1px solid var(--bn-border); border-radius: var(--bn-r-lg); margin-bottom: 10px; background: var(--bn-chrome); }
.st-bins .bn-logic-request label { font-size: 12.5px; font-weight: 650; }
.st-bins .bn-logic-request textarea { width: 100%; box-sizing: border-box; min-height: 62px; resize: vertical; padding: 8px; border: 1px solid var(--bn-border); border-radius: var(--bn-r); background: var(--bn-page); }
.st-bins .bn-proposal-source { overflow: auto; }
.st-bins .bn-proposal, .st-bins .bn-logic-target { margin: 0; overflow-wrap: anywhere; }
@container (max-width: 650px) {
  .st-bins .bn-logic-sheet { padding: 12px; gap: 8px; }
  .st-bins .bn-logic-sheet .bn-sheet-title { font-size: 20px; }
  .st-bins .bn-behavior { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .st-bins .bn-logic-aside { border-left: 0; padding-left: 0; }
}
@container (max-width: 450px) {
  .st-bins .bn-decision-outcome dl > div { grid-template-columns: minmax(0, 1fr); }
  .st-bins .bn-rule summary { column-gap: 5px; }
  .st-bins .bn-rule-body { padding-left: 10px; }
}
@media (prefers-reduced-motion: reduce) { .st-bins .bn-badge.soon::before { animation: none; } }
.st-bins .bn-badge.changed { border-color: var(--bn-changed); color: var(--bn-changed); }
.st-bins .bn-bin.roomy { padding: 20px 22px 18px; gap: 8px; }
.st-bins .bn-bin.roomy .bn-kicker { font-size: 11px; }
.st-bins .bn-bin.roomy .bn-title { font-size: 18px; letter-spacing: -.015em; }
.st-bins .bn-bin.roomy .bn-gist { font-size: 14px; -webkit-line-clamp: 3; }
.st-bins .bn-bin.roomy .bn-meta { font-size: 12px; }
.st-bins .bn-bin.compact { padding: 9px 10px 8px; gap: 4px; }
.st-bins .bn-bin.compact .bn-title { font-size: 13px; -webkit-line-clamp: 1; }
.st-bins .bn-bin.compact .bn-gist { -webkit-line-clamp: 1; font-size: 12px; }
.st-bins .bn-bin.compact .bn-head { flex-wrap: nowrap; }
/* A frame's header is one line: its cards are laid out under that line, so a badge that
   wrapped would sit on them. The title shortens instead; the badges keep their size. */
.st-bins .bn-bin.bn-container > .bn-head { flex-wrap: nowrap; align-items: center; }
.st-bins .bn-bin.bn-container > .bn-head > .bn-title { -webkit-line-clamp: 1; }
.st-bins .bn-bin.bn-container > .bn-head > .bn-badges { flex-wrap: nowrap; }
/* In a one-line header the title wins: it keeps at least ten characters, the update badge
   shortens with an ellipsis (its full words are its tooltip), the problem numbers stay. */
.st-bins .bn-bin.tiny > .bn-head { flex-wrap: nowrap; align-items: center; }
.st-bins :is(.bn-bin.compact, .bn-bin.tiny, .bn-bin.bn-container) > .bn-head > .bn-title { flex: 0 1 auto; min-width: min(10ch, 55%); }
.st-bins :is(.bn-bin.compact, .bn-bin.tiny, .bn-bin.bn-container) > .bn-head > .bn-badges { flex: 0 1 auto; min-width: 22px; overflow: hidden; }
.st-bins :is(.bn-bin.compact, .bn-bin.tiny, .bn-bin.bn-container) > .bn-head > .bn-badges > .bn-badge { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins :is(.bn-bin.compact, .bn-bin.tiny, .bn-bin.bn-container) > .bn-head > .bn-badges > :is(.bn-badge.ai, .bn-badge.rules) { flex: none; overflow: visible; }
/* The AI and rules marks are a few characters: they keep their room and the title shortens.
   Beside problem numbers they give way too (agent-view.js). */
.st-bins :is(.bn-bin.compact, .bn-bin.tiny) > .bn-head:not(:has(> .bn-av-nums)) > .bn-badges:has(> .bn-badge.ai, > .bn-badge.rules) { flex-shrink: 0; overflow: visible; }
.st-bins .bn-bin.compact .bn-head > .bn-title { flex: 0 1 auto; min-width: min(10ch, 55%); }
.st-bins .bn-bin.compact .bn-badges { flex: 0 1 auto; min-width: 0; overflow: hidden; }
.st-bins .bn-bin.compact .bn-br-long { display: none; }
.st-bins .bn-data { position: absolute; box-sizing: border-box; display: flex; flex-direction: column; justify-content: center; gap: 2px; min-width: 0; overflow: hidden; padding: 6px 10px; border: 1px dashed var(--bn-border); border-radius: 10px; background: var(--bn-page); color: var(--bn-ink); font: inherit; text-align: left; z-index: 2; }
.st-bins button.bn-data { cursor: pointer; }
.st-bins button.bn-data:hover, .st-bins button.bn-data:focus-visible { border-style: solid; border-color: var(--bn-focus); }
.st-bins .bn-data-kind { font: 600 9.5px/1.3 var(--bn-mono); letter-spacing: .08em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-data.out .bn-data-kind { color: var(--bn-out); }
.st-bins .bn-data-name { font-size: 12.5px; font-weight: 600; line-height: 1.25; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-data-where { font: 11px/1.3 var(--bn-mono); color: var(--bn-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-data.more { border-style: dotted; }
.st-bins { --br-new-c: var(--bn-add, #6cd294); --br-changed-c: #e5a93c; }
.st-bins .bn-toolbar { position: relative; }
.st-bins .bn-branch-menu { position: absolute; left: 16px; bottom: calc(var(--tl-river, 0px) + 6px); z-index: 50; width: min(460px, calc(100cqi - 32px)); box-sizing: border-box; max-height: 60vh; overflow: auto; padding: 8px; background: var(--bn-surface); border: 1px solid var(--bn-border); border-radius: 6px; box-shadow: 0 8px 24px rgba(0, 0, 0, .3); }
.st-bins .bn-agents-panel { position: absolute; inset: 0; z-index: 52; overflow: auto; overscroll-behavior: contain; background: var(--bn-page); }
.st-bins .bn-agents-panel[hidden] { display: none; }
.st-bins .bn-agents-header, .st-bins .bn-agents-body { max-width: 780px; margin-inline: auto; padding-inline: clamp(14px, 4cqi, 36px); }
.st-bins .bn-agents-header { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding-block: 22px 16px; }
.st-bins .bn-agents-header h2 { margin: 0; font-size: 24px; letter-spacing: -.035em; }
.st-bins .bn-agents-body { display: grid; gap: 14px; padding-bottom: 22px; }
.st-bins .bn-agents-section { margin: 0; border: 1px solid var(--bn-hair); border-radius: var(--bn-r-lg); background: var(--bn-surface); overflow-wrap: anywhere; }
.st-bins .bn-agents-section-head { padding: 13px 16px 11px; }
.st-bins .bn-agents-section h3 { margin: 0; font-size: 15px; }
.st-bins .bn-agents-section p { margin: 4px 0 0; }
.st-bins .bn-agents-rows { display: grid; gap: 6px; margin: 0; padding: 11px 16px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-agents-row { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 3px 12px; }
.st-bins .bn-agents-row dd { margin: 0; color: var(--bn-muted); font-size: 12px; }
.st-bins .bn-agents-row dd.ready { color: var(--bn-add); }
.st-bins .bn-agents-field { display: grid; grid-template-columns: minmax(140px, 1fr) minmax(160px, 48%); align-items: center; gap: 8px 20px; padding: 11px 16px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-agents-field label { display: block; font-weight: 600; }
.st-bins .bn-agents-field select, .st-bins .bn-agents-field input[type="text"] { width: 100%; min-width: 0; min-height: 34px; box-sizing: border-box; padding: 5px 8px; border: 1px solid var(--bn-border); border-radius: var(--bn-r); background: var(--bn-page); color: var(--bn-ink); font: inherit; }
.st-bins .bn-agents-field input[type="checkbox"] { margin: 0; justify-self: start; width: 16px; height: 16px; accent-color: var(--bn-focus); }
.st-bins .bn-agents-actions { display: flex; justify-content: flex-end; align-items: center; flex-wrap: wrap; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-agents-message { margin: 0; color: var(--bn-muted); }
.st-bins .bn-agents-panel { overflow: hidden; }
.st-bins .bn-set { display: grid; grid-template-columns: 216px minmax(0, 1fr); height: 100%; }
.st-bins .bn-set-nav { display: flex; flex-direction: column; gap: 1px; min-height: 0; overflow: auto; padding: 16px 10px; border-right: 1px solid var(--bn-hair); background: var(--bn-surface); }
.st-bins .bn-set-group { margin: 16px 10px 6px; font: 600 11px/1.3 var(--bn-mono); letter-spacing: .05em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-set-group:first-child { margin-top: 4px; }
.st-bins .bn-set-item { all: unset; box-sizing: border-box; cursor: pointer; padding: 7px 10px; border-radius: 7px; font-size: 13px; color: var(--bn-ink); }
.st-bins .bn-set-item:hover { background: color-mix(in oklch, var(--bn-ink) 6%, transparent); }
.st-bins .bn-set-item.on { background: color-mix(in oklch, var(--bn-ink) 11%, transparent); font-weight: 600; }
.st-bins .bn-set-item:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -2px; }
.st-bins .bn-set-main { min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.st-bins .bn-set-main > .bn-agents-header { position: sticky; top: 0; z-index: 2; max-width: none; padding: 13px 22px; border-bottom: 1px solid var(--bn-hair); background: var(--bn-page); }
.st-bins .bn-set-crumb { display: flex; align-items: baseline; gap: 10px; min-width: 0; font-size: 14px; }
.st-bins .bn-set-crumb h2 { margin: 0; font-size: 14px; font-weight: 500; letter-spacing: 0; color: var(--bn-muted); }
.st-bins .bn-set-sep { color: var(--bn-muted); }
.st-bins .bn-set-crumb-page { font-weight: 600; color: var(--bn-ink); }
.st-bins .bn-set-main > .bn-agents-body { padding-top: 22px; }
.st-bins .bn-set-page { display: grid; gap: 14px; }
.st-bins .bn-set-page[hidden] { display: none; }
.st-bins .bn-agents-note { display: grid; gap: 6px; padding: 11px 16px; border-top: 1px solid var(--bn-hair); }
@container (max-width: 640px) {
  .st-bins .bn-set { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .st-bins .bn-set-nav { flex-direction: row; overflow-x: auto; padding: 8px; border-right: 0; border-bottom: 1px solid var(--bn-hair); }
  .st-bins .bn-set-group { display: none; }
  .st-bins .bn-set-item { white-space: nowrap; }
}
@container (max-width: 520px) {
  .st-bins .bn-agents-field { grid-template-columns: minmax(0, 1fr); }
  .st-bins .bn-agents-header { padding-block: 12px; }
}
.st-bins .bn-branch-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 2px 4px 8px; font-size: 12.5px; }
.st-bins .bn-branch-head select { min-width: 0; max-width: 100%; font: inherit; color: var(--bn-ink); background: var(--bn-page); border: 1px solid var(--bn-border); border-radius: 4px; padding: 3px 6px; min-height: 26px; }
.st-bins .bn-branch-group { padding: 8px 6px 2px; }
.st-bins .bn-branch-row { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; width: 100%; min-width: 0; padding: 6px 8px; border: 0; border-radius: 4px; background: transparent; text-align: left; cursor: pointer; }
.st-bins .bn-branch-row:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -2px; }
.st-bins .bn-branch-line { display: flex; align-items: baseline; gap: 10px; width: 100%; min-width: 0; }
.st-bins .bn-branch-line .bn-branch-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; overflow-wrap: normal; }
.st-bins .bn-branch-ahead { flex: none; font-size: 11.5px; font-variant-numeric: tabular-nums; color: var(--br-new-c); }
.st-bins .bn-branch-row .bn-branch-sub { display: block; width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-branch-find { display: block; width: 100%; box-sizing: border-box; min-height: 30px; margin: 4px 0 2px; padding: 4px 8px; font: inherit; font-size: 12.5px; color: var(--bn-ink); background: var(--bn-page); border: 1px solid var(--bn-border); border-radius: 4px; }
.st-bins .bn-branch-find:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -1px; }
.st-bins .bn-branch-merged > summary { cursor: pointer; list-style-position: inside; }
.st-bins .bn-branch-merged > summary:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -2px; border-radius: 4px; }
.st-bins .bn-branch-row:hover:not(:disabled) { background: var(--bn-surface-2); }
.st-bins .bn-branch-row.on { box-shadow: inset 3px 0 0 var(--br-new-c); }
.st-bins .bn-branch-row:disabled { opacity: .55; cursor: not-allowed; }
.st-bins .bn-branch-name { font-weight: 600; font-size: 13px; overflow-wrap: anywhere; }
.st-bins .bn-branch-row .bn-muted { font-size: 12px; }
.st-bins .bn-branch-bar[hidden], .st-bins .bn-branch-menu[hidden] { display: none; }
.st-bins .bn-branch-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 0 var(--bn-gutter) 10px; padding: 6px 8px 6px 12px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r); background: var(--bn-page); }
.st-bins .bn-branch-bar .bn-spacer { flex: 1 1 0; }
.st-bins .bn-branch-pair { display: flex; align-items: center; flex-wrap: wrap; gap: 0 6px; min-width: 0; max-width: 100%; }
.st-bins .bn-branch-ref { font: 600 11.5px/1.6 var(--bn-mono); overflow-wrap: anywhere; }
.st-bins .bn-branch-arrow, .st-bins .bn-branch-summary { color: var(--bn-muted); }
.st-bins .bn-branch-summary { font-size: 12px; font-variant-numeric: tabular-nums; }
.st-bins .bn-branch-bar .bn-muted { margin: 0; overflow-wrap: anywhere; }
.st-bins .bn-branch-bar .bn-close { font-size: 16px; margin-left: auto; }
.st-bins .bn-branch-bar .bn-branch-none { flex: 1 1 240px; min-width: 0; }
.st-bins .bn-tag { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; padding: 1px 6px; border: 1px solid var(--bn-border); border-radius: 10px; color: var(--bn-muted); }
.st-bins .bn-tag.on { color: var(--bn-ink); border-color: var(--bn-focus); }
.st-bins .bn-branch-error { color: var(--bn-danger); overflow-wrap: anywhere; }
/* As wide as it was dragged to (bins-edges.js), and the map always keeps some of the page. */
.st-bins { --br-panel: min(var(--dock-w, min(380px, 44%)), calc(100% - 360px)); }
/* A whole process needs room: the panel grows while it shows one (wide panes only). */
@container (min-width: 761px) { .st-bins .bn-mapwrap.bn-pr-wide { --br-panel: min(var(--wide-w, min(900px, 62%)), calc(100% - 360px)); } }
.st-bins .bn-mapwrap.bn-br-docked > :is(.st-canvas2, .bn-yamori) { right: var(--br-panel); width: auto !important; }
.st-bins .bn-branch-panel { position: absolute; top: 0; right: 0; bottom: var(--tl-river, 0px); z-index: 30; width: var(--br-panel); overflow: auto; box-sizing: border-box; padding: 12px 14px 16px; background: var(--bn-surface); border-left: 1px solid var(--bn-border); box-shadow: -8px 0 24px rgba(0, 0, 0, .18); font-size: 13px; }
.st-bins .bn-branch-panel[hidden] { display: none; }
/* Calls between parts (found in code and config): faint lines under the bins, lit with a
   label for the part in focus. The kind shows in the line: tools and commands solid, requests
   dotted, files handed over dashed, shared code thin; a match several parts could take, faded. */
.st-bins .bn-links path.bn-wire { fill: none; stroke: var(--bn-muted); stroke-width: 1.3; opacity: .45; color: var(--bn-muted); }
.st-bins .bn-links path.bn-wire.k-route { stroke-dasharray: 2 4; }
.st-bins .bn-links path.bn-wire.k-file { stroke-dasharray: 6 4; }
.st-bins .bn-links path.bn-wire.k-import { stroke-width: 1; opacity: .3; }
.st-bins .bn-links path.bn-wire.maybe { opacity: .25; }
.st-bins .bn-links path.bn-wire.on { stroke: var(--bn-link); color: var(--bn-link); stroke-width: 2; opacity: 1; }
.st-bins .bn-links path.bn-wire.dim { opacity: .12; }
.st-bins .bn-links .bn-wire-tag rect { fill: var(--bn-surface); stroke: var(--bn-link); stroke-width: 1; }
.st-bins .bn-links .bn-wire-tag text { font: 500 11px/1 var(--bn-mono); fill: var(--bn-ink); }
.st-bins .bn-links .bn-wire-tag.plain text { font: 500 11.5px/1 -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; }
.st-bins .bn-wire-card { position: absolute; z-index: 12; max-height: calc(100% - 16px); overflow: auto; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--bn-border); background: var(--bn-surface); box-shadow: 0 8px 24px rgba(0, 0, 0, .28); font-size: 12.5px; line-height: 1.45; color: var(--bn-ink); pointer-events: auto; }
.st-bins .bn-wire-card[hidden] { display: none; }
.st-bins .bn-wire-head { font-weight: 600; font-size: 13px; margin-bottom: 4px; }
.st-bins .bn-wire-card .bn-kicker { margin-top: 6px; }
.st-bins .bn-wire-card ul { list-style: none; margin: 2px 0 0; padding: 0; display: flex; flex-direction: column; gap: 3px; }
.st-bins .bn-wire-row { display: grid; grid-template-columns: 14px minmax(0, 1fr); gap: 4px; padding: 2px 4px; border-radius: 6px; cursor: default; }
.st-bins .bn-wire-row:hover { background: color-mix(in oklch, var(--bn-link) 12%, transparent); }
.st-bins .bn-wire-row.maybe { color: var(--bn-muted); }
.st-bins .bn-wire-dir { color: var(--bn-link); }
.st-bins .bn-links path.bn-wire.only { opacity: .12; }
/* The reader: one file in Compare's docked place, over Compare's list while it is open. */
.st-bins .bn-asset-panel { position: absolute; top: 0; right: 0; bottom: var(--tl-river, 0px); z-index: 31; width: var(--br-panel); overflow: auto; box-sizing: border-box; padding: 12px 14px 16px; background: var(--bn-surface); border-left: 1px solid var(--bn-border); box-shadow: -8px 0 24px rgba(0, 0, 0, .18); font-size: 13px; }
.st-bins .bn-asset-panel[hidden] { display: none; }
/* A process (map/flow): the reader's docked place, under a file opened from it. */
.st-bins .bn-flow-panel { z-index: 30; }
.st-bins .bn-flow-stops { list-style: none; margin: 0; padding: 0; }
.st-bins .bn-flow-stop { display: flex; gap: 10px; padding: 10px 0; border-bottom: 1px solid var(--bn-hair); }
.st-bins .bn-flow-num { flex: none; width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font: 600 11.5px/1 var(--bn-mono); color: var(--bn-ink); border: 1px solid var(--bn-border); }
.st-bins .bn-flow-stop.role-here .bn-flow-num { background: var(--bn-link); color: var(--bn-surface); border-color: var(--bn-link); }
.st-bins .bn-flow-stop.role-related .bn-flow-num { border-style: dashed; }
.st-bins .bn-flow-body { flex: 1; min-width: 0; display: grid; gap: 4px; }
.st-bins .bn-flow-where { all: unset; cursor: pointer; font-size: 13.5px; overflow-wrap: anywhere; }
.st-bins .bn-flow-where:hover b, .st-bins .bn-flow-where:focus-visible b { text-decoration: underline; }
.st-bins .bn-flow-where:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; border-radius: 3px; }
.st-bins .bn-flow-ais { list-style: none; margin: 2px 0 0; padding: 0; display: grid; gap: 6px; }
.st-bins .bn-flow-ai { padding: 6px 8px; border-radius: 6px; background: color-mix(in oklch, var(--bn-ink) 5%, transparent); }
.st-bins .bn-flow-tag { font: 600 10px/1.6 var(--bn-mono); letter-spacing: .04em; }
.st-bins .bn-flow-model, .st-bins .bn-flow-files { font-size: 12px; overflow-wrap: anywhere; }
.st-bins .bn-flow-file { font: 11.5px/1.5 var(--bn-mono); }
.st-bins .bn-flow-alts { padding: 10px 0 0; font-size: 12px; }
.st-bins .bn-flow-story { margin: 0 0 12px; padding: 10px 10px 12px; border-radius: 8px; background: color-mix(in oklch, var(--bn-link) 8%, transparent); }
.st-bins .bn-flow-story p { margin: 6px 0 0; line-height: 1.5; }
.st-bins .bn-flow-story-wait { margin: 0 0 12px; }
.st-bins .bn-flow-cite { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 4px; margin: 0 1px; border: 0; border-radius: 9px; font: 600 11px/1 var(--bn-font, inherit); color: var(--bn-bg, #111); background: var(--bn-link); cursor: pointer; vertical-align: 1px; }
.st-bins .bn-flow-cite:focus-visible { outline: 2px solid var(--bn-link); outline-offset: 2px; }
.st-bins .bn-flow-glance { margin: 0 0 12px; padding: 10px 10px 12px; border-radius: 8px; border: 1px solid color-mix(in oklch, var(--bn-link) 45%, var(--bn-border)); }
.st-bins .bn-flow-glance .bn-flow-ais { margin-top: 6px; }
.st-bins .bn-flow-stops-head { margin: 4px 0 0; }
/* AI & models: the toolbar's pill with its count, the docked list, the marks on the bins. */
.st-bins .bn-ai-head { margin: 10px 0 4px; }
.st-bins .bn-ai-group { margin: 0 0 10px; }
.st-bins .bn-ai-part { margin: 6px 0 4px; font-size: 13px; font-weight: 400; }
.st-bins .bn-ai-line { display: flex; align-items: baseline; gap: 6px; }
.st-bins .bn-ai-line .bn-tag { flex: none; white-space: nowrap; }
.st-bins .bn-ai-name { all: unset; cursor: pointer; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
.st-bins .bn-ai-name:hover, .st-bins .bn-ai-name:focus-visible { text-decoration: underline; }
.st-bins .bn-ai-name:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; border-radius: 3px; }
.st-bins .bn-ai-where { font-size: 12px; overflow-wrap: anywhere; }
.st-bins .bn-ai-row.on { box-shadow: inset 3px 0 0 var(--bn-link); background: color-mix(in oklch, var(--bn-link) 10%, transparent); }
.st-bins .bn-ai-scope { margin: 0 0 8px; font-size: 12.5px; }
.st-bins .bn-badge.ai { border-color: color-mix(in oklch, var(--bn-link) 55%, var(--bn-border)); color: var(--bn-link); background: transparent; cursor: pointer; font: inherit; font-size: 11px; }
.st-bins .bn-badge.ai:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
/* Logic marks: AI calls (link colour), ML models (green), rules (amber); each also says its kind in words. */
.st-bins { --bn-lg-ai: var(--bn-link); --bn-lg-ml: #6cd294; --bn-lg-rule: #e5a93c; }
.st-bins .bn-badge.rules { display: inline-flex; align-items: center; gap: 3px; }
.st-bins :is(.bn-bin.compact, .bn-bin.tiny) .bn-badge-word { display: none; }
.st-bins .bn-badge.rules { color: var(--bn-lg-rule); border-color: color-mix(in oklch, var(--bn-lg-rule) 40%, var(--bn-border)); }
.st-bins .bn-badge.rules.lit { background: color-mix(in oklch, var(--bn-lg-rule) 14%, transparent); }
.st-bins .bn-lg-marks { margin-left: auto; display: inline-flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px; align-self: start; padding-left: 10px; }
.st-bins .bn-lg-pill { display: inline-flex; align-items: center; gap: 4px; font: 600 10.5px/1.25 var(--vscode-font-family, system-ui, sans-serif); padding: 1px 5px; border-radius: 3px; border: 1px solid var(--bn-border); background: var(--bn-surface); color: var(--bn-muted); cursor: pointer; white-space: nowrap; }
.st-bins span.bn-lg-pill { cursor: default; }
.st-bins .bn-lg-pill.ai { color: var(--bn-lg-ai); border-color: color-mix(in oklch, var(--bn-lg-ai) 50%, var(--bn-border)); }
.st-bins .bn-lg-pill.ml { color: var(--bn-lg-ml); border-color: color-mix(in oklch, var(--bn-lg-ml) 50%, var(--bn-border)); }
.st-bins .bn-lg-pill.rule { color: var(--bn-lg-rule); border-color: color-mix(in oklch, var(--bn-lg-rule) 45%, var(--bn-border)); }
.st-bins .bn-lg-pill.rule[aria-expanded="true"] { background: color-mix(in oklch, var(--bn-lg-rule) 14%, var(--bn-surface)); }
.st-bins .bn-lg-pill.call { border-style: dashed; }
.st-bins .bn-lg-pill.call.to-ai { color: var(--bn-lg-ai); }
.st-bins .bn-lg-pill.call.to-ml { color: var(--bn-lg-ml); }
.st-bins .bn-lg-pill .bn-lg-model { font-weight: 500; max-width: 16ch; overflow: hidden; text-overflow: ellipsis; }
.st-bins button.bn-lg-pill:hover { background: var(--bn-surface-2); }
.st-bins .bn-lg-pill:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-lg-dots { display: inline-flex; gap: 2px; margin-left: 3px; vertical-align: 2px; }
.st-bins .bn-lg-dots i { width: 5px; height: 5px; border-radius: 50%; display: inline-block; }
.st-bins .bn-lg-dots i.ai { background: var(--bn-lg-ai); }
.st-bins .bn-lg-dots i.ml { background: var(--bn-lg-ml); }
.st-bins .bn-lg-dots i.rule { background: var(--bn-lg-rule); }
.st-bins .bn-lg-rule-box { margin: 2px 6px 8px 3.6em; padding: 6px 9px; border-left: 2px solid var(--bn-lg-rule); border-radius: 0 3px 3px 0; background: color-mix(in oklch, var(--bn-lg-rule) 7%, transparent); font-size: 12px; line-height: 1.45; display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: baseline; }
.st-bins .bn-lg-cases { list-style: none; margin: 2px 0 0; padding: 0; width: 100%; display: grid; gap: 2px; }
.st-bins .bn-lg-when { font-family: var(--bn-mono); font-size: 11.5px; }
.st-bins .bn-lg-found h3 .bn-lg-sum { font-weight: 400; color: var(--bn-muted); margin-left: 8px; font-size: .88em; }
.st-bins .bn-lg-list { list-style: none; margin: 0 0 6px; padding: 0; display: grid; gap: 7px; }
.st-bins .bn-lg-row { display: grid; grid-template-columns: 4.6em minmax(0, 1fr) auto; gap: 8px; align-items: baseline; font-size: 12.5px; line-height: 1.45; }
.st-bins .bn-lg-row > .bn-lg-pill { justify-self: start; }
.st-bins .bn-lg-row .bn-lg-line { font-family: var(--bn-mono); font-size: 11px; color: var(--bn-faint); }
.st-bins .bn-lg-reading { margin: 0 0 8px; }
.st-bins .bn-lg-pill.file { color: var(--bn-muted); }
.st-bins .bn-lg-found h3 .bn-pr-open { margin-left: 10px; font-size: .85em; font-weight: 500; }
.st-bins .bn-pr-actions { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-start; }
.st-bins .bn-pr-sheet { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; color: var(--bn-lg-ai); border-color: color-mix(in oklch, var(--bn-lg-ai) 55%, var(--bn-border)); }
.st-bins .bn-pr-sheet + .bn-btn.primary { margin-left: 8px; }
.st-bins .bn-fl-how, .st-bins .bn-pr-open { display: inline-flex; align-items: center; gap: 5px; }
.st-bins .bn-fl-how { justify-self: start; margin-top: 4px; }
.st-bins .bn-pr-sum { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; margin: 6px 0 10px; }
.st-bins .bn-pr-ai-mark { font-style: normal; font-size: 9.5px; font-weight: 700; margin-left: 4px; padding: 0 3px; border-radius: 2px; border: 1px solid var(--bn-border); color: var(--bn-muted); vertical-align: 1px; }
.st-bins .bn-pr-cite { margin-left: 2px; }
/* How it works: a vertical flow. A spine with a dot per step; AI calls as cards with their prompts as pages. */
.st-bins .bn-fl-head h3 { font-size: 17px; line-height: 1.3; }
.st-bins .bn-fl-story { margin: 4px 0 10px; padding: 10px 12px; border-left: 3px solid var(--bn-lg-ai); border-radius: 4px; background: color-mix(in oklch, var(--bn-lg-ai) 6%, transparent); }
.st-bins .bn-fl-lead { margin: 0; font-size: 14px; line-height: 1.5; color: var(--bn-ink); }
.st-bins .bn-fl-lead .bn-tag { margin-left: 6px; }
.st-bins .bn-fl-more { margin-top: 6px; font-size: 12px; }
.st-bins .bn-fl-story-rest { margin: 6px 0 0; padding-left: 18px; font-size: 13px; line-height: 1.5; display: grid; gap: 4px; }
.st-bins .bn-fl-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 8px 0; }
.st-bins .bn-fl-row-icon { display: inline-flex; color: var(--bn-muted); }
.st-bins .bn-fl-label { font-size: 11px; font-weight: 650; letter-spacing: .03em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-fl-docs { display: flex; flex-wrap: wrap; gap: 8px; }
.st-bins .bn-fl-doc { display: grid; grid-template-columns: 18px minmax(0, 1fr); grid-template-rows: auto auto; column-gap: 8px; align-items: center; min-height: 40px; max-width: 260px; padding: 6px 12px 6px 8px; border: 1px solid var(--bn-border); border-radius: 6px; background: var(--bn-surface); color: var(--bn-ink); font: inherit; text-align: left; }
.st-bins button.bn-fl-doc { cursor: pointer; }
.st-bins button.bn-fl-doc:hover { border-color: var(--bn-link); }
.st-bins .bn-fl-doc.faint { opacity: .75; }
.st-bins .bn-fl-doc > svg { grid-row: 1 / span 2; color: var(--bn-link); }
.st-bins .bn-fl-doc-name { font-size: 12.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-fl-doc-when { font-size: 11px; color: var(--bn-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-fl-chip { display: inline-flex; align-items: center; gap: 5px; min-height: 24px; padding: 2px 9px; border: 1px solid var(--bn-border); border-radius: 999px; background: var(--bn-surface); color: var(--bn-ink); font: inherit; font-size: 12px; white-space: nowrap; }
.st-bins button.bn-fl-chip { cursor: pointer; }
.st-bins button.bn-fl-chip:hover { border-color: var(--bn-link); }
.st-bins .bn-fl-chip.doc { color: var(--bn-link); }
.st-bins .bn-fl-chip.app { font-weight: 600; }
.st-bins .bn-fl-chip code { font-family: var(--bn-mono); font-size: 11.5px; }
.st-bins .bn-fl-chip.on { background: var(--bn-surface-2); border-color: var(--bn-link); }
.st-bins .bn-fl-chip.lit, .st-bins .bn-fl-node.lit > .bn-fl-body, .st-bins .bn-fl-node.lit > .bn-fl-lane-head { outline: 2px solid var(--bn-focus); outline-offset: 2px; border-radius: 6px; }
.st-bins .bn-fl-mini { font-size: 10px; font-weight: 700; padding: 0 5px; border-radius: 999px; border: 1px solid; line-height: 15px; }
.st-bins .bn-fl-mini.rule { color: var(--bn-lg-rule); border-color: color-mix(in oklch, var(--bn-lg-rule) 50%, transparent); }
.st-bins .bn-fl-mini.ai { color: var(--bn-lg-ai); border-color: color-mix(in oklch, var(--bn-lg-ai) 50%, transparent); }
.st-bins .bn-fl { margin-top: 12px; }
.st-bins .bn-fl-list { position: relative; list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
.st-bins .bn-fl-list::before { content: ''; position: absolute; left: 13px; top: 6px; bottom: 6px; width: 2px; background: var(--bn-border); }
.st-bins .bn-fl-node { position: relative; display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; gap: 10px; align-items: start; }
.st-bins .bn-fl-dot { position: relative; z-index: 1; width: 28px; height: 28px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; border: 1.5px solid var(--bn-border); background: var(--bn-surface); color: var(--bn-muted); }
.st-bins .k-ai > .bn-fl-dot, .st-bins .k-retry > .bn-fl-dot { color: var(--bn-lg-ai); border-color: var(--bn-lg-ai); }
.st-bins .k-decide > .bn-fl-dot, .st-bins .k-check > .bn-fl-dot, .st-bins .k-limit > .bn-fl-dot { color: var(--bn-lg-rule); border-color: var(--bn-lg-rule); }
.st-bins .k-ml > .bn-fl-dot { color: var(--bn-lg-ml); border-color: var(--bn-lg-ml); }
.st-bins .bn-fl-body { min-width: 0; padding-top: 4px; font-size: 13px; line-height: 1.45; }
.st-bins .bn-fl-title { color: var(--bn-ink); }
.st-bins .bn-fl-title q, .st-bins .bn-fl-quote { display: block; margin-top: 2px; color: var(--bn-muted); font-style: italic; }
.st-bins .bn-fl-line { padding-top: 6px; font-family: var(--bn-mono); font-size: 11px; color: var(--bn-faint); }
.st-bins .bn-fl-fork { display: grid; gap: 5px; margin-top: 6px; padding-left: 12px; border-left: 2px dashed color-mix(in oklch, var(--bn-lg-rule) 55%, transparent); }
.st-bins .bn-fl-branch { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.st-bins .bn-fl-when { font-family: var(--bn-mono); font-size: 11.5px; color: var(--bn-ink); }
.st-bins .bn-fl-arrow { color: var(--bn-muted); }
.st-bins .bn-fl-ai { padding: 10px 12px 12px; border: 1px solid color-mix(in oklch, var(--bn-lg-ai) 45%, var(--bn-border)); border-radius: 8px; background: color-mix(in oklch, var(--bn-lg-ai) 6%, var(--bn-surface)); display: grid; gap: 9px; }
.st-bins .bn-fl-ai-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 8px; }
.st-bins .bn-fl-kicker { font-size: 10.5px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-fl-model { font-size: 15px; color: var(--bn-lg-ai); }
.st-bins .bn-fl-setting { margin-left: auto; font-family: var(--bn-mono); font-size: 11px; }
.st-bins .bn-fl-sub { font-size: 12.5px; color: var(--bn-muted); }
.st-bins .bn-fl-pages { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.st-bins .bn-fl-page { position: relative; display: flex; flex-direction: column; gap: 6px; height: 156px; padding: 9px 10px 8px; overflow: hidden; border: 1px solid var(--bn-border); border-radius: 3px 12px 3px 3px; background: color-mix(in oklch, var(--bn-ink) 5%, var(--bn-surface)); color: var(--bn-ink); font: inherit; text-align: left; cursor: pointer; box-shadow: 0 1px 0 color-mix(in oklch, var(--bn-ink) 8%, transparent); }
.st-bins .bn-fl-page:hover { border-color: var(--bn-lg-ai); }
.st-bins .bn-fl-page:focus-visible, .st-bins .bn-fl-doc:focus-visible, .st-bins .bn-fl-chip:focus-visible, .st-bins .bn-fl-fold:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; }
.st-bins .bn-fl-page-role { font-size: 9.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-fl-page-text { flex: 1; min-height: 0; overflow: hidden; font-size: 11.5px; line-height: 1.4; white-space: pre-wrap; overflow-wrap: anywhere; color: color-mix(in oklch, var(--bn-ink) 85%, transparent); -webkit-mask-image: linear-gradient(#000 70%, transparent); mask-image: linear-gradient(#000 70%, transparent); }
.st-bins .bn-fl-page-name { display: flex; align-items: center; gap: 4px; font-size: 11.5px; font-weight: 600; color: var(--bn-link); min-width: 0; }
.st-bins .bn-fl-page-name > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-fl-pasted { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
/* What a call got last run: a bar of where the words go, then one row per part, by kind. */
.st-bins { --bn-got-text: var(--bn-lg-ai); --bn-got-ref: light-dark(oklch(50% .1 200), oklch(78% .09 200)); --bn-got-input: var(--bn-lg-rule); --bn-got-task: var(--bn-lg-ml); --bn-got-image: light-dark(oklch(52% .14 340), oklch(78% .12 340)); }
.st-bins .k-text { --bn-got: var(--bn-got-text); } .st-bins .k-ref { --bn-got: var(--bn-got-ref); } .st-bins .k-input { --bn-got: var(--bn-got-input); } .st-bins .k-task { --bn-got: var(--bn-got-task); } .st-bins .k-image { --bn-got: var(--bn-got-image); }
.st-bins .bn-got { display: grid; gap: 8px; }
.st-bins .bn-got-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
.st-bins .bn-got-whole { margin-left: auto; font-size: 12px; }
.st-bins .bn-got-bar { display: flex; gap: 2px; height: 12px; border-radius: 4px; overflow: hidden; }
.st-bins .bn-got-bar > span { min-width: 3px; background: var(--bn-got); opacity: .85; }
.st-bins .bn-got-legend { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-got-legend > span::before { content: ''; display: inline-block; width: 8px; height: 8px; margin-right: 5px; border-radius: 2px; background: var(--bn-got); }
.st-bins .bn-got-role { display: grid; gap: 4px; }
.st-bins .bn-got-role-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; font-size: 12px; margin-top: 2px; }
.st-bins .bn-got-rows { list-style: none; margin: 0; padding: 0; display: grid; gap: 3px; }
.st-bins .bn-got-row { display: flex; align-items: stretch; gap: 4px; min-width: 0; }
.st-bins .bn-got-open { flex: 1 1 auto; min-width: 0; display: flex; align-items: baseline; gap: 8px; padding: 4px 8px; border: 0; border-left: 3px solid var(--bn-got); border-radius: 2px 5px 5px 2px; background: linear-gradient(to right, color-mix(in oklch, var(--bn-got) 24%, transparent) var(--bn-got-w), color-mix(in oklch, var(--bn-got) 5%, transparent) var(--bn-got-w)); color: var(--bn-ink); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
.st-bins .bn-got-open:hover { box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--bn-got) 60%, transparent); }
.st-bins .bn-got-open:focus-visible, .st-bins .bn-got-src:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-got-name { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; white-space: normal; text-align: left; font-weight: 600; }
.st-bins .bn-got-words { flex: none; font-size: 11px; color: var(--bn-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.st-bins .bn-got-src { flex: 0 1 auto; max-width: 100%; display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border: 0; border-radius: 4px; background: none; color: var(--bn-link); font: inherit; font-size: 11.5px; cursor: pointer; }
.st-bins .bn-got-src > span { white-space: normal; overflow-wrap: anywhere; }
.st-bins .bn-got-src:hover { background: var(--bn-surface-2); }
.st-bins .bn-got-by { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-left: auto; }
.st-bins .bn-got-more { justify-self: start; font-size: 12px; }
/* Where a picture of a prompt comes from, said first: recorded (solid) or traced from code (dashed). */
.st-bins .bn-got-badge { display: inline-flex; align-items: center; gap: 6px; padding: 2px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; letter-spacing: .03em; text-transform: uppercase; white-space: nowrap; }
.st-bins .bn-got-badge::before { content: ''; width: 7px; height: 7px; border-radius: 50%; }
.st-bins .bn-got-badge.recorded { color: var(--bn-lg-ml); background: color-mix(in oklch, var(--bn-lg-ml) 14%, transparent); border: 1px solid color-mix(in oklch, var(--bn-lg-ml) 50%, transparent); }
.st-bins .bn-got-badge.recorded::before { background: var(--bn-lg-ml); }
.st-bins .bn-got-badge.traced { color: var(--bn-muted); border: 1px dashed var(--bn-muted); }
.st-bins .bn-got-badge.traced::before { border: 1.5px dashed var(--bn-muted); width: 5px; height: 5px; }
.st-bins .bn-got.traced .bn-got-open { border-left-style: dashed; }
.st-bins .bn-got-row.gap .bn-got-open { background: repeating-linear-gradient(135deg, color-mix(in oklch, var(--bn-got) 12%, transparent) 0 6px, transparent 6px 12px); }
.st-bins span.bn-got-open { cursor: default; }
.st-bins .bn-got-alt { flex: none; padding: 0 6px; border-radius: 3px; border: 1px solid var(--bn-border); font-size: 10.5px; color: var(--bn-muted); }
.st-bins .bn-got-slots { flex: 1 0 100%; display: flex; flex-wrap: wrap; align-items: center; gap: 3px; padding: 0 0 2px 11px; font-size: 11px; }
.st-bins .bn-got.traced .bn-got-row { flex-wrap: wrap; }
.st-bins { --bn-lin-ai: var(--bn-lg-ai); --bn-lin-prompt: light-dark(oklch(50% .14 280), oklch(76% .11 280)); --bn-lin-file: var(--bn-got-ref); --bn-lin-caller: var(--bn-lg-rule); --bn-lin-config: light-dark(oklch(55% .12 75), oklch(80% .11 75)); --bn-lin-built: var(--bn-muted); --bn-lin-text: var(--bn-muted); --bn-lin-image: var(--bn-got-image); --bn-lin-computed: color-mix(in oklch, var(--bn-muted) 60%, transparent); }
.st-bins .bn-lin { display: grid; gap: 8px; }
.st-bins .bn-lin .k-ai { --bn-got: var(--bn-lin-ai); } .st-bins .bn-lin .k-prompt { --bn-got: var(--bn-lin-prompt); } .st-bins .bn-lin .k-file { --bn-got: var(--bn-lin-file); } .st-bins .bn-lin .k-caller { --bn-got: var(--bn-lin-caller); } .st-bins .bn-lin .k-config { --bn-got: var(--bn-lin-config); } .st-bins .bn-lin .k-built { --bn-got: var(--bn-lin-built); } .st-bins .bn-lin .k-text { --bn-got: var(--bn-lin-text); } .st-bins .bn-lin .k-image { --bn-got: var(--bn-lin-image); } .st-bins .bn-lin .k-computed { --bn-got: var(--bn-lin-computed); }
.st-bins .bn-lin-role { display: grid; gap: 4px; }
.st-bins .bn-lin-rows { list-style: none; margin: 0; padding: 0; display: grid; gap: 3px; }
.st-bins .bn-lin-row { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(84px, 34%); align-items: center; gap: 6px; padding: 3px 0; border-bottom: 1px solid color-mix(in oklch, var(--bn-border) 50%, transparent); }
.st-bins .bn-lin-row.got { grid-template-columns: minmax(150px, 1fr) auto minmax(0, 1.1fr); border-bottom: 0; padding: 2px 0; }
.st-bins .bn-lin-row.got .bn-got-open { min-height: 28px; }
.st-bins .bn-lin-srcs { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; }
.st-bins .bn-lin-chip { max-width: 100%; border-radius: 5px; border-left: 3px solid var(--bn-got); font-size: 11.5px; min-height: 22px; padding: 1px 7px; }
/* Names in full, wrapping when space is short: a source cut to "judg…" says nothing. */
.st-bins .bn-lin-chip .bn-lin-name, .st-bins .bn-lin-chip code { white-space: normal; overflow-wrap: anywhere; text-align: left; }
.st-bins .bn-lin-chip { height: auto; }
.st-bins .bn-lin-chip.k-ai { color: var(--bn-lin-ai); background: color-mix(in oklch, var(--bn-lin-ai) 10%, var(--bn-surface)); font-weight: 600; }
.st-bins .bn-lin-chip.k-text, .st-bins .bn-lin-chip.k-computed { border-left-style: dashed; color: var(--bn-muted); }
.st-bins .bn-lin-quote { overflow: hidden; text-overflow: ellipsis; font-style: italic; }
.st-bins .bn-lin-arrow { color: var(--bn-muted); font-size: 13px; }
.st-bins .bn-lin-part { min-width: 0; padding: 2px 8px; border-radius: 5px; background: var(--bn-surface-2); font-size: 12px; font-weight: 600; overflow-wrap: anywhere; }
.st-bins .bn-lin-part code { margin-left: 5px; font-weight: 400; font-size: 11px; }
.st-bins .bn-lin-legend > span::before { background: var(--bn-got); }
.st-bins .bn-lin-stage { display: grid; gap: 6px; padding: 10px 12px; border: 1px solid var(--bn-border); border-radius: 10px; }
.st-bins .bn-lin-stage.in { background: color-mix(in oklch, var(--bn-lin-file) 4%, transparent); }
.st-bins .bn-lin-stage.out { border-color: color-mix(in oklch, var(--bn-lg-ml) 45%, var(--bn-border)); background: color-mix(in oklch, var(--bn-lg-ml) 6%, transparent); }
.st-bins .bn-lin-stage-head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; font-size: 13px; font-weight: 600; }
.st-bins .bn-lin-step { padding: 1px 8px; border-radius: 999px; background: var(--bn-surface-2); color: var(--bn-muted); font-size: 10.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; }
.st-bins .bn-lin-stage.out .bn-lin-step { color: var(--bn-lg-ml); background: color-mix(in oklch, var(--bn-lg-ml) 16%, transparent); }
.st-bins .bn-lin-funnel { display: block; width: 100%; height: 26px; margin: -2px 0 -4px; overflow: visible; }
.st-bins .bn-lin-funnel path { stroke: color-mix(in oklch, var(--bn-lg-ai) 55%, transparent); stroke-width: 1.6; stroke-dasharray: 3 3; }
@media (prefers-reduced-motion: no-preference) { .st-bins .bn-lin-funnel path { animation: bn-lin-flow 1.4s linear infinite; } @keyframes bn-lin-flow { to { stroke-dashoffset: -12; } } }
.st-bins .bn-lin-model { display: flex; align-items: center; gap: 12px; justify-self: center; min-width: min(100%, 320px); padding: 10px 16px; border: 2px solid var(--bn-lg-ai); border-radius: 14px; background: color-mix(in oklch, var(--bn-lg-ai) 12%, var(--bn-surface)); box-shadow: 0 0 0 4px color-mix(in oklch, var(--bn-lg-ai) 10%, transparent); }
.st-bins .bn-lin-model-icon { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; background: color-mix(in oklch, var(--bn-lg-ai) 22%, transparent); color: var(--bn-lg-ai); }
.st-bins .bn-lin-model-text { display: grid; gap: 1px; }
.st-bins .bn-lin-model-text b { color: var(--bn-lg-ai); font-size: 15px; }
.st-bins .bn-lin-model-text .bn-lin-step { justify-self: start; }
.st-bins .bn-lin-down { justify-self: center; color: var(--bn-lg-ml); font-size: 18px; line-height: 1; }
.st-bins .bn-lin-product { display: grid; gap: 8px; justify-self: center; min-width: min(100%, 260px); padding: 8px 16px; border: 2px solid var(--bn-lg-ml); border-radius: 14px; background: color-mix(in oklch, var(--bn-lg-ml) 12%, var(--bn-surface)); }
.st-bins .bn-lin-product.told { justify-self: stretch; }
.st-bins .bn-lin-product-top { display: flex; align-items: center; gap: 12px; }
.st-bins .bn-lin-meaning { margin: 0; font-size: 13px; line-height: 1.5; }
.st-bins .bn-lin-meaning .bn-pr-ai-mark { margin-left: 6px; }
.st-bins .bn-lin-from { font-size: 11.5px; }
.st-bins .bn-lin-asked { display: grid; gap: 3px; font-size: 12.5px; }
.st-bins .bn-lin-asked q { font-style: italic; }
.st-bins .bn-lin-last { display: grid; gap: 4px; padding: 8px 10px; border: 1px solid color-mix(in oklch, var(--bn-lg-ml) 35%, var(--bn-border)); border-radius: 8px; background: var(--bn-surface); color: var(--bn-ink); font: inherit; text-align: left; cursor: pointer; }
.st-bins .bn-lin-last:hover { border-color: var(--bn-lg-ml); }
.st-bins .bn-lin-last-text { max-height: 150px; overflow: hidden; font-size: 12px; -webkit-mask-image: linear-gradient(to bottom, #000 70%, transparent); mask-image: linear-gradient(to bottom, #000 70%, transparent); }
.st-bins .bn-lin-last-text .bn-md-h { margin: 4px 0 2px; }
.st-bins .bn-lin-product-icon { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 10px; background: color-mix(in oklch, var(--bn-lg-ml) 22%, transparent); color: var(--bn-lg-ml); }
.st-bins .bn-lin-product .bn-lin-model-text b { color: var(--bn-lg-ml); }
.st-bins .bn-lin-product .bn-lin-step { color: var(--bn-lg-ml); background: color-mix(in oklch, var(--bn-lg-ml) 16%, transparent); }
.st-bins .bn-lin-down.out { color: var(--bn-lg-ml); }
.st-bins .bn-lin-goes-list, .st-bins .bn-lin-wrong ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.st-bins .bn-lin-goes { font-size: 12.5px; }
.st-bins .bn-lin-row.bn-lin-goes { grid-template-columns: minmax(84px, 38%) auto minmax(0, 1fr); }
.st-bins .bn-lin-row.bn-lin-goes > .bn-lin-part { justify-self: start; }
.st-bins .bn-lin-goes-to { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.st-bins .bn-lin-head-note { font-weight: 400; font-size: 12px; }
.st-bins .bn-lin-wrong { display: grid; gap: 4px; margin-top: 4px; padding-top: 8px; border-top: 1px dashed var(--bn-border); }
.st-bins .bn-lin-wrong li { display: flex; align-items: baseline; gap: 6px; color: var(--bn-muted); font-size: 12px; }
.st-bins .bn-lin-wrong li svg { flex: none; align-self: center; }
.st-bins .bn-bin.entered { overflow: visible; }
.st-bins .bn-entries { position: absolute; top: -11px; left: 12px; right: 12px; z-index: 1; display: flex; flex-wrap: nowrap; align-items: center; gap: 4px; overflow: hidden; pointer-events: none; }
.st-bins .bn-entries > * { pointer-events: auto; }
.st-bins .bn-entries-label { padding: 0 4px; border-radius: 4px; background: var(--bn-bg, var(--bn-surface)); color: var(--bn-muted); font-size: 10px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; }
.st-bins .bn-entry { display: inline-flex; align-items: center; gap: 4px; flex: 0 1 auto; min-width: 34px; max-width: 100%; overflow: hidden; padding: 0 7px; height: 20px; border: 1px dashed color-mix(in oklch, var(--bn-link) 55%, var(--bn-border)); border-radius: 6px; background: var(--bn-surface); color: var(--bn-ink); font: 11px/1 var(--bn-mono); cursor: pointer; }
.st-bins .bn-entry:hover { border-style: solid; border-color: var(--bn-link); }
.st-bins .bn-entry > code { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-entry > svg { flex: none; }
.st-bins .bn-entries-more { flex: none; padding: 0 5px; border-radius: 6px; background: var(--bn-surface); color: var(--bn-muted); font: 10.5px/18px var(--bn-mono); }
.st-bins .bn-handsto { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 2px; margin: 2px 0; padding: 0; border: 0; background: none; color: var(--bn-link); font: inherit; font-size: 11.5px; text-align: left; cursor: pointer; }
.st-bins .bn-handsto code { font-size: 11px; }
.st-bins .bn-ch-views { display: inline-flex; gap: 2px; padding: 2px; border: 1px solid var(--bn-border); border-radius: 8px; justify-self: start; margin: 4px 0; }
.st-bins .bn-ch-view { padding: 3px 12px; border: 0; border-radius: 6px; background: none; color: var(--bn-muted); font: inherit; font-size: 12px; cursor: pointer; }
.st-bins .bn-ch-view.on { background: var(--bn-surface-2); color: var(--bn-ink); font-weight: 600; }
.st-bins .bn-ch { display: grid; gap: 4px; }
.st-bins .bn-ch-list { list-style: none; margin: 0; padding: 0 0 0 12px; display: grid; gap: 4px; border-left: 2px solid color-mix(in oklch, var(--bn-border) 80%, transparent); }
.st-bins .bn-ch > .bn-ch-list { border-left-color: color-mix(in oklch, var(--bn-lg-ai) 35%, var(--bn-border)); }
.st-bins .bn-ch-item { position: relative; min-width: 0; }
.st-bins .bn-ch-item::before { content: ''; position: absolute; left: -13px; top: 15px; width: 10px; border-top: 2px solid color-mix(in oklch, var(--bn-border) 80%, transparent); }
.st-bins .bn-ch-node { width: 100%; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 8px; min-height: 30px; padding: 4px 10px; border: 1px solid var(--bn-border); border-radius: 8px; background: var(--bn-surface); color: var(--bn-ink); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
.st-bins .bn-ch-node:hover, .st-bins .bn-ch-item.open > .bn-ch-node { border-color: var(--bn-link); }
.st-bins .bn-ch-node.lit { box-shadow: 0 0 0 2px var(--bn-focus); }
.st-bins .bn-ch-node.k-ai { border-color: color-mix(in oklch, var(--bn-lg-ai) 55%, var(--bn-border)); background: color-mix(in oklch, var(--bn-lg-ai) 8%, var(--bn-surface)); }
.st-bins .bn-ch-node.k-decide { border-color: color-mix(in oklch, var(--bn-lg-rule) 55%, var(--bn-border)); }
.st-bins .bn-ch-node.k-check, .st-bins .bn-ch-node.k-parallel, .st-bins .bn-ch-node.k-write, .st-bins .bn-ch-node.k-seen { min-height: 26px; padding: 2px 10px; border-style: dashed; color: var(--bn-muted); font-size: 12px; }
.st-bins .bn-ch-icon { display: inline-grid; place-items: center; color: var(--bn-muted); }
.st-bins .k-ai > .bn-ch-icon { color: var(--bn-lg-ai); } .st-bins .k-decide > .bn-ch-icon { color: var(--bn-lg-rule); } .st-bins .k-write > .bn-ch-icon { color: var(--bn-got-ref); }
.st-bins .bn-ch-label { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 4px; min-width: 0; }
.st-bins .bn-ch-model { color: var(--bn-lg-ai); }
.st-bins .bn-ch-asks b { font-weight: 600; }
.st-bins .bn-ch-badge { display: inline-flex; align-items: center; gap: 3px; margin-left: 6px; padding: 0 6px; border-radius: 999px; background: var(--bn-surface-2); color: var(--bn-muted); font-size: 11px; }
.st-bins .bn-ch-fork { display: flex; flex-wrap: wrap; gap: 4px; width: 100%; margin-top: 2px; }
.st-bins .bn-ch-branch { padding: 0 6px; border: 1px solid color-mix(in oklch, var(--bn-lg-rule) 40%, var(--bn-border)); border-radius: 5px; font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-ch-line { color: var(--bn-muted); font: 11px var(--bn-mono); }
.st-bins .bn-ch-detail { margin: 4px 0 8px; padding: 6px 0 0; }
.st-bins .bn-ch-open { display: inline-grid; color: var(--bn-muted); transform: rotate(-90deg); transition: transform .15s; }
.st-bins .bn-ch-item.open > .bn-ch-node .bn-ch-open { transform: none; }
.st-bins .bn-ch-plain { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; margin: 2px 0 8px; padding: 8px 12px; border-radius: 8px; background: color-mix(in oklch, var(--bn-surface-2) 60%, transparent); font-size: 12.5px; line-height: 1.45; overflow-wrap: anywhere; }
.st-bins .bn-ch-plain p { margin: 0; }
.st-bins .bn-ch-cases { list-style: none; margin: 0; padding: 0; display: grid; gap: 3px; }
.st-bins .bn-ch-cases li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; }
.st-bins .bn-ch-cases .when { font-weight: 600; }
.st-bins .bn-ch-deeper { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; }
.st-bins .bn-ch-by { margin: 4px 0 0; font-size: 11.5px; }
@media (prefers-reduced-motion: reduce) { .st-bins .bn-ch-open { transition: none; } }
.st-bins .bn-ch-group { border: 1px solid color-mix(in oklch, var(--bn-border) 80%, transparent); border-radius: 10px; padding: 4px 8px 8px; background: color-mix(in oklch, var(--bn-surface-2) 40%, transparent); }
.st-bins .bn-ch-group.shut { padding-bottom: 4px; }
.st-bins .bn-ch-group-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; width: 100%; padding: 2px 0 4px; border: 0; background: none; color: var(--bn-ink); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
.st-bins .bn-ch-group.shut .bn-ch-fold { transform: rotate(-90deg); }
.st-bins .bn-ch-fold { display: inline-grid; color: var(--bn-muted); transition: transform .15s; }
.st-bins .bn-ch-what { color: var(--bn-muted); font-size: 12px; }
.st-bins .bn-ch-item.k-quiet { font-size: 12px; }
.st-bins .bn-ch-badge.loop { color: var(--bn-lg-rule); background: color-mix(in oklch, var(--bn-lg-rule) 12%, transparent); }
.st-bins .bn-ch-small { font-size: 11px; }
.st-bins .bn-lin-part.gap { background: none; padding: 0; }
.st-bins .bn-lin-part.unused { background: none; color: var(--bn-muted); font-weight: 400; }
.st-bins .bn-lin-part.gap .bn-ai-slot { font-size: 12px; }
.st-bins .bn-lin-why { font-style: italic; }
.st-bins .bn-lin-chip.k-constant b { color: var(--bn-lin-config); }
.st-bins .bn-lin .k-constant { --bn-got: var(--bn-lin-config); }
.st-bins .bn-ai-slot.filled { outline: 1px solid color-mix(in oklch, var(--bn-lg-rule) 55%, transparent); }
.st-bins .bn-lin-fills { display: grid; gap: 6px; margin: 0 0 10px; padding: 8px 12px; border-radius: 8px; background: color-mix(in oklch, var(--bn-lg-rule) 7%, transparent); }
.st-bins .bn-lin-fills ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.st-bins .bn-lin-fills li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12.5px; }
.st-bins .bn-ai-panel { container: bn-ai / inline-size; }
@container bn-ai (max-width: 440px) { .st-bins .bn-lin-row { grid-template-columns: 1fr; } .st-bins .bn-lin-row > .bn-lin-arrow { display: none; } .st-bins .bn-lin-part { justify-self: start; order: -1; } }
.st-bins .bn-got-name code { font-family: var(--bn-mono); font-size: 11.5px; font-weight: 500; }
.st-bins .bn-fl-mini.made { color: var(--bn-got-ref); }
/* What a helper makes: its template beside one it made in the last run. */
.st-bins .bn-makes { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 8px; margin-bottom: 8px; }
.st-bins .bn-makes-col { display: grid; gap: 4px; align-content: start; min-width: 0; }
.st-bins .bn-makes-page { margin: 0; padding: 8px 10px; border: 1px solid var(--bn-border); border-radius: 3px 10px 3px 3px; background: color-mix(in oklch, var(--bn-ink) 5%, var(--bn-surface)); color: var(--bn-ink); font: 11.5px/1.45 var(--bn-mono); white-space: pre-wrap; overflow-wrap: anywhere; text-align: left; max-height: 160px; overflow: hidden; }
.st-bins button.bn-makes-page { cursor: pointer; border-color: color-mix(in oklch, var(--bn-got-ref) 45%, var(--bn-border)); }
.st-bins button.bn-makes-page:hover { border-color: var(--bn-got-ref); }
.st-bins button.bn-makes-page:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; }
.st-bins .bn-fl-badges { display: flex; flex-wrap: wrap; gap: 6px; }
.st-bins .bn-fl-badge { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px 6px; max-width: 100%; padding: 4px 9px; border-radius: 6px; border: 1px solid var(--bn-border); font-size: 12px; background: var(--bn-surface); }
.st-bins .bn-fl-badge.retry { color: var(--bn-lg-ai); border-color: color-mix(in oklch, var(--bn-lg-ai) 40%, var(--bn-border)); }
.st-bins .bn-fl-badge.check { color: var(--bn-ink); border-color: color-mix(in oklch, var(--bn-lg-rule) 45%, var(--bn-border)); }
.st-bins .bn-fl-badge.check > svg { color: var(--bn-lg-rule); }
.st-bins .bn-fl-badge .bn-fl-quote { display: inline; margin: 0; }
.st-bins button.bn-fl-badge { font-family: inherit; line-height: inherit; text-align: left; cursor: pointer; }
.st-bins button.bn-fl-badge:hover { border-color: var(--bn-lg-rule); }
.st-bins button.bn-fl-badge:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; }
.st-bins button.bn-fl-badge[aria-expanded="true"] > svg:last-child { transform: rotate(180deg); }
.st-bins .bn-fl-guards { display: grid; gap: 6px; justify-items: start; min-width: 0; }
.st-bins .bn-fl-guard-list { display: grid; gap: 4px; padding-left: 10px; font-size: 12px; }
.st-bins .bn-fl-guard-list p { margin: 0; }
.st-bins .bn-fl-guard-list ul { list-style: disc; margin: 0; padding-left: 16px; display: grid; gap: 4px; }
.st-bins .bn-fl-guard-list li, .st-bins .bn-lin-wrong .bn-fl-guard-list li { display: list-item; }
.st-bins .bn-fl-why { margin: 0; max-width: 60ch; line-height: 1.5; }
.st-bins .bn-fl-open { justify-self: start; font-size: 12.5px; }
.st-bins .bn-fl-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.st-bins .bn-fl-helper { margin-top: 8px; padding: 8px 10px 10px; border: 1px dashed var(--bn-border); border-radius: 6px; }
.st-bins .bn-fl-helper-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 8px; margin-bottom: 8px; }
.st-bins .bn-fl-helper-head code { font-family: var(--bn-mono); font-size: 12px; font-weight: 600; }
.st-bins .bn-fl-node.k-lane { display: block; }
.st-bins .bn-fl-lane-head { position: relative; z-index: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 6px 10px 6px 4px; border: 1px solid var(--bn-border); border-radius: 8px; background: var(--bn-surface-2); }
.st-bins .bn-fl-lane-head > code { font-family: var(--bn-mono); font-size: 12.5px; font-weight: 650; }
.st-bins .bn-fl-lane-what { font-size: 12.5px; color: var(--bn-muted); }
.st-bins .bn-fl-lane-what.by-ai, .st-bins .bn-fl-sub.by-ai { font-style: italic; }
.st-bins .bn-fl-follow { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; font-size: 12px; }
.st-bins .bn-fl-lane-head .bn-fl-line { padding-top: 0; }
.st-bins .bn-fl-fold { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border: 0; border-radius: 4px; background: none; color: var(--bn-muted); cursor: pointer; }
.st-bins .bn-fl-fold:hover { color: var(--bn-link); background: var(--bn-surface); }
.st-bins .k-lane.shut .bn-fl-fold svg { transform: rotate(-90deg); }
.st-bins .k-lane > .bn-fl-list { margin: 12px 0 2px 14px; }
@media (prefers-reduced-motion: no-preference) { .st-bins .bn-fl-page, .st-bins .bn-fl-doc, .st-bins .bn-fl-chip { transition: border-color .15s; } }
.st-bins .bn-bin.bn-ai-off { opacity: .35; }
.st-bins .bn-bin.bn-ai-has { box-shadow: 0 0 0 2px color-mix(in oklch, var(--bn-link) 70%, transparent); }
.st-bins .bn-bin.bn-rules-has { box-shadow: 0 0 0 2px color-mix(in oklch, var(--bn-lg-rule) 70%, transparent); }
@media (prefers-reduced-motion: no-preference) { .st-bins .bn-bin.bn-ai-off { transition: opacity .2s; } }
/* A card: what an AI call is told, piece by piece, with its slots marked; how a model is made. */
.st-bins .bn-ai-cardbar { display: flex; justify-content: space-between; align-items: center; margin: 0 0 6px; }
.st-bins .bn-ai-back { font-size: 12.5px; }
.st-bins .bn-ai-sec { margin: 12px 0 0; display: grid; gap: 6px; }
.st-bins .bn-ai-what { margin: 6px 0 0; line-height: 1.5; overflow-wrap: anywhere; }
.st-bins .bn-ai-piece, .st-bins .bn-ai-saved { padding: 8px 10px; border-radius: 6px; background: color-mix(in oklch, var(--bn-ink) 5%, transparent); display: grid; gap: 6px; }
.st-bins .bn-ai-piece.role-system { box-shadow: inset 3px 0 0 var(--bn-link); }
.st-bins .bn-ai-piece-head { font-size: 12px; overflow-wrap: anywhere; }
.st-bins .bn-ai-text { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12.5px; line-height: 1.5; }
.st-bins .bn-ai-slot { display: inline-block; padding: 0 5px; margin: 0 1px; border-radius: 4px; font: 600 11px/1.6 var(--bn-mono); color: var(--bn-link); background: color-mix(in oklch, var(--bn-link) 14%, transparent); }
.st-bins .bn-ai-more { justify-self: start; font-size: 12px; }
.st-bins .bn-ai-points { margin: 6px 0 0; padding-left: 18px; display: grid; gap: 6px; line-height: 1.5; }
.st-bins .bn-ai-cite { margin-left: 2px; }
.st-bins .bn-ai-piece.flash { outline: 2px solid var(--bn-link); outline-offset: 2px; }
.st-bins .bn-ai-reply summary { cursor: pointer; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-ai-layers, .st-bins .bn-ai-codes { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; font-size: 12.5px; }
.st-bins .bn-ai-code code, .st-bins .bn-ai-layers code { font: 11.5px/1.5 var(--bn-mono); overflow-wrap: anywhere; }
.st-bins .bn-ai-code > code { display: block; margin-top: 2px; white-space: pre-wrap; color: var(--bn-muted); }
/* The reader wraps: a prompt's long lines stay inside the panel, each under its line number. */
.st-bins .bn-asset-text .bn-source-lines { width: auto; }
.st-bins .bn-asset-text .bn-source-row code { min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
/* The stops on the map: their number on the bin; the other bins step back. */
.st-bins .bn-bin.bn-off-path { opacity: .35; }
.st-bins .bn-bin.bn-on-path { box-shadow: 0 0 0 2px var(--bn-link); }
.st-bins .bn-path-n { position: absolute; top: 6px; right: 6px; min-width: 20px; height: 20px; padding: 0 6px; box-sizing: border-box; border-radius: 10px; display: grid; place-items: center; background: var(--bn-link); color: var(--bn-surface); font: 600 11px/1 var(--bn-mono); pointer-events: none; }
@media (prefers-reduced-motion: no-preference) { .st-bins .bn-bin.bn-off-path { transition: opacity .2s; } }
/* The run around an open AI call: its boxes numbered in the order they run, the call's box ringed,
   the way drawn from box to box; the other boxes step back. */
.st-bins .bn-bin.bn-off-run { opacity: .28; }
/* An outline, not a shadow: boxes of every kind set their own shadows. */
.st-bins .bn-bin.bn-on-run { outline: 1.5px solid color-mix(in oklch, var(--bn-link) 70%, transparent); outline-offset: 2px; }
.st-bins .bn-bin.bn-run-call { outline: 2.5px solid var(--bn-link); outline-offset: 3px; filter: drop-shadow(0 0 12px color-mix(in oklch, var(--bn-link) 45%, transparent)); }
.st-bins .bn-links.bn-run-layer { color: var(--bn-link); }
.st-bins .bn-run-line { fill: none; stroke: currentColor; stroke-width: 2; }
.st-bins .bn-run-line.gap { stroke-dasharray: 5 5; opacity: .65; }
.st-bins .bn-run-n rect { fill: var(--bn-surface); stroke: currentColor; stroke-width: 1.5; }
.st-bins .bn-run-n text { fill: currentColor; font: 600 11px var(--bn-mono); }
.st-bins .bn-run-n.call rect { fill: currentColor; }
.st-bins .bn-run-n.call text { fill: var(--bn-surface); }
@media (prefers-reduced-motion: no-preference) {
  .st-bins .bn-bin.bn-off-run { transition: opacity .2s; }
  .st-bins .bn-run-line.fresh:not(.gap) { stroke-dasharray: 1; stroke-dashoffset: 1; animation: bn-run-draw .7s ease-out forwards; }
  .st-bins :is(.bn-run-line.gap, .bn-run-n).fresh { animation: bn-run-fade .4s ease-out both; }
}
@keyframes bn-run-draw { to { stroke-dashoffset: 0; } }
@keyframes bn-run-fade { from { opacity: 0; } }
/* The card's list of the run: a line of numbered steps, the AI call marked. */
.st-bins .bn-run-list { list-style: none; margin: 6px 0 0; padding: 0; display: grid; gap: 2px; position: relative; }
.st-bins .bn-run-list::before { content: ''; position: absolute; left: 10px; top: 10px; bottom: 10px; width: 2px; background: color-mix(in oklch, var(--bn-link) 35%, transparent); }
.st-bins .bn-run-stop { display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 8px; align-items: start; position: relative; }
.st-bins .bn-run-dot { width: 22px; height: 22px; border-radius: 11px; display: grid; place-items: center; box-sizing: border-box; background: var(--bn-surface); border: 1.5px solid var(--bn-link); color: var(--bn-link); font: 600 11px/1 var(--bn-mono); margin-top: 3px; }
.st-bins .bn-run-stop.role-call .bn-run-dot { background: var(--bn-link); color: var(--bn-surface); }
.st-bins .bn-run-go { display: grid; gap: 1px; padding: 3px 6px 5px; margin: 0; border: 0; border-radius: 6px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; min-width: 0; }
.st-bins .bn-run-go:hover { background: var(--bn-hover, color-mix(in oklch, var(--bn-link) 10%, transparent)); }
.st-bins .bn-run-go:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-run-role { font-size: 11px; color: var(--bn-muted); letter-spacing: .02em; }
.st-bins .bn-run-what { font-size: 13px; line-height: 1.35; color: var(--bn-ink); overflow-wrap: anywhere; }
.st-bins .bn-run-where { font-size: 11.5px; color: var(--bn-muted); }
.st-bins .bn-run-stop.role-call .bn-run-go { background: color-mix(in oklch, var(--bn-link) 12%, transparent); }
.st-bins .bn-run-stop.role-call .bn-run-role { color: var(--bn-link); font-weight: 600; }
.st-bins .bn-run-hint { color: var(--bn-muted); font-weight: 400; letter-spacing: 0; text-transform: none; }
.st-bins .bn-run-also { margin-top: 6px; font-size: 12px; }
.st-bins .bn-run-story { margin-bottom: 4px; }
.st-bins .bn-run-cite { min-width: 22px; padding: 0 6px; font-family: var(--bn-mono); }
.st-bins .bn-run > .bn-run-hint { font-size: 12px; margin-top: 2px; }
.st-bins .bn-run-all { margin-top: 8px; }
.st-bins .bn-run-all > summary { cursor: pointer; color: var(--bn-muted); font-size: 12px; }
.st-bins .bn-run-all > summary:hover { color: var(--bn-ink); }
.st-bins .bn-asset-head { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; margin: 0 0 8px; padding: 0 0 10px; border-bottom: 1px solid var(--bn-hair); }
/* The title keeps room to read; the buttons go under it when the panel is narrow. */
.st-bins .bn-asset-title { flex: 1 1 240px; min-width: min(240px, 100%); }
.st-bins .bn-asset-head > :not(.bn-asset-title) { flex: 0 1 auto; }
.st-bins .bn-asset-title h3 { margin: 2px 0; font-size: 15px; overflow-wrap: anywhere; }
.st-bins .bn-asset-text { max-height: none; }
.st-bins .bn-md { line-height: 1.55; overflow-wrap: anywhere; }
.st-bins .bn-md .bn-md-h { margin: 14px 0 6px; line-height: 1.3; }
.st-bins .bn-md h2.bn-md-h { font-size: 16px; } .st-bins .bn-md h3.bn-md-h { font-size: 14.5px; } .st-bins .bn-md :is(h4, h5, h6).bn-md-h { font-size: 13px; }
.st-bins .bn-md .bn-md-p { margin: 0 0 8px; }
.st-bins .bn-md .bn-md-list { margin: 0 0 8px; padding-left: 20px; }
.st-bins .bn-md code { font: 12px/1.4 var(--bn-mono); padding: 0 3px; border-radius: 3px; background: color-mix(in oklch, var(--bn-ink) 8%, transparent); }
.st-bins .bn-md :is(.bn-md-code, .bn-md-front) { margin: 0 0 10px; padding: 8px 10px; overflow: auto; border-radius: 6px; background: color-mix(in oklch, var(--bn-ink) 6%, transparent); font: 12px/1.45 var(--bn-mono); white-space: pre-wrap; overflow-wrap: anywhere; }
.st-bins .bn-md .bn-md-code code { padding: 0; background: none; }
.st-bins .bn-md .bn-md-quote { margin: 0 0 8px; padding: 2px 0 2px 10px; border-left: 3px solid var(--bn-hair); color: var(--bn-muted); }
.st-bins .bn-yaml { line-height: 1.5; overflow-wrap: anywhere; }
.st-bins .bn-yaml .bn-md-p { margin: 0 0 6px; }
.st-bins .bn-yaml .bn-md-p:last-child { margin-bottom: 0; }
.st-bins .bn-yaml-intro { margin: 0 0 14px; padding: 8px 10px; border-radius: 6px; background: color-mix(in oklch, var(--bn-ink) 4%, transparent); color: var(--bn-muted); font-size: 12.5px; }
.st-bins .bn-yaml-intro p { margin: 0 0 6px; } .st-bins .bn-yaml-intro p:last-child { margin: 0; }
.st-bins .bn-yaml-facts { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 14px; margin: 0 0 12px; }
.st-bins .bn-yaml-facts dt { color: var(--bn-muted); font-size: 12px; padding-top: 1px; }
.st-bins .bn-yaml-facts dd { margin: 0; }
.st-bins .bn-yaml-value { font-weight: 550; }
.st-bins .bn-yaml-empty { color: var(--bn-faint); font-style: italic; }
.st-bins .bn-yaml-section { margin: 14px 0 0; }
.st-bins .bn-yaml-section.depth-1, .st-bins .bn-yaml-section.depth-2, .st-bins .bn-yaml-section.depth-3 { margin: 8px 0 0 2px; padding-left: 10px; border-left: 2px solid var(--bn-hair); }
.st-bins .bn-yaml-head { display: flex; align-items: baseline; gap: 6px; margin: 0 0 6px; }
.st-bins .bn-yaml-title { font-weight: 650; font-size: 13.5px; text-transform: capitalize; }
.st-bins .bn-yaml-count { font-size: 11px; padding: 0 6px; border-radius: 999px; background: color-mix(in oklch, var(--bn-ink) 8%, transparent); color: var(--bn-muted); }
.st-bins .bn-yaml-cards { display: grid; gap: 8px; }
.st-bins .bn-yaml-card { padding: 9px 11px; border: 1px solid var(--bn-hair); border-radius: 8px; background: var(--bn-surface); }
.st-bins .bn-yaml-name { font: 600 11.5px/1.3 var(--bn-mono); color: var(--bn-t-key); margin: 0 0 4px; }
.st-bins .bn-yaml-text { font-size: 13px; }
.st-bins .bn-yaml-note { color: var(--bn-muted); font-size: 12px; margin: 2px 0 4px; }
.st-bins .bn-yaml-tags { display: flex; flex-wrap: wrap; gap: 4px; margin: 7px 0 0; }
.st-bins .bn-yaml-tag { font-size: 11px; line-height: 1.6; padding: 0 7px; border-radius: 999px; border: 1px solid var(--bn-hair); }
.st-bins .bn-yaml-tag-key { color: var(--bn-muted); }
.st-bins .bn-yaml-list { margin: 0; padding-left: 18px; }
.st-bins .bn-yaml-list li { margin: 0 0 4px; }
.st-bins .bn-yaml-raw .y-key { color: var(--bn-t-key); } .st-bins .bn-yaml-raw .y-str { color: var(--bn-t-str); } .st-bins .bn-yaml-raw .y-num { color: var(--bn-t-num); }
.st-bins .bn-yaml-raw .y-com { color: var(--bn-faint); font-style: italic; } .st-bins .bn-yaml-raw :is(.y-dash, .y-punct) { color: var(--bn-muted); }
.st-bins .bn-md .bn-md-table { overflow: auto; margin: 0 0 10px; }
.st-bins .bn-md table { border-collapse: collapse; font-size: 12.5px; }
.st-bins .bn-md :is(th, td) { padding: 4px 8px; border: 1px solid var(--bn-hair); text-align: left; vertical-align: top; }
.st-bins .bn-md .bn-md-link { color: var(--bn-link); text-decoration: underline dotted; }
.st-bins .bn-md .bn-md-rule { border: 0; border-top: 1px solid var(--bn-hair); margin: 12px 0; }
.st-bins .bn-md { --bn-md-1: light-dark(oklch(48% .15 280), oklch(80% .12 280)); --bn-md-2: light-dark(oklch(48% .11 200), oklch(80% .1 200)); --bn-md-3: light-dark(oklch(52% .13 75), oklch(82% .12 75)); --bn-md-4: light-dark(oklch(50% .13 340), oklch(80% .11 340)); }
.st-bins .bn-md h2.bn-md-h { color: var(--bn-md-1); padding-bottom: 3px; border-bottom: 1px solid color-mix(in oklch, var(--bn-md-1) 30%, transparent); }
.st-bins .bn-md h3.bn-md-h { color: var(--bn-md-2); } .st-bins .bn-md :is(h4, h5, h6).bn-md-h { color: var(--bn-md-3); }
.st-bins .bn-md li::marker { color: var(--bn-md-1); }
.st-bins .bn-md strong { color: var(--bn-md-1); }
.st-bins .bn-md em { color: var(--bn-md-2); }
.st-bins .bn-md code { color: var(--bn-md-2); background: color-mix(in oklch, var(--bn-md-2) 12%, transparent); }
.st-bins .bn-md .bn-md-code { border-left: 3px solid var(--bn-md-2); }
.st-bins .bn-md .bn-md-front { border-left: 3px solid var(--bn-md-3); background: color-mix(in oklch, var(--bn-md-3) 8%, transparent); }
.st-bins .bn-md .bn-md-quote { border-left-color: var(--bn-md-4); background: color-mix(in oklch, var(--bn-md-4) 6%, transparent); }
.st-bins .bn-md th { background: color-mix(in oklch, var(--bn-md-1) 10%, transparent); }
.st-bins .bn-md .bn-md-tag { padding: 0 5px; border-radius: 4px; background: color-mix(in oklch, var(--bn-md-4) 14%, transparent); color: var(--bn-md-4); font: 11.5px/1.5 var(--bn-mono); }
.st-bins .bn-md .bn-md-label { margin: 12px 0 4px; color: var(--bn-md-1); font-weight: 650; }
.st-bins .bn-md li::marker { font-size: 1.15em; }
.st-bins .bn-md.prompt { padding: 10px 12px; border-radius: 8px; border: 1px dashed color-mix(in oklch, var(--bn-md-1) 40%, var(--bn-border)); }
.st-bins .bn-mapwrap.bn-br-docked .bn-tl-card { display: none; }
.st-bins .bn-branch-panel .bn-branch-bar { margin: 0 0 10px; padding: 0 0 10px; border: 0; border-bottom: 1px solid var(--bn-hair); border-radius: 0; background: transparent; }
/* Compare's panel, like the map's panel, goes under the map in a narrow pane. */
@container (max-width: 760px) {
  .st-bins { --br-panel: 0px; }
  .st-bins .bn-mapwrap.bn-br-docked > :is(.st-canvas2, .bn-yamori) { bottom: calc(var(--tl-river, 0px) + (100% - var(--tl-river, 0px)) * var(--dock-h, var(--dock-rest, .45))); }
  .st-bins :is(.bn-branch-panel, .bn-asset-panel) { top: auto; left: 0; right: 0; width: auto; height: calc((100% - var(--tl-river, 0px)) * var(--dock-h, var(--dock-rest, .45))); border-left: 0; border-top: 1px solid var(--bn-border); box-shadow: 0 -8px 24px rgba(0, 0, 0, .18); }
}
.st-bins .bn-top .bn-toolbar { flex: 1 1 420px; min-width: 0; padding: 0; margin-left: auto; flex-wrap: nowrap; }
.st-bins .bn-top .bn-searchwrap { flex: 1 1 280px; min-width: 150px; max-width: 560px; }
.st-bins .bn-rules-pill { flex: none; height: 26px; min-height: 26px; border-radius: 5px; padding-inline: 9px; font-size: 12px; font-weight: 450; white-space: nowrap; }
.st-bins .bn-top .bn-btn { min-height: 26px; }
/* The top bar scales: the path stays on one line (the parts between shrink to an ellipsis,
   with the full name on hover; System and where you are stay readable), and the search and
   tools go under it when the pane is too narrow for both, instead of squeezing the path. */
.st-bins .bn-top { flex-wrap: wrap; row-gap: 6px; }
.st-bins .bn-top > :is(.bn-icon-btn, .bn-headbranch, .bn-top-actions) { flex: none; }
.st-bins .bn-top-actions { white-space: nowrap; }
.st-bins .bn-crumbs { flex: 1 1 auto; min-width: 0; max-width: calc(100% - 130px); flex-wrap: nowrap; overflow: hidden; white-space: nowrap; overflow-wrap: normal; }
.st-bins .bn-top .bn-toolbar-actions { flex: none; flex-wrap: nowrap; }
.st-bins .bn-crumbs > :is(button, .now) { flex: 0 1 auto; min-width: 3.5ch; max-width: 24ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-crumbs > button:first-child { flex-shrink: 0; max-width: none; }
.st-bins .bn-crumbs > .now { flex-shrink: .2; max-width: 36ch; }
.st-bins .bn-crumbs > .bn-sep { flex: none; }
@container (max-width: 760px) { .st-bins .bn-rules-pill .bn-pill-label { display: none; } .st-bins .bn-rules-pill { padding-inline: 9px; } .st-bins .bn-top .bn-toolbar { flex-basis: 300px; } }
.st-bins .bn-toolbar .bn-btn[hidden] { display: none; }
.st-bins .bn-menu-item .bn-kicker { color: var(--bn-muted); }
.st-bins .bn-bp-job { margin: 4px 0 8px; }
.st-bins .bn-bp-job > summary { display: flex; align-items: baseline; gap: 8px; cursor: pointer; padding: 4px 0; }
.st-bins .bn-bp-stage { display: flex; flex-direction: column; margin: 2px 0 6px 10px; padding-left: 10px; border-left: 1px solid var(--bn-hair); }
.st-bins .bn-bp-row, .st-bins .bn-bp-commit { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 26px; padding: 3px 6px; border: 0; border-radius: 4px; background: transparent; color: var(--bn-ink); text-align: left; cursor: pointer; font: inherit; }
.st-bins .bn-bp-row:hover, .st-bins .bn-bp-commit:hover { background: var(--bn-surface-2); }
.st-bins .bn-bp-name { font-weight: 600; }
.st-bins .bn-bp-step { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--bn-ink); }
.st-bins .bn-bp-step.mono { font: 12px var(--bn-mono); }
.st-bins .bn-bp-commit { flex-direction: column; align-items: flex-start; gap: 1px; }
.st-bins .bn-bp-commit code { font: 11.5px var(--bn-mono); color: var(--bn-muted); }
.st-bins .bn-bp-commit.on { box-shadow: inset 3px 0 0 var(--bn-focus); background: var(--bn-surface-2); }
.st-bins .bn-bp-hint { margin: 0 0 4px; font-size: 12px; }
.st-bins .bn-bp-facts { margin: -2px 0 8px; font-size: 12px; overflow-wrap: anywhere; }
.st-bins .bn-bp-other { margin-top: 10px; }
.st-bins .bn-bp-other > summary { cursor: pointer; }
.st-bins .bn-section.br-sec { box-shadow: inset 3px 0 0 var(--br-changed-c); padding-left: 10px; }
.st-bins .bn-br-note { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 2px 0 6px; font-size: 12px; color: var(--br-changed-c); }
.st-bins .bn-br-note code { font: 11.5px var(--bn-mono); }
.st-bins .bn-br-commit { color: var(--bn-ink); }
.st-bins .bn-pline.br-line { background: color-mix(in srgb, var(--br-changed-c) 10%, transparent); box-shadow: inset 2px 0 0 var(--br-changed-c); }
.st-bins .bn-bin.br-mark::after { content: ''; position: absolute; left: 0; right: 0; top: 0; height: 3px; background: var(--br-c); pointer-events: none; }
.st-bins .bn-bin.br-new { --br-c: var(--br-new-c); } .st-bins .bn-bin.br-changed { --br-c: var(--br-changed-c); }
.st-bins .bn-badge.br-new, .st-bins .bn-badge.br-changed { display: inline-flex; align-items: center; gap: 4px; }
@container (max-width: 640px) {
  .st-bins .bn-mapwrap { --br-panel: 100%; }
  .st-bins .bn-mapwrap.bn-br-docked > :is(.st-canvas2, .bn-yamori) { right: 0; }
}
.st-bins .bn-br-icon { flex: none; }
.st-bins .bn-bin.br-dim { opacity: .5; }
.st-bins .bn-bin.br-dim:hover, .st-bins .bn-bin.br-dim:focus-visible { opacity: 1; }
.st-bins .bn-lg.br-new { border-color: var(--br-new-c); border-top-width: 3px; } .st-bins .bn-lg.br-changed { border-color: var(--br-changed-c); border-top-width: 3px; }
.st-bins .bn-branch-details { flex-basis: 100%; display: flex; flex-direction: column; gap: 4px; padding-top: 4px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-badge.br-new { color: var(--br-new-c); border-color: var(--br-new-c); }
.st-bins .bn-badge.br-changed { color: var(--br-changed-c); border-color: var(--br-changed-c); }
.st-bins .bn-branch-card { pointer-events: none; }
.st-bins .bn-commit + .bn-commit { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-commit code { font: 11.5px var(--bn-mono); color: var(--bn-muted); }
.st-bins .bn-commit-body { margin: 3px 0 0; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-desc-tools { display: flex; align-items: center; gap: 10px; font-size: 12px; margin-top: 2px; }
.st-bins .bn-byhand { color: var(--bn-muted); font-size: 11.5px; }
.st-bins .bn-desc-edit { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; cursor: default; }
.st-bins .bn-desc-edit textarea { box-sizing: border-box; width: 100%; min-height: 54px; resize: vertical; padding: 6px 8px; font: inherit; font-size: 13px; color: var(--bn-ink); background: var(--bn-page); border: 1px solid var(--bn-border); border-radius: 3px; }
.st-bins .bn-desc-edit .bn-actions { display: flex; align-items: center; gap: 8px; }
.st-bins .bn-data.open { border-style: solid; border-color: var(--bn-link); box-shadow: 0 0 0 2px var(--bn-glow); }
.st-bins .bn-data.dragging { opacity: .85; cursor: grabbing; }
.st-bins .bn-links.bn-quiet-files .bn-data-link { display: none; }
.st-bins .bn-links .bn-data-link.on { display: inline; stroke: var(--bn-link); opacity: 1; stroke-width: 1.6; color: var(--bn-link); }
.st-bins .bn-file-card { position: absolute; z-index: 40; box-sizing: border-box; max-height: 70%; overflow: auto; padding: 12px 14px 14px; background: var(--bn-surface); color: var(--bn-ink); border: 1px solid var(--bn-border); border-radius: 6px; box-shadow: 0 8px 28px rgba(0, 0, 0, .35); font-size: 13px; line-height: 1.45; }
.st-bins .bn-fc-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.st-bins .bn-fc-x { margin-left: auto; background: transparent; border: 0; color: var(--bn-muted); font-size: 18px; line-height: 1; cursor: pointer; padding: 2px 6px; }
.st-bins .bn-fc-x:hover { color: var(--bn-ink); }
.st-bins .bn-fc-name { font-weight: 650; font-size: 14.5px; overflow-wrap: anywhere; }
.st-bins .bn-fc-path { font: 12px/1.4 var(--bn-mono); color: var(--bn-muted); overflow-wrap: anywhere; margin-top: 2px; }
.st-bins .bn-fc-sec { font: 600 10px/1.6 var(--bn-mono); letter-spacing: .08em; text-transform: uppercase; color: var(--bn-muted); margin-top: 10px; }
.st-bins .bn-fc-list { margin: 2px 0 0; padding-left: 18px; }
.st-bins .bn-fc-list.mono { font: 12px/1.5 var(--bn-mono); overflow-wrap: anywhere; }
.st-bins .bn-fc-code { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
.st-bins .bn-fc-item + .bn-fc-item { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-links .bn-data-link { fill: none; stroke: var(--bn-muted); stroke-width: 1.2; stroke-dasharray: 4 4; opacity: .7; color: var(--bn-muted); }
.st-bins .bn-bin.compact .bn-kicker { display: none; }
.st-bins .bn-bin.step.compact.two .bn-title, .st-bins .bn-bin.stage.compact.two .bn-title, .st-bins .bn-bin.compact.two-gist .bn-title { -webkit-line-clamp: 2; }
.st-bins .bn-bin.compact.nogist .bn-gist { display: none; }
.st-bins .bn-bin .bn-gist { flex-shrink: 0; }
.st-bins .bn-dot { width: 9px; height: 9px; border-radius: 50%; flex: none; align-self: center; }
.st-bins .bn-bin.tiny { padding: 6px 10px; justify-content: center; }
.st-bins .bn-bin.plain > .bn-gist { -webkit-line-clamp: var(--lines, 2); }
.st-bins .bn-bin.tiny .bn-kicker, .st-bins .bn-bin.tiny .bn-gist, .st-bins .bn-bin.tiny .bn-meta { display: none; }
.st-bins .bn-bin.tiny .bn-title { font-size: 13px; -webkit-line-clamp: 1; }
.st-bins .bn-bin.group { background: color-mix(in srgb, var(--bn-page) 40%, var(--bn-surface)); }
.st-bins .bn-bin.shared { background: transparent; border-style: dashed; }
.st-bins .bn-bin.shared .bn-title { color: var(--bn-muted); }
.st-bins .bn-bin.here { border-color: var(--bn-focus); box-shadow: 0 0 0 1px var(--bn-focus); }
.st-bins .bn-bin.stale { border-style: dashed; border-color: var(--bn-stale); }
.st-bins .bn-bin.uses { border-color: var(--bn-link); }
.st-bins .bn-bin.sibling { opacity: .22; pointer-events: none; transition: none; }
.st-bins .bn-bin.sibling.ghost > * { visibility: hidden; }
.st-bins .bn-bin.bn-container { cursor: default; background: color-mix(in srgb, var(--bn-page) 62%, var(--bn-surface)); padding: 18px 22px; overflow: visible; }
.st-bins .bn-bin.bn-container:hover { border-color: var(--bn-border); background: color-mix(in srgb, var(--bn-page) 62%, var(--bn-surface)); }
.st-bins .bn-bin.bn-container.here { border-color: var(--bn-border); box-shadow: none; }
.st-bins .bn-bin.bn-container .bn-kicker { font-size: 11px; }
.st-bins .bn-bin.bn-container .bn-title { font-size: 17px; font-weight: 700; -webkit-line-clamp: 1; }
.st-bins .bn-bin.bn-enter { animation: bn-in .18s ease-out both; }
@keyframes bn-in { from { opacity: 0; transform: scale(.985); } to { opacity: 1; transform: none; } }
.st-bins .bn-links { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; color: var(--bn-faint); }
.st-bins .bn-links path.bn-flow { fill: none; stroke: var(--bn-faint); stroke-width: 1.6; opacity: .8; }
.st-bins .bn-links path.bn-order { stroke-dasharray: 4 5; }
.st-bins .bn-badge.ai.passed { border-style: dashed; background: transparent; opacity: .75; }
.st-bins .bn-links path.bn-lane-step { stroke: color-mix(in oklch, var(--bn-link) 70%, var(--bn-faint)); stroke-width: 1.8; opacity: .9; }
.st-bins .bn-lane { position: absolute; border: 1px solid color-mix(in oklch, var(--bn-link) 22%, transparent); background: color-mix(in oklch, var(--bn-link) 4%, transparent); border-radius: 12px; pointer-events: none; }
.st-bins .bn-lane-label { position: absolute; display: flex; align-items: center; gap: 6px; min-width: 0; white-space: nowrap; overflow: hidden; font-size: 12px; line-height: 20px; color: var(--bn-muted); pointer-events: auto; }
.st-bins .bn-lane-label .bn-lane-title { font-weight: 600; color: var(--bn-ink); }
.st-bins .bn-lane-label.others .bn-lane-title { font: 600 10.5px/20px var(--bn-mono); letter-spacing: .08em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-lane-label.one .bn-lane-title { font-weight: 500; color: var(--bn-muted); }
.st-bins .bn-lane-from { font: 11.5px/18px -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; padding: 0 6px; border-radius: 5px; background: color-mix(in oklch, var(--bn-link) 12%, transparent); color: var(--bn-ink); overflow: hidden; text-overflow: ellipsis; }
.st-bins .bn-lane-count { font-size: 11px; color: var(--bn-faint); }
.st-bins .bn-lane-uses { font-size: 11px; color: var(--bn-faint); overflow: hidden; text-overflow: ellipsis; flex: 0 100 auto; min-width: 0; }
.st-bins .bn-lane-label .bn-lane-from { flex: 0 1 auto; min-width: 0; white-space: nowrap; }
.st-bins .bn-lane-label .bn-lane-title, .st-bins .bn-lane-label .bn-lane-count { flex: none; }
.st-bins .bn-bin.dragging { cursor: grabbing; z-index: 9; box-shadow: 0 18px 40px rgba(0, 0, 0, .35); transition: none; }
.st-bins .bn-bin.swap-target { box-shadow: 0 0 0 1px var(--bn-focus); }
.st-bins .bn-bin.step .bn-title { font-size: 13.5px; }
.st-bins .bn-sheet { cursor: default; padding: 18px 20px 14px; gap: 10px; z-index: 6; overflow: hidden; }
.st-bins .bn-sheet:hover { background: var(--bn-surface); }
.st-bins .bn-sheet-head { display: flex; flex-direction: column; gap: 6px; cursor: grab; }
.st-bins .bn-sheet-title { display: flex; align-items: baseline; gap: 10px; font-size: 17px; font-weight: 700; letter-spacing: -.02em; line-height: 1.3; margin: 0; }
.st-bins .bn-chipbtn { background: none; border: 0; padding: 0; color: var(--bn-link); cursor: pointer; text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--bn-link) 40%, transparent); text-underline-offset: 3px; }
.st-bins .bn-symbol { color: var(--bn-muted); }
.st-bins .bn-binlist { position: static; }
.st-bins .bn-doc { flex: 1; min-height: 0; overflow: auto; padding: 4px 2px 12px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-section { max-width: 80ch; margin: 12px 0 4px; }
.st-bins .bn-section h3 { margin: 0 0 6px; font-size: 12.5px; font-weight: 650; }
.st-bins .bn-link { background: none; border: 0; padding: 0; color: var(--bn-link); cursor: pointer; font-weight: inherit; font-size: inherit; text-align: left; }
.st-bins .bn-pline { display: flex; gap: 10px; width: 100%; text-align: left; background: none; border: 0; border-radius: 2px; padding: 0 6px; font: 12.5px/19.5px var(--bn-mono); color: var(--bn-ink); cursor: pointer; white-space: pre-wrap; }
.st-bins .bn-pv-switch { display: inline-flex; gap: 4px; margin: 2px 0 12px; padding: 3px; border-radius: 9px; background: var(--bn-surface-2); }
.st-bins .bn-pv-switch .bn-btn[aria-pressed="true"] { background: var(--bn-surface); color: var(--bn-ink); box-shadow: 0 0 0 1px var(--bn-border); }
.st-bins .bn-where { margin: 0 0 12px; padding: 10px 12px; border: 1px solid var(--bn-border); border-radius: 10px; background: var(--bn-surface); }
.st-bins .bn-where-head { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
.st-bins .bn-where-title { font: 600 10.5px/1 var(--bn-mono); letter-spacing: .08em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-where-toggle { margin-left: auto; font-size: 11.5px; }
.st-bins .bn-where-flow, .st-bins .bn-where-ways li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.st-bins .bn-where-ways { list-style: none; margin: 8px 0 0; padding: 8px 0 0; border-top: 1px dashed var(--bn-border); display: grid; gap: 6px; }
.st-bins .bn-where-node { display: inline-flex; flex-direction: column; align-items: flex-start; gap: 1px; min-width: 0; max-width: 220px; overflow: hidden; padding: 5px 9px; border: 1px solid var(--bn-border); border-radius: 8px; background: var(--bn-surface-2); color: var(--bn-ink); text-align: left; font: inherit; cursor: pointer; }
.st-bins button.bn-where-node:hover { border-color: var(--bn-link); }
.st-bins .bn-where-node code { font: 600 11.5px/1.3 var(--bn-mono); }
.st-bins .bn-where-does { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; line-height: 1.3; color: var(--bn-muted); }
.st-bins .bn-where-node > code { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-where-node.here { cursor: default; border-color: var(--bn-link); box-shadow: 0 0 0 1px var(--bn-link) inset; background: color-mix(in oklch, var(--bn-link) 10%, var(--bn-surface-2)); }
.st-bins .bn-where-node.feeds { border-color: color-mix(in oklch, var(--bn-lg-ai) 45%, var(--bn-border)); }
.st-bins .bn-where-node.back { cursor: default; border-style: dashed; background: transparent; }
.st-bins .bn-where-ai { display: inline-flex; align-items: center; gap: 4px; font: 600 11.5px/1.3 var(--bn-mono); color: var(--bn-lg-ai); }
.st-bins .bn-where-arrow { color: var(--bn-faint); }
.st-bins .bn-where-gap { padding: 4px 8px; border: 1px dashed var(--bn-border); border-radius: 999px; background: transparent; color: var(--bn-muted); font-size: 11.5px; cursor: pointer; }
.st-bins .bn-where-starts { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.st-bins .bn-return { flex: none; margin-left: 10px; padding: 3px 10px; border: 1px solid var(--bn-link); border-radius: 999px; background: color-mix(in oklch, var(--bn-link) 12%, transparent); color: var(--bn-ink); font-size: 12px; cursor: pointer; }
.st-bins .bn-return code { font: 600 11.5px/1 var(--bn-mono); }
.st-bins .bn-where-also { margin: 8px 0 0; font-size: 11.5px; color: var(--bn-muted); }
.st-bins .bn-plainpc { display: grid; gap: 1px; }
.st-bins .bn-plainpc-line { cursor: pointer; font-size: 13.5px; line-height: 22px; }
.st-bins .bn-plainpc.writing .bn-plainpc-line { cursor: default; }
.st-bins .bn-plainpc-line.in, .st-bins .bn-plainpc .bn-logic-caption.in { animation: bn-pc-in .36s cubic-bezier(.2, .7, .2, 1) both; }
.st-bins .bn-plainpc-line.last .bn-code::after { content: ''; display: inline-block; width: 7px; height: 14px; margin-left: 3px; vertical-align: -2px; border-radius: 1px; background: var(--bn-link); animation: bn-pc-caret 1s steps(1) infinite; }
.st-bins .bn-plainpc-status { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font-size: 12.5px; color: var(--bn-muted); }
.st-bins .bn-plainpc-pulse { width: 8px; height: 8px; border-radius: 50%; background: var(--bn-link); box-shadow: 0 0 0 0 color-mix(in oklch, var(--bn-link) 45%, transparent); animation: bn-pc-pulse 1.3s ease-out infinite; }
.st-bins .bn-plainpc-elapsed { margin-left: auto; font: 11px/1 var(--bn-mono); color: var(--bn-faint); }
.st-bins .bn-plainpc-skel { height: 11px; margin-top: 7px; margin-bottom: 9px; border-radius: 6px; background: linear-gradient(90deg, var(--bn-surface-2) 0%, color-mix(in oklch, var(--bn-ink) 9%, var(--bn-surface-2)) 45%, var(--bn-surface-2) 90%); background-size: 220% 100%; animation: bn-pc-shimmer 1.6s ease-in-out infinite; }
@keyframes bn-pc-in { from { opacity: 0; transform: translateY(5px); filter: blur(1.5px); } to { opacity: 1; transform: none; filter: none; } }
@keyframes bn-pc-shimmer { from { background-position: 120% 0; } to { background-position: -120% 0; } }
@keyframes bn-pc-pulse { 0% { box-shadow: 0 0 0 0 color-mix(in oklch, var(--bn-link) 45%, transparent); } 70% { box-shadow: 0 0 0 7px transparent; } 100% { box-shadow: 0 0 0 0 transparent; } }
@keyframes bn-pc-caret { 50% { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .st-bins :is(.bn-plainpc-line.in, .bn-plainpc .bn-logic-caption.in, .bn-plainpc-skel, .bn-plainpc-pulse, .bn-plainpc-line.last .bn-code::after) { animation: none; } }
.st-bins .bn-plainpc-line.open { background: var(--bn-surface-2); box-shadow: inset 2px 0 var(--bn-link); }
.st-bins .bn-plainpc .bn-logic-caption { margin-top: 10px; }
.st-bins .bn-peek { margin: 2px 0 8px; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--bn-border); background: var(--bn-surface-2); font: 11.5px/18px var(--bn-mono); overflow-x: auto; }
.st-bins .bn-peek .bn-source-row, .st-bins .bn-walk-line { white-space: pre; }
.st-bins .bn-peek .bn-source-row { display: flex; gap: 10px; }
.st-bins .bn-peek .bn-source-gutter { flex: none; min-width: 3ch; text-align: right; color: var(--bn-faint); }
.st-bins .bn-peek-open { display: inline-block; margin-top: 4px; font: 11px/1.4 var(--bn-sans, inherit); }
.st-bins .bn-walk { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px; align-items: start; }
.st-bins .bn-walk-steps .bn-pline.lit { background: var(--bn-surface-2); box-shadow: inset 2px 0 var(--bn-link); }
.st-bins .bn-walk-code { position: sticky; top: 6px; max-height: min(62vh, 640px); overflow: auto; padding: 6px 0; border: 1px solid var(--bn-border); border-radius: 8px; background: var(--bn-surface-2); font: 11.5px/18px var(--bn-mono); }
.st-bins .bn-walk-line { display: grid; grid-template-columns: 2ch 3.5ch max-content; gap: 6px; padding: 0 10px 0 4px; transition: background-color .12s ease-out; }
.st-bins .bn-walk-line.lit { background: color-mix(in oklch, var(--bn-link) 16%, transparent); box-shadow: inset 2px 0 var(--bn-link); }
.st-bins .bn-walk-step { color: var(--bn-link); font-weight: 700; text-align: right; }
.st-bins .bn-walk-line .bn-source-gutter { color: var(--bn-faint); text-align: right; }
@container (max-width: 980px) { .st-bins .bn-walk { grid-template-columns: minmax(0, 1fr); } .st-bins .bn-walk-code { display: none; } }
.st-bins .bn-pline[data-bins] { transition: background-color .16s ease-out, box-shadow .16s ease-out; }
.st-bins .bn-pline[data-bins]:hover { background: var(--bn-surface-2); box-shadow: inset 2px 0 var(--bn-link); }
.st-bins .bn-pline[data-bins]:hover .bn-source-line { color: var(--bn-link); transform: translateX(2px); }
.st-bins .bn-pline:not([data-bins]) { cursor: default; }
.st-bins .bn-pline.note { color: var(--bn-muted); }
.st-bins .bn-pline.here { background: var(--bn-here-bg); box-shadow: inset 2px 0 0 var(--bn-focus); }
.st-bins .bn-num { flex: none; width: 2.2em; text-align: right; color: var(--bn-faint); user-select: none; }
.st-bins .bn-pline .bn-code { min-width: 0; overflow-wrap: anywhere; }
.st-bins .bn-pline .bn-source-line { align-self: start; border: 0; border-radius: 3px; background: none; color: var(--bn-muted); padding: 0; cursor: pointer; transition: color .16s ease-out, transform .16s ease-out; }
.st-bins .bn-pline .bn-source-line:hover { color: var(--bn-link); text-decoration: underline; }
.st-bins .bn-pline.source-selected { background: var(--bn-here-bg); }
.st-bins .bn-source-line[aria-pressed="true"] { font-weight: 650; color: var(--bn-link); }
.st-bins .bn-reference-name { display: inline; width: auto; max-width: 100%; border: 0; border-radius: 3px; background: transparent; color: var(--bn-link); padding: 0 1px; cursor: pointer; overflow-wrap: anywhere; text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: .2em; transition: background-color .16s ease-out; }
.st-bins .bn-reference-name:hover, .st-bins .bn-reference-name[aria-pressed="true"] { background: var(--bn-here-bg); }

.st-bins .bn-muted { color: var(--bn-muted); font-size: 12.5px; margin: 12px 0 10px; }
.st-bins .bn-bin.bn-dim { opacity: .4; }
body.vscode-high-contrast .st-bins .bn-bin.bn-dim { opacity: .5; background-image: repeating-linear-gradient(135deg, transparent 0 6px, color-mix(in srgb, var(--bn-ink) 18%, transparent) 6px 7px); }
.st-bins .bn-bin.flash { animation: bn-flash .4s ease-out 1; }
@keyframes bn-flash { 0% { box-shadow: 0 0 0 2px var(--bn-changed), 0 0 30px color-mix(in srgb, var(--bn-changed) 45%, transparent); } 100% { box-shadow: var(--bn-glow); } }
.st-bins .bn-btn.sm { padding: 3px 9px; font-size: 11.5px; }
.st-bins .bn-top-actions { display: inline-flex; align-items: center; gap: 8px; }
.st-bins button.bn-badge { cursor: pointer; font-family: inherit; }
.st-bins .bn-review { cursor: default; padding: 16px 18px; gap: 10px; z-index: 5; }
.st-bins .bn-review:hover { background: var(--bn-surface); }
.st-bins .bn-review-list { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 16px; padding-right: 4px; }
.st-bins .bn-sum { font-size: 13px; line-height: 1.45; color: var(--bn-ink); max-width: 72ch; }
.st-bins .bn-pl-summary .bn-sum { margin: 8px 0 0; }
.st-bins .bn-pl-cardbody .bn-sum { font-size: 13px; line-height: 1.55; }
.st-bins .bn-by { font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-diff { font: 12.5px/19.5px var(--bn-mono); border: 1px solid var(--bn-border); border-radius: 3px; background: var(--bn-page); max-height: 260px; overflow: auto; max-width: 78ch; }
.st-bins .bn-diff .bn-row { display: flex; white-space: pre-wrap; }
.st-bins .bn-diff .bn-no { width: 36px; flex: none; text-align: right; padding: 0 8px 0 4px; color: var(--bn-faint); user-select: none; }
.st-bins .bn-diff .bn-mark { width: 14px; flex: none; color: var(--bn-faint); }
.st-bins .bn-diff .bn-src { flex: 1; padding-right: 10px; }
.st-bins .bn-diff .bn-row.add { background: color-mix(in srgb, var(--bn-add) 13%, transparent); }
.st-bins .bn-diff .bn-row.add .bn-no, .st-bins .bn-diff .bn-row.add .bn-mark { color: var(--bn-add); }
.st-bins .bn-diff .bn-row.add .bn-no { box-shadow: inset 3px 0 0 var(--bn-add); }
.st-bins .bn-diff .bn-row.del { background: color-mix(in srgb, var(--bn-del) 11%, transparent); color: color-mix(in srgb, var(--bn-ink) 70%, var(--bn-muted)); text-decoration: line-through; text-decoration-color: color-mix(in srgb, var(--bn-del) 55%, transparent); }
.st-bins .bn-diff .bn-row.del .bn-mark { color: var(--bn-del); }
.st-bins .bn-diff .bn-row.same .bn-src { color: color-mix(in srgb, var(--bn-ink) 82%, var(--bn-muted)); }
.st-bins .bn-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.st-bins .bn-bin.culled { visibility: hidden; }
.st-bins .bn-list { position: absolute; inset: 0; overflow: auto; padding: 16px 24px; background: var(--bn-page); }
.st-bins .bn-list[hidden], .st-bins .st-canvas2[hidden] { display: none; }
.st-bins .bn-list ul { list-style: none; margin: 0; padding: 0 0 0 20px; }
.st-bins .bn-list > ul { padding: 0; }
.st-bins .bn-list li { margin: 2px 0; }
.st-bins .bn-learning ol { list-style: none; margin: 0; padding: 0; }
.st-bins .bn-learning li { padding: 6px 0; border-bottom: 1px solid var(--bn-hair); }
.st-bins .bn-learning li small { display: block; color: var(--bn-muted); }
.st-bins .bn-learning summary { cursor: pointer; margin-block: 8px; }
.st-bins .bn-health { padding: 24px clamp(14px, 4cqi, 40px) 36px; }
.st-bins .bn-health > * { max-width: 980px; margin-inline: auto; }
.st-bins .bn-hintro { padding-bottom: 20px; }
.st-bins .bn-hintro-head, .st-bins .bn-hhead { display: flex; gap: 6px 12px; flex-wrap: wrap; align-items: center; }
.st-bins .bn-hintro h2 { margin: 0; font-size: 25px; letter-spacing: -.035em; line-height: 1.2; }
.st-bins .bn-hintro p { color: var(--bn-muted); max-width: 64ch; margin: 6px 0; }
.st-bins .bn-hintro summary, .st-bins .bn-hgaps summary { color: var(--bn-link); width: fit-content; cursor: pointer; padding: 4px 0; }
.st-bins .bn-hpart { border-top: 1px solid var(--bn-border); padding: 14px 0 18px; }
.st-bins .bn-hhead { margin-bottom: 8px; }
.st-bins .bn-hhead h3 { margin: 0; font-size: 17px; letter-spacing: -.02em; overflow-wrap: anywhere; }
.st-bins .bn-hopen { margin-left: auto; color: var(--bn-link); }
.st-bins .bn-hscore { font-weight: 650; font-variant-numeric: tabular-nums; border-radius: 999px; background: color-mix(in oklch, currentColor 11%, transparent); padding: 3px 9px; font-size: 12px; white-space: nowrap; }
.st-bins .h-good { color: var(--bn-add); } .st-bins .h-fair { color: var(--bn-stale); } .st-bins .h-poor { color: var(--bn-danger); }
.st-bins .bn-hrow { display: grid; grid-template-columns: minmax(120px, 155px) minmax(48px, 1fr) 5ch minmax(0, 2.8fr); align-items: center; column-gap: 10px; padding: 8px 0; font-size: 12.5px; }
.st-bins .bn-hrow + .bn-hrow { border-top: 1px solid var(--bn-hair); }
.st-bins .bn-hlabel { font-weight: 570; }
.st-bins .bn-hbar { height: 5px; border-radius: 999px; background: var(--bn-border); overflow: hidden; }
.st-bins .bn-hbar > span { display: block; width: 0; height: 100%; background: currentColor; border-radius: inherit; }
.st-bins .bn-hval { font-variant-numeric: tabular-nums; font-weight: 650; text-align: right; }
.st-bins .bn-hdetail { color: var(--bn-muted); overflow-wrap: anywhere; }
.st-bins .bn-hgaps { display: grid; justify-items: start; gap: 8px; margin: 12px 0; }
.st-bins .bn-hchips { display: flex; flex-wrap: wrap; gap: 6px; max-width: 100%; }
.st-bins .bn-hchips button { padding: 4px 8px; max-width: 100%; background: var(--bn-surface); border: 1px solid var(--bn-hair); border-radius: 6px; overflow-wrap: anywhere; text-decoration: none; }
.st-bins .bn-hfoot { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin-top: 8px; }
.st-bins .bn-hfoot .bn-muted { margin: 0; font-size: 12px; overflow-wrap: anywhere; }
.st-bins .bn-cov { font-weight: 600; }
@container (max-width: 650px) {
  .st-bins .bn-hrow { grid-template-columns: minmax(0, 1fr) minmax(42px, 26%) 5ch; row-gap: 2px; }
  .st-bins .bn-hdetail { grid-column: 1 / -1; }
}
.st-bins .bn-list-go { display: inline-flex; gap: 8px; align-items: baseline; background: none; border: 0; padding: 3px 6px; border-radius: 3px; color: var(--bn-ink); font-size: 13px; text-align: left; cursor: pointer; }
.st-bins .bn-list-go:hover { background: var(--bn-surface-2); }
.st-bins .bn-list-go .bn-badge { margin-left: 6px; }
.st-bins .bn-code { white-space: pre-wrap; }
.st-bins { --bn-t-key: light-dark(oklch(47% .17 330), oklch(76% .13 330)); --bn-t-flow: light-dark(oklch(44% .17 290), oklch(76% .12 290)); --bn-t-fn: light-dark(oklch(47% .12 70), oklch(86% .1 95)); --bn-t-var: light-dark(oklch(44% .14 245), oklch(82% .09 225));
  --bn-t-type: light-dark(oklch(47% .1 175), oklch(79% .1 175)); --bn-t-str: light-dark(oklch(50% .15 40), oklch(77% .1 45)); --bn-t-num: light-dark(oklch(48% .12 145), oklch(84% .08 135)); }
.st-bins .bn-t-key { color: var(--bn-t-key); font-weight: 650; }
.st-bins .bn-t-flow, .st-bins .bn-t-out { color: var(--bn-t-flow); font-weight: 650; }
.st-bins .bn-t-fn { color: var(--bn-t-fn); }
.st-bins .bn-t-var { color: var(--bn-t-var); }
.st-bins .bn-t-type { color: var(--bn-t-type); }
.st-bins .bn-t-str { color: var(--bn-t-str); }
.st-bins .bn-t-num { color: var(--bn-t-num); }
.st-bins .bn-t-op { color: var(--bn-muted); }
.st-bins .bn-t-note { color: var(--bn-muted); font-style: italic; }
.st-bins .bn-t-math { font-style: italic; color: var(--bn-t-var); }
.st-bins .bn-math math { font-size: 1.08em; }
.st-bins .bn-math.display { display: block; margin: 4px 0; }
/* A FORMULA line is read as an equation: full-size fractions and sums, a little larger. */
.st-bins .bn-math.formula math { math-style: normal; font-size: 1.2em; vertical-align: middle; }
.st-bins .bn-ic { font: .92em var(--bn-mono); padding: 0 4px; border-radius: 3px; background: color-mix(in srgb, var(--bn-ink) 8%, transparent); }
body[data-palette="paper"] .st-bins { --bn-t-key: var(--read-ink); --bn-t-flow: var(--read-ink); --bn-t-fn: var(--read-ink); --bn-t-var: var(--read-ink); --bn-t-type: var(--read-ink); --bn-t-str: var(--read-ink); --bn-t-num: var(--read-ink); }
body[data-palette="paper"] .st-bins .bn-t-var, body[data-palette="paper"] .st-bins .bn-t-fn { text-decoration: underline dotted color-mix(in srgb, var(--read-ink) 35%, transparent); text-underline-offset: 3px; }
.st-bins .bn-describing { display: flex; flex-direction: column; gap: 10px; padding: 14px 2px; max-width: 80ch; }
.st-bins .bn-describe-head { display: flex; align-items: center; gap: 10px; font-size: 13.5px; }
.st-bins .bn-describe-status { margin: 0; }
.st-bins .bn-pulse { width: 9px; height: 9px; border-radius: 50%; background: var(--bn-link); box-shadow: 0 0 0 0 color-mix(in srgb, var(--bn-link) 50%, transparent); animation: bn-pulse 1.4s ease-out infinite; flex: none; }
@keyframes bn-pulse { 0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--bn-link) 55%, transparent); } 100% { box-shadow: 0 0 0 10px transparent; } }
.st-bins .bn-skeleton { display: flex; flex-direction: column; gap: 9px; padding: 6px 0 4px 2.9em; }
.st-bins .bn-skel { height: 10px; border-radius: 3px; background: linear-gradient(90deg, var(--bn-surface-2) 0%, color-mix(in srgb, var(--bn-link) 22%, var(--bn-surface-2)) 45%, var(--bn-surface-2) 90%); background-size: 220% 100%; animation: bn-shimmer 1.6s ease-in-out infinite; }
@keyframes bn-shimmer { 0% { background-position: 110% 0; } 100% { background-position: -110% 0; } }
.st-bins .bn-sheet.describing { border-color: color-mix(in srgb, var(--bn-link) 55%, var(--bn-border)); }
.st-bins .bn-sheet.describing .bn-section { opacity: .5; transition: opacity .3s; }
.st-bins .bn-pline.bn-reveal { animation: bn-line-in .32s ease-out both; }
@keyframes bn-line-in { from { opacity: 0; transform: translateY(4px); clip-path: inset(0 100% 0 0); } to { opacity: 1; transform: none; clip-path: inset(0 0 0 0); } }
.st-bins .bn-label { position: absolute; font: 600 10.5px/20px var(--bn-mono); letter-spacing: .08em; text-transform: uppercase; color: var(--bn-muted); pointer-events: none; }
.st-bins .bn-bin.method .bn-title { font-family: var(--bn-mono); font-size: 13px; color: var(--bn-t-fn); }
.st-bins .bn-bin.method.compact .bn-gist { -webkit-line-clamp: 1; }
.st-bins .bn-bin.flow.compact .bn-gist, .st-bins .bn-bin.flow.tiny .bn-meta { display: none; }
.st-bins .bn-bin.flow.compact { gap: 2px; }
.st-bins .bn-bin.flow { min-width: 0; }
.st-bins .bn-bin.flow .bn-kicker { text-transform: none; letter-spacing: 0; font-size: 11px; color: var(--bn-t-type); }
.st-bins .bn-bin.flow .bn-title { font-family: var(--bn-mono); font-size: 13.5px; font-weight: 600; color: var(--bn-t-var); }
.st-bins .bn-bin.f-in, .st-bins .bn-bin.f-out { background: transparent; border-style: dashed; }
.st-bins .bn-bin.f-in .bn-kicker, .st-bins .bn-bin.f-out .bn-kicker { color: var(--bn-muted); }
.st-bins .bn-bin.f-merge .bn-title { font-size: 18px; }
.st-bins .bn-bin.f-op .bn-title { color: var(--bn-t-fn); }
.st-bins .bn-bin.own { border-color: color-mix(in srgb, var(--bn-t-type) 45%, var(--bn-border)); }
.st-bins .bn-when { color: var(--bn-t-flow); font-size: 10.5px; overflow: hidden; text-overflow: ellipsis; }
.st-bins .bn-look { color: var(--bn-link); font-weight: 600; margin-left: auto; }
.st-bins .bn-class-gist { max-width: 90ch; margin-top: -2px; }
.st-bins .bn-inside { position: absolute; inset: 0; display: flex; flex-direction: column; gap: 12px; padding: 14px 16px 16px; background: var(--bn-page); overflow: auto; }
.st-bins .bn-inside[hidden] { display: none; }
#stages-view .st-bins .st-inside-docked { flex: 1; min-height: 230px; display: grid; grid-template-columns: minmax(0, 1fr) minmax(190px, min(32%, 310px)); align-items: stretch; gap: 10px; }
#stages-view .st-bins .st-inside-docked .st-map-left { min-height: 0; overflow: visible; }
#stages-view .st-bins .st-inside-docked .st-inside-canvas { height: auto; min-height: 0; border-radius: var(--bn-r-lg); background: var(--bn-grid) 0 0 / 18px 18px var(--bn-chrome); border-color: var(--bn-border); }
#stages-view .st-bins .st-inside-docked .st-inside-canvas > .st-canvas2 { position: absolute; inset: 0; }
#stages-view .st-bins .st-inside-docked .st-inside-panel { box-sizing: border-box; min-width: 0; max-height: none; overflow: auto; resize: none; position: static; width: auto; padding: 12px 14px; background: var(--bn-surface); border: 1px solid var(--bn-hair); border-radius: var(--bn-r-lg); overflow-wrap: anywhere; }
#stages-view .st-bins .st-inside-panel h3 { margin: 0 0 8px; font-size: 14px; }
#stages-view .st-bins .st-inside-panel p { margin: 6px 0 10px; }
#stages-view .st-bins .st-inside-panel .st-muted, #stages-view .st-bins .st-inside-bar .st-muted { color: var(--bn-muted); }
#stages-view .st-bins .st-inside-bar { margin: 0; gap: 5px 8px; }
#stages-view .st-bins .st-inside-bar button, #stages-view .st-bins .st-inside-panel button, #stages-view .st-bins .st-inside-canvas button { border-radius: 6px; min-height: 28px; white-space: normal; }
#stages-view .st-bins .st-inside-canvas .st-map-zoom { top: auto; bottom: 8px; }
#stages-view .st-bins .st-inside-node .st-node { border-radius: var(--bn-r); }
.st-bins .bn-classrow { display: grid; gap: 6px; padding-bottom: 10px; border-bottom: 1px solid var(--bn-hair); }
.st-bins .bn-classrow-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 10px; }
.st-bins .bn-classrow-head .bn-btn { background: var(--bn-surface); border-color: var(--bn-border); }
.st-bins .bn-classname { font-size: 24px; margin: 0; line-height: 1.1; letter-spacing: -.035em; overflow-wrap: anywhere; }
.st-bins .bn-classwhat { margin: 0; max-width: 72ch; color: var(--bn-muted); }
.st-bins .bn-methods { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 6px; }
.st-bins .bn-methods .bn-kicker { margin-right: 4px; }
.st-bins .bn-method { border: 1px solid var(--bn-hair); border-radius: 6px; background: var(--bn-surface); color: var(--bn-ink); font: 11.5px/1.35 var(--bn-mono); cursor: pointer; text-align: left; padding: 5px 8px; max-width: 100%; overflow-wrap: anywhere; }
.st-bins .bn-method:hover { border-color: var(--bn-focus); color: var(--bn-link); }
.st-bins .bn-inside-wait { padding: 16px; }
@container (max-width: 570px) {
  #stages-view .st-bins .st-inside-docked { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(210px, 1fr) auto; flex: 1 0 auto; }
}
.st-bins .bn-results { position: absolute; left: 0; top: calc(100% + 4px); z-index: 20; width: min(520px, 100%); box-sizing: border-box; max-height: 320px; overflow: auto; background: var(--bn-surface); border: 1px solid var(--bn-border); border-radius: 3px; box-shadow: 0 12px 32px rgba(0, 0, 0, .3); padding: 4px; }
.st-bins .bn-results[hidden] { display: none; }
.st-bins .bn-result { display: grid; grid-template-columns: 52px 1fr; column-gap: 8px; width: 100%; text-align: left; background: none; border: 0; border-radius: 3px; padding: 6px 8px; cursor: pointer; color: var(--bn-ink); }
.st-bins .bn-result.on, .st-bins .bn-result:hover { background: var(--bn-surface-2); }
.st-bins .bn-result .bn-kicker { grid-row: span 2; align-self: center; }
.st-bins .bn-result-title { font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-result-where { font-size: 11px; color: var(--bn-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-counter { min-width: 4em; }
.st-bins .bn-badge.found { border-color: var(--bn-link); color: var(--bn-link); }
.st-bins .bn-bin.bn-hit { border-color: var(--bn-link); }
.st-bins { --bn-plan: var(--vscode-charts-purple, light-dark(oklch(48% .17 300), oklch(74% .13 300))); }
.st-bins .bn-lg.plan { border: 1.5px dashed var(--bn-plan); }
.st-bins .bn-bin.willchange { outline: 1.5px dashed var(--bn-plan); outline-offset: 3px; }
.st-bins .bn-badge.planned { border-color: var(--bn-plan); color: var(--bn-plan); border-style: dashed; }
.st-bins .bn-plan-toggle { gap: 7px; }
.st-bins .bn-plan-toggle[aria-pressed="true"] { border-color: var(--bn-plan); color: var(--bn-plan); background: color-mix(in srgb, var(--bn-plan) 10%, transparent); }
.st-bins .bn-plan-dot { width: 8px; height: 8px; border-radius: 50%; border: 1.5px dashed currentColor; }
.st-bins .bn-review.bn-planned { border: 1px solid var(--bn-border); outline: none; }
.st-bins .bn-planstep { display: flex; flex-direction: column; gap: 6px; padding: 10px 0 12px; border-bottom: 1px solid var(--bn-hair); }
.st-bins .bn-planstep:last-child { border-bottom: 0; }
.st-bins .bn-planstep-title { font-size: 13px; }
.st-bins .bn-plan-head { margin-top: 10px; }
.st-bins .bn-plan-in-file { margin: 8px 0 6px; padding: 4px 0; }
body.vscode-high-contrast .st-bins .bn-bin.willchange { outline-width: 2px; }
.st-bins .bn-planview { position: absolute; inset: 0; display: flex; flex-direction: column; background: var(--bn-page); }
.st-bins .bn-planview[hidden] { display: none; }
.st-bins .bn-pl-head { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-bottom: 1px solid var(--bn-hair); min-width: 0; }
.st-bins .bn-pl-goal { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.st-bins .bn-pl-goal b { font-size: 14px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.st-bins .bn-pl-split { flex: 1; min-height: 0; display: flex; }
.st-bins .bn-pl-canvas { flex: 1; min-width: 0; position: relative; }
.st-bins .bn-pl-canvas > .st-canvas2 { position: absolute; inset: 0; }
.st-bins .bn-pl-side { flex: 0 0 clamp(340px, 42%, 620px); overflow: auto; border-left: 1px solid var(--bn-hair); padding: 16px 18px 24px; display: flex; flex-direction: column; gap: 10px; font-size: 13px; line-height: 1.5; }
.st-bins .bn-pl-split.stacked { flex-direction: column; }
.st-bins .bn-pl-split.stacked .bn-pl-canvas { flex: 0 0 42%; min-height: 220px; }
.st-bins .bn-pl-split.stacked .bn-pl-side { flex: 1; border-left: 0; border-top: 1px solid var(--bn-hair); }
/* Narrow maps stack too, also after a resize (the class is set when the plan view is drawn). */
@container (max-width: 1099px) {
  .st-bins .bn-pl-split { flex-direction: column; }
  .st-bins .bn-pl-split .bn-pl-canvas { flex: 0 0 42%; min-height: 220px; }
  .st-bins .bn-pl-split .bn-pl-side { flex: 1; border-left: 0; border-top: 1px solid var(--bn-hair); }
}
/* The map's small stroked icons (agent, timeline, rules and plan views), in place of text symbols. */
.st-bins .bn-ico { width: 14px; height: 14px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.st-bins .bn-pl-summary > summary { cursor: pointer; color: var(--bn-link); font-size: 12.5px; }
.st-bins .bn-pl-review { display: flex; flex-direction: column; gap: 16px; padding: 16px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r-lg); background: var(--bn-surface); }
.st-bins .bn-pl-rpart { display: flex; flex-direction: column; gap: 8px; }
.st-bins .bn-pl-rhead { margin: 0; font: 600 12px/1.4 var(--bn-mono); letter-spacing: .06em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-pl-request { margin: 0; font-size: 14px; line-height: 1.5; color: var(--bn-ink); max-width: 70ch; }
.st-bins .bn-pl-rlist { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.st-bins .bn-pl-decision, .st-bins .bn-pl-reason { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r); background: var(--bn-page); }
.st-bins .bn-pl-decision { border-left: 3px solid var(--bn-plan); }
.st-bins .bn-pl-behaviour { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.45; color: var(--bn-ink); overflow-wrap: anywhere; }
.st-bins .bn-pl-asked { margin: 0; font-size: 12.5px; line-height: 1.5; color: var(--bn-muted); }
.st-bins .bn-pl-from { display: block; margin-bottom: 2px; font-size: 12px; font-style: normal; color: var(--bn-muted); }
.st-bins .bn-pl-line code { display: block; padding: 6px 8px; border-radius: var(--bn-r); background: var(--bn-surface-2); font: 12px/1.5 var(--bn-mono); color: var(--bn-ink); white-space: pre-wrap; overflow-wrap: anywhere; }
.st-bins .bn-pl-quote { margin: 0; padding: 2px 0 2px 12px; border-left: 2px solid var(--bn-border); font-size: 13px; line-height: 1.5; font-style: italic; color: var(--bn-ink); overflow-wrap: anywhere; }
/* What an agent's plan changes in files the map does not have: a plain list under the steps. */
.st-bins .bn-pl-unmapped > summary { cursor: pointer; color: var(--bn-link); font-size: 12.5px; }
.st-bins .bn-pl-unmapped ul { margin: 8px 0 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; line-height: 1.5; color: var(--bn-muted); overflow-wrap: anywhere; }
.st-bins .bn-pl-card { border: 1px solid var(--bn-border); border-radius: 3px; background: var(--bn-surface); }
.st-bins .bn-pl-card[open] { background: color-mix(in srgb, var(--bn-ink) 2%, var(--bn-surface)); }
.st-bins .bn-pl-card.done { opacity: .7; }
.st-bins .bn-pl-sum { display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; cursor: pointer; list-style: none; }
.st-bins .bn-pl-sum::-webkit-details-marker { display: none; }
.st-bins .bn-pl-sum:hover { background: var(--bn-surface-2); }
.st-bins .bn-pl-num { flex: none; width: 22px; height: 22px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font: 700 11.5px var(--bn-mono); background: var(--bn-ink); color: var(--bn-page); margin-top: 1px; }
.st-bins .bn-pl-sumtext { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.st-bins .bn-pl-steptitle { font-size: 13.5px; font-weight: 650; }
.st-bins .bn-pl-where { font: 11.5px var(--bn-mono); color: var(--bn-muted); }
.st-bins .bn-pl-preview { font-size: 12.5px; color: var(--bn-muted); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.st-bins .bn-pl-cardbody { display: flex; flex-direction: column; gap: 10px; padding: 0 14px 14px 44px; }
.st-bins .bn-pl-cardbody .bn-by { font-size: 12px; line-height: 1.5; }
.st-bins .bn-plan-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.st-bins .bn-plan-noteedit { flex-direction: column; align-items: stretch; }
.st-bins .bn-pl-title { margin: 0; font-size: 15px; font-weight: 700; word-break: break-word; }
.st-bins .bn-pl-steps { margin: 2px 0 0; display: flex; flex-direction: column; gap: 8px; }
.st-bins .bn-pl-links { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
.st-bins .bn-pl-link { stroke: var(--bn-muted); stroke-width: 1; opacity: .3; }
.st-bins .bn-pl-link.reference { stroke-dasharray: 4 4; }
.st-bins .bn-pl-link.on { opacity: .9; stroke: var(--bn-link); }
.st-bins .bn-pl-file, .st-bins .bn-pl-idea { position: absolute; box-sizing: border-box; cursor: pointer; transition: opacity .15s ease; }
.st-bins .bn-pl-file { display: flex; flex-direction: column; gap: 3px; padding: 10px 12px; background: var(--change-bg, var(--bn-surface)); border: 1px solid var(--change-border, var(--bn-border)); color: var(--change-ink, var(--bn-ink)); box-shadow: 3px 3px 0 var(--change-border, var(--bn-border)); }
.st-bins .bn-pl-file.reference { border-style: dashed; box-shadow: none; }
.st-bins .bn-pl-file.on { outline: 2px solid var(--bn-focus); outline-offset: 2px; }
.st-bins .bn-pl-name { font: 700 15px var(--bn-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-pl-path { font: 11px/14px var(--bn-mono); opacity: .9; word-break: break-all; }
.st-bins .bn-pl-caption { margin-top: auto; font-size: 11.5px; opacity: .85; }
.st-bins .bn-pl-badge { position: absolute; left: -9px; top: -9px; min-width: 18px; height: 18px; padding: 0 5px; box-sizing: border-box; background: var(--bn-ink); color: var(--bn-page); font: 700 11px/18px var(--bn-mono); text-align: center; }
.st-bins .bn-pl-ideatext { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.st-bins .bn-pl-idea { display: flex; align-items: center; justify-content: center; text-align: center; padding: 4px 10px; font-size: 14px; font-weight: 500; line-height: 1.3; color: var(--change-ink, var(--bn-muted)); background: var(--bn-page); }
.st-bins .bn-pl-idea:hover, .st-bins .bn-pl-idea.on { text-decoration: underline; text-underline-offset: 5px; color: var(--change-ink, var(--bn-ink)); }
.st-bins .faded { opacity: .28; }
.st-bins .change-add { --change-bg: light-dark(oklch(95% .035 150), oklch(25% .035 150)); --change-ink: light-dark(oklch(34% .08 150), oklch(86% .12 150)); --change-border: light-dark(oklch(65% .11 150), oklch(64% .12 150)); }
.st-bins .change-remove { --change-bg: light-dark(oklch(95% .03 25), oklch(25% .035 25)); --change-ink: light-dark(oklch(42% .13 25), oklch(86% .1 25)); --change-border: light-dark(oklch(65% .13 25), oklch(65% .13 25)); }
.st-bins .change-change { --change-bg: light-dark(oklch(96% .06 90), oklch(26% .035 90)); --change-ink: light-dark(oklch(39% .075 75), oklch(90% .12 90)); --change-border: light-dark(oklch(68% .12 85), oklch(70% .12 90)); }
.st-bins .bn-pp { border: 1px solid var(--bn-border); border-radius: 3px; background: var(--bn-page); font: 12px/18.5px var(--bn-mono); max-height: 320px; overflow: auto; padding: 4px 0 6px; }
.st-bins .bn-pp-title { display: flex; justify-content: space-between; gap: 8px; padding: 2px 10px 4px; color: var(--bn-muted); font-size: 11px; border-bottom: 1px solid var(--bn-hair); margin-bottom: 4px; }
.st-bins .bn-pp-heading { padding: 4px 10px 0; font-weight: 650; color: var(--bn-ink); }
.st-bins .bn-pp-line { display: flex; gap: 8px; padding: 0 10px 0 4px; white-space: pre-wrap; }
.st-bins .bn-pp-line.diff-add { background: color-mix(in srgb, var(--bn-add) 13%, transparent); }
.st-bins .bn-pp-line.diff-change { background: color-mix(in srgb, var(--bn-stale) 12%, transparent); }
.st-bins .bn-pp-sign { width: 1em; flex: none; text-align: center; color: var(--bn-add); }
.st-bins .bn-pp-line.diff-change .bn-pp-sign { color: var(--bn-stale); }
.st-bins .bn-pp-src { flex: none; min-width: 3.6em; background: none; border: 0; padding: 0; color: var(--bn-link); font: inherit; cursor: pointer; text-align: right; }
.st-bins .bn-pp .bn-num { width: 1.8em; flex: none; }
.st-bins .bn-pp-body { flex: 1; min-width: 0; }
.st-bins .bn-pp-more summary { padding: 2px 10px; color: var(--bn-link); cursor: pointer; font: 12px var(--vscode-font-family, system-ui); }
.st-bins .bn-plan-note { margin: 0; font-size: 12.5px; white-space: pre-wrap; padding: 8px 10px; border-radius: 3px; background: var(--bn-surface-2); }
.st-bins .bn-plan-noteedit { display: flex; gap: 6px; align-items: flex-start; }
.st-bins .bn-plan-noteedit textarea { flex: 1; min-height: 30px; resize: vertical; padding: 6px 8px; background: var(--bn-page); border: 1px solid var(--bn-border); border-radius: 3px; font-size: 12.5px; color: var(--bn-ink); }
.st-bins .bn-plan-noteedit textarea:focus { border-color: var(--bn-focus); }
.st-bins .bn-plan-actions { flex-wrap: wrap; row-gap: 6px; }
.st-bins .bn-plan-busy { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--bn-link); padding: 6px 0; }
.st-bins .bn-bin.hued, .st-bins .bn-sheet.hued { --accent: light-dark(oklch(47% .11 var(--hue)), oklch(78% .1 var(--hue))); --wash: color-mix(in oklch, var(--accent) 6%, var(--bn-surface)); background: var(--wash); border-color: color-mix(in oklch, var(--accent) 30%, var(--bn-border)); }
.st-bins .bn-bin.hued:hover { background: color-mix(in oklch, var(--accent) 10%, var(--bn-surface)); border-color: color-mix(in oklch, var(--accent) 55%, var(--bn-border)); }
.st-bins .bn-bin.hued.bn-container { --wash: color-mix(in oklch, var(--accent) 4%, var(--bn-page)); }
.st-bins .bn-bin.hued > .bn-kicker, .st-bins .bn-sheet.hued .bn-sheet-head > .bn-kicker { color: var(--accent); }
.st-bins .bn-bin.hued > .bn-kicker::before, .st-bins .bn-sheet.hued .bn-sheet-head > .bn-kicker::before { content: ''; display: inline-block; width: 7px; height: 7px; margin: 0 8px 1px 0; vertical-align: middle; background: var(--accent); }
.st-bins .bn-bin.hued.stale { border-color: var(--bn-stale); }
.st-bins .bn-bin.hued.here { border-color: var(--bn-focus); }
.st-bins .bn-kind { display: inline-block; padding: 0 6px; border-radius: 3px; font: 600 10.5px/17px var(--vscode-font-family, system-ui); background: var(--change-bg, var(--bn-surface-2)); color: var(--change-ink, var(--bn-ink)); border: 1px solid var(--change-border, var(--bn-border)); vertical-align: 1px; }
body[data-palette="paper"] .st-bins .bn-bin.hued, body.vscode-high-contrast .st-bins .bn-bin.hued { --wash: var(--bn-surface); --accent: var(--bn-ink); border-color: var(--bn-border); }
.st-bins .bn-empty { position: absolute; color: var(--bn-faint); font-size: 12.5px; }
.st-bins .st-canvas-html.moving { cursor: grabbing; }
body[data-palette="paper"] .st-bins { color-scheme: light; --bn-page: var(--read-page); --bn-ink: var(--read-ink); --bn-muted: var(--read-muted); --bn-faint: var(--read-muted); --bn-surface: var(--read-surface); --bn-surface-2: var(--read-hover); --bn-chrome: var(--read-header); --bn-border: color-mix(in srgb, var(--read-border) 55%, var(--read-page)); --bn-hair: var(--bn-border); --bn-grid: radial-gradient(circle, color-mix(in srgb, var(--read-ink) 18%, transparent) 1px, transparent 1.15px); --bn-focus: var(--read-ink); --bn-link: var(--read-ink); --bn-btn: var(--read-accent); --bn-on-btn: var(--read-on-accent); --av-cyan: var(--read-ink); --av-amber: #8a6100; }
body[data-palette="paper"]:has(#stages-view.st-bins-on) { background: var(--read-page); }
body.vscode-high-contrast .st-bins { --bn-border: var(--vscode-contrastBorder, var(--bn-ink)); --bn-glow: none; }
body.vscode-high-contrast .st-bins .bn-bin { border-width: 2px; }
body.vscode-high-contrast .st-bins .bn-bin.sibling { opacity: .5; }
/* Yamori's own work (AI CLI wording jobs, reading past sessions): quiet unless it works. A slow
   pulse and a "working" word on the bin and card; one strip along the bottom of the map
   with the live line, the last steps, queue progress and three attempt ticks; a status
   word in the corner. Words carry the state, never colour alone; no error red. */
.st-bins .bn-trust { font-size: 10.5px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--bn-faint); }
.st-bins .bn-trust.t-stale { color: var(--bn-stale); }
.st-bins .bn-bin.agent-working { box-shadow: 0 0 0 1px var(--bn-focus); animation: bn-agent-pulse 1600ms ease-in-out infinite; }
@keyframes bn-agent-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .72; } }
.st-bins .bn-agent-mark { flex: none; margin-left: 8px; font-size: 10.5px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--bn-focus); }
.st-bins .bn-agent-word { position: absolute; top: 12px; right: 16px; z-index: 6; font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--bn-muted); pointer-events: none; }
.st-bins .bn-agent-strip { position: absolute; z-index: 7; box-sizing: border-box; display: grid; grid-template-columns: 1fr auto; gap: 4px 18px; padding: 10px 14px 11px; background: var(--bn-surface); border: 1px solid var(--bn-border); border-radius: 8px; box-shadow: var(--bn-shadow); font-size: 12.5px; line-height: 1.45; }
.st-bins .bn-agent-strip[hidden] { display: none; }
.st-bins .bn-ag-main { display: flex; gap: 12px; align-items: flex-start; min-width: 0; }
.st-bins .bn-ag-scene { flex: none; display: flex; align-items: center; justify-content: center; gap: 1px; width: 48px; height: 34px; border: 1px solid var(--bn-border); border-radius: 6px; background: var(--bn-page); }
.st-bins .bn-ag-gecko { width: 22px; height: 16px; image-rendering: pixelated; }
.st-bins .bn-ag-prop { min-width: 12px; text-align: center; font: 600 13px/1 system-ui, sans-serif; color: var(--bn-focus); }
.st-bins .bn-ag-scene[data-stage="read"] .bn-ag-gecko { animation: bn-gecko-read 1.3s steps(3, end) infinite; }
.st-bins .bn-ag-scene[data-stage="think"] .bn-ag-prop { animation: bn-gecko-think 1.25s steps(3, end) infinite; }
.st-bins .bn-ag-scene[data-stage="write"] .bn-ag-gecko { animation: bn-gecko-review 1.7s steps(2, end) infinite; }
.st-bins .bn-ag-scene[data-stage="write"] .bn-ag-prop { animation: bn-gecko-write .85s steps(3, end) infinite; }
.st-bins .bn-ag-scene[data-stage="review"] .bn-ag-gecko { animation: bn-gecko-review 1.35s steps(2, end) infinite; }
.st-bins .bn-ag-scene[data-stage="skipped"] .bn-ag-prop, .st-bins .bn-ag-scene[data-stage="done"] .bn-ag-prop { color: var(--bn-muted); }
@keyframes bn-gecko-read { 0%, 100% { transform: translateX(-2px); } 50% { transform: translateX(2px); } }
@keyframes bn-gecko-think { 0%, 100% { opacity: .5; } 65% { opacity: 1; } }
@keyframes bn-gecko-write { 0%, 100% { transform: translate(-1px, 1px) rotate(-10deg); } 55% { transform: translate(2px, -1px) rotate(10deg); } }
@keyframes bn-gecko-review { 0%, 100% { transform: rotate(0); } 50% { transform: rotate(9deg); } }
.st-bins.bn-still .bn-ag-gecko, .st-bins.bn-still .bn-ag-prop { animation: none; }
.st-bins .bn-ag-who { font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-ag-who b { color: var(--bn-ink); font-weight: 650; }
.st-bins .bn-ag-steps { margin: 2px 0 0; padding: 0; list-style: none; }
.st-bins .bn-ag-steps li { color: var(--bn-muted); }
.st-bins .bn-ag-steps li.now { color: var(--bn-ink); font-weight: 500; }
.st-bins .bn-ag-steps li.fresh { animation: bn-ag-line 200ms cubic-bezier(.25,.46,.45,.94) both; }
@keyframes bn-ag-line { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
.st-bins .bn-ag-earlier { background: none; border: 0; padding: 0; font: inherit; font-size: 11px; color: var(--bn-faint); cursor: pointer; }
.st-bins .bn-ag-earlier:hover { color: var(--bn-muted); }
.st-bins .bn-ag-side { display: flex; flex-direction: column; align-items: flex-end; gap: 3px; font-size: 11px; color: var(--bn-muted); white-space: nowrap; }
.st-bins .bn-ag-ticks { display: inline-flex; gap: 3px; margin-right: 6px; vertical-align: middle; }
.st-bins .bn-ag-ticks i { width: 6px; height: 6px; border-radius: 1px; border: 1px solid var(--bn-muted); }
.st-bins .bn-ag-ticks i.on { background: var(--bn-muted); }
.st-bins .bn-ag-skipped { font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins.bn-still .bn-bin.agent-working, .st-bins.bn-still .bn-ag-steps li.fresh { animation: none; opacity: 1; }
/* Yamori asks (a commit's behaviour change, in plain words): a small
   stack of at most three, newest on top, flowing in word by word. Click a question to fly to its place. Quiet when
   there are none; still with reduced motion. */
.st-bins .bn-asks { position: absolute; top: 8px; right: 14px; z-index: 7; width: min(420px, calc(100% - 28px)); max-height: calc(100% - 16px); overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 10px; padding: 12px; border-radius: 12px; border: 1px solid var(--bn-border); background: var(--bn-surface); box-shadow: 0 10px 30px rgba(0, 0, 0, .28); }
.st-bins .bn-asks[hidden] { display: none; }
/* Folded, the questions live in a pill in the top bar, off the map; a new one drops down
   for a few seconds, then folds back. Click the pill (or the map, or Escape) to fold. */
.st-bins .bn-asks-pill { display: inline-flex; align-items: center; gap: 6px; }
.st-bins .bn-asks-pill[hidden] { display: none; }
.st-bins .bn-asks-pill img { width: 14px; height: 14px; image-rendering: pixelated; }
.st-bins .bn-asks-count { min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; display: inline-grid; place-items: center; font-size: 11px; font-weight: 700; color: var(--bn-page); background: var(--bn-link); }
.st-bins .bn-asks-pill.new .bn-asks-count { animation: bn-pulse 1.4s ease-out 3; }
.st-bins .bn-asks-pill[aria-expanded="true"] { border-color: var(--bn-link); }
/* Past agent sessions: a search hit's matched words, the line on a commit's card, the settings line. */
.st-bins .bn-result-mark { background: color-mix(in srgb, var(--bn-link) 22%, transparent); color: inherit; border-radius: 2px; padding: 0 1px; }
.st-bins .bn-ask-session { display: block; margin: 2px 0 0 18px; font-size: 12px; text-align: left; }
.st-bins .bn-agents-past { margin: 8px 0 0; }
.st-bins .bn-tl-past { margin-top: 10px; }
.st-bins .bn-tl-past > summary { cursor: pointer; list-style: revert; margin: 8px 0 0; font: 600 12px/1.4 var(--bn-mono); letter-spacing: .06em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-tl-pastrow { all: unset; box-sizing: border-box; width: 100%; display: grid; grid-template-columns: 50px minmax(0, 1fr); gap: 8px; align-items: start; padding: 6px 4px; cursor: pointer; border-radius: var(--bn-r); }
.st-bins .bn-tl-pastrow:hover { background: var(--bn-surface); }
.st-bins .bn-tl-pastrow:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -2px; }
.st-bins .bn-asks-head { display: flex; align-items: center; gap: 6px; font-size: 10.5px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-asks-head img { width: 15px; height: 15px; image-rendering: pixelated; }
.st-bins .bn-ask { --hue: 230; --accent: light-dark(oklch(50% .13 var(--hue)), oklch(78% .11 var(--hue))); position: relative; overflow: hidden; pointer-events: auto; display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; align-items: start; padding: 12px; border-radius: 10px; border: 1px solid color-mix(in oklch, var(--accent) 28%, var(--bn-border)); background: color-mix(in oklch, var(--accent) 7%, var(--bn-surface)); box-shadow: 0 4px 14px rgba(0, 0, 0, .16); }
.st-bins .bn-ask-text { background: none; border: 0; padding: 0; text-align: left; font: inherit; font-size: 13px; line-height: 1.45; color: var(--bn-ink); cursor: pointer; }
.st-bins .bn-ask-text:hover { color: var(--accent); }
.st-bins .bn-ask .bn-w { display: inline-block; white-space: pre; }
.st-bins .bn-ask.flowing .bn-w { animation: bn-ask-word 460ms cubic-bezier(.2, .8, .2, 1) both; animation-delay: calc(var(--i) * 42ms + 140ms); }
.st-bins .bn-ask.new { animation: bn-ask-in 560ms cubic-bezier(.2, .8, .2, 1) both; }
.st-bins .bn-ask.leaving { animation: bn-ask-out 340ms cubic-bezier(.4, 0, .6, 1) both; }
.st-bins .bn-ask-where { font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-asks .bn-ask { box-shadow: none; }
.st-bins .bn-ask-group { gap: 10px; }
.st-bins .bn-ask-from { display: flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 600; color: var(--accent); }
.st-bins .bn-ask-from i { font-style: normal; }
.st-bins .bn-ask-title { font-size: 13.5px; font-weight: 600; line-height: 1.35; color: var(--bn-ink); margin-top: -4px; }
/* A card keeps its full height in the panel: the panel scrolls, a card never clips. */
.st-bins .bn-asks > .bn-ask { flex-shrink: 0; }
.st-bins .bn-ask-b { gap: 8px; }
.st-bins .bn-ask-say { margin: 0; font-size: 13px; line-height: 1.5; color: var(--bn-ink); }
.st-bins .bn-ask-say strong { font-weight: 600; }
.st-bins .bn-ask-say.writing { color: var(--bn-muted); }
.st-bins .bn-ask-say.writing::after { content: ' · writing it up…'; font-style: italic; animation: bn-pulse 1.6s ease-in-out infinite; }
.st-bins .bn-ask-chips { display: flex; flex-wrap: wrap; gap: 4px 6px; }
.st-bins .bn-ask-chip { max-width: 100%; display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--bn-hair); background: var(--bn-surface-2); font: inherit; font-size: 11.5px; line-height: 1.5; color: var(--bn-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.st-bins button.bn-ask-chip { cursor: pointer; }
.st-bins button.bn-ask-chip:hover { border-color: color-mix(in oklch, var(--accent) 50%, var(--bn-border)); color: var(--accent); }
.st-bins .bn-ask-chip.count { background: none; color: var(--bn-muted); }
.st-bins .bn-ask-chip.ai { border-color: color-mix(in oklch, var(--bn-ai, var(--accent)) 40%, var(--bn-hair)); }
.st-bins .bn-ask-b .bn-ask-acts { max-height: none; opacity: 1; margin-top: 2px; }
.st-bins .bn-ask-code { font-size: 11.5px; }
.st-bins .bn-ask-code summary { cursor: pointer; color: var(--bn-link); }
.st-bins .bn-ask-code .bn-ask-item { margin-top: 8px; }
.st-bins .bn-ask-code pre { margin: 4px 0 0; padding: 8px; border-radius: 6px; background: var(--bn-surface-2); font-size: 11px; line-height: 1.45; white-space: pre-wrap; word-break: break-word; max-height: 200px; overflow: auto; }
.st-bins .bn-ask-code .add { color: var(--bn-changed); }
.st-bins .bn-ask-code .del { color: var(--bn-danger); }
.st-bins .bn-ask-item { display: flex; flex-direction: column; gap: 6px; padding-top: 10px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-ask-fn { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; background: none; border: 0; padding: 0; font: inherit; text-align: left; cursor: pointer; color: var(--bn-ink); }
.st-bins .bn-ask-fn code { font-size: 12.5px; font-weight: 600; }
.st-bins .bn-ask-fn:hover code { color: var(--accent); }
.st-bins .bn-ask-in { font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-ask-facts { margin: 0; padding-left: 16px; display: flex; flex-direction: column; gap: 2px; font-size: 12px; line-height: 1.45; color: var(--bn-ink); }
.st-bins .bn-ask-facts code, .st-bins .bn-ask-callers code { font-size: 11.5px; padding: 0 3px; border-radius: 3px; background: var(--bn-surface-2); }
.st-bins .bn-ask-facts-none, .st-bins .bn-ask-callers { margin: 0; font-size: 11.5px; line-height: 1.5; color: var(--bn-muted); }
.st-bins .bn-ask-concern { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border-radius: 8px; border-left: 2px solid color-mix(in oklch, var(--accent) 60%, transparent); background: color-mix(in oklch, var(--accent) 6%, transparent); }
.st-bins .bn-ask-label { font-size: 10.5px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-ask-q { margin: 0; font-size: 13px; line-height: 1.45; color: var(--bn-ink); }
.st-bins .bn-ask-why { margin: 0; font-size: 11.5px; line-height: 1.45; color: var(--bn-muted); }
.st-bins .bn-ask-at { align-self: flex-start; max-width: 100%; text-align: left; justify-content: flex-start; white-space: normal; }
.st-bins .bn-ask-tail { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px; }
.st-bins .bn-ask-diff[open] { flex-basis: 100%; order: 2; }
.st-bins .bn-ask-diff { min-width: 0; flex: 1; font-size: 11.5px; }
.st-bins .bn-ask-diff summary { cursor: pointer; color: var(--bn-link); }
.st-bins .bn-ask-diff pre { margin: 6px 0 0; padding: 8px; border-radius: 6px; background: var(--bn-surface-2); font-size: 11px; line-height: 1.45; white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow: auto; }
.st-bins .bn-ask-diff .add { color: var(--bn-changed); }
.st-bins .bn-ask-diff .del { color: var(--bn-danger); }
.st-bins .bn-ask-agent { flex: none; margin-left: auto; background: none; border: 1px solid color-mix(in oklch, var(--accent) 35%, var(--bn-border)); border-radius: 999px; padding: 3px 10px; font: inherit; font-size: 11.5px; color: var(--bn-ink); cursor: pointer; }
.st-bins .bn-ask-agent:hover { background: color-mix(in oklch, var(--accent) 16%, transparent); }
.st-bins .bn-ask-group .bn-ask-acts { max-height: none; opacity: 1; margin-top: 2px; }
.st-bins .bn-ask-acts { display: flex; gap: 6px; margin-top: 4px; max-height: 0; opacity: 0; overflow: hidden; transition: max-height .25s ease-out, opacity .2s ease-out; }
.st-bins .bn-ask:hover .bn-ask-acts, .st-bins .bn-ask:focus-within .bn-ask-acts { max-height: 40px; opacity: 1; }
.st-bins .bn-ask-acts button { background: none; border: 1px solid color-mix(in oklch, var(--accent) 35%, var(--bn-border)); border-radius: 999px; padding: 3px 10px; font: inherit; font-size: 11.5px; color: var(--bn-ink); cursor: pointer; }
.st-bins .bn-ask-acts button:hover { background: color-mix(in oklch, var(--accent) 16%, transparent); }
@keyframes bn-ask-in { from { opacity: 0; transform: translateY(18px) scale(.96); filter: blur(6px); } to { opacity: 1; transform: none; filter: none; } }
@keyframes bn-ask-out { to { opacity: 0; transform: translateX(28px) scale(.97); filter: blur(4px); } }
@keyframes bn-ask-word { from { opacity: 0; transform: translateY(7px); filter: blur(3px); } to { opacity: 1; transform: none; filter: none; } }
.st-bins.bn-still .bn-ask, .st-bins.bn-still .bn-ask .bn-w { animation: none; filter: none; }
/* Map surfaces and semantic states */
.st-bins .bn-bin { border-radius: var(--bn-r-lg); padding: 10px 12px; gap: 4px; box-shadow: var(--bn-shadow); }
.st-bins .bn-bin.hued, .st-bins .bn-sheet.hued { background: var(--bn-surface); border-color: var(--bn-border); }
.st-bins .bn-bin.hued:hover { background: var(--bn-surface-2); border-color: color-mix(in oklch, var(--bn-ink) 30%, var(--bn-page)); }
.st-bins .bn-bin.hued.bn-container { background: color-mix(in oklch, var(--bn-page) 96%, var(--accent)); }
.st-bins .bn-bin.hued > .bn-kicker::before, .st-bins .bn-sheet.hued .bn-sheet-head > .bn-kicker::before { border-radius: 50%; }
.st-bins .bn-badges { flex: 0 0 auto; max-width: 100%; min-width: 0; justify-content: flex-start; }
.st-bins .bn-badge.br-new, .st-bins .bn-badge.br-changed { background: color-mix(in oklch, currentColor 10%, transparent); border-color: transparent; }
.st-bins .bn-bin.br-mark::after { display: none; }
.st-bins .bn-bin.br-mark { border-color: color-mix(in oklch, var(--br-c) 56%, var(--bn-border)); }
.st-bins .bn-bin.br-dim { background: var(--bn-chrome); opacity: 1; box-shadow: none; }
.st-bins .bn-bin.br-dim:hover { background: var(--bn-surface); }
.st-bins .bn-bin.stage:not(.tiny):not(.nogist) .bn-gist { -webkit-line-clamp: 2; }
/* Labels: sentence case, the UI font; numbers line up. */
.st-bins .bn-kicker { font: 500 11.5px/1.5 var(--vscode-font-family, system-ui, sans-serif); letter-spacing: 0; text-transform: none; color: var(--bn-muted); font-variant-numeric: tabular-nums; }
.st-bins .bn-binlist > .bn-bin.job > .bn-kicker { display: none; }
.st-bins .bn-title { font-weight: 600; font-size: 14px; line-height: 1.3; letter-spacing: 0; }
.st-bins .bn-bin.roomy .bn-title { font-size: 16px; }
.st-bins .bn-bin.bn-container > .bn-head .bn-title, .st-bins .bn-sheet-title { font-size: 16px; font-weight: 600; letter-spacing: -.005em; }
.st-bins .bn-gist { font-size: 13px; line-height: 1.5; }
.st-bins .bn-bin.compact .bn-gist { font-size: 12px; }
.st-bins .bn-meta { font-size: 12px; gap: 6px; }
.st-bins .bn-file { font-size: 11.5px; }
.st-bins .bn-trust { font-size: 11.5px; font-weight: 500; letter-spacing: 0; text-transform: none; color: var(--bn-hint); }
.st-bins .bn-trust.t-stale { color: var(--bn-stale); font-weight: 600; }
/* Badges: small text labels with a hairline; status colour plus the words. */
.st-bins .bn-badge { font-size: 11px; font-weight: 600; padding: 2px 6px; border-radius: var(--bn-r); letter-spacing: 0; }
/* Status: border style and a label, no glow. Pending solid, stale dashed, planned a dashed outline. */
.st-bins .bn-bin.here { box-shadow: 0 0 0 1px var(--bn-focus); }
.st-bins .bn-bin.willchange { outline: 1px dashed var(--bn-plan); outline-offset: 3px; }
@keyframes bn-flash { 0% { outline: 2px solid var(--bn-changed); outline-offset: 4px; } 100% { outline: 2px solid transparent; outline-offset: 2px; } }
/* Neighbours around the bin you entered: a faint shape only. */
.st-bins .bn-bin.sibling { opacity: .14; border-style: solid !important; outline: none !important; box-shadow: none !important; }
body.vscode-high-contrast .st-bins .bn-bin.sibling { opacity: .4; }
/* Links between bins: thinner. */
.st-bins .bn-links path.bn-flow { stroke-width: 1.25; opacity: .7; }
/* Files read and written: hairline, square-ish, the direction in words. */
.st-bins .bn-data { border-style: solid; border-color: var(--bn-border); border-radius: var(--bn-r); background: var(--bn-surface); padding: 6px 10px; }
.st-bins .bn-data.out { border-color: color-mix(in oklch, var(--bn-out) 42%, var(--bn-border)); }
.st-bins .bn-data-kind { font: 500 11px/1.3 var(--vscode-font-family, system-ui, sans-serif); letter-spacing: 0; text-transform: none; }
.st-bins .bn-data.open { box-shadow: 0 0 0 2px var(--bn-focus); }
.st-bins .bn-file-card { border-radius: var(--bn-r-lg); box-shadow: 0 6px 20px rgba(0, 0, 0, .28); }
.st-bins .bn-fc-sec, .st-bins .bn-kicker.bn-plan-head { font: 600 11.5px/1.6 var(--vscode-font-family, system-ui, sans-serif); letter-spacing: 0; text-transform: none; }
.st-bins .bn-review { border-radius: var(--bn-r-lg); }
@container (max-width: 680px) {
  .st-bins .bn-searchwrap { order: 2; flex-basis: 100%; max-width: none; }
  .st-bins .bn-toolbar-actions { position: static; }
}
@container (max-width: 470px) {
  .st-bins .bn-top, .st-bins .bn-toolbar { gap: 5px; }
  .st-bins .bn-toolbar-actions { margin-left: 0; }
  .st-bins .bn-modes .bn-btn svg { display: none; }
  .st-bins .bn-top { flex-wrap: wrap; }
  .st-bins .bn-legend-body { right: auto; left: 0; }
  .st-bins .bn-hopen { margin-left: 0; }
}
@media (pointer: coarse) {
  .st-bins .bn-toolbar .bn-btn, .st-bins .bn-top .bn-icon-btn, .st-bins .bn-search, .st-bins .bn-classrow .bn-btn { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) { .st-bins * { transition: none !important; animation: none !important; } }
/* Step cards: the title keeps the width. AI and rules sit on a quiet second row, as small
   marks, so a name is not cut off to make room for a pill. */
.st-bins .bn-bin.step:not(.bn-container) > .bn-head { flex-direction: column; align-items: stretch; flex-wrap: nowrap; gap: 5px; }
.st-bins .bn-bin.step:not(.bn-container) > .bn-head > .bn-title { flex: 1 1 auto; width: 100%; min-width: 0; max-width: none; font-size: 12.5px; font-weight: 450; line-height: 1.36; -webkit-line-clamp: 2; }
.st-bins .bn-bin.step:not(.bn-container).compact > .bn-head > .bn-title,
.st-bins .bn-bin.step:not(.bn-container).tiny > .bn-head > .bn-title { flex: 1 1 auto; min-width: 0; width: 100%; -webkit-line-clamp: 2; }
.st-bins .bn-bin.step:not(.bn-container) > .bn-head > .bn-badges { margin-left: 0; width: 100%; min-height: 13px; justify-content: flex-start; gap: 10px; overflow: visible; flex-wrap: wrap; }
.st-bins .bn-bin.step:not(.bn-container) .bn-badge-word { display: inline; }
.st-bins .bn-bin .bn-badge.ai,
.st-bins .bn-bin .bn-badge.rules { display: inline-flex; align-items: center; gap: 4px; border: 0; background: transparent; padding: 0; border-radius: 0; box-shadow: none; font-size: 10.5px; font-weight: 450; line-height: 13px; }
.st-bins .bn-bin .bn-badge.ai { color: var(--bn-link); }
.st-bins .bn-bin .bn-badge.rules { color: var(--bn-lg-rule); }
.st-bins .bn-bin .bn-badge.ai:not(.passed)::before,
.st-bins .bn-bin .bn-badge.rules::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: currentColor; opacity: .8; flex: none; }
.st-bins .bn-bin .bn-badge.rules::before { border-radius: 1.5px; }
.st-bins .bn-bin .bn-badge.rules svg { display: none; }
.st-bins .bn-bin.step:not(.bn-container) .bn-badge.br-new,
.st-bins .bn-bin.step:not(.bn-container) .bn-badge.br-changed { margin-left: auto; border: 0; background: transparent; padding: 0; font-size: 10.5px; font-weight: 450; }
.st-bins .bn-bin.step:not(.bn-container) .bn-badge.br-changed svg,
.st-bins .bn-bin.step:not(.bn-container) .bn-badge.br-new svg { display: none; }
.st-bins .bn-bin.step:not(.bn-container) .bn-badge.br-changed::before,
.st-bins .bn-bin.step:not(.bn-container) .bn-badge.br-new::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: currentColor; opacity: .9; }
/* Search: grouped list, hairline, the same type scale as the bar. */
.st-bins .bn-results { top: calc(100% + 6px); width: min(520px, calc(100vw - 24px)); max-height: min(440px, 70vh); padding: 0; border: 1px solid var(--bn-border); border-radius: 8px; background: color-mix(in oklch, var(--bn-chrome) 88%, var(--bn-page)); box-shadow: 0 16px 40px rgba(0, 0, 0, .45); }
.st-bins .bn-result-group { display: flex; align-items: center; gap: 6px; padding: 8px 14px 4px; font-size: 10.5px; font-weight: 500; letter-spacing: .07em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-result-group span { letter-spacing: 0; color: var(--bn-faint); font-variant-numeric: tabular-nums; }
.st-bins .bn-result + .bn-result-group { margin-top: 4px; padding-top: 8px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-result { grid-template-columns: 72px minmax(0, 1fr); column-gap: 8px; align-items: center; margin: 0 6px; padding: 6px 8px; min-height: 32px; border-radius: 5px; }
.st-bins .bn-result .bn-kicker { grid-row: span 2; font-size: 10px; letter-spacing: .04em; text-transform: uppercase; }
.st-bins .bn-result-title { font-size: 12.5px; }
.st-bins .bn-result-where { font-size: 11px; }
.st-bins .bn-result mark { background: color-mix(in oklch, var(--av-cyan, #5cc8ff) 22%, transparent); color: var(--bn-ink); border-radius: 2px; padding: 0 1px; }
.st-bins .bn-result-foot { display: flex; align-items: center; gap: 14px; padding: 6px 14px; border-top: 1px solid var(--bn-hair); background: color-mix(in oklch, var(--bn-page) 70%, var(--bn-chrome)); font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-result-foot span { display: inline-flex; align-items: center; gap: 5px; }
.st-bins .bn-result-foot kbd { font: 500 10px/14px var(--bn-mono); padding: 0 4px; border: 1px solid var(--bn-border); border-radius: 3px; background: var(--bn-surface); }
.st-bins .bn-result-foot .bn-result-note { margin-left: auto; }
/* Behaviour cards in the asks stack: a bordered card, not a hairline row. */
.st-bins .bn-asks { top: 8px; right: 14px; width: min(372px, calc(100% - 28px)); max-height: calc(100% - var(--tl-river, 0px) - 16px); padding: 12px; gap: 10px; border-radius: 12px; border: 1px solid var(--bn-hair); background: var(--bn-chrome); box-shadow: var(--bn-popover); }
.st-bins .bn-ask { padding: 10px 12px; gap: 6px; border-radius: 8px; border: 1px solid var(--bn-hair); background: var(--bn-surface-2); box-shadow: none; }
/* Search floats from the top bar, above the side panel, with no sideways scroll. */
.st-bins .bn-searchwrap { overflow: visible; }
.st-bins .bn-results { top: calc(100% + 6px); right: 0; left: auto; width: min(520px, calc(100cqi - 24px)); max-width: calc(100cqi - 24px); max-height: min(440px, 70vh); padding: 0; overflow-x: hidden; overflow-y: auto; border: 1px solid var(--bn-border); border-radius: 8px; background: #181b22; box-shadow: 0 16px 40px rgba(0, 0, 0, .5), 0 0 0 1px rgba(0, 0, 0, .35); z-index: 80; }
.st-bins .bn-result-group { display: flex; align-items: center; gap: 6px; padding: 8px 14px 4px; font-size: 10.5px; font-weight: 500; letter-spacing: .07em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-result-group span { letter-spacing: 0; color: var(--bn-faint); font-variant-numeric: tabular-nums; }
.st-bins .bn-result-group .bn-result-note { margin-left: auto; text-transform: none; letter-spacing: 0; font-weight: 400; font-size: 11px; color: var(--bn-faint); }
.st-bins .bn-result + .bn-result-group { margin-top: 2px; padding-top: 8px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-result { display: grid; grid-template-columns: 18px minmax(0, 1fr); grid-template-areas: 'ic title' 'ic where'; column-gap: 9px; row-gap: 1px; align-items: center; width: auto; margin: 0 6px; padding: 6px 8px; min-height: 32px; border-radius: 5px; }
.st-bins .bn-result-ic { grid-area: ic; width: 18px; height: 18px; display: grid; place-items: center; color: var(--bn-muted); }
.st-bins .bn-result-ic::before { content: ''; width: 13px; height: 10px; box-sizing: border-box; border: 1.3px solid currentColor; border-radius: 2px; box-shadow: inset 0 3px 0 currentColor; }
.st-bins .bn-result.kind-change .bn-result-ic::before, .st-bins .bn-result.kind-session .bn-result-ic::before { width: 11px; height: 11px; border-radius: 50%; box-shadow: none; }
.st-bins .bn-result.kind-process .bn-result-ic::before, .st-bins .bn-result.kind-trace .bn-result-ic::before { height: 11px; border: 0; border-radius: 0; box-shadow: none; background: linear-gradient(currentColor, currentColor) 0 1px / 100% 1.3px, linear-gradient(currentColor, currentColor) 0 5px / 100% 1.3px, linear-gradient(currentColor, currentColor) 0 9px / 72% 1.3px no-repeat; }
.st-bins .bn-result .bn-kicker { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.st-bins .bn-result-title { grid-area: title; font-size: 12.5px; font-weight: 600; color: var(--bn-ink); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-result-where { grid-area: where; font-size: 11px; color: var(--bn-muted); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-result.kind-change { grid-template-columns: 18px minmax(0, 1fr) auto; grid-template-areas: 'ic title when'; }
.st-bins .bn-result.kind-change .bn-result-where { grid-area: when; font-variant-numeric: tabular-nums; }
.st-bins .bn-result.on, .st-bins .bn-result:hover { background: #22262e; }
.st-bins .bn-result mark, .st-bins .bn-result-mark { background: rgba(88, 182, 245, .18); color: #bfe6fb; border-radius: 2px; padding: 0 1px; }
.st-bins .bn-result-foot { display: flex; align-items: center; gap: 14px; padding: 6px 14px; border-top: 1px solid var(--bn-hair); background: #15171c; font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-result-foot span { display: inline-flex; align-items: center; gap: 5px; }
.st-bins .bn-result-foot kbd { font: 500 10px/14px var(--bn-mono); padding: 0 4px; border: 1px solid var(--bn-border); border-radius: 3px; background: var(--bn-surface-2); color: var(--bn-muted); }
.st-bins .bn-result-foot .bn-result-note { margin-left: auto; }
.st-bins .bn-menu-item { grid-template-columns: minmax(0, 1fr); grid-template-areas: 'title' 'where'; }
.st-bins .bn-menu-item .bn-result-ic { display: none; }
/* Step cards: title full width, quiet dots on the second row, no Step N eyebrow or note icon until hover. */
.st-bins .bn-bin.hued > .bn-kicker::before, .st-bins .bn-sheet.hued .bn-sheet-head > .bn-kicker::before { display: none; }
.st-bins .bn-bin.step:not(.bn-container) { padding: 9px 11px 8px; gap: 5px; border-radius: 7px; background: var(--bn-surface-2); box-shadow: none; justify-content: center; }
.st-bins .bn-bin.step:not(.bn-container):hover { border-color: #3a4254; background: var(--bn-surface-2); }
.st-bins .bn-bin.step:not(.bn-container).here, .st-bins .bn-bin.step:not(.bn-container):focus-visible { border-color: color-mix(in srgb, var(--bn-focus) 55%, var(--bn-hair)); background: #1b2128; box-shadow: 0 0 0 1px color-mix(in srgb, var(--bn-focus) 28%, transparent); }
.st-bins .bn-bin.step:not(.bn-container) > .bn-kicker,
.st-bins .bn-bin.step:not(.bn-container) > .bn-gist,
.st-bins .bn-bin.step:not(.bn-container) > .bn-entries { display: none; }
.st-bins .bn-bin.step:not(.bn-container) > .bn-meta { position: static; height: 0; min-height: 0; margin: 0; overflow: visible; gap: 0; }
.st-bins .bn-bin.step:not(.bn-container) > .bn-meta > :not(.bn-yamori-step) { display: none; }
.st-bins .bn-bin.step:not(.bn-container) .bn-yamori-step { position: absolute; top: 6px; right: 6px; opacity: 0; }
.st-bins .bn-bin.step:not(.bn-container):hover .bn-yamori-step,
.st-bins .bn-bin.step:not(.bn-container):focus-within .bn-yamori-step,
.st-bins .bn-bin.step:not(.bn-container) .bn-yamori-step[aria-expanded="true"] { opacity: 1; }
.st-bins .bn-bin.step:not(.bn-container) .bn-br-long { display: none; }
.st-bins .bn-bin.bn-container { padding: 0 0 8px; gap: 0; border-radius: 10px; border-color: #3a4654; background: color-mix(in srgb, var(--bn-chrome) 92%, transparent); box-shadow: 0 0 0 1px rgba(0, 0, 0, .35), 0 12px 32px rgba(0, 0, 0, .28); }
.st-bins .bn-bin.bn-container:hover, .st-bins .bn-bin.hued.bn-container { background: color-mix(in srgb, var(--bn-chrome) 92%, transparent); border-color: #3a4654; }
.st-bins .bn-bin.bn-container > .bn-kicker { display: none; }
.st-bins .bn-bin.bn-container > .bn-head { padding: 11px 14px 8px; margin: 0; border-bottom: 1px solid var(--bn-hair); align-items: center; }
.st-bins .bn-bin.bn-container > .bn-head .bn-title { font-size: 13px; font-weight: 600; }
.st-bins .bn-bin.bn-container > .bn-trigger { display: flex; align-items: baseline; gap: 8px; padding: 8px 14px 0; min-width: 0; font-size: 11.5px; color: var(--bn-muted); }
.st-bins .bn-bin.bn-container > .bn-trigger b { font-weight: 500; color: var(--bn-ink); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-bin.bn-container > .bn-trigger .bn-trigger-lbl { flex: none; font-size: 10px; letter-spacing: .07em; text-transform: uppercase; color: var(--bn-faint); }
.st-bins .bn-bin.bn-container > .bn-trigger .bn-trigger-when { margin-left: auto; flex: none; font-size: 11px; color: var(--bn-faint); }
.st-bins .bn-canvas-key { flex: 0 1 auto; min-width: 0; display: flex; flex-wrap: wrap; justify-content: flex-end; height: 1.5em; overflow: hidden; gap: 14px; align-items: center; font-size: 11px; color: var(--bn-muted); pointer-events: none; white-space: nowrap; }
/* On the parts there is nothing it would explain. */
.st-bins .bn-at-parts .bn-canvas-key { visibility: hidden; }
.st-bins .bn-canvas-key span { display: inline-flex; align-items: center; gap: 5px; }
.st-bins .bn-canvas-key i { width: 5px; height: 5px; border-radius: 50%; display: inline-block; }
.st-bins .bn-canvas-key i.ai { background: var(--bn-focus); opacity: .8; }
.st-bins .bn-canvas-key i.rule { border-radius: 1.5px; background: var(--av-amber); opacity: .85; }
.st-bins .bn-canvas-key i.chg { background: var(--av-amber); }
.st-bins .bn-rules-pill::after { content: ''; width: 0; height: 0; border-left: 3.5px solid transparent; border-right: 3.5px solid transparent; border-top: 4px solid currentColor; opacity: .7; margin-left: 2px; }
.st-bins .bn-data { border-radius: 6px; background: var(--bn-chrome); padding: 7px 10px 8px; }
.st-bins .bn-tl-past > summary, .st-bins .bn-tl-pastsum { font: 500 10.5px/1.4 var(--vscode-font-family, system-ui, sans-serif); letter-spacing: .07em; text-transform: uppercase; color: var(--bn-muted); }
`;

function createBinsView(env) {
  const { h, send } = env;
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : callback => setTimeout(callback, 16);
  const shell = () => env.getState() || {};
  const webState = env.webState || { get: () => undefined, set() {} };
  const reducedMotion = () => typeof matchMedia === 'function' && !!matchMedia('(prefers-reduced-motion: reduce)').matches;
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  // Each job has a hue (a calm palette clear of the state colours: green pending, yellow
  // stale, blue here, violet planned); its stages, steps and file carry it too, so colour
  // says which job you are in. Marks and washes, never side stripes.
  const HUES = [25, 195, 285, 55, 235, 330];
  const hueOf = part => { const index = (data.parts?.parts || Object.values(data.sys).find(item => item?.parts)?.parts || []).findIndex(item => item.id === part); return index < 0 ? undefined : HUES[index % HUES.length]; };
  const tint = (node, part) => { const hue = part === undefined ? undefined : hueOf(part); if (hue !== undefined) { node.style.setProperty?.('--hue', String(hue)); node.classList.add('hued'); } return node; };
  // Bins that open into a level of their own (stages, steps and files come next).
  const ENTERABLE = new Set(['job', 'group', 'stage', 'step', 'flow']);
  const ENTER_MS = 280;
  // What the view knows (map/* replies) and where it is. path: the bins entered, from
  // the system down: { key, kind, title, part?, stage?, position?, members? }.
  const data = { rev: undefined, parts: undefined, sys: {}, steps: {}, step: {}, layers: {}, assets: {}, inputPaths: {}, health: undefined, branches: undefined, branch: undefined, here: undefined, plan: undefined, planSig: undefined, logic: undefined, logicFor: {} };
  const stepKey = value => value.part + '|' + value.stage + '|' + value.position;
  // Decisions taken here: id → { status, part, stage, rev } (counted out until the replies catch up),
  // what was asked, notes being written, and the bins an approval left "changed".
  // Track progress by function. File-wide updates from Read still use the file alone.
  const describing = new Map();
  const ui = { showPlan: true, planned: new Map(), search: { q: '', hits: [], at: 0, counts: new Map() }, ai: { open: false, filter: '' }, flash: new Set(), path: [], frame: undefined, animating: false, semanticAt: 0, landed: false, focusKey: undefined, press: undefined, nodes: new Map(), drag: undefined, draws: 0, layout: {} };
  // Bins you dragged: { 'container>bin': { x, y } } in ten-thousandths of the container's inner box,
  // so a place holds whatever the canvas size. From .yamori (the shell) and the webview state.
  const loadLayout = () => { ui.layout = { ...(shell().binsLayout || {}), ...(webState.get()?.bins?.layout || {}) }; ui.pseudoView = webState.get()?.bins?.pseudoView || ui.pseudoView; };

  // --- map/* requests: one in flight per layer, a reply older than the latest is dropped ---
  let seq = 1000000;
  const latest = {}, inflight = {};
  const keyOf = (kind, value = {}) => kind + '|' + [value.part, value.stage, value.position].filter(item => item !== undefined && item !== null).join('|');
  const have = (kind, value) => { const hit = kind === 'parts' ? data.parts : kind === 'system' ? data.sys[value.part] : kind === 'steps' ? data.steps[value.part] : kind === 'step' ? data.step[stepKey(value)] : kind === 'layers' ? data.layers[value.part] : kind === 'assets' ? data.assets[value.part] : kind === 'inputPaths' ? data.inputPaths[value.part] : kind === 'health' ? data.health : kind === 'branches' ? data.branches : undefined; return hit && (data.rev === undefined || hit.rev === data.rev) ? hit : undefined; };
  function want(kind, value = {}) {
    const key = keyOf(kind, value);
    // One read ahead waits its turn on the host; one asked for by a press does not.
    if (have(kind, value) || (key in inflight && inflight[key] === data.rev && (value.ahead || !readAhead.sent.has(key)))) return;
    const req = ++seq; latest[key] = req; inflight[key] = data.rev;
    if (value.ahead) readAhead.sent.add(key); else readAhead.sent.delete(key);
    send('map/' + kind, { req, ...value });
  }
  // The steps a feature's card lists, read before one is pressed, one after the other: a press then
  // finds everything here. Only what the host reads from this computer; nothing is asked of a model.
  const AHEAD_MOST = 60;
  const readAhead = { rows: [], sent: new Set(), process: undefined, processes: new Map() };
  const processKey = root => [root.file, root.symbol, root.line].join('|');
  const rowOf = ({ part, stage, file, symbol }) => { const payload = data.steps[part]; return payload?.stages?.[stage]?.find(row => payload.files[row.f] === file && (row.symbol === symbol || row.symbol.endsWith('.' + symbol))); };
  // A step's place can become another's when the map is written again: what is kept for it goes.
  function forgetMoved(part) {
    const payload = data.steps[part];
    for (const [key, step] of Object.entries(data.step)) {
      if (step.part !== part || !step.file) continue;
      const row = payload.stages?.[step.stage]?.find(one => one.position === step.position);
      if (!row || payload.files[row.f] !== step.file || row.symbol !== step.symbol) delete data.step[key];
    }
  }
  // A process just opened, with what the host said of it.
  function showProcess(message) {
    const state = ui.ai.process;
    state.result = message;
    // Lanes on the way to an AI call start open; helpers' chips start shut.
    state.open = new Set();
    state.shut = new Set();
    // Its account and the words for its unnamed functions: saved ones come with it; otherwise the AI CLI is asked.
    if (message.story) state.story = message.story;
    else if ((message.process?.size || 0) >= 3) { state.storyReq = ++seq; state.storyStatus = 'asking'; send('map/processStory', { req: state.storyReq, ...state.root }); }
  }
  function aheadOf(rows) {
    readAhead.rows = rows.slice(0, AHEAD_MOST);
    if (!rows.length) readAhead.processes.clear();
    nextAhead();
  }
  function nextAhead() {
    if (!readAhead.rows.length || readAhead.process || [...readAhead.sent].some(key => key in inflight && inflight[key] === data.rev)) return;
    readAhead.sent.clear();
    const ask = (kind, value) => { if (have(kind, value)) return false; want(kind, { ...value, ahead: true }); return true; };
    for (const { part } of readAhead.rows) if (ask('system', { part }) || ask('steps', { part })) return;
    for (const one of readAhead.rows) {
      const row = rowOf(one);
      if (!row) continue;
      if (ask('step', { part: one.part, stage: one.stage, position: row.position })) return;
      const root = { file: one.file, symbol: row.symbol, line: row.line_start };
      if (!data.logic?.steps?.[one.file + '#' + row.symbol] || readAhead.processes.get(processKey(root))?.rev === data.rev) continue;
      readAhead.process = { req: ++seq, key: processKey(root), rev: data.rev };
      send('map/process', { req: readAhead.process.req, ...root, ahead: true });
      return;
    }
  }

  // --- chrome ---
  const icon = (path, size = 16) => env.s('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' }, env.s('path', { d: path }));
  const tool = (action, label, path, attrs = {}) => h('button', { type: 'button', class: 'bn-btn', data: { bins: action }, ...attrs }, path ? icon(path) : undefined, label);
  const crumbs = h('nav', { class: 'bn-crumbs', 'aria-label': 'Location' });
  // The branch checked out: the map (and its history) is of this branch.
  const headChip = h('span', { class: 'bn-headbranch', role: 'status', hidden: true });
  const notices = h('div', { class: 'bn-notices' });
  const back = tool('back', '', 'M14 6l-6 6 6 6', { class: 'bn-btn bn-icon-btn', 'aria-label': 'Back', title: 'Back one level (Esc)' });
  // One screen (v8 U1): no view tabs. The list and Map health open from the search box's
  // menu; while one shows, Map brings the map back.
  const mapButton = tool('map', 'Map', 'M14 6l-6 6 6 6', { 'aria-pressed': 'true', 'aria-controls': 'bn-map-canvas', title: 'Back to the map' });
  mapButton.hidden = true;
  const listButton = tool('list', 'List', 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01', { 'aria-pressed': 'false', 'aria-controls': 'bn-map-list', title: 'Browse jobs, stages and steps (L)' });
  const healthButton = tool('health', 'Map health', 'M3 12h4l3-7 4 14 3-7h4', { 'aria-pressed': 'false', 'aria-controls': 'bn-map-health' });
  // The gear: settings (Yamori history, your agents, your learning trail).
  const agentsButton = tool('agentsToggle', '', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z', { class: 'bn-btn bn-icon-btn bn-gear', 'aria-label': 'Settings', title: 'Settings: Yamori history, your agents, your learning trail', 'aria-expanded': 'false', 'aria-haspopup': 'dialog', 'aria-controls': 'bn-agents-panel' });
  // The rules your agents follow here, for the whole repo (the panel's rules view).
  const rulesPill = tool('rules', h('span', { class: 'bn-pill-label' }, 'Rules for agents'), 'M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z', { class: 'bn-btn bn-rules-pill', 'aria-label': 'Rules for agents', 'aria-pressed': 'false', 'aria-controls': 'bn-side', title: 'The rules your agents follow in this project' });
  const agentsClose = tool('agentsClose', '', 'M6 6l12 12M18 6L6 18', { class: 'bn-btn bn-icon-btn', 'aria-label': 'Close agents' });
  const agentsRefresh = tool('agentsRefresh', 'Refresh', 'M20 11a8 8 0 1 0-2 6M20 5v6h-6', { class: 'bn-btn sm bn-set-refresh', title: 'Look for your agents again' });
  const agentsBody = h('div', { class: 'bn-agents-body' });
  // Settings as pages: a menu on the left, one page at a time on the right, under its breadcrumb.
  const agentsNav = h('nav', { class: 'bn-set-nav', 'aria-label': 'Settings pages' });
  const agentsCrumb = h('span', { class: 'bn-set-crumb-page' });
  const agentsPanel = h('section', { id: 'bn-agents-panel', class: 'bn-agents-panel', role: 'dialog', 'aria-labelledby': 'bn-agents-heading' },
    h('div', { class: 'bn-set' }, agentsNav, h('div', { class: 'bn-set-main' },
      h('header', { class: 'bn-agents-header' }, h('div', { class: 'bn-set-crumb' }, h('h2', { id: 'bn-agents-heading' }, 'Settings'), h('span', { class: 'bn-set-sep', 'aria-hidden': 'true' }, '›'), agentsCrumb),
        h('div', { class: 'bn-actions' }, agentsClose)), agentsBody)));
  agentsPanel.hidden = true;
  // Compare is the river of another branch: its chip in the river's label opens this list.
  const branchButton = tool('branchMenu', 'Compare', undefined, { 'aria-expanded': 'false', 'aria-haspopup': 'dialog', 'aria-controls': 'bn-branch-menu', title: 'Compare a branch or pull request' });
  const branchMenu = h('div', { id: 'bn-branch-menu', class: 'bn-branch-menu', role: 'dialog', 'aria-label': 'Compare a branch', hidden: true });
  let branchList;
  const branchBar = h('div', { class: 'bn-branch-bar', 'aria-label': 'Branch comparison', hidden: true });
  const branchCard = h('div', { class: 'bn-file-card bn-branch-card', role: 'tooltip', hidden: true });
  const branchPanel = h('aside', { class: 'bn-branch-panel', 'aria-label': 'What the branch changes', hidden: true });
  // A file read in the map (an asset's Markdown, a prompt, a config file), docked like Compare.
  const assetPanel = h('aside', { id: 'bn-asset-panel', class: 'bn-asset-panel', 'aria-labelledby': 'bn-asset-heading' });
  assetPanel.hidden = true;
  // How something you searched for runs, stop by stop across the parts (map/flow).
  const flowPanel = h('aside', { id: 'bn-flow-panel', class: 'bn-asset-panel bn-flow-panel', 'aria-labelledby': 'bn-flow-heading' });
  flowPanel.hidden = true;
  // Every AI call and ML model in one list, docked like Compare (map/models; nothing asks a model).
  const aiPanel = h('aside', { id: 'bn-ai-panel', class: 'bn-asset-panel bn-flow-panel bn-ai-panel', 'aria-labelledby': 'bn-ai-heading' });
  aiPanel.hidden = true;
  const reset = tool('reset', '', 'M4 11a8 8 0 1 1 2 6M4 5v6h6', { class: 'bn-btn bn-icon-btn', 'aria-label': 'Reset layout', title: 'Reset saved bin positions' });
  const search = h('input', { id: 'st-map-search', class: 'bn-search', type: 'search', role: 'combobox', placeholder: 'Find a part, change, or session', 'aria-label': 'Find a part, change, or session; the list, Map health and suggestions are here too', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'bn-map-results', autocomplete: 'off', spellcheck: 'false' });
  const results = h('div', { id: 'bn-map-results', class: 'bn-results', role: 'listbox', 'aria-label': 'Matches', hidden: true });
  const counter = h('span', { class: 'bn-counter bn-live', 'aria-live': 'polite' });
  const searchKey = h('kbd', { class: 'bn-search-key', 'aria-hidden': 'true' }, '/');
  const searchWrap = h('div', { class: 'bn-searchwrap' }, icon('M21 21l-5-5M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0z'), search, searchKey, counter, results);
  const toolbar = h('div', { class: 'bn-toolbar', 'aria-label': 'Map tools' }, mapButton, searchWrap, h('div', { class: 'bn-toolbar-actions' }, rulesPill, agentsButton));
  const legendNew = h('span', { hidden: true }, h('i', { class: 'bn-lg br-new' }), 'New in branch');
  const legendEdited = h('span', { hidden: true }, h('i', { class: 'bn-lg br-changed' }), 'Edited in branch');
  const legend = h('details', { class: 'bn-legend' }, h('summary', { title: 'Symbols and keyboard shortcuts' }, 'Map key'),
    h('div', { class: 'bn-legend-body' },
      h('span', {}, h('i', { class: 'bn-lg here' }), 'You are here'),
      h('span', {}, h('i', { class: 'bn-lg stale' }), 'Needs update'),
      h('span', {}, h('i', { class: 'bn-lg plan' }), 'Will change (plan)'),
      legendNew, legendEdited,
      h('span', {}, 'Dashed connectors follow the displayed order. A run can skip or revisit stages.'),
      h('p', {}, 'Drag bins to move them. Drag the canvas or use arrow keys to pan. Use + and − to zoom.')));
  const where = h('span', { class: 'bn-status-where' });
  const zoomLevel = h('span', { class: 'bn-zoom-value' }, '100%');
  const zoom = h('div', { class: 'bn-zoom', role: 'group', 'aria-label': 'Canvas controls' },
    tool('zoomOut', '', 'M5 12h14', { class: 'bn-btn bn-icon-btn', 'aria-label': 'Zoom out', title: 'Zoom out (−)' }), zoomLevel,
    tool('zoomIn', '', 'M5 12h14M12 5v14', { class: 'bn-btn bn-icon-btn', 'aria-label': 'Zoom in', title: 'Zoom in (+)' }),
    tool('fit', 'Fit', 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5', { title: 'Fit the current level (0)' }), reset);
  const suggestions = tool('suggestions', 'Suggestions', 'M4 18c6 0 2-12 10-12h5m-4-4 4 4-4 4', {
    class: 'bn-btn bn-suggestions', 'aria-controls': 'bn-guide', 'aria-expanded': 'false', title: 'Show a suggestion for this part of the map',
  });
  const prediction = h('aside', { id: 'bn-guide', tabindex: '-1', class: 'bn-prediction', 'aria-label': 'Yamori guide', hidden: true });
  prediction.hidden = true;
  const status = h('div', { class: 'bn-status' }, h('div', { class: 'bn-status-context' }, where), h('div', { class: 'bn-status-tools' }, legend, zoom));
  const live = h('div', { class: 'bn-live', role: 'status', 'aria-live': 'polite' });
  // The card of an open file box (files around a job or stage), over the canvas.
  const fileCard = h('div', { class: 'bn-file-card', role: 'dialog', 'aria-label': 'File details', hidden: true });
  // A tap on the empty map: with the timeline filtered, it shows every change again.
  const canvas = createCanvas({ h, s: env.s, html: true, label: 'Map of the system', minZoom: 0.15, maxZoom: 8, reducedMotion, onView, onTap: () => { if (!closeFile()) goBack(); }, onDrag, onDrop });
  canvas.el.id = 'bn-map-canvas';
  canvas.onFit = () => {
    const frame = ui.frame?.frame;
    if (!frame) return;
    const rects = [frame.R, ...(frame.files || []).map(file => file.rect), ...frame.layout.kids.map(kid => kid.rect)];
    const x = Math.min(...rects.map(rect => rect.x)), y = Math.min(...rects.map(rect => rect.y));
    const right = Math.max(...rects.map(rect => rect.x + rect.w)), bottom = Math.max(...rects.map(rect => rect.y + rect.h));
    ui.semanticAt = Date.now();
    canvas.fit({ x, y, w: right - x, h: bottom - y }, { maxK: 1, padding: 12, animate: true });
  };
  const world = canvas.world;
  // The current level's bins are one list; the entered bin's frame, its siblings and the
  // connectors sit beside it in the world.
  const binList = h('div', { class: 'bn-binlist', role: 'list' });
  const topActions = h('span', { class: 'bn-top-actions' });
  // The list view (L): the same nest as nested lists, every bin reachable without the canvas.
  const listBox = h('div', { id: 'bn-map-list', class: 'bn-list', role: 'region', 'aria-label': 'The map as a list', hidden: true });
  const healthBox = h('div', { id: 'bn-map-health', class: 'bn-list bn-health', role: 'region', 'aria-label': 'Map health', hidden: true });
  // Inside a class: the extension's own diagram (inside-view.js), over the map.
  const insideBox = h('div', { id: 'bn-class-inspector', class: 'bn-inside', role: 'region', 'aria-label': 'Class inspector', hidden: true });
  // The plan as its own canvas (ideas tied to the files they change).
  const planBox = h('div', { class: 'bn-planview', role: 'region', 'aria-label': 'The plan', hidden: true });
  // Yamori's corner word and strip: in the DOM only while it works.
  const agentWord = h('div', { class: 'bn-agent-word', 'aria-hidden': 'true', hidden: true });
  const agentStrip = h('div', { class: 'bn-agent-strip', role: 'status', 'aria-live': 'polite', 'aria-label': 'Yamori', hidden: true });
  const noteCount = h('span', { class: 'bn-yamori-count', 'aria-hidden': 'true' });
  const geckoSprite = h('span', { class: 'bn-yamori-gecko', 'aria-hidden': 'true' });
  const gecko = h('button', { type: 'button', class: 'bn-btn', data: { bins: 'yamoriToggle' }, 'aria-label': 'Yamori’s canvas notes', 'aria-controls': 'bn-yamori-pin', 'aria-expanded': 'false' },
    geckoSprite, 'Yamori', noteCount);
  const travellingSprite = h('span', { class: 'bn-yamori-gecko' });
  const traveller = h('span', { class: 'bn-yamori-traveller', 'aria-hidden': 'true', hidden: true }, travellingSprite);
  traveller.hidden = true;
  const noteEdge = env.s('path', { class: 'bn-yamori-edge', hidden: true });
  const trailPath = env.s('path', {}), trailDot = env.s('circle', { r: 3.5 });
  const noteTrail = env.s('svg', { class: 'bn-yamori-trail', 'aria-hidden': 'true', hidden: true }, noteEdge, trailPath, trailDot);
  const notePin = h('aside', { id: 'bn-yamori-pin', class: 'bn-yamori-pin', 'aria-label': 'Yamori’s canvas note', tabindex: '-1', hidden: true });
  const guide = { seen: new Set() };
  let trail = { version: -1, visits: [] };
  const familiarity = new Map();
  const memoryKey = (part, stage, file, symbol) => JSON.stringify([part, stage, file, symbol]);
  function acceptTrail(next) {
    if (!next || !Array.isArray(next.visits) || next.version <= trail.version) return;
    trail = next;
    familiarity.clear();
    for (const v of trail.visits) if (v.symbol) {
      const key = memoryKey(v.part, v.stage, v.file, v.symbol);
      familiarity.set(key, v.understood || familiarity.get(key) || false);
    }
  }
  function trailPlace() {
    const path = ui.path.filter(node => node.kind !== 'file'), node = path.at(-1);
    if (!node || !['stage', 'step'].includes(node.kind)) return;
    const step = node.kind === 'step';
    return { part: node.part, stage: node.stage, path: path.map(n => n.key),
      ...(step ? { symbol: node.symbol || node.title, file: node.file, position: node.position } : {}) };
  }
  const understoodHere = place => !!place?.symbol && trail.visits.some(v => v.understood &&
    v.part === place.part && v.stage === place.stage && v.path.at(-1) === place.path.at(-1));
  function trackLearning(action) {
    const place = trailPlace();
    if (!data.parts?.canRemember || !place) return;
    send('map/learning', { ...place, action, req: ++seq, ...(action === 'mark' ? { understood: !understoodHere(place) } : {}) });
  }
  function learningSection() {
    const rows = trail.visits.map((v, index) => h('li', {}, h('button', { type: 'button', class: 'bn-link', data: { bins: 'learningOpen', index } },
      v.symbol ? spokenName(v.symbol) : v.title), h('small', {}, [partOf(v.part)?.name || v.part, v.symbol && v.stageName, v.understood && 'Marked understood'].filter(Boolean).join(' · '))));
    return h('section', { class: 'bn-agents-section bn-learning' }, h('h3', {}, 'Your learning trail'),
      h('p', { class: 'bn-muted' }, rows.length ? 'Most recent first. Only you mark a step understood.' : 'Open a stage or step to start your trail.'),
      rows.length ? h('ol', {}, rows.slice(0, 5)) : undefined,
      rows.length > 5 ? h('details', {}, h('summary', {}, 'Show ' + (rows.length - 5) + ' more'), h('ol', { start: 6 }, rows.slice(5))) : undefined,
      rows.length && data.parts?.canRemember ? h('details', {}, h('summary', {}, 'Forget this trail…'),
        h('p', {}, 'Remove all visits and understood marks for this project?'),
        h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'learningClear' } }, 'Forget trail')) : undefined);
  }
  // What the marks mean, in one row with the gecko's button, so that neither is ever over the other.
  const canvasKey = h('div', { class: 'bn-canvas-key', 'aria-hidden': 'true' }, h('span', {}, h('i', { class: 'ai' }), 'AI call inside'),
    h('span', {}, h('i', { class: 'rule' }), 'Rule'),
    h('span', {}, h('i', { class: 'chg' }), 'Changed on this branch'));
  // On the part a feature changes (placeTalk).
  const perchGecko = h('span', { class: 'bn-yamori-gecko bn-wt-perch', 'aria-hidden': 'true', hidden: true });
  perchGecko.hidden = true;
  const noteLayer = h('div', { class: 'bn-yamori' }, perchGecko, noteTrail, notePin, h('div', { class: 'bn-yamori-dock' }, canvasKey, gecko), traveller);
  agentWord.hidden = true; agentStrip.hidden = true;
  // Yamori asks (shell().questions): the stack, quiet when empty.
  const askBox = h('div', { class: 'bn-asks', id: 'bn-asks', role: 'region', 'aria-label': 'Questions from Yamori', hidden: true });
  askBox.hidden = true;
  const askPill = h('button', { type: 'button', class: 'bn-btn sm bn-asks-pill', data: { bins: 'asksToggle' }, 'aria-expanded': 'false', 'aria-controls': 'bn-asks', title: 'Questions from Yamori: show or hide', hidden: true });
  askPill.hidden = true;
  let reviewSchedule, pathReviewTimer;
  const pathReviews = new Map();
  const reviewKey = (part, stage) => JSON.stringify([part, stage || '']);
  function reviewPaths(node, payload) {
    const key = reviewKey(node.part, node.stage);
    const req = ++seq;
    pathReviews.set(key, { req, rev: payload.rev, stamp: payload.stamp, busy: true });
    syncPathReview();
    send('map/pathHighlights', { req, rev: payload.rev, stamp: payload.stamp, part: node.part, stage: node.stage || '' });
  }
  // While the system is being mapped, a gecko per AI call at work (search-party.js): on the
  // stage or part it works on when that is drawn here, else at a tile naming it in open space;
  // a resting one runs to each part as it is drawn. Tiles and rests stay off the bins.
  const partyRect = node => {
    const box = party.el.getBoundingClientRect?.(), r = node?.getBoundingClientRect?.();
    return box && r ? { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height } : undefined;
  };
  // Kept clear of: every bin's words (a part's frame only for its title strip), the level's
  // labels and the caption over the map.
  const partyKeepOff = () => {
    const boxes = [];
    for (const node of world.querySelectorAll?.('.bn-bin, .bn-label, .bn-empty') || []) {
      const r = partyRect(node);
      if (!r) continue;
      boxes.push(node.classList?.contains('bn-container') ? { ...r, h: Math.min(r.h, 52) } : r);
    }
    const cap = partyRect(el.querySelector?.('.bn-tl-cap'));
    if (cap) boxes.push(cap);
    return boxes;
  };
  const party = createSearchParty({ h, frames: GECKO_FRAMES, still: () => agentStill(), keepOff: partyKeepOff });
  // Inside the canvas: the geckos stay on the map, never under the panel or on the timeline.
  (canvas.el.append || canvas.el.appendChild)?.call(canvas.el, party.el);
  // What the part under the pointer does with the others (drawWireCard).
  const wireCard = h('div', { class: 'bn-wire-card', role: 'note', hidden: true });
  // One row: back, the branch checked out, where you are, search, Rules for agents, the gear.
  let mapwrap, binsAgents, binsWorktrees;
  // The features being worked on, a row each (bins-worktrees.js).
  const featureLine = h('div', { class: 'bn-wt-line', role: 'group', 'aria-label': 'Everyone’s work', hidden: true });
  const el = h('div', { class: 'st-bins' }, notices, h('div', { class: 'bn-top' }, back, headChip, crumbs, topActions, toolbar), featureLine, mapwrap = h('div', { class: 'bn-mapwrap' }, canvas.el, wireCard, fileCard, branchCard, branchPanel, flowPanel, aiPanel, assetPanel, listBox, healthBox, insideBox, planBox, noteLayer, prediction, agentWord, agentStrip, askBox, agentsPanel, branchMenu), status, live);
  const announce = text => { live.textContent = text; };
  // What coding agents did (agent-view.js): badges and geckos on the bins, an item's drill-in.
  // Rules for agents (rules-view.js): the suggested rule, the sheet, the rules, the Undo.
  const copyText = text => { try { void navigator.clipboard?.writeText?.(text)?.catch?.(() => {}); } catch { /* The host copies too. */ } send('agentView/copy', { text }); };
  const rulesView = createRulesView({ h, s: env.s, send, partName: id => partOf(id)?.name || id, onChange: () => timelineView.redraw(), goTo: ts => { ui.rulesOpen = false; rulesPill.setAttribute('aria-pressed', 'false'); timelineView.at(ts); }, copy: copyText });
  const agentView = createAgentView({ h, s: env.s, el, world, nodes: () => ui.nodes, partName: id => partOf(id)?.name || id, send, still: () => agentStill(), frames: GECKO_FRAMES, fit: () => canvas.onFit?.(), onChange: () => timelineView.redraw(),
    suggestion: (suggestion, part) => rulesView.suggestionLine(suggestion, part),
    // Yamori's own walk starts and ends at the gecko on its button; pointing at the
    // walking gecko opens what it is doing.
    dock: { home: dockHome, away: out => noteLayer.classList.toggle('is-out', !!out), peek: node => (node ? agentPeek(node) : agentUnpeek()) } });
  // Where the button's gecko sits, in the map's own coordinates, and the zoom.
  function dockHome() {
    if (noteLayer.hidden || !geckoSprite.getBoundingClientRect || !canvas.el.getBoundingClientRect) return undefined;
    const box = canvas.el.getBoundingClientRect(), dot = geckoSprite.getBoundingClientRect(), view = canvas.view;
    if (!dot.width || !view?.k) return undefined;
    return [(dot.left + dot.width / 2 - box.left - view.x) / view.k, (dot.top + dot.height / 2 - box.top - view.y) / view.k, view.k];
  }
  // The river under the map and the one panel on its right (timeline-view.js), always there.
  const stepTotal = (part, stage) => {
    const stages = data.sys[part]?.stages || [];
    const total = stage ? Number(stages.find(card => card.id === stage)?.steps) : stages.reduce((n, card) => n + (Number(card.steps) || 0), 0);
    return Number.isFinite(total) && total > 0 ? total : undefined;
  };
  const timelineView = createTimelineView({ h, s: env.s, el, nodes: () => ui.nodes, send, sprite: agentView.sprite, frameKeys: agentView.frameKeys, reduced: reducedMotion,
    openVersions: (id, session, redo) => agentView.openVersions(id, session, redo), project: () => shell().repo || '', openedBefore: () => shell().openedBefore,
    // The river took (or gave back) room: fit the map again, unless you are moving through it.
    fit: () => { if (!ui.animating) canvas.onFit?.(); },
    problems: () => agentView.problems(), problemRows: items => agentView.rows(items), override: () => rulesView.sheet() || (ui.rulesOpen ? rulesView.all() : undefined),
    rules: filter => rulesView.forPart(filter), toast: () => rulesView.toast(), logsFrom: () => agentView.readFrom(),
    stepCount: stepTotal, onTime: T => agentView.setTime(T), unfocus: () => { if (ui.path.length) goUp(0); else timelineView.focus(undefined); },
    pastSessions: filter => pastSection(filter),
    // The logs panel hidden or shown: remembered with the map's other choices.
    sideHidden: webState.get()?.bins?.logsHidden === true,
    onSideHidden: hidden => { const state = webState.get() || {}; webState.set({ ...state, bins: { ...(state.bins || {}), logsHidden: hidden } }); hushAgents(); } });
  ui.beams = () => timelineView.follow();
  // One agent session in the panel beside the map (as the timeline opens it).
  const openSession = (id, session) => agentView.openVersions(id, session);
  // Past sessions at the panel's place (map/pastSessions, from the agent logs read so far):
  // asked when the panel shows a part, stage or step; folded under its other sections, newest
  // first; a row opens that session.
  const past = { key: '', req: 0, sessions: undefined, open: false };
  const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', cursor: 'Cursor' };
  function pastPlace(filter) {
    if (!filter?.part) return undefined;
    let step;
    if (filter.stage && filter.step) {
      const payload = data.steps[filter.part], rows = payload?.stages?.[filter.stage] || [];
      const row = rows.find(item => payload.files[item.f] === filter.step.file && item.symbol === filter.step.symbol);
      if (row) step = row.position;
    }
    return { part: filter.part, ...(filter.stage ? { stage: filter.stage } : {}), ...(step !== undefined ? { step } : {}) };
  }
  function pastSection(filter) {
    const place = pastPlace(filter);
    if (!place) return undefined;
    const key = [place.part, place.stage ?? '', place.step ?? ''].join('/');
    if (key !== past.key) { past.key = key; past.sessions = undefined; past.req = ++seq; send('map/pastSessions', { req: past.req, ...place }); }
    const list = past.sessions;
    // As the panel's other rows say a day (3 Dec).
    const day = ts => { const d = new Date(ts); return d.getDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]; };
    const clip = (text, max) => { const flat = String(text || '').replace(/\s+/g, ' ').trim(); return flat.length > max ? flat.slice(0, max - 1).trimEnd() + '…' : flat; };
    const rows = (list || []).map(one => h('li', {}, h('button', { type: 'button', class: 'bn-tl-pastrow', data: { bins: 'sessionOpen', id: one.sessionId, agent: one.agent, title: one.request || one.title }, title: 'Open this session' },
      h('span', { class: 'bn-tl-date' }, day(one.ts)),
      h('span', { class: 'bn-tl-rowtext' }, h('b', {}, AGENT_NAMES[one.agent] || one.agent), one.request || one.title ? ': “' + clip(one.request || one.title, 110) + '”' : '',
        h('span', { class: 'bn-tl-muted' }, ' · ' + [one.files.length ? plural(one.files.length, 'file') + ' edited' : 'only read here',
          one.failed.length ? plural(one.failed.length, 'command') + ' failed' : '', one.problems.length ? plural(one.problems.length, 'problem') : ''].filter(Boolean).join(' · '))))));
    const box = h('details', { class: 'bn-tl-past' }, h('summary', { class: 'bn-tl-pastsum' }, 'Past sessions here (' + (list ? list.length : '…') + ')'),
      list ? (rows.length ? h('ol', { class: 'bn-tl-list' }, rows) : h('p', { class: 'bn-tl-muted' }, 'No agent session read so far edited or read it.')) : h('p', { class: 'bn-tl-muted' }, 'Reading…'));
    box.open = past.open;
    box.addEventListener('toggle', () => { past.open = box.open; });
    return box;
  }
  function takePastSessions(message) {
    if (message.req !== past.req) return;
    past.sessions = Array.isArray(message.sessions) ? message.sessions : [];
    timelineView.redraw();
  }
  // The map's focus: the part, stage or step you are in (the panel and the river follow it).
  function focusSpec() {
    const node = [...ui.path].reverse().find(item => item.part && ['job', 'stage', 'step'].includes(item.kind));
    if (!node) return undefined;
    return { part: node.part, ...(node.kind !== 'job' && node.stage ? { stage: node.stage } : {}), ...(node.kind === 'step' && node.file ? { step: { file: node.file, symbol: node.symbol || node.title } } : {}), name: partOf(node.part)?.name && node.kind === 'job' ? partOf(node.part).name : node.title };
  }

  // --- the nest: each level's bins from the replies (no AI, no file reads) ---
  const partsList = () => data.parts?.parts || Object.values(data.sys).find(item => item?.parts)?.parts || [];
  const partOf = id => partsList().find(part => part.id === id);
  const hereIn = (part, stage) => shell().followEditor !== false && !!data.here && data.here.part === part && (stage === undefined || data.here.stage === stage);
  function jobsOf() {
    const stops = new Set((ui.flow?.flow?.hops || []).map(hop => hop.part));
    return partsList().map((part, index) => ({ key: 'job:' + part.id, kind: 'job', part: part.id, index, title: part.name || part.id, gist: data.parts?.lines?.[part.id] || part.summary || '', stale: Number(part.stale) || 0, ...(stops.has(part.id) || aiKeep(part.id) ? { keep: true } : {}),
      here: hereIn(part.id), file: part.entry, coverage: part.coverage, stages: (data.sys[part.id]?.stages || part.stages || []).map(stage => ({ id: stage.id, name: stage.name })), count: (part.stages || []).length || data.sys[part.id]?.stages?.length || 0 }));
  }
  function stagesOf(part) {
    const sys = data.sys[part];
    const cards = sys?.stages || (partOf(part)?.stages || []).map((stage, position) => ({ id: stage.id, position, name: stage.name }));
    const stops = new Set((ui.flow?.flow?.hops || []).filter(hop => hop.part === part).map(hop => hop.stage));
    return cards.map((card, index) => ({ key: 'stage:' + card.id, kind: 'stage', part, stage: card.id, index, title: card.name, gist: card.gist || '', stale: !!card.stale, pinned: !!card.pinned, ...(stops.has(card.id) || aiKeep(part, card.id) ? { keep: true } : {}),
      here: hereIn(part, card.id), file: card.files?.[0], count: card.steps, fileCount: card.fileCount, loading: !sys }));
  }
  // A stage's steps (top level), or a step's inner steps, from map/steps.
  function stepsOf(part, stage, parent) {
    const payload = data.steps[part];
    if (!payload) return [];
    const rows = payload.stages?.[stage] || [], refOf = row => payload.files[row.f] + '#' + row.symbol;
    const refs = new Set(rows.map(refOf)), seen = new Map(), inner = new Map();
    for (const row of rows) { seen.set(refOf(row), (seen.get(refOf(row)) || 0) + 1); if (row.parent && refs.has(row.parent)) inner.set(row.parent, (inner.get(row.parent) || 0) + 1); }
    const stageIndex = Math.max(0, stagesOf(part).findIndex(item => item.stage === stage));
    const level = rows.filter(row => parent ? row.parent === parent : !row.parent || !refs.has(row.parent));
    const items = level.map((row, index) => stepItem(part, stage, row, index, { stageIndex, inner: inner.get(refOf(row)) || 0, twin: seen.get(refOf(row)) > 1 }));
    return foldWrappers(part, stage, items);
  }
  // A step that only hands the work to another step of the same stage (a tool or a command around
  // the function that does it; data.logic.wraps, read from the code) is not a box of its own: it is
  // an entry on that step's box. One around a step of another stage says where the work goes.
  function foldWrappers(part, stage, items) {
    const wraps = data.logic?.wraps;
    if (!wraps || items.length < 2) return items;
    const byRef = new Map(items.map(item => [item.ref, item]));
    const folded = new Map();
    for (const item of items) {
      const chain = wraps[item.ref] || [];
      // The innermost step of this stage it hands the work to, and how far.
      for (let at = chain.length - 1; at >= 0; at--) { const host = byRef.get(chain[at]); if (host && host !== item) { folded.set(item, { host, far: at }); break; } }
    }
    // A host that is itself folded (a wrapper of a wrapper): its entries go to the innermost one.
    const final = item => { let at = item; for (let guard = 0; folded.has(at) && guard < 6; guard++) at = folded.get(at).host; return at; };
    const kept = items.filter(item => !folded.has(item) || final(item) === item);
    for (const [item, { far }] of folded) {
      const host = final(item);
      if (host === item) continue;
      (host.entries ||= []).push({ key: item.key, title: item.title, symbol: item.symbol, file: item.file, lines: item.lines, far });
      host.aliases = [...(host.aliases || []), item.key];
    }
    for (const item of kept) if (item.entries) item.entries.sort((a, b) => a.far - b.far);
    // Around a step of another stage: where the work goes.
    const payload = data.steps[part];
    for (const item of kept) {
      if (item.entries || !wraps[item.ref]) continue;
      for (const ref of wraps[item.ref]) {
        const other = Object.entries(payload?.stages || {}).find(([id, rows]) => id !== stage && rows.some(row => payload.files[row.f] + '#' + row.symbol === ref));
        if (other) { item.handsTo = { part, stage: other[0], ref, symbol: ref.split('#').pop(), stageName: stagesOf(part).find(one => one.stage === other[0])?.title || other[0] }; break; }
      }
    }
    return kept.filter(item => !folded.has(item) || final(item) === item).map((item, index) => ({ ...item, index }));
  }
  // A step's ref and the refs of the steps nested in it (a class's methods).
  function refsUnder(part, stage, ref) {
    const payload = data.steps[part], rows = payload?.stages?.[stage] || [], under = new Set([ref]);
    for (let grew = true; grew;) { grew = false; for (const other of rows) { const key = payload.files[other.f] + '#' + other.symbol; if (other.parent && under.has(other.parent) && !under.has(key)) { under.add(key); grew = true; } } }
    return under;
  }
  function stepItem(part, stage, row, index, { stageIndex = 0, inner = 0, twin = false } = {}) {
    const payload = data.steps[part], file = payload.files[row.f], ref = file + '#' + row.symbol;
    const anatomy = row.kind === 'class' ? data.layers[part]?.layers?.[ref] : undefined;
    return { key: 'step:' + ref + (twin ? '#' + (row.line_start || row.position) : ''), kind: 'step', part, stage, position: row.position, index, stageIndex, ref,
      title: row.what || row.symbol, ...(row.byHand ? { byHand: row.byHand } : {}), symbol: row.symbol, file, lines: row.line_start ? [row.line_start, row.line_end || row.line_start] : undefined, inner, shape: row.kind, owner: row.owner, missing: !!row.missing,
      parts: anatomy ? anatomy.layers.filter(layer => !layer.op && !layer.unused).length : undefined,
      here: hereIn(part, stage) && data.here.step === row.position };
  }
  // --- a class from the inside (spec: like the extension's Inside view): the parts its
  // constructor makes, in the order its main method runs them (map/layers, read from the
  // code, no AI), what feeds what, and its methods. A part that is a class of its own opens.
  const isClass = node => !!node && ((node.kind === 'step' && node.shape === 'class') || node.kind === 'part');
  const anatomyOf = node => data.layers[node.part]?.layers?.[node.ref];
  function classParts(node) {
    const anatomy = anatomyOf(node);
    if (!anatomy) return { flow: [], edges: [] };
    const layers = anatomy.layers || [], byName = new Map(layers.filter(layer => !layer.op).map(layer => [layer.name, layer]));
    const steps = allSteps(node.part), stepOfRef = ref => steps.find(item => item.ref === ref);
    const madeOf = ref => { const types = (data.layers[node.part]?.layers?.[ref]?.layers || []).filter(item => !item.op && !item.unused).map(item => item.type); return types.length ? 'Made of ' + [...new Set(types)].join(', ') + '.' : ''; };
    const whatOf = layer => layer.op ? layer.plain || '' : (layer.own && stepOfRef(layer.own)?.title) || layer.doc || layer.plain || (layer.own ? madeOf(layer.own) : '');
    const nodes = anatomy.flow?.nodes?.length ? anatomy.flow.nodes : layers.filter(layer => !layer.unused).map((layer, index) => ({ kind: layer.op ? 'op' : 'part', name: layer.name, id: 'l' + index, line: layer.line, plain: layer.plain }));
    const edges = anatomy.flow?.edges?.length ? anatomy.flow.edges : nodes.slice(1).map((item, index) => [nodes[index].id, item.id]);
    const key = id => 'flow:' + node.ref + ':' + id, file = node.ref.split('#')[0];
    const flow = nodes.map((item, index) => {
      const layer = item.kind === 'part' ? byName.get(item.name) || { name: item.name, type: item.name } : {};
      const base = { key: key(item.id), kind: 'flow', flowKind: item.kind, part: node.part, stage: node.stage, index, file, line: item.line || layer.line, stageIndex: node.stageIndex || 0, when: item.when };
      if (item.kind === 'in') return { ...base, title: item.name, kicker: 'Goes in' };
      if (item.kind === 'out') return { ...base, title: (item.names || []).join(', ') || 'the result', kicker: 'Comes out' };
      if (item.kind === 'merge') return { ...base, title: item.name, kicker: 'Combine', gist: item.name === '+' ? 'Adds them together.' : item.name === '*' ? 'Multiplies them.' : 'Combines them.' };
      if (item.kind === 'op') return { ...base, title: item.name, kicker: 'Math', gist: item.plain || '' };
      const times = layer.times || (layer.repeat ? String(layer.repeat).split('.').pop() : '');
      return { ...base, title: layer.name, kicker: layer.type + (layer.repeat ? ' × ' + times : ''), gist: whatOf(layer), args: layer.args, own: layer.own && data.layers[node.part]?.layers?.[layer.own] ? layer.own : undefined, type: layer.type };
    });
    return { flow, edges: edges.map(([a, b]) => [key(a), key(b)]), runs: anatomy.runs, inputs: anatomy.inputs || [] };
  }
  // Every step of a part (all stages), for the methods of a class and the steps parts point at.
  function allSteps(part) {
    const payload = data.steps[part];
    if (!payload) return [];
    return Object.entries(payload.stages || {}).flatMap(([stage, rows]) => rows.map((row, index) => stepItem(part, stage, row, index)));
  }
  function methodsOf(node) {
    const [file, symbol] = [node.ref.split('#')[0], node.ref.split('#').pop()];
    const own = node.kind === 'step' ? stepsOf(node.part, node.stage, node.ref) : [];
    const seen = new Set(own.map(item => item.ref)), more = [];
    for (const item of allSteps(node.part)) if (item.owner === symbol && item.file === file && item.ref !== node.ref && !seen.has(item.ref)) { seen.add(item.ref); more.push(item); }
    return [...own, ...more].map((item, index) => ({ ...item, index, method: true, title: item.symbol + '()', gist: item.title, what: item.title, stageIndex: node.stageIndex || item.stageIndex }));
  }
  // Code several parts use: who does, in words. Its folder is nothing to read at first look.
  function usersOf(box) {
    const names = (box.usedBy || []).map(id => partOf(id)?.name || id);
    return names.length > 2 && names.length * 2 > partsList().length ? 'Used by most of the parts.' : names.length ? 'Used by ' + (names.length > 3 ? names.slice(0, 2).join(', ') + ' and others' : names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0]) + '.' : 'Used by other parts.';
  }
  const sharedOf = () => (data.parts?.shared || []).map(box => ({ key: 'shared:' + box.id, kind: 'shared', id: box.id, title: String(box.name).charAt(0).toUpperCase() + String(box.name).slice(1), gist: usersOf(box), usedBy: box.usedBy || [], files: box.files }));
  // A part of the system, or a few of them in one box: its name, a line of what it does, and no count, file or tag.
  const plainBox = item => item.kind === 'job' || item.kind === 'shared' || (item.kind === 'group' && item.level === 'system');
  // The parts themselves are on the map: all of them, or a group of them.
  const atParts = () => { const node = ui.path.at(-1); return !node || (node.kind === 'group' && node.level === 'system'); };
  // The children of a path node (undefined: the system), before grouping.
  function kidsOf(node) {
    if (!node) return jobsOf();
    if (node.kind === 'job') return stagesOf(node.part);
    if (node.kind === 'group') return node.members || [];
    if (node.kind === 'stage') return stepsOf(node.part, node.stage);
    if (isClass(node)) { const { flow } = classParts(node); return [...flow, ...methodsOf(node)]; }
    if (node.kind === 'step') return stepsOf(node.part, node.stage, node.ref);
    return [];
  }
  // A step with no inner steps opens as its file: the pseudocode document (spec §2, File).
  // A class opens into its parts and methods; with neither (its parts read, none found) it is a leaf too.
  const isLeaf = node => node?.kind === 'file' || (node?.kind === 'step' && !node.inner && node.shape !== 'class');
  const levelOf = node => !node ? 'system' : node.kind === 'group' ? node.level : node.kind;
  // Ask for what a level needs; prefetch the next level when idle.
  function request(path) {
    want('parts');
    // The plan: asked for again whenever its signature in the shell moves.
    const sig = shell().planSig || '';
    if (sig !== data.planSig) { data.planSig = sig; data.plan = undefined; if (sig) { const req = ++seq; latest['plan|'] = req; send('map/plan', { req }); } }
    // A job's steps when it is the level shown, also when it was opened from a group.
    for (const node of path) if (node.part) { want('system', { part: node.part }); if (node.kind !== 'job' || node === path.at(-1)) want('steps', { part: node.part }); }
    const last = path.at(-1);
    if (last && (last.kind === 'job' || last.kind === 'stage')) want('inputPaths', { part: last.part });
    // Classes: their parts come from map/layers (the call tree, read in the background).
    if (last && (isClass(last) || last.kind === 'stage' || (last.kind === 'step' && last.shape === 'class'))) want('layers', { part: last.part });
    if (last && isLeaf(last)) want('step', { part: last.part, stage: last.stage, position: last.position });
    // The files a job's stages or a stage's steps read and write (map/assets).
    if (last?.part && (last.kind === 'job' || last.kind === 'stage')) want('assets', { part: last.part });
    // Comparing a branch: every part's steps, so jobs and stages can count what it changes.
    if (data.branch?.files) for (const part of partsList()) want('steps', { part: part.id });
  }

  // --- frames: the entered bin fills the canvas; its children are laid out inside ---
  // A stage the current plan will change shows the plan's steps on a sheet inside it.
  const hasSheet = node => node?.kind === 'stage' && !!plannedIn(node.part, node.stage).length;
  const HEAD = { system: 0, job: 74, stage: 74, step: 74, group: 74 };
  const GRID = {
    system: { aspect: 1.65, gap: 20, maxW: 720, maxH: 440 },
    job: { aspect: 1.75, gap: 20, maxW: 560, maxH: 300, minW: 200, minH: 96, readH: 96 },
    stage: { aspect: 3, gap: 14, maxW: 680, maxH: 150, minH: 84, minW: 190, readH: 84, maxCols: 4 },
    step: { aspect: 3, gap: 14, maxW: 680, maxH: 150, minH: 84, minW: 190, readH: 84, maxCols: 4 }
  };
  // --- files: what the bins of a job (its stages) or a stage (its steps) read and write ---
  // Outside the job's or stage's box: read files in a column on its left and written ones
  // on its right, or (a narrow canvas) in a row above it and a row below. Draggable, kept
  // per box and file; a click opens a card with the whole name, path and who uses it.
  const FILE_W = 200, FILE_H = 58, FILE_GAP = 10, FILE_SIDE = 36, FILE_ROW = 24, FILE_MIN_W = 150;
  function filesFor(node, visible) {
    const list = data.assets[node.part]?.assets;
    if (!list?.length) return undefined;
    const payload = data.steps[node.part], owner = new Map();
    const stageRefs = stage => (payload?.stages?.[stage] || []).map(row => payload.files[row.f] + '#' + row.symbol);
    const refsOf = item => item.group || item.kind === 'group' ? (item.members || []).flatMap(refsOf) : item.kind === 'stage' ? stageRefs(item.stage) : item.kind === 'step' ? [...refsUnder(item.part, item.stage, item.ref)] : [];
    for (const item of visible) for (const ref of refsOf(item)) if (!owner.has(ref)) owner.set(ref, item.key);
    const keysOf = refs => [...new Set((refs || []).map(ref => owner.get(ref)).filter(Boolean))];
    const items = list.map(file => ({ file, readers: keysOf(file.reads), writers: keysOf(file.writes) })).filter(entry => entry.readers.length || entry.writers.length);
    if (!items.length) return undefined;
    return { inputs: items.filter(entry => !entry.writers.length), outputs: items.filter(entry => entry.writers.length) };
  }
  // The room the files need around the box, from the canvas size.
  function filesRoom(node, w) {
    const none = { left: 0, right: 0, top: 0, bottom: 0 };
    if (!node || (node.kind !== 'job' && node.kind !== 'stage')) return none;
    const level = levelOf(node), caps = BIN_CAPS[level] || BIN_CAPS.job;
    const files = filesFor(node, groupBins(kidsOf(node), { ...caps, level }).visible);
    if (!files) return none;
    const left = files.inputs.length ? FILE_W + FILE_SIDE : 0, right = files.outputs.length ? FILE_W + FILE_SIDE : 0;
    if (w - 64 - left - right >= 560) return { files, side: true, left, right, top: 0, bottom: 0 };
    return { files, side: false, left: 0, right: 0, top: files.inputs.length ? FILE_H + FILE_ROW : 0, bottom: files.outputs.length ? FILE_H + FILE_ROW : 0 };
  }
  const fileId = entry => (entry.more ? 'more-' + entry.side : entry.file.pattern);
  const fileDrag = (node, entry) => 'file:' + node.key + '>' + fileId(entry);
  // As many as fit a side; the last one opens the rest.
  const capFiles = (list, n) => (list.length > n ? [...list.slice(0, Math.max(0, n - 1)), { more: list.length - Math.max(0, n - 1), list: list.slice(Math.max(0, n - 1)) }] : list);
  function placeFiles(node, room, R) {
    const out = [];
    for (const [side, list] of [['in', room.files.inputs], ['out', room.files.outputs]]) {
      if (!list.length) continue;
      if (room.side) {
        const shown = capFiles(list, Math.min(8, Math.max(1, Math.floor((R.h + FILE_GAP) / (FILE_H + FILE_GAP)))));
        const x = side === 'in' ? R.x - FILE_SIDE - FILE_W : R.x + R.w + FILE_SIDE, total = shown.length * FILE_H + (shown.length - 1) * FILE_GAP, y0 = R.y + Math.max(0, (R.h - total) / 2);
        shown.forEach((entry, index) => out.push({ ...entry, side, rect: { x, y: y0 + index * (FILE_H + FILE_GAP), w: FILE_W, h: FILE_H } }));
      } else {
        const shown = capFiles(list, Math.max(1, Math.floor((R.w + FILE_GAP) / (FILE_MIN_W + FILE_GAP)))), bw = Math.min(FILE_W, (R.w - (shown.length - 1) * FILE_GAP) / shown.length);
        const y = side === 'in' ? R.y - FILE_ROW - FILE_H : R.y + R.h + FILE_ROW, total = shown.length * bw + (shown.length - 1) * FILE_GAP, x0 = R.x + Math.max(0, (R.w - total) / 2);
        shown.forEach((entry, index) => out.push({ ...entry, side, rect: { x: x0 + index * (bw + FILE_GAP), y, w: bw, h: FILE_H } }));
      }
    }
    // Where you dragged them, relative to the box.
    for (const entry of out) {
      entry.drag = fileDrag(node, entry);
      const saved = ui.layout[entry.drag];
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) { entry.rect.x = R.x + saved.x / 10000 * R.w; entry.rect.y = R.y + saved.y / 10000 * R.h; }
    }
    return out;
  }
  function fileEl(entry) {
    const verb = entry.side === 'out' ? 'Writes' : 'Reads', open = ui.fileOpen === entry.drag;
    const attrs = { type: 'button', class: 'bn-data ' + entry.side + (entry.more ? ' more' : '') + (open ? ' open' : ''), data: { bins: 'file', id: entry.drag, drag: entry.drag }, 'aria-expanded': open ? 'true' : 'false' };
    if (entry.more) return h('button', { ...attrs, title: 'Show the other ' + entry.more + ' files', 'aria-label': entry.more + ' more ' + (entry.side === 'out' ? 'written' : 'read') + ' files' }, h('span', { class: 'bn-data-kind' }, verb), h('span', { class: 'bn-data-name' }, '+' + entry.more + ' more'));
    const file = entry.file, name = file.label || file.pattern, where = file.where || file.pattern;
    const basename = String(file.pattern || '').split('/').at(-1);
    const title = basename && name.startsWith(basename + ' ') ? basename : name;
    return h('button', { ...attrs, title: name + (where !== name ? '\n' + where : '') + '\nClick for details; drag to move', 'aria-label': (entry.side === 'out' ? 'Written file: ' : 'Read file: ') + name },
      h('span', { class: 'bn-data-kind' }, entry.side === 'out' ? (entry.readers.length ? 'Written · read' : 'Written') : 'Read'),
      h('span', { class: 'bn-data-name' }, title),
      where !== title ? h('span', { class: 'bn-data-where' }, where) : undefined);
  }
  // A file box's file that the map can show: the one project file it stands for.
  const readable = file => file?.path || (file?.examples?.length === 1 ? file.examples[0] : undefined);
  // The card of an open file box: its whole name and path, real files, who writes and reads
  // it, and where in the code.
  function fileRows(frame, entry) {
    const file = entry.file, titleOf = key => frame.layout.kids.find(kid => kid.item.key === key)?.item.title || key.replace(/^\w+:/, '');
    const names = keys => h('ul', { class: 'bn-fc-list' }, keys.map(key => h('li', {}, titleOf(key))));
    return [
      h('div', { class: 'bn-fc-name' }, file.label || file.pattern),
      h('div', { class: 'bn-fc-path' }, file.where || file.pattern),
      file.examples?.length ? [h('div', { class: 'bn-fc-sec' }, 'In this project'), h('ul', { class: 'bn-fc-list mono' }, file.examples.map(example => h('li', {}, example))), file.matches > file.examples.length ? h('div', { class: 'bn-muted' }, '+' + (file.matches - file.examples.length) + ' more like it') : undefined] : undefined,
      readable(file) ? h('div', { class: 'bn-actions' }, h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'assetOpen', file: readable(file) }, 'aria-controls': 'bn-asset-panel' }, 'Read it')) : undefined,
      entry.writers.length ? [h('div', { class: 'bn-fc-sec' }, 'Written by'), names(entry.writers)] : undefined,
      entry.readers.length ? [h('div', { class: 'bn-fc-sec' }, 'Read by'), names(entry.readers)] : undefined,
      file.others?.length ? [h('div', { class: 'bn-fc-sec' }, 'Also used by'), h('ul', { class: 'bn-fc-list' }, file.others.map(id => h('li', {}, partOf(id)?.name || id)))] : undefined,
      file.at?.length ? [h('div', { class: 'bn-fc-sec' }, 'In the code'), h('div', { class: 'bn-fc-code' }, file.at.map(at => jumpButton(at.file, at.line, '', at.file.split('/').pop() + ':' + at.line, { class: 'bn-file bn-chipbtn', title: 'Peek at the code' })))] : undefined].flat(2).filter(Boolean);
  }
  // --- drawing: the entered bin, its children, and its siblings (faint, scaled) ---
  function faceClass(rect) { return rect.w >= 400 && rect.h >= 210 ? 'roomy' : rect.h < 58 ? 'tiny' : rect.h < 104 || rect.w < 230 ? 'compact' + (rect.h >= 80 ? ' two' : '') + (rect.h >= 100 ? ' two-gist' : '') + (rect.h >= 128 ? ' tall' : '') + (rect.h < 78 ? ' nogist' : '') : ''; }
  // A stage whose code changed: Yamori updates it in the background once the code has been
  // quiet ("Updating soon", a click does it now); the amber button only when it will not
  // (background updates off, the hourly cap reached, or the last one failed).
  function updateLook(part) {
    const st = shell(), bg = st.changes?.background;
    if (st.busy) return { label: 'Updating…', quiet: true, title: st.busy };
    if (bg?.on && !bg.blocked && (part === undefined || (bg.queued || []).includes(part))) return { label: 'Updating soon', quiet: true, title: 'The code changed. Yamori updates this in the background once the code has been quiet for a moment. Click to update now.' };
    const why = bg?.blocked === 'budget' ? (bg.limit === 'day' ? 'Background updates paused: ' + bg.perDay + ' AI requests today (yamori.aiCallsPerDay). ' : 'Background updates paused: ' + bg.perHour + ' quick AI requests in the last hour. ') : bg?.blocked === 'error' ? 'The background update failed' + (bg.error ? ': ' + bg.error : '') + '. ' : bg?.blocked === 'off' || bg?.on === false ? 'Background updates are off. ' : '';
    return { label: 'Needs update · Update', quiet: false, title: why + 'The code changed since this was described. Update rewrites only the steps whose code changed (one quick AI request per stage).' };
  }
  function updateButton(item) {
    const look = updateLook(item.part);
    return h('button', { type: 'button', class: 'bn-badge bn-update ' + (look.quiet ? 'soon' : 'stale'), data: { bins: 'update', part: item.part, ...(item.kind === 'stage' ? { stage: item.stage } : {}) }, disabled: !!shell().busy, title: look.title }, look.label);
  }
  // --- a branch compared with its base: new and changed functions on the map ---
  const branchFile = file => data.branch?.files?.find(entry => entry.path === file);
  function stepBranch(item) {
    if (!data.branch || !item.file || !item.symbol) return undefined;
    const defs = (branchFile(item.file)?.defs || []).filter(def => def.name === item.symbol || def.name === String(item.symbol).split('.').pop());
    if (!defs.length) return undefined;
    const near = item.lines?.[0] ?? 0;
    const def = defs.slice().sort((a, b) => Math.abs(a.start - near) - Math.abs(b.start - near))[0];
    // Showing one commit: only what it touched.
    return ui.branchCommit && !def.commits.includes(ui.branchCommit) ? undefined : def;
  }
  // Steps of a stage, or of every stage of a job, with their marks.
  function branchSteps(item) {
    const payload = data.steps[item.part];
    if (!data.branch || !payload) return [];
    const rows = item.kind === 'stage' ? payload.stages?.[item.stage] || [] : Object.values(payload.stages || {}).flat();
    return rows.map(row => ({ row, mark: stepBranch({ file: payload.files[row.f], symbol: row.symbol, lines: row.line_start ? [row.line_start] : undefined }) })).filter(entry => entry.mark);
  }
  function branchOf(item) {
    if (!data.branch || data.branch.error) return undefined;
    if (item.kind === 'step') {
      const mark = stepBranch(item);
      if (mark) return { state: mark.state, single: true, added: mark.state === 'new' ? 1 : 0, changed: mark.state === 'changed' ? 1 : 0, commits: mark.commits };
      // A class or a step with inner steps: what changed inside it.
      const payload = data.steps[item.part], under = item.ref ? refsUnder(item.part, item.stage, item.ref) : new Set();
      if (!payload || under.size < 2) return undefined;
      const inside = (payload.stages?.[item.stage] || []).filter(row => under.has(payload.files[row.f] + '#' + row.symbol) && payload.files[row.f] + '#' + row.symbol !== item.ref)
        .map(row => stepBranch({ file: payload.files[row.f], symbol: row.symbol, lines: row.line_start ? [row.line_start] : undefined })).filter(Boolean);
      if (!inside.length) return undefined;
      const added = inside.filter(def => def.state === 'new').length;
      return { state: added ? 'new' : 'changed', added, changed: inside.length - added, commits: [...new Set(inside.flatMap(def => def.commits))], inside: true };
    }
    if (item.kind !== 'stage' && item.kind !== 'job') return undefined;
    const marked = branchSteps(item);
    if (!marked.length) return undefined;
    const added = new Set(marked.filter(entry => entry.mark.state === 'new').map(entry => entry.row.symbol)).size, changed = new Set(marked.filter(entry => entry.mark.state === 'changed').map(entry => entry.row.symbol)).size;
    return { state: added ? 'new' : 'changed', added, changed, commits: [...new Set(marked.flatMap(entry => entry.mark.commits))] };
  }
  // Plain words: a step is new or edited in the branch; a stage or job counts its steps.
  const branchWords = mark => {
    const counts = [mark.added ? mark.added + ' new' : '', mark.changed ? mark.changed + ' edited' : ''].filter(Boolean).join(' · ');
    if (mark.inside) return counts + ' inside';
    if (mark.single) return mark.state === 'new' ? 'New in branch' : 'Edited in branch';
    return counts + ' in branch';
  };
  // On a small card the counts alone (the icon and the legend say "in branch"), so the title keeps its room.
  const shortWords = words => (/ in branch$/.test(words) ? [words.replace(/ in branch$/, ''), h('span', { class: 'bn-br-long' }, ' in branch')] : [words]);
  // A small git-branch mark (SVG) so these never read as "pending" (waiting for your review).
  const branchIcon = () => {
    const icon = svgNode('svg', { class: 'bn-br-icon', viewBox: '0 0 24 24', width: 12, height: 12, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round' });
    for (const [cx, cy] of [[6, 5], [6, 19], [18, 7]]) icon.append(svgNode('circle', { cx, cy, r: 2.4 }));
    icon.append(svgNode('path', { d: 'M6 7.5v9M18 9.5c0 5-7 4-11.2 7.2' }));
    return icon;
  };
  function badges(item) {
    const onBranch = branchOf(item);
    return h('span', { class: 'bn-badges' },
      onBranch ? h('span', { class: 'bn-badge br-' + onBranch.state, title: branchWords(onBranch).replace('branch', data.branch.ref) + '. Hover for the commits.' }, branchIcon(), ...(onBranch.single && onBranch.state === 'changed' ? [h('span', {}, 'Changed'), h('span', { class: 'bn-br-long' }, branchWords(onBranch))] : shortWords(branchWords(onBranch)))) : undefined,
      // While a process is shown its stop numbers say it; match counts would only crowd the names.
      !ui.flow && ui.search.counts.has(item.key) ? h('span', { class: 'bn-badge found' }, ui.search.counts.get(item.key) + ' found') : undefined,
      plannedCount(item) && !data.branch?.files ? h('span', { class: 'bn-badge planned', title: 'Plan steps that will change it' }, plannedCount(item) + ' planned') : undefined,
      item.here ? h('span', { class: 'bn-badge here' }, 'here') : undefined,
      item.stale && (item.kind === 'job' || item.kind === 'stage') && item.part ? updateButton(item)
        : item.stale ? h('span', { class: 'bn-badge stale' }, 'Needs update') : undefined,
      item.pinned && !item.here ? h('span', { class: 'bn-badge' }, 'pinned') : undefined,
      plainBox(item) ? undefined : aiBadge(item));
  }
  const kicker = item => item.kind === 'flow' ? item.kicker : item.method ? 'Method' : item.kind === 'part' ? 'Class' : item.kind === 'job' ? 'Job' : item.kind === 'stage' ? 'Stage ' + (item.index + 1) : item.kind === 'step' ? (item.shape === 'class' ? 'Class' : item.shape === 'method' ? 'Method' : 'Step ' + (item.index + 1)) : item.kind === 'group' ? (item.level === 'system' ? 'Jobs' : item.level === 'job' ? 'Stages' : 'Steps') : item.kind === 'shared' ? 'Shared code' : '';
  // Trust on the map (core stages/staleness.ts, no model): fresh, mixed or stale per job, stage
  // and step, with when its code last changed.
  function trustOf(item) {
    const trust = shell().trust;
    if (!trust || !item) return undefined;
    if (item.kind === 'job') return trust.parts?.[item.part] || { trust: 'fresh' };
    if (item.kind === 'stage') return trust.stages?.[item.part + '|' + item.stage] || { trust: 'fresh' };
    if (item.kind === 'step' && item.file) { const at = trust.files?.[item.file]; return at ? { trust: 'stale', changedAt: at } : { trust: 'fresh' }; }
    return undefined;
  }
  const clock = at => { const date = new Date(at); return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0'); };
  // When, as people say it: the time today, "yesterday" and the time, else the day.
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function changedWhen(at) {
    const date = new Date(at), today = new Date(), day = value => new Date(value).toDateString();
    if (day(date) === day(today)) return clock(at);
    if (day(date) === day(today.getTime() - 24 * 3600_000)) return 'yesterday ' + clock(at);
    return date.getDate() + ' ' + MONTHS[date.getMonth()] + (date.getFullYear() !== today.getFullYear() ? ' ' + date.getFullYear() : '');
  }
  // Only when the code under a box changed after the map last read it: when, and for a
  // job how many of its stages. Nothing while the map matches the code.
  function trustEl(item) {
    const value = trustOf(item);
    if (!value || value.trust === 'fresh') return undefined;
    const stages = item.kind === 'job' ? Object.entries(shell().trust?.stages || {}).filter(([key, stage]) => key.startsWith(item.part + '|') && stage.trust !== 'fresh').length : 0;
    const where = item.kind === 'job' ? (stages === 1 ? 'The code of 1 of its stages' : 'The code of ' + stages + ' of its stages') : item.kind === 'stage' ? 'Some of its code' : 'Its code';
    const at = value.changedAt ? ', last on ' + new Date(value.changedAt).toDateString().slice(4, 10) + ' at ' + clock(value.changedAt) : '';
    return h('span', { class: 'bn-trust t-stale', title: where + ' changed after the map last read it' + at + '.' }, value.changedAt ? 'code changed ' + changedWhen(value.changedAt) : 'code changed');
  }
  function meta(item) {
    if (plainBox(item)) return [];
    const trust = trustEl(item);
    return trust ? [trust, ...metaOf(item)] : metaOf(item);
  }
  function metaOf(item) {
    if (item.kind === 'job') return [plural(item.count, 'stage'), item.coverage !== undefined && item.coverage < 95 ? h('span', { class: 'bn-cov ' + grade(item.coverage), title: item.coverage + '% of the code its entry reaches is on the map. Map health says what is missing.' }, item.coverage + '% mapped') : undefined, item.file ? h('span', { class: 'bn-file' }, item.file.split('/').pop()) : undefined];
    if (item.kind === 'stage') return [item.loading ? 'Loading…' : plural(item.count || 0, 'step'), item.file ? h('span', { class: 'bn-file' }, item.file.split('/').pop() + (item.fileCount > 1 ? ' +' + (item.fileCount - 1) : '')) : undefined];
    if (item.kind === 'group') return [plural(item.members.length, item.level === 'system' ? 'job' : item.level === 'job' ? 'stage' : 'step'), item.why];
    if (item.kind === 'shared') return ['used by ' + plural(item.usedBy.length, 'job')];
    if (item.kind === 'flow') return [item.args?.length ? h('span', { class: 'bn-file' }, '(' + item.args.map(arg => (arg.name ? arg.name + '=' : '') + (arg.value !== undefined ? arg.value : arg.code)).join(', ') + ')') : undefined,
      ...(item.when || []).map(when => h('span', { class: 'bn-when' }, '◇ ' + when)), item.own ? h('span', { class: 'bn-look' }, 'Look inside') : undefined];
    if (item.kind === 'step') return [item.parts ? plural(item.parts, 'part') : undefined, item.inner ? plural(item.inner, 'inner step') : undefined, item.symbol && item.symbol !== item.title ? h('span', { class: 'bn-file bn-symbol' }, item.symbol) : undefined,
      h('button', { type: 'button', class: 'bn-file bn-chipbtn', data: { bins: 'chip', key: item.key }, title: 'Open the file here and peek at the source' }, (item.file || '').split('/').pop() + (item.lines ? ' ' + item.lines[0] + (item.lines[1] !== item.lines[0] ? '–' + item.lines[1] : '') : ''))];
    return [];
  }
  function label(item, siblings) {
    const level = plainBox(item) ? '' : item.kind === 'flow' ? item.kicker : item.method ? 'Method' : item.kind === 'stage' ? 'Stage ' + (item.index + 1) + ' of ' + siblings : item.kind === 'step' ? 'Step ' + (item.index + 1) + ' of ' + siblings : 'Group';
    return [level, binsWorktrees?.says(item) || item.title, plainBox(item) ? String(binsWorktrees?.after(item) || lineOfBox(item)).replace(/\.$/, '') : item.kind === 'stage' && item.count !== undefined ? plural(item.count, 'step') : item.kind === 'group' ? plural(item.members.length, 'item') + ', grouped as ' + item.why : '',
      item.kind === 'step' ? [item.inner ? plural(item.inner, 'inner step') : '', binsWorktrees?.tells(item) ? '' : (item.file || '') + (item.lines ? ' line ' + item.lines[0] : '')].filter(Boolean).join(', ') : '',
      item.here ? 'you are here' : '', branchOf(item) ? branchWords(branchOf(item)) + ' on ' + data.branch.ref : '', binsWorktrees?.words(item) || '', plannedCount(item) ? plannedCount(item) + ' planned' : '', item.stale ? 'needs update' : '', trustOf(item) && trustOf(item).trust !== 'fresh' ? 'code changed since the map read it' : ''].filter(Boolean).join(', ');
  }
  // Several parts in one box: which, by name.
  const lineOfBox = item => (item.kind === 'group' && item.level === 'system' ? item.members.map(member => member.title).join(', ') : item.gist || '');
  function binEl(item, rect, { role = 'listitem', siblings = 0, scale } = {}) {
    const classes = ['bn-bin', item.kind, item.method ? 'method' : '', item.flowKind ? 'f-' + item.flowKind : '', item.own ? 'own' : '', faceClass(rect), item.here ? 'here' : '', item.stale || trustOf(item)?.trust === 'stale' ? (updateLook(item.part).quiet ? 'soon' : 'stale') : '', ui.flash.has(item.key) ? 'flash' : '', ui.search.counts.has(item.key) || item.aliases?.some(key => ui.search.counts.has(key)) ? 'bn-hit' : '', item.entries?.length ? 'entered' : '', plannedCount(item) ? 'willchange' : '', binsWorktrees?.classOf(item) || '', branchOf(item) ? 'br-mark br-' + branchOf(item).state : data.branch?.files && ['job', 'stage', 'step'].includes(item.kind) ? 'br-dim' : ''].filter(Boolean).join(' ');
    // The features changing it, by name; while one is shown, a step it changed says what it does now.
    const names = role === 'listitem' ? binsWorktrees?.names(item) : undefined, small = faceClass(rect).startsWith('tiny');
    // Where git cannot join two features' code: words of its own, beside what the meeting says.
    const clash = role === 'listitem' ? binsWorktrees?.clash(item) : undefined;
    const now = role === 'listitem' ? binsWorktrees?.says(item) : undefined, title = now || item.title;
    // A part of the feature shown says its own change instead of what it does (bins-worktrees.js).
    const after = role === 'listitem' ? binsWorktrees?.after(item) : undefined, gist = after || (plainBox(item) ? lineOfBox(item) : item.gist);
    const node = h('div', { class: classes, role, title: item.kind === 'flow' || item.method ? [item.kicker, item.gist || (item.method ? item.title : '')].filter(Boolean).join(': ') : [title, gist].filter(Boolean).join('\n') || undefined, tabindex: role === 'listitem' ? '-1' : undefined, 'aria-label': role === 'listitem' ? label(item, siblings) : undefined, 'aria-hidden': role === 'listitem' ? undefined : 'true', data: { bin: item.key, drag: role === 'listitem' ? item.key : undefined } },
      kicker(item) && !plainBox(item) ? h('div', { class: 'bn-kicker' }, kicker(item)) : undefined,
      // The functions that only hand the work to this one (a tool, a command): how it is called.
      item.entries?.length ? h('div', { class: 'bn-entries', title: 'These only hand the work to this step: ' + item.entries.map(entry => entry.symbol).join(', ') },
        h('span', { class: 'bn-entries-label' }, 'via'),
        item.entries.slice(0, 2).map(entry => h('button', { type: 'button', class: 'bn-entry', data: { bins: 'jump', file: entry.file, line: entry.lines?.[0] || 1, end: entry.lines?.[1] || '' }, title: entry.title + '\n' + entry.file + ' · it only hands the work to this step · open its code' }, icon(FLOW_ICON.start, 10), h('code', {}, entry.symbol))),
        item.entries.length > 2 ? h('span', { class: 'bn-entries-more', title: item.entries.slice(2).map(entry => entry.symbol).join(', ') }, '+' + (item.entries.length - 2)) : undefined) : undefined,
      h('div', { class: 'bn-head' }, h('div', { class: 'bn-title' }, title), small ? names : undefined, badges(item), small ? clash : undefined),
      small ? undefined : names,
      gist ? h('div', { class: 'bn-gist' + (after ? ' bn-wt-after' : '') }, gist) : undefined,
      // Where two features meet: what this part does now, and what it did.
      role === 'listitem' ? binsWorktrees?.tells(item) : undefined,
      small ? undefined : clash,
      item.handsTo ? h('button', { type: 'button', class: 'bn-handsto', data: { bins: 'handsTo', part: item.handsTo.part, stage: item.handsTo.stage, ref: item.handsTo.ref }, title: 'It only hands the work to ' + item.handsTo.symbol + ' in ' + item.handsTo.stageName + ' · show it' },
        h('span', { 'aria-hidden': 'true' }, '↳ '), 'hands the work to ', h('code', {}, item.handsTo.symbol), h('span', { class: 'bn-muted' }, ' · ' + item.handsTo.stageName)) : undefined,
      binsWorktrees && role === 'listitem' ? binsWorktrees.mini(item) : undefined,
      plainBox(item) ? undefined : h('div', { class: 'bn-meta' }, meta(item).filter(Boolean).flatMap((part, index) => index ? [h('span', { 'aria-hidden': 'true' }, '·'), part] : [part]),
        role === 'listitem' && item.kind === 'step' && item.position !== undefined ? h('button', {
          type: 'button', class: 'bn-yamori-step', data: { bins: 'connectionsOpen', key: item.key },
          'aria-label': 'Yamori’s notes for ' + item.title, 'aria-expanded': String(ui.connections?.open && ui.connections.anchor === item.key || false),
          'aria-controls': 'bn-yamori-pin', title: 'Yamori’s notes for this step',
        }, icon('M4 4h16v12h-9l-5 4v-4H4zM8 8h8m-8 4h5')) : undefined));
    place(node, rect, scale);
    if (plainBox(item)) {
      // As many lines of its words as there is room for; a small gecko takes the foot of the box, or its end
      // where the box is too short for both.
      const room = rect.h - 44 - (rect.w < 200 ? 18 : 0), low = !!after && rect.h < 130, lines = Math.floor((room - (low ? 6 : after ? 22 : 0)) / 18.2), snug = low && lines < 1;
      node.classList.add('plain'); node.classList.toggle('low', low); node.classList.toggle('snug', snug);
      node.style.setProperty?.('--lines', String(Math.max(1, Math.min(5, snug ? Math.floor(room / 18.2) : lines))));
    }
    if (item.kind !== 'group' && item.kind !== 'shared') tint(node, item.part);
    return node;
  }
  function place(node, rect, scale) {
    node.style.left = rect.x.toFixed(1) + 'px'; node.style.top = rect.y.toFixed(1) + 'px';
    node.style.width = (scale ? rect.w / scale : rect.w).toFixed(1) + 'px'; node.style.height = (scale ? rect.h / scale : rect.h).toFixed(1) + 'px';
    if (scale) node.style.transform = 'scale(' + scale.toFixed(4) + ')';
  }
  // A step's description, in your words: it stays when Yamori updates the map.
  function describeTools(node, item = node) {
    if (node?.kind !== 'step' || !node.file || !node.symbol || isClass(node)) return undefined;
    const by = item.byHand || node.byHand;
    if (ui.describeEdit !== node.key)
      return h('div', { class: 'bn-desc-tools' },
        by ? h('span', { class: 'bn-byhand', title: 'Yamori keeps this description when it updates the map' }, by === 'agent' ? 'Written by your agent' : 'Written by you') : undefined,
        h('button', { type: 'button', class: 'bn-link', data: { bins: 'descEdit', key: node.key }, title: 'Change what this step says it does' }, 'Edit description'));
    const id = 'bn-desc-' + String(node.key).replace(/[^\w-]/g, '_');
    return h('div', { class: 'bn-desc-edit' },
      h('label', { class: 'bn-kicker', for: id }, 'What this step does'),
      h('textarea', { id, data: { desc: node.key }, rows: '2', maxlength: '240', 'aria-label': 'What this step does' }, ui.describeDraft ?? (node.what || item.what || item.title || '')),
      h('div', { class: 'bn-actions' },
        h('button', { type: 'button', class: 'bn-btn ok sm', data: { bins: 'descSave', key: node.key } }, 'Save'),
        h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'descCancel' } }, 'Cancel'),
        by ? h('button', { type: 'button', class: 'bn-link', data: { bins: 'descReset', key: node.key }, title: 'Yamori writes it again at its next update' }, 'Let Yamori describe it') : undefined),
      h('p', { class: 'bn-muted' }, 'Yamori keeps your words when it updates the map.'));
  }
  function saveDescription(key, what) {
    const node = ui.path.find(item => item.key === key);
    if (!node) return;
    const text = String(what || '').replace(/\s+/g, ' ').trim().slice(0, 240), rows = data.steps[node.part]?.stages?.[node.stage] || [];
    send('describeStep', { part: node.part, stage: node.stage, file: node.file, symbol: node.symbol, what: text });
    // Shown now; the next map/steps reply says the same.
    for (const row of rows) if (data.steps[node.part].files[row.f] === node.file && row.symbol === node.symbol) { if (text) { row.what = text; row.byHand = 'founder'; } else delete row.byHand; }
    if (text) { node.what = text; node.byHand = 'founder'; } else delete node.byHand;
    ui.describeEdit = undefined; ui.describeDraft = undefined;
    draw();
    announce(text ? 'Saved: Yamori keeps this description when it updates the map.' : 'Yamori describes this step again at its next update.');
  }
  function containerEl(frame) {
    const node = frame.node, item = frame.item || { ...node, kind: node.kind };
    const box = h('div', { class: ['bn-bin', 'bn-container', node.kind, item.stale ? (updateLook(item.part ?? node.part).quiet ? 'soon' : 'stale') : ''].filter(Boolean).join(' '), role: 'group', 'aria-label': (kicker(item) || node.kind) + ', ' + (item.title || node.title), data: { container: node.key } },
      node.kind !== 'job' ? h('div', { class: 'bn-kicker' }, kicker(item) || node.kind) : undefined,
      h('div', { class: 'bn-head' }, h('div', { class: 'bn-title' }, isClass(node) ? node.title : binsWorktrees?.says(item) || item.title || node.title), binsWorktrees?.names(item), badges(item),
        isClass(node) ? h('span', { class: 'bn-scope' }, node.position !== undefined ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'classDoc' } }, 'Pseudocode') : undefined,
          h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'jump', file: node.ref.split('#')[0], line: anatomyOf(node)?.initLine || node.lines?.[0] || 1, end: '' } }, 'Code')) : undefined),
      isClass(node) && (item.what || item.gist || (node.kind === 'step' && node.what)) ? h('div', { class: 'bn-gist bn-class-gist' }, node.what || item.gist) : undefined,
      node.kind === 'stage' && item.gist ? h('div', { class: 'bn-trigger' }, h('span', { class: 'bn-trigger-lbl' }, 'Does'), h('b', {}, item.gist), trustOf(item)?.changedAt ? h('span', { class: 'bn-trigger-when' }, changedWhen(trustOf(item).changedAt)) : undefined) : undefined,
      node.kind === 'step' && !isClass(node) ? h('div', { class: 'bn-actions bn-open-logic' },
        h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'logicOpen' } }, 'Rules'),
        h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'logicOpen', tab: 'value' } }, 'Value flow'),
        h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'connectionsOpen' } }, 'Yamori’s notes')) : undefined,
      describeTools(node, item));
    place(box, frame.R);
    tint(box, node.part);
    return box;
  }
  // --- the file level: the step's pseudocode as a document, from map/step (cache only) ---
  // Pseudocode in colour: keys, flow words, calls, names, types, strings, numbers, notes
  // (pseudoTokens), with **emphasis**; one inline span so a flex row keeps it whole.
  const textNode = value => (env.doc || el.ownerDocument).createTextNode(String(value));
  // Math: $…$, $$…$$, \(…\) and \[…\] through KaTeX (MathML, so no
  // fonts or styles to load); a FORMULA written as bare LaTeX is all math. Without KaTeX
  // (tests, a page without it) the TeX shows as plain italic text, never with its $.
  const MATH = /(?<!\\)\$\$([^$]+)\$\$|(?<!\\)\$([^$\n]+)\$|\\\[([\s\S]+?)\\\]|\\\(([^\n]+?)\\\)/g;
  function mathEl(tex, display, formula = false) {
    if (typeof katex !== 'undefined' && typeof DOMParser === 'function') {
      try {
        const markup = katex.renderToString(tex, { output: 'mathml', displayMode: display, throwOnError: true, trust: false, strict: 'ignore', maxExpand: 100, maxSize: 10 });
        const math = new DOMParser().parseFromString(markup, 'text/html').querySelector('math');
        if (math) { const box = h('span', { class: 'bn-math' + (display ? ' display' : '') + (formula ? ' formula' : '') }); box.append((env.doc || el.ownerDocument).importNode(math, true)); return box; }
      } catch { /* Shown as text below. */ }
    }
    return h('span', { class: 'bn-t-math' }, tex);
  }
  // Plain text: **emphasis**, `code`, and the pseudocode colours.
  function plainInto(line, value, reference) {
    value.split(/\*\*([^*\n]{1,100})\*\*/).forEach((part, index) => {
      const into = index % 2 ? h('strong', {}) : line;
      part.split(/`([^`\n]{1,120})`/).forEach((bit, at) => {
        if (at % 2) {
          const code = h('code', { class: 'bn-ic' });
          const named = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(\([^()]*\))?$/.exec(bit);
          const button = named && reference?.(named[1], !!named[2]);
          if (button) code.append(button, textNode(named[2] || '')); else code.append(textNode(bit));
          into.append(code);
          return;
        }
        for (const token of pseudoTokens(bit)) {
          const button = ['fn', 'var', 'type'].includes(token.kind) ? reference?.(token.text, token.kind === 'fn') : undefined;
          into.append(button || (token.kind ? h('span', { class: 'bn-t-' + token.kind }, token.text) : textNode(token.text)));
        }
      });
      if (into !== line) line.append(into);
    });
  }
  function rich(parent, value, reference) {
    const line = h('span', { class: 'bn-code' });
    let text = String(value ?? '');
    const bare = /^(\s*FORMULA:\s*)(.+)$/.exec(text), formula = !!bare;
    if (bare && !bare[2].includes('$') && /\\[A-Za-z]+/.test(bare[2])) text = bare[1] + '$' + bare[2] + '$';
    let offset = 0;
    for (const match of text.matchAll(MATH)) {
      plainInto(line, text.slice(offset, match.index), reference);
      line.append(mathEl(match[1] || match[2] || match[3] || match[4], !!(match[1] || match[3]), formula));
      offset = match.index + match[0].length;
    }
    plainInto(line, text.slice(offset), reference);
    parent.append(line);
    return parent;
  }
  const linesOf = value => typeof pseudocodeLines === 'function' ? pseudocodeLines(value) : String(value || '').split('\n').map(line => ({ text: line, kind: /^\s*#/.test(line) ? 'note' : '' }));
  const range = (file, from, to) => (file || '').split('/').pop() + (from ? ' ' + from + (to && to !== from ? '–' + to : '') : '');
  const jumpButton = (file, line, end, label, attrs = {}) => h('button', { type: 'button', ...attrs, data: { bins: 'jump', file, line: line || 1, end: end || '' } }, label);
  const logicKey = node => node && stepKey(node) + '|' + node.key;
  const logicLabel = value => {
    const words = String(value || '').replace(/^_+/, '').replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
    return words ? words[0].toUpperCase() + words.slice(1) : '';
  };
  function logicTarget(node, payload, pick = {}) {
    if (pick.rule !== undefined) {
      const rule = payload?.logic?.rules?.[Number(pick.rule)];
      if (rule) return { label: rule.title, symbol: rule.symbol, file: rule.file, line: rule.line, type: 'rule' };
    }
    const setting = payload?.logic?.settings?.find(item => item === pick.setting);
    if (setting) return { label: setting, type: 'setting' };
    return { label: logicLabel(payload?.symbol || node.symbol || node.title), type: 'step' };
  }

  const matchesRule = (keywords, query) => query.toLowerCase().split(/\s+/).filter(Boolean).every(word => keywords.includes(word));

  function filterLogicRules(input) {
    const owner = input.closest?.('.bn-rule-section');
    if (!owner) return;
    const query = input.value || '';
    (ui.logicQueries ||= new Map()).set(logicKey(ui.path.at(-1)), query);
    let found = 0;
    for (const rule of owner.querySelectorAll('.bn-rule')) {
      rule.hidden = !matchesRule(rule.dataset.keywords, query);
      if (!rule.hidden) found++;
    }
    const empty = owner.querySelector('.bn-rule-no-results');
    if (empty) empty.hidden = !!found;
    const clear = owner.querySelector('.bn-logic-clear');
    if (clear) clear.hidden = !query;
  }

  function ruleRows(rules, node) {
    if (!rules.length) return undefined;
    const query = ui.logicQueries?.get(logicKey(node)) || '';
    const entries = rules.map(rule => ({ rule, keywords: [rule.title, rule.description, ...rule.findings.flatMap(item => [item.level, item.label, item.message, item.when]), ...rule.limits.map(item => item.name)].filter(Boolean).join(' ').toLowerCase() }));
    return h('section', { class: 'bn-logic-section bn-rule-section' }, h('div', { class: 'bn-logic-heading' },
      h('h3', {}, 'Checks in this step'), h('span', { class: 'bn-hint' }, plural(rules.length, 'check'))),
      rules.length > 6 ? h('div', { class: 'bn-logic-search' },
        h('input', { type: 'search', class: 'bn-logic-filter', 'aria-label': 'Filter checks', placeholder: 'Filter checks', value: query, data: { logicfilter: '1' } }),
        h('button', { type: 'button', class: 'bn-btn sm bn-logic-clear', data: { bins: 'logicClearFilter' }, hidden: !query }, 'Clear')) : undefined,
      h('p', { class: 'bn-rule-no-results bn-logic-caption', role: 'status', hidden: entries.some(item => matchesRule(item.keywords, query)) }, 'No checks match this search.'),
      h('div', { class: 'bn-rule-list' }, entries.map(({ rule, keywords }, index) => {
        const id = logicKey(node) + ':' + rule.file + '#' + rule.symbol;
        const levels = [...new Set(rule.findings.map(item => item.level))];
        return h('details', { class: 'bn-rule', hidden: !matchesRule(keywords, query), open: !!ui.logicExpanded?.has(id), data: { logicrule: id, keywords } },
          h('summary', {}, h('span', { class: 'bn-rule-name' }, logicLabel(rule.title)),
            h('span', { class: 'bn-rule-labels' }, levels.map(level => h('span', { class: 'bn-rule-level ' + level.toLowerCase() }, level)))),
          h('div', { class: 'bn-rule-body' }, rule.description ? h('p', {}, rule.description) : undefined,
            rule.findings.length ? h('ul', { class: 'bn-outcomes' }, rule.findings.map(item => h('li', {},
              h('span', { class: 'bn-rule-level ' + item.level.toLowerCase() }, item.level), h('div', {}, h('strong', {}, logicLabel(item.label)), item.when ? h('p', { class: 'bn-rule-when' }, 'Branch condition: ', item.when) : undefined, h('p', {}, item.message))))) :
              h('p', { class: 'bn-logic-caption' }, 'No outcomes available for this check yet.'),
            rule.limits.length ? h('dl', { class: 'bn-rule-limits' }, rule.limits.map(item => h('div', {}, h('dt', {}, logicLabel(item.name)), h('dd', {}, item.value)))) : undefined,
            h('div', { class: 'bn-actions' }, h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'logicRequest', rule: index } }, 'Change this check'),
              jumpButton(rule.file, rule.line, undefined, 'Source', { class: 'bn-btn sm bn-source' }))));
      })));
  }

  function decisionOutcomes(outcomes) {
    if (!outcomes.length) return undefined;
    return h('section', { class: 'bn-logic-section bn-outcome-section' }, h('h3', {}, 'Decision outcomes'),
      outcomes.map(decision => h('div', { class: 'bn-decision-outcome' },
        h('div', { class: 'bn-logic-heading' }, h('h4', {}, decision.kind),
          jumpButton(decision.file, decision.line, undefined, 'Source', { class: 'bn-btn sm bn-source' })),
        h('dl', {}, decision.cases.map(item => h('div', {},
          h('dt', {}, logicLabel(item.when)), h('dd', {}, item.outcome)))))));
  }

  function behaviorEl(node, payload, logicHere) {
    if (!payload || payload.error) return h('p', { class: 'bn-muted', role: payload?.error ? 'alert' : 'status' }, payload?.error ? 'Could not load this step. ' + payload.error : 'Loading step details…');
    if (payload.missing) return h('p', { class: 'bn-muted' }, 'This step is not in the map any more.');
    const logic = payload.logic || {}, outcomes = logic.outcomes || [];
    const groups = [
      ['Decisions', ['decides', 'stops', 'limit', 'fallback']],
      ['Effects', ['writes', 'reads', 'ai', 'asks']]
    ].map(([title, kinds]) => [title, (payload.details || []).filter(item => item.text && kinds.includes(item.kind))]);
    const refs = new Set((logic.helpers || []).map(item => item.file + '#' + item.symbol));
    const used = (payload.calls || []).filter(item => item.position !== undefined && (!refs.size || refs.has(item.ref)));
    const usedKeys = new Set(used.map(item => item.ref));
    const helpers = (logic.helpers || []).filter(item => !usedKeys.has(item.file + '#' + item.symbol));
    const callers = (payload.callers || []).filter(item => item.position !== undefined);
    const linkedStep = ref => h('button', { type: 'button', class: 'bn-related', data: { bins: 'logicFollow', ref: ref.ref, position: ref.position, stage: ref.stage } },
      h('span', {}, ref.what || logicLabel(ref.symbol)), h('code', {}, ref.symbol), h('span', { class: 'bn-related-arrow', 'aria-hidden': 'true' }, '›'));
    const found = logicListEl(node.file, logicHere, logicKey(node), { from: true });
    const empty = !outcomes.length && !groups.some(([, rows]) => rows.length) && !logic.rules?.length;
    return h('div', { class: 'bn-behavior' }, h('div', { class: 'bn-behavior-main' },
      found,
      decisionOutcomes(outcomes),
      ruleRows(logic.rules || [], node),
      groups.map(([title, rows]) => {
        return rows.length ? h('section', { class: 'bn-logic-section' }, h('h3', {}, title), h('ul', { class: 'bn-reports' }, rows.map(item => h('li', {}, item.kind && item.kind !== 'other' ? h('b', {}, env.KIND?.[item.kind] || logicLabel(item.kind)) : undefined, rich(h('span', {}), item.text))))) : undefined;
      }),
      empty && !found ? h('p', { class: 'bn-muted' }, 'Yamori has not described the decisions in this step yet.') : undefined,
      empty && !found ? h('button', { type: 'button', class: 'bn-btn', data: { bins: 'logicTab', tab: 'pseudocode' } }, 'Open execution walkthrough') : undefined),
      h('aside', { class: 'bn-logic-aside', 'aria-label': 'Settings and related steps' },
        logic.settings?.length ? h('section', { class: 'bn-logic-section' }, h('h3', {}, 'Settings used'),
          logic.settings.map(setting => {
            const configured = logic.settingValues?.[setting];
            const suffix = setting.split('.').at(-1);
            return h('button', { type: 'button', class: 'bn-related', data: { bins: 'logicRequest', setting } },
              h('span', {}, suffix === 'wpm' ? 'Words per minute' : logicLabel(suffix)),
              configured ? h('span', { class: 'bn-hint', title: configured.file }, String(configured.value), ' in config.json') : undefined,
              h('code', {}, setting), h('span', { class: 'bn-related-arrow', 'aria-hidden': 'true' }, '›'));
          })) : undefined,
        used.length || helpers.length ? h('section', { class: 'bn-logic-section' }, h('h3', {}, 'Uses'), used.map(linkedStep),
          helpers.map(item => h('div', { class: 'bn-helper' }, h('strong', {}, logicLabel(item.symbol)), item.description ? h('p', {}, item.description) : undefined))) : undefined,
        callers.length ? h('section', { class: 'bn-logic-section' }, h('h3', {}, 'Used by'), callers.map(linkedStep)) : undefined,
        payload.data?.length ? h('section', { class: 'bn-logic-section' }, h('h3', {}, 'Files used'), payload.data.map(item => h('div', { class: 'bn-helper' }, item.label || item.pattern))) : undefined));
  }

  function logicRequestEl(node) {
    const change = ui.logicDraft?.key === logicKey(node) ? ui.logicDraft : undefined;
    if (!change) return undefined;
    const remote = shell().steer;
    const result = change.sent && remote?.intent === change.sent ? remote : undefined;
    const waiting = !!change.sent && !shell().error && (!result || result.phase === 'previewing');
    const canModel = shell().trusted !== false;
    const canApply = canModel && shell().canApplySteer !== false;
    return h('section', { class: 'bn-logic-request' },
      h('div', { class: 'bn-logic-heading' }, h('h3', {}, 'Request a change'), h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'logicRequestClose' } }, 'Close')),
      h('p', { class: 'bn-logic-target' }, 'Target ', h('strong', {}, change.target.type === 'setting' ? change.target.label : logicLabel(change.target.label))),
      result?.phase === 'preview' ? [
        h('p', { class: 'bn-proposal' }, result.summary || 'A change is ready to review.'),
        h('ul', { class: 'bn-reports' }, result.files.flatMap(file => file.edits.map(edit => h('li', {}, h('b', {}, (file.file || '').split('/').pop()), h('span', {}, edit.why || 'Changes the selected behavior.'))))),
        h('details', { class: 'bn-proposal-source' }, h('summary', {}, 'Inspect the proposed code'), result.files.map(file => h('section', {}, h('h4', {}, file.file), env.diffBlock?.(file.hunks || []) || h('pre', {}, (file.hunks || []).map(item => item.text).join('\n'))))),
        h('div', { class: 'bn-actions' }, canApply ? h('button', { type: 'button', class: 'bn-btn primary', data: { bins: 'logicSteer', action: 'steerApply', id: result.id } }, 'Apply change') : h('p', { class: 'bn-logic-caption' }, 'Apply changes from the Yamori editor extension. You can save this request for your agent here.'),
          h('button', { type: 'button', class: 'bn-btn', data: { bins: 'logicSubmit', action: 'save' } }, 'Save for agent'), h('button', { type: 'button', class: 'bn-btn', data: { bins: 'logicSteer', action: 'steerCancel' } }, 'Discard preview'))
      ] : result?.phase === 'applied' ? [
        h('p', { class: 'bn-proposal', role: 'status' }, 'Change applied. ', result.summary || ''),
        canApply ? h('button', { type: 'button', class: 'bn-btn', data: { bins: 'logicSteer', action: 'steerUndo', id: result.id } }, 'Undo change') : undefined
      ] : waiting ? [
        h('p', { class: 'bn-proposal', role: 'status' }, change.saving ? 'Saving the request…' : 'Preparing a preview…'),
        change.saving ? undefined : h('button', { type: 'button', class: 'bn-btn', data: { bins: 'logicSteer', action: 'steerCancel' } }, 'Stop')
      ] : [
        result?.message ? h('p', { class: 'bn-proposal', role: result.phase === 'error' ? 'alert' : 'status' }, result.message) : undefined,
        h('label', { for: 'bn-logic-intent' }, 'What should happen differently?'),
        h('textarea', { id: 'bn-logic-intent', rows: 3, maxlength: 1600, data: { logicintent: '1' }, value: change.text, placeholder: 'Describe the result you want.' }),
        h('div', { class: 'bn-actions' },
          h('button', { type: 'button', class: 'bn-btn primary', data: { bins: 'logicSubmit', action: 'preview' }, disabled: !canModel || !change.text.trim() || !!shell().busy, title: canModel ? 'One model request. Review the preview before applying.' : 'Trust this workspace to preview a change.' }, 'Preview change'),
          h('button', { type: 'button', class: 'bn-btn', data: { bins: 'logicSubmit', action: 'save' }, disabled: !change.text.trim() }, 'Save for agent')),
        h('p', { class: 'bn-logic-caption' }, 'Preview uses one model request. Saving adds a to-do to the stage notes.')
      ]);
  }

  function showLogicTab(tab, focus) {
    const node = ui.path.at(-1);
    if (!isLeaf(node) || !['behavior', 'pseudocode', 'changes', 'value'].includes(tab)) return;
    const scope = logicKey(node);
    if (tab === 'value') {
      const flow = scopedValueFlow() || loadValueList(node);
      const prior = ui.logicTabs?.get(scope);
      if (prior && prior !== 'value') flow.returnTab = prior;
    }
    (ui.logicTabs ||= new Map()).set(scope, tab);
    draw();
    if (focus) raf(() => {
      const panel = el.querySelector?.('#bn-step-' + tab);
      const picker = tab === 'value' && panel?.querySelector?.('.bn-value-search');
      (picker || panel)?.focus?.({ preventScroll: true });
    });
  }

  function openLogicSheet(tab = 'behavior') {
    const node = ui.path.at(-1);
    if (node?.position === undefined || !node.ref) return;
    const sheet = { ...node, key: 'file:' + node.key, kind: 'file', file: node.file || node.ref.split('#')[0] };
    ui.path = [...ui.path, sheet];
    request(ui.path);
    showLogicTab(tab, true);
    remember();
    trackLearning('visit');
  }

  async function followLogicStep({ stage, position, ref }) {
    const node = ui.path.at(-1);
    if (!node?.part || !stage || !ref) return;
    const split = ref.lastIndexOf('#'), file = ref.slice(0, split), symbol = ref.slice(split + 1);
    const keys = keysForStep({ part: node.part, stage, position: Number(position), file, symbol });
    await goPath(keys);
    const reached = ui.path.at(-1);
    if (reached?.ref !== ref) { announce('This related step could not be opened.'); return; }
    if (isLeaf(reached)) showLogicTab('behavior', true); else openLogicSheet();
  }

  function openLogicRequest(pick) {
    const node = ui.path.at(-1);
    if (!isLeaf(node)) return;
    const payload = data.step[stepKey(node)];
    if (!payload || payload.missing) return;
    const target = logicTarget(node, payload, pick);
    const current = ui.logicDraft;
    if (!current || current.key !== logicKey(node) || current.target.label !== target.label && (pick.rule !== undefined || pick.setting)) {
      ui.logicDraft = { key: logicKey(node), target, text: '' };
    }
    showLogicTab('changes', false);
    raf(() => el.querySelector?.('#bn-logic-intent')?.focus?.({ preventScroll: true }));
  }

  function submitLogicRequest(action) {
    const change = ui.logicDraft, node = ui.path.at(-1), text = change?.text.trim();
    if (!change || logicKey(node) !== change.key || !text || !['save', 'preview'].includes(action)) return;
    if (action === 'preview' && (shell().trusted === false || shell().busy)) return;
    const symbol = node.symbol || node.title, target = change.target;
    const context = target.type === 'rule' ? 'Check ' + target.symbol + ' in ' + target.file + ' (used by ' + symbol + ')'
      : target.type === 'setting' ? 'Setting ' + target.label + ' used by ' + symbol : 'Step ' + symbol + ' in ' + node.file;
    const stageName = stagesOf(node.part).find(stage => stage.stage === node.stage)?.title;
    change.sent = context + (stageName ? ' (stage ' + stageName + ')' : '') + '\n\n' + text;
    change.saving = action === 'save';
    const selected = { part: node.part, stage: node.stage };
    const targetStep = { ...selected, position: node.position, symbol };
    send(change.saving ? 'handToAgent' : 'steerPreview', { intent: change.sent, targets: [
      change.saving ? selected : target.type === 'rule' ? { file: target.file, symbol: target.symbol, line: target.line } : targetStep
    ] });
    draw();
  }

  function sendReferenceRequest(reference, node) {
    reference.req = ++seq;
    reference.result = undefined;
    const step = { req: reference.req, part: node.part, stage: node.stage, position: node.position };
    if (reference.kind === 'source') send('map/source', { ...step, ...reference.selection, ...(reference.expanded ? { full: true } : {}) });
    else send('map/symbol', { ...step, name: reference.name });
  }

  function sourceExcerpt(result) {
    const tokens = sourceTokens(result.lines.map(line => line.text), result.language);
    return h('div', { class: 'bn-source-code', role: 'region', 'aria-label': result.exact ? 'Source excerpt with matching lines highlighted' : 'Source block', tabindex: '0' },
        h('div', { class: 'bn-source-lines' }, result.lines.map((line, index) => h('div', { class: 'bn-source-row' + (line.matched ? ' is-match' : '') },
          h('span', { class: 'bn-source-gutter', 'aria-hidden': 'true' }, line.number),
          h('code', {}, tokens[index].map(token => token.kind ? h('span', { class: 'bn-t-' + token.kind }, token.text) : textNode(token.text)))))));
  }

  function sourceContents(reference) {
    const result = reference.result;
    if (result?.status !== 'found') {
      const messages = { outdated: 'The walkthrough is out of date. Regenerate it to reconnect the source lines.',
        changed: 'The source range changed. Refresh the walkthrough and select the line again.' };
      return [h('p', { role: 'status', class: 'bn-logic-caption' }, result
        ? messages[result.status] || 'Yamori couldn’t open the source for this line.' : 'Loading source…')];
    }
    const location = result.full ? range(result.file, result.blockStart, result.blockEnd) : range(result.file, result.line, result.end);
    return [
      h('div', { class: 'bn-source-meta' },
        h('span', { class: 'bn-source-location', title: result.file }, location),
        h('div', { class: 'bn-actions' },
          h('button', { type: 'button', class: 'bn-link', data: { bins: 'valueStart', start: result.line, end: result.end } }, 'Follow a value'),
          h('button', { type: 'button', class: 'bn-link', data: { bins: 'sourceEditor' } }, 'Open in editor'))),
      h('p', { class: 'bn-source-status', role: 'status' }),
      result.exact ? undefined : h('p', { class: 'bn-logic-caption' }, 'This pseudocode line links to the whole block.'),
      sourceExcerpt(result),
      result.truncated ? h('p', { class: 'bn-logic-caption' }, 'The preview shows part of the source. Open it in the editor for the full range.') : undefined,
    ].filter(Boolean);
  }

  function renderReferencePane() {
    const node = ui.path.at(-1), reference = ui.reference;
    const pane = ui.sheet?.querySelector?.('#bn-function-reference');
    if (!pane) return;
    const active = reference?.scope === logicKey(node) && !!reference;
    const source = active && reference.kind === 'source';
    pane.hidden = !active;
    pane.setAttribute('aria-label', source ? 'Source code' : 'Function details');
    pane.parentNode?.classList?.toggle('has-reference', active);
    pane.parentNode?.classList?.toggle('has-source', source);
    pane.parentNode?.classList?.toggle('has-expanded-source', source && !!reference.expanded);
    for (const button of ui.sheet.querySelectorAll?.('.bn-reference-name') || []) {
      button.setAttribute('aria-pressed', String(active && !source && button.dataset.anchor === reference.anchor));
    }
    for (const button of ui.sheet.querySelectorAll?.('.bn-source-line') || []) {
      const selected = source && button.dataset.anchor === reference.anchor;
      button.setAttribute('aria-pressed', String(selected));
      button.parentNode?.classList?.toggle('source-selected', selected);
    }
    if (!active) return;
    const focused = doc().activeElement;
    const hadFocus = pane.contains?.(focused);
    const result = reference.result;
    const close = h('button', { type: 'button', class: 'bn-btn bn-icon-btn', 'aria-label': source ? 'Close source preview' : 'Close function details', data: { bins: 'referenceClose' } },
      icon('M6 6l12 12M18 6L6 18'));
    const expand = source ? h('button', { type: 'button', class: 'bn-btn', 'aria-expanded': String(!!reference.expanded), data: { bins: 'sourceExpand' } },
      reference.expanded ? 'Back to split view' : 'Expand block') : undefined;
    const heading = h('div', { class: 'bn-reference-head' },
      h('h3', { id: 'bn-reference-heading', tabindex: '-1' }, source ? (reference.expanded ? 'Source block' : 'Source code') : reference.name),
      source ? h('div', { class: 'bn-source-tools' }, expand, close) : close);
    if (source) {
      pane.replaceChildren(heading, ...sourceContents(reference));
      sourceEditorStatus(reference);
      if (hadFocus) (focused?.dataset?.bins === 'sourceExpand' ? expand : heading.firstChild)?.focus?.({ preventScroll: true });
      if (result?.full && reference.scrolled !== reference.req) {
        reference.scrolled = reference.req;
        pane.querySelector?.('.is-match')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      }
      return;
    }
    if (!result || result.status !== 'found') {
      const message = !result ? 'Finding the project definition…' : result.status === 'ambiguous'
        ? 'More than one project function matches this name. The call may depend on which value reaches it.'
        : result.error ? 'The definition could not be loaded.' : 'Yamori couldn’t resolve this name in the project. It may come from a dependency or built-in library.';
      pane.replaceChildren(heading, h('p', { role: 'status', class: 'bn-logic-caption' }, message));
      if (hadFocus) heading.firstChild?.focus?.({ preventScroll: true });
      return;
    }
    const cached = linesOf(result.pseudocode || '').filter(item => item.text.trim() && !/^\s*(?:##|PURPOSE:)/.test(item.text));
    const purpose = /^\s*PURPOSE:\s*(.*)$/m.exec(result.pseudocode || '')?.[1];
    const summary = result.summary || purpose;
    // What it holds and reaches (map/logicFor, from the code): its AI calls, models and rules, and
    // the functions it calls that hold more, each opening here in turn.
    const inside = logicListEl(result.file, wantLogicFor(result.file, String(reference.name || '').split('.').at(-1), result.line), logicKey(node) + '|' + reference.name, { heading: 'Logic inside', from: true });
    pane.replaceChildren(...[heading,
      jumpButton(result.file, result.line, result.end, range(result.file, result.line, undefined), { class: 'bn-link bn-file', title: result.file }),
      summary ? rich(h('p', { class: 'bn-reference-summary' }), summary) : undefined,
      inside,
      result.details?.length ? h('ul', { class: 'bn-reference-details' }, result.details.map(item => rich(h('li', {}), item.text))) : undefined,
      cached.length ? h('details', { class: 'bn-reference-walk' }, h('summary', {}, 'Function pseudocode'),
        h('div', {}, cached.map(item => rich(h('div', { class: 'bn-reference-line' }), item.text)))) : undefined,
      result.outdated ? h('p', { class: 'bn-logic-caption' }, 'The saved walkthrough is out of date.') : undefined,
      !summary && !result.details?.length && !cached.length && !inside ? h('p', { class: 'bn-logic-caption' }, 'No saved explanation for this function yet.') : undefined].filter(Boolean));
    if (hadFocus) heading.firstChild?.focus?.({ preventScroll: true });
  }

  function toggleSourceSize() {
    const reference = ui.reference;
    if (reference?.kind !== 'source') return;
    reference.expanded = !reference.expanded;
    sendReferenceRequest(reference, ui.path.at(-1));
    renderReferencePane();
  }

  function sourceEditorStatus(reference) {
    const pane = ui.sheet?.querySelector?.('#bn-function-reference');
    const message = reference.editorPending ? 'Opening the editor…' : reference.editorMessage || '';
    pane?.querySelector?.('.bn-source-status')?.replaceChildren(textNode(message));
  }

  function openSourceEditor() {
    const reference = ui.reference, node = ui.path.at(-1);
    if (reference?.kind !== 'source' || reference.scope !== logicKey(node) || reference.result?.status !== 'found' || reference.editorPending) return;
    reference.editorPending = true;
    reference.editorReq = ++seq;
    sourceEditorStatus(reference);
    send('map/sourceEditor', { req: reference.editorReq, part: node.part, stage: node.stage, position: node.position, ...reference.selection });
  }

  function openReference(button) {
    const node = ui.path.at(-1);
    if (!isLeaf(node)) return;
    const { name, anchor, section, pseudocodeLine, sectionStart, sectionEnd } = button.dataset;
    const kind = button.dataset.bins === 'sourceOpen' ? 'source' : 'symbol';
    const selection = kind === 'source' ? { section: Number(section), pseudocodeLine: Number(pseudocodeLine),
      sectionStart: Number(sectionStart), sectionEnd: Number(sectionEnd) } : undefined;
    const reference = { scope: logicKey(node), kind, name, anchor, selection };
    ui.reference = reference;
    sendReferenceRequest(reference, node);
    renderReferencePane();
    // Bring the docked pane into the keyboard focus order without moving the walkthrough.
    raf(() => { if (ui.reference === reference) ui.sheet?.querySelector?.('#bn-reference-heading')?.focus?.({ preventScroll: true }); });
  }

  // A call into a function with logic behind it: that function in the Explain pane.
  function openReferenceName(name) {
    const node = ui.path.at(-1);
    if (!isLeaf(node) || !name) return;
    if ((ui.logicTabs?.get(logicKey(node)) || 'behavior') !== 'pseudocode') showLogicTab('pseudocode', false);
    const reference = { scope: logicKey(node), kind: 'symbol', name, anchor: 'call:' + name };
    ui.reference = reference;
    sendReferenceRequest(reference, node);
    renderReferencePane();
    raf(() => { if (ui.reference === reference) ui.sheet?.querySelector?.('#bn-reference-heading')?.focus?.({ preventScroll: true }); });
  }

  function closeReference() {
    const reference = ui.reference;
    ui.reference = undefined;
    renderReferencePane();
    const selector = reference?.kind === 'source' ? '.bn-source-line' : '.bn-reference-name';
    const trigger = [...(ui.sheet?.querySelectorAll?.(selector) || [])].find(button => button.dataset.anchor === reference?.anchor);
    trigger?.focus?.({ preventScroll: true });
  }

  function scopedValueFlow() {
    return ui.valueFlow?.scope === logicKey(ui.path.at(-1)) ? ui.valueFlow : undefined;
  }

  function askConnections(state, edge, prefer) {
    const node = state.subject, req = ++seq;
    state[edge ? 'sourceReq' : 'listReq'] = req;
    send('map/connections', { req, part: node.part, stage: node.stage, position: node.position,
      ...(state.name ? { name: state.name } : {}), ...(edge ? { edge } : {}), ...(prefer ? { prefer } : {}) });
  }

  const noteEdges = state => (state?.related || []).filter(edge => edge.kind !== 'import');
  const noteScope = () => logicKey(ui.path.at(-1));
  const noteState = () => ui.connections?.scope === noteScope() ? ui.connections : undefined;
  let pinDrag, geckoTravel, lastNoteScope;

  function startConnections(name = '', open = false, subject = ui.path.at(-1), anchor) {
    ui.yamoriHint = false;
    const state = ui.connections = { scope: noteScope(), name, open, subject, anchor, presented: open };
    askConnections(state);
    paintConnections();
  }

  function currentNote(state) {
    const edges = noteEdges(state);
    return edges.find(edge => edge.id === state?.pick) || edges[0];
  }

  const noteWidth = () => notePin.offsetWidth || (notePin.classList.contains('show-guide') ? 470 : (notePin.classList.contains('show-evidence') || notePin.classList.contains('show-reference')) ? 410 : 282);

  function noteRoom() {
    const { width, height } = noteLayer.getBoundingClientRect();
    return { width, height, x: Math.max(0, width - noteWidth() - 24),
      y: Math.max(0, height - (notePin.offsetHeight || 162) - 62) };
  }

  function notePosition(edge, room) {
    const saved = webState.get()?.bins?.yamoriPins?.[edge?.id];
    return saved || { x: 1, y: room.width < 540 ? 1 : Math.min(1, 105 / (room.y || 1)) };
  }

  function placeNote() {
    if (notePin.hidden || noteLayer.hidden) return;
    const state = noteState(), edge = currentNote(state), room = noteRoom();
    const pos = state?.position || notePosition(edge, room);
    const x = 12 + pos.x * room.x, y = 12 + pos.y * room.y;
    notePin.style.left = x + 'px';
    notePin.style.top = y + 'px';
    const frame = ui.frame?.frame;
    const anchor = state?.anchor && ui.nodes?.get(state.anchor);
    const target = anchor?.getBoundingClientRect() ||
      (frame?.sheet ? ui.sheet?.querySelector?.('.bn-sheet-title') : world.querySelector?.('.bn-container')?.querySelector?.('.bn-title'))?.getBoundingClientRect();
    if (!edge || !target) { noteTrail.setAttribute('hidden', ''); return; }
    const bounds = noteLayer.getBoundingClientRect();
    const related = anchor && frame?.layout.kids.find(({ item }) =>
      item.key !== state.anchor && (item.ref === edge.related + '#' + edge.title || item.file === edge.related && item.symbol === edge.title));
    const other = related && ui.nodes.get(related.item.key)?.getBoundingClientRect();
    let ax = target.right - bounds.left + 7, ay = target.top - bounds.top + Math.min(target.height / 2, 18);
    if (other) {
      const a = edge.kind === 'caller' ? other : target, b = a === target ? other : target;
      const dx = b.left + b.width / 2 - a.left - a.width / 2, dy = b.top + b.height / 2 - a.top - a.height / 2;
      const horizontal = Math.abs(dx) >= Math.abs(dy);
      const fromX = (horizontal ? (dx >= 0 ? a.right : a.left) : a.left + a.width / 2) - bounds.left;
      const fromY = (horizontal ? a.top + a.height / 2 : (dy >= 0 ? a.bottom : a.top)) - bounds.top;
      const toX = (horizontal ? (dx >= 0 ? b.left : b.right) : b.left + b.width / 2) - bounds.left;
      const toY = (horizontal ? b.top + b.height / 2 : (dy >= 0 ? b.top : b.bottom)) - bounds.top;
      ax = (fromX + toX) / 2;
      ay = (fromY + toY) / 2;
      const control = horizontal ? `${ax},${fromY} ${ax},${toY}` : `${fromX},${ay} ${toX},${ay}`;
      noteEdge.setAttribute('d', `M${fromX},${fromY} C${control} ${toX},${toY}`);
      noteEdge.removeAttribute?.('hidden');
    } else noteEdge.setAttribute('hidden', '');
    ax = Math.max(5, Math.min(room.width - 5, ax));
    ay = Math.max(5, Math.min(room.height - 5, ay));
    const side = ax <= x + noteWidth() / 2 ? x : x + noteWidth();
    const py = y + 24;
    const mid = (ax + side) / 2;
    trailPath.setAttribute('d', `M${ax},${ay} C${mid},${ay} ${mid},${py} ${side},${py}`);
    trailDot.setAttribute('cx', ax);
    trailDot.setAttribute('cy', ay);
    noteTrail.removeAttribute?.('hidden');
  }

  function moveNote(state, x, y, room, commit = false) {
    const fraction = (value, limit, previous) => limit ? Math.max(0, Math.min(1, value / limit)) : previous;
    const before = state.position || notePosition(currentNote(state), room);
    state.position = { x: fraction(x, room.x, before.x), y: fraction(y, room.y, before.y) };
    placeNote();
    if (!commit) return;
    const edge = currentNote(state);
    if (!edge) return;
    const value = webState.get() || {}, bins = value.bins || {};
    const pins = { ...bins.yamoriPins };
    delete pins[edge.id];
    pins[edge.id] = state.position;
    webState.set({ ...value, bins: { ...bins, yamoriPins: Object.fromEntries(Object.entries(pins).slice(-150)) } });
  }

  function noteHandle(state, edge) {
    const handle = h('button', { type: 'button', class: 'bn-yamori-handle', disabled: !edge,
      'aria-label': 'Move Yamori’s note. Use the arrow keys.', title: 'Drag to move this note' },
      icon('M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01'), edge?.annotation?.story ? 'Pinned by Yamori' : 'Yamori’s canvas');
    handle.addEventListener('pointerdown', event => {
      if (!edge || (event.button ?? 0) !== 0) return;
      const room = noteRoom(), position = state.position || notePosition(edge, room);
      pinDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, position };
      handle.setPointerCapture?.(event.pointerId);
      notePin.classList.add('dragging');
    });
    handle.addEventListener('pointermove', event => {
      if (!pinDrag || pinDrag.id !== event.pointerId) return;
      const room = noteRoom();
      moveNote(state, pinDrag.position.x * room.x + event.clientX - pinDrag.x,
        pinDrag.position.y * room.y + event.clientY - pinDrag.y, room);
    });
    const stop = event => {
      if (!pinDrag || pinDrag.id !== event.pointerId) return;
      const room = noteRoom(), position = state.position || pinDrag.position;
      moveNote(state, position.x * room.x, position.y * room.y, room, true);
      pinDrag = undefined;
      notePin.classList.remove('dragging');
    };
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
    handle.addEventListener('lostpointercapture', stop);
    handle.addEventListener('keydown', event => {
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!edge || !delta) return;
      event.preventDefault();
      event.stopPropagation?.();
      const room = noteRoom(), position = state.position || notePosition(edge, room);
      moveNote(state, position.x * room.x + delta[0] * 20, position.y * room.y + delta[1] * 20, room, true);
    });
    return handle;
  }

  function stopGeckoVisit() {
    const visit = geckoTravel;
    geckoTravel = undefined;
    visit?.move.cancel();
    visit?.stride.cancel();
    traveller.hidden = true;
    noteLayer.classList.remove('is-visiting');
  }

  function geckoVisit(target) {
    if (!target || noteLayer.hidden || agentStill() || !traveller.animate || geckoTravel?.target === target) return;
    stopGeckoVisit();

    const bounds = noteLayer.getBoundingClientRect(), dock = geckoSprite.getBoundingClientRect(), perch = target.getBoundingClientRect();
    const x = dock.left - bounds.left, y = dock.top - bounds.top;
    const px = Math.max(4, Math.min(bounds.width - dock.width - 4, perch.left - bounds.left + 15));
    const py = Math.max(4, Math.min(bounds.height - dock.height - 4, perch.top - bounds.top - dock.height + 4));
    const dx = px - x, dy = py - y, distance = Math.hypot(dx, dy);
    if (distance < 30) return;

    const heading = Math.atan2(dy, dx) * 180 / Math.PI;
    const back = heading + 180;
    const home = back > 180 ? 360 : 0;
    const walk = Math.round(Math.max(780, Math.min(2700, distance * 5.4)));
    const start = 145, arrive = start + walk, leave = arrive + 500;
    const returnAt = leave + Math.round(walk * .86), duration = returnAt + 105;
    const poses = [];
    const pose = (time, left, top, angle, frame = 0) =>
      poses.push({ offset: time / duration, transform: `translate3d(${left}px,${top}px,0) rotate(${angle}deg)`,
        backgroundPosition: (frame / 7 * 100) + '% 0' });

    // Turn before taking the first step. Keep the body low and let the feet and
    // sideways weight shifts carry the gait along the surface.
    pose(0, x, y, 0);
    pose(start, x, y, heading, 1);
    const crawl = (from, to, returning) => {
      const count = Math.max(6, Math.round((to - from) / 92));
      const angle = returning ? back : heading;
      for (let step = 1; step < count; step++) {
        const part = step / count, progress = returning ? 1 - part : part;
        const phase = step % 6;
        const sway = Math.sin(phase * Math.PI / 3) * Math.sin(part * Math.PI);
        pose(from + (to - from) * part, x + dx * progress - dy / distance * sway * 1.3,
          y + dy * progress + dx / distance * sway * 1.3, angle + sway * 4, phase + 1);
      }
    };
    crawl(start, arrive, false);
    pose(arrive, px, py, heading);
    pose(arrive + 110, px, py, heading + 8, 7);
    pose(arrive + 225, px, py, heading + 8);
    pose(arrive + 355, px, py, heading + 8);
    pose(leave, px, py, back, 1);
    crawl(leave, returnAt, true);
    pose(returnAt, x, y, back);
    pose(duration, x, y, home);

    traveller.hidden = false;
    noteLayer.classList.add('is-visiting');
    const move = traveller.animate(poses.map(({ offset, transform }) => ({ offset, transform })), { duration, fill: 'both' });
    const feet = travellingSprite.animate(poses.map(({ offset, backgroundPosition }) => ({
      offset, backgroundPosition, easing: 'steps(1, end)',
    })), { duration, fill: 'both' });
    geckoTravel = { move, stride: feet, target };
    move.onfinish = () => { if (geckoTravel?.move === move) stopGeckoVisit(); };
  }

  const spokenName = name => logicLabel(name).replace(/\b(mcp|api|json|url)\b/gi, word => word.toUpperCase());
  const spokenList = items => items.length > 1 ? items.slice(0, -1).join(', ') + ' and ' + items.at(-1) : items[0] || '';
  const fileNameForNote = path => '“' + path + '”';

  function describedCall(purpose) {
    if (!purpose) return undefined;
    const verb = /^(Returns?|Reads?|Writes?|Loads?|Builds?|Creates?|Renders?|Parses?|Checks?|Finds?|Chooses?|Picks?|Gets?|Sets?|Uses?|Converts?|Resolves?|Collects?|Calculates?|Computes?|Adds?|Removes?|Formats?|Saves?|Fetch(?:es)?|Opens?|Sends?|Turns?|Validates?|Normalizes?)\b/i;
    const comment = purpose.replace(verb, word => {
      const lower = word.toLowerCase(), ending = lower.endsWith('s') ? '' : lower === 'fetch' ? 'es' : 's';
      return word[0].toUpperCase() + lower.slice(1) + ending;
    });
    const lead = comment.split(/[:.!?](?=\s|$)|,?\s+(?:otherwise|or|when|if)\b/i)[0].trim();
    const title = verb.test(purpose) && lead.length <= 56 ? lead : 'What the helper does';
    return { title, comment: /[.!?]$/.test(comment) ? comment : comment + '.' };
  }

  function describeReturnChoice(choice) {
    const value = spokenName(choice.supplied.split('.').at(-1)).toLowerCase();
    const subject = choice.scope && spokenName(choice.scope.subject).toLowerCase();
    const scope = choice.scope && spokenName(choice.scope.field).toLowerCase();
    const otherwise = subject && scope ? 'looks up the ' + value + ' using the ' + subject + '’s ' + scope : 'looks it up through ' + choice.otherwise + '()';
    return {
      title: 'Chooses the ' + value + (subject ? ' for the ' + subject : ''),
      comment: 'Uses the ' + value + ' you pass in. Otherwise, it ' + otherwise + '.',
    };
  }

  function sourceNote(state, edge) {
    const here = spokenName(edge.sites?.[0]?.symbol || state.subject.symbol || state.subject.title);
    const there = spokenName(edge.title);
    if (edge.kind === 'fallback') {
      const preferred = edge.rule?.preferred || 'the first value';
      const otherwise = edge.rule?.otherwise || 'the backup value';
      return {
        title: 'Makes the same choice',
        comment: 'Both places try ' + preferred + ' first. If it’s missing, they use ' + otherwise + ' instead.',
        story: [here + ' and ' + there + ' each make that choice on their own. Changing the order in one place could give you different results for the same input.'],
      };
    }
    if (edge.kind === 'data') {
      const file = edge.sharedFile, path = file?.path ? fileNameForNote(file.path) : 'the same file';
      const writes = file?.first === 'write' ? here : there, reads = writes === here ? there : here;
      const shared = file && file.first !== file.second ? writes + ' writes to ' + path + ', and ' + reads + ' reads it.' :
        here + ' and ' + there + (file?.first === 'read' ? ' both read ' : file?.first === 'write' ? ' both write to ' : ' both use ') + path + '.';
      return { title: 'Shares ' + (file?.path.split('/').at(-1) || 'a file'), comment: shared, story: [] };
    }

    const callsHere = edge.kind === 'call', caller = callsHere ? here : there, callee = callsHere ? there : here;
    const calleeFile = edge.sites?.[callsHere ? 1 : 0]?.file.split('/').at(-1);
    const work = edge.work;
    if (work?.prompts.length || work?.tools.length) {
      const prompts = work.prompts.map(name => spokenName(name.replace(/_workflow$/, '')).toLowerCase());
      const tools = work.tools.map(name => spokenName(name).toLowerCase());
      const exposed = spokenList([prompts.length && 'the ' + spokenList(prompts) + (prompts.length === 1 ? ' prompt' : ' prompts'),
        tools.length && 'the ' + spokenList(tools) + (tools.length === 1 ? ' tool' : ' tools')].filter(Boolean));
      return {
        title: prompts.length && !tools.length ? 'Adds prompts to the server' : tools.length && !prompts.length ? 'Adds tools to the server' : 'Adds prompts and tools',
        comment: 'When it sets up the server, it adds ' + exposed + '.',
        story: [caller + ' hands the server to the setup in ' + (calleeFile || callee) + '. That’s where it makes ' +
          (prompts.length && tools.length ? 'the prompts and tools' : prompts.length ? 'the prompts' : 'the tools') + ' available to clients.'],
      };
    }
    if (work?.files.length) {
      const files = kind => spokenList([...new Set(work.files.filter(file => file.access === kind).map(file => fileNameForNote(file.path)))]);
      const reads = files('read'), writes = files('write');
      return {
        title: reads ? 'Reads ' + work.files.find(file => file.access === 'read').path.split('/').at(-1) : 'Writes ' + work.files[0].path.split('/').at(-1),
        comment: 'This is where it ' + [reads && 'reads ' + reads, writes && 'writes to ' + writes].filter(Boolean).join(' and ') + '.',
        story: [caller + ' uses ' + callee + ' for that file work.'],
      };
    }
    const inputs = spokenList((edge.handoff?.inputs || []).map(input => input === 'text' ? 'the text' : '“' + input + '”'));
    const result = edge.handoff?.result;
    const next = result?.kind === 'pass' ? ' and passes the result to ' + spokenName(result.name) :
      result?.kind === 'store' ? ' and saves the result as “' + result.name + '”' :
        result?.kind === 'return' ? ' and sends back the result' : '';
    if (edge.choice) {
      const note = describeReturnChoice(edge.choice);
      const kept = result?.kind === 'store' ? ' ' + caller + ' saves the selected value as “' + result.name + '”.' : '';
      return { ...note, story: ['In the code, “' + edge.choice.supplied + '” is the override.' + kept] };
    }
    const symbol = (callsHere ? edge.title : edge.sites?.[0]?.symbol) || callee;
    const handoff = caller + (inputs ? ' gives ' + inputs + ' to ' : ' uses ') + symbol + '()' + next + '.';
    const described = describedCall(edge.overview?.replaceAll('`', '').trim());
    return described
      ? { ...described, story: [handoff] }
      : { title: result?.kind === 'store' ? 'Sets “' + result.name + '”' : 'Calls a helper', comment: handoff, story: [] };
  }

  const noteFilename = file => file.split('/').at(-1);
  const noteFileLabel = (file, assets) => assets.filter(asset => noteFilename(asset.file) === noteFilename(file)).length > 1 ? file : noteFilename(file);

  function requestNoteRefs(state, edge) {
    if (!state.open || !edge || !(edge.callName || edge.sharedFile || edge.work?.files.length)) return;
    const refs = state.refs ||= new Map();
    if (refs.has(edge.id)) return;
    const req = ++seq;
    refs.set(edge.id, { req });
    const { part, stage, position } = state.subject;
    send('map/connectionReferences', { req, part, stage, position, edge: edge.id, ...(state.name ? { name: state.name } : {}) });
  }

  function noteContextData(state, edge) {
    const refs = state?.refs?.get(edge?.id);
    const values = refs?.values || [];
    const files = [...new Map([...(refs?.files || []), ...values.flatMap(value => value.assets)].map(asset => [asset.file, asset])).values()];
    return { values, files };
  }

  function noteRefButton({ name, file, label, chip }, selection) {
    const title = file ? 'Show ' + file : 'Where ' + name + ' comes from';
    return h('button', { type: 'button', class: chip ? 'bn-btn bn-yamori-ref-chip' : 'bn-yamori-inline', title,
      'aria-pressed': String(file ? selection?.file === file : selection?.name === name), 'aria-controls': 'bn-yamori-context',
      data: { bins: 'yamoriReference', refname: name, reffile: file } },
      chip && file ? icon('M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6') : undefined, label);
  }

  function noteProse(text, refs, selection, className) {
    const words = new Map();
    for (const asset of refs.files) {
      words.set(asset.file, { file: asset.file });
      const base = noteFilename(asset.file);
      if (refs.files.filter(other => noteFilename(other.file) === base).length === 1) words.set(base, { file: asset.file });
    }
    for (const value of refs.values) words.set(value.name, { name: value.name });
    const explicit = new Set([...text.matchAll(/[“"'`]([\w$.]+)[”"'`]/g)].map(match => match[1]));
    const content = [];
    let offset = 0;
    for (const match of text.matchAll(/`([^`]+)`|[\p{L}\p{N}_$]+(?:[./-]+[\p{L}\p{N}_$]+)*/gu)) {
      const label = match[1] || match[0], linked = words.get(label);
      if (!linked) continue;
      if (linked.name && explicit.has(label) && !match[1] && !/[“"']/.test(text[match.index - 1] || '')) continue;
      content.push(text.slice(offset, match.index), noteRefButton({ ...linked, label }, selection));
      offset = match.index + match[0].length;
    }
    content.push(text.slice(offset));
    return h('p', { class: className }, content);
  }

  function requestNoteAsset(state, edge, open = false) {
    const selection = state.context;
    const { part } = state.subject, req = ++seq;
    selection[open ? 'openReq' : 'req'] = req;
    send('map/connectionAsset', { req, part, edge: edge.id, file: selection.file, ...(open ? { open: true } : {}) });
  }

  function closeNoteContext() {
    const state = noteState(), trigger = state?.context?.trigger;
    if (!trigger) return;
    state.context = undefined;
    paintConnections();
    const button = [...notePin.querySelectorAll('button')].find(button =>
      button.dataset.bins === 'yamoriReference' && button.dataset.refname === trigger.name && button.dataset.reffile === trigger.file);
    button?.focus?.({ preventScroll: true });
  }

  function noteContextPanel(state, refs) {
    const selection = state.context;
    if (!selection) return undefined;
    const value = refs.values.find(item => item.name === selection.name);
    const file = selection.file;
    const link = (label, bins, data = {}) => h('button', { type: 'button', class: 'bn-link', data: { bins, ...data } }, label);
    return h('section', { id: 'bn-yamori-context', class: 'bn-yamori-context', 'aria-labelledby': 'bn-yamori-context-heading' },
      h('div', { class: 'bn-yamori-note-actions' },
        h('h4', { id: 'bn-yamori-context-heading', tabindex: '-1' }, file ? noteFilename(file) : value?.name),
        h('button', { type: 'button', class: 'bn-btn bn-yamori-icon', 'aria-label': 'Close reference', title: 'Close reference',
          data: { bins: 'yamoriReferenceClose' } }, icon('M7 7l10 10M17 7 7 17'))),
      file ? h('div', { class: 'bn-yamori-path' }, file) : undefined,
      file && value ? h('div', { class: 'bn-muted' }, (value.complete && value.assets.length === 1 ? 'Mapped source for ' : 'Possible source for ') + value.name) : undefined,
      value && !file && value.assets.length ? h('div', { class: 'bn-yamori-context-links' },
        h('span', { class: 'bn-muted' }, value.complete && value.assets.length === 1 ? 'Mapped source' : 'Possible source files'),
        value.assets.map(asset => noteRefButton({ file: asset.file, name: value.name, label: noteFileLabel(asset.file, value.assets), chip: true }, selection))) : undefined,
      file && selection.req ? h('p', { role: 'status' }, 'Loading file…') : undefined,
      file && selection.error ? h('p', { role: 'status' }, selection.error) : undefined,
      file && selection.text !== undefined ? h('pre', { tabindex: '0', 'aria-label': 'File preview' }, selection.text || 'This file is empty.') : undefined,
      file && selection.truncated ? h('span', { class: 'bn-muted' }, 'Preview of the first lines') : undefined,
      h('div', { class: 'bn-yamori-context-links' },
        file && !selection.req ? link(selection.openReq ? 'Opening…' : 'Open file', 'yamoriAssetOpen') : undefined,
        value?.binding ? jumpButton(value.binding.file, value.binding.line, value.binding.end, 'Variable in ' + range(value.binding.file, value.binding.line), { class: 'bn-link' }) : undefined,
        value?.origins?.slice(0, 3).map(origin => jumpButton(origin.file, origin.line, undefined, spokenName(origin.symbol) + ' · ' + range(origin.file, origin.line), { class: 'bn-link' }))));
  }

  function noteStory(note, refs, selection) {
    return h('section', { id: 'bn-yamori-walkthrough', class: 'bn-yamori-guide', tabindex: '-1', 'aria-label': 'More from Yamori' },
      note.story.map(paragraph => noteProse(paragraph, refs, selection)));
  }

  function noteForEdge(state, edge) {
    const annotation = edge.annotation;
    const symbol = edge.kind === 'caller' ? edge.sites?.[0]?.symbol : edge.title;
    const words = title => spokenName(title).replace(/[^a-z0-9]/gi, '').toLowerCase();
    if (annotation?.story && (!symbol || words(annotation.title) !== words(symbol))) return annotation;
    return sourceNote(state, edge);
  }

  function paintConnections({ focus = false, visit = false } = {}) {
    const state = noteState(), edge = currentNote(state), edges = noteEdges(state), index = edges.indexOf(edge);
    const open = !!state?.open || !!ui.yamoriHint;
    const active = doc().activeElement;
    const reading = active?.id && notePin.contains?.(active) ? active.id : undefined;
    const scroll = notePin.scrollTop;
    const refs = noteContextData(state, edge), selection = state?.context;
    const note = edge && noteForEdge(state, edge);
    const more = !!note?.story.length;
    noteCount.textContent = edges.length ? String(edges.length) : '';
    gecko.setAttribute('aria-expanded', String(open));
    for (const button of world.querySelectorAll('.bn-yamori-step')) {
      button.setAttribute('aria-expanded', String(open && button.dataset.key === state?.anchor));
    }
    notePin.hidden = !open;
    notePin.classList.toggle('show-evidence', !!state?.sourceOpen);
    notePin.classList.toggle('show-guide', more && !!state.guideOpen);
    notePin.classList.toggle('show-reference', !!selection);
    if (!open) { noteTrail.setAttribute('hidden', ''); if (noteLayer.dataset.working !== 'true') stopGeckoVisit(); return; }
    const action = (label, bins, data = {}, extra = {}) => h('button', { type: 'button', class: 'bn-link', data: { bins, ...data }, ...extra }, label);
    const glyph = (label, bins, path, data, disabled) => h('button', { type: 'button', class: 'bn-btn bn-yamori-icon', data: { bins, ...data }, disabled,
      title: label, 'aria-label': label }, icon(path));
    const close = glyph('Hide Yamori’s note', 'yamoriToggle', 'M7 7l10 10M17 7 7 17');
    const nav = edges.length > 1 ? h('div', { class: 'bn-yamori-pages', 'aria-label': 'Notes for this step' },
      glyph('Previous note', 'yamoriPage', 'M14 6l-6 6 6 6', { delta: '-1' }, index <= 0),
      h('span', {}, (index + 1) + ' / ' + edges.length),
      glyph('Next note', 'yamoriPage', 'M10 6l6 6-6 6', { delta: '1' }, index >= edges.length - 1)) : undefined;
    const evidence = state?.sourceOpen ? h('section', { id: 'bn-yamori-evidence', class: 'bn-yamori-evidence', 'aria-labelledby': 'bn-yamori-evidence-heading' },
      h('h4', { id: 'bn-yamori-evidence-heading', tabindex: '-1' }, 'Source evidence'),
      state.source?.map(result => h('section', {}, h('div', { class: 'bn-yamori-cite' },
        result.symbol ? h('strong', {}, result.symbol) : undefined,
        jumpButton(result.file, result.line, result.end, range(result.file, result.line, result.end), { class: 'bn-link', title: 'Open cited lines in the editor' })),
        sourceExcerpt({ ...result, exact: true })))
      || h('p', { role: 'status' }, state.sourceError ? 'These lines have changed. Refresh this note for current evidence.' : 'Loading cited lines…'),
      state.sourceError ? action('Refresh note', 'connectionsRefresh') : undefined) : undefined;
    const empty = !state ? 'Open a step or select its note icon to see what it uses and what to check if it changes.'
      : state.listReq ? 'Checking this step for related logic…'
        : state.error ? 'Yamori couldn’t check this step.' : state.name ? 'No verified links for this value.' : 'No verified links for this step yet.';
    notePin.replaceChildren(
      h('div', { class: 'bn-yamori-bar' }, noteHandle(state, edge), close),
      h('div', { class: visit ? 'bn-yamori-paper' : '' },
        edge ? [
          h('h3', {}, note.title),
          noteProse(note.comment, refs, selection, 'bn-yamori-intro'),
          refs.files.length ? h('div', { class: 'bn-yamori-references', 'aria-label': 'Referenced files' }, refs.files.slice(0, 4)
            .map(asset => noteRefButton({ file: asset.file, label: noteFileLabel(asset.file, refs.files), chip: true }, selection))) : undefined,
          h('div', { class: 'bn-yamori-actions' },
            h('div', { class: 'bn-yamori-note-actions' },
              more ? action(state.guideOpen ? 'Show less' : 'Tell me more', 'yamoriGuide', { guide: '1' },
                { 'aria-expanded': String(!!state.guideOpen), 'aria-controls': 'bn-yamori-walkthrough' }) : undefined,
              action(state.sourceOpen ? 'Hide code' : 'Show code', 'connectionEvidence', { edge: edge.id },
                { 'aria-expanded': String(!!state.sourceOpen), 'aria-controls': 'bn-yamori-evidence' })), nav),
          more && state.guideOpen ? noteStory(note, refs, selection) : undefined,
          noteContextPanel(state, refs),
          evidence,
        ] : [h('h3', {}, state ? 'Step notes' : 'Meet Yamori'), h('p', { role: 'status' }, empty),
          h('div', { class: 'bn-yamori-actions' },
            state?.error ? action('Try again', 'connectionsRefresh') : !state ? action('Yamori settings', 'agentsToggle') : undefined)],
        state?.name ? h('div', { class: 'bn-yamori-actions' }, action('All step notes', 'connectionsOpen', state.anchor ? { key: state.anchor } : {})) : undefined));
    placeNote();
    notePin.scrollTop = scroll || 0;
    if (focus) notePin.focus?.({ preventScroll: true });
    else if (reading === 'bn-yamori-walkthrough' || reading === 'bn-yamori-evidence-heading' || reading === 'bn-yamori-context-heading')
      notePin.querySelector?.('#' + reading)?.focus?.({ preventScroll: true });
    if (visit && edge) geckoVisit(notePin);
    if (state) requestNoteRefs(state, edge);
  }

  function syncYamori() {
    const node = ui.path.at(-1), scope = noteScope();
    if (scope !== lastNoteScope) {
      lastNoteScope = scope;
      stopGeckoVisit();
      if (ui.yamoriHint) { ui.yamoriHint = false; paintConnections(); }
    }
    const hidden = !!(ui.list || ui.health || ui.planView);
    noteLayer.hidden = hidden;
    if (hidden) { stopGeckoVisit(); return; }
    if (node?.position !== undefined && isLeaf(node)) {
      if (!noteState()) {
        ui.yamoriHint = false;
        startConnections();
      }
    } else if (ui.connections && ui.connections.scope !== noteScope()) {
      ui.connections = undefined;
      ui.yamoriHint = false;
      paintConnections();
    }
    placeNote();
  }


  function askValueFlow(flow, lane, fields = {}) {
    const node = ui.path.at(-1), req = ++seq;
    flow.pending[lane] = req;
    send('map/valueFlow', { req, part: node.part, stage: node.stage, position: node.position, ...fields });
  }

  function paintValueFlow(focus) {
    const pane = ui.sheet?.querySelector?.('#bn-step-value');
    const flow = scopedValueFlow();
    if (!pane || !flow) return;
    const previous = pane.querySelector?.('.bn-value-list')?.scrollTop || 0;
    pane.replaceChildren(valueFlowEl(flow));
    filterValues(pane.querySelector?.('.bn-value-search'));
    if (previous && pane.querySelector?.('.bn-value-list')) pane.querySelector('.bn-value-list').scrollTop = previous;
    if (pane.hidden) return;
    const target = focus === 'trace' ? '.bn-value-node' : focus === 'source' ? '.bn-value-source h3' : focus;
    const element = target && pane.querySelector?.(target);
    if (focus === 'source') {
      element?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      const excerpt = pane.querySelector?.('.bn-value-source')?.querySelector?.('.bn-source-code');
      const match = excerpt?.querySelector?.('.is-match');
      if (match) {
        const row = match.getBoundingClientRect();
        excerpt.scrollTop += Math.max(0, row.top - excerpt.getBoundingClientRect().top - 2 * row.height);
      }
    }
    element?.focus?.({ preventScroll: true });
  }

  function loadValueList(node, start, end) {
    const returnTab = scopedValueFlow()?.returnTab || 'behavior';
    const flow = ui.valueFlow = { scope: logicKey(node), pending: {}, trail: [], search: '', start, end, returnTab };
    askValueFlow(flow, 'list', { start, end });
    return flow;
  }

  function startValueFlow(anchor) {
    const node = ui.path.at(-1);
    if (!isLeaf(node)) return;
    loadValueList(node, Number(anchor.dataset.start) || undefined, Number(anchor.dataset.end) || undefined);
    showLogicTab('value', true);
  }

  function pickValue(button) {
    const flow = scopedValueFlow(), { target, name, crumb } = button.dataset;
    if (!flow || !target) return;
    if (crumb !== undefined) flow.trail = flow.trail.slice(0, Number(crumb) + 1);
    else if (flow.trail.at(-1)?.target !== target) flow.trail.push({ target, name });
    flow.trace = undefined;
    flow.error = undefined;
    flow.evidence = undefined;
    delete flow.pending.source;
    askValueFlow(flow, 'trace', { target });
    paintValueFlow();
  }

  function showValueEvidence({ id, side, full: mode }) {
    const flow = scopedValueFlow();
    const edges = side === 'origin' ? flow?.trace?.origins : flow?.trace?.uses;
    const edge = edges?.find(item => item.evidence === id);
    if (!edge) return;
    const full = mode === 'yes';
    flow.evidence = { id, side, edge, full };
    askValueFlow(flow, 'source', { evidence: id, ...(full ? { full: true } : {}) });
    paintValueFlow('source');
  }

  function closeValueEvidence() {
    const flow = scopedValueFlow(), detail = flow?.evidence;
    if (!detail) return;
    flow.evidence = undefined;
    delete flow.pending.source;
    paintValueFlow();
    const card = [...(ui.sheet?.querySelectorAll?.('.bn-value-edge-main') || [])].find(button =>
      button.dataset.id === detail.id && button.dataset.side === detail.side);
    card?.focus?.();
  }

  function filterValues(input) {
    const flow = scopedValueFlow();
    if (!input || !flow) return;
    flow.search = input.value || '';
    const terms = flow.search.trim().toLowerCase().split(/\s+/);
    let matches = 0;
    for (const option of input.parentNode.querySelectorAll?.('.bn-value-option') || []) {
      option.hidden = !terms.every(term => option.dataset.name.toLowerCase().includes(term));
      if (!option.hidden) matches++;
    }
    const empty = input.parentNode.querySelector?.('.bn-value-empty');
    if (empty) empty.hidden = matches > 0 || !flow.candidates?.length;
  }

  function valueFlowEl(flow) {
    const choice = flow.trail.at(-1)?.target;
    const act = (label, bins, data = {}, attrs = {}) => h('button', { type: 'button', class: 'bn-link', data: { bins, ...data }, ...attrs }, label);
    const picker = h('div', { class: 'bn-value-picker' },
      h('label', { for: 'bn-value-search' }, 'Find a value'),
      h('input', { id: 'bn-value-search', class: 'bn-value-search', type: 'search', data: { valueSearch: '1' }, value: flow.search, placeholder: 'Find a field or variable' }),
      flow.start ? h('div', { class: 'bn-value-trail' },
        h('span', { class: 'bn-muted' }, flow.end && flow.end !== flow.start ? 'Lines ' + flow.start + '–' + flow.end : 'Line ' + flow.start),
        act('Show all values', 'valueStart')) : undefined,
      h('div', { class: 'bn-value-list', 'aria-label': 'Values in this step' }, (flow.candidates || []).map(item => h('button', {
        type: 'button', class: 'bn-btn bn-value-option', 'aria-pressed': String(choice === item.target),
        data: { bins: 'valuePick', target: item.target, name: item.name }, title: item.kind + ' · line ' + item.line,
      }, h('code', {}, item.name), h('small', {}, item.line)))),
      h('p', { class: 'bn-value-empty bn-muted', hidden: true }, 'No matching values.'));
    const trail = flow.trail.length > 1 ? h('nav', { class: 'bn-value-trail', 'aria-label': 'Values followed' }, flow.trail.flatMap((value, index) => [
      index ? h('span', { 'aria-hidden': 'true' }, '›') : undefined,
      index === flow.trail.length - 1 ? h('span', { 'aria-current': 'location' }, value.name)
        : act(value.name, 'valuePick', { ...value, crumb: index }),
    ])) : undefined;
    const detail = flow.evidence;
    const lane = (label, side, edges) => h('section', { class: 'bn-value-lane', 'aria-label': label }, h('h3', {}, label),
      edges.length ? edges.map(edge => {
        const selected = detail?.id === edge.evidence && detail.side === side;
        const location = range(edge.site.file, edge.site.line, edge.site.end);
        return h('div', { class: 'bn-value-edge' + (edge.depth ? ' indirect' : '') + (selected ? ' selected' : '') },
          h('button', { type: 'button', class: 'bn-value-edge-main', data: { bins: 'valueEvidence', id: edge.evidence, side },
            'aria-label': 'Show source for ' + edge.title, 'aria-pressed': String(selected),
            'aria-description': [edge.condition, edge.boundary, location].filter(Boolean).join('. ') },
          h('strong', {}, edge.title), edge.condition ? h('small', {}, edge.condition) : undefined,
          edge.depth ? h('small', {}, 'Through another value') : undefined,
          edge.boundary ? h('small', {}, edge.boundary) : undefined,
          h('span', { class: 'bn-value-edge-cite' }, location)),
          edge.follow ? act('Follow ' + edge.follow.name, 'valuePick', edge.follow, { class: 'bn-link bn-value-edge-follow' }) : undefined);
      }) : h('p', { class: 'bn-logic-caption' }, 'No link found in this function.'));
    const trace = flow.trace;
    const graph = trace ? h('div', { class: 'bn-value-graph' },
      lane('Comes from', 'origin', trace.origins),
      h('div', { class: 'bn-value-node', tabindex: '-1' }, h('code', {}, trace.name), h('small', {}, trace.kind)),
      lane('Goes to', 'use', trace.uses)) : undefined;
    const source = detail?.source;
    const evidence = detail ? h('aside', { class: 'bn-value-source' + (detail.full ? ' expanded' : ''), 'aria-label': 'Evidence source' },
      h('div', { class: 'bn-value-source-meta' },
        h('h3', { tabindex: '-1' }, detail.edge.title),
        h('div', { class: 'bn-actions' },
          source ? act(detail.full ? 'Show excerpt' : 'Expand source', 'valueEvidence', { id: detail.id, side: detail.side, full: detail.full ? 'no' : 'yes' }) : undefined,
          act('Close', 'valueEvidenceClose'))),
      detail.edge.condition ? h('p', { class: 'bn-value-source-context' }, detail.edge.condition) : undefined,
      h('span', { class: 'bn-source-location', title: detail.edge.site.file }, range(detail.edge.site.file, detail.edge.site.line, detail.edge.site.end)),
      source ? sourceExcerpt({ ...source, exact: true }) : h('p', { role: 'status' }, detail.error || 'Loading source…'),
      detail.changed ? act('Reload values', 'valueStart', { start: flow.start, end: flow.end }) : undefined) : undefined;
    return h('div', { class: 'bn-value-work' }, picker,
      h('div', { class: 'bn-value-inner' }, trail,
        flow.error ? h('div', { role: 'status' }, h('p', { class: 'bn-logic-caption' }, flow.error),
          act('Reload values', 'valueStart', { start: flow.start, end: flow.end })) : undefined,
        graph ? [flow.trail.length === 1 ? act('Ask Yamori about ' + trace.name, 'connectionsOpen', { name: trace.name }) : undefined,
          h('div', { class: 'bn-value-result' + (evidence ? ' with-source' : '') }, graph, evidence)]
          : !flow.error ? h('p', { class: 'bn-logic-caption', role: 'status' }, flow.pending.list ? 'Finding values in this step…'
            : flow.pending.trace ? 'Following the source links…' : flow.candidates?.length ? 'Pick a value to see where it comes from and where it goes.'
              : 'Yamori found no traceable values in this step.') : undefined));
  }

  // --- logic at its lines (map/logicFor, read from the code, no AI): AI calls, ML models, rules
  // and calls into functions that hold more, marked where they happen. Each mark goes on the
  // pseudocode line whose source lines hold it most closely; it opens what it is.
  const RULE_WORDS = { choice: 'decides', table: 'table', limit: 'limit', check: 'check', retry: 'retry', parallel: 'at once' };
  const RULE_TITLES = { choice: 'A choice: which way it goes', table: 'A lookup table: which value it picks', limit: 'A limit or threshold', check: 'A check that stops or rejects', retry: 'Tries again', parallel: 'Runs several at the same time' };
  function placeMarks(logic, sections) {
    const spots = [];
    for (const [sectionIndex, section] of (sections || []).entries()) for (const item of Array.isArray(section.lineMap) ? section.lineMap : []) {
      const at = item.pseudocodeLine ?? item[0], from = item.startLine ?? item[1], to = item.endLine ?? item[2] ?? from;
      if (from) spots.push({ key: sectionIndex + ':' + at, from, to: to || from });
    }
    const placed = new Map(), loose = [];
    for (const mark of logic?.marks || []) {
      const spot = spots.filter(one => one.from <= mark.line && one.to >= mark.line).sort((a, b) => a.to - a.from - (b.to - b.from))[0];
      if (spot) (placed.get(spot.key) ?? placed.set(spot.key, []).get(spot.key)).push(mark);
      else loose.push(mark);
    }
    return { placed, loose };
  }
  const callWords = counts => [counts.ai ? 'asks ' + (counts.models?.[0] || 'AI') + (counts.ai > 1 ? ' (+' + (counts.ai - 1) + ')' : '') : '', counts.ml ? plural(counts.ml, 'ML model') : '', counts.rules ? plural(counts.rules, 'rule') : ''].filter(Boolean).join(', ');
  const ruleKey = (scope, mark) => scope + '|' + mark.line + '|' + mark.rule;
  // In a list (compact) the words beside it say the model and the counts; on a line, the mark does.
  function markPill(mark, scope, { fixed = false, compact = false } = {}) {
    if (mark.kind === 'ai') return h('button', { type: 'button', class: 'bn-lg-pill ai', data: { bins: 'logicAi', id: mark.id }, title: mark.text + ': see what it is told' }, 'AI', mark.models?.[0] && !compact ? h('span', { class: 'bn-lg-model' }, mark.models[0]) : undefined);
    if (mark.kind === 'ml') return h('button', { type: 'button', class: 'bn-lg-pill ml', data: { bins: 'logicMl', id: mark.id }, title: mark.text + ': see the model' }, 'ML');
    if (mark.kind === 'rule') {
      const word = RULE_WORDS[mark.rule] || 'rule', title = (RULE_TITLES[mark.rule] || 'A rule') + ': ' + mark.text;
      if (fixed) return h('span', { class: 'bn-lg-pill rule', title }, word);
      const open = !!ui.ruleOpen?.has(ruleKey(scope, mark));
      return h('button', { type: 'button', class: 'bn-lg-pill rule', data: { bins: 'logicRule', at: ruleKey(scope, mark) }, 'aria-expanded': String(open), title }, word);
    }
    return h('button', { type: 'button', class: 'bn-lg-pill call' + (mark.counts?.ai ? ' to-ai' : mark.counts?.ml ? ' to-ml' : ''), data: { bins: 'logicCall', name: mark.symbol, key: mark.key || '' }, title: mark.symbol + ' ' + callWords(mark.counts || {}) + ': see how it works' },
      '→ ' + (mark.counts?.ai ? 'AI' : mark.counts?.ml ? 'ML' : compact ? 'rules' : plural(mark.counts?.rules || 0, 'rule')));
  }
  // A rule in words: what it decides on, and each case.
  function ruleWords(mark) {
    const head = mark.cases?.length && mark.text.includes(': ') ? mark.text.slice(0, mark.text.indexOf(': ')) : mark.text;
    return [h('span', { class: 'bn-lg-text' }, head), mark.cases?.length ? h('ul', { class: 'bn-lg-cases' }, mark.cases.map(one => h('li', {}, h('span', { class: 'bn-lg-when' }, one.when), h('span', { 'aria-hidden': 'true' }, ' → '), h('b', {}, one.outcome)))) : undefined];
  }
  function ruleBox(mark, file) {
    return h('div', { class: 'bn-lg-rule-box', role: 'note' }, markPill(mark, '', { fixed: true }), ...ruleWords(mark),
      jumpButton(file, mark.line, mark.end, 'Line ' + mark.line + (mark.end && mark.end !== mark.line ? '–' + mark.end : ''), { class: 'bn-link bn-file', title: 'Open in the editor' }));
  }
  // Everything a function holds, in the order of its lines: the Rules tab and the Explain pane.
  function logicListEl(file, logic, scope, { heading = 'In the code', reading = !!data.logic, from } = {}) {
    if (!logic) return reading ? h('p', { class: 'bn-muted bn-lg-reading', role: 'status' }, 'Reading its logic…') : undefined;
    if (!logic.marks?.length) return undefined;
    const counts = { ai: 0, ml: 0, rule: 0, call: 0 };
    for (const mark of logic.marks) counts[mark.kind]++;
    const sum = [counts.ai ? plural(counts.ai, 'AI call') : '', counts.ml ? plural(counts.ml, 'ML model') : '', counts.rule ? plural(counts.rule, 'rule') : '', counts.call ? plural(counts.call, 'call') + ' into more' : ''].filter(Boolean).join(' · ');
    return h('section', { class: 'bn-logic-section bn-lg-found' },
      h('h3', {}, heading, h('span', { class: 'bn-lg-sum' }, sum),
        from && logic.key ? h('button', { type: 'button', class: 'bn-btn sm bn-pr-open', data: { bins: 'processOpen', key: logic.key }, title: 'Everything it does in the order it runs, as a picture: prompts, AI calls, rules, files' }, flowIcon('start', 12), 'See how it works') : undefined),
      h('ul', { class: 'bn-lg-list' }, logic.marks.map(mark => h('li', { class: 'bn-lg-row k-' + mark.kind },
        markPill(mark, scope, { fixed: true, compact: true }),
        h('div', { class: 'bn-lg-body' }, mark.kind === 'rule' ? ruleWords(mark) : h('span', { class: 'bn-lg-text' }, mark.kind === 'call' ? [h('code', {}, mark.symbol), ' ', callWords(mark.counts || {})] : mark.text)),
        jumpButton(file, mark.line, mark.end, String(mark.line), { class: 'bn-link bn-lg-line', title: 'Open line ' + mark.line + ' in the editor' })))),
      h('p', { class: 'bn-logic-caption' }, 'Read from the code, no AI. Choices, lookup tables, limits, checks, retries and runs at the same time count as rules.'));
  }
  // --- where it sits: what starts it → the steps down to it → its caller → it → where its result goes ---
  // Read from the calls (map/where, no model), shown at once above the pseudocode; every box opens
  // that function: its box on the map when it is a step, else how it works.
  function whereEl(node) {
    const key = logicKey(node), got = (ui.where ||= new Map()).get(key);
    if (!got) {
      const req = ++seq;
      ui.where.set(key, { req });
      (ui.whereReqs ||= new Map()).set(req, key);
      send('map/where', { req, part: node.part, stage: node.stage, position: node.position });
    }
    const where = got?.where;
    if (!where || (!where.paths.length && !where.callers.length)) return undefined;
    const open = ui.whereOpen === key, way = where.paths[0] || [], caller = where.callers[0];
    const box = (item, extra = '') => h('button', { type: 'button', class: 'bn-where-node' + extra, data: { bins: 'whereGo', file: item.file, symbol: item.symbol, line: item.line }, title: [item.symbol, item.does].filter(Boolean).join(' · ') + ' · open it' },
      h('code', {}, item.symbol), item.does ? h('span', { class: 'bn-where-does' }, clipText(item.does, 54)) : undefined);
    const arrow = () => h('span', { class: 'bn-where-arrow', 'aria-hidden': 'true' }, '→');
    const starts = where.entries.filter(entry => entry.key === way[0]?.key), others = where.entries.length - starts.length;
    const between = way.slice(1, caller && way.at(-1)?.key === caller.key ? -1 : undefined);
    const flow = [];
    if (starts.length) flow.push(h('span', { class: 'bn-where-starts' }, starts.map(entry => h('span', { class: 'bn-lane-from', title: 'It starts here: the ' + entry.kind + ' ' + entry.name }, (entry.kind === 'route' ? '' : entry.kind + ' ') + entry.name)),
      others > 0 ? h('button', { type: 'button', class: 'bn-link bn-where-more', data: { bins: 'whereMore' }, 'aria-expanded': String(open), title: 'Other ways to it' }, '+' + others) : undefined), arrow());
    if (between.length) {
      if (open) for (const item of between) flow.push(box(item), arrow());
      else flow.push(h('button', { type: 'button', class: 'bn-where-gap', data: { bins: 'whereMore' }, 'aria-expanded': 'false', title: between.map(item => item.symbol).join(' → ') }, '⋯ ' + plural(between.length, 'step')), arrow());
    }
    if (caller) flow.push(box(caller), arrow());
    flow.push(h('span', { class: 'bn-where-node here', 'aria-current': 'true' }, h('code', {}, node.symbol || node.title), node.what ? h('span', { class: 'bn-where-does' }, clipText(node.what, 54)) : undefined));
    const fed = where.callers.find(one => one.feeds);
    flow.push(arrow(), fed
      ? h('button', { type: 'button', class: 'bn-where-node feeds', data: { bins: 'whereGo', file: fed.file, symbol: fed.symbol, line: fed.line }, title: 'Its result becomes part of what ' + fed.symbol + ' sends to an AI model (line ' + fed.at + ')' },
        h('span', { class: 'bn-where-ai' }, flowIcon('ai', 12), fed.feeds.models[0] || 'AI model'), h('span', { class: 'bn-where-does' }, 'gets it in what ' + fed.symbol + ' sends'))
      : h('span', { class: 'bn-where-node back' }, h('span', { class: 'bn-where-does' }, caller ? 'back to ' + caller.symbol + ', line ' + caller.at : 'back to its caller')));
    const strip = h('section', { class: 'bn-where', 'aria-label': 'Where ' + (node.symbol || node.title) + ' sits in the program' },
      h('div', { class: 'bn-where-head' }, h('span', { class: 'bn-where-title' }, 'Where it sits'),
        where.paths.length > 1 || between.length ? h('button', { type: 'button', class: 'bn-link bn-where-toggle', data: { bins: 'whereMore' }, 'aria-expanded': String(open) }, open ? 'Fewer' : 'Every way to it') : undefined),
      h('div', { class: 'bn-where-flow' }, flow));
    if (open && where.paths.length > 1) strip.append(h('ul', { class: 'bn-where-ways' }, where.paths.slice(1).map(path => h('li', {},
      ...where.entries.filter(entry => entry.key === path[0]?.key).map(entry => h('span', { class: 'bn-lane-from' }, (entry.kind === 'route' ? '' : entry.kind + ' ') + entry.name)),
      ...path.slice(1).flatMap(item => [arrow(), box(item)]), arrow(), h('span', { class: 'bn-where-node here' }, h('code', {}, node.symbol || node.title))))));
    if (where.callers.length > 1) strip.append(h('p', { class: 'bn-where-also' }, 'Also called by ', where.callers.slice(1).flatMap((one, index) => [index ? ', ' : '', h('button', { type: 'button', class: 'bn-link', data: { bins: 'whereGo', file: one.file, symbol: one.symbol, line: one.line } }, one.symbol)])));
    return strip;
  }
  // The map's step for a function, when it is one.
  function stepOfFunction(file, symbol) {
    for (const [part, payload] of Object.entries(data.steps || {})) for (const [stage, rows] of Object.entries(payload?.stages || {})) {
      if (rows.some(one => payload.files[one.f] === file && one.symbol === symbol && !one.parent)) return { part, stage };
    }
    return undefined;
  }
  // A function opened from where something sits: its box on the map (remembering the way back), else how
  // it works beside the map, which keeps the place.
  function goToFunction(file, symbol, line) {
    const step = stepOfFunction(file, symbol), here = ui.path.at(-1);
    if (!step) { openProcess({ file, symbol, line: Number(line) || undefined }); return; }
    (ui.backStack ||= []).push({ keys: ui.path.map(node => node.key), label: here?.symbol || here?.title || 'where you were' });
    if (ui.backStack.length > 12) ui.backStack.shift();
    void goPath(['job:' + step.part, 'stage:' + step.stage, 'step:' + file + '#' + symbol]);
  }

  // --- plain pseudocode: a few lines in plain words (IF / OTHERWISE / RETURN …), only what changes
  // the outcome; a line opens its code under it. Asked of the map's quick model once per version of
  // the code (map/plain); the step-by-step walkthrough is beside its code in the other view.
  function plainEl(node, payload) {
    const key = logicKey(node), got = (ui.plain ||= new Map()).get(key);
    if (!got && payload && !payload.missing) {
      const req = ++seq;
      ui.plain.set(key, { status: 'asking', req, phase: 'context', lines: [], since: Date.now() });
      (ui.plainReqs ||= new Map()).set(req, key);
      send('map/plain', { req, part: node.part, stage: node.stage, position: node.position });
    }
    const state = ui.plain.get(key) || { status: 'asking', phase: 'context', lines: [], since: Date.now() };
    const wrap = h('section', { class: 'bn-plainpc' + (state.status === 'asking' ? ' writing' : ''), 'aria-label': 'What ' + (node.symbol || node.title) + ' does, in plain words', 'aria-busy': String(state.status === 'asking') });
    if (payload?.missing) return wrap.append(h('p', { class: 'bn-muted' }, 'This step is not in the map any more.')), wrap;
    if (state.status === 'asking') {
      // While it is written: where it is, how long it has taken, the lines written so far coming in,
      // and the shape of the rest still to come.
      const words = PLAIN_PHASE[state.phase] || PLAIN_PHASE.context;
      wrap.append(h('div', { class: 'bn-plainpc-status', role: 'status' }, h('span', { class: 'bn-plainpc-pulse', 'aria-hidden': 'true' }),
        h('span', {}, words + (state.phase === 'write' && state.lines.length ? ' · ' + plural(state.lines.length, 'line') : '') + '…'),
        h('span', { class: 'bn-plainpc-elapsed', data: { since: state.since } }, elapsedWords(state.since))));
      plainLines(wrap, key, state.lines, undefined, node, true);
      PLAIN_SKELETON.slice(0, Math.max(2, PLAIN_SKELETON.length - state.lines.length)).forEach(([width, depth], index) => {
        const bar = h('div', { class: 'bn-plainpc-skel', 'aria-hidden': 'true' });
        bar.style.width = width + '%';
        bar.style.marginLeft = (36 + depth * 22) + 'px';
        bar.style.animationDelay = (index * 120) + 'ms';
        wrap.append(bar);
      });
      tickElapsed();
      return wrap;
    }
    if (state.status !== 'written') {
      wrap.append(h('p', { class: 'bn-muted' }, state.status === 'untrusted' ? 'Trust this folder to have it written in plain words.' : 'No plain version: your AI CLI did not answer.'),
        h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'pseudoView', view: 'detailed' } }, 'Read the detailed one'));
      return wrap;
    }
    plainLines(wrap, key, state.lines, state.code, node, false);
    wrap.append(h('p', { class: 'bn-logic-caption' + (ui.plainSeen?.get(key + ':done') || reducedMotion() ? '' : ' in') }, h('span', { class: 'bn-tag bn-flow-tag' }, 'written by AI'), ' Only what changes the outcome. Click a line for its code.'));
    ui.plainSeen.set(key + ':done', true);
    return wrap;
  }
  const PLAIN_PHASE = { context: 'Reading who calls it and with what', ask: 'Asking your AI CLI', think: 'Thinking it through', write: 'Writing it in plain words' };
  // The shape of pseudocode still to come: widths (%) and indents.
  const PLAIN_SKELETON = [[58, 0], [44, 1], [66, 1], [38, 0], [52, 1], [70, 0]];
  const elapsedWords = since => Math.max(0, Math.round((Date.now() - since) / 1000)) + ' s';
  // One clock for every "… 12 s" on screen, stopped when none is left.
  function tickElapsed() {
    if (ui.plainTick) return;
    ui.plainTick = setInterval(() => {
      const shown = el.querySelectorAll?.('.bn-plainpc-elapsed') || [];
      if (!shown.length) { clearInterval(ui.plainTick); ui.plainTick = undefined; return; }
      for (const node of shown) node.textContent = elapsedWords(Number(node.dataset.since));
    }, 1000);
    ui.plainTick.unref?.();
  }
  // The lines: numbers in one column, words stepping in under their IF; the ones not shown before come
  // in one after another (the last one written carries the caret while more are coming).
  function plainLines(wrap, key, lines, code, node, writing) {
    const seen = (ui.plainSeen ||= new Map()).get(key) || 0, motion = !reducedMotion();
    lines.forEach((line, index) => {
      const open = !writing && ui.plainOpen === key + ':' + index;
      const row = h('div', { class: 'bn-pline bn-plainpc-line' + (open ? ' open' : '') + (index >= seen && motion ? ' in' : '') + (writing && index === lines.length - 1 ? ' last' : ''),
        ...(writing ? {} : { data: { bins: 'plainLine', at: index }, role: 'button', tabindex: '0', 'aria-expanded': String(open), title: (open ? 'Hide' : 'Show') + ' its code · line' + (line.from === line.to ? ' ' + line.from : 's ' + line.from + '–' + line.to) }) },
        h('span', { class: 'bn-num', 'aria-hidden': 'true' }, String(index + 1)));
      rich(row, line.text);
      const words = row.querySelector?.('.bn-code');
      if (words) words.style.paddingLeft = (line.depth * 22) + 'px';
      if (index >= seen && motion) row.style.animationDelay = ((index - seen) * 70) + 'ms';
      wrap.append(row);
      if (open) wrap.append(codePeek(node, code, line.from, line.to, line.depth));
    });
    ui.plainSeen.set(key, Math.max(seen, lines.length));
  }
  // Code lines without the indentation they share, so a few lines read on their own.
  const dedent = rows => {
    const indent = Math.min(...rows.filter(row => row.text.trim()).map(row => /^\s*/.exec(row.text)[0].length), 80);
    return rows.map(row => ({ ...row, text: row.text.slice(Number.isFinite(indent) ? indent : 0) }));
  };
  function codePeek(node, code, from, to, depth = 0) {
    if (!code?.lines) return undefined;
    const rows = dedent(code.lines.map((text, at) => ({ number: code.start + at, text })).filter(row => row.number >= from && row.number <= to).slice(0, 14));
    const tokens = sourceTokens(rows.map(row => row.text), code.language);
    const peek = h('div', { class: 'bn-peek', role: 'region', 'aria-label': 'Code of lines ' + from + '–' + to },
      rows.map((row, index) => h('div', { class: 'bn-source-row' }, h('span', { class: 'bn-source-gutter', 'aria-hidden': 'true' }, row.number),
        h('code', {}, tokens[index].map(token => token.kind ? h('span', { class: 'bn-t-' + token.kind }, token.text) : textNode(token.text))))),
      jumpButton(node.file, from, to, 'Open in editor', { class: 'bn-link bn-peek-open', title: 'Open lines ' + from + '–' + to + ' in the editor' }));
    peek.style.marginLeft = (36 + depth * 22) + 'px';
    return peek;
  }
  // The detailed walkthrough's code column: the block's code, asked for once (map/source full), with
  // each step's first line numbered; pointing at or choosing a step lights its lines.
  function walkCode(node, sectionIndex, section, steps) {
    const key = logicKey(node) + '|' + sectionIndex + '|' + section.startLine + '-' + section.endLine, got = (ui.code ||= new Map()).get(key);
    if (!got) {
      const req = ++seq;
      ui.code.set(key, { req });
      (ui.codeReqs ||= new Map()).set(req, key);
      send('map/source', { req, part: node.part, stage: node.stage, position: node.position, section: sectionIndex, pseudocodeLine: 1, sectionStart: section.startLine, sectionEnd: section.endLine, full: true });
    }
    if (!got?.lines?.length) return undefined;
    const rows = dedent(got.lines), tokens = sourceTokens(rows.map(row => row.text), got.language);
    const first = new Map();
    for (const step of steps) if (!first.has(step.from)) first.set(step.from, step.n);
    return h('div', { class: 'bn-walk-code', role: 'region', 'aria-label': 'Code of ' + section.title, data: { wheel: 'own' } },
      rows.map((row, index) => h('div', { class: 'bn-walk-line', data: { line: row.number } },
        h('span', { class: 'bn-walk-step', 'aria-hidden': 'true' }, first.has(row.number) ? String(first.get(row.number)) : ''),
        h('span', { class: 'bn-source-gutter', 'aria-hidden': 'true' }, row.number),
        h('code', {}, tokens[index].map(token => token.kind ? h('span', { class: 'bn-t-' + token.kind }, token.text) : textNode(token.text))))));
  }
  // A step pointed at or chosen: its lines light up in the code column beside it, in view.
  function lightWalk(row, pin) {
    const code = row?.closest?.('.bn-walk')?.querySelector?.('.bn-walk-code');
    // Hidden on a narrow panel: a click shows the source in the side pane instead.
    if (!code || code.offsetParent === null) return false;
    const from = Number(row.dataset.pcfrom), to = Number(row.dataset.pcto || from);
    let top;
    for (const line of code.querySelectorAll('.bn-walk-line')) {
      const n = Number(line.dataset.line), on = n >= from && n <= to;
      line.classList.toggle('lit', on);
      if (pin) line.classList.toggle('pinned', on);
      if (on && top === undefined) top = line.offsetTop;
    }
    if (top !== undefined && code.scrollTo) code.scrollTo({ top: Math.max(0, top - 24), behavior: reducedMotion() ? 'auto' : 'smooth' });
    for (const other of row.closest('.bn-walk').querySelectorAll('[data-pcfrom]')) other.classList.toggle('lit', other === row);
    return true;
  }
  function sheetEl(frame) {
    const node = frame.node, payload = data.step[stepKey(node)];
    const stageName = stagesOf(node.part).find(item => item.stage === node.stage)?.title || '';
    const scope = logicKey(node), savedTab = ui.logicTabs?.get(scope);
    const logicHere = wantLogicFor(node.file, payload?.symbol || node.symbol, node.lines?.[0]);
    const flow = ui.valueFlow?.scope === scope ? ui.valueFlow : undefined;
    const activeTab = savedTab && (savedTab !== 'value' || flow) ? savedTab : 'behavior';
    const head = h('div', { class: 'bn-sheet-head', data: { drag: 'sheet' } },
      h('div', { class: 'bn-logic-heading' }, h('h2', { class: 'bn-sheet-title' }, logicLabel(payload?.symbol || node.symbol || node.title)),
        data.logic?.steps?.[node.file + '#' + (payload?.symbol || node.symbol)] ? h('button', { type: 'button', class: 'bn-btn bn-pr-sheet', data: { bins: 'processOpen', file: node.file, symbol: payload?.symbol || node.symbol, line: node.lines?.[0] || '' },
          title: 'Everything this step does in the order it runs, as a picture: prompts, AI calls, rules, files' }, flowIcon('start', 14), 'See how it works') : undefined,
        h('button', { type: 'button', class: 'bn-btn primary', data: { bins: 'logicRequest' }, disabled: !payload || !!payload.missing || !!payload.error }, 'Request a change')),
      binsWorktrees?.says(node) || node.what || payload?.what ? h('p', { class: 'bn-logic-purpose' }, binsWorktrees?.says(node) || node.what || payload.what) : undefined, binsWorktrees?.changed(node),
      h('div', { class: 'bn-meta' }, jumpButton(node.file, payload?.range?.[0] || node.lines?.[0], payload?.range?.[1] || node.lines?.[1], range(node.file, payload?.range?.[0] || node.lines?.[0], payload?.range?.[1] || node.lines?.[1]), { class: 'bn-file bn-chipbtn', title: 'Peek at the source (the editor keeps focus)' }),
        h('span', { 'aria-hidden': 'true' }, '·'), h('span', {}, stageName), payload?.kind && payload.kind !== 'function' ? [h('span', { 'aria-hidden': 'true' }, '·'), h('span', {}, payload.kind + (payload.owner ? ' of ' + payload.owner : ''))] : undefined,
        node.title !== node.what ? [h('span', { 'aria-hidden': 'true' }, '·'), h('span', { class: 'bn-file' }, node.title)] : undefined),
      data.parts?.canRemember ? h('button', { type: 'button', class: 'bn-link bn-learning-mark', data: { bins: 'learningMark' },
        'aria-pressed': String(understoodHere(trailPlace())), title: 'Save or remove your understanding of this step in Your learning trail' },
        understoodHere(trailPlace()) ? 'Marked understood' : 'I understand this') : undefined,
      describeTools(node, frame.item || node));
    const doc_ = h('div', { id: 'bn-step-pseudocode', class: 'bn-logic-content bn-doc', hidden: activeTab !== 'pseudocode', data: { wheel: 'own' }, tabindex: '0', 'aria-label': 'Pseudocode of ' + node.title });
    const changes = h('div', { id: 'bn-step-changes', class: 'bn-logic-content', hidden: activeTab !== 'changes', data: { wheel: 'own' }, tabindex: '0', 'aria-label': 'Changes to ' + node.title });
    const requestPanel = logicRequestEl(node);
    changes.append(requestPanel || h('button', { type: 'button', class: 'bn-btn primary', data: { bins: 'logicRequest' }, disabled: !payload || !!payload.missing || !!payload.error }, 'Request a change'));
    const planHere = ui.planned.get(node.key) || ui.planned.get('step:' + node.file + '#' + node.title) || [];
    if (planHere.length) changes.append(h('div', { class: 'bn-plan-in-file' }, h('div', { class: 'bn-kicker bn-plan-head' }, 'Planned here · ' + planHere.length), planHere.map(planStepEl)));
    if (!requestPanel && !planHere.length) changes.append(h('p', { class: 'bn-logic-caption' }, 'No mapped changes for this step.'));
    const describeId = describeKey(node.file, payload?.symbol || node.title);
    const writing = describing.has(describeId) ? describeId : (describing.has(node.file) ? node.file : undefined);
    // Two ways to read it: in short (only what it decides and does, for anyone), or step by step
    // with each step beside the code it comes from.
    const detailed = ui.pseudoView === 'detailed';
    const sits = whereEl(node);
    if (sits) doc_.append(sits);
    doc_.append(h('div', { class: 'bn-pv-switch', role: 'group', 'aria-label': 'How to read it' },
      [['plain', 'Plain'], ['detailed', 'Detailed, with code']].map(([view, label]) => h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'pseudoView', view }, 'aria-pressed': String(view === (detailed ? 'detailed' : 'plain')) }, label))));
    if (!detailed) doc_.append(plainEl(node, payload));
    else doc_.append(h('h3', { class: 'bn-walkthrough-title' }, 'Execution walkthrough'));
    if (!detailed) { /* in short, above */ }
    else if (!payload) doc_.append(h('p', { class: 'bn-muted' }, 'Loading…'));
    else if (payload.missing) doc_.append(h('p', { class: 'bn-muted' }, 'This step is not in the map any more.'));
    else if (!payload.sections?.length && writing) doc_.append(describingEl(writing));
    else if (!payload.sections?.length) {
      doc_.append(h('p', { class: 'bn-muted' }, payload.outdated ? 'The pseudocode for this file is older than the code, so it is not shown. ' : 'No pseudocode for this step yet.'),
        h('button', { type: 'button', class: 'bn-btn primary', data: { bins: 'describe' }, title: 'Generate pseudocode for this function' }, payload.outdated ? 'Describe again' : 'Describe'));
    } else {
      if (writing) doc_.append(describingEl(writing, { replacing: true }));
      else if (!payload.current) doc_.append(h('p', { class: 'bn-notice' }, 'Out of date: the code changed since this pseudocode was written. ', h('button', { type: 'button', class: 'bn-link', data: { bins: 'describe' } }, 'Describe again')));
      // Just written (Describe): the lines come in one after another.
      const reveal = ui.reveal === node.file && !reducedMotion();
      let order = 0, referenceOrder = 0;
      const referenceNames = new Set(payload.references || []);
      const mention = (name, called) => {
        if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(name)) return undefined;
        if (!called && !referenceNames.has(name) && !(name.includes('.') && referenceNames.has(name.split('.').at(-1)))) return undefined;
        // A function with logic behind it says so: a dot for each kind (AI, ML, rules).
        const behind = logicHere?.names?.[name] || logicHere?.names?.[name.split('.').at(-1)];
        const words = behind ? callWords(behind.counts) : '';
        return h('button', { type: 'button', class: 'bn-reference-name' + (behind ? ' has-logic' : ''), title: 'Explain ' + name + (words ? ' · ' + words : ''), 'aria-label': 'Explain ' + name + (words ? ', ' + words : ''), 'aria-controls': 'bn-function-reference', 'aria-pressed': 'false',
          data: { bins: 'referenceOpen', name, anchor: ++referenceOrder } }, name,
          behind ? h('span', { class: 'bn-lg-dots', 'aria-hidden': 'true' }, behind.counts.ai ? h('i', { class: 'ai' }) : undefined, behind.counts.ml ? h('i', { class: 'ml' }) : undefined, behind.counts.rules ? h('i', { class: 'rule' }) : undefined) : undefined);
      };
      const { placed } = placeMarks(logicHere, payload.sections);
      // The branch being compared: its edited blocks and lines (line numbers hold when it is
      // the branch checked out; another branch is matched by function name only).
      const onBranch = data.branch?.files ? branchFile(node.file) : undefined, sameLines = !!data.branch?.working;
      const editedLines = (from, to) => !!onBranch && sameLines && (onBranch.added || []).some(([a, b]) => a <= to && b >= from);
      for (const [sectionIndex, section] of payload.sections.entries()) {
        const defsHere = (onBranch?.defs || []).filter(def => (sameLines ? def.start <= section.endLine && def.end >= section.startLine : section.title.includes(def.name)) && (!ui.branchCommit || def.commits.includes(ui.branchCommit)));
        // Showing one commit: only lines inside what that commit touched.
        const linesHere = (from, to) => editedLines(from, to) && (!ui.branchCommit || defsHere.some(def => def.start <= to && def.end >= from));
        const touched = onBranch && (defsHere.length || linesHere(section.startLine, section.endLine));
        const block = h('section', { class: 'bn-section' + (touched ? ' br-sec' : '') }, h('h3', {}, jumpButton(node.file, section.startLine, section.endLine, section.title, { class: 'bn-link', title: 'Lines ' + section.startLine + '–' + section.endLine })));
        if (touched) {
          const fresh = defsHere.length && defsHere.every(def => def.state === 'new'), shorts = [...new Set((defsHere.length ? defsHere : [onBranch]).flatMap(def => def.commits || []))];
          const named = shorts.map(commitOf).filter(Boolean);
          block.append(h('div', { class: 'bn-br-note' }, branchIcon(), h('span', {}, (fresh ? 'New in ' : 'Edited in ') + data.branch.ref + (sameLines && !fresh ? ': the marked lines changed' : '')),
            ...named.slice(0, 2).flatMap(commit => [h('span', { class: 'bn-muted' }, '·'), h('span', { class: 'bn-br-commit', title: [commit.subject, commit.body].filter(Boolean).join('\n\n') }, commit.short ? h('code', {}, commit.short) : undefined, ' ', commit.subject)]),
            named.length > 2 ? h('span', { class: 'bn-muted' }, '+' + (named.length - 2) + ' more') : undefined));
        }
        let number = 0;
        const stepsBox = h('div', { class: 'bn-walk-steps' }), steps = [];
        linesOf(section.pseudocode).forEach(({ text: line, kind }, index) => {
          const mapping = Array.isArray(section.lineMap) ? section.lineMap.find(item => (item.pseudocodeLine ?? item[0]) === index + 1) : undefined;
          const from = mapping ? mapping.startLine ?? mapping[1] : undefined, to = mapping ? mapping.endLine ?? mapping[2] : undefined;
          const lit = data.here?.file === node.file && from && data.here.line >= from && data.here.line <= to;
          const edited = from && linesHere(from, to || from);
          const label = (from ? 'Line ' + from + (to && to !== from ? '–' + to : '') : 'Block lines ' + section.startLine + '–' + section.endLine) + (edited ? ' · changed in ' + data.branch.ref : '');
          const source = line.trim() ? { bins: 'sourceOpen', anchor: sectionIndex + ':' + (index + 1),
            section: sectionIndex, pseudocodeLine: index + 1, sectionStart: section.startLine, sectionEnd: section.endLine } : undefined;
          const row = h('div', { class: 'bn-pline' + (kind ? ' ' + kind : '') + (lit ? ' here' : '') + (edited ? ' br-line' : ''), title: source ? label : undefined, data: source },
            source ? h('button', { type: 'button', class: 'bn-num bn-source-line', data: source, title: 'Show source · ' + label,
              'aria-label': 'Show source · ' + label, 'aria-controls': 'bn-function-reference', 'aria-pressed': 'false' }, kind === 'note' ? '·' : String(++number))
              : h('span', { class: 'bn-num', 'aria-hidden': 'true' }));
          rich(row, line, kind === 'note' ? undefined : mention);
          const marksHere = placed.get(sectionIndex + ':' + (index + 1)) || [];
          if (marksHere.length) {
            const shown = marksHere.slice(0, 4), more = marksHere.slice(4);
            row.append(h('span', { class: 'bn-lg-marks' }, shown.map(mark => markPill(mark, scope)),
              more.length ? h('span', { class: 'bn-lg-pill more', title: more.map(mark => mark.text).join('\n') }, '+' + more.length) : undefined));
          }
          if (reveal) { row.classList.add('bn-reveal'); row.style.animationDelay = Math.min(1400, order++ * 35) + 'ms'; }
          if (from && line.trim() && kind !== 'note') { row.dataset.pcfrom = String(from); row.dataset.pcto = String(to || from); steps.push({ from, n: number }); }
          stepsBox.append(row);
          for (const mark of marksHere) if (mark.kind === 'rule' && ui.ruleOpen?.has(ruleKey(scope, mark))) stepsBox.append(ruleBox(mark, node.file));
        });
        // The steps, and beside them the block's code (once it has come).
        const codeColumn = walkCode(node, sectionIndex, section, steps);
        block.append(codeColumn ? h('div', { class: 'bn-walk' }, stepsBox, codeColumn) : stepsBox);
        doc_.append(block);
      }
    }
    // What is being written comes first.
    const status = doc_.querySelector?.('.bn-describing');
    if (status && doc_.firstChild !== status) doc_.prepend?.(status);
    if (ui.reveal === node.file && payload?.sections?.length) ui.reveal = undefined;
    const value = h('div', { id: 'bn-step-value', class: 'bn-logic-content', data: { wheel: 'own' }, hidden: activeTab !== 'value', tabindex: '0', 'aria-label': 'Value flow for ' + node.title }, flow ? valueFlowEl(flow) : undefined);
    const tabOptions = [['behavior', 'Rules'], ['pseudocode', 'Pseudocode'], ['value', 'Value flow'], ['changes', 'Changes']];
    const tabs = h('div', { class: 'bn-logic-tabs', role: 'group', 'aria-label': 'Step view' }, tabOptions.map(([tab, label]) =>
      h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'logicTab', tab }, 'aria-controls': 'bn-step-' + tab, 'aria-pressed': String(tab === activeTab) },
        label, tab === 'changes' && planHere.length ? h('span', { class: 'bn-logic-count' }, String(planHere.length)) : undefined)));
    const behavior = h('div', { id: 'bn-step-behavior', class: 'bn-logic-content', data: { wheel: 'own' }, hidden: activeTab !== 'behavior', tabindex: '0', 'aria-label': 'Rules for ' + node.title }, behaviorEl(node, payload, logicHere));
    const split = h('div', { class: 'bn-pseudocode-split', hidden: activeTab !== 'pseudocode' }, doc_,
      h('aside', { id: 'bn-function-reference', class: 'bn-function-pane', 'aria-label': 'Function details', data: { wheel: 'own' }, hidden: true }));
    const sheet = h('div', { class: ['bn-bin', 'bn-sheet', 'bn-logic-sheet', writing ? 'describing' : ''].filter(Boolean).join(' '), role: 'region', 'aria-label': 'Step details for ' + node.title, data: { container: node.key, logickey: scope } }, head, tabs, behavior, split, value, changes);
    place(sheet, frame.R);
    tint(sheet, node.part);
    const previous = ui.sheet?.querySelector?.('#bn-step-' + activeTab);
    if (ui.sheet?.dataset.logickey === logicKey(node) && previous && !previous.hidden) {
      const next = sheet.querySelector?.('#bn-step-' + activeTab);
      const scroll = previous.scrollTop || 0;
      if (next && scroll) raf(() => { next.scrollTop = scroll; });
    }
    const previousPane = ui.sheet?.dataset.logickey === logicKey(node) && ui.sheet.querySelector?.('#bn-function-reference');
    ui.sheet = sheet;
    filterValues(value.querySelector?.('.bn-value-search'));
    renderReferencePane();
    const pane = previousPane && sheet.querySelector?.('#bn-function-reference');
    if (pane) {
      const scroll = previousPane.scrollTop || 0;
      const horizontal = previousPane.querySelector?.('.bn-source-code')?.scrollLeft || 0;
      if (scroll || horizontal) raf(() => {
        pane.scrollTop = scroll;
        const code = pane.querySelector?.('.bn-source-code');
        if (code) code.scrollLeft = horizontal;
      });
    }
    return sheet;
  }
  // How long ago, in words.
  const ago = at => {
    const time = Date.parse(at);
    if (!Number.isFinite(time)) return '';
    const minutes = Math.floor((Date.now() - time) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return plural(minutes, 'minute') + ' ago';
    if (minutes < 1440) return plural(Math.floor(minutes / 60), 'hour') + ' ago';
    return plural(Math.floor(minutes / 1440), 'day') + ' ago';
  };
  // The plan's steps for a stage it will change, on a sheet beside the stage's steps.
  function reviewEl(frame) {
    const node = frame.node, rect = frame.layout.review, planned = plannedIn(node.part, node.stage);
    const box = h('div', { class: 'bn-bin bn-review bn-planned willchange', role: 'region', 'aria-label': plural(planned.length, 'plan step') + ' in ' + node.title },
      h('div', { class: 'bn-kicker' }, 'Planned here · ' + planned.length), h('div', { class: 'bn-head' }, h('div', { class: 'bn-title' }, 'What the plan will change in ' + node.title)),
      data.plan?.plan?.goal ? h('div', { class: 'bn-by' }, 'Plan: ' + data.plan.plan.goal) : undefined, planBusyEl(),
      h('div', { class: 'bn-review-list', data: { wheel: 'own' } }, planned.map(planStepEl)));
    place(box, rect);
    return box;
  }
  // --- Describe: the pseudocode being written, shown in the file's bin until it lands ---
  const elapsed = since => { const seconds = Math.max(0, Math.round((Date.now() - since) / 1000)); return seconds < 60 ? seconds + ' s' : Math.floor(seconds / 60) + ' min ' + (seconds % 60) + ' s'; };
  const describeKey = (file, symbol) => symbol ? JSON.stringify([file, symbol]) : file;
  function describeStatus(key) {
    const state = describing.get(key);
    if (!state) return '';
    if (state.error) return state.error;
    const words = state.words ? ' · ' + state.words + ' words so far' : '';
    const label = state.detail || (state.phase === 'writing' ? 'Writing the pseudocode'
      : state.phase === 'checking' ? 'Checking source links' : 'Reading the selected function');
    return label + words + ' · ' + elapsed(state.since);
  }
  function describingEl(key, { replacing = false } = {}) {
    const state = describing.get(key);
    const widths = [62, 88, 74, 40, 81];
    const name = state.symbol || state.file?.split('/').pop() || 'this step';
    return h('div', { class: 'bn-describing', role: 'status', 'aria-live': 'polite' },
      h('div', { class: 'bn-describe-head' },
        state.error ? undefined : h('span', { class: 'bn-pulse', 'aria-hidden': 'true' }),
        h('b', {}, state.error ? 'The walkthrough could not be saved' : 'Writing pseudocode for ' + name)),
      h('p', { class: 'bn-describe-status bn-muted', data: { describe: key } }, describeStatus(key)),
      state.error ? h('button', { type: 'button', class: 'bn-btn primary', data: { bins: 'describe' } }, 'Try again')
        : replacing ? h('p', { class: 'bn-hint' }, 'The previous walkthrough stays visible while this one is written.')
        : h('div', { class: 'bn-skeleton', 'aria-hidden': 'true' }, widths.map(width => {
            const row = h('div', { class: 'bn-skel' });
            row.style.width = width + '%';
            return row;
          })));
  }
  let ticker;
  function tick() {
    clearInterval(ticker);
    if (![...describing.values()].some(state => !state.error)) return;
    ticker = setInterval(() => {
      for (const node of el.querySelectorAll?.('.bn-describe-status') || []) node.replaceChildren(textNode(describeStatus(node.dataset.describe)));
    }, 1000);
    ticker?.unref?.();
  }
  function describe() {
    const node = ui.path.at(-1), payload = node && data.step[stepKey(node)];
    if (!payload || payload.missing) return;
    const { part, stage, position, file, symbol } = payload;
    const key = describeKey(file, symbol), previous = describing.get(key);
    if (previous && !previous.error) return;
    describing.set(key, { since: Date.now(), phase: 'reading', words: 0, file, symbol });
    send('map/describeStep', { part, stage, position });
    announce('Writing pseudocode for ' + symbol + '.');
    draw(); tick();
  }
  // Peek at the source: the editor shows the lines, the map keeps focus.
  const peek = (file, line, end) => { if (file) send('jump', { file, line: Number(line) || 1, ...(Number(end) ? { endLine: Number(end) } : {}), preserveFocus: true }); };
  // Rebuild the world for the current path (a level change or new data), camera untouched.
  // The box the keyboard is on (undefined: none), and back to it once it is drawn anew.
  const heldBin = () => { const node = doc().activeElement; return node && el.contains?.(node) ? node.closest?.('[data-bin]')?.dataset.bin : undefined; };
  function holdBin(key) {
    const node = key && ui.nodes.get(key), now = doc().activeElement;
    if (node && !(now && el.contains?.(now))) node.focus?.({ preventScroll: true });
  }
  // Several things that change the map at once: it is drawn when the last of them is done.
  let drawsHeld = 0, drawOwed;
  function drawOnce(work) {
    drawsHeld++;
    try { work(); } finally { drawsHeld--; }
    if (!drawsHeld && drawOwed) { const options = drawOwed; drawOwed = undefined; draw(options); }
  }
  function draw({ enter = false } = {}) {
    if (drawsHeld) { drawOwed = { enter: enter || !!drawOwed?.enter }; return; }
    hideBranchCard();
    const picker = doc().activeElement, held = heldBin();
    const focusedValueScope = picker?.dataset?.valueSearch && picker.closest?.('.bn-logic-sheet')?.dataset.logickey;
    ui.planned = plannedMap();
    const chain = frames(ui.path), frame = chain.at(-1);
    ui.frame = { chain, frame };
    const nodes = [];
    // The entered bin's siblings, scaled from the frame above, faint and inert.
    if (ui.path.length) {
      const above = chain.at(-2), T = frame.T;
      for (const entry of frame.sheet ? [] : above.layout.kids) if (entry.item.key !== frame.node.key) {
        const r = entry.rect, rect = { x: T.x + r.x * T.s, y: T.y + r.y * T.s, w: r.w * T.s, h: r.h * T.s };
        const node = binEl(entry.item, { ...rect, w: r.w * T.s, h: r.h * T.s }, { role: 'presentation', scale: T.s });
        node.classList.add('sibling'); if (T.s > 2) node.classList.add('ghost'); place(node, rect, T.s); nodes.push(node);
      }
      nodes.push(frame.sheet ? sheetEl(frame) : containerEl(frame));
      if (frame.layout.review) nodes.push(reviewEl(frame));
    }
    const kids = frame.layout.kids, total = kids.filter(entry => entry.item.kind !== 'shared').length;
    ui.nodes = new Map();
    ui.draws++;
    ui.laneEls = [];
    for (const lane of frame.layout.lanes || []) { const box = h('div', { class: 'bn-lane', 'aria-hidden': 'true' }); ui.laneEls.push({ node: box, item: lane }); nodes.push(box); }
    if (links()) nodes.push(linkLayer);
    const items = [];
    for (const entry of kids) {
      const node = binEl(entry.item, entry.rect, { siblings: total });
      if (enter) node.classList.add('bn-enter');
      ui.nodes.set(entry.item.key, node);
      items.push(node);
    }
    binList.replaceChildren(...items);
    binList.setAttribute('aria-label', ui.path.length ? levelWords(ui.path.at(-1)) : 'Jobs');
    nodes.push(binList);
    for (const entry of frame.files || []) { const box = fileEl(entry); place(box, entry.rect); nodes.push(box); }
    for (const text of frame.layout.labels || []) {
      if (text.lane || text.others || text.one) { const tag = laneLabelEl(text); ui.laneEls.push({ node: tag, item: { ...text, label: !!text.lane } }); nodes.push(tag); continue; }
      const tag = h('div', { class: 'bn-label', 'aria-hidden': 'true' }, text.text); place(tag, { x: text.x, y: text.y, w: frame.layout.inner.w, h: 20 }); nodes.push(tag);
    }
    if (!kids.length && !frame.sheet) {
      nodes.push(h('div', { class: 'bn-empty' }, frame.layout.loading ? 'Reading the class…' : data.parts || data.sys[frame.node?.part] ? 'Nothing here yet.' : 'Loading…'));
      place(nodes.at(-1), { x: frame.R.x + 24, y: frame.R.y + (frame.node ? 84 : 24), w: 300, h: 24 });
    }
    world.replaceChildren(...nodes);
    placeLanes();
    if (frame.sheet && focusedValueScope === logicKey(frame.node)) {
      const panel = ui.sheet?.querySelector?.('#bn-step-value');
      if (panel && !panel.hidden) panel.querySelector?.('.bn-value-search')?.focus?.({ preventScroll: true });
    }
    drawFileCard();
    drawLinks();
    roving();
    holdBin(held);
    chrome();
    drawInside();
    syncYamori();
    agentMarks();
    partyFinds();
  }
  // The geckos work while the shell says the system is being mapped, on the map only: each
  // call's gecko goes to its stage's bin, else its part's, else a tile.
  function syncParty() {
    const mapping = !!shell().mapping && !canvas.el.hidden && el.isConnected !== false;
    if (mapping && !party.running) {
      party.start();
      // Parts already on the map were found before: only new ones get a visit.
      ui.partySeen = new Set([...(ui.nodes || new Map()).entries()].filter(([, node]) => node.classList?.contains('job')).map(([key]) => key));
    } else if (!mapping && party.running) party.stop();
    if (!party.running) return;
    const target = job => partyRect(job.stage && ui.nodes?.get('stage:' + job.stage)) || partyRect(job.part && ui.nodes?.get('job:' + job.part));
    party.work((shell().mapping.jobs || []).map(job => ({ id: job.id, title: jobTitle(job), files: job.files, target: target(job) })));
  }
  // A part drawn for the first time while mapping: the nearest gecko runs to it.
  function partyFinds() {
    syncParty();
    if (!party.running) return;
    ui.partySeen ||= new Set();
    for (const [key, node] of ui.nodes || []) {
      if (!node.classList?.contains('job') || ui.partySeen.has(key)) continue;
      ui.partySeen.add(key);
      void party.found(partyRect(node));
    }
  }
  // Marks moved (here, plan, What changed): patch the bins in place when the level shows
  // the same bins, else draw again. The camera never moves; a here bin in view is revealed.
  function patch(force = false) {
    if (!ui.frame || ui.drag) return;
    ui.planned = plannedMap();
    const frame = ui.frame.frame;
    if (frame.sheet) { if (!editing()) draw(); return; }
    const next = layoutKids(frame.node, frame.R);
    const same = !!next.review === !!frame.layout.review && next.kids.length === frame.layout.kids.length && next.kids.every((kid, index) => kid.item.key === frame.layout.kids[index].item.key);
    if (!same) { draw(); return; }
    const total = next.kids.filter(entry => entry.item.kind !== 'shared').length, held = heldBin();
    next.kids.forEach((kid, index) => {
      const old = frame.layout.kids[index], node = ui.nodes.get(kid.item.key);
      old.item = kid.item;
      if (!node) return;
      const fresh = binEl(kid.item, old.rect, { siblings: total });
      fresh.setAttribute('tabindex', node.getAttribute('tabindex') || '-1');
      binList.replaceChild?.(fresh, node);
      ui.nodes.set(kid.item.key, fresh);
      if (kid.item.here && !force) revealIfShown(old.rect);
    });
    holdBin(held);
    if (frame.node) {
      const box = world.children ? [...world.children].find(node => node.dataset?.container) : undefined, item = (ui.frame.chain.at(-2)?.layout.kids || []).find(kid => kid.item.key === frame.node.key)?.item;
      if (box && item) { frame.item = layoutKids(ui.frame.chain.at(-2).node, ui.frame.chain.at(-2).R).kids.find(kid => kid.item.key === frame.node.key)?.item || item; world.replaceChild?.(containerEl(frame), box); }
    }
    drawLinks();
    chrome();
    agentMarks();
  }
  function revealIfShown(rect) {
    const view = canvas.view, { w, h: height } = viewport();
    const left = rect.x * view.k + view.x, top = rect.y * view.k + view.y, right = left + rect.w * view.k, bottom = top + rect.h * view.k;
    if (right > 0 && bottom > 0 && left < w && top < height) canvas.reveal(rect, { margin: 16 });
  }
  // A new change: its bins flash once (reduced motion: no flash) and the live region says where.
  function flash(keys, message) {
    for (const key of keys) ui.flash.add(key);
    announce(message);
    setTimeout(() => { for (const key of keys) ui.flash.delete(key); for (const key of keys) ui.nodes.get(key)?.classList.remove('flash'); }, 450);
  }
  // Flow connectors between the bins of a job (stage → stage) and a stage (step → step)
  // only, redrawn from the bins' current places (every frame of a drag).
  const SVG = 'http://www.w3.org/2000/svg';
  const svgNode = (tag, attrs = {}) => { const node = (el.ownerDocument || document).createElementNS(SVG, tag); for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value)); return node; };
  const linkLayer = svgNode('svg', { class: 'bn-links', 'aria-hidden': 'true', width: 1, height: 1 });
  const marker = svgNode('marker', { id: 'bn-arrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto' });
  marker.append(svgNode('path', { d: 'M0 0 L8 4 L0 8 z', fill: 'currentColor' }));
  const defs = svgNode('defs'); defs.append(marker); linkLayer.append(defs);
  // Lit lines between parts, over the bins (system level).
  const wireTop = svgNode('svg', { class: 'bn-links bn-wire-top', 'aria-hidden': 'true', width: 1, height: 1 });
  const topMarker = svgNode('marker', { id: 'bn-arrow-top', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto' });
  topMarker.append(svgNode('path', { d: 'M0 0 L8 4 L0 8 z', fill: 'currentColor' }));
  const topDefs = svgNode('defs'); topDefs.append(topMarker);
  // The run around an open AI call: its way from box to box, over the bins (every level).
  // Lines under the boxes (never over a box's words), numbers over them.
  const runLayer = svgNode('svg', { class: 'bn-links bn-run-layer', 'aria-hidden': 'true', width: 1, height: 1 });
  const runTags = svgNode('svg', { class: 'bn-links bn-run-layer bn-run-tags', 'aria-hidden': 'true', width: 1, height: 1 });
  const runMarker = svgNode('marker', { id: 'bn-arrow-run', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: 'auto' });
  runMarker.append(svgNode('path', { d: 'M0 0 L8 4 L0 8 z', fill: 'currentColor' }));
  const runDefs = svgNode('defs'); runDefs.append(runMarker);
  // A box straight above the one before: up from its top edge to the other's bottom, not round the side.
  function runCurve(a, b) {
    const over = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > Math.min(a.w, b.w) * 0.3;
    if (!over || b.y + b.h > a.y) return curve(a, b);
    const x1 = a.x + a.w / 2, y1 = a.y, x2 = b.x + b.w / 2, y2 = b.y + b.h, mid = (y1 + y2) / 2;
    return 'M' + x1 + ',' + y1 + ' C' + x1 + ',' + mid + ' ' + x2 + ',' + mid + ' ' + x2 + ',' + y2;
  }
  // One line per step to the next box (each pair once), dashed where steps of other boxes run between;
  // each box's numbers on its top-left corner. Drawn in once per run and level, then only moved.
  let runDrawn = '';
  function drawRun({ way, boxes, key }) {
    runLayer.replaceChildren(runDefs);
    runTags.replaceChildren();
    if (!boxes.length) { runLayer.remove?.(); runTags.remove?.(); runDrawn = ''; return; }
    if (binList.parentNode === world) { if (runLayer.nextSibling !== binList) world.insertBefore(runLayer, binList); }
    else if (runLayer.parentNode !== world) world.append(runLayer);
    if (runTags.parentNode !== world || world.lastChild !== runTags) world.append(runTags);
    const fresh = key !== runDrawn ? ' fresh' : '';
    runDrawn = key;
    const drawn = new Set();
    for (let index = 0; index + 1 < way.length; index++) {
      const a = way[index], b = way[index + 1], pair = a.bin + '>' + b.bin;
      if (drawn.has(pair)) continue;
      drawn.add(pair);
      const gap = b.first - a.last > 1;
      runLayer.append(svgNode('path', { class: 'bn-run-line' + (gap ? ' gap' : '') + fresh, d: runCurve(a.rect, b.rect), 'marker-end': 'url(#bn-arrow-run)', ...(gap ? {} : { pathLength: 1 }) }));
    }
    for (const box of boxes) {
      // Just above the box's corner, clear of its title.
      const width = 12 + box.label.length * 6.6, x = box.rect.x - 6, y = box.rect.y - 17;
      const tag = svgNode('g', { class: 'bn-run-n' + (box.call ? ' call' : '') + fresh });
      tag.append(svgNode('rect', { x, y, width, height: 20, rx: 10 }));
      const text = svgNode('text', { x: x + width / 2, y: y + 14, 'text-anchor': 'middle' });
      text.textContent = box.label;
      tag.append(text);
      runTags.append(tag);
    }
  }
  const links = () => { const node = ui.path.at(-1); return !node ? !!data.parts?.wired?.length : node.kind === 'job' || node.kind === 'stage' || node.kind === 'step' || node.kind === 'part' || (node.kind === 'group' && node.level !== 'system'); };
  function curve(a, b) {
    const right = b.x >= a.x + a.w * 0.4, below = b.y >= a.y + a.h * 0.45;
    if (right && !below) { const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2, dx = Math.max(24, (x2 - x1) / 2); return 'M' + x1 + ',' + y1 + ' C' + (x1 + dx) + ',' + y1 + ' ' + (x2 - dx) + ',' + y2 + ' ' + x2 + ',' + y2; }
    if (below) { const x1 = a.x + a.w / 2, y1 = a.y + a.h, x2 = b.x + b.w / 2, y2 = b.y, mid = (y1 + y2) / 2; return 'M' + x1 + ',' + y1 + ' C' + x1 + ',' + mid + ' ' + x2 + ',' + mid + ' ' + x2 + ',' + y2; }
    const x1 = a.x, y1 = a.y + a.h / 2, x2 = b.x + b.w, y2 = b.y + b.h / 2, dx = Math.max(24, (x1 - x2) / 2);
    return 'M' + x1 + ',' + y1 + ' C' + (x1 - dx) + ',' + y1 + ' ' + (x2 + dx) + ',' + y2 + ' ' + x2 + ',' + y2;
  }
  function drawLinks() {
    // The timeline's beams point at bins on screen: they follow when the bins move.
    ui.beams?.();
    placeLanes();
    linkLayer.replaceChildren(defs);
    markFlow();
    markAi();
    drawRun(markRun());
    drawMeet();
    if (ui.path.length && !wireCard.hidden) wireCard.hidden = true;
    if (!links() || !ui.frame) return;
    if (!ui.path.length) { drawWired(); return; }
    const layout = ui.frame.frame.layout;
    if (layout.edges && !layout.lanes) {
      const at = new Map(layout.kids.map(entry => [entry.item.key, entry]));
      for (const [from, to] of layout.edges) { const a = at.get(from), b = at.get(to); if (a && b) linkLayer.append(svgNode('path', { class: 'bn-flow', d: curve(a.rect, b.rect), 'marker-end': 'url(#bn-arrow)' })); }
      return;
    }
    const chain = layout.kids.filter(entry => entry.item.kind !== 'shared');
    const byKey = new Map(chain.map(entry => [entry.item.key, entry])), files = (ui.frame.frame.files || []).filter(file => !file.more);
    const count = files.reduce((n, file) => n + file.writers.length + file.readers.length, 0), lit = new Set([ui.fileOpen, ui.fileHover].filter(Boolean));
    linkLayer.classList.toggle('bn-quiet-files', count > 10);
    for (const file of files) {
      const on = lit.has(file.drag) ? ' on' : '';
      for (const key of file.writers) { const kid = byKey.get(key); if (kid) linkLayer.append(svgNode('path', { class: 'bn-data-link out' + on, 'data-file': file.drag, d: curve(kid.rect, file.rect), 'marker-end': 'url(#bn-arrow)' })); }
      for (const key of file.readers) { const kid = byKey.get(key); if (kid) linkLayer.append(svgNode('path', { class: 'bn-data-link in' + on, 'data-file': file.drag, d: curve(file.rect, kid.rect), 'marker-end': 'url(#bn-arrow)' })); }
    }
    if (layout.lanes) {
      // In a lane, each box runs before the next: an arrow, not a dotted line.
      for (const [from, to] of layout.edges || []) { const a = byKey.get(from), b = byKey.get(to); if (a && b) linkLayer.append(svgNode('path', { class: 'bn-flow bn-lane-step', d: curve(a.rect, b.rect), 'marker-end': 'url(#bn-arrow)' })); }
      return;
    }
    for (let index = 0; index + 1 < chain.length; index++) {
      const a = chain[index], b = chain[index + 1];
      linkLayer.append(svgNode('path', { class: 'bn-flow bn-order', d: curve(a.rect, b.rect) }));
    }
  }
  // Where two features meet (bins-worktrees.js): the line from the part that changed to the part that uses
  // it, over the boxes, with what one hands the other on it.
  const meetLayer = svgNode('svg', { class: 'bn-links bn-meet-layer', 'aria-hidden': 'true', width: 1, height: 1 });
  const meetMarker = svgNode('marker', { id: 'bn-arrow-meet', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: 'auto' });
  meetMarker.append(svgNode('path', { d: 'M0 0 L8 4 L0 8 z', fill: 'currentColor' }));
  const meetDefs = svgNode('defs'); meetDefs.append(meetMarker);
  // The gecko's words stay off the names and the words of the parts they are about: beside its button, else
  // the nearest place that covers none of them.
  function placeTalk() {
    const talk = binsWorktrees?.talk, room = talk && !talk.hidden && noteLayer.getBoundingClientRect?.();
    const box = room?.width ? perchOf(room) : undefined;
    noteLayer.classList.toggle('is-perched', !!box);
    talk?.classList.toggle('perched', !!box);
    perchGecko.hidden = !box;
    if (!room?.width) return;
    if (box) { placePerched(talk, room, box); return; }
    talk.style.left = talk.style.top = '';
    const RIGHT = 122, DOWN = 14, EDGE = 12, words = '.bn-title, .bn-wt-after, .bn-wt-names, .bn-wt-tells, .bn-wt-clash';
    // A part's name, and that git cannot join its code, are worth more than the rest of its words; the name of
    // a part they are not about less, and more than none.
    const about = node => node.classList.contains('bn-wt-on') || node.querySelector('.bn-wt-tells, .bn-wt-clash');
    const marked = [...world.querySelectorAll('.bn-bin[data-bin]')].flatMap(node => (about(node) ? [...node.querySelectorAll(words)].map(one => [one, /bn-title|bn-wt-clash/.test(one.className) ? 40 : 10]) : [...node.querySelectorAll('.bn-title')].map(one => [one, 3])))
      .map(([node, worth]) => ({ r: node.getBoundingClientRect(), worth })).filter(one => one.r.width);
    const find = () => {
      const { width, height } = talk.getBoundingClientRect();
      const cost = (right, down) => {
        const x = room.right - right - width, y = room.bottom - down - height;
        let over = 0, lit = false;
        for (const { r, worth } of marked) {
          const own = worth * Math.max(0, Math.min(x + width + 8, r.right) - Math.max(x - 8, r.left)) * Math.max(0, Math.min(y + height + 8, r.bottom) - Math.max(y - 8, r.top));
          over += own;
          lit ||= own > 0 && worth >= 10;
        }
        return { right, down, over, lit, cost: over + (right - RIGHT) + (down - DOWN) };
      };
      let best = cost(RIGHT, DOWN);
      for (let down = DOWN; best.cost && down <= room.height - height - EDGE; down += 16)
        // Above its button there is room on the right too.
        for (let right = down > 60 ? EDGE : RIGHT; right <= room.width - width - EDGE; right += 16) { const now = cost(right, down); if (now.cost < best.cost) best = now; }
      return best;
    };
    // As it is; with no free place for that, wider and so less tall, where that covers less. In a very short
    // window that would still cover a part it is about: then only what git cannot join and the button.
    talk.classList.remove('wide', 'tight');
    let best = find();
    if (best.over) {
      talk.classList.add('wide');
      const wide = find();
      if (wide.over < best.over) best = wide;
      else talk.classList.remove('wide');
      if (best.lit) {
        const wider = talk.classList.contains('wide');
        talk.classList.add('wide', 'tight');
        const tight = find();
        if (tight.over < best.over) best = tight;
        else { talk.classList.remove('tight'); talk.classList.toggle('wide', wider); }
      }
    }
    talk.style.right = best.right === RIGHT ? '' : best.right + 'px';
    talk.style.bottom = best.down === DOWN ? '' : best.down + 'px';
    talk.classList.toggle('aside', best.right !== RIGHT || best.down !== DOWN);
  }
  // The part Yamori's gecko sits on, while a feature that changes one part is shown and that part is in view.
  function perchOf(room) {
    const key = atParts() && binsWorktrees?.perch(), kid = key && ui.frame?.frame.layout.kids.find(({ item }) => item.key === key || item.members?.some(member => member.key === key));
    const r = kid && ui.nodes.get(kid.item.key)?.getBoundingClientRect?.();
    return r?.width && r.right > room.left + 60 && r.left < room.right - 60 && r.bottom > room.top + 40 && r.top < room.bottom - 40 ? r : undefined;
  }
  // It sits on the corner of the part, its words next to it: under the part, over it or beside it, where they
  // cover the least of the others.
  function placePerched(talk, room, box) {
    const W = 52, H = 40, EDGE = 8, clamp = (value, least, most) => Math.max(least, Math.min(most, value));
    const x = clamp(box.right - room.left - W - 6, EDGE, room.width - W - EDGE), y = clamp(box.bottom - room.top - H + 8, EDGE, room.height - H - EDGE);
    perchGecko.style.left = x.toFixed(1) + 'px'; perchGecko.style.top = y.toFixed(1) + 'px';
    talk.classList.remove('wide', 'tight', 'aside');
    const { width, height } = talk.getBoundingClientRect(), at = { left: box.left - room.left, right: box.right - room.left, top: box.top - room.top, bottom: box.bottom - room.top };
    const words = [...world.querySelectorAll('.bn-bin[data-bin] :is(.bn-title, .bn-gist)')].map(node => ({ r: node.getBoundingClientRect(), worth: node.classList.contains('bn-title') ? 3 : 1 })).filter(one => one.r.width);
    const covers = (left, top) => words.reduce((sum, { r, worth }) => sum + worth * Math.max(0, Math.min(left + width, r.right - room.left) - Math.max(left, r.left - room.left)) * Math.max(0, Math.min(top + height, r.bottom - room.top) - Math.max(top, r.top - room.top)), 0);
    const best = [[at.left, at.bottom + 12], [at.right - width, at.bottom + 12], [at.right + 12, at.bottom - height], [at.left - width - 12, at.bottom - height], [at.left, at.top - height - 8], [at.right - width, at.top - height - 8]]
      .map(([left, top], order) => { const own = [clamp(left, EDGE, room.width - width - EDGE), clamp(top, EDGE, room.height - height - EDGE)]; return { left: own[0], top: own[1], cost: covers(...own) + 40 * (Math.abs(own[0] - left) + Math.abs(own[1] - top)) + order }; }).sort((a, b) => a.cost - b.cost)[0];
    Object.assign(talk.style, { left: best.left.toFixed(1) + 'px', top: best.top.toFixed(1) + 'px', right: 'auto', bottom: 'auto' });
  }
  function drawMeet() {
    placeTalk();
    const link = binsWorktrees?.link(), kids = link ? ui.frame?.frame.layout.kids || [] : [];
    const from = kids.find(kid => link.from(kid.item)), to = kids.find(kid => link.to(kid.item));
    if (!from || !to || from === to) { meetLayer.replaceChildren(); meetLayer.remove?.(); return; }
    meetLayer.replaceChildren(meetDefs);
    meetLayer.setAttribute('class', 'bn-links bn-meet-layer ' + link.state);
    if (meetLayer.parentNode !== world || world.lastChild !== meetLayer) world.append(meetLayer);
    const width = Math.ceil(Math.max((link.value || '').length * 8.6, link.words.length * 6.3)) + 22, height = link.value ? 42 : 24;
    const { x, y, path } = placeTag(from.rect, to.rect, width, height), tag = svgNode('g', { class: 'bn-meet-tag' });
    tag.append(svgNode('rect', { x, y, width, height, rx: 6 }));
    for (const [text, kind, down] of [[link.value, 'value', 18], [link.words, 'words', link.value ? 33 : 16]]) {
      if (!text) continue;
      const line = svgNode('text', { class: kind, x: x + width / 2, y: y + down, 'text-anchor': 'middle' });
      line.textContent = text;
      tag.append(line);
    }
    meetLayer.append(path, tag);
  }
  // The line and its label, where they cover the fewest words of the boxes. Side by side there is only a
  // narrow gap: the line crosses it at any height both boxes have, with the label right under it.
  function placeTag(a, b, width, height) {
    const line = d => svgNode('path', { class: 'bn-meet-line', d, 'marker-end': 'url(#bn-arrow-meet)' });
    const box = canvas.el.getBoundingClientRect?.(), { k, x: dx, y: dy } = canvas.view;
    // Where the words really are, not the room their rows have.
    const range = box && doc().createRange?.(), rects = node => { range.selectNodeContents(node); return [...range.getClientRects()]; };
    // A name, of a part or of who works there, is worth more than another word.
    const names = /bn-title|bn-wt-names|bn-wt-clash/;
    const written = !range ? [] : [...[...world.querySelectorAll('.bn-bin[data-bin] :is(.bn-title, .bn-gist, .bn-wt-names, .bn-wt-tells, .bn-wt-clash, .bn-meta)')].flatMap(node => rects(node).map(r => [r, names.test(node.className) ? 8 : 1])), [binsWorktrees.talk.getBoundingClientRect(), 1]]
      .map(([r, worth]) => ({ x: (r.left - box.left - dx) / k, y: (r.top - box.top - dy) / k, w: r.width / k, h: r.height / k, worth }));
    const covers = at => written.reduce((sum, r) => sum + r.worth * Math.max(0, Math.min(at.x + width, r.x + r.w) - Math.max(at.x, r.x)) * Math.max(0, Math.min(at.y + height, r.y + r.h) - Math.max(at.y, r.y)), 0);
    const best = places => places.map((at, order) => ({ ...at, cost: covers(at) + order })).sort((one, two) => one.cost - two.cost)[0];
    const top = Math.max(a.y, b.y), bottom = Math.min(a.y + a.h, b.y + b.h), [left, right] = a.x < b.x ? [a, b] : [b, a], gap = right.x - left.x - left.w;
    if (gap > 0 && gap < width && bottom - top > height + 24) {
      const middle = (top + bottom) / 2, room = bottom - top - height - 24;
      const heights = Array.from({ length: 13 }, (_, at) => top + 12 + room * at / 12).sort((one, two) => Math.abs(one - middle) - Math.abs(two - middle));
      // Or, where both boxes are full of words, on their upper or lower edge, between two rows.
      const at = best([...heights.map(y => ({ y: y + 8, over: y })), { y: top - height + 3, over: top + 14 }, { y: bottom - 3, over: bottom - 14 }].map(one => ({ x: left.x + left.w + gap / 2 - width / 2, ...one })));
      const [x1, x2] = a === left ? [a.x + a.w, b.x] : [a.x, b.x + b.w];
      return { ...at, path: line('M' + x1 + ' ' + at.over + 'L' + x2 + ' ' + at.over) };
    }
    const path = line(runCurve(a, b)), long = path.getTotalLength?.() || 0;
    const points = long ? [.5, .4, .6, .3, .7, .2, .8].map(t => path.getPointAtLength(long * t)) : [{ x: (a.x + a.w / 2 + b.x + b.w / 2) / 2, y: (a.y + a.h / 2 + b.y + b.h / 2) / 2 }];
    return { ...best(points.flatMap(point => [0, -height, height].map(by => ({ x: point.x - width / 2, y: point.y - height / 2 + by })))), path };
  }
  // How parts call each other, found in code and config (map/parts wired): one line per pair
  // under the bins, marked by what passes along it (a tool call, a command, a request, a
  // file, shared code). Pointing at or focusing a part lights its lines and names them.
  const WIRE_ORDER = ['tool', 'command', 'route', 'topic', 'file', 'import'];
  const wireKind = link => WIRE_ORDER.find(kind => (link.kinds || []).includes(kind)) || 'import';
  function drawWired() {
    const wired = data.parts?.wired || [];
    // The system level patches its bins in place: the line layer joins under them when needed,
    // and the lit lines' layer over them, so a lit line shows whole, across the bins between.
    if (wired.length && linkLayer.parentNode !== world && binList.parentNode === world) world.insertBefore(linkLayer, binList);
    wireTop.replaceChildren(topDefs);
    if (wired.length && wireTop.parentNode !== world && binList.parentNode === world) world.append(wireTop);
    const lit = ui.wireHover ? targetBin(ui.wireHover) : undefined, tags = [];
    // A process shown: the lines between its stops stay lit, each with what passes along it.
    const hops = ui.flow?.flow?.hops || [];
    const onPath = link => hops.some(hop => hop.via?.from?.part === link.from && hop.part === link.to);
    for (const link of wired) {
      const from = targetBin('job:' + link.from), to = targetBin('job:' + link.to);
      if (!from || !to || from === to) continue;
      const on = (!!lit && (from === lit || to === lit)) || (!lit && onPath(link));
      const path = svgNode('path', { class: 'bn-wire k-' + wireKind(link) + (link.exact ? '' : ' maybe') + (on ? ' on' : lit ? ' dim' : ''), d: curve(from.rect, to.rect), 'marker-end': on ? 'url(#bn-arrow-top)' : 'url(#bn-arrow)', 'data-from': link.from, 'data-to': link.to });
      (on ? wireTop : linkLayer).append(path);
      if (on && !lit) {
        // On a path, the label says the call that matters here (calls tool make_report).
        const hop = hops.find(item => item.via?.from?.part === link.from && item.part === link.to);
        tags.push({ link: hop?.via ? { ...link, label: hop.via.label, exact: true } : link, a: from.rect, b: to.rect });
      }
    }
    drawWireCard(lit, wired);
    // The lit lines' labels, at each line's middle, drawn last so no line crosses them.
    // Each label goes on its line, nearer the other part when needed: never over the part in
    // focus, never over another label (a pair calling both ways, a part with many calls).
    const placed = [], focus = lit?.rect;
    const hits = (box, r) => !!r && box.x < r.x + r.w && r.x < box.x + box.w && box.y < r.y + r.h && r.y < box.y + box.h;
    for (const { link, a, b } of tags) {
      // What one part does with the other in plain words (link-words.ts); the calls behind it on hover.
      const plain = !!link.say, text = (link.exact ? '' : 'maybe ') + (link.say || link.label), cap = plain ? 52 : 40, width = Math.min(plain ? 340 : 260, 14 + Math.min(cap, text.length) * (plain ? 6.1 : 6.4));
      const far = focus && hits({ x: a.x, y: a.y, w: a.w, h: a.h }, focus) ? b : a, near = far === a ? b : a;
      const at = t => ({ x: near.x + near.w / 2 + (far.x + far.w / 2 - near.x - near.w / 2) * t - width / 2, y: near.y + near.h / 2 + (far.y + far.h / 2 - near.y - near.h / 2) * t - 10, w: width, h: 20 });
      const free = box => !hits(box, focus) && !placed.some(other => hits(box, { ...other, h: 22 }));
      let box = [0.5, 0.65, 0.8, 0.9].map(at).find(free) || at(0.8);
      for (let tries = 0; tries < 6 && !free(box); tries++) box = { ...box, y: box.y + 24 };
      const { x, y } = box;
      placed.push(box);
      const tag = svgNode('g', { class: 'bn-wire-tag k-' + wireKind(link) + (plain ? ' plain' : '') });
      const hover = svgNode('title', {});
      hover.textContent = [text, plain ? link.label : '', (link.names || []).length > 1 ? (link.names || []).join(', ') : ''].filter(Boolean).join('\n');
      tag.append(hover);
      tag.append(svgNode('rect', { x, y, width, height: 20, rx: 4 }));
      const label = svgNode('text', { x: x + 7, y: y + 14 });
      label.textContent = text.length > cap ? text.slice(0, cap - 1) + '…' : text;
      tag.append(label);
      wireTop.append(tag);
    }
  }
  // The part under the pointer or in focus: one card beside it says, line by line, what it does
  // with each other part and what each does with it, the other part named in the sentence
  // ("asks Research agent to …"). Pointing at a row lights only that line.
  function naming(say, other) {
    if (/^hands over /.test(say)) return [say + ' to ', h('b', {}, other)];
    const at = /\b(its|it)\b/.exec(say);
    if (!at) return [say + ' · ', h('b', {}, other)];
    return [say.slice(0, at.index), h('b', {}, at[1] === 'its' ? other + '’s' : other), say.slice(at.index + at[1].length)];
  }
  function drawWireCard(lit, wired) {
    const name = id => partOf(id)?.name || id;
    const mine = link => targetBin('job:' + link.from) === lit, theirs = link => targetBin('job:' + link.to) === lit;
    const out = lit ? wired.filter(link => mine(link) && !theirs(link)) : [], into = lit ? wired.filter(link => theirs(link) && !mine(link)) : [];
    if (!out.length && !into.length) { wireCard.hidden = true; wireCard.replaceChildren(); return; }
    const row = (link, outgoing) => h('li', { class: 'bn-wire-row' + (link.exact ? '' : ' maybe'), data: { wirefrom: link.from, wireto: link.to }, title: link.label + ((link.names || []).length > 1 ? ' · ' + link.names.join(', ') : '') },
      h('span', { class: 'bn-wire-dir', 'aria-hidden': 'true' }, outgoing ? '→' : '←'),
      h('span', {}, link.exact ? undefined : 'maybe ', ...(outgoing ? naming(link.say || link.label, name(link.to)) : [h('b', {}, name(link.from)), ' ', ...naming(link.say || link.label, name(link.to))])));
    const title = lit.item.kind === 'group' ? lit.item.title : name(lit.item.part);
    wireCard.replaceChildren(...[h('div', { class: 'bn-wire-head' }, title),
      out.length ? h('div', { class: 'bn-kicker' }, 'To other parts') : undefined, out.length ? h('ul', {}, out.map(link => row(link, true))) : undefined,
      into.length ? h('div', { class: 'bn-kicker' }, 'From other parts') : undefined, into.length ? h('ul', {}, into.map(link => row(link, false))) : undefined].filter(Boolean));
    wireCard.hidden = false;
    placeWireCard(lit);
  }
  // In the right-hand column, over the side panel while the pointer is on a part (never over the map's
  // parts); with that panel hidden, in the canvas corner away from the part.
  function placeWireCard(lit = ui.wireHover ? targetBin(ui.wireHover) : undefined) {
    if (wireCard.hidden || !lit) return;
    const view = canvas.view, { w } = viewport();
    const wrap = wireCard.parentNode?.getBoundingClientRect?.(), box = canvas.el.getBoundingClientRect?.(), side = el.querySelector?.('#bn-side'), sideBox = side && !side.hidden ? side.getBoundingClientRect?.() : undefined;
    if (wrap && sideBox?.width) {
      wireCard.style.left = (sideBox.left - wrap.left).toFixed(0) + 'px';
      wireCard.style.top = Math.max(8, sideBox.top - wrap.top).toFixed(0) + 'px';
      wireCard.style.width = sideBox.width.toFixed(0) + 'px';
      return;
    }
    const dx = wrap && box ? box.left - wrap.left : 0, dy = wrap && box ? box.top - wrap.top : 0;
    const width = Math.min(360, w - 24), left = lit.rect.x * view.k + view.x, right = (lit.rect.x + lit.rect.w) * view.k + view.x;
    // The side of the canvas the part is not on.
    const x = left + (right - left) / 2 > w / 2 ? 12 : w - width - 12;
    wireCard.style.left = (dx + x).toFixed(0) + 'px';
    wireCard.style.top = (dy + 12).toFixed(0) + 'px';
    wireCard.style.width = width + 'px';
  }

  // The lines of the part under the pointer or in focus are lit (system level only).
  function lightWires(key) {
    if (ui.path.length || !data.parts?.wired?.length || key === ui.wireHover) return;
    ui.wireHover = key;
    drawLinks();
  }
  // One bin of the level is in the tab order (the focused one, else the first).
  function roving() {
    const bins = currentBins();
    const keep = bins.find(node => node.dataset.bin === ui.focusKey) || bins[0];
    for (const node of bins) node.setAttribute('tabindex', node === keep ? '0' : '-1');
  }
  const currentBins = () => binList.children ? [...binList.children].filter(node => node.dataset?.bin) : [];
  const guideLocation = () => ui.path.map(node => node.key).join('|');
  function endPrediction() {
    clearTimeout(guide.expiry); guide.active = undefined; guide.request = undefined;
    suggestions.setAttribute('aria-expanded', 'false');
    ui.nodes.get(guide.mark)?.classList.remove('bn-predicted');
    guide.mark = undefined; prediction.hidden = true;
  }
  function targetBin(key) {
    return ui.frame?.frame.layout.kids.find(({item}) => item.key === key || item.members?.some(member => member.key === key));
  }
  function markPrediction(key, reveal) {
    const target = targetBin(key);
    ui.nodes.get(guide.mark)?.classList.remove('bn-predicted');
    guide.mark = target?.item.key;
    if (!target) return;
    ui.nodes.get(guide.mark)?.classList.add('bn-predicted');
    if (reveal) {
      ui.semanticAt = Date.now();
      canvas.reveal(target.rect, { margin: 18 });
    }
  }
  function renderPrediction() {
    const route = guide.active;
    if (!route) return;
    const stop = route.stops[route.index];
    prediction.hidden = false;
    suggestions.setAttribute('aria-expanded', 'true');
    const action = route.following ? stop.action : 'Follow path';
    const label = route.following ? stop.label : route.title;
    const hint = route.following ? action + ' · ' + label : 'Follow ' + label + ' · ' + route.description;
    const timed = !route.following && !route.held;
    const time = timed ? h('span', { class: 'bn-pred-time', 'aria-hidden': 'true' }) : undefined;
    const follow = h('button', { type: 'button', class: 'bn-pred-follow', data: { bins: 'predictionFollow' }, title: hint, 'aria-label': hint },
      h('span', { class: 'bn-pred-copy' },
        h('span', { class: 'bn-pred-by' }, route.following ? 'Next with Yamori' : 'Yamori suggests', time),
        h('span', { class: 'bn-pred-title' }, label)),
      h('span', { class: 'bn-pred-action' }, route.following ? stop.action : 'Follow'));
    if (timed) follow.append(h('span', { class: 'bn-pred-clock', 'aria-hidden': 'true' }));
    prediction.replaceChildren(follow, h('button', { type: 'button', class: 'bn-pred-close', data: { bins: 'predictionClose' },
      title: 'Dismiss suggestion', 'aria-label': 'Dismiss suggestion' }, icon('m6 6 12 12M18 6 6 18', 12)));
    if (timed) syncPredictionClock();
  }
  // Give the reader a full travel window each time they leave the trigger or
  // popup. Crossing other bins may inform the next suggestion, never cancel this one.
  function syncPredictionClock() {
    const route = guide.active;
    if (!route || route.held || route.following) return;
    const reading = place => !!place && (place === prediction || place === route.trigger || place === guide.mark);
    const paused = reading(guide.pointer) || reading(guide.focus);
    if (route.paused === paused) return;
    route.paused = paused;
    clearTimeout(guide.expiry);
    const time = prediction.querySelector('.bn-pred-time');
    const clock = prediction.querySelector('.bn-pred-clock');
    clock.hidden = paused;
    if (paused) { time.textContent = 'Paused'; return; }
    const deadline = Date.now() + 12000;
    const tick = () => {
      if (route !== guide.active || route.paused || route.held || route.following) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        endPrediction();
        if (guide.pointer || guide.focus) schedulePrediction();
        return;
      }
      const seconds = Math.ceil(remaining / 1000);
      time.textContent = seconds + 's';
      guide.expiry = setTimeout(tick, remaining - (seconds - 1) * 1000);
    };
    tick();
  }
  function holdPrediction() {
    const route = guide.active;
    if (!route || route.held) return;
    route.held = true; clearTimeout(guide.expiry);
    const clock = prediction.querySelector('.bn-pred-clock');
    if (clock) clock.hidden = true;
    const time = prediction.querySelector('.bn-pred-time');
    if (time) time.hidden = true;
  }
  prediction.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault?.(); event.stopPropagation?.();
    endPrediction(); canvas.el.focus?.({ preventScroll: true });
  });
  function guideMessage(message) {
    if (!guide.request || guide.request.message === message) return;
    guide.request.message = message;
    prediction.hidden = false;
    suggestions.setAttribute('aria-expanded', 'true');
    prediction.replaceChildren(h('span', { class: 'bn-pred-message', title: message, role: 'status' }, message),
      h('button', { type: 'button', class: 'bn-pred-close', data: { bins: 'predictionClose' }, 'aria-label': 'Dismiss suggestion' }, icon('m6 6 12 12M18 6 6 18', 12)));
  }
  function showSuggestions() {
    if (!guide.active) {
      guide.request = { scope: guideLocation(), query: ui.search.q.trim().toLowerCase() };
      guideMessage('Checking this part of the map…');
      predict();
    }
    holdPrediction();
    (prediction.querySelector('.bn-pred-follow') || prediction).focus?.({ preventScroll: true });
  }
  function predict() {
    if (guide.active || (!guide.request && doc().activeElement === suggestions)) return;
    // The first look is the system and nothing else; while features are being worked on the map marks who is
    // where. A suggestion waits there to be asked for.
    if (!guide.request && (binsWorktrees?.on() || atParts())) return;
    if (ui.drag || canvas.el.classList.contains('dragging') || ui.animating || editing() || el.isConnected === false || el.ownerDocument?.hidden || !ui.frame || ui.list || ui.health || ui.planView) return;
    const node = ui.path.at(-1);
    const hover = guide.hoverScope === guideLocation() && ui.frame.frame.layout.kids.find(k => k.item.key === guide.hover)?.item;
    const query = ui.search.q.trim().toLowerCase();
    const hit = query && ui.search.hits[ui.search.at];
    const part = node?.part || hover?.part || hit?.part || (!node && (data.here?.part || partsList()[0]?.id));
    if (!part) { guideMessage('Open a mapped job to explore its decisions.'); return; }
    const payload = have('inputPaths', { part });
    if (!payload) { want('inputPaths', { part }); if (!node) { want('steps', { part }); want('system', { part }); } return; }
    const stage = node?.stage || hover?.stage;
    const symbol = node?.symbol || hover?.symbol;
    const terms = query.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
    const review = pathReviews.get(reviewKey(part, stage));
    const picks = review?.rev === payload.rev && review?.stamp === payload.stamp ? review.picks || [] : [];
    const stageEntries = new Map(stagesOf(part).map(entry => [entry.stage, entry]));
    let best, score = -1;
    payload.paths.forEach((p, id) => {
      if (!p.stage || (stage && p.stage !== stage)) return;
      const evidence = p.evidence.find(e => e.kind === 'guard' && (!symbol || e.symbol === symbol)) ||
        p.evidence.find(e => !symbol || e.symbol === symbol);
      if (!evidence?.file || !evidence.line) return;
      const pick = picks.find(row => row.id === id);
      const description = pick?.explanation || p.evidence.find(e => e.description)?.description;
      const name = spokenName(p.input);
      const entry = stageEntries.get(p.stage);
      if (!entry) return;
      const words = [name, description, entry.title, evidence.symbol, evidence.file].join(' ').toLowerCase();
      const matches = terms.filter(t => words.includes(t)).length;
      if (terms.length && !matches) return;
      const identity = JSON.stringify([guideLocation(), query, p.stage, evidence.file, evidence.line]);
      if (!guide.request && guide.seen.has(identity)) return;
      const known = familiarity.get(memoryKey(part, p.stage, evidence.file, evidence.symbol));
      const novelty = known === true ? 0 : known === false ? 1 : 2;
      const rank = novelty + matches * 10 + (query && name.toLowerCase().includes(query) ? 12 : 0) +
        (pick ? 6 : 0) + (p.references.length ? 4 : 0) + (evidence.kind === 'guard' ? 2 : 0);
      if (rank > score) { score = rank; best = { p, evidence, name, entry, description, pick, identity }; }
    });
    if (!best) {
      guideMessage(query ? 'No matching decision here. Try clearing the map search.' : 'No mapped decision here. Try another stage.');
      return;
    }
    const { p, evidence, name, entry, description, pick, identity } = best;
    const stops = [];
    if (!node) stops.push({ key: 'job:' + part, kind: 'Job', label: partOf(part)?.name || part, action: 'Open job' });
    if (!node?.stage) stops.push({ key: entry.key, kind: 'Stage', label: entry.title, action: 'Open stage' });
    const table = have('steps', { part });
    if (!table) { want('steps', { part }); return; }
    const row = table.stages?.[p.stage]?.find(r => r.symbol === evidence.symbol && table.files[r.f] === evidence.file &&
      (!r.line_start || r.line_start <= evidence.line && (r.line_end || r.line_start) >= evidence.line));
    if (row && node?.kind !== 'step' && node?.kind !== 'file') {
      const chain = keysForStep({ part, stage: p.stage, position: row.position, file: evidence.file, symbol: evidence.symbol });
      for (const key of chain.slice(2)) stops.push({ key, kind: 'Step', label: key === chain.at(-1) ? row.what || spokenName(row.symbol) : spokenName(key.split('#').pop()), action: 'Open step' });
    }
    stops.push({ kind: 'Source', label: range(evidence.file, evidence.line), action: 'Show source', evidence });
    const first = stops[0];
    if (first.key && !targetBin(first.key)) { guideMessage('Open the stage to explore this decision.'); return; }
    guide.seen.add(identity);
    if (guide.seen.size > 150) guide.seen.delete(guide.seen.values().next().value);
    guide.active = { scope: guideLocation(), part, payload, query, stops, index: 0, title: pick?.title || name,
      description: description || ('See how ' + name.toLowerCase() + ' affects ' + entry.title + '.'), following: false };
    guide.active.held = !!guide.request; guide.request = undefined;
    guide.active.trigger = hover?.key;
    markPrediction(first.key, false); renderPrediction();
    if (guide.active.held && doc().activeElement === prediction) prediction.querySelector('.bn-pred-follow')?.focus?.({ preventScroll: true });
    announce('Yamori predicts you may be looking for ' + (pick?.title || name));
  }
  function schedulePrediction() {
    suggestions.hidden = !!(ui.list || ui.health || ui.planView);
    if (guide.request && (suggestions.hidden || guide.request.scope !== guideLocation() || guide.request.query !== ui.search.q.trim().toLowerCase())) endPrediction();
    const active = guide.active;
    const current = active && have('inputPaths', { part: active.part });
    const samePaths = current && (current === active.payload || (current.stamp && current.stamp === active.payload.stamp && current.rev === active.payload.rev));
    if (samePaths && !ui.list && !ui.health && !ui.planView && active.query === ui.search.q.trim().toLowerCase()) {
      if (active.scope === guideLocation() || guide.advancing) { markPrediction(active.stops[active.index].key, false); return; }
      // Entering the highlighted box directly also accepts the prediction.
      if (ui.path.at(-1)?.key === active.stops[active.index].key && active.index + 1 < active.stops.length) {
        clearTimeout(guide.expiry); active.following = true; active.index++; active.scope = guideLocation();
        markPrediction(active.stops[active.index].key, true); renderPrediction(); return;
      }
    }
    if (active) endPrediction();
    if (suggestions.hidden) { clearTimeout(guide.intent); guide.intent = undefined; return; }
    // Background map updates can arrive faster than the dwell delay. Keep the
    // existing timer and read the latest location when it fires.
    if (!guide.intent) guide.intent = setTimeout(() => { guide.intent = undefined; predict(); }, 1350);
  }
  async function followPrediction() {
    const route = guide.active;
    if (!route || guide.advancing) return;
    holdPrediction(); route.following = true;
    const stop = route.stops[route.index];
    if (stop.evidence) { peek(stop.evidence.file, stop.evidence.line); endPrediction(); return; }
    const target = targetBin(stop.key);
    if (!target) { endPrediction(); return; }
    guide.advancing = true;
    try {
      if (target.item.key !== stop.key) await enter(target.item.key, { animate: false });
      await enter(stop.key, { animate: !reducedMotion() });
      if (route !== guide.active) return;
      if (ui.path.at(-1)?.key !== stop.key) { endPrediction(); return; }
      route.scope = guideLocation(); route.index++;
      markPrediction(route.stops[route.index].key, true); renderPrediction();
      prediction.querySelector('[data-bins="predictionFollow"]')?.focus?.({ preventScroll: true });
    } finally { guide.advancing = false; }
  }
  // Review decisions in the background while the user stays on a stage.
  function syncPathReview() {
    const node = ui.path.at(-1);
    const payload = node?.kind === 'stage' && !ui.list && !ui.health && !ui.planView &&
      shell().trusted !== false && have('inputPaths', node);
    const key = payload && reviewKey(node.part, node.stage);
    const saved = pathReviews.get(key);
    const review = saved && saved.rev === payload.rev && saved.stamp === payload.stamp ? saved : undefined;
    if (reviewSchedule && reviewSchedule.key === key && reviewSchedule.payload === payload && reviewSchedule.review === review) return;
    clearTimeout(pathReviewTimer);
    reviewSchedule = { key, payload, review };
    if (!payload || !Number.isFinite(payload.rev) || (review && !review.retryAt) || !payload.paths.some(p => p.stage === node.stage)) return;
    pathReviewTimer = setTimeout(() => {
      if (el.isConnected !== false && !el.ownerDocument?.hidden) reviewPaths(node, payload);
      else reviewSchedule = undefined;
    }, Math.max(1200, (review?.retryAt || 0) - Date.now()));
  }
  function chrome() {
    schedulePrediction();
    syncPathReview();
    const st = shell();
    binsWorktrees?.at(ui.path);
    const parts = [{ label: 'System', depth: 0 }, ...ui.path.map((node, index) => ({ label: node.kind === 'file' ? String(node.file || node.title).split('/').pop() : node.title, depth: index + 1 }))];
    const leaf = ui.path.at(-1);
    if (isLeaf(leaf) && leaf.file && leaf.kind !== 'file') parts.push({ label: leaf.file.split('/').pop(), depth: ui.path.length });
    crumbs.replaceChildren(...parts.flatMap((part, index) => {
      const last = index === parts.length - 1;
      const button = h(last ? 'span' : 'button', { type: last ? undefined : 'button', class: last ? 'now' : undefined, title: part.label, data: last ? undefined : { bins: 'crumb', depth: part.depth }, 'aria-current': last ? 'location' : undefined }, part.label);
      return index ? [h('span', { class: 'bn-sep', 'aria-hidden': 'true' }, '›'), button] : [button];
    }));
    back.disabled = !ui.path.length;
    // Opened from where a step sits: the way back to it (the arrow, Esc or this button), hop by hop.
    const stack = ui.backStack || [], here = ui.path.map(node => node.key).join('|');
    while (stack.length && stack.at(-1).keys.join('|') === here) stack.pop();
    const behind = stack.at(-1);
    if (behind) crumbs.append(h('button', { type: 'button', class: 'bn-return', data: { bins: 'returnBack' }, title: 'Back to ' + behind.label + ', where you opened this from (Esc)' }, '← Back to ', h('code', {}, behind.label)));
    back.setAttribute?.('title', behind ? 'Back to ' + behind.label + ' (Esc)' : 'Back one level (Esc)');
    back.setAttribute?.('aria-label', behind ? 'Back to ' + behind.label : 'Back');
    if (behind) back.disabled = false;
    const head = st.head || {}, branchWords = head.name || (head.detached ? 'detached at ' + String(head.detached).slice(0, 7) : '');
    headChip.hidden = !branchWords;
    headChip.title = branchWords ? (head.name ? 'Branch ' + head.name + ' is checked out: the map and its history are of this branch.' : 'No branch is checked out (a detached checkout at ' + String(head.detached).slice(0, 7) + ').') : '';
    headChip.setAttribute('aria-label', branchWords ? 'On branch ' + branchWords : '');
    headChip.replaceChildren(...(branchWords ? [h('i', { 'aria-hidden': 'true' }, '⎇'), branchWords] : []));
    topActions.replaceChildren(...[askPill, planToggle()].filter(Boolean));
    notices.replaceChildren(...[st.error ? h('p', { class: 'bn-notice error', role: 'alert' }, st.error) : undefined,
      st.notice ? h('p', { class: 'bn-notice' }, st.notice) : undefined,
      ui.goNote ? h('p', { class: 'bn-notice', role: 'status' }, ui.goNote) : undefined,
      st.busy ? h('p', { class: 'bn-notice', role: 'status' }, st.busy) : undefined,
      st.vaultMove ? notesMoveNotice(st) : undefined].filter(Boolean));
    // Update buttons follow the work in progress without a redraw.
    for (const button of el.querySelectorAll?.('.bn-update') || []) {
      const look = updateLook(button.dataset.part);
      // Its box goes with it: outlined only while nothing is coming.
      const box = button.closest?.('.bn-bin');
      if (box && (box.classList.contains('stale') || box.classList.contains('soon'))) { box.classList.toggle('stale', !look.quiet); box.classList.toggle('soon', look.quiet); }
      button.disabled = !!st.busy;
      button.className = 'bn-badge bn-update ' + (look.quiet ? 'soon' : 'stale');
      button.title = look.title;
      button.replaceChildren(textNode(look.label));
    }
    const node = ui.path.at(-1);
    // Over the parts: what this is, and what to press. Not while a feature is shown: the gecko speaks then.
    timelineView.setIntro(!atParts() ? undefined : binsWorktrees?.hint() ? ['This is the system.', 'Press a job to see what it is changing.'] : binsWorktrees?.isOpen() ? [] : ['This is the system.', 'Press a part to look inside.']);
    mapwrap.classList?.toggle('bn-at-parts', atParts());
    const index = ui.sessionIndex, watching = agentView.readFrom?.() || [];
    // The agents on this computer, a chip each (bins-agents.js); until they are known, whose logs are read.
    const chips = binsAgents?.chips() || [];
    where.replaceChildren(...[
      h('span', { class: 'bn-status-repo' }, st.repo || 'This project'),
      chips.length ? h('span', { class: 'bn-agent-chips', role: 'group', 'aria-label': 'Your agents' }, chips)
        : watching.length ? h('span', { class: 'bn-status-ok' }, 'Watching ' + watching.join(' and ')) : undefined,
      index?.enabled && index.total ? h('span', { class: 'bn-status-idx' }, 'Past sessions indexed · ' + index.total) : undefined,
    ].filter(Boolean));
    canvas.el.setAttribute('aria-label', 'Map of ' + (node ? node.title : st.repo || 'the system') + ', ' + (node ? levelOf(node) : 'system') + ' level');
  }
  // The notes folder changed (an Obsidian vault set, or found): Yamori writes no notes until
  // the person says whether the old folder's notes move (stages.js asked this too).
  function notesMoveNotice(st) {
    const move = st.vaultMove;
    const place = dir => /[\\/]\.yamori[\\/]notes$/.test(dir) ? '.yamori/notes in this project' : st.vault?.dir === dir && st.vault.where ? st.vault.where : dir;
    return h('div', { class: 'bn-notice bn-notes-move', role: 'status' },
      h('p', {}, h('b', {}, 'Your notes folder changed.'), ' Yamori writes no notes until you choose.'),
      h('p', {}, h('span', { title: move.from }, 'Notes are still in ' + place(move.from) + '.'), ' ', h('span', { title: move.to }, 'Move them to ' + place(move.to) + '?'),
        ' Moving copies the notes you wrote in; where both folders have your text, both copies are kept, and Yamori’s own notes are rewritten there. The old folder is renamed, not deleted. Keep leaves them where they are; new notes go to the new folder.'),
      h('div', { class: 'bn-notes-move-row' },
        h('button', { type: 'button', class: 'bn-btn sm primary', data: { bins: 'notesMove' } }, 'Move notes'),
        h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'notesKeep' } }, 'Keep where they are')));
  }
  const levelWords = node => node.kind === 'job' ? 'stages of ' + node.title : node.kind === 'group' ? node.title : node.title;

  // --- moving between levels ---
  function remember() {
    if (ui.goNote) { ui.goNote = undefined; chrome(); }
    const value = webState.get() || {};
    webState.set({ ...value, bins: { ...(value.bins || {}), path: ui.path.map(node => ({ key: node.key, kind: node.kind, title: node.title, part: node.part, stage: node.stage, position: node.position, ref: node.ref, stageIndex: node.stageIndex, index: node.index, inner: node.inner, file: node.file, lines: node.lines, shape: node.shape, what: node.what, level: node.level })) } });
    const job = ui.path.find(node => node.kind === 'job'), stage = ui.path.find(node => node.kind === 'stage');
    if (job) send('map/locate', { req: 0, part: job.part, ...(stage ? { stage: stage.stage } : {}) });
  }
  const nodeOf = item => item.kind === 'flow' ? { key: item.key, kind: 'part', title: item.type || item.title, part: item.part, stage: item.stage, ref: item.own, stageIndex: item.stageIndex, what: item.gist }
    : ({ key: item.key, kind: item.kind, title: item.kind === 'step' && item.symbol ? item.symbol : item.title, part: item.part, stage: item.stage, position: item.position, ref: item.ref, stageIndex: item.stageIndex, index: item.index,
    inner: item.inner, file: item.file, lines: item.lines, shape: item.shape, what: item.kind === 'step' ? item.what || item.title : undefined, symbol: item.kind === 'step' ? item.symbol : undefined, byHand: item.kind === 'step' ? item.byHand : undefined,
    level: item.kind === 'group' ? item.level : undefined, members: item.kind === 'group' ? item.members : undefined });
  async function enter(key, { animate = true } = {}) {
    const frame = ui.frame?.frame, entry = frame?.layout.kids.find(kid => kid.item.key === key);
    if (!entry || ui.animating) return;
    if (entry.item.kind === 'shared') { showUsers(entry.item); return; }
    if (!ENTERABLE.has(entry.item.kind)) return;
    // A part of a class: one that is a class of its own opens; the others show their line.
    if (entry.item.kind === 'flow' && !entry.item.own) { peek(entry.item.file, entry.item.line); announce(entry.item.kicker + ' ' + entry.item.title + ': its line in the code'); return; }
    ui.animating = true;
    const arrived = animate ? await canvas.setView(fitCamera(entry.rect), { animate: true, ms: ENTER_MS }) : true;
    ui.animating = false;
    if (!arrived) return;
    arrive([...ui.path, nodeOf(entry.item)], { enter: animate && !reducedMotion() });
  }
  // The map at this path, drawn once.
  function arrive(path, options) {
    const item = path.at(-1);
    ui.path = path;
    ui.focusKey = undefined;
    request(ui.path);
    void canvas.setView({ k: 1, x: 0, y: 0 });
    draw(options);
    if (!item) return;
    remember();
    trackLearning('visit');
    announce('Showing ' + (item.kind === 'job' ? 'the stages of ' + item.title : item.kind === 'stage' ? 'the steps of ' + item.title : item.kind === 'step' && !item.inner ? 'the file for ' + item.symbol : item.title));
    focusFirst();
  }
  // Up to depth (0: the system), animated from where the camera is now.
  function goUp(depth) {
    if (depth >= ui.path.length || ui.animating) return;
    const chain = ui.frame.chain, cam = canvas.view;
    // The frame we land in, seen through the frames below it: compose their maps.
    let T = { s: 1, x: 0, y: 0 };
    for (let index = depth + 1; index < chain.length; index++) { const t = chain[index].T; T = { s: T.s * t.s, x: t.s * T.x + t.x, y: t.s * T.y + t.y }; }
    const from = ui.path[depth];
    ui.path = ui.path.slice(0, depth);
    ui.focusKey = from.key;
    request(ui.path);
    draw();
    void canvas.setView({ k: cam.k * T.s, x: cam.k * T.x + cam.x, y: cam.k * T.y + cam.y });
    ui.animating = true;
    void canvas.setView({ k: 1, x: 0, y: 0 }, { animate: true, ms: ENTER_MS }).then(() => { ui.animating = false; });
    if (reducedMotion()) ui.animating = false;
    remember();
    announce('Showing ' + (ui.path.length ? 'the stages of ' + ui.path.at(-1).title : 'the system'));
    const bin = currentBins().find(node => node.dataset.bin === from.key);
    if (bin) { roving(); bin.focus?.({ preventScroll: true }); }
  }
  const goBack = () => { if (ui.path.length) goUp(ui.path.length - 1); };
  // Back (the arrow, Esc, Alt+←): to the place a function was opened from, one hop at a time, then up a
  // level as before.
  function stepBack() {
    const back = (ui.backStack ||= []).pop();
    if (back) { void goPath(back.keys); return; }
    goBack();
  }
  function focusFirst() { const first = currentBins()[0]; if (first && el.contains?.(doc().activeElement)) first.focus?.({ preventScroll: true }); }
  const doc = () => el.ownerDocument || { activeElement: undefined };
  function showUsers(box) {
    for (const node of currentBins()) node.classList.toggle('uses', box.usedBy.includes(node.dataset.bin.replace(/^job:/, '')));
    announce(box.title + ' is used by ' + box.usedBy.map(id => partOf(id)?.name || id).join(', '));
  }
  // Wheel / pinch past a bin's size enters it; out past the level's fit leaves it.
  // The zoom at which the whole level (its box and files) fits the canvas; 1 when it already does.
  function levelFit() {
    const frame = ui.frame?.frame;
    if (!frame?.R) return 1;
    const rects = [frame.R, ...(frame.files || []).map(file => file.rect)], { w, h: height } = viewport();
    const top = Math.min(...rects.map(r => r.y)), bottom = Math.max(...rects.map(r => r.y + r.h)), left = Math.min(...rects.map(r => r.x)), right = Math.max(...rects.map(r => r.x + r.w));
    return Math.min(1, (height - 24) / Math.max(1, bottom - top + 24), (w - 24) / Math.max(1, right - left + 24));
  }
  function onView(k) {
    zoomLevel.textContent = Math.round(k * 100) + '%';
    ui.beams?.();
    cull();
    placeFileCard();
    placeNote();
    placeWireCard();
    if (!perchGecko.hidden) placeTalk();
    // The bins moved under the geckos at work: they follow, once a frame at most.
    if (party.running && !ui.partyFrame) ui.partyFrame = raf(() => { ui.partyFrame = undefined; syncParty(); });
    if (ui.animating || Date.now() - ui.semanticAt < 400 || !ui.frame) return;
    if (ui.path.length && k < 0.72 * levelFit()) { ui.semanticAt = Date.now(); goBack(); return; }
    const pointer = canvas.pointer, view = canvas.view;
    if (!pointer || k <= 1.05) return;
    const at = { x: (pointer.x - view.x) / view.k, y: (pointer.y - view.y) / view.k };
    const entry = ui.frame.frame.layout.kids.find(kid => at.x >= kid.rect.x && at.x <= kid.rect.x + kid.rect.w && at.y >= kid.rect.y && at.y <= kid.rect.y + kid.rect.h);
    if (entry && entry.item.kind !== 'shared' && k >= 0.82 * fitK(entry.rect)) { ui.semanticAt = Date.now(); void enter(entry.item.key); }
  }

  // --- drag: every bin of the level; a sibling near the dragged bin eases into its place ---
  function move(key, rect) { const node = ui.nodes.get(key); if (node) { node.style.left = rect.x.toFixed(1) + 'px'; node.style.top = rect.y.toFixed(1) + 'px'; } }
  function onDrag(id, dx, dy) {
    const frame = ui.frame?.frame;
    if (!frame) return;
    if (String(id).startsWith('file:')) {
      const entry = (frame.files || []).find(item => item.drag === id);
      if (!entry) return;
      if (!ui.fileDrag || ui.fileDrag.id !== id) ui.fileDrag = { id, x: entry.rect.x, y: entry.rect.y };
      entry.rect.x = ui.fileDrag.x + dx; entry.rect.y = ui.fileDrag.y + dy;
      const node = world.children ? [...world.children].find(item => item.dataset?.id === id) : undefined;
      if (node) { node.style.left = entry.rect.x.toFixed(1) + 'px'; node.style.top = entry.rect.y.toFixed(1) + 'px'; node.classList.add('dragging'); }
      drawLinks(); placeFileCard();
      return;
    }
    if (id === 'sheet') { if (!ui.sheetDrag) ui.sheetDrag = { x: frame.R.x, y: frame.R.y }; frame.R.x = ui.sheetDrag.x + dx; frame.R.y = ui.sheetDrag.y + dy; if (ui.sheet) { ui.sheet.style.left = frame.R.x + 'px'; ui.sheet.style.top = frame.R.y + 'px'; ui.sheet.classList.add('dragging'); } return; }
    let drag = ui.drag;
    if (!drag || drag.id !== id) {
      const entry = frame.layout.kids.find(kid => kid.item.key === id);
      if (!entry) return;
      drag = ui.drag = { id, entry, start: { x: entry.rect.x, y: entry.rect.y }, starts: new Map(frame.layout.kids.map(kid => [kid.item.key, { x: kid.rect.x, y: kid.rect.y }])), swap: undefined };
      ui.nodes.get(id)?.classList.add('dragging');
    }
    const rect = drag.entry.rect;
    rect.x = drag.start.x + dx; rect.y = drag.start.y + dy;
    move(id, rect);
    const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
    let best, distance = Infinity;
    for (const kid of frame.layout.kids) {
      if (kid === drag.entry) continue;
      const at = drag.starts.get(kid.item.key), d = Math.hypot(cx - (at.x + kid.rect.w / 2), cy - (at.y + kid.rect.h / 2));
      if (d < distance) { distance = d; best = kid; }
    }
    const swap = best && distance < Math.min(rect.w, rect.h) * 0.55 ? best : undefined;
    for (const kid of frame.layout.kids) {
      if (kid === drag.entry) continue;
      const to = kid === swap ? drag.start : drag.starts.get(kid.item.key);
      if (kid.rect.x !== to.x || kid.rect.y !== to.y) { kid.rect.x = to.x; kid.rect.y = to.y; move(kid.item.key, kid.rect); }
      ui.nodes.get(kid.item.key)?.classList.toggle('swap-target', kid === swap);
    }
    drag.swap = swap;
    drawLinks();
  }
  function onDrop(id, dx, dy) {
    onDrag(id, dx, dy);
    if (String(id).startsWith('file:')) {
      const frame = ui.frame?.frame, entry = (frame?.files || []).find(item => item.drag === id);
      ui.fileDrag = undefined;
      for (const node of world.children ? [...world.children] : []) node.classList?.remove('dragging');
      if (!entry) return;
      const R = frame.R, place = { x: Math.round((entry.rect.x - R.x) / R.w * 10000), y: Math.round((entry.rect.y - R.y) / R.h * 10000) };
      ui.layout[id] = place;
      const value = webState.get() || {};
      webState.set({ ...value, bins: { ...(value.bins || {}), layout: { ...(value.bins?.layout || {}), [id]: place } } });
      send('layout', { key: 'bins', id, x: place.x, y: place.y });
      announce('Moved ' + (entry.more ? 'the other files' : entry.file.label || entry.file.pattern));
      return;
    }
    if (id === 'sheet') { ui.sheetDrag = undefined; ui.sheet?.classList.remove('dragging'); announce('Moved the file'); return; }
    const drag = ui.drag, frame = ui.frame?.frame;
    ui.drag = undefined;
    if (!drag || !frame) return;
    if (drag.swap) { const at = drag.starts.get(drag.swap.item.key); drag.entry.rect.x = at.x; drag.entry.rect.y = at.y; move(id, drag.entry.rect); }
    for (const node of ui.nodes.values()) node.classList.remove('dragging', 'swap-target');
    for (const kid of drag.swap ? [drag.entry, drag.swap] : [drag.entry]) savePlace(frame.layout, kid);
    drawLinks();
    announce('Moved ' + drag.entry.item.title + (drag.swap ? ', swapped with ' + drag.swap.item.title : ''));
  }
  function savePlace(layout, kid) {
    const inner = layout.inner, key = layout.container + '>' + kid.item.key;
    const place = { x: Math.round((kid.rect.x - inner.x) / inner.w * 10000), y: Math.round((kid.rect.y - inner.y) / inner.h * 10000) };
    ui.layout[key] = place;
    const value = webState.get() || {};
    webState.set({ ...value, bins: { ...(value.bins || {}), layout: { ...(value.bins?.layout || {}), [key]: place } } });
    send('layout', { key: 'bins', id: key, x: place.x, y: place.y });
  }
  // Reset layout: every saved place in this project goes; the level stays where it is.
  function resetLayout({ quiet = false } = {}) {
    // Inside a class the diagram's boxes are what you see: they go back too.
    if (!insideBox.hidden && insideUi.mapInside && !quiet) inside.click('inReset', {}, drawInside);
    ui.layout = {};
    const value = webState.get() || {};
    webState.set({ ...value, bins: { ...(value.bins || {}), layout: {} } });
    if (!quiet) send('layout', { key: 'bins', reset: true });
    draw();
    void canvas.setView({ k: 1, x: 0, y: 0 }, { animate: true, ms: 200 });
    announce('Layout reset to the default grid');
  }

  // --- inside a class: the same diagram as the layered map (step through, parts, look inside) ---
  const insideUi = {};
  const inside = createInsideView({ h, s: env.s, act: env.act, link: env.link, muted: env.muted, spacer: env.spacer, plural, fileName: env.fileName || (file => String(file).split('/').pop()),
    flowText: env.flowText, createCanvas, layeredLayout: env.layeredLayout, pathOf, root: env.root || el, ui: insideUi, announce, docked: true });
  const insideKey = node => isClass(node) ? node.ref : undefined;
  function rowsOf(part) {
    const payload = data.steps[part];
    return payload ? Object.entries(payload.stages || {}).flatMap(([stage, rows]) => rows.map(row => ({ ...row, file: payload.files[row.f], stage }))) : [];
  }
  function insideCtx(node) {
    const part = node.part, rows = rowsOf(part), layouts = data.sys[part]?.layouts || {}, key = ref => 'map:' + part + ':inside:' + ref;
    return { layers: data.layers[part]?.layers || {}, rev: data.layers[part]?.rev,
      placeOf: ref => { const row = rows.find(item => item.file + '#' + item.symbol === ref); return row ? { file: row.file, line: row.line_start || 1, end: row.line_end || '' } : { file: ref.split('#')[0], line: anatomyOf({ part, ref })?.initLine || 1 }; },
      stepOf: ref => rows.find(row => row.file + '#' + row.symbol === ref),
      methodsOf: ref => rows.filter(row => row.kind === 'method' && row.owner === ref.split('#').pop() && row.file === ref.split('#')[0]),
      saved: ref => ui.insideLayouts?.[key(ref)] ?? layouts[key(ref)],
      save: (ref, all) => { (ui.insideLayouts ||= {})[key(ref)] = all; send('layout', Object.keys(all).length ? { key: key(ref), all } : { key: key(ref), reset: true }); },
      fullButton: () => undefined };
  }
  // The class's own row above the diagram: what it is, its pseudocode, its methods.
  function classRow(node) {
    const methods = methodsOf(node);
    return h('header', { class: 'bn-classrow' },
      h('div', { class: 'bn-classrow-head' }, h('div', {}, h('span', { class: 'bn-kicker' }, 'Class'), h('h2', { class: 'bn-classname' }, node.title)),
        node.position !== undefined ? h('div', { class: 'bn-actions' },
          h('button', { type: 'button', class: 'bn-btn', data: { bins: 'logicOpen' } }, 'Rules'),
          h('button', { type: 'button', class: 'bn-btn', data: { bins: 'classDoc' } }, 'Pseudocode')) : undefined),
      node.what ? h('p', { class: 'bn-classwhat' }, node.what) : undefined,
      methods.length ? h('div', { class: 'bn-methods', role: 'group', 'aria-label': 'Methods of ' + node.title }, h('span', { class: 'bn-kicker' }, 'Methods'),
        methods.map(item => h('button', { type: 'button', class: 'bn-method', data: { bins: 'method', part: item.part, stage: item.stage, key: item.key }, title: item.gist || '' }, item.symbol + '()'))) : undefined);
  }
  function drawInside() {
    const node = ui.path.at(-1), key = insideKey(node);
    const mapVisible = !ui.health && !ui.list && !ui.planView;
    const on = !!key && mapVisible;
    insideBox.hidden = !on;
    mapButton.setAttribute('aria-controls', on ? 'bn-class-inspector' : 'bn-map-canvas');
    canvas.el.hidden = !mapVisible || on;
    noteLayer.hidden = !mapVisible;
    zoom.hidden = canvas.el.hidden || isLeaf(node);
    legend.hidden = zoom.hidden;
    if (legend.hidden) { legend.open = false; hideBranchCard(); }
    branchPanel.hidden = !mapVisible || !ui.branch;
    dockBranch();
    if (!on) { if (insideUi.mapInside) { insideUi.mapInside = undefined; inside.reset(); } return; }
    if (insideUi.mapInside?.root !== key || insideUi.mapInside.part !== node.part) { insideUi.mapInside = { part: node.part, stage: node.stage, position: node.position, root: key, trail: [] }; inside.reset(); }
    const body = data.layers[node.part] ? inside.view(insideCtx(node)) : [h('p', { class: 'bn-muted bn-inside-wait', role: 'status' }, 'Reading the class from its code…')];
    insideBox.replaceChildren(classRow(node), ...[body].flat(Infinity).filter(Boolean));

  }
  // A method from the class row: its step's file, wherever its stage is.
  // Another stage of this part, with one of its steps lit.
  // The open AI call's run: its stage, with every box of the run in view.
  async function showRun() {
    const run = ui.ai.card?.run, call = run?.stops?.find(stop => stop.role === 'call');
    if (!call) return;
    // The deepest level that shows every step: the call's stage, its part's stages, or all the parts.
    await goRunLevel(run.stops);
    fitRun(run.stops);
    announce('The run of ' + call.symbol + ': ' + run.stops.length + ' steps, numbered on the map');
  }
  // The deepest level that shows every one of these steps: their stage, their part's stages, or all the parts.
  async function goRunLevel(stops) {
    const first = stops[0], parts = new Set(stops.map(stop => stop.part)), stages = new Set(stops.map(stop => stop.part + '|' + stop.stage));
    const keys = parts.size > 1 ? [] : stages.size > 1 ? ['job:' + first.part] : ['job:' + first.part, 'stage:' + first.stage];
    if (ui.path.map(node => node.key).join('|') !== keys.join('|')) await goPath(keys);
    drawLinks();
  }
  // Steps a sentence of the account points at: in view together, their boxes flashed.
  async function showRunSteps(numbers) {
    const run = ui.ai.card?.run, stops = numbers.map(n => run?.stops?.[n - 1]).filter(Boolean);
    if (!stops.length) return;
    await goRunLevel(stops);
    fitRun(stops);
    const keys = [...new Set(stops.map(stop => binsAi.runTarget(stop)?.item.key).filter(Boolean))];
    flash(keys, 'Steps ' + binsAi.runLabel(numbers));
    for (const key of keys) ui.nodes.get(key)?.classList.add('flash');
  }
  // The part of the canvas the AI panel covers (it may lie over the map's right edge), kept free.
  function panelCover() {
    const edge = canvas.el.getBoundingClientRect?.(), side = !aiPanel.hidden ? aiPanel.getBoundingClientRect?.() : undefined;
    return edge && side?.width ? Math.max(0, edge.right - side.left) : 0;
  }
  function fitRun(stops) {
    const rects = stops.map(stop => binsAi.runTarget(stop)?.rect).filter(Boolean);
    if (!rects.length) return;
    const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y));
    const box = { x, y, w: Math.max(...rects.map(r => r.x + r.w)) - x, h: Math.max(...rects.map(r => r.y + r.h)) - y };
    canvas.fit(box, { animate: !reducedMotion(), maxK: Math.max(0.6, canvas.view.k), minK: 0.4, padding: 40, right: panelCover() });
  }
  // One step of the run: its stage, the step lit; the run stays numbered.
  async function showRunStop(part, stage, ref) {
    if (!part || !stage) return;
    const level = ui.path.at(-1);
    if (!(level?.kind === 'stage' && level.part === part && level.stage === stage)) await goPath(['job:' + part, 'stage:' + stage]);
    const target = ref && binsAi.runTarget({ part, stage, ref });
    if (!target) return;
    canvas.reveal(target.rect, { margin: 24, right: panelCover() });
    flash([target.item.key], 'Here');
    ui.nodes.get(target.item.key)?.classList.add('flash');
  }
  async function showStepIn(part, stage, key) {
    const job = ui.path.find(node => node.kind === 'job'), stageItem = stagesOf(part).find(item => item.stage === stage);
    if (!job || !stageItem) return;
    goUp(ui.path.indexOf(job) + 1);
    ui.animating = false;
    await enter(stageItem.key, { animate: false });
    flash([key], 'Here');
    ui.nodes.get(key)?.classList.add('flash');
  }
  async function openMethod(part, stage, key) {
    const job = ui.path.find(node => node.kind === 'job'), stageItem = stagesOf(part).find(item => item.stage === stage);
    if (!job || !stageItem) return;
    goUp(ui.path.indexOf(job) + 1);
    ui.animating = false;
    await enter(stageItem.key, { animate: false });
    await enter(key, { animate: false });
  }

  // --- the plan on the map: bins a plan step will change get a dashed "will change" mark,
  // rolled up to their stage and job; a touched stage lists the plan steps that land there ---
  const planSteps = () => ui.showPlan && data.plan?.plan?.steps || [];
  // Bin key → the plan steps that touch it (a step, its inner-step parents, its stage, its job).
  function plannedMap() {
    const map = new Map(), add = (key, step) => { const list = map.get(key) || []; if (!list.includes(step)) list.push(step); map.set(key, list); };
    for (const step of planSteps()) for (const place of step.places || []) {
      add('job:' + place.part, step); add('stage:' + place.stage, step);
      const payload = data.steps[place.part], rows = payload?.stages?.[place.stage] || [], refOf = row => payload.files[row.f] + '#' + row.symbol;
      let row = rows.find(item => item.position === place.position);
      if (!row && place.symbol) add('step:' + step.file + '#' + place.symbol, step);
      for (let guard = 0; row && guard < 12; guard++) { add('step:' + refOf(row), step); row = row.parent ? rows.find(item => refOf(item) === row.parent) : undefined; }
    }
    return map;
  }
  const plannedCount = item => (ui.planned.get(item.key) || []).length;
  const plannedIn = (part, stage) => planSteps().filter(step => (step.places || []).some(place => place.part === part && (stage === undefined || place.stage === stage)));
  const planStepEl = step => planCard(step, { openPlan: true });
  // One plan step, calm by default: its number, title, file and a line of the change; open
  // it (click) for the whole change, the why, its pseudocode, your note and the actions.
  // The same words, however spaced or cased (a plan-mode step's title is often its change).
  const sameWords = (a, b) => String(a || '').replace(/\s+/g, ' ').trim().toLowerCase() === String(b || '').replace(/\s+/g, ' ').trim().toLowerCase();
  function planCard(step, { openPlan = false, show = false } = {}) {
    const steps = data.plan?.plan?.steps || [], number = steps.indexOf(step) + 1, kit = planKit(), kind = kit?.proposalKind ? kit.proposalKind(step) : 'change';
    const open = !!ui.planOpen?.has(step.id);
    const card = h('details', { class: 'bn-pl-card change-' + kind + (step.status === 'done' ? ' done' : ''), data: { plancard: step.id }, open: open || undefined },
      h('summary', { class: 'bn-pl-sum' },
        h('span', { class: 'bn-pl-num', 'aria-hidden': 'true' }, String(number || '•')),
        h('span', { class: 'bn-pl-sumtext' },
          h('b', { class: 'bn-pl-steptitle' }, step.title || 'A plan step'),
          h('span', { class: 'bn-pl-where' }, h('span', { class: 'bn-kind change-' + kind }, ({ add: '+ Add', remove: '− Remove' }[kind] || '~ Change')), ' ' + (step.file || '').split('/').pop() + (step.startLine && !step.newFile ? ' · ' + step.startLine + (step.endLine && step.endLine !== step.startLine ? '–' + step.endLine : '') : step.newFile ? ' · new file' : '') + (step.after ? ' · pseudocode' : '') + (step.note ? ' · note' : '')),
          open || sameWords(step.change, step.title) ? undefined : h('span', { class: 'bn-pl-preview' }, step.change || '')),
        h('span', { class: 'bn-badge ' + (step.status === 'done' ? 'changed' : 'planned') }, step.status === 'done' ? 'done' : step.status === 'skipped' ? 'skipped' : 'to do')),
      open ? h('div', { class: 'bn-pl-cardbody' }, planStepBody(step, { openPlan, show })) : undefined);
    return card;
  }
  // A plan step's body: the change, the why, its proposed
  // pseudocode (a diff against today's, from Generate pseudocode), your note, and actions.
  function planStepBody(step, { openPlan = false, show = false } = {}) {
    const busy = data.plan?.busy, draft = ui.planDrafts?.[step.id];
    return [
      step.change && !sameWords(step.change, step.title) ? rich(h('div', { class: 'bn-sum' }), step.change) : undefined,
      step.why ? h('div', { class: 'bn-by' }, 'Why: ' + step.why) : undefined,
      step.after ? planPseudocodeEl(step) : undefined,
      step.note ? h('p', { class: 'bn-plan-note' }, h('span', { class: 'bn-kicker' }, shell().terminalChat ? 'Your comment' : 'Your note'), ' ', step.note) : undefined,
      ui.planNoting === step.id ? h('div', { class: 'bn-plan-noteedit' },
        h('textarea', { data: { plannote: step.id }, rows: '2', 'aria-label': 'Your note on ' + (step.title || 'this step'), placeholder: shell().terminalChat ? 'Your comment (goes to your agent\u2019s prompt in the terminal)' : 'Your note (kept with the plan)' }, draft ?? ''),
        h('div', { class: 'bn-actions' }, h('button', { type: 'button', class: 'bn-btn sm primary', data: { bins: 'planNoteSave', step: step.id }, disabled: !(draft || '').trim() || undefined }, step.note ? 'Add to note' : 'Save note'),
          h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'planNoteCancel' } }, 'Cancel'))) : undefined,
      h('div', { class: 'bn-plan-actions' },
        step.file ? jumpButton(step.file, step.startLine || 1, step.endLine || '', range(step.file, step.startLine, step.endLine) + (step.newFile ? ' (new file)' : ''), { class: 'bn-file bn-chipbtn', title: 'Peek at the code' }) : undefined,
        h('span', { class: 'bn-spacer' }),
        ui.planNoting === step.id ? undefined : h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'planNote', step: step.id } }, step.note ? 'Add to note' : 'Add a note'),
        h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'planDetail', step: step.id }, disabled: busy ? true : undefined, title: 'Preview this change as pseudocode (one small AI request)' }, step.after ? 'Regenerate pseudocode' : 'Generate pseudocode'),
        show && (step.places || []).length ? h('button', { type: 'button', class: 'bn-link', data: { bins: 'planShow', step: step.id } }, 'Show on the map') : undefined,
        openPlan ? h('button', { type: 'button', class: 'bn-link', data: { bins: 'openPlan', step: step.id } }, 'Open the plan') : undefined)];
  }
  // Proposed pseudocode, marked against today's: + added, ~ changed; L-numbers peek at the code.
  function planPseudocodeEl(step) {
    const kit = planKit(), diff = kit?.planPseudocodeDiff ? kit.planPseudocodeDiff(step.after, step) : { lines: String(step.after).split(/\r?\n/).map(text => ({ text, change: '' })), removed: 0 };
    const rows = [];
    let number = 0;
    for (const { text: raw, change } of diff.lines) {
      if (!raw.trim()) continue;
      if (/^##\s/.test(raw)) { rows.push(h('div', { class: 'bn-pp-heading' }, raw.replace(/^##\s*/, ''))); continue; }
      const match = raw.match(/^L(\d+)(?:[–-](\d+))?\s+(.*)$/), clean = match ? match[3] : raw;
      const marker = match && !step.newFile ? jumpButton(step.file, match[1], match[2] || '', 'L' + match[1] + (match[2] ? '–' + match[2] : ''), { class: 'bn-pp-src', title: 'Peek at this code' }) : h('span', { class: 'bn-num' }, String(++number));
      const row = h('div', { class: 'bn-pp-line' + (change ? ' diff-' + change : '') }, h('span', { class: 'bn-pp-sign', 'aria-label': change === 'add' ? 'Added line' : change === 'change' ? 'Changed line' : undefined }, change === 'add' ? '+' : change === 'change' ? '~' : ''), marker);
      const body = h('span', { class: 'bn-pp-body' });
      body.style.paddingInlineStart = Math.min(clean.length - clean.trimStart().length, 32) * 0.5 + 'em';
      rich(body, clean.trimStart());
      row.append(body);
      rows.push(row);
    }
    const shown = rows.slice(0, 12), more = rows.slice(12);
    return h('div', { class: 'bn-pp', data: { wheel: 'own' }, 'aria-label': 'Proposed pseudocode for ' + (step.title || 'this step') },
      h('div', { class: 'bn-pp-title' }, h('span', {}, '❯ proposed pseudocode'), diff.removed ? h('span', { class: 'bn-hint' }, diff.removed + (diff.removed === 1 ? ' line removed' : ' lines removed')) : undefined),
      shown, more.length ? h('details', { class: 'bn-pp-more' }, h('summary', {}, 'Show ' + more.length + ' more lines'), more) : undefined);
  }
  // Proposed pseudocode being written (Generate pseudocode): its progress, or what went wrong.
  function planBusyEl() {
    const busy = data.plan?.busy, error = data.plan?.error;
    if (busy) return h('div', { class: 'bn-plan-busy', role: 'status' }, h('span', { class: 'bn-pulse', 'aria-hidden': 'true' }), busy.text || 'Writing proposed pseudocode…');
    if (error) return h('p', { class: 'bn-notice error', role: 'alert' }, error);
    return undefined;
  }
  function planToggle() {
    const plan = data.plan?.plan;
    if (!plan?.steps?.length) return undefined;
    return h('button', { type: 'button', class: 'bn-btn sm bn-plan-toggle', data: { bins: 'planView' }, 'aria-pressed': String(!!ui.planView), title: 'The plan on its own canvas: ' + (plan.goal || '') },
      h('span', { class: 'bn-plan-dot', 'aria-hidden': 'true' }), 'Plan · ' + plural(plan.steps.length, 'step'));
  }

  // --- the Plan view: its own canvas (plan-canvas.js: planIdeaGraph and
  // planCanvasLayout): each idea of the plan, tied to the files it changes;
  // file cards tinted by kind (add, change, remove) with their step numbers; a file or an
  // idea lists its plan steps beside the canvas, each one a click from its bin on the map ---
  const planKit = () => typeof planCanvasLayout === 'function' ? { proposalKind, planIdeaGraph, planFileHeight, planFilePathLines, planCanvasLayout, planPseudocodeDiff: typeof planPseudocodeDiff === 'function' ? planPseudocodeDiff : undefined } : typeof require === 'function' ? require('./plan-canvas') : undefined;
  let planScene;
  function planCanvasScene() {
    if (planScene) return planScene;
    const view = createCanvas({ h, s: env.s, html: true, label: 'The plan', minZoom: 0.15, maxZoom: 3, reducedMotion,
      onDrag: (id, dx, dy) => planDrag(id, dx, dy), onDrop: id => planDrop(id), onTap: () => { ui.planPick = undefined; drawPlanView(); } });
    const links = svgNode('svg', { class: 'bn-pl-links', 'aria-hidden': 'true', width: 1, height: 1 });
    const nodes = h('div', { class: 'bn-pl-nodes', role: 'list', 'aria-label': 'Files and ideas of the plan' });
    view.world.append(links, nodes);
    planScene = { view, links, nodes, offsets: {}, ideaOffsets: {}, fitted: '' };
    return planScene;
  }
  const planNumbers = plan => { const map = new Map(); (plan.steps || []).forEach((step, index) => { if (step.file) map.set(step.file, [...(map.get(step.file) || []), index + 1]); }); return map; };
  function drawPlanView() {
    const plan = data.plan?.plan, kit = planKit(), on = !!ui.planView && !!plan?.steps?.length && !!kit;
    planBox.hidden = !on;
    if (!on) { if (ui.planView && !plan?.steps?.length) ui.planView = false; return; }
    canvas.el.hidden = true; listBox.hidden = true; insideBox.hidden = true;
    const scene = planCanvasScene(), known = Object.values(data.steps).flatMap(payload => payload?.files || []);
    const graph = kit.planIdeaGraph({ ...plan, dismissed: [] }, known);
    const layout = kit.planCanvasLayout(graph, { offsets: scene.offsets, ideaOffsets: scene.ideaOffsets });
    scene.graph = graph; scene.layout = layout;
    const numbers = planNumbers(plan), pick = ui.planPick;
    const ideaOf = id => graph.ideas.find(idea => idea.id === id);
    const related = pick?.idea ? new Set(ideaOf(pick.idea)?.files || []) : pick?.file ? new Set([pick.file]) : undefined;
    const nodes = [];
    for (const file of graph.files) {
      const rect = layout.files[file.id], steps = plan.steps.filter(step => step.file === file.id), kind = steps.length ? kit.proposalKind(steps) : '';
      const list = numbers.get(file.id) || [];
      const card = h('div', { class: ['bn-pl-file', kind ? 'change-' + kind : 'reference', pick?.file === file.id ? 'on' : '', related && !related.has(file.id) ? 'faded' : ''].filter(Boolean).join(' '), role: 'listitem', tabindex: '0',
        data: { drag: 'file:' + file.id, planfile: file.id }, 'aria-label': file.id + ', ' + (steps.length ? plural(steps.length, 'change') + ', plan steps ' + list.join(', ') : 'referenced, unchanged') },
        list.length ? h('span', { class: 'bn-pl-badge' }, list.length > 2 ? list.length + ' changes' : list.join(',')) : undefined,
        h('b', { class: 'bn-pl-name' }, file.id.split('/').pop()),
        h('span', { class: 'bn-pl-path' }, kit.planFilePathLines(file.id).join('')),
        h('span', { class: 'bn-pl-caption' }, steps.some(step => step.newFile) ? '+ New file · ' + plural(steps.length, 'change') : steps.length ? plural(steps.length, 'change') : 'Referenced · unchanged'));
      place(card, rect);
      nodes.push(card);
    }
    for (const idea of graph.ideas) {
      const rect = layout.ideas[idea.id];
      const tag = h('div', { class: ['bn-pl-idea', 'change-' + idea.kind, pick?.idea === idea.id ? 'on' : '', related && pick?.idea !== idea.id && !idea.files.some(file => related.has(file)) ? 'faded' : ''].filter(Boolean).join(' '), role: 'listitem', tabindex: '0',
        data: { drag: 'idea:' + idea.id, planidea: idea.id }, title: idea.title + '\n' + idea.files.join(', '), 'aria-label': idea.title + ', changes ' + idea.files.join(', ') },
        // At most three lines in its box; the whole title is its tooltip and accessible name.
        h('span', { class: 'bn-pl-ideatext' }, idea.title));
      place(tag, rect);
      nodes.push(tag);
    }
    scene.nodes.replaceChildren(...nodes);
    drawPlanLinks();
    const side = planSide(plan, graph, pick);
    // Delete asks first, in place: the plan, its notes and its pseudocode go for good.
    const deleting = ui.planDeleting === plan.id;
    const head = h('div', { class: 'bn-pl-head' },
      h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'planClose' }, title: 'Back to the map (Esc)' }, icon('M15 6l-6 6 6 6', 14), 'Back to the map'),
      h('div', { class: 'bn-pl-goal' }, h('span', { class: 'bn-kicker' }, plan.origin === 'native' ? 'Plan · from your agent\'s plan mode' : 'Plan'), h('b', {}, plan.goal || 'The plan')),
      h('span', { class: 'bn-spacer' }),
      ...(deleting
        ? [h('span', { class: 'bn-pl-confirm', role: 'alert' }, 'Delete this plan? Its steps, notes and pseudocode are removed; your code is not touched.'),
          h('button', { type: 'button', class: 'bn-btn sm danger', data: { bins: 'planDeleteYes', plan: plan.id } }, 'Delete'),
          h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'planDeleteNo' } }, 'Keep it')]
        // Where there is an agent's terminal to do it (VS Code; the browser map has none).
        : [shell().canApprovePlan && plan.steps.some(step => step.status === 'todo') ? h('button', { type: 'button', class: 'bn-btn sm primary', data: { bins: 'planApprove', plan: plan.id }, title: plan.approved ? 'Your agent was told to do this plan. Press to tell it again.' : 'Tells your agent in the terminal to do this plan' }, plan.approved ? 'Approved · tell it again' : 'Approve & implement') : undefined,
          h('button', { type: 'button', class: 'bn-btn sm danger', data: { bins: 'planDelete' }, title: 'Delete this plan (asks first)' }, 'Delete plan')]));
    // Narrow: the canvas on top, the steps under it (each gets the full width).
    const wide = (planBox.clientWidth || el.clientWidth || 1200) >= 1100;
    planBox.replaceChildren(head, h('div', { class: 'bn-pl-split' + (wide ? '' : ' stacked') }, h('div', { class: 'bn-pl-canvas' }, scene.view.el), side));
    const sig = plan.id + ':' + graph.files.length + ':' + graph.ideas.length;
    if (scene.fitted !== sig) { scene.fitted = sig; raf(() => raf(() => fitPlan())); }
  }
  function fitPlan() {
    const scene = planScene; if (!scene?.layout) return;
    const all = [...Object.values(scene.layout.files), ...Object.values(scene.layout.ideas)];
    if (!all.length) return;
    const x = Math.min(...all.map(r => r.x)) - 40, y = Math.min(...all.map(r => r.y)) - 40;
    // Readable first (never below 0.9), centred on the files the plan changes; pan for the rest.
    const bounds = { x, y, w: Math.max(...all.map(r => r.x + r.w)) - x + 40, h: Math.max(...all.map(r => r.y + r.h)) - y + 40 };
    const { w, h: height } = scene.view.size(), whole = Math.min(1.1, (w - 32) / bounds.w, (height - 32) / bounds.h);
    // The files and their labels together, when they fit readably (no label cut at the edge).
    if (whole >= 0.75) { scene.view.centre(bounds, { k: whole }); return; }
    const k = Math.max(0.9, whole);
    const files = Object.values(scene.layout.files), fx = Math.min(...files.map(r => r.x)), fy = Math.min(...files.map(r => r.y));
    const centre = files.length ? { x: fx, y: fy, w: Math.max(...files.map(r => r.x + r.w)) - fx, h: Math.max(...files.map(r => r.y + r.h)) - fy } : bounds;
    scene.view.centre(centre, { k });
  }
  function drawPlanLinks() {
    const scene = planScene; if (!scene) return;
    const paths = [];
    for (const idea of scene.graph.ideas) for (const file of idea.files) {
      const a = scene.layout.ideas[idea.id], b = scene.layout.files[file]; if (!a || !b) continue;
      paths.push(svgNode('line', { class: 'bn-pl-link' + (idea.steps.some(step => step.file === file) ? '' : ' reference') + (ui.planPick?.idea === idea.id || ui.planPick?.file === file ? ' on' : ''), x1: a.x + a.w / 2, y1: a.y + a.h / 2, x2: b.x + b.w / 2, y2: b.y + b.h / 2 }));
    }
    scene.links.replaceChildren(...paths);
  }
  // From an agent's plan mode: what you asked, what it decided on its own and why it says so
  // (core problems/plan-review.ts). Facts with their sources: the plan's own line, the agent's own words.
  function planReviewEl(review) {
    if (!review) return undefined;
    // The agent's own words as a quote; the plan's own line as code (each says where it is from).
    const quote = (who, text) => h('blockquote', { class: 'bn-pl-quote' }, h('span', { class: 'bn-pl-from' }, who), text);
    const line = text => h('div', { class: 'bn-pl-line' }, h('span', { class: 'bn-pl-from' }, 'In the plan'), h('code', {}, text));
    const decided = (review.decided || []).map(item => h('li', { class: 'bn-pl-decision' },
      h('p', { class: 'bn-pl-behaviour' }, item.behaviour),
      h('p', { class: 'bn-pl-asked' }, item.asked || 'Your request didn’t mention this.'),
      line(item.line),
      item.quote ? quote('It said', item.quote) : undefined));
    const reasons = (review.reasons || []).map(item => h('li', { class: 'bn-pl-reason' }, quote('It said', item.quote), line(item.line)));
    const said = review.model ? [] : (review.said || []).map(text => h('li', { class: 'bn-pl-reason' }, quote('It said', text)));
    if (!review.asked && !decided.length && !reasons.length && !said.length) return undefined;
    const part = (title, body) => h('div', { class: 'bn-pl-rpart' }, h('h4', { class: 'bn-pl-rhead' }, title), body);
    return h('section', { class: 'bn-pl-review', 'aria-label': 'What the plan decided' },
      review.asked ? part('You asked', h('p', { class: 'bn-pl-request' }, review.asked)) : undefined,
      decided.length ? part('It decided on its own', h('ul', { class: 'bn-pl-rlist' }, decided))
        : review.model ? part('It decided on its own', h('p', { class: 'bn-pl-asked' }, 'Nothing beyond your request.')) : undefined,
      reasons.length ? part('Why it says so', h('ul', { class: 'bn-pl-rlist' }, reasons)) : undefined,
      said.length ? part('It said', h('ul', { class: 'bn-pl-rlist' }, said)) : undefined);
  }
  // Beside the canvas: the plan's summary and numbered steps, or the picked file's or idea's.
  function planSide(plan, graph, pick) {
    const steps = pick?.file ? plan.steps.filter(step => step.file === pick.file) : pick?.idea ? (graph.ideas.find(idea => idea.id === pick.idea)?.steps || []) : plan.steps;
    const title = pick?.file ? pick.file : pick?.idea ? graph.ideas.find(idea => idea.id === pick.idea)?.title : 'The plan, step by step';
    return h('aside', { class: 'bn-pl-side', data: { wheel: 'own' }, 'aria-label': title },
      // An agent's plan: whether a model listed its steps or they were matched by file name.
      h('div', { class: 'bn-kicker' }, pick ? (pick.file ? 'File' : 'Idea') + ' · ' + plural(steps.length, 'step') : plural(plan.steps.length, 'step') + ({ model: ' · listed by AI', rules: ' · matched by file name' }[plan.stepsBy] || '')),
      h('h3', { class: 'bn-pl-title' }, title),
      planBusyEl(),
      !pick && plan.summary ? h('details', { class: 'bn-pl-summary' }, h('summary', {}, 'What the plan does'), rich(h('p', { class: 'bn-sum' }), plan.summary)) : undefined,
      !pick ? planReviewEl(plan.review) : undefined,
      h('div', { class: 'bn-pl-steps', role: 'list' }, steps.map(step => h('div', { class: 'bn-pl-step', role: 'listitem' }, planCard(step, { show: true })))),
      !pick && plan.unmapped?.length ? h('details', { class: 'bn-pl-unmapped' }, h('summary', {}, plural(plan.unmapped.length, 'change') + ' not on the map'),
        h('ul', {}, plan.unmapped.map(text => h('li', {}, text)))) : undefined);
  }
  function planDrag(id, dx, dy) {
    const scene = planScene; if (!scene?.layout) return;
    const [kind, key] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
    const rect = kind === 'file' ? scene.layout.files[key] : scene.layout.ideas[key]; if (!rect) return;
    scene.drag ||= { id, x: rect.x, y: rect.y, ideas: kind === 'file' ? scene.graph.ideas.filter(idea => idea.files.includes(key)).map(idea => ({ id: idea.id, x: scene.layout.ideas[idea.id].x, y: scene.layout.ideas[idea.id].y, weight: 1 / idea.files.length })) : [] };
    rect.x = scene.drag.x + dx; rect.y = scene.drag.y + dy;
    const node = [...scene.nodes.children].find(item => item.dataset.drag === id); if (node) { node.style.left = rect.x + 'px'; node.style.top = rect.y + 'px'; }
    // Ideas tied to a dragged file follow it, by how many files they tie.
    for (const idea of scene.drag.ideas) { const r = scene.layout.ideas[idea.id]; r.x = idea.x + dx * idea.weight; r.y = idea.y + dy * idea.weight; const tag = [...scene.nodes.children].find(item => item.dataset.drag === 'idea:' + idea.id); if (tag) { tag.style.left = r.x + 'px'; tag.style.top = r.y + 'px'; } }
    drawPlanLinks();
  }
  function planDrop(id) {
    const scene = planScene; if (!scene?.layout) return;
    const [kind, key] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
    if (kind === 'file') { scene.offsets[key] = { x: scene.layout.files[key].x, y: scene.layout.files[key].y }; for (const idea of scene.drag?.ideas || []) scene.ideaOffsets[idea.id] = { x: scene.layout.ideas[idea.id].x, y: scene.layout.ideas[idea.id].y }; }
    else scene.ideaOffsets[key] = { x: scene.layout.ideas[key].x, y: scene.layout.ideas[key].y };
    scene.drag = undefined;
  }
  function openPlanView(on = !ui.planView) {
    ui.planView = on; ui.planPick = undefined; ui.planDeleting = undefined;
    if (on && ui.health) toggleHealth(false);
    if (on && ui.list) toggleList(false);
    syncMode();
    planToggleSync();
    if (on) { drawPlanView(); announce('Showing the plan: ' + (data.plan?.plan?.goal || '')); }
    else { planBox.hidden = true; announce('Back to the map'); }
  }
  const planToggleSync = () => { for (const node of el.querySelectorAll?.('.bn-plan-toggle') || []) node.setAttribute('aria-pressed', String(!!ui.planView)); };
  // From a step: close the plan and go to the bin it lands on.
  async function showPlanStep(id) {
    const step = data.plan?.plan?.steps?.find(item => item.id === id), place = step?.places?.[0];
    if (!place) return;
    openPlanView(false);
    const hit = { part: place.part, stage: place.stage, position: place.position, file: step.file, symbol: place.symbol };
    await goPath(keysForStep(hit));
  }

  // --- the list view ---
  function listItem(item, path, children) {
    const marks = [item.here ? 'you are here' : '', item.stale ? 'needs update' : ''].filter(Boolean).join(', ');
    return h('li', { role: 'treeitem', 'aria-expanded': children ? 'true' : undefined },
      h('button', { type: 'button', class: 'bn-list-go', data: { bins: 'listGo', path: JSON.stringify(path) } }, kicker(item) ? h('span', { class: 'bn-kicker' }, kicker(item)) : undefined, ' ', item.title,
        marks ? h('span', { class: 'bn-badge' + (item.here ? ' here' : ' stale') }, marks) : undefined),
      children && children.length ? h('ul', { role: 'group' }, children) : undefined);
  }
  function drawList() {
    if (!ui.list) return;
    for (const part of partsList()) { want('system', { part: part.id }); want('steps', { part: part.id }); }
    const jobs = jobsOf().map(job => listItem(job, [job.key], stagesOf(job.part).map(stage => listItem(stage, [job.key, stage.key],
      stepsOf(job.part, stage.stage).map(step => listItem(step, [job.key, stage.key, step.key], stepsOf(job.part, stage.stage, step.ref).map(inner => listItem(inner, [job.key, stage.key, step.key, inner.key]))))))));
    listBox.replaceChildren(h('ul', { role: 'tree', 'aria-label': (shell().repo || 'The system') + ': jobs, stages and steps' }, jobs));
  }
  // --- Map health: how reliable the map is, per part (map/health, no AI) ---
  const SCORE_PARTS = [
    ['code', 'Entry-point coverage', part => part.coverage ? part.coverage.covered + ' of ' + plural(part.coverage.functions, 'function') + ' its entry reaches · ' + part.coverage.coveredFiles + ' of ' + plural(part.coverage.files, 'file') : 'Not measured yet'],
    ['fresh', 'Up to date', part => (part.stages - part.stale) + ' of ' + plural(part.stages, 'stage') + ' match the code'],
    ['found', 'Code still there', part => part.missingCount ? plural(part.missingCount, 'step') + ' no longer found in the code' : 'Every step is in the code'],
    ['pseudocode', 'Pseudocode current', part => [part.pseudocode.current + ' current', part.pseudocode.outdated ? part.pseudocode.outdated + ' out of date' : '', part.pseudocode.none ? part.pseudocode.none + ' none yet' : ''].filter(Boolean).join(' · ')],
    ['described', 'Steps described', part => part.described + ' of ' + plural(part.steps, 'step') + (part.handWritten ? ' · ' + part.handWritten + ' in your words' : '')]];
  const grade = score => (score >= 85 ? 'h-good' : score >= 60 ? 'h-fair' : 'h-poor');
  // The grade in words too: never colour alone.
  const gradeWord = score => (score >= 85 ? 'good' : score >= 60 ? 'fair' : 'low');
  function healthPart(part) {
    const bars = SCORE_PARTS.map(([key, label, detail]) => {
      const value = part.scores[key];
      const fill = h('span', {}), bar = h('span', { class: 'bn-hbar ' + (value === undefined ? '' : grade(value)), 'aria-hidden': 'true' }, fill);
      if (value !== undefined) fill.style.width = value + '%';
      return h('div', { class: 'bn-hrow' }, h('span', { class: 'bn-hlabel' }, label), bar, h('span', { class: 'bn-hval ' + (value === undefined ? '' : grade(value)) }, value === undefined ? '—' : value + '%'), h('span', { class: 'bn-hdetail' }, detail(part)));
    });
    const gaps = part.coverage?.gaps || [];
    const entries = part.entryPoints;
    const entryCount = entries ? (entries.total - entries.missing.length) + ' of ' + entries.total + ' detected entry points appear as steps' : '';
    const gapLink = gap => jumpButton(gap.file, gap.line, '', gap.symbol + (gap.size > 1 ? ' · ' + gap.size + ' functions' : ''), { class: 'bn-file bn-chipbtn', title: gap.file + ':' + gap.line + ' · Open source' });
    return h('section', { class: 'bn-hpart', 'aria-label': part.name + ', ' + part.score + '% map health' },
      h('div', { class: 'bn-hhead' }, h('h3', {}, part.name), h('span', { class: 'bn-hscore ' + grade(part.score), title: 'Weighted: code on the map 40%, up to date 25%, code still there 15%, pseudocode 10%, steps described 10%' }, part.score + '% · ' + gradeWord(part.score)),
        h('button', { type: 'button', class: 'bn-btn sm bn-hopen', data: { bins: 'healthOpen', part: part.id } }, 'Open on the map')),
      h('div', { class: 'bn-hmetrics' }, bars),
      entries?.missing.length ? h('details', { class: 'bn-hgaps' }, h('summary', {}, entryCount),
        h('div', { class: 'bn-hchips' }, entries.missing.map(entry =>
          jumpButton(entry.file, entry.line, entry.line, entry.name, { class: 'bn-file bn-chipbtn', title: 'Unmapped entry point · ' + entry.file })))) :
        entries ? h('p', { class: 'bn-muted' }, entryCount) : undefined,
      gaps.length ? h('div', { class: 'bn-hgaps' }, h('div', { class: 'bn-kicker' }, 'Not on the map'),
        h('div', { class: 'bn-hchips' }, gaps.slice(0, 4).map(gapLink)),
        gaps.length > 4 ? h('details', {}, h('summary', {}, 'Show ' + (gaps.length - 4) + ' more'), h('div', { class: 'bn-hchips' }, gaps.slice(4).map(gapLink))) : undefined,
        h('button', { type: 'button', class: 'bn-btn sm primary', data: { bins: 'healthRemap', part: part.id }, disabled: shell().busy ? true : undefined, title: shell().busy ? 'Wait for the current update to finish' : 'Maps this part again, so the planner places what is missing (a few cheap AI requests; steps already described are reused)' }, 'Map the rest')) : undefined,
      ui.remapping?.has(part.id) && shell().busy ? h('div', { class: 'bn-plan-busy', role: 'status' }, h('span', { class: 'bn-pulse', 'aria-hidden': 'true' }), shell().busy) : undefined,
      h('div', { class: 'bn-hfoot' },
        part.stale ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'update', part: part.id } }, 'Update ' + plural(part.stale, 'stage')) : undefined,
        part.missingCount ? h('span', { class: 'bn-muted' }, 'Gone from the code: ' + part.missing.map(step => step.symbol).join(', ')) : undefined,
        h('span', { class: 'bn-muted' }, [part.mappedAt ? 'Mapped ' + ago(part.mappedAt) : '', part.outdated ? 'in an older format (Map again for inner steps and files)' : ''].filter(Boolean).join(' · '))));
  }
  function drawHealth() {
    if (!ui.health) return;
    const payload = data.health, parts = payload?.parts || [];
    const slow = !payload && ui.healthAsked && Date.now() - ui.healthAsked > 20000;
    const all = parts.length ? Math.round(parts.reduce((n, part) => n + part.score, 0) / parts.length) : undefined;
    healthBox.replaceChildren(
      h('header', { class: 'bn-hintro' }, h('div', { class: 'bn-hintro-head' }, h('h2', {}, 'Map health'),
        all !== undefined ? h('span', { class: 'bn-hscore ' + grade(all) }, all + '% · ' + gradeWord(all) + ' overall') : undefined),
        h('p', {}, 'Coverage counts functions reachable from the mapped entry. Other entry points and runtime choices can fall outside that count.'),
        all !== undefined ? h('details', {}, h('summary', {}, 'How scoring works'), h('p', {}, 'Code coverage 40%, stage freshness 25%, source links 15%, current pseudocode 10%, step descriptions 10%. The overall score averages the jobs.')) : undefined),
      ...(payload?.error ? [h('p', { class: 'bn-notice error', role: 'alert' }, payload.error), h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'healthRetry' } }, 'Try again')] : []),
      ...(payload ? (parts.length ? parts.map(healthPart) : payload.error ? [] : [h('p', { class: 'bn-muted' }, 'Nothing is mapped yet.')])
        : [h('p', { class: 'bn-muted', role: 'status' }, slow ? 'Still measuring: a big project takes longer the first time. ' : 'Measuring…'), slow ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'healthRetry' } }, 'Retry measurement') : undefined]));
  }
  // A plan step's pseudocode was asked for: when Yamori has not said it started within
  // 15 seconds, the map stops showing "Writing…" and says so (the button works again).
  let planWaitTimer;
  function planWaiting() {
    clearTimeout(planWaitTimer);
    planWaitTimer = setTimeout(() => {
      if (!data.plan?.busy?.local) return;
      data.plan = { ...data.plan, busy: undefined, error: 'Yamori did not start writing this pseudocode. Try again; if it happens again, reload the map.' };
      redrawPlan();
    }, 15000);
  }
  // Ask for the numbers (again); after 20 seconds without them the panel offers to ask again.
  let healthTimer;
  function askHealth({ force = false } = {}) {
    if (force) { data.health = undefined; for (const key of Object.keys(inflight)) if (key.startsWith('health|')) delete inflight[key]; }
    if (!data.health) ui.healthAsked = Date.now();
    want('health');
    clearTimeout(healthTimer);
    healthTimer = setTimeout(() => { if (ui.health && !data.health) drawHealth(); }, 20500);
  }
  function syncMode() {
    schedulePrediction();
    syncPathReview();
    const map = !ui.health && !ui.list && !ui.planView;
    mapButton.setAttribute('aria-pressed', String(map));
    mapButton.hidden = map;
    healthButton.setAttribute('aria-pressed', String(!!ui.health));
    listButton.setAttribute('aria-pressed', String(!!ui.list));
    healthBox.hidden = !ui.health;
    listBox.hidden = !ui.list;
    drawInside();
  }
  function toggleHealth(on = !ui.health) {
    ui.health = on;
    if (on && ui.planView) openPlanView(false);
    if (on && ui.list) toggleList(false);
    syncMode();
    if (on) { askHealth(); drawHealth(); announce('Showing how reliable the map is'); }
    else { mapButton.focus?.({ preventScroll: true }); announce('Showing the map'); }
  }
  function toggleList(on = !ui.list) {
    ui.list = on;
    if (on && ui.planView) openPlanView(false);
    if (on && ui.health) toggleHealth(false);
    syncMode();
    if (on) { drawList(); listBox.querySelector?.('button')?.focus?.({ preventScroll: true }); announce('Showing the map as a list'); }
    else { mapButton.focus?.({ preventScroll: true }); announce('Showing the map'); }
  }
  // From the list: close it and open that bin, level by level (no animation).
  // True once it is there. waits: how many ticks of 25 ms a level is waited for; going somewhere else
  // meanwhile ends it.
  let going = 0;
  async function goPath(keys, waits = 40) {
    const mine = ++going;
    if (ui.health) toggleHealth(false);
    if (ui.planView) openPlanView(false);
    if (ui.list) toggleList(false);
    if (!keys.length) { if (ui.path.length) goUp(0); ui.animating = false; return true; }
    ui.animating = false;
    // The levels on the way are passed, not visited: the map is drawn where the way ends, and only what
    // that level shows is asked for.
    let path = [];
    for (const key of keys) {
      let next = pathInto(path, key);
      if (!next) {
        // This level's bins are still on their way: it is shown, and they are waited for.
        arrive(path);
        for (let wait = 0; wait < waits && !next; wait++) {
          request(ui.path);
          await new Promise(resolve => setTimeout(resolve, 25));
          if (mine !== going || ui.path.at(-1)?.key !== path.at(-1)?.key) return false;
          next = pathInto(path, key);
        }
        draw();
        // Something else than a level (a class's part that only shows its line): what a press on it does.
        if (!next) { await enter(key, { animate: false }); if (mine !== going || ui.path.at(-1)?.key !== key) return false; next = ui.path; }
      }
      path = next;
    }
    if (mine !== going) return false;
    arrive(path);
    return true;
  }
  // The path one level further in, to this bin: through the group a crowded level folded it into, too.
  function pathInto(path, key) {
    for (let depth = 0; depth < 5; depth++) {
      const { kids } = frames(path).at(-1).layout, own = kids.find(kid => kid.item.key === key)?.item;
      if (own) return ENTERABLE.has(own.kind) && (own.kind !== 'flow' || own.own) ? [...path, nodeOf(own)] : undefined;
      const group = kids.find(kid => kid.item.kind === 'group' && (kid.item.members || []).some(item => item.key === key))?.item;
      if (!group) return undefined;
      path = [...path, nodeOf(group)];
    }
    return undefined;
  }
  // The whole project again, from wherever the map is or is on its way to.
  function goWhole() {
    going++;
    ui.animating = false;
    if (ui.path.length) void goPath([]);
  }
  // A changed step, from a feature's card: its place on the map, and how it works beside it when its
  // code has something to follow (map/logic). `back` is the card, which stays open under that.
  async function goStep(place, back) {
    const { part, stage, file } = place;
    // A part opened for the first time is read then: up to ten seconds, on a busy computer.
    const WAITS = 400, known = rowOf(place);
    const how = row => { if (!data.logic?.steps?.[file + '#' + row.symbol]) return false; openProcess({ file, symbol: row.symbol, line: row.line_start }, back); return true; };
    // Read before it was pressed: there in one go, the map and how it works beside it.
    if (known) {
      let trip, opened = false;
      const keys = keysForStep({ part, stage, position: known.position, file, symbol: known.symbol });
      drawOnce(() => { trip = goPath(keys); if (ui.path.at(-1)?.key === keys.at(-1)) opened = how(known); });
      if (opened) return;
      if (ui.path.at(-1)?.key === keys.at(-1)) { focusFirst(); return; }
      const mine = going;
      await trip;
      if (mine === going) how(known);
      return;
    }
    if (!await goPath(['job:' + part, 'stage:' + stage], WAITS)) return;
    const mine = going;
    for (let wait = 0; wait < WAITS && !data.steps[part] && mine === going; wait++) { request(ui.path); await new Promise(resolve => setTimeout(resolve, 25)); }
    const row = rowOf(place);
    // No longer on the map: its stage is as near as it gets.
    if (!row || mine !== going) return;
    const trip = goPath(keysForStep({ part, stage, position: row.position, file, symbol: row.symbol })), last = going;
    await trip;
    // One that is the whole of its stage has no box of its own: the stage is it. How it works opens there too.
    if (last === going) how(row);
  }
  // A place the host asked for: its bins, lit for a moment. A file the map does not have says so
  // where you are, until you move.
  async function goTo(place) {
    ui.goNote = undefined;
    const name = String(place.file || '').split('/').pop();
    if (place.missing) { ui.goNote = name + ' is not on the map yet. It appears here once a mapped part uses it.'; chrome(); announce(ui.goNote); return; }
    if (!Array.isArray(place.keys) || !place.keys.length) return;
    await goPath(place.keys);
    if (place.flash?.length) flash(place.flash, 'Steps in ' + name);
    else announce('Showing ' + (place.title || name));
  }
  // Bins far off screen leave the tab order and the page (one screen of margin), once the view settles.
  let cullTimer;
  function cull() {
    clearTimeout(cullTimer);
    cullTimer = setTimeout(() => {
      if (!ui.frame) return;
      const view = canvas.view, { w, h: height } = viewport(), vp = { x: -view.x / view.k, y: -view.y / view.k, w: w / view.k, h: height / view.k };
      const near = rect => rect.x + rect.w >= vp.x - vp.w && rect.x <= vp.x + 2 * vp.w && rect.y + rect.h >= vp.y - vp.h && rect.y <= vp.y + 2 * vp.h;
      for (const kid of ui.frame.frame.layout.kids) { const node = ui.nodes.get(kid.item.key); if (node) node.classList.toggle('culled', !near(kid.rect)); }
    }, 80);
  }

  // --- events ---
  el.addEventListener('pointerdown', event => {
    ui.press = { x: event.clientX, y: event.clientY };
    if (!agentsPanel.hidden && !agentsPanel.contains(event.target) && !agentsButton.contains(event.target)) toggleAgents(false, false);
  });
  notePin.addEventListener('pointerdown', event => { if (event.target?.closest?.('.bn-yamori-handle')) stopGeckoVisit(); });
  canvas.el.addEventListener('pointerdown', () => { stopGeckoVisit(); if (asks.open) setAsksOpen(false); });
  // A file box under the pointer lights its links (with many files, only its links show).
  // --- the Branch menu, the comparison's summary line and the commits card ---
  // One row per branch: a pull request takes its branch's own rows, and a local branch and
  // its origin/ copy at the same commit are one row ("same as origin/…").
  function branchChoices(list, base) {
    const refs = (list.refs || []).filter(ref => ref.name !== base);
    const prs = refs.filter(ref => ref.kind === 'pr');
    const taken = new Set(prs.flatMap(ref => [ref.name, ref.pr?.branch, 'origin/' + ref.pr?.branch]));
    const rows = prs.map(ref => ({ ...ref })), locals = new Map();
    for (const ref of refs.filter(item => item.kind === 'local' && !taken.has(item.name))) { const row = { ...ref }; locals.set(ref.name, row); rows.push(row); }
    for (const ref of refs.filter(item => item.kind === 'remote' && !taken.has(item.name))) {
      const twin = locals.get(ref.name.replace(/^[^/]+\//, ''));
      if (twin?.sha && twin.sha === ref.sha) twin.twin = ref.name; else rows.push({ ...ref });
    }
    // Newest first, as git listed them (pull requests as GitHub did).
    const order = new Map(refs.filter(ref => ref.kind !== 'pr').map((ref, index) => [ref.name, index]));
    return [...rows.filter(row => row.kind === 'pr'), ...rows.filter(row => row.kind !== 'pr').sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0))];
  }
  function drawBranchMenu() {
    if (!ui.branchMenu) return;
    const list = data.branches;
    if (!list) { branchMenu.replaceChildren(h('p', { class: 'bn-muted', role: 'status' }, 'Reading branches…')); return; }
    if (list.error) { branchMenu.replaceChildren(h('p', { class: 'bn-notice error', role: 'alert' }, list.error)); return; }
    const base = ui.branchBase || list.base || 'main';
    ui.branchRows = branchChoices(list, base);
    const bases = [...new Set([list.base || 'main', ...(ui.branchBase ? [ui.branchBase] : []), ...(list.refs || []).filter(ref => ref.kind !== 'pr').map(ref => ref.name)])];
    branchList = h('div', { class: 'bn-branch-list' });
    branchMenu.replaceChildren(...[
      h('div', { class: 'bn-branch-head' }, h('label', { for: 'bn-branch-base' }, 'Compare with'),
        h('select', { id: 'bn-branch-base', data: { branchbase: '1' }, title: 'Automatic: a pull request is compared with the branch it merges into, like GitHub; anything else with ' + (list.base || 'main') },
          h('option', { value: '', selected: ui.branchBase ? undefined : true }, 'Automatic · the PR\'s base, else ' + (list.base || 'main')),
          bases.map(name => h('option', { value: name, selected: name === ui.branchBase ? true : undefined }, name))),
        h('span', { class: 'bn-spacer' }), ui.branch ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'branchClear' } }, 'Stop comparing') : undefined),
      list.current && list.current !== base ? h('button', { type: 'button', class: 'bn-branch-row bn-branch-follow' + (ui.branch?.follow ? ' on' : ''), data: { bins: 'branchFollow' }, title: 'Compare the branch you have checked out, and switch when you check out another' },
        h('span', { class: 'bn-branch-name' }, 'Follow your checked-out branch'), h('span', { class: 'bn-muted' }, 'Now ' + list.current + ' · switches when you check out another branch · includes changes not committed yet')) : undefined,
      // Many branches: find one by its name, its pull request, its last commit or who made it.
      ui.branchRows.length > 8 ? h('input', { type: 'search', class: 'bn-branch-find', data: { branchfind: '1' }, value: ui.branchFind || '', placeholder: 'Find a branch or pull request', 'aria-label': 'Find a branch or pull request', autocomplete: 'off', spellcheck: 'false' }) : undefined,
      branchList].filter(Boolean));
    drawBranchList();
  }
  // The rows, in groups. Each says how many commits it has that its base lacks; those with
  // none (everything on them is already in the base) fold away at the end.
  function drawBranchList() {
    const list = data.branches, rows = ui.branchRows || [];
    if (!list || !branchList) return;
    const versus = list.against || list.base || 'main';
    // A pull request that merges into another branch than the default one (stacked).
    const stacked = pr => pr.baseName && pr.baseName !== String(list.base || '').replace(/^origin\//, '');
    const needle = String(ui.branchFind || '').trim().toLowerCase();
    const hit = ref => !needle || [ref.name, ref.twin, ref.subject, ref.pr && '#' + ref.pr.number, ref.pr?.title, ref.pr?.branch, ref.pr?.author].some(value => value && String(value).toLowerCase().includes(needle));
    const row = ref => {
      const blocked = ref.pr && !ref.pr.fetched, against = baseFor(ref.name).base, ahead = typeof ref.ahead === 'number' && ref.ahead > 0;
      const sub = [ref.pr ? ref.pr.branch + (stacked(ref.pr) ? ' into ' + ref.pr.baseName : '') + (ref.pr.author ? ' by ' + ref.pr.author : '') : '', ref.name === list.current ? 'checked out: includes changes not committed yet' : '',
        !ref.pr && ref.subject ? ref.subject : '', ref.date ? ago(ref.date) : '', ref.twin ? 'same as ' + ref.twin : '', blocked ? 'not fetched yet' : ''].filter(Boolean).join(' · ');
      const counts = typeof ref.ahead === 'number' ? plural(ref.ahead, 'commit') + ' that ' + against + ' does not have' + (ref.behind ? '; ' + against + ' has ' + plural(ref.behind, 'commit') + ' it does not' : '') : '';
      return h('button', { type: 'button', class: 'bn-branch-row' + (ui.branch?.ref === ref.name ? ' on' : ''), data: { bins: 'branchPick', ref: ref.name }, disabled: blocked ? true : undefined,
        title: blocked ? 'Fetch it first (git fetch), then pick it here' : ['Show what ' + ref.name + ' adds and changes since it left ' + against, counts, sub].filter(Boolean).join('\n') },
        h('span', { class: 'bn-branch-line' }, h('span', { class: 'bn-branch-name' }, ref.pr ? '#' + ref.pr.number + ' ' + ref.pr.title : ref.name),
          ahead ? h('span', { class: 'bn-branch-ahead' }, plural(ref.ahead, 'commit')) : undefined),
        sub ? h('span', { class: 'bn-muted bn-branch-sub' }, sub) : undefined);
    };
    const group = (title, refs) => (refs.length ? [h('div', { class: 'bn-kicker bn-branch-group' }, title), ...refs.map(row)] : []);
    const found = rows.filter(hit), merged = ref => ref.kind !== 'pr' && ref.ahead === 0 && ref.name !== list.current;
    const done = found.filter(merged), open = found.filter(ref => !merged(ref));
    branchList.replaceChildren(...[
      ...group('Pull requests', open.filter(ref => ref.kind === 'pr')),
      ...group('Branches', open.filter(ref => ref.kind === 'local')),
      ...group('Remote branches', open.filter(ref => ref.kind === 'remote')),
      done.length ? h('details', { class: 'bn-branch-merged', open: needle ? true : undefined },
        h('summary', { class: 'bn-kicker bn-branch-group', title: 'Every commit on these is already in ' + versus + ': nothing to compare' }, 'Already in ' + versus + ' · ' + done.length), ...done.map(row)) : undefined,
      !rows.length ? h('p', { class: 'bn-muted' }, 'No other branch to compare yet.')
        : !found.length ? h('p', { class: 'bn-muted', role: 'status' }, 'No branch or pull request matches “' + ui.branchFind.trim() + '”.') : undefined].filter(Boolean));
  }
  function toggleBranchMenu(on = !ui.branchMenu) {
    if (on) toggleAgents(false, false);
    ui.branchMenu = on; branchMenu.hidden = !on; branchButton.setAttribute('aria-expanded', String(on));
    if (!on) ui.branchFind = '';
    if (on) { want('branches', ui.branchBase ? { against: ui.branchBase } : {}); drawBranchMenu(); (branchMenu.querySelector?.('.bn-branch-find') || branchMenu.querySelector?.('button, select'))?.focus?.({ preventScroll: true }); }
  }
  // The menu by keyboard: in the find field Enter picks the first match, Down goes to the
  // rows and Escape clears it first; on the rows Up and Down move between them.
  function branchKey(event) {
    const target = event.target;
    if (!branchMenu.contains?.(target)) return false;
    const shut = row => { const box = row.closest?.('.bn-branch-merged'); return !!box && !box.open; };
    const rows = () => [...(branchMenu.querySelectorAll?.('.bn-branch-row') || [])].filter(row => !row.disabled && !shut(row));
    const listed = () => rows().filter(row => row.dataset?.ref);
    if (target.dataset?.branchfind) {
      if (event.key === 'Enter') { event.preventDefault?.(); const first = listed()[0]; if (first) pickBranch(first.dataset.ref); return true; }
      if (event.key === 'ArrowDown') { event.preventDefault?.(); listed()[0]?.focus?.(); return true; }
      if (event.key === 'Escape' && target.value) { event.preventDefault?.(); event.stopPropagation?.(); target.value = ''; ui.branchFind = ''; drawBranchList(); return true; }
      return false;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return false;
    const all = rows(), at = all.indexOf(target);
    if (at < 0) return false;
    event.preventDefault?.();
    const next = all[at + (event.key === 'ArrowDown' ? 1 : -1)];
    if (next) next.focus?.(); else if (event.key === 'ArrowUp') branchMenu.querySelector?.('.bn-branch-find')?.focus?.();
    return true;
  }
  // The counts again, against a base you chose (or the default one).
  function askBranches() {
    const key = keyOf('branches'), req = ++seq;
    latest[key] = req; inflight[key] = data.rev;
    send('map/branches', { req, ...(ui.branchBase ? { against: ui.branchBase } : {}) });
  }

  function agentPreferences() {
    return ui.agents?.profile || { provider: '', model: '', speed: 'default' };
  }

  function agentFormValue(form) {
    const input = name => form.querySelector('#bn-agent-' + name);
    return { provider: input('provider').value, model: input('provider').value ? input('model').value.trim() : '', speed: input('speed').value };
  }

  function agentChanged(scope, value) {
    const saved = agentPreferences(scope);
    return Object.keys(value).some(key => value[key] !== saved?.[key]);
  }

  function editAgentSetting(target) {
    const form = target.closest?.('form');
    if (!form?.dataset.agentForm) return;
    const scope = form.dataset.agentForm;
    if (target.id === 'bn-agent-provider') {
      const model = form.querySelector('#bn-agent-model');
      const prior = ui.agentDraft?.pseudocode || agentPreferences(scope);
      if (prior.provider !== target.value) model.value = '';
      model.disabled = !target.value;
    }
    const value = agentFormValue(form);
    (ui.agentDraft ||= {})[scope] = value;
    form.querySelector('.bn-agent-save').disabled = !agentChanged(scope, value);
  }

  function drawAgents() {
    const result = ui.agents;
    const locked = result?.editable === false || !!ui.agentsReq;
    const heading = (title, scope) => h('header', { class: 'bn-agents-section-head' }, h('h3', {}, title), scope ? h('p', { class: 'bn-muted' }, scope) : undefined);
    const section = (title, scope, ...content) => h('section', { class: 'bn-agents-section' }, heading(title, scope), content);
    const row = (label, value, ready = false) => h('div', { class: 'bn-agents-row' }, h('dt', {}, label), h('dd', { class: ready ? 'ready' : undefined }, value));
    const rows = (...content) => h('dl', { class: 'bn-agents-rows' }, content);
    const field = (name, label, hint, control) => h('div', { class: 'bn-agents-field' },
      h('div', {}, h('label', { for: 'bn-agent-' + name }, label), hint ? h('p', { class: 'bn-muted', id: 'bn-agent-' + name + '-hint' }, hint) : undefined), control);
    const select = (name, value, options) => {
      const control = h('select', { id: 'bn-agent-' + name, disabled: locked, data: { agentSetting: '1' }, 'aria-describedby': 'bn-agent-' + name + '-hint' },
        options.map(([id, label]) => h('option', { value: id }, label)));
      control.value = value;
      return control;
    };
    const form = (scope, title, note, ...content) => h('form', { class: 'bn-agents-section', data: { agentForm: scope } }, heading(title, note), content);
    const save = (scope, value) => h('div', { class: 'bn-agents-actions' }, h('button', {
      type: 'submit', class: 'bn-btn primary bn-agent-save', disabled: locked || !agentChanged(scope, value),
    }, ui.agentSaving === scope ? 'Saving…' : 'Save changes'));
    const modelLabel = name => /^(haiku|sonnet|opus)$/.test(name || '') ? name[0].toUpperCase() + name.slice(1) : name;
    const providers = result?.providers || [];
    const pseudocode = result?.pseudocode, selected = pseudocode && providers.find(item => item.id === pseudocode.provider);
    const walkthroughDraft = ui.agentDraft?.pseudocode || agentPreferences('pseudocode');
    const readiness = { ready: 'Signed in', missing: 'CLI unavailable', signedOut: 'Sign-in needed', unknown: 'Status unknown' };
    agentsRefresh.disabled = !!ui.agentsReq;
    agentsBody.setAttribute('aria-busy', String(!!ui.agentsReq));
    agentsBody.replaceChildren(...[
      ui.agentsReq ? h('p', { class: 'bn-agents-message', role: 'status' }, ui.agentSaving ? 'Saving agent settings…' : 'Checking agent status…') : undefined,
      ui.agentNotice ? h('p', { class: 'bn-agents-message', role: 'status', tabindex: '-1' }, ui.agentNotice) : undefined,
      result?.editable === false ? h('p', { class: 'bn-agents-message' }, 'Trust this workspace to change agent settings.') : undefined,
    ].filter(Boolean), ...settingsPages(locked, section, heading, rows, row, field, form, save, select, providers, pseudocode, selected, walkthroughDraft, readiness, modelLabel));
  }
  // The pages, all in the panel and one shown (ui.settingsPage), Agents first. A page with nothing
  // to show is left out of the menu.
  function settingsPages(locked, section, heading, rows, row, field, form, save, select, providers, pseudocode, selected, walkthroughDraft, readiness, modelLabel) {
    const result = ui.agents;
    const pages = [
      ['agents', 'Agents', 'Agents', [pastSessionsLine(!(result?.agents || []).some(agent => agent.id === 'cursor')), binsAgents?.settingsPage(agentsRefresh)]],
      ['writing', 'AI writing', 'Agents', [providers.length ? form('pseudocode', 'Pseudocode', 'This project · Applies to new step walkthroughs',
        field('provider', 'Provider', 'Choose who writes new pseudocode.', select('provider', walkthroughDraft.provider, [
          ['', 'Use configured provider'], ...providers.map(item => [item.id, item.label + ' · ' + readiness[item.state]]),
        ])),
        field('model', 'Model ID', 'Leave blank for the selected provider’s default.', h('input', { type: 'text', id: 'bn-agent-model', value: walkthroughDraft.model, placeholder: 'Provider default',
          maxlength: 100, spellcheck: 'false', 'aria-describedby': 'bn-agent-model-hint', disabled: locked || !walkthroughDraft.provider, data: { agentSetting: '1' } })),
        field('speed', 'Short walkthroughs', 'Use a faster model when available.', select('speed', walkthroughDraft.speed, [
          ['default', 'Use configured preference'], ['fast', 'Prefer a fast model'], ['main', 'Always use the main model'],
        ])),
        selected ? rows(row('Active provider', selected.label + ' · ' + readiness[selected.state], selected.state === 'ready'),
          pseudocode.quick ? row('Quick model', modelLabel(pseudocode.quick)) : undefined,
          row('Main model', modelLabel(pseudocode.main) || 'CLI default')) : rows(row('Active provider', 'None selected')),
        save('pseudocode', walkthroughDraft)) : undefined,
        section('Runs without AI', 'Rules and Value flow trace the source locally.')]],
      // Rules for agents: which agents read the file.
      ['rules', 'Rules for agents', 'Agents', [section('Rules for agents', 'Kept in a marked block of AGENTS.md, at the root of this repo.', h('div', { class: 'bn-agents-note' }, ...rulesView.settingsLine()))]],
      // Yamori asks: how big a commit's change must be before it is asked about.
      ['asks', 'Yamori asks', 'This project', [result?.asks ? section('Yamori asks', 'This project · Applies to new commits',
        field('asks-min', 'Ask about a change when at least this many functions run it', 'Or when functions in two other parts run it.',
          h('input', { type: 'number', id: 'bn-agent-asks-min', min: '1', max: '500', step: '1', value: String(result.asks.min), disabled: locked, 'aria-describedby': 'bn-agent-asks-min-hint' })),
        h('div', { class: 'bn-agents-actions' }, h('button', { type: 'button', class: 'bn-btn', data: { bins: 'asksMinSave' }, disabled: locked }, 'Save'))) : undefined]],
      ['history', 'Yamori history', 'This project', [result?.history ? historySection(result.history, section, rows, row, locked) : undefined]],
      ['learning', 'Learning trail', 'This project', [data.parts?.trail ? learningSection() : undefined]],
    ].map(([id, label, group, content]) => ({ id, label, group, content: content.filter(Boolean) })).filter(page => page.content.length);
    const current = pages.find(page => page.id === ui.settingsPage) || pages[0];
    agentsCrumb.replaceChildren(current?.label || '');
    let group;
    agentsNav.replaceChildren(...pages.flatMap(page => [
      page.group !== group ? h('p', { class: 'bn-set-group' }, (group = page.group)) : undefined,
      h('button', { type: 'button', class: 'bn-set-item' + (page === current ? ' on' : ''), data: { bins: 'settingsPage', page: page.id }, 'aria-current': page === current ? 'page' : undefined }, page.label),
    ].filter(Boolean)));
    return pages.map(page => {
      const node = h('div', { class: 'bn-set-page', data: { page: page.id } }, ...page.content);
      node.hidden = page !== current;
      return node;
    });
  }

  // Yamori history: its disk use, and Delete (a second click confirms; the files stay as they are).
  function historySection(info, section, rows, row, locked) {
    const bytes = Number(info.bytes) || 0;
    const size = bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB';
    const confirm = ui.historyConfirm && bytes > 0;
    const count = info.snapshots + (info.snapshots === 1 ? ' snapshot' : ' snapshots');
    // Fast mode: the snapshots share the project's .git objects, so their size is not theirs alone.
    const fast = info.mode === 'fast';
    return section('Yamori history', 'Snapshots of this project after each agent turn, on this computer, outside your branches.',
      rows(
        row('Kept in', fast ? "This project's .git, under refs/yamori/ (fast mode)" : "Yamori's own repo in ~/.yamori/history"),
        row('Disk use', fast ? (info.snapshots ? count + " · stored with this project's .git objects" : 'None yet') : bytes ? size + ' · ' + count : 'None yet'),
      ),
      fast ? h('p', { class: 'bn-agents-message' }, 'git push, --all and --tags leave refs/yamori/ out. git push --mirror and some backup tools copy it.') : undefined,
      info.note ? h('p', { class: 'bn-agents-message' }, info.note) : undefined,
      h('div', { class: 'bn-agents-actions' }, ...[
        confirm ? h('p', { class: 'bn-agents-message' }, 'This deletes every snapshot of this project. Your files stay as they are.') : undefined,
        confirm ? h('button', { type: 'button', class: 'bn-btn', data: { bins: 'historyKeep' } }, 'Keep it') : undefined,
        h('button', { type: 'button', class: 'bn-btn', data: { bins: 'historyDelete' }, disabled: locked || !bytes }, confirm ? 'Delete for good' : 'Delete history for this project'),
      ].filter(Boolean)));
  }

  // Reading past agent sessions (for search and Past sessions here): one quiet line while it
  // reads, none once done; Cursor's logs are said to be not read yet when they are on disk (in its
  // row on the Agents page, when the agents are listed).
  function pastSessionsLine(cursorLine = true) {
    const index = ui.sessionIndex;
    if (!index?.enabled) return undefined;
    const reading = index.total > 0 && index.done < index.total;
    const cursor = cursorLine && index.cursor;
    if (!reading && !cursor) return undefined;
    return h('div', { class: 'bn-agents-past' }, ...[
      reading ? h('p', { class: 'bn-agents-message', role: 'status' }, 'Reading past agent sessions · ' + index.done + ' of ' + index.total) : undefined,
      cursor ? h('p', { class: 'bn-muted' }, 'Cursor sessions are not read yet.') : undefined].filter(Boolean));
  }

  function refreshAgents(fresh = false, save, extra = {}) {
    if (ui.agentsReq) return;
    send('map/sessionIndex', { req: ++seq });
    ui.agentsReq = ++seq;
    ui.agentNotice = undefined;
    ui.agentSaving = save?.scope;
    drawAgents();
    send('map/agents', { req: ui.agentsReq, fresh, ...(save ? { save } : {}), ...extra });
  }

  function toggleAgents(on = agentsPanel.hidden, focus = true) {
    agentsPanel.hidden = !on;
    for (const element of agentsPanel.parentNode?.children || []) if (element !== agentsPanel) element.inert = on;
    agentsButton.setAttribute('aria-expanded', String(on));
    if (on) {
      if (ui.branchMenu) toggleBranchMenu(false);
      refreshAgents();
      agentsClose.focus?.({ preventScroll: true });
    } else if (focus) agentsButton.focus?.({ preventScroll: true });
  }
  function askBranch() {
    if (!ui.branch) return;
    const req = ++seq; latest['branch|'] = req;
    send('map/branch', { req, ref: ui.branch.ref, base: ui.branch.base });
  }
  function rememberBranch(value) {
    const state = webState.get() || {};
    webState.set({ ...state, bins: { ...(state.bins || {}), branch: value } });
  }
  // The pull request a branch belongs to (by its branch on GitHub, local or origin/).
  const prOf = ref => (data.branches?.refs || []).find(item => item.kind === 'pr' && (item.name === ref || item.pr?.branch === ref || 'origin/' + item.pr?.branch === ref))?.pr;
  // What a branch is compared with: the base you chose, else its pull request's base (a PR
  // stacked on another merges into that one, as GitHub shows), else the repository's default.
  function baseFor(ref, saved) {
    if (ui.branchBase) return { base: ui.branchBase, chosen: true };
    const pr = prOf(ref);
    if (pr?.base) return { base: pr.base, pr };
    return { base: saved || data.branches?.base || 'main', pr, unfetched: pr?.baseName && !pr.base ? pr.baseName : undefined };
  }
  function pickBranch(ref, { follow = false, base: saved } = {}) {
    const choice = baseFor(ref, saved);
    ui.branch = { ref, base: choice.base, follow, pr: choice.pr?.base ? choice.pr.number : undefined, unfetched: choice.unfetched && { number: choice.pr.number, base: choice.unfetched } };
    ui.branchCommit = undefined;
    data.branch = { loading: true, ref, base: ui.branch.base };
    rememberBranch({ ref, base: ui.branch.base, follow, chosen: !!choice.chosen });
    ui.branchPanel = true;
    timelineView.setRef(ref, data.branches?.current);
    toggleBranchMenu(false); askBranch(); drawBranchBar(); draw();
    announce('Comparing ' + ref + ' with ' + ui.branch.base + (follow ? ', following your checkout.' : '.'));
  }
  function followCheckout() {
    const current = data.branches?.current;
    if (current) pickBranch(current, { follow: true });
  }
  function clearBranch() { ui.branch = undefined; ui.branchCommit = undefined; ui.branchPanel = false; data.branch = undefined; rememberBranch(undefined); hideBranchCard(); toggleBranchMenu(false); timelineView.setRef(undefined); drawBranchBar(); draw(); announce('Stopped comparing branches.'); }
  // The map's right side holds one panel: Compare's changes take its place while you compare
  // (the river shows that branch), and the panel comes back when you stop.
  // After a reload: the comparison you had, or following your checkout again.
  function restoreBranch() {
    const saved = webState.get()?.bins?.branch;
    if (!saved) return;
    if (saved.chosen) ui.branchBase = saved.base;
    if (saved.follow) { ui.followOnLoad = true; want('branches'); } else if (saved.ref) pickBranch(saved.ref, { base: saved.base });
  }
  const commitOf = short => (short === 'working' ? { short: '', subject: 'Not committed yet', author: '', date: '' } : data.branch?.commits?.find(commit => commit.short === short));
  const commitsLine = shorts => shorts.map(commitOf).filter(Boolean).map(commit => (commit.short ? commit.short + ' ' : '') + commit.subject).join('\n');
  function branchCounts() {
    const b = data.branch, defs = (b?.files || []).flatMap(file => file.defs || []), added = defs.filter(def => def.state === 'new').length;
    const inFocus = list => !ui.branchCommit || (list || []).includes(ui.branchCommit);
    // Docs, tests and config are never on the map: counted apart, so the list says only
    // what the map is missing.
    const offAll = (b?.files || []).filter(file => !file.onMap && file.status !== 'D' && inFocus(file.commits));
    const notMapped = file => notMapKind(file.path);
    const offMap = offAll.filter(file => !notMapped(file)), offOther = offAll.filter(notMapped);
    const stepRefs = new Set(Object.values(data.steps).flatMap(payload => Object.values(payload?.stages || {}).flat().map(row => payload.files[row.f] + '#' + row.symbol)));
    const newOff = (b?.files || []).filter(file => file.onMap).flatMap(file => (file.defs || []).filter(def => def.state === 'new' && !stepRefs.has(file.path + '#' + def.name) && inFocus(def.commits)).map(def => ({ file, def })));
    // Changes not committed yet (only on the branch checked out).
    const uncommitted = (b?.files || []).some(file => (file.commits || []).includes('working') || (file.defs || []).some(def => def.commits.includes('working')));
    return { added, changed: defs.length - added, offMap, newOff, offOther, uncommitted };
  }
  // What a changed file is when the map never shows it: 'docs', 'tests' or 'config'.
  function notMapKind(file) {
    const name = String(file || '').toLowerCase();
    if (/(^|\/)(tests?|__tests__|specs?)\/|(^|\/)test_[^/]*$|_test\.[^/.]+$|\.(test|spec)\.[^/.]+$|(^|\/)conftest\.py$/.test(name)) return 'tests';
    if (/\.(md|mdx|markdown|txt|rst|adoc)$/.test(name) || /(^|\/)(readme|changelog|license|contributing)(\.|$)/.test(name)) return 'docs';
    if (/\.(json|ya?ml|toml|ini|cfg|lock|env|csv|tsv|svg|png|jpe?g|gif)$/.test(name) || /(^|\/)(\.[^/]+|dockerfile|makefile)$/.test(name)) return 'config';
    return '';
  }
  // The jobs whose steps the branch changes, by name ("in Billing and Invoices"), or that it
  // changes nothing on the map (once every job's steps are read).
  function branchWhere() {
    const parts = partsList(), touched = parts.filter(part => data.steps[part.id] && branchSteps({ kind: 'job', part: part.id }).length).map(part => part.name || part.id);
    if (!touched.length) return parts.length && parts.every(part => data.steps[part.id]) ? 'nothing on the map' : '';
    return 'in ' + (touched.length > 3 ? touched.slice(0, 2).join(', ') + ' +' + (touched.length - 2) : touched.length === 2 ? touched.join(' and ') : touched.join(', '));
  }
  // Compare's side panel docks like the agents' panel: the canvas ends where it starts and the
  // map fits the space left, so no bin hides behind it.
  const dockedPanels = () => [branchPanel, assetPanel, flowPanel, aiPanel, binsAgents?.panel, binsWorktrees?.panel].filter(Boolean);
  function dockBranch() {
    const wrap = branchPanel.parentNode, show = dockedPanels().some(panel => !panel.hidden);
    if (!wrap?.classList || wrap.classList.contains('bn-br-docked') === show) return;
    wrap.classList.toggle('bn-br-docked', show);
    setTimeout(() => canvas.onFit?.(), 160);
  }
  function drawBranchBar() { drawBranchBarOnly(); dockBranch(); }
  // The comparison's summary heads Compare's panel (no bar over the map).
  function drawBranchBarOnly() {
    const b = data.branch;
    branchBar.hidden = false;
    legendNew.hidden = legendEdited.hidden = !b?.files;
    branchPanel.hidden = !ui.branch || !!ui.health || !!ui.list || !!ui.planView;
    branchPanel.id = 'bn-branch-panel';
    if (!ui.branch) return;
    const close = h('button', { type: 'button', class: 'bn-btn sm bn-close', data: { bins: 'branchClear' }, 'aria-label': 'Stop comparing', title: 'Stop comparing' }, '×');
    const pair = h('span', { class: 'bn-branch-pair' }, branchIcon(), h('b', { class: 'bn-branch-ref' }, ui.branch.ref), h('span', { class: 'bn-branch-arrow' }, 'into'), h('b', { class: 'bn-branch-ref' }, ui.branch.base),
      ui.branch.pr ? h('span', { class: 'bn-muted', title: 'Pull request #' + ui.branch.pr + ' merges into ' + ui.branch.base + ', so it is compared with that branch, as on GitHub' }, '(PR #' + ui.branch.pr + '\'s base)') : undefined,
      ui.branch.unfetched ? h('span', { class: 'bn-branch-error', title: 'Run git fetch, then pick the branch again' }, '(PR #' + ui.branch.unfetched.number + ' merges into ' + ui.branch.unfetched.base + ', not fetched yet)') : undefined);
    if (!b || b.loading) { branchBar.replaceChildren(pair, h('span', { class: 'bn-muted', role: 'status' }, 'Comparing…'), h('span', { class: 'bn-spacer' }), close); branchPanel.replaceChildren(branchBar); return; }
    if (b.error) { branchBar.replaceChildren(pair, h('span', { class: 'bn-branch-error' }, b.error), h('span', { class: 'bn-spacer' }), close); branchPanel.replaceChildren(branchBar); return; }
    const follow = ui.branch.follow ? h('span', { class: 'bn-tag', title: 'Switches when you check out another branch' }, 'following checkout') : undefined;
    // Every commit already in the base, nothing uncommitted: said plainly, no lists to open.
    if (!b.commits?.length && !b.files?.length) {
      branchBar.replaceChildren(...[pair, follow, h('span', { class: 'bn-branch-summary bn-branch-none', role: 'status' }, 'Nothing to compare: ' + b.base + ' already has everything on ' + b.ref + '.'), h('span', { class: 'bn-spacer' }), close].filter(Boolean));
      branchPanel.replaceChildren(branchBar);
      return;
    }
    const { added, changed, uncommitted } = branchCounts(), where = branchWhere();
    branchBar.replaceChildren(...[pair, follow,
      h('span', { class: 'bn-branch-summary', title: [plural(b.commits?.length || 0, 'commit'), plural(changed, 'function') + ' edited', added + ' new', uncommitted ? 'includes changes not committed yet' : '', where, b.behind ? b.base + ' is ' + plural(b.behind, 'commit') + ' ahead of it' : ''].filter(Boolean).join(' · ') },
        [plural(b.commits?.length || 0, 'commit'), changed ? changed + ' edited' : '', added ? added + ' new' : '', uncommitted ? 'incl. uncommitted' : '', where].filter(Boolean).join(' · ')),
      ui.branchCommit ? h('span', { class: 'bn-tag on' }, 'Only ', h('code', {}, ui.branchCommit), h('button', { type: 'button', class: 'bn-link', data: { bins: 'branchCommit', short: '' } }, 'show all')) : undefined,
      h('span', { class: 'bn-spacer' }),
      close].filter(Boolean));
    drawBranchPanel();
  }
  // What the branch changes, as lists: on the map (by job and stage, a click goes there),
  // its commits (a click shows only what one touched), and what is not on the map.
  function drawBranchPanel() {
    const b = data.branch, show = !!(ui.branch && b?.files);
    if (!show) return;
    const tag = state => h('span', { class: 'bn-badge br-' + state }, state === 'new' ? 'new' : 'edited');
    const go = (keys, label, extra) => h('button', { type: 'button', class: 'bn-bp-row', data: { bins: 'branchGo', path: JSON.stringify(keys) } }, label, extra);
    const jobs = partsList().map(part => {
      const payload = data.steps[part.id];
      if (!payload) return undefined;
      // The job's stages as its own map has them, else as its card on the System map has them
      // (a job not opened yet), so the list agrees with the marks.
      const stages = (data.sys[part.id]?.stages || part.stages || Object.keys(payload.stages || {}).map(id => ({ id, name: id }))).map(stage => {
        const marked = (payload.stages?.[stage.id] || []).map(row => ({ row, mark: stepBranch({ file: payload.files[row.f], symbol: row.symbol, lines: row.line_start ? [row.line_start] : undefined }) })).filter(entry => entry.mark);
        return marked.length ? { stage, marked } : undefined;
      }).filter(Boolean);
      return stages.length ? { part, stages } : undefined;
    }).filter(Boolean);
    const { offMap, newOff, offOther } = branchCounts();
    const onMap = jobs.length ? jobs.map(({ part, stages }) => h('details', { class: 'bn-bp-job', open: true },
      h('summary', {}, h('b', {}, part.name || part.id), h('span', { class: 'bn-muted' }, plural(stages.reduce((n, entry) => n + entry.marked.length, 0), 'step'))),
      ...stages.map(({ stage, marked }) => h('div', { class: 'bn-bp-stage' },
        go(['job:' + part.id, 'stage:' + stage.id], h('span', { class: 'bn-bp-name' }, stage.name)),
        ...marked.slice(0, 12).map(({ row, mark }) => go(keysForStep({ part: part.id, stage: stage.id, position: row.position, file: data.steps[part.id].files[row.f], symbol: row.symbol }), h('span', { class: 'bn-bp-step' }, row.what || row.symbol), tag(mark.state))),
        marked.length > 12 ? h('span', { class: 'bn-muted' }, '+' + (marked.length - 12) + ' more') : undefined)))) : [h('p', { class: 'bn-muted' }, ui.branchCommit ? 'This commit touches nothing on the map.' : 'Nothing on the map changed.')];
    const commits = (b.commits || []).map(commit => h('button', { type: 'button', class: 'bn-bp-commit' + (ui.branchCommit === commit.short ? ' on' : ''), data: { bins: 'branchCommit', short: commit.short }, 'aria-pressed': String(ui.branchCommit === commit.short), title: [commit.subject, commit.body].filter(Boolean).join('\n\n') },
      h('span', {}, h('code', {}, commit.short), ' ', h('b', {}, commit.subject)), h('span', { class: 'bn-muted' }, [commit.author, commit.date ? ago(commit.date) : ''].filter(Boolean).join(' · '))));
    const off = [...offMap.map(file => h('button', { type: 'button', class: 'bn-bp-row', data: { bins: 'jump', file: file.path, line: 1, end: '' }, title: commitsLine(file.commits) }, h('span', { class: 'bn-bp-step mono' }, file.path), file.status === 'A' ? tag('new') : tag('changed'))),
      ...newOff.map(({ file, def }) => h('button', { type: 'button', class: 'bn-bp-row', data: { bins: 'jump', file: file.path, line: def.start, end: def.end }, title: commitsLine(def.commits) }, h('span', { class: 'bn-bp-step mono' }, def.name + '() · ' + file.path.split('/').pop()), tag('new')))];
    // Who made it, since when, and how far its base has moved on since it left.
    const authors = [...new Set((b.commits || []).map(commit => commit.author).filter(Boolean))], first = b.commits?.at(-1)?.date;
    const facts = [b.commits?.length ? plural(b.commits.length, 'commit') + (authors.length ? ' by ' + (authors.length > 2 ? authors.slice(0, 2).join(', ') + ' +' + (authors.length - 2) : authors.join(' and ')) : '') : '',
      first ? 'started ' + ago(first) : '', b.behind ? b.base + ' is ' + plural(b.behind, 'commit') + ' ahead of it' : ''].filter(Boolean).join(' · ');
    // Docs, tests and config: never on the map, listed apart so each opens.
    const kinds = ['docs', 'tests', 'config'].map(kind => [kind, offOther.filter(file => notMapKind(file.path) === kind).length]).filter(([, n]) => n);
    branchPanel.replaceChildren(...[
      branchBar,
      h('div', { class: 'bn-fc-head' }, h('b', {}, 'What ' + b.ref + ' changes')),
      facts ? h('p', { class: 'bn-muted bn-bp-facts' }, facts) : undefined,
      h('div', { class: 'bn-fc-sec' }, 'On the map'), ...onMap,
      commits.length ? h('div', { class: 'bn-fc-sec' }, 'Commits · newest first') : undefined,
      commits.length ? h('p', { class: 'bn-muted bn-bp-hint' }, 'Pick one to see only what it touched.') : undefined, ...commits,
      off.length ? h('div', { class: 'bn-fc-sec' }, 'Not on the map yet · ' + off.length) : undefined, ...off.slice(0, 40),
      offOther.length ? h('details', { class: 'bn-bp-other' },
        h('summary', { class: 'bn-muted bn-bp-hint' }, 'Also changed, not part of the map: ' + kinds.map(([kind, n]) => n + ' ' + (n === 1 ? kind.replace(/s$/, '') : kind)).join(', ') + '.'),
        ...offOther.slice(0, 60).map(file => h('button', { type: 'button', class: 'bn-bp-row', data: { bins: 'jump', file: file.path, line: 1, end: '' }, title: commitsLine(file.commits) }, h('span', { class: 'bn-bp-step mono' }, file.path), file.status === 'A' ? tag('new') : tag('changed'))),
        offOther.length > 60 ? h('span', { class: 'bn-muted' }, '+' + (offOther.length - 60) + ' more') : undefined) : undefined].filter(Boolean));
  }
  // The commits behind a marked bin: on hover or keyboard focus, beside it.
  const itemOfBin = key => (ui.frame?.frame?.layout.kids || []).find(kid => kid.item.key === key)?.item || (ui.frame?.frame?.node?.key === key ? ui.frame.frame.item || ui.frame.frame.node : undefined);
  function showBranchCard(node, item) {
    const mark = item && branchOf(item);
    if (!mark) { hideBranchCard(); return; }
    const commits = mark.commits.map(commitOf).filter(Boolean);
    branchCard.replaceChildren(...[
      h('div', { class: 'bn-fc-head' }, h('span', { class: 'bn-kicker' }, branchWords(mark).replace('branch', data.branch.ref) + (commits.length ? ', by ' + (commits.length === 1 ? 'this commit' : 'these commits') : ''))),
      ...commits.slice(0, 6).map(commit => h('div', { class: 'bn-commit' },
        h('div', {}, commit.short ? [h('code', {}, commit.short), ' '] : undefined, h('b', {}, commit.subject)),
        commit.author || commit.date ? h('div', { class: 'bn-muted' }, [commit.author, commit.date ? ago(commit.date) : ''].filter(Boolean).join(' · ')) : undefined,
        commit.body ? h('p', { class: 'bn-commit-body' }, commit.body.split('\n').filter(Boolean).slice(0, 3).join(' ')) : undefined)),
      commits.length > 6 ? h('p', { class: 'bn-muted' }, '+' + (commits.length - 6) + ' more commits') : undefined].filter(Boolean));
    branchCard.hidden = false;
    const wrap = canvas.el.parentNode?.getBoundingClientRect?.(), rect = node.getBoundingClientRect?.();
    if (!wrap || !rect) return;
    const width = Math.min(340, wrap.width - 24), right = rect.right - wrap.left + 10;
    const x = right + width < wrap.width - 12 ? right : Math.max(12, rect.left - wrap.left - width - 10);
    branchCard.style.left = Math.round(x) + 'px'; branchCard.style.width = Math.round(width) + 'px';
    branchCard.style.top = Math.round(Math.max(12, Math.min(rect.top - wrap.top, wrap.height - 200))) + 'px';
  }
  function hideBranchCard() { branchCard.hidden = true; }
  function trackGuidePlace(channel, target) {
    const place = target?.closest?.('.bn-prediction') || target?.closest?.('[data-bin]')?.dataset.bin;
    guide[channel] = place;
    syncPredictionClock();
    if (!place || place === prediction || guide.active?.following) return;
    if (place === guide.hover && guide.hoverScope === guideLocation()) return;
    guide.hover = place; guide.hoverScope = guideLocation();
    schedulePrediction();
  }
  el.addEventListener('pointerover', event => trackGuidePlace('pointer', event.target));
  el.addEventListener('pointerout', event => trackGuidePlace('pointer', event.relatedTarget));
  el.addEventListener('focusin', event => trackGuidePlace('focus', event.target));
  el.addEventListener('focusout', event => trackGuidePlace('focus', event.relatedTarget));
  el.addEventListener('pointerover', event => { if (!data.branch?.files) return; const bin = event.target?.closest?.('[data-bin]'); if (!bin) { hideBranchCard(); return; } showBranchCard(bin, itemOfBin(bin.dataset.bin || bin.dataset.container)); });
  el.addEventListener('focusin', event => { if (!data.branch?.files) return; const bin = event.target?.closest?.('[data-bin]'); if (bin) showBranchCard(bin, itemOfBin(bin.dataset.bin)); });
  el.addEventListener('change', event => {
    if (event.target?.dataset?.agentSetting) { editAgentSetting(event.target); return; }
    if (!event.target?.dataset?.branchbase) return;
    ui.branchBase = event.target.value || undefined;
    askBranches();
    if (ui.branch) pickBranch(ui.branch.ref); else drawBranchMenu();
  });
  el.addEventListener('submit', event => {
    const form = event.target, scope = form?.dataset?.agentForm;
    if (!scope) return;
    event.preventDefault?.();
    if (ui.agentsReq || ui.agents?.editable === false) return;
    const value = agentFormValue(form);
    if (agentChanged(scope, value)) {
      (ui.agentDraft ||= {})[scope] = value;
      refreshAgents(false, { scope, value });
    }
  });
  el.addEventListener('pointerover', event => {
    const row = event.target?.closest?.('.bn-wire-row');
    if (event.target?.closest?.('.bn-wire-card')) {
      for (const path of wireTop.querySelectorAll?.('.bn-wire') || []) path.classList.toggle('only', !!row && !(path.dataset.from === row.dataset.wirefrom && path.dataset.to === row.dataset.wireto));
      return;
    }
    lightWires(event.target?.closest?.('[data-bin]')?.dataset?.bin);
  });
  el.addEventListener('pointerover', event => { const row = event.target?.closest?.('[data-pcfrom]'); if (row) lightWalk(row); });
  el.addEventListener('focusin', event => lightWires(event.target?.closest?.('[data-bin]')?.dataset?.bin));
  el.addEventListener('pointerleave', () => lightWires(undefined));
  const fileUnder = event => event.target?.closest?.('.bn-data')?.dataset?.id;
  el.addEventListener('pointerover', event => { const id = fileUnder(event); if (id !== ui.fileHover && (id || ui.fileHover)) { ui.fileHover = id; drawLinks(); } });
  el.addEventListener('pointerout', event => { if (ui.fileHover && !event.relatedTarget?.closest?.('.bn-data')) { ui.fileHover = undefined; drawLinks(); } });
  el.addEventListener('click', event => {
    const acted = insideBox.hidden ? undefined : event.target.closest?.('[data-act]');
    if (acted && insideBox.contains?.(acted)) {
      const name = acted.dataset.act, value = acted.dataset;
      if (inside.click(name, value, drawInside)) return;
      if (name === 'inBack') { goBack(); return; }
      if (name === 'jump') { peek(value.file, value.line, value.end); return; }
      if (name === 'mapOpenStep') { const step = rowsOf(ui.path.at(-1).part).find(row => row.stage === value.stage && String(row.position) === String(value.position)); if (step) void openMethod(ui.path.at(-1).part, value.stage, 'step:' + step.file + '#' + step.symbol); return; }
      return;
    }
    const planNode = !planBox.hidden && !planScene?.view.justDropped() ? event.target.closest?.('[data-planfile], [data-planidea]') : undefined;
    if (planNode && !event.target.closest?.('[data-bins]')) {
      const next = planNode.dataset.planfile ? { file: planNode.dataset.planfile } : { idea: planNode.dataset.planidea };
      ui.planPick = ui.planPick && JSON.stringify(ui.planPick) === JSON.stringify(next) ? undefined : next;
      if (ui.planPick?.file) { ui.planOpen ||= new Set(); for (const step of data.plan?.plan?.steps || []) if (step.file === ui.planPick.file) ui.planOpen.add(step.id); }
      drawPlanView(); return;
    }
    const target = event.target.closest?.('[data-bins]');
    if (target) {
      const what = target.dataset.bins;
      if (what === 'back') stepBack();
      else if (what === 'map') { if (ui.planView) openPlanView(false); if (ui.health) toggleHealth(false); if (ui.list) toggleList(false); }
      else if (what === 'fit') canvas.onFit();
      else if (what === 'zoomIn' || what === 'zoomOut') {
        ui.semanticAt = Date.now();
        canvas.zoomAt(what === 'zoomIn' ? 1.2 : 1 / 1.2);
      }
      else if (what === 'crumb') goUp(Number(target.dataset.depth) || 0);
      else if (what === 'reset') resetLayout();
      else if (what === 'askGo') void goAsk(Number(target.dataset.id));
      else if (what === 'asksMinSave') {
        const value = Math.round(Number(agentsBody.querySelector?.('#bn-agent-asks-min')?.value));
        if (Number.isFinite(value) && value >= 1 && value <= 500) { send('asksMin', { value }); if (ui.agents?.asks) ui.agents.asks.min = value; ui.agentNotice = 'Yamori asks about changes at least ' + plural(value, 'function') + ' run, from the next commit.'; drawAgents(); }
      }
      else if (what === 'askPart' && target.dataset.part) { setAsksOpen(false); const keys = ['job:' + target.dataset.part, ...(target.dataset.stage ? ['stage:' + target.dataset.stage] : [])]; void goPath(keys).then(() => flash([keys.at(-1)], 'What the change touches')); }
      else if (what === 'asksToggle') setAsksOpen(!asks.open);
      else if (what === 'settingsPage' && target.dataset.page) { ui.settingsPage = target.dataset.page; drawAgents(); if (agentsBody.parentNode) agentsBody.parentNode.scrollTop = 0; agentsBody.querySelector?.('.bn-set-page:not([hidden]) h3')?.focus?.({ preventScroll: true }); }
      else if (/^agent(Card|Close|Connect|ConnectCancel|ConnectOpen|Words)$/.test(what)) {
        // From Settings: the card docks beside the map, so Settings closes first.
        if ((what === 'agentCard' || what === 'agentConnectOpen') && !agentsPanel.hidden) toggleAgents(false, false);
        if (what === 'agentCard' || what === 'agentConnectOpen') { closeAsset?.(); closeFlow?.(); binsWorktrees.leave(); }
        binsAgents.act(what, target);
        chrome();
      }
      else if (/^worktree/.test(what)) {
        if (what === 'worktreeOpen' || what === 'worktreeMeet' || what === 'worktreePlan') openBeside();
        binsWorktrees.act(what, target);
      }
      else if (what === 'sessionOpen' && target.dataset.id) openSession(target.dataset.id, { id: target.dataset.id, agent: target.dataset.agent || '', title: target.dataset.title || '' });
      else if (what === 'question') settleAsk(Number(target.dataset.id), target.dataset.action, target.closest?.('.bn-ask'));
      else if (what === 'questions') settleAsks(String(target.dataset.ids || '').split(',').map(Number).filter(Boolean), target.dataset.action, target.closest?.('.bn-ask'));
      else if (what === 'agentEarlier') { agent.earlierOpen = !agent.earlierOpen; if (agent.now) agentStrip.replaceChildren(...agentStripEl(agent.now)); }
      else if (what === 'suggestions') { closeMenu(); showSuggestions(); }
      else if (what === 'predictionClose') { endPrediction(); canvas.el.focus?.({ preventScroll: true }); }
      else if (what === 'rules') { ui.rulesOpen = !ui.rulesOpen; rulesPill.setAttribute('aria-pressed', String(!!ui.rulesOpen)); if (ui.rulesOpen) rulesView.request(); timelineView.redraw(); announce(ui.rulesOpen ? 'Showing the rules for agents' : 'Showing what needs your attention'); }
      else if (what === 'predictionFollow') void followPrediction();
      else if (what === 'jump') peek(target.dataset.file, target.dataset.line, target.dataset.end);
      else if (what === 'file') { if (!canvas.justDropped()) toggleFileCard(target.dataset.id); }
      else if (what === 'fileClose') closeFile();
      else if (what === 'assetOpen') openAsset(target.dataset.file, target.dataset.line ? { line: Number(target.dataset.line), end: Number(target.dataset.end) || Number(target.dataset.line), label: target.dataset.label || '' } : undefined);
      else if (what === 'assetWhole') { if (ui.asset) { ui.asset.range = undefined; drawAsset(); } }
      else if (what === 'assetRaw') { if (ui.asset) { ui.asset.raw = !ui.asset.raw; drawAsset(); } }
      else if (what === 'linRead') { const item = linReads[Number(target.dataset.at)]; if (item) openProse(item); }
      else if (what === 'processAi') openProcess({ id: target.dataset.id });
      else if (what === 'flowView') { ui.ai.view = target.dataset.view; if (target.dataset.id) showProcessStep(target.dataset.id, true); else drawAi(); }
      else if (what === 'pseudoView') { ui.pseudoView = target.dataset.view; const value = webState.get() || {}; webState.set({ ...value, bins: { ...(value.bins || {}), pseudoView: ui.pseudoView } }); draw(); }
      else if (what === 'flowPick') { const state = ui.ai.process; if (state) { state.flowOpen = state.flowOpen === target.dataset.id ? undefined : target.dataset.id; drawAi(); const row = [...(aiPanel.querySelectorAll?.('[data-prid]') || [])].find(node => node.dataset?.prid === target.dataset.id); row?.querySelector?.('button')?.focus?.({ preventScroll: true }); row?.scrollIntoView?.({ block: 'nearest' }); } }
      else if (what === 'chartShut') { const state = ui.ai.process; if (state) { state.chartShut ||= new Set(); const id = target.dataset.id; if (state.chartShut.has(id)) state.chartShut.delete(id); else state.chartShut.add(id); drawAi(); } }
      else if (what === 'handsTo') void showStepIn(target.dataset.part, target.dataset.stage, 'step:' + target.dataset.ref);
      else if (what === 'gotMore') { const more = ui.gotMore || (ui.gotMore = new Set()), key = target.dataset.key; if (more.has(key)) more.delete(key); else more.add(key); drawAi(); }
      else if (what === 'processKey') { const state = ui.ai.process, id = state?.result?.process && idOfKey(state.result.process.steps, '', target.dataset.key); if (id) { state.open.add(id); showProcessStep(id); } }
      else if (what === 'flowClose') closeFlow(true);
      else if (what === 'flowGo') void goPath(JSON.parse(target.dataset.path || '[]'));
      else if (what === 'runShow') void showRun();
      else if (what === 'runCite') void showRunSteps(String(target.dataset.steps || '').split(',').map(Number));
      else if (what === 'runStop') void showRunStop(target.dataset.part, target.dataset.stage, target.dataset.ref);
      else if (what === 'flowAlt') { if (ui.flow) { ui.flow.req = ++seq; ui.flow.focus = { part: target.dataset.part, stage: target.dataset.stage }; ui.flow.storyReq = undefined; ui.flow.storyStatus = undefined; send('map/flow', { req: ui.flow.req, q: ui.flow.flow.q, focusPart: target.dataset.part, focusStage: target.dataset.stage }); drawFlow(); } }
      else if (what === 'assetClose') closeAsset(true);
      else if (what === 'aiPanel') openAi();
      else if (what === 'aiClose') closeAi({ focus: true });
      else if (what === 'aiFor') openAiFor({ part: target.dataset.part, ...(target.dataset.stage ? { stage: target.dataset.stage } : {}), ...(target.dataset.step ? { step: target.dataset.step, title: target.dataset.name || '' } : {}) });
      else if (what === 'aiScopeClear') { ui.ai.scope = undefined; drawAiList(); }
      else if (what === 'aiGo') { openAiCard(target.dataset.kind || 'ai', target.dataset.id); void goPath(JSON.parse(target.dataset.path || '[]')); }
      else if (what === 'aiBack') aiBack();
      else if (what === 'processOpen') openProcess({ ...(target.dataset.id ? { id: target.dataset.id } : {}), ...(target.dataset.key ? { key: target.dataset.key } : {}), ...(target.dataset.file ? { file: target.dataset.file, symbol: target.dataset.symbol, ...(Number(target.dataset.line) ? { line: Number(target.dataset.line) } : {}) } : {}) });
      else if (what === 'processRoot') openProcess({ key: target.dataset.key });
      else if (what === 'processCite') showProcessStep(target.dataset.id);
      else if (what === 'processShut') { const state = ui.ai.process, id = target.dataset.id; if (state) { if (state.shut.has(id)) state.shut.delete(id); else state.shut.add(id); drawAi(); } }
      else if (what === 'processStoryMore') { if (ui.ai.process) { ui.ai.process.storyOpen = !ui.ai.process.storyOpen; drawAi(); } }
      else if (what === 'guardsOpen') { const state = ui.ai.process, key = target.dataset.id; if (state) { state.guardsOpen ||= new Set(); if (!state.guardsOpen.delete(key)) state.guardsOpen.add(key); drawAi(); [...(aiPanel.querySelectorAll?.('button') || [])].find(node => node.dataset?.bins === 'guardsOpen' && node.dataset.id === key)?.focus?.({ preventScroll: true }); } }
      else if (what === 'processToggle') { const state = ui.ai.process, key = target.dataset.id; if (state) { if (state.open.has(key)) state.open.delete(key); else state.open.add(key); drawAi(); } }
      else if (what === 'logicAi' || what === 'logicMl') { if (!ui.ai.open) openAi(); openAiCard(what === 'logicMl' ? 'ml' : 'ai', target.dataset.id); }
      else if (what === 'logicRule') { const at = target.dataset.at; ui.ruleOpen ||= new Set(); if (ui.ruleOpen.has(at)) ui.ruleOpen.delete(at); else ui.ruleOpen.add(at); draw(); }
      else if (what === 'logicCall') { if (target.dataset.key) openProcess({ key: target.dataset.key }); else openReferenceName(target.dataset.name); }
      else if (what === 'aiCite') { const piece = Number(target.dataset.piece); if (ui.ai.card) { ui.ai.card.more.add('p' + piece); drawAi(); const node = aiPanel.querySelector?.('#bn-ai-piece-' + piece); node?.scrollIntoView?.({ block: 'start' }); node?.classList?.add('flash'); setTimeout(() => node?.classList?.remove('flash'), 1600); } }
      else if (what === 'aiMore') { const key = target.dataset.key; if (ui.ai.card) { if (ui.ai.card.more.has(key)) ui.ai.card.more.delete(key); else ui.ai.card.more.add(key); drawAi(); } }
      else if (what === 'assetEditor') { if (ui.asset) { ui.asset.openReq = ++seq; ui.asset.message = 'Opening the editor…'; send('map/asset', { req: ui.asset.openReq, file: ui.asset.file, open: true }); drawAsset(); } }
      else if (what === 'sourceOpen' && lightWalk(target.closest?.('[data-pcfrom]') || target, true)) { /* lit beside it */ }
      else if (what === 'referenceOpen' || what === 'sourceOpen') openReference(target);
      else if (what === 'whereGo') goToFunction(target.dataset.file, target.dataset.symbol, target.dataset.line);
      else if (what === 'returnBack') stepBack();
      else if (what === 'whereMore') { const key = logicKey(ui.path.at(-1)); ui.whereOpen = ui.whereOpen === key ? undefined : key; draw(); }
      else if (what === 'plainLine') { const node = ui.path.at(-1), key = logicKey(node) + ':' + target.dataset.at; ui.plainOpen = ui.plainOpen === key ? undefined : key; draw(); }
      else if (what === 'referenceClose') closeReference();
      else if (what === 'sourceExpand') toggleSourceSize();
      else if (what === 'sourceEditor') openSourceEditor();
      else if (what === 'valueStart') startValueFlow(target);
      else if (what === 'valuePick') pickValue(target);
      else if (what === 'valueEvidence') showValueEvidence(target.dataset);
      else if (what === 'valueEvidenceClose') closeValueEvidence();
      else if (what === 'yamoriToggle') {
        const state = noteState();
        const wasOpen = !notePin.hidden;
        if (state) { state.open = !state.open; state.presented = true; }
        else if (!wasOpen && ui.path.at(-1)?.position !== undefined) startConnections('', true);
        else ui.yamoriHint = !ui.yamoriHint;
        paintConnections({ focus: !wasOpen, visit: !wasOpen });
        if (wasOpen) gecko.focus?.({ preventScroll: true });
      }
      else if (what === 'connectionsOpen') {
        const key = target.dataset.key;
        const entry = key && ui.frame?.frame.layout.kids.find(kid => kid.item.key === key);
        if (!key || entry) startConnections(target.dataset.name || '', true, entry ? nodeOf(entry.item) : undefined, key);
        notePin.focus?.({ preventScroll: true });
      }
      else if (what === 'connectionsRefresh') {
        const state = noteState();
        if (state) { state.sourceOpen = false; askConnections(state); paintConnections({ focus: true }); }
      }
      else if (what === 'yamoriPage') {
        const state = noteState(), edges = noteEdges(state);
        const pick = edges[edges.indexOf(currentNote(state)) + Number(target.dataset.delta)];
        if (state && pick) {
          Object.assign(state, { pick: pick.id, position: undefined, sourceOpen: false, sourceReq: undefined, source: undefined, context: undefined });
          notePin.scrollTop = 0;
          if (state.guideOpen && !pick.annotation?.story) askConnections(state, undefined, pick.id);
          paintConnections({ visit: true });
          const next = [...notePin.querySelectorAll('button')].find(button =>
            button.dataset.bins === 'yamoriPage' && button.dataset.delta === target.dataset.delta && !button.disabled);
          (next || notePin).focus?.({ preventScroll: true });
        }
      }
      else if (what === 'yamoriGuide') {
        const state = noteState(), edge = currentNote(state);
        if (edge) {
          state.guideOpen = !state.guideOpen;
          if (state.guideOpen && !edge.annotation?.story) askConnections(state, undefined, edge.id);
          paintConnections();
          notePin.querySelector?.(state.guideOpen ? '#bn-yamori-walkthrough' : '[data-guide]')?.focus?.();
        }
      }
      else if (what === 'yamoriReference') {
        const state = noteState(), edge = currentNote(state);
        const refs = noteContextData(state, edge);
        const explicit = refs.files.find(file => file.file === target.dataset.reffile);
        const fromFile = explicit ? refs.values.filter(item => item.assets.some(asset => asset.file === explicit.file)) : [];
        const value = refs.values.find(item => item.name === target.dataset.refname) || (fromFile.length === 1 ? fromFile[0] : undefined);
        const file = explicit?.file || (value?.assets.length === 1 ? value.assets[0].file : undefined);
        if (edge && (file || value)) {
          state.context = { name: value?.name, file, trigger: { name: target.dataset.refname, file: target.dataset.reffile } };
          if (file) requestNoteAsset(state, edge);
          paintConnections();
          notePin.querySelector?.('#bn-yamori-context-heading')?.focus?.();
        }
      }
      else if (what === 'yamoriReferenceClose') closeNoteContext();
      else if (what === 'yamoriAssetOpen') {
        const state = noteState(), edge = currentNote(state);
        if (edge && state.context?.file && !state.context.openReq) {
          requestNoteAsset(state, edge, true);
          paintConnections();
        }
      }
      else if (what === 'connectionEvidence') {
        const state = noteState(), edge = currentNote(state);
        if (edge?.id === target.dataset.edge) {
          state.sourceOpen = !state.sourceOpen;
          state.source = state.sourceReq = state.sourceError = undefined;
          if (state.sourceOpen) askConnections(state, edge.id);
          paintConnections();
          notePin.querySelector?.(state.sourceOpen ? '#bn-yamori-evidence-heading' : '[data-edge]')?.focus?.();
        }
      }
      else if (what === 'logicTab') showLogicTab(target.dataset.tab, true);
      else if (what === 'logicClearFilter') {
        const input = target.closest?.('.bn-logic-search')?.querySelector?.('input');
        if (input) { input.value = ''; filterLogicRules(input); input.focus?.({ preventScroll: true }); }
      }
      else if (what === 'logicRequest') openLogicRequest(target.dataset);
      else if (what === 'logicRequestClose') showLogicTab('behavior', true);
      else if (what === 'logicSubmit') submitLogicRequest(target.dataset.action);
      else if (what === 'logicSteer') {
        const action = target.dataset.action;
        if (action === 'steerCancel' && ui.logicDraft) { ui.logicDraft.sent = undefined; ui.logicDraft.saving = false; }
        send(action, target.dataset.id ? { id: target.dataset.id } : {});
        if (action === 'steerCancel') draw();
      }
      else if (what === 'logicFollow') void followLogicStep(target.dataset);
      else if (what === 'logicOpen') openLogicSheet(target.dataset.tab);
      else if (what === 'descEdit') { ui.describeEdit = target.dataset.key; ui.describeDraft = undefined; draw(); raf(() => el.querySelector?.('[data-desc]')?.focus?.()); }
      else if (what === 'descCancel') { ui.describeEdit = undefined; ui.describeDraft = undefined; draw(); }
      else if (what === 'descSave') saveDescription(target.dataset.key, Array.from(el.querySelectorAll?.('[data-desc]') || []).find(node => node.dataset.desc === target.dataset.key)?.value ?? ui.describeDraft);
      else if (what === 'descReset') saveDescription(target.dataset.key, '');
      else if (what === 'describe') describe();
      else if (what === 'chip') openFile(target.dataset.key);
      else if (what === 'notesMove') { send('moveNotes', {}); announce('Moving the notes'); }
      else if (what === 'notesKeep') { send('keepNotes', {}); announce('Notes stay where they are'); }
      else if (what === 'update') {
        if (target.dataset.stage) send('refreshStage', { part: target.dataset.part, stage: target.dataset.stage });
        else send('refreshPart', { part: target.dataset.part });
        announce('Updating the map from the changed code');
      }
      else if (what === 'list') { closeMenu(); toggleList(); }
      else if (what === 'health') { closeMenu(); toggleHealth(); }
      else if (what === 'learningMark') trackLearning('mark');
      else if (what === 'learningClear') send('map/learning', { req: ++seq, action: 'clear' });
      else if (what === 'learningOpen') {
        const visit = trail.visits[Number(target.dataset.index)];
        if (visit) {
          toggleAgents(false, false);
          void goPath(visit.path).then(() => {
            if (ui.path.at(-1)?.key !== visit.path.at(-1)) announce('This place has moved on the map.');
          });
        }
      }
      else if (what === 'agentsToggle') toggleAgents();
      else if (what === 'agentsClose') toggleAgents(false);
      else if (what === 'agentsRefresh') refreshAgents(true);
      else if (what === 'historyDelete') { if (ui.historyConfirm) { ui.historyConfirm = false; refreshAgents(false, undefined, { deleteHistory: true }); } else { ui.historyConfirm = true; drawAgents(); } }
      else if (what === 'historyKeep') { ui.historyConfirm = false; drawAgents(); }
      else if (what === 'branchMenu') toggleBranchMenu();
      else if (what === 'branchPick') pickBranch(target.dataset.ref);
      else if (what === 'branchClear') clearBranch();
      else if (what === 'branchPanel') { ui.branchPanel = true; drawBranchBar(); }
      else if (what === 'branchFollow') followCheckout();
      else if (what === 'branchCommit') { ui.branchCommit = target.dataset.short && ui.branchCommit !== target.dataset.short ? target.dataset.short : undefined; drawBranchBar(); draw(); }
      else if (what === 'branchGo') { try { void goPath(JSON.parse(target.dataset.path)); } catch { /* A path the map no longer has. */ } }
      else if (what === 'healthOpen') { toggleHealth(false); void goPath(['job:' + target.dataset.part]); }
      else if (what === 'healthRemap') { if (shell().busy) return; send('remapPart', { id: target.dataset.part }); (ui.remapping ||= new Set()).add(target.dataset.part); drawHealth(); announce('Mapping this part again: the planner places what is missing.'); }
      else if (what === 'healthRetry') { askHealth({ force: true }); drawHealth(); }
      else if (what === 'planView') openPlanView();
      else if (what === 'planNote') { ui.planNoting = target.dataset.step; redrawPlan(); el.querySelector?.('textarea[data-plannote]')?.focus?.(); }
      else if (what === 'planNoteCancel') { delete ui.planDrafts?.[ui.planNoting]; ui.planNoting = undefined; redrawPlan(); }
      else if (what === 'planNoteSave') {
        const id = target.dataset.step, step = data.plan?.plan?.steps?.find(item => item.id === id), text = String(ui.planDrafts?.[id] || '').trim();
        if (step && text) { send('planNote', { step: id, note: step.note ? step.note + '\n' + text : text }); step.note = step.note ? step.note + '\n' + text : text; delete ui.planDrafts[id]; ui.planNoting = undefined; announce('Note saved with the plan' + (shell().terminalChat ? ' and typed into your agent\u2019s prompt' : '')); redrawPlan(); }
      }
      else if (what === 'planDetail') { send('planDetail', { step: target.dataset.step }); planWaiting(); data.plan = { ...data.plan, busy: { local: true, stage: 'detail', text: 'Writing pseudocode for \u201c' + (data.plan?.plan?.steps?.find(item => item.id === target.dataset.step)?.title || 'this step') + '\u201d…' } }; announce('Writing proposed pseudocode (one small AI request)'); redrawPlan(); }
      else if (what === 'planClose') openPlanView(false);
      else if (what === 'planDelete') { ui.planDeleting = data.plan?.plan?.id; drawPlanView(); el.querySelector?.('[data-bins="planDeleteNo"]')?.focus?.(); }
      else if (what === 'planDeleteNo') { ui.planDeleting = undefined; drawPlanView(); }
      else if (what === 'planDeleteYes') {
        const goal = data.plan?.plan?.goal;
        send('planDelete', { plan: target.dataset.plan });
        ui.planDeleting = undefined; data.plan = undefined; ui.planned = new Map();
        openPlanView(false); draw();
        announce('Deleted the plan' + (goal ? ': ' + goal : '') + '.');
      }
      else if (what === 'planShow') void showPlanStep(target.dataset.step);
      else if (what === 'planToggle') { ui.showPlan = !ui.showPlan; draw(); announce(ui.showPlan ? 'Showing what the plan will change' : 'Plan marks hidden'); }
      else if (what === 'openPlan') { (ui.planOpen ||= new Set()).add(target.dataset.step); openPlanView(true); }
      else if (what === 'planApprove') { send('planApprove', { plan: target.dataset.plan }); announce('Your agent in the terminal is told to do this plan.'); }
      else if (what === 'hit') void goHit(Number(target.dataset.index) || 0);
      else if (what === 'method') void openMethod(target.dataset.part, target.dataset.stage, target.dataset.key);
      else if (what === 'classDoc') openLogicSheet('pseudocode');
      else if (what === 'listGo') void goPath(JSON.parse(target.dataset.path || '[]'));
      return;
    }
    const bin = event.target.closest?.('[data-bin]');
    const moved = ui.press && event.clientX !== undefined && Math.hypot(event.clientX - ui.press.x, event.clientY - ui.press.y) >= 4;
    if (bin && !bin.classList.contains('sibling') && !moved && !canvas.justDropped()) pressBin(bin.dataset.bin);
  });
  // A part the feature shown changes tells its story in the card; pressed again, or any other box: inside.
  function pressBin(key) {
    ui.focusKey = key;
    if (atParts() && binsWorktrees.press(ui.frame?.frame.layout.kids.find(kid => kid.item.key === key)?.item)) return;
    void enter(key);
  }
  // A step's file chip, or a double-click on a step with no inner steps: its file here,
  // and the source peeked in the editor.
  function openFile(key) {
    const entry = ui.frame?.frame.layout.kids.find(kid => kid.item.key === key);
    if (!entry) return;
    peek(entry.item.file, entry.item.lines?.[0], entry.item.lines?.[1]);
    if (!entry.item.inner) { ui.focusKey = key; void enter(key); }
  }
  // Plan cards remember which are open (across redraws); a picked file opens its own.
  el.addEventListener('toggle', event => {
    // A question's "See the code" stays open across redraws.
    const code = event.target?.dataset?.askcode;
    if (code) { if (event.target.open) asks.code.add(Number(code)); else asks.code.delete(Number(code)); return; }
    const rule = event.target?.dataset?.logicrule;
    if (rule) {
      ui.logicExpanded ||= new Set();
      if (event.target.open) ui.logicExpanded.add(rule); else ui.logicExpanded.delete(rule);
      return;
    }
    const id = event.target?.dataset?.plancard;
    if (!id) return;
    ui.planOpen ||= new Set();
    const was = ui.planOpen.has(id);
    if (event.target.open) ui.planOpen.add(id); else ui.planOpen.delete(id);
    if (was !== event.target.open && !editing()) redrawPlan();
  }, true);
  el.addEventListener('input', event => {
    if (event.target?.id === 'bn-agent-model') { editAgentSetting(event.target); return; }
    if (event.target?.dataset?.branchfind) { ui.branchFind = event.target.value; drawBranchList(); return; }
    if (event.target?.dataset?.valueSearch) { filterValues(event.target); return; }
    if (event.target?.dataset?.logicfilter) filterLogicRules(event.target);
    if (event.target?.dataset?.logicintent && ui.logicDraft) {
      ui.logicDraft.text = event.target.value;
      for (const button of el.querySelectorAll?.('[data-bins]') || []) if (button.dataset.bins === 'logicSubmit') {
        button.disabled = !ui.logicDraft.text.trim() || (button.dataset.action === 'preview' && (shell().trusted === false || !!shell().busy));
      }
    }
    if (event.target?.dataset?.desc) ui.describeDraft = event.target.value;
    const step = event.target?.dataset?.plannote;
    if (step) { (ui.planDrafts ||= {})[step] = event.target.value; const save = event.target.parentNode?.querySelector?.('[data-bins="planNoteSave"]'); if (save) save.disabled = !event.target.value.trim(); }
  });
  // The plan's sheets again (the Plan view, or the map's planned bins), keeping a note being typed.
  function redrawPlan() { if (editing()) return; if (ui.planView) drawPlanView(); else draw(); }
  el.addEventListener('dblclick', event => {
    const bin = event.target.closest?.('[data-bin]');
    if (bin && !bin.classList.contains('sibling') && bin.classList.contains('step')) openFile(bin.dataset.bin);
  });
  el.addEventListener('keydown', event => {
    if (!insideBox.hidden && insideBox.contains?.(event.target)) {
      if (inside.key(event, drawInside, () => goBack())) return;
    }
    if (event.target?.dataset?.desc) {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault?.(); saveDescription(event.target.dataset.desc, event.target.value); return; }
      if (event.key === 'Escape') { event.preventDefault?.(); ui.describeEdit = undefined; ui.describeDraft = undefined; draw(); return; }
    }
    if (!agentsPanel.hidden && event.key === 'Escape') { event.preventDefault?.(); toggleAgents(false); return; }
    // On the whole map there is no level to leave, so Esc leaves the feature shown.
    if (event.key === 'Escape' && binsWorktrees.isOpen() && (!ui.path.length || event.target?.closest?.('.bn-wt-panel, .bn-wt-bar, .bn-wt-line'))) { event.preventDefault?.(); binsWorktrees.back(); return; }
    if (event.key === 'Escape' && binsAgents.isOpen() && event.target?.closest?.('.bn-agent-card')) { event.preventDefault?.(); binsAgents.close(); chrome(); return; }
    if (ui.branchMenu && branchKey(event)) return;
    if (ui.branchMenu && event.key === 'Escape') { event.preventDefault?.(); toggleBranchMenu(false); el.querySelector?.('.bn-tl-branchbtn')?.focus?.(); return; }
    if (event.key === 'Escape' && !notePin.hidden && !noteLayer.hidden && event.target?.closest?.('.bn-yamori')) {
      event.preventDefault?.();
      const state = noteState();
      if (state?.context) closeNoteContext();
      else if (state?.sourceOpen) { state.sourceOpen = false; state.sourceReq = undefined; paintConnections(); notePin.querySelector?.('[data-edge]')?.focus?.(); }
      else if (state?.guideOpen) { state.guideOpen = false; paintConnections(); notePin.querySelector?.('[data-guide]')?.focus?.(); }
      else { if (state) state.open = false; ui.yamoriHint = false; paintConnections(); gecko.focus?.(); }
      return;
    }
    if (event.key === 'Escape' && scopedValueFlow() && ui.logicTabs?.get(scopedValueFlow().scope) === 'value') {
      event.preventDefault?.();
      const flow = scopedValueFlow();
      if (flow.evidence) closeValueEvidence();
      else showLogicTab(flow.returnTab, true);
      return;
    }
    if (event.target?.dataset?.valueSearch && event.key === 'Enter') {
      const first = [...(event.target.parentNode.querySelectorAll?.('.bn-value-option') || [])].find(option => !option.hidden);
      if (first) { event.preventDefault?.(); pickValue(first); }
      return;
    }
    if (event.target?.matches?.('input, textarea, select, [contenteditable="true"]')) return;
    if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault?.(); search.focus?.(); return; }
    const bin = event.target?.dataset?.bin ? event.target : undefined;
    if ((event.key === 'l' || event.key === 'L') && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault?.(); toggleList(); return; }
    if (asks.open && event.key === 'Escape') { event.preventDefault?.(); setAsksOpen(false); askPill.focus?.(); return; }
    if (ui.asset && event.key === 'Escape' && !event.target?.closest?.('.bn-search')) { event.preventDefault?.(); closeAsset(true); return; }
    if (ui.flow && event.key === 'Escape' && !event.target?.closest?.('.bn-search')) { event.preventDefault?.(); closeFlow(true); return; }
    if (ui.ai.open && event.key === 'Escape' && !event.target?.closest?.('.bn-search')) { event.preventDefault?.(); if (ui.ai.card) closeAiCard(); else closeAi({ focus: true }); return; }
    if (ui.fileOpen && event.key === 'Escape') { event.preventDefault?.(); const id = ui.fileOpen; closeFile(); (world.children ? [...world.children] : []).find(node => node.dataset?.id === id)?.focus?.({ preventScroll: true }); return; }
    if (legend.open && event.key === 'Escape') { event.preventDefault?.(); legend.open = false; legend.querySelector?.('summary')?.focus?.(); return; }
    if (ui.health && event.key === 'Escape') { event.preventDefault?.(); toggleHealth(false); return; }
    if (ui.list && event.key === 'Escape') { event.preventDefault?.(); toggleList(false); return; }
    if (ui.planView && event.key === 'Escape') { event.preventDefault?.(); if (ui.planPick) { ui.planPick = undefined; drawPlanView(); } else openPlanView(false); return; }
    if (event.key === 'Escape' && ui.reference && ui.reference.scope === logicKey(ui.path.at(-1)) && ui.logicTabs?.get(ui.reference.scope) === 'pseudocode') {
      event.preventDefault?.(); if (ui.reference.expanded) toggleSourceSize(); else closeReference(); return;
    }
    if (event.key === 'Escape' || (event.key === 'ArrowLeft' && event.altKey)) { event.preventDefault?.(); stepBack(); return; }
    if ((event.key === 'Enter' || event.key === ' ') && bin) { event.preventDefault?.(); pressBin(bin.dataset.bin); return; }
    if (!bin) return;
    const bins = currentBins(), index = bins.indexOf(bin);
    const next = { ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: bins.length - 1 }[event.key];
    if (next === undefined) {
      if ('+=-_0'.includes(event.key) && event.key && !event.metaKey && !event.ctrlKey) { event.preventDefault?.(); if (event.key === '0') canvas.onFit(); else canvas.zoomAt(event.key === '-' || event.key === '_' ? 1 / 1.2 : 1.2); }
      return;
    }
    event.preventDefault?.();
    const target = bins[(next + bins.length) % bins.length];
    if (target) { ui.focusKey = target.dataset.bin; roving(); target.focus?.({ preventScroll: true }); }
  });

  // Someone is typing a note: keep the sheet (its draft is kept anyway).
  const editing = () => { const active = doc().activeElement; return !!(active?.dataset?.plannote || active?.dataset?.desc || active?.dataset?.logicintent || active?.dataset?.logicfilter) && el.contains?.(active); };
  // Where to land: the remembered place, else the only job, else the system.
  function land() {
    if (ui.landed || !partsList().length) return;
    ui.landed = true;
    const saved = webState.get()?.bins?.path;
    const jobs = jobsOf();
    let path = [];
    if (Array.isArray(saved) && saved.length && jobs.some(job => job.key === saved[0].key)) path = saved.filter(node => ['job', 'stage', 'step', 'part', 'file'].includes(node.kind)).map(node => ({ ...node }));
    else if (jobs.length === 1) path = [nodeOf(jobs[0])];
    ui.path = path;
    request(ui.path);
    draw();
    if (ui.wantGo) { const place = ui.wantGo; ui.wantGo = undefined; void goTo(place); }
  }

  // --- Yamori's own work: AI CLI wording jobs and reading past sessions ---
  // map/activity snapshots: working (word, item, steps, progress, attempt), then done
  // (held 800 ms) or skipped (the ticks become "skipped", held 1500 ms), then quiet: the
  // strip and corner word leave the DOM and the marks go. Never stored, never focused.
  const agent = { now: undefined, keys: new Set(), timer: undefined, shown: [], earlierOpen: false, still: false, job: undefined };
  const AGENT_HOLD = { done: 800, skipped: 1500 };
  const agentStill = () => agent.still || reducedMotion();
  function agentKeysFor(activity) {
    const keys = new Set();
    for (const place of activity?.places || []) {
      keys.add('job:' + place.part); keys.add('stage:' + place.stage);
      if (place.position < 0) continue;
      const payload = data.steps[place.part], rows = payload?.stages?.[place.stage] || [], refOf = row => payload.files[row.f] + '#' + row.symbol;
      let row = rows.find(item => item.position === place.position);
      if (!row && place.symbol && activity.file) keys.add('step:' + activity.file + '#' + place.symbol);
      for (let guard = 0; row && guard < 12; guard++) { keys.add('step:' + refOf(row)); row = row.parent ? rows.find(item => refOf(item) === row.parent) : undefined; }
    }
    return keys;
  }
  // The "working" word and pulse on every bin (and the open card) the item sits in.
  function agentMarks() {
    const walk = node => {
      for (const child of node?.children ? [...node.children] : []) {
        const key = child.dataset?.bin || child.dataset?.container;
        if (key && child.classList?.contains('bn-bin')) {
          const on = agent.keys.has(key);
          child.classList.toggle('agent-working', on);
          const head = [...(child.children || [])].find(part => part.classList?.contains('bn-head') || part.classList?.contains('bn-sheet-head'));
          const target = head && ([...(head.children || [])].find(part => part.classList?.contains('bn-title') || part.classList?.contains('bn-sheet-title')) || head);
          const mark = target && [...(target.children || [])].find(part => part.classList?.contains('bn-agent-mark'));
          if (on && target && !mark) target.append(h('span', { class: 'bn-agent-mark' }, 'working'));
          if (!on && mark) mark.remove?.();
        }
        if (child.children?.length && !child.classList?.contains('bn-doc')) walk(child);
      }
    };
    walk(world);
    agentView.apply();
    // The river is always under the map (once the map is there), following your focus.
    if (!timelineView.open && (data.parts || Object.keys(data.sys).length)) timelineView.toggle(true);
    const spec = focusSpec();
    // A part in focus: its rules read again (a hand edit in AGENTS.md shows).
    if (spec?.part && spec.part !== ui.rulesPart) rulesView.request();
    ui.rulesPart = spec?.part;
    timelineView.focus(spec);
    timelineView.redraw();
  }
  function agentQuiet() {
    clearTimeout(agent.timer);
    noteLayer.dataset.working = 'false';
    gecko.title = '';
    agent.now = undefined; agent.keys = new Set(); agent.shown = []; agent.job = undefined;
    agentMarks();
    agentWord.hidden = true; agentWord.replaceChildren();
    agentUnpeek(true);
    agentStrip.replaceChildren();
  }
  // What Yamori is doing is a card on the gecko, not a strip over the river: it opens
  // while you point at the gecko at work (out on the map, or on Yamori's button, also on focus)
  // or at the card itself, and closes a moment after you leave both.
  const card = { anchor: undefined, timer: undefined };
  function agentPeek(anchor) {
    clearTimeout(card.timer);
    if (!anchor || !agent.now || agent.now.kind === 'connection' || !agentStrip.children?.length) return;
    card.anchor = anchor;
    agentStrip.hidden = false;
    placePeek();
  }
  function agentUnpeek(now) {
    clearTimeout(card.timer);
    const close = () => { card.anchor = undefined; agentStrip.hidden = true; };
    if (now) close(); else card.timer = setTimeout(close, 300);
  }
  // Next to the gecko: above it when there is room, else below; inside the map and clear of
  // the panel on its right.
  function placePeek() {
    const wrap = agentStrip.parentNode?.getBoundingClientRect?.(), at = card.anchor?.getBoundingClientRect?.();
    if (!wrap || !at) return;
    const panel = el.querySelector?.('.bn-tl-card')?.getBoundingClientRect?.();
    const right = panel?.width && panel.left > wrap.left + wrap.width / 2 ? panel.left - wrap.left : wrap.width;
    const width = Math.max(220, Math.min(380, right - 24));
    const left = Math.max(12, Math.min(right - width - 12, at.left + at.width / 2 - wrap.left - width / 2));
    const above = at.top - wrap.top > 150;
    Object.assign(agentStrip.style, { left: left + 'px', width: width + 'px', top: above ? 'auto' : at.bottom - wrap.top + 8 + 'px', bottom: above ? wrap.bottom - at.top + 8 + 'px' : 'auto' });
  }
  gecko.addEventListener('pointerenter', () => agentPeek(gecko));
  gecko.addEventListener('pointerleave', () => agentUnpeek());
  gecko.addEventListener('focus', () => agentPeek(gecko));
  gecko.addEventListener('blur', () => agentUnpeek());
  agentStrip.addEventListener('pointerenter', () => clearTimeout(card.timer));
  agentStrip.addEventListener('pointerleave', () => agentUnpeek());
  function agentStripEl(activity) {
    const steps = activity.steps || [], recent = steps.slice(-3), earlier = steps.slice(0, -3);
    const fresh = new Set(recent.filter(text => !agent.shown.includes(text)));
    agent.shown = steps.slice();
    const skipped = activity.state === 'skipped';
    const words = [activity.where, activity.target].filter(Boolean);
    const who = h('div', { class: 'bn-ag-who' }, words.length > 1 ? [words[0] + ' · ', h('b', {}, words[1])] : h('b', {}, words[0] || 'Yamori'), ' · ' + (skipped ? 'skipped' : activity.state === 'done' ? 'done' : 'working'));
    const list = h('ol', { class: 'bn-ag-steps' }, (agent.earlierOpen ? earlier : []).map(text => h('li', {}, text)),
      recent.map((text, index) => h('li', { class: (index === recent.length - 1 ? 'now' : '') + (fresh.has(text) && !agentStill() ? ' fresh' : '') }, text)));
    const more = earlier.length ? h('button', { type: 'button', class: 'bn-ag-earlier', data: { bins: 'agentEarlier' }, 'aria-expanded': agent.earlierOpen ? 'true' : 'false' }, (agent.earlierOpen ? 'Hide earlier steps' : 'earlier steps · ' + earlier.length)) : undefined;
    const attempt = Math.max(1, Math.min(3, Number(activity.attempt) || 1));
    const tries = skipped ? h('span', { class: 'bn-ag-skipped' }, 'skipped')
      : h('span', { class: 'bn-ag-tries', 'aria-label': 'Try ' + attempt + ' of 3' }, h('span', { class: 'bn-ag-ticks', 'aria-hidden': 'true' }, [1, 2, 3].map(n => h('i', { class: n <= attempt ? 'on' : '' }))), 'try ' + attempt + ' of 3');
    const progress = activity.total > 1 || activity.index > 1 ? h('span', {}, (activity.index || 1) + ' of ' + (activity.total || 1)) : undefined;
    // The Yamori gecko at work (Read's own activity scene): it sways while reading, the dots
    // pulse while thinking, the pencil moves while drafting, it nods while checking.
    const stage = skipped ? 'skipped' : activity.state === 'done' ? 'done' : ({ Reading: 'read', Thinking: 'think', Drafting: 'write', Checking: 'review' }[activity.word] || 'think');
    const scene = h('span', { class: 'bn-ag-scene', 'aria-hidden': 'true', data: { stage } },
      h('span', { class: 'bn-yamori-gecko bn-ag-gecko' }),
      h('span', { class: 'bn-ag-prop' }, { read: '≡', think: '···', write: '✎', review: '✓', done: '✓', skipped: '–' }[stage]));
    return [h('div', { class: 'bn-ag-main' }, scene, h('div', {}, who, more, list)), h('div', { class: 'bn-ag-side' }, progress, tries)];
  }
  // The bins the gecko may walk to, the most specific first: the job's own step (from its
  // function), then the steps around it, its stage, its part.
  function localKeysFor(activity, keys) {
    const symbol = /^([\w$.]+)\(\)$/.exec(activity?.target || '')?.[1];
    const rank = key => (key.startsWith('step:') ? 0 : key.startsWith('stage:') ? 1 : 2);
    return [...new Set([...(symbol && activity.file ? ['step:' + activity.file + '#' + symbol] : []), ...[...keys].sort((a, b) => rank(a) - rank(b))])];
  }
  // Reading past agent sessions in the background: Yamori's own gecko reads on the stage the
  // session just read worked in most (its part when the stage is not drawn), and glows when the
  // last one is in.
  function indexGecko(index, part, stage) {
    if (!index.enabled || !index.total) return;
    const reading = index.done < index.total;
    if (!reading && !ui.indexing) return;
    ui.indexing = reading;
    onAgentActivity({ kind: 'index', state: reading ? 'working' : 'done', word: reading ? 'Reading' : 'Done', where: part ? partOf(part)?.name || '' : '',
      target: 'Reading past agent sessions · ' + index.done + ' of ' + index.total, attempt: 1, steps: [],
      places: part ? [{ part, stage, position: -1, symbol: '' }] : [] });
  }
  function onAgentActivity(activity) {
    clearTimeout(agent.timer);
    if (!activity || activity.state === 'quiet') { agentView.local(activity); agentQuiet(); return; }
    agent.still = !!activity.reduceMotion;
    el.classList.toggle('bn-still', agent.still);
    if (agentStill()) stopGeckoVisit();
    const visiting = activity.kind === 'connection' && activity.state !== 'skipped' && activity.state !== 'done';
    const arrived = visiting && noteLayer.dataset.working !== 'true';
    noteLayer.dataset.working = String(visiting);
    if (arrived && !noteLayer.hidden) geckoVisit(notePin.hidden ? world.querySelector?.('.bn-sheet-title') : notePin);
    agent.now = activity;
    agent.keys = agentKeysFor(activity);
    for (const part of new Set((activity.places || []).map(place => place.part))) want('steps', { part });
    // Yamori's gecko walks to the job's bin (a canvas note has its own visit).
    agentView.local(activity.kind === 'connection' ? undefined : activity, localKeysFor(activity, agent.keys));
    agentMarks();
    gecko.title = visiting ? 'Yamori is writing a canvas note' : '';
    if (activity.kind === 'connection' && !noteLayer.hidden) {
      agentWord.hidden = true;
      agentUnpeek(true);
      agentStrip.replaceChildren();
      if (arrived) announce('Yamori is writing a canvas note.');
      if (activity.state === 'done' || activity.state === 'skipped') agent.timer = setTimeout(agentQuiet, AGENT_HOLD[activity.state]);
      return;
    }
    agentWord.hidden = false; agentWord.replaceChildren(textNode(activity.word || 'Thinking'));
    // A new job is said once to a screen reader (the card itself opens only on the gecko).
    const job = [activity.kind, activity.where, activity.target].join('|');
    if (activity.state === 'working' && job !== agent.job) announce('Yamori: ' + [activity.where, activity.target].filter(Boolean).join(' · ') + '.');
    agent.job = activity.state === 'working' ? job : undefined;
    agentStrip.replaceChildren(...agentStripEl(activity));
    if (card.anchor) placePeek();
    if (activity.state === 'done' || activity.state === 'skipped') agent.timer = setTimeout(agentQuiet, AGENT_HOLD[activity.state]);
  }

  let mounted = false, size = '', wrapTall = 0;
  // The map's parts in their own files: made here, once everything they use exists.
  const nextSeq = () => ++seq;
  const binsAi = createBinsAi({
    aiPanel, announce, assetPanel, canvas, currentBins, data, dockBranch, draw, drawLinks, fileCard,
    fileRows, GRID, h, hasSheet, HEAD, icon, isClass, jumpButton, kidsOf, levelOf, nextSeq, partOf,
    plural, search, send, sharedOf, stagesOf, targetBin, ui, world, processPart: () => binsProcess
  });
  const {
    aiBadge, aiHits, aiKeep, askLogic, askModels, closeAi, closeAiCard, closeAsset, closeFile,
    drawAi, drawAiList, drawAsset, drawFileCard, layoutKids, linReads, logicForReqs, markAi, markRun, openAi,
    openAiCard, openAiFor, openAsset, openProse, placeFileCard, readableHeight, richH, ROLE_LABEL,
    RULE_SEARCH, slotted, syncAiSearch, toggleFileCard, wantLogicFor
  } = binsAi;
  const binsProcess = createBinsProcess({
    ago, aiPanel, announce, callWords, canvas, classParts, closeAi, closeAiCard, closeFile, currentBins,
    data, dockBranch, draw, drawAi, env, filesRoom, flowPanel, goPath, h, hasSheet, icon, isClass,
    isLeaf, jumpButton, layoutKids, linReads, methodsOf, nextSeq, openAi, place, placeFiles, plural,
    readableHeight, readyProcess: root => readAhead.processes.get(processKey(root))?.message, richH, ROLE_LABEL,
    search, send, showProcess, slotted, targetBin, ui
  });
  const {
    aiBack, askStory, backWords, classLayout, clipText, closeFlow, drawFlow, fileChip, fitCamera,
    fitK, FLOW_ICON, flowChain, flowIcon, frames, idOfKey, laneLabelEl, laneLayout, lanesFor,
    lineageEl, markFlow, meaningsAsked, openFlow, openProcess, placeLanes, processNodes,
    showProcessStep, tracedEl, viewport
  } = binsProcess;
  const binsSearch = createBinsSearch({
    aiHits, announce, callWords, canvas, counter, data, doc, flowChain, goPath, h, jobsOf, nextSeq,
    openAi, openAiCard, openFlow, openProcess, openSession, patch, plural, results, RULE_SEARCH,
    schedulePrediction, search, searchKey, send, stagesOf, syncAiSearch, timelineView, ui,
    worktreeHits: q => binsWorktrees.search(q), openWorktree: name => openWorktree(name)
  });
  const {
    closeMenu, goHit, keysForStep, showResults, takeSessions
  } = binsSearch;
  const binsAsks = createBinsAsks({
    agentStill, announce, askBox, askPill, data, el, env, flash, goPath, h, hueOf, nextSeq,
    openPlanView, partOf, plural, send, shell, textNode
  });
  const {
    asks, drawAsks, goAsk, setAsksOpen, settleAsk, settleAsks, takeCommitSession
  } = binsAsks;
  binsAgents = createBinsAgents({ agentView, announce, dockBranch, h, nextSeq, openSession, plural, refreshAgents, send, ui });
  mapwrap.append(binsAgents.panel);
  // Who is working, and where (bins-worktrees.js): a line of features, their names on the boxes.
  binsWorktrees = createBinsWorktrees({ agentView, aheadOf, announce, copyText, dockBranch, goPath, goStep, goWhole, h, icon, leaveStep: () => { if (ui.ai.process?.back || ui.ai.trail?.some(one => one.process?.back)) closeAi(); }, line: featureLine, markdownNodes, nextSeq, partLine: id => { const part = partOf(id); return data.parts?.lines?.[id] || part?.summary || ''; }, partName: id => partOf(id)?.name || id, plural, send, onChange: () => {
    timelineView.setWorktrees(binsWorktrees.river());
    hushAgents();
    patch(true);
    chrome();
  } });
  mapwrap.append(binsWorktrees.panel);
  // Its words when two features meet, beside its button.
  noteLayer.append(binsWorktrees.talk);
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => placeTalk()).observe(binsWorktrees.talk);
  // The history's edge and the docked panel's, dragged to give the map more room or less.
  const binsEdges = createBinsEdges({ el, h, mapwrap, panels: dockedPanels, timelineView });
  ui.partsStay = () => binsWorktrees.isOpen() || binsEdges.moved();
  // With features named on the boxes, the agents' own marks there wait until their logs are open.
  const hushAgents = () => agentView.quiet(!!binsWorktrees?.on() && timelineView.sideHidden);
  // A docked panel takes the others' place.
  const openBeside = () => { closeAsset?.(); closeFlow?.(); if (binsAgents.isOpen()) binsAgents.close(); };
  const openWorktree = name => { openBeside(); binsWorktrees.open(name); };
  return {
    el,
    // Shown in the panel (root), kept across shell updates: never rebuilt by render().
    mount(root) {
      if (root.children?.[0] !== el || root.children.length !== 1) root.replaceChildren(el);
      root.classList?.add('st-bins-on');
      if (!mounted) {
        mounted = true;
        loadLayout();
        request(ui.path);
        if (typeof ResizeObserver === 'function') new ResizeObserver(() => {
          const now = canvas.el.clientWidth + 'x' + canvas.el.clientHeight, tall = mapwrap.clientHeight;
          if (now === size) return;
          size = now;
          if (ui.frame) { draw(); void canvas.setView({ k: 1, x: 0, y: 0 }); }
          // A smaller window: the history gives the map room too.
          if (tall !== wrapTall) { wrapTall = tall; timelineView.redraw(); }
          binsWorktrees.refit();
          binsEdges.sync();
        }).observe(canvas.el);
        raf(() => { draw(); void canvas.setView({ k: 1, x: 0, y: 0 }); });
      }
      this.update();
      },
    unmount(root) { stopGeckoVisit(); party.stop(); root.classList?.remove('st-bins-on'); },
    update() {
      const st = shell();
      if (st.rev !== undefined && data.rev === undefined) data.rev = st.rev;
      if (mounted && (st.planSig || '') !== data.planSig) request(ui.path);
      drawAsks();
      const trustSig = JSON.stringify(st.trust || null);
      if (mounted && trustSig !== ui.trustSig) { ui.trustSig = trustSig; if (ui.frame) patch(true); }
      chrome();
      if (mounted && !ui.branchRestored) { ui.branchRestored = true; restoreBranch(); }
      // A remap's progress (the shell's busy line) shows on its part in Map health.
      const steerSignature = JSON.stringify([st.steer, st.error, !!st.busy]);
      if (steerSignature !== ui.steerSignature && ui.logicDraft?.key === logicKey(ui.path.at(-1)) && ui.logicDraft?.sent && ui.frame?.frame.sheet) draw();
      ui.steerSignature = steerSignature;
      syncParty();
      const busy = st.busy || '';
      // Done mapping (busy went quiet): the part is no longer marked.
      if (ui.healthBusy && !busy) ui.remapping?.clear();
      if (ui.health && busy !== ui.healthBusy) { ui.healthBusy = busy; drawHealth(); }
    },
    receive(message) {
      const kind = String(message?.type || '').replace(/^map\//, '');
      if (kind === 'invalidate') {
        data.rev = message.rev; request(ui.path);
        const scope = logicKey(ui.path.at(-1)), connections = ui.connections;
        if (ui.reference && ui.reference.scope === scope) { sendReferenceRequest(ui.reference, ui.path.at(-1)); renderReferencePane(); }
        if (connections && !connections.listReq && connections.scope === scope) {
          connections.refs = undefined;
          connections.context = undefined;
          askConnections(connections, undefined, connections.guideOpen ? currentNote(connections)?.id : undefined);
        }
        if (ui.health) askHealth(); if (ui.branch) askBranch(); return;
      }
      // Opened at a place (the editor's gecko, a link, an agent's show_in_yamori): the bins down to it.
      if (kind === 'go') { if (ui.landed) void goTo(message); else ui.wantGo = message; return; }
      // A new plan from an agent's plan mode: open it on its canvas, now or when it arrives.
      if (kind === 'showPlan') {
        if (data.plan?.plan?.steps?.length) openPlanView(true); else ui.wantPlan = true;
        return;
      }
      if (kind === 'learning') {
        if (message.error) { announce('Could not save your learning trail.'); return; }
        acceptTrail(message.trail);
        const mark = el.querySelector('.bn-learning-mark');
        if (mark) {
          const known = understoodHere(trailPlace());
          mark.setAttribute('aria-pressed', String(known));
          mark.textContent = known ? 'Marked understood' : 'I understand this';
        }
        if (!agentsPanel.hidden) drawAgents();
        return;
      }
      if (kind === 'here') { data.here = message.part ? message : undefined; patch(); return; }
      // You checked out another branch: a comparison that follows it moves along.
      if (kind === 'head') {
        if (data.branches) data.branches = { ...data.branches, current: message.branch || null };
        if (ui.branch?.follow && message.branch && message.branch !== ui.branch.ref) pickBranch(message.branch, { follow: true });
        else if (ui.branch?.follow && !message.branch) { data.branch = { ref: ui.branch.ref, base: ui.branch.base, error: 'Not on a branch (a detached checkout): nothing to follow.' }; drawBranchBar(); draw(); }
        return;
      }
      if (kind === 'agents') {
        // The chips' own request (bins-agents.js): only the agents change.
        if (binsAgents.takeOwn(message)) { chrome(); if (!agentsPanel.hidden && !ui.agentsReq) drawAgents(); return; }
        if (!ui.agentsReq || message.req !== ui.agentsReq) return;
        ui.agentsReq = undefined;
        ui.agentSaving = undefined;
        if (!message.error) ui.agents = message;
        if (message.saved && ui.agentDraft) delete ui.agentDraft[message.saved];
        if (message.history && !message.history.bytes) ui.historyConfirm = false;
        ui.agentNotice = message.error ? 'Couldn’t check agent status. Try Refresh.' : message.saveError
          || (message.saved === 'pseudocode' ? 'Pseudocode settings saved.' : undefined);
        drawAgents();
        binsAgents.takeAgents(message);
        chrome();
        if (ui.agentNotice && !agentsPanel.hidden) agentsBody.querySelector?.('[role="status"]')?.focus?.({ preventScroll: true });
        return;
      }
      if (kind === 'agentSessions') { binsAgents.takeSessions(message); return; }
      if (binsWorktrees.receive(kind, message)) return;
      // What each part does, in ordinary words (core stages/part-lines.ts).
      if (kind === 'partLines') { if (data.parts && message.lines) { data.parts.lines = { ...data.parts.lines, ...message.lines }; patch(); } return; }
      if (kind === 'connections') {
        const state = noteState();
        if (!state) return;
        if (message.req === state.listReq) {
          const before = currentNote(state);
          state.listReq = undefined;
          state.error = message.status !== 'found';
          state.related = message.related;
          const edge = currentNote(state);
          if (before?.id !== edge?.id) Object.assign(state, { position: undefined, sourceOpen: false, source: undefined, sourceReq: undefined, context: undefined });
          if (edge && !state.presented && !state.name && isLeaf(ui.path.at(-1))) state.open = true;
          state.presented = true;
          paintConnections({ visit: !!state.open && !!edge && (before?.id !== edge.id || !!edge.annotation?.story && !before?.annotation?.story) });
        } else if (message.req === state.sourceReq) {
          state.sourceReq = undefined;
          state.sourceError = message.status !== 'found';
          state.source = message.source;
          paintConnections();
        }
        return;
      }
      if (kind === 'connectionReferences') {
        const state = noteState();
        const match = state?.refs && [...state.refs].find(([, entry]) => entry.req === message.req);
        if (!match) return;
        state.refs.set(match[0], { values: message.values, files: message.files });
        if (currentNote(state)?.id === match[0]) paintConnections();
        return;
      }
      if (kind === 'flow') {
        if (message.req === binsSearch.flowReq) { ui.search.flow = message.flow; ui.search.processes = message.processes || []; showResults(); }
        if (message.req === binsSearch.processReq && message.flow) { binsSearch.processReq = 0; void openFlow(message.flow); }
        if (ui.flow && message.req === ui.flow.req) { ui.flow.req = undefined; if (message.flow) { ui.flow.flow = message.flow; askStory(); } drawFlow(); drawLinks(); }
        return;
      }
      if (kind === 'aiCall' || kind === 'mlModel') {
        if (!ui.ai.card || message.req !== ui.ai.card.req) return;
        ui.ai.card.result = message;
        if (message.missing) { binsAi.modelsRev = undefined; askModels(); }
        // A call's short summary: cached ones come with the card; otherwise the AI CLI is asked.
        if (kind === 'aiCall' && message.card?.pieceList?.length && !message.card.summary) {
          ui.ai.card.summaryReq = ++seq;
          ui.ai.card.summaryStatus = 'asking';
          send('map/aiSummary', { req: ui.ai.card.summaryReq, id: message.card.id });
        }
        drawAi();
        return;
      }
      if (kind === 'aiRun') {
        if (!ui.ai.card || message.req !== ui.ai.card.runReq) return;
        ui.ai.card.run = message.run || null;
        ui.ai.card.runStory = message.story;
        // No account of it yet: the AI CLI is asked (a trusted folder only; the controller says).
        if (!message.story && message.run?.stops?.length >= 3) {
          ui.ai.card.runStoryReq = ++seq;
          ui.ai.card.runStoryStatus = 'asking';
          send('map/aiRunStory', { req: ui.ai.card.runStoryReq, id: message.id });
        }
        drawAi();
        return;
      }
      if (kind === 'aiRunStory') {
        if (!ui.ai.card || message.req !== ui.ai.card.runStoryReq) return;
        ui.ai.card.runStory = message.story;
        ui.ai.card.runStoryStatus = message.status;
        drawAi();
        return;
      }
      if (kind === 'answerMeaning') {
        if (message.id) meaningsAsked.set(message.id, message.status === 'written' ? { status: 'written', what: message.what, meaning: message.meaning } : { status: message.status || 'none' });
        drawAi();
        return;
      }
      if (kind === 'aiSummary') {
        const card = ui.ai.card;
        if (!card || message.req !== card.summaryReq) return;
        card.summaryReq = undefined;
        if (message.points && card.result?.card) card.result.card.summary = message.points;
        card.summaryStatus = message.points || message.status === 'none' ? undefined : message.status;
        drawAi();
        return;
      }
      if (kind === 'process') {
        if (readAhead.process?.req === message.req) {
          const { key, rev } = readAhead.process;
          readAhead.process = undefined;
          readAhead.processes.set(key, { rev, message });
          nextAhead();
          return;
        }
        const state = ui.ai.process;
        if (!state || message.req !== state.req) return;
        // Shown already, from what was read ahead: drawn again only when the code says something else now.
        if (state.ahead) {
          const { req: _before, rev: _was, ...shown } = state.ahead, { req: _now, rev: _is, ...now } = message;
          state.ahead = undefined;
          if (JSON.stringify(shown) === JSON.stringify(now)) return;
          state.refreshing = true;
        }
        if (state.refreshing) {
          state.result = message;
          // The code changed under an open picture: it is drawn again as it is now, with what was
          // opened kept open; its account is not asked again for every edit.
          state.refreshing = false;
          if (message.story) { state.story = message.story; state.storyStale = false; } else if (state.story) state.storyStale = true;
          drawAi();
          return;
        }
        showProcess(message);
        drawAi();
        return;
      }
      // A new copy of how the code fits together (made in the background after code changed):
      // the marks, the AI list and an open picture ask again and catch up.
      if (kind === 'wiring') {
        readAhead.processes.clear();
        binsAi.modelsRev = undefined;
        binsAi.logicRev = undefined;
        askModels();
        askLogic();
        for (const entry of Object.values(data.logicFor)) { entry.rev = undefined; entry.asked = undefined; }
        const state = ui.ai.process;
        if (state?.result && !state.refreshing) { state.refreshing = true; state.req = ++seq; send('map/process', { req: state.req, ...state.root }); }
        if (!editing()) draw();
        return;
      }
      if (kind === 'processStory') {
        const state = [...(ui.ai.trail || []).map(one => one.process), ui.ai.process].find(one => one?.storyReq === message.req);
        if (!state) return;
        state.storyReq = undefined;
        if (message.story) state.story = message.story;
        state.storyStatus = message.story || message.status === 'none' ? undefined : message.status;
        if (state === ui.ai.process) drawAi();
        return;
      }
      if (kind === 'logic') {
        if (message.req !== binsAi.logicReq) return;
        // Unchanged since the list it holds (the host sent only its tag): nothing to draw again.
        if (message.same) return;
        data.logic = { parts: message.parts || {}, stages: message.stages || {}, steps: message.steps || {}, total: message.total, ...(message.wraps ? { wraps: message.wraps } : {}), ...(message.order ? { order: message.order } : {}), ...(message.tag ? { tag: message.tag } : {}) };
        drawAi();
        draw();
        return;
      }
      if (kind === 'logicFor') {
        const key = logicForReqs.get(message.req);
        if (!key) return;
        logicForReqs.delete(message.req);
        data.logicFor[key] = { rev: message.rev, asked: data.logicFor[key]?.asked, result: { key: message.key, marks: message.marks || [], names: message.names || {} } };
        if (!editing()) draw();
        return;
      }
      if (kind === 'models') {
        if (message.req !== binsAi.modelsReq) return;
        if (message.same) return;
        data.models = { ai: message.ai || [], ml: message.ml || [], saved: message.saved || [], ...(message.tag ? { tag: message.tag } : {}) };
        drawAi();
        draw();
        syncAiSearch();
        return;
      }
      if (kind === 'flowStory') {
        if (!ui.flow || message.req !== ui.flow.storyReq) return;
        ui.flow.storyReq = undefined;
        if (message.story) ui.flow.flow.story = message.story;
        ui.flow.storyStatus = message.story ? undefined : message.status === 'none' ? undefined : message.status;
        drawFlow();
        return;
      }
      if (kind === 'asset') {
        const asset = ui.asset;
        if (!asset) return;
        if (asset.req === message.req) { asset.req = undefined; asset.result = message; }
        else if (asset.openReq === message.req) { asset.openReq = undefined; asset.message = message.status === 'opened' ? '' : 'Yamori couldn’t open this file in the editor.'; }
        else return;
        drawAsset();
        return;
      }
      if (kind === 'connectionAsset') {
        const selection = noteState()?.context;
        if (!selection) return;
        if (selection.req === message.req) {
          selection.req = undefined;
          selection.text = message.text;
          selection.truncated = message.truncated;
          if (message.status !== 'found') selection.error = 'Yamori couldn’t read this file.';
        } else if (selection.openReq === message.req) {
          selection.openReq = undefined;
          selection.error = message.status === 'opened' ? undefined : 'Yamori couldn’t open this file in the editor.';
        } else return;
        paintConnections();
        return;
      }
      if (kind === 'valueFlow') {
        const flow = ui.valueFlow;
        const lane = flow && Object.keys(flow.pending).find(key => flow.pending[key] === message.req);
        if (!flow || !lane) return;
        delete flow.pending[lane];
        const error = message.status === 'changed' ? 'The source changed. Reload the values to see the current links.'
          : message.status === 'unsupported' ? 'Value flow is available for mapped Python, JavaScript, and TypeScript functions.'
            : 'Yamori couldn’t read this value from the current source.';
        if (lane === 'list') {
          flow.candidates = message.candidates;
          flow.error = message.status === 'found' ? undefined : error;
        } else if (lane === 'trace') {
          flow.trace = message.trace;
          flow.error = message.status === 'found' ? undefined : error;
        } else if (flow.evidence) {
          flow.evidence.source = message.source;
          flow.evidence.error = message.status === 'found' ? undefined : error;
          flow.evidence.changed = message.status === 'changed';
        }
        const focus = lane === 'trace' ? 'trace' : lane === 'source' ? (doc().activeElement?.closest?.('.bn-value-source') && 'source')
          : doc().activeElement?.dataset?.valueSearch ? '.bn-value-search' : undefined;
        paintValueFlow(focus);
        return;
      }
      if (kind === 'sourceEditor') {
        const reference = ui.reference;
        if (reference?.editorReq === message.req && reference.scope === logicKey(ui.path.at(-1))) {
          reference.editorPending = false;
          reference.editorMessage = message.status === 'opened' ? 'Opened in the editor.'
            : message.error || 'The source link has changed. Select the line again before opening it.';
          sourceEditorStatus(reference);
        }
        return;
      }
      if (kind === 'source' && ui.codeReqs?.has(message.req)) {
        const key = ui.codeReqs.get(message.req);
        ui.codeReqs.delete(message.req);
        ui.code?.set(key, message.status === 'found' ? { lines: message.lines || [], language: message.language } : { failed: true });
        if (!editing()) draw();
        return;
      }
      if (kind === 'where') {
        const key = ui.whereReqs?.get(message.req);
        if (!key) return;
        ui.whereReqs.delete(message.req);
        ui.where?.set(key, { where: message.status === 'found' ? message.where : undefined, done: true });
        if (!editing()) draw();
        return;
      }
      if (kind === 'plainProgress') {
        const key = ui.plainReqs?.get(message.req), state = key && ui.plain?.get(key);
        if (!state || state.status !== 'asking') return;
        state.phase = message.phase || state.phase;
        if (Array.isArray(message.lines) && message.lines.length >= state.lines.length) state.lines = message.lines;
        if (!editing()) draw();
        return;
      }
      if (kind === 'plain') {
        const key = ui.plainReqs?.get(message.req);
        if (!key) return;
        ui.plainReqs.delete(message.req);
        ui.plain?.set(key, message.status === 'written' ? { status: 'written', lines: message.lines || [], code: message.code } : { status: message.status || 'failed' });
        if (!editing()) draw();
        return;
      }
      if (kind === 'symbol' || kind === 'source') {
        if (ui.reference?.kind === kind && ui.reference.req === message.req && ui.reference.scope === logicKey(ui.path.at(-1))) {
          ui.reference.result = message;
          renderReferencePane();
          if (kind === 'source' && message.status === 'found') announce('Showing source for ' + range(message.file, message.line, message.end) + '.');
        }
        return;
      }
      if (kind === 'sessions') { takeSessions(message); return; }
      if (kind === 'pastSessions') { takePastSessions(message); return; }
      if (kind === 'sessionIndex') {
        ui.sessionIndex = { done: Number(message.done) || 0, total: Number(message.total) || 0, enabled: !!message.enabled, cursor: !!message.cursor };
        if (!agentsPanel?.hidden) drawAgents();
        indexGecko(ui.sessionIndex, typeof message.part === 'string' ? message.part : '', typeof message.stage === 'string' ? message.stage : '');
        chrome();
        return;
      }
      if (kind === 'commitSession') { takeCommitSession(message); return; }
      if (kind === 'search') {
        if (message.req !== binsSearch.searchReq) return;
        ui.search.steps = (message.hits || []).map(hit => ({ kind: 'step', title: hit.what || hit.symbol, where: [hit.partName, hit.stageName].filter(Boolean).join(' › ') + (hit.file ? ' · ' + hit.file.split('/').pop() + (hit.line ? ':' + hit.line : '') : ''), hit, keys: keysForStep(hit), part: hit.part }));
        for (const part of new Set(ui.search.steps.map(item => item.part))) want('steps', { part });
        showResults();
        return;
      }
      if (kind === 'describe' && message.file) {
        const key = describeKey(message.file, message.symbol);
        const state = describing.get(key);
        describing.set(key, { since: state?.since || Date.now(), file: message.file, symbol: message.symbol,
          phase: message.phase || 'writing', words: message.words || state?.words || 0, detail: message.detail, error: message.error });
        if (!state || message.error) draw();
        else for (const node of el.querySelectorAll?.('.bn-describe-status') || []) node.replaceChildren(textNode(describeStatus(node.dataset.describe)));
        tick(); return;
      }
      if (kind === 'explained' && message.file) {
        // Saved: forget the file's steps and ask again for the one shown.
        const scope = describeKey(message.file, message.symbol);
        const node = ui.path.at(-1);
        const visible = node && data.step[stepKey(node)];
        if (node?.file === message.file && (!message.symbol || (visible?.symbol || node.title) === message.symbol)) {
          delete inflight[keyOf('step', node)];
        }
        for (const [key, payload] of Object.entries(data.step)) {
          if (payload.file === message.file && (!message.symbol || payload.symbol === message.symbol)) delete data.step[key];
        }
        if (describing.delete(scope)) {
          ui.reveal = message.file;
          announce('The pseudocode for ' + (message.symbol || message.file.split('/').pop()) + ' is ready.');
          tick();
        }
        request(ui.path);
        return;
      }
      if (kind === 'pathHighlights') {
        const key = reviewKey(message.part, message.stage), pending = pathReviews.get(key);
        if (!pending?.busy || pending.req !== message.req || (!message.error && pending.rev !== message.rev)) return;
        pathReviews.set(key, { ...message, rev: pending.rev, stamp: pending.stamp, busy: false });
        syncPathReview();
        return;
      }
      if (kind === 'layoutReset') { resetLayout({ quiet: true }); return; }
      if (kind === 'activity') { onAgentActivity(message.activity); return; }
      if (kind === 'agentView') { agentView.update(message.agentView); if (binsAgents.stale()) chrome(); if (data.parts) binsWorktrees.refresh(); return; }
      if (kind === 'agentVersions') { agentView.versions(message.view); return; }
      if (kind === 'agentDiff') { agentView.diff(message.diff); return; }
      if (kind === 'problemAnswer') { agentView.answer(message.answer); return; }
      if (kind === 'rules') { rulesView.update(message); return; }
      if (kind === 'timeline') { timelineView.page(message); return; }
      if (kind === 'timelineCards') { timelineView.cards(message); return; }
      if (kind === 'timelineDigest') { timelineView.digest(message); return; }
      const key = keyOf(kind === 'open' ? 'system' : kind, message);
      if (message.req && latest[key] && message.req < latest[key]) return;
      delete inflight[key];
      if (message.rev !== undefined && (data.rev === undefined || message.rev > data.rev)) data.rev = message.rev;
      if (kind === 'parts') { data.parts = message; acceptTrail(message.trail); }
      else if ((kind === 'system' || kind === 'open') && message.part) data.sys[message.part] = message;
      else if (kind === 'steps' && message.part) { data.steps[message.part] = message; forgetMoved(message.part); if (data.branch?.files) drawBranchBar(); if (ui.search.steps?.some(item => item.part === message.part)) { for (const item of ui.search.steps) if (item.part === message.part) item.keys = keysForStep(item.hit); showResults(); } }
      else if (kind === 'step' && message.part) {
        data.step[stepKey(message)] = message;
        // Read ahead, for a step that is not the one shown: nothing on the map changes.
        const at = ui.path.at(-1);
        if (readAhead.sent.has(key) && (at?.part !== message.part || stepKey(at) !== stepKey(message))) { nextAhead(); return; }
      }
      else if (kind === 'plan') {
        data.plan = message;
        // Its steps' parts: the step marks need their rows.
        for (const part of new Set((message.plan?.steps || []).flatMap(step => (step.places || []).map(place => place.part)))) want('steps', { part });
        if (!editing()) { draw(); if (ui.planView) drawPlanView(); }
        if (ui.wantPlan && message.plan?.steps?.length) { ui.wantPlan = false; openPlanView(true); }
        return;
      }
      else if (kind === 'inputPaths' && message.part) {
        if (message.rev !== undefined && message.rev < data.rev) return;
        data.inputPaths[message.part] = message; syncPathReview(); schedulePrediction(); return;
      }
      else if (kind === 'layers' && message.part) { data.layers[message.part] = message; if (!editing()) { request(ui.path); draw(); } return; }
      else if (kind === 'health') { data.health = message; drawHealth(); return; }
      else if (kind === 'branches') { data.branches = message; if (ui.followOnLoad && message.current) { ui.followOnLoad = false; followCheckout(); } drawBranchMenu(); return; }
      else if (kind === 'branch') { if (!ui.branch || message.ref !== ui.branch.ref) return; data.branch = message; for (const part of partsList()) want('steps', { part: part.id }); drawBranchBar(); draw(); return; }
      else if (kind === 'assets' && message.part) { data.assets[message.part] = message; if (!editing() && ui.path.at(-1)?.part === message.part) draw(); return; }
      else return;
      if (kind === 'parts' && message.linesAsked && !ui.linesAsked) { ui.linesAsked = true; send('map/partLines', { req: ++seq }); }
      if (kind === 'parts') { askModels(); askLogic(); binsWorktrees.refresh(); }
      nextAhead();
      drawList();
      if (kind === 'system' && message.part && ui.path.some(node => node.part === message.part)) want('steps', { part: message.part });
      if (!ui.landed) land(); else if (!ui.drag) { request(ui.path); if ((kind === 'changes' || kind === 'change') && ui.path.some(node => node.part === message.part) && !editing()) draw(); else patch(); }
    },
    // For tests: where the view is and what it shows.
    probe: () => ({ asks: () => ({ shown: [...asks.shown.keys()], hidden: askBox.hidden, open: asks.open, pill: !askPill.hidden }), setAsksOpen, agent: () => ({ word: agentWord.hidden ? '' : agent.now?.word || 'Thinking', strip: !!agentStrip.children?.length, card: !agentStrip.hidden, keys: [...agent.keys], still: agentStill() }), localGecko: () => agentView.localGecko, geckoFrames: () => agentView.drawn, agentStrip, toggleList, openPlanView, planScene: () => planScene, live: () => live.textContent, draws: ui.draws, layout: ui.layout, rects: () => new Map((ui.frame?.frame.layout.kids || []).map(kid => [kid.item.key, { ...kid.rect }])), path: ui.path.map(node => node.key), level: ui.path.length ? levelOf(ui.path.at(-1)) : 'system', view: canvas.view, canvas, world, frame: ui.frame?.frame, bins: currentBins().map(node => node.dataset.bin), data, enter, goBack, goUp, refitWorktrees: () => binsWorktrees.refit() })
  };
}

module.exports = { createBinsView, BINS_STYLE: BINS_STYLE + AGENT_VIEW_STYLE + TIMELINE_STYLE + RULES_STYLE + BINS_AGENTS_STYLE + BINS_WORKTREES_STYLE + BINS_SEND_STYLE + BINS_REPLY_STYLE + BINS_LANDING_STYLE + BINS_EDGES_STYLE };
