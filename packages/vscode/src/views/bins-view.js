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

// The styles, added to the panel page after STAGES_STYLE. Colours are roles mapped
// onto VS Code tokens (spec §7); no raw hex in the map itself.
const BINS_STYLE = `
#stages-view.st-bins-on:not([hidden]) { padding: 0; overflow: hidden; display: flex; flex-direction: column; min-height: 0; }
.st-bins { flex: 1; min-height: 0; height: 100%; display: flex; flex-direction: column; color: var(--bn-ink); background: var(--bn-chrome); font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; font-size: 13px;
  --bn-page: var(--vscode-editor-background, var(--read-page));
  --bn-ink: color-mix(in oklch, var(--vscode-editor-foreground, var(--read-ink)) 84%, light-dark(oklch(18% .012 255), oklch(98% .006 255)));
  --bn-muted: color-mix(in oklch, var(--bn-ink) 74%, var(--bn-page));
  --bn-faint: var(--bn-muted);
  --bn-chrome: color-mix(in oklch, var(--bn-ink) 3%, var(--bn-page));
  --bn-surface: color-mix(in oklch, var(--bn-ink) 6%, var(--bn-page));
  --bn-surface-2: color-mix(in oklch, var(--bn-ink) 10%, var(--bn-page));
  --bn-border: var(--vscode-contrastBorder, color-mix(in oklch, var(--bn-ink) 18%, var(--bn-page)));
  --bn-hair: color-mix(in oklch, var(--bn-ink) 10%, var(--bn-page));
  --bn-grid: radial-gradient(circle, color-mix(in oklch, var(--bn-ink) 15%, transparent) .65px, transparent 1px);
  --bn-shadow: 0 1px 2px oklch(12% .012 255 / .13);
  --bn-popover: 0 8px 32px oklch(12% .012 255 / .22);
  --bn-focus: var(--vscode-focusBorder, var(--read-link, #4daafc)); --bn-link: var(--vscode-textLink-foreground, var(--read-link, var(--bn-ink)));
  --bn-out: var(--vscode-editorWarning-foreground, var(--st-warn));
  --bn-changed: var(--st-add); --bn-stale: var(--st-warn); --bn-danger: var(--st-del, var(--vscode-errorForeground)); --bn-add: var(--st-add); --bn-del: var(--st-del);
  --bn-changed-bg: color-mix(in srgb, var(--bn-changed) 14%, transparent); --bn-changed-ring: color-mix(in srgb, var(--bn-changed) 45%, transparent);
  --bn-here-bg: color-mix(in srgb, var(--bn-focus) 13%, transparent);
  --bn-btn: var(--vscode-button-background, var(--bn-focus)); --bn-on-btn: var(--vscode-button-foreground, var(--read-on-accent, #fff));
  --bn-mono: var(--vscode-editor-font-family, ui-monospace, Menlo, monospace);
  --bn-glow: 0 0 0 1px var(--bn-changed-ring), 0 0 26px color-mix(in srgb, var(--bn-changed) 20%, transparent); }
body.vscode-high-contrast .st-bins, body.vscode-high-contrast-light .st-bins { --bn-ink: var(--vscode-editor-foreground); --bn-muted: var(--bn-ink); --bn-grid: none; --bn-hair: var(--bn-border); }
.st-bins { --bn-r: 8px; --bn-r-lg: 12px; --bn-gutter: 16px; container-type: inline-size; line-height: 1.45; }
.st-bins button, .st-bins input, .st-bins textarea { font: inherit; color: inherit; }
.st-bins :focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; }
.st-bins .bn-top { display: flex; align-items: center; gap: 10px; min-width: 0; min-height: 40px; padding: 0 10px 0 8px; border-bottom: 1px solid var(--bn-hair); background: var(--bn-chrome); }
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
.st-bins .bn-btn.ok { background: var(--bn-changed); border-color: var(--bn-changed); color: var(--bn-page); }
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
.st-bins .bn-notice.error { border-color: var(--bn-danger); color: var(--bn-danger); }
.st-bins .bn-status-context { display: grid; align-items: center; flex: 1 1 12ch; min-width: 0; min-height: 28px; }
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
.st-bins .bn-status { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; column-gap: 8px; min-height: 22px; padding: 0 8px 0 10px; border-top: 1px solid var(--bn-hair); background: var(--bn-chrome); font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-where { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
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
.st-bins .bn-yamori { position: absolute; inset: 0; z-index: 5; pointer-events: none; --yamori-accent: var(--bn-changed); }
.st-bins .bn-yamori[hidden], .st-bins .bn-yamori-pin[hidden], .st-bins .bn-yamori-trail[hidden] { display: none; }
.st-bins .bn-yamori-trail { position: absolute; inset: 0; width: 100%; height: 100%; overflow: hidden; fill: none; stroke: var(--yamori-accent); stroke-width: 1.2; opacity: .57; }
.st-bins .bn-yamori-trail path { stroke-dasharray: 3 5; }
.st-bins .bn-yamori-trail .bn-yamori-edge { stroke-dasharray: none; stroke-width: 1.8; }
.st-bins .bn-yamori-edge[hidden] { display: none; }
.st-bins .bn-yamori-trail circle { fill: var(--yamori-accent); stroke: var(--bn-page); }
.st-bins .bn-yamori-dock { position: absolute; right: 14px; bottom: 14px; pointer-events: auto; }
.st-bins .bn-yamori-dock .bn-btn { min-height: 37px; gap: 7px; padding: 3px 10px 3px 5px; border-radius: 12px; background: var(--bn-surface); color: var(--bn-ink); box-shadow: 0 3px 12px #0003; }
.st-bins .bn-yamori-dock .bn-btn:hover { border-color: var(--yamori-accent); }
/* Sprite strip: resting, six crawling poses, blinking. */
.st-bins .bn-yamori-gecko { display: inline-block; flex: none; width: 32px; height: 24px; image-rendering: pixelated; transform-origin: 50% 50%; background: 0 0 / 800% 100% no-repeat url("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAANAAAAAUCAYAAAD83bPWAAACNElEQVR42u2aO04EMQyG9wj0iJYbcAA4DwU3oaGmoqPhFByAg0BFyyAjWYqCk9jxYza7thStlp3xN/ljk2TiwyEtLS0tLS0tLe3c7O37dcN2Skxvxin0IePa4ObL25vt/uNpg8+IBwTOLFPK8WRY+e/pGMGwSNKoRI+Ia9HN8Pvd88MUZOYBkcdlapJ0tl/R/ns6WnFGDG2SSnxoki0irkUOcDZotb05KBhXDG1/uIOr5XD0GzFa9+zBOZV4E4sGwQkNAgY+v37et3qJNQpwZHhx8DdvDidhrTijMZrhjMbbmxMRb7Oc0jfJGQVf2dBh3QB2cX3112poj9PKcg1H8l9lBU7k+PQSZUWOu269zlCZSH0vWwkq15tRnNHssBonUjeKtSrHWre6/ZuBSlidkZRjuL51DUytnE55clqircqJ0I1aVq/MsdatmUT12y38Tk1nnOykprwoDiXaypzI8aGCe2VOqG4lYAQs/9ZaQwLo8+Wxuc715NQDszoncnxaM8SqHGvdoPX6w3otWW++ehsyyUaO8/qQw6EEOzaOhW6UDw6Lu6eL5hxTvM1yRIdO9TUzZxkzB3XcM6DWHsWTI9ENlw9S3SQHjyUrgqM500ItPOMtLK4lp7YW5SLep90cP5xBtNRNUykh0WP2jEmqRZ2sHmU22lgIi2uJgBaBN/ITwbCoybJ6Tg8GBgXnXm2toqcGGv9hcS0R0KoY0LtoMaJw8dirrM+9kn2PuE5LS0tLS7O3X8PVUM+h3hD7AAAAAElFTkSuQmCC"); }
.st-bins .bn-yamori-dock button:is(:hover, :focus-visible) .bn-yamori-gecko { animation: bn-yamori-peek 570ms steps(1, end); }
.st-bins .bn-yamori[data-working="true"] .bn-yamori-dock .bn-yamori-gecko { animation: bn-yamori-thinking 2.6s steps(1, end) infinite; }
.st-bins .bn-yamori:is(.is-visiting, .is-out) .bn-yamori-dock .bn-yamori-gecko { opacity: 0; animation: none; }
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
.st-bins .bn-chips { display: flex; gap: 6px; align-items: flex-end; flex: 1; min-height: 0; }
/* A chip is a tall, quiet hit area; its bar sits at the bottom and grows (transform only) on hover. */
.st-bins .bn-chips { position: relative; }
.st-bins .bn-chip { position: relative; flex: 1; min-width: 22px; max-width: 72px; height: 18px; cursor: pointer; --bar: var(--bn-border); }
.st-bins .bn-chip::before { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 6px; border-radius: 3px; background: var(--bar); transform-origin: 50% 100%; transition: transform .18s cubic-bezier(.25, 1, .5, 1), opacity .18s ease-out; }
.st-bins .bn-chips:hover .bn-chip::before { opacity: .5; }
.st-bins .bn-chips .bn-chip:hover::before { opacity: 1; transform: scaleY(2.2); }
.st-bins .bn-chip-tip { position: absolute; bottom: calc(100% + 4px); left: 0; z-index: 4; max-width: 260px; width: max-content; padding: 5px 9px; border-radius: 4px; background: var(--bn-surface-2); border: 1px solid var(--bn-border); color: var(--bn-ink); font-size: 12px; line-height: 1.35;
  box-shadow: 0 6px 18px rgba(0, 0, 0, .25); pointer-events: none; opacity: 0; transform: translateY(4px); transition: opacity .16s ease-out, transform .18s cubic-bezier(.25, 1, .5, 1); }
.st-bins .bn-chip-tip.on { opacity: 1; transform: none; }
.st-bins .bn-chip-tip b { font-weight: 650; color: var(--accent, var(--bn-ink)); margin-right: 4px; }
.st-bins .bn-chip.here { --bar: var(--bn-focus); }
.st-bins .bn-bin.roomy { padding: 20px 22px 18px; gap: 8px; }
.st-bins .bn-bin.roomy .bn-kicker { font-size: 11px; }
.st-bins .bn-bin.roomy .bn-title { font-size: 18px; letter-spacing: -.015em; }
.st-bins .bn-bin.roomy .bn-gist { font-size: 14px; -webkit-line-clamp: 3; }
.st-bins .bn-bin.roomy .bn-meta { font-size: 12px; }
.st-bins .bn-bin.roomy .bn-chips { margin-top: 6px; }
.st-bins .bn-bin.roomy .bn-chip::before { height: 7px; }
.st-bins .bn-bin.compact { padding: 9px 10px 8px; gap: 4px; }
.st-bins .bn-bin.compact .bn-title { font-size: 13px; -webkit-line-clamp: 1; }
.st-bins .bn-bin.compact .bn-gist { -webkit-line-clamp: 1; font-size: 12px; }
.st-bins .bn-bin.compact .bn-chips { display: none; }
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
/* The AI and rules marks are a few characters: they keep their room and the title shortens. */
.st-bins :is(.bn-bin.compact, .bn-bin.tiny) > .bn-head > .bn-badges:has(> .bn-badge.ai, > .bn-badge.rules) { flex-shrink: 0; overflow: visible; }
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
.st-bins { --br-new-c: var(--vscode-gitDecoration-addedResourceForeground, var(--bn-add)); --br-changed-c: var(--vscode-gitDecoration-modifiedResourceForeground, var(--bn-stale)); }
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
.st-bins { --br-panel: min(380px, 44%); }
/* A whole process needs room: the panel grows while it shows one (wide panes only). */
@container (min-width: 761px) { .st-bins .bn-mapwrap.bn-pr-wide { --br-panel: min(900px, 62%); } }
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
.st-bins { --bn-lg-ai: var(--bn-link); --bn-lg-ml: light-dark(oklch(47% .11 165), oklch(80% .1 165)); --bn-lg-rule: light-dark(oklch(49% .11 65), oklch(82% .1 80)); }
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
.st-bins .bn-got-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.st-bins .bn-got-words { flex: none; font-size: 11px; color: var(--bn-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.st-bins .bn-got-src { flex: 0 1 auto; max-width: 42%; display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border: 0; border-radius: 4px; background: none; color: var(--bn-link); font: inherit; font-size: 11.5px; cursor: pointer; }
.st-bins .bn-got-src > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
.st-bins .bn-lin-row.got { grid-template-columns: minmax(0, 1fr) auto minmax(0, 1.25fr); border-bottom: 0; padding: 1px 0; }
.st-bins .bn-lin-row.got .bn-got-open { min-height: 28px; }
.st-bins .bn-lin-srcs { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; }
.st-bins .bn-lin-chip { max-width: 100%; border-radius: 5px; border-left: 3px solid var(--bn-got); font-size: 11.5px; min-height: 22px; padding: 1px 7px; }
.st-bins .bn-lin-chip .bn-lin-name, .st-bins .bn-lin-chip code { overflow: hidden; text-overflow: ellipsis; }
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
.st-bins .bn-ch-makes b { font-weight: 600; }
.st-bins .bn-ch-badge { display: inline-flex; align-items: center; gap: 3px; margin-left: 6px; padding: 0 6px; border-radius: 999px; background: var(--bn-surface-2); color: var(--bn-muted); font-size: 11px; }
.st-bins .bn-ch-fork { display: flex; flex-wrap: wrap; gap: 4px; width: 100%; margin-top: 2px; }
.st-bins .bn-ch-branch { padding: 0 6px; border: 1px solid color-mix(in oklch, var(--bn-lg-rule) 40%, var(--bn-border)); border-radius: 5px; font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-ch-line { color: var(--bn-muted); font: 11px var(--bn-mono); }
.st-bins .bn-ch-detail { margin: 4px 0 8px; padding: 6px 0 0; }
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
  .st-bins .bn-mapwrap.bn-br-docked > :is(.st-canvas2, .bn-yamori) { bottom: calc(var(--tl-river, 0px) + (100% - var(--tl-river, 0px)) * .45); }
  .st-bins :is(.bn-branch-panel, .bn-asset-panel) { top: auto; left: 0; right: 0; width: auto; height: calc((100% - var(--tl-river, 0px)) * .45); border-left: 0; border-top: 1px solid var(--bn-border); box-shadow: 0 -8px 24px rgba(0, 0, 0, .18); }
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
.st-bins .bn-bin.tiny .bn-kicker, .st-bins .bn-bin.tiny .bn-gist, .st-bins .bn-bin.tiny .bn-meta, .st-bins .bn-bin.tiny .bn-chips { display: none; }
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
.st-bins .bn-bin.hued .bn-chip { --bar: color-mix(in oklch, var(--accent) calc(85% - var(--step, 0) * 7%), var(--bn-surface)); }
.st-bins .bn-bin.hued .bn-chip.here { --bar: var(--bn-focus); }
.st-bins .bn-bin.hued.stale { border-color: var(--bn-stale); }
.st-bins .bn-bin.hued.here { border-color: var(--bn-focus); }
.st-bins .bn-kind { display: inline-block; padding: 0 6px; border-radius: 3px; font: 600 10.5px/17px var(--vscode-font-family, system-ui); background: var(--change-bg, var(--bn-surface-2)); color: var(--change-ink, var(--bn-ink)); border: 1px solid var(--change-border, var(--bn-border)); vertical-align: 1px; }
body[data-palette="paper"] .st-bins .bn-bin.hued, body.vscode-high-contrast .st-bins .bn-bin.hued { --wash: var(--bn-surface); --accent: var(--bn-ink); border-color: var(--bn-border); }
body[data-palette="paper"] .st-bins .bn-bin.hued .bn-chip, body.vscode-high-contrast .st-bins .bn-bin.hued .bn-chip { --bar: var(--bn-border); }
.st-bins .bn-empty { position: absolute; color: var(--bn-faint); font-size: 12.5px; }
.st-bins .st-canvas-html.moving { cursor: grabbing; }
body[data-palette="paper"] .st-bins { --bn-page: var(--read-page); --bn-ink: var(--read-ink); --bn-muted: var(--read-muted); --bn-surface: var(--read-surface); --bn-surface-2: var(--read-hover); --bn-chrome: var(--read-header); --bn-border: color-mix(in srgb, var(--read-border) 55%, var(--read-page)); --bn-focus: var(--read-ink); --bn-link: var(--read-ink); --bn-btn: var(--read-accent); --bn-on-btn: var(--read-on-accent); }
body.vscode-high-contrast .st-bins { --bn-border: var(--vscode-contrastBorder, var(--bn-ink)); --bn-glow: none; }
body.vscode-high-contrast .st-bins .bn-bin { border-width: 2px; }
body.vscode-high-contrast .st-bins .bn-bin.sibling { opacity: .5; }
/* The local agent's activity (docs/specs/local-agent §6): quiet unless it works. A slow
   pulse and a "working" word on the bin and card; one strip along the bottom of the map
   with the live line, the last steps, queue progress and three attempt ticks; a status
   word in the corner. Words carry the state, never colour alone; no error red. */
.st-bins .bn-draft { display: flex; flex-direction: column; gap: 8px; padding: 4px 2px 8px; }
.st-bins .bn-draft-head { display: flex; align-items: center; gap: 8px; }
.st-bins .bn-draft-label { font-size: 10.5px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--bn-muted); border: 1px solid var(--bn-border); border-radius: 3px; padding: 1px 6px; }
.st-bins .bn-draft-purpose { margin: 2px 0 0; font-size: 13px; color: var(--bn-ink); }
.st-bins .bn-draft-steps { margin: 0; padding-left: 1.3em; display: flex; flex-direction: column; gap: 4px; }
.st-bins .bn-draft-steps li { color: var(--bn-ink); }
.st-bins .bn-draft-src { background: none; border: 0; padding: 0; font: 11px var(--bn-mono); color: var(--bn-muted); cursor: pointer; }
.st-bins .bn-draft-src:hover { color: var(--bn-link); }
.st-bins .bn-draft-why { display: block; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-draft-io { margin: 0; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-draft-io b { color: var(--bn-ink); font-weight: 600; margin-right: 4px; }
.st-bins .bn-draft-actions { display: flex; align-items: center; gap: 12px; margin-top: 4px; }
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
/* Questions from the local agent (it watches changes, stale notes and the plan): a small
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
.st-bins .bn-bin.hued .bn-chip { --bar: color-mix(in oklch, var(--accent) 34%, var(--bn-surface)); }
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
/* Behaviour cards: the same hairline and type scale as the right-hand panel. */
.st-bins .bn-asks { top: 0; right: 0; width: min(372px, 100%); max-height: calc(100% - var(--tl-river, 0px)); padding: 12px 14px; gap: 8px; border-radius: 0; border: 0; border-left: 1px solid var(--bn-hair); background: var(--bn-chrome); box-shadow: none; }
.st-bins .bn-ask { padding: 8px 2px 10px; gap: 6px; border-radius: 0; border: 0; border-top: 1px solid var(--bn-hair); background: transparent; box-shadow: none; }
.st-bins .bn-asks > .bn-ask:first-of-type { border-top: 0; }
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
    if (have(kind, value) || (key in inflight && inflight[key] === data.rev)) return;
    const req = ++seq; latest[key] = req; inflight[key] = data.rev;
    send('map/' + kind, { req, ...value });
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
  const agentsRefresh = tool('agentsRefresh', 'Refresh', undefined, { class: 'bn-btn sm' });
  const agentsBody = h('div', { class: 'bn-agents-body' });
  const agentsPanel = h('section', { id: 'bn-agents-panel', class: 'bn-agents-panel', role: 'dialog', 'aria-labelledby': 'bn-agents-heading' },
    h('header', { class: 'bn-agents-header' }, h('h2', { id: 'bn-agents-heading' }, 'Settings'), h('div', { class: 'bn-actions' }, agentsRefresh, agentsClose)), agentsBody);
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
  const where = h('span', { class: 'bn-where' });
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
  // The plan as its own canvas (the Plan tab's: ideas tied to the files they change).
  const planBox = h('div', { class: 'bn-planview', role: 'region', 'aria-label': 'The plan', hidden: true });
  // The local agent's corner word and strip: in the DOM only while it works (§6).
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
  const noteLayer = h('div', { class: 'bn-yamori' }, noteTrail, notePin, h('div', { class: 'bn-yamori-dock' }, gecko), traveller);
  agentWord.hidden = true; agentStrip.hidden = true;
  // Questions from the local agent (shell().questions): the stack, quiet when empty.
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
  const el = h('div', { class: 'st-bins' }, notices, h('div', { class: 'bn-top' }, back, headChip, crumbs, topActions, toolbar), h('div', { class: 'bn-mapwrap' }, canvas.el, wireCard, fileCard, branchCard, branchPanel, flowPanel, aiPanel, assetPanel, listBox, healthBox, insideBox, planBox, noteLayer, prediction, agentWord, agentStrip, askBox, agentsPanel, branchMenu), status, live);
  const announce = text => { live.textContent = text; };
  // What coding agents did (agent-view.js): badges and geckos on the bins, an item's drill-in.
  // Rules for agents (rules-view.js): the suggested rule, the sheet, the rules, the Undo.
  const copyText = text => { try { void navigator.clipboard?.writeText?.(text)?.catch?.(() => {}); } catch { /* The host copies too. */ } send('agentView/copy', { text }); };
  const rulesView = createRulesView({ h, s: env.s, send, partName: id => partOf(id)?.name || id, onChange: () => timelineView.redraw(), goTo: ts => { ui.rulesOpen = false; rulesPill.setAttribute('aria-pressed', 'false'); timelineView.at(ts); }, copy: copyText });
  const agentView = createAgentView({ h, s: env.s, el, world, nodes: () => ui.nodes, partName: id => partOf(id)?.name || id, send, still: () => agentStill(), frames: GECKO_FRAMES, fit: () => canvas.onFit?.(), onChange: () => timelineView.redraw(),
    suggestion: (suggestion, part) => rulesView.suggestionLine(suggestion, part),
    // The local agent's walk starts and ends at the gecko on Yamori's button; pointing at the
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
    // The logs panel hidden or shown: remembered with the map's other choices.
    sideHidden: webState.get()?.bins?.logsHidden === true,
    onSideHidden: hidden => { const state = webState.get() || {}; webState.set({ ...state, bins: { ...(state.bins || {}), logsHidden: hidden } }); } });
  ui.beams = () => timelineView.follow();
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
    return partsList().map((part, index) => ({ key: 'job:' + part.id, kind: 'job', part: part.id, index, title: part.name || part.id, gist: part.summary || '', stale: Number(part.stale) || 0, ...(stops.has(part.id) || aiKeep(part.id) ? { keep: true } : {}),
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
  const sharedOf = () => (data.parts?.shared || []).map(box => ({ key: 'shared:' + box.id, kind: 'shared', id: box.id, title: box.name, gist: box.about || box.folder, usedBy: box.usedBy || [], files: box.files }));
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
  // --- a process: what a search runs along, stop by stop across the parts (map/flow). The
  // panel docks like Compare's; on the map the stops get their numbers, the rest steps back,
  // and the lines between the stops light up. Nothing here is written by a model.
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
    state.storyReq = ++seq;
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
      item.models.length ? h('div', { class: 'bn-flow-model' }, ...item.models.slice(0, 2).flatMap((model, at) => [at ? ', ' : '', h('b', {}, model.value), ' (', jumpButton(model.file, model.line, '', model.key, { class: 'bn-link', title: 'Set in ' + model.file + ':' + model.line }), ')']), item.likely ? h('span', { class: 'bn-muted', title: 'Matched by the names of the function and the setting, not read from the code' }, ' · likely') : undefined) : h('div', { class: 'bn-muted bn-flow-model' }, 'Model chosen at run time'),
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
        item.models.length ? h('div', { class: 'bn-flow-model' }, 'Model: ', ...item.models.slice(0, 2).flatMap((model, at) => [at ? ', ' : '', h('b', {}, model.value), ' (', jumpButton(model.file, model.line, '', model.key + ' in ' + model.file.split('/').pop(), { class: 'bn-link', title: 'Where this model is set' }), ')']), item.likely ? h('span', { class: 'bn-muted', title: 'Matched by the names of the function and the setting, not read from the code' }, ' · likely') : undefined) : undefined,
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
  // --- AI & models: every place the code asks a model, and every ML model, found as you search.
  // From the code with no AI (map/models): a search that matches them lists them beside the map
  // and lights up the bins that hold them; a part's mark lists that part's. A row opens its card
  // and takes you to its stage; its model, setting and prompt files open.
  let modelsReq = 0, modelsRev;
  function askModels() {
    if (modelsRev !== undefined && modelsRev === data.rev) return;
    modelsRev = data.rev;
    modelsReq = ++seq;
    send('map/models', { req: modelsReq });
  }
  // --- logic on the map (map/logic, map/logicFor; read from the code, no AI): what each part,
  // stage and step holds (AI calls, ML models, and rules: choices, tables, limits, checks, retries,
  // runs at the same time), counting what its functions call; one function's marks line by line.
  let logicReq = 0, logicRev;
  function askLogic() {
    if (logicRev !== undefined && logicRev === data.rev) return;
    logicRev = data.rev;
    logicReq = ++seq;
    send('map/logic', { req: logicReq });
  }
  const logicForReqs = new Map();
  // One function's marks: asked once per version of the map, then kept.
  function wantLogicFor(file, symbol, line) {
    if (!file || !symbol) return undefined;
    const key = file + '#' + symbol + (line ? '@' + line : '');
    const hit = data.logicFor[key];
    if (hit && (hit.rev === data.rev || hit.asked === data.rev)) return hit.result;
    const req = ++seq;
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
      return { ai: aiIds.length, ml: mlIds.length, rules: all.reduce((sum, one) => sum + (one.rules || 0), 0), aiIds, mlIds, models: [...new Set(all.flatMap(one => one.models || []))].slice(0, 3) };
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
    const words = ui.ai.open ? aiQuery().words : [];
    const scope = { part, stage, step }, ids = scopeIds(scope);
    const here = entry => inScope(entry, scope, ids) && aiFits(entry, words);
    return { ai: index.ai.filter(here).length, ml: index.ml.filter(here).length };
  }
  // The list opens by itself as a search matches AI calls or models, follows every keystroke and
  // closes with the search; a part's mark opens it for that part. No button, no mode of its own.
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
    Object.assign(ui.ai, { open: false, fromSearch: false, scope: undefined, entry: undefined, card: undefined, process: undefined, trail: [] });
    drawAi();
    draw();
    if (focus) search.focus?.({ preventScroll: true });
    return true;
  }
  // "rules", "decisions", "logic": the bins whose code makes decisions light up, with how many.
  const RULE_SEARCH = /^(rules?|decisions?|logic|checks?|retry|retries|limits?|thresholds?|deterministic)$/;
  function syncAiSearch() {
    const rulesLit = !!data.logic && RULE_SEARCH.test(String(ui.search.q || '').trim().toLowerCase());
    if (rulesLit !== !!ui.rulesLit) { ui.rulesLit = rulesLit; draw(); }
    // Those words are about rules, not about the AI calls whose prompts happen to say "rules".
    if (rulesLit) { if (ui.ai.open && ui.ai.fromSearch && !ui.ai.card) closeAi(); return; }
    const index = data.models, { q, words, all } = aiQuery();
    if (!index) return;
    if (!q) {
      ui.ai.closedFor = undefined;
      if (ui.ai.open && ui.ai.fromSearch && !ui.ai.card) closeAi();
      else if (ui.ai.open) drawAi();
      return;
    }
    const count = all ? index.ai.length + index.ml.length : index.ai.filter(entry => aiFits(entry, words)).length + index.ml.filter(entry => aiFits(entry, words)).length;
    if (!ui.ai.open) {
      if (count && !ui.flow && !ui.ai.closedFor) openAi({ fromSearch: true });
      return;
    }
    if (ui.ai.fromSearch) ui.ai.scope = undefined;
    if (!ui.ai.card) drawAi();
    draw();
  }
  // Texts a chip in the AI panel opens in the reader (a prompt kept in code, a file not made yet).
  const linReads = [];
  function drawAi() {
    linReads.length = 0;
    aiPanel.hidden = !ui.ai.open;
    const wrap = aiPanel.parentNode;
    if (wrap?.classList && wrap.classList.contains('bn-pr-wide') !== !!(ui.ai.open && ui.ai.process)) { wrap.classList.toggle('bn-pr-wide', !!(ui.ai.open && ui.ai.process)); setTimeout(() => canvas.onFit?.(), 160); }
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
    if (ui.ai.process) { aiPanel.replaceChildren(...processNodes(close).filter(Boolean)); return; }
    if (ui.ai.card) { aiPanel.replaceChildren(...aiCardNodes(close).filter(Boolean)); return; }
    const list = h('div', { id: 'bn-ai-list', class: 'bn-ai-list' });
    aiPanel.replaceChildren(head, list);
    drawAiList();
  }
  // --- a whole process (map/process; read from the code, no AI): what starts it, then each read,
  // rule, AI call with the first lines it is told, ML model, call into more and write, in the order
  // of the code. Calls that lead to an AI call or a model open by themselves; any call opens in
  // place or becomes the start (⤢); Back walks the way you came.
  const backWords = () => { const last = ui.ai.trail?.at(-1); return last?.process ? '← Back to ' + (last.process.result?.process?.symbol || 'the process') : last?.card ? '← Back to the AI call' : '← All AI & models'; };
  function openProcess(root) {
    if (ui.ai.card || ui.ai.process) ui.ai.trail = [...(ui.ai.trail || []), { card: ui.ai.card, process: ui.ai.process }].slice(-12);
    const req = ++seq;
    ui.ai.card = undefined;
    ui.ai.process = { root, req, open: new Set(), runs: new Set() };
    send('map/process', { req, ...root });
    if (!ui.ai.open) openAi(); else { drawAi(); draw(); }
    aiPanel.querySelector?.('#bn-ai-heading')?.focus?.({ preventScroll: true });
    announce('Showing the whole process');
  }
  // A step the account points at: the calls holding it open, and it comes into view, lit.
  function showProcessStep(id) {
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
    const row = [...(aiPanel.querySelectorAll?.('[data-prid]') || [])].find(node => node.dataset?.prid === id);
    row?.scrollIntoView?.({ block: 'center' });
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
  function aiNodeEl(step, id, state, extras) {
    const outOf = one => ({ id: one.id, output: one.output, json: one.json, usedBy: one.usedBy, answer: one.answer, writes: writesAfter(state.result?.process?.steps, one), retries: extras?.retry, guards: extras?.checks });
    const model = step.models[0];
    // With the picture, retries and checks are drawn in its "Out"; the helper it asks through stays here.
    const inPicture = step.got || step.lineage?.rows.length;
    const badges = [...(inPicture ? [] : extras?.retry || []).map(rule => h('span', { class: 'bn-fl-badge retry', title: rule.text }, flowIcon('retry', 13), retryWords(rule))),
      ...(extras?.via || []).map(call => h('button', { type: 'button', class: 'bn-fl-chip fn', data: { bins: 'processRoot', key: call.key }, title: (call.what || state.story?.names?.[call.key] || call.symbol) + ' · ' + callWords(call.counts || {}) + ' · start here' }, 'through ', h('code', {}, call.symbol), call.counts?.rules ? h('span', { class: 'bn-fl-mini rule' }, String(call.counts.rules)) : undefined)),
      ...(inPicture ? [] : extras?.checks || []).map(rule => h('span', { class: 'bn-fl-badge check', title: rule.text }, flowIcon('check', 13), ...guardPlain(rule)))];
    return h('li', nodeAttrs('ai', id, state), h('span', { class: 'bn-fl-dot' }, flowIcon('ai')),
      h('div', { class: 'bn-fl-body bn-fl-ai' },
        h('div', { class: 'bn-fl-ai-head' }, h('span', { class: 'bn-fl-kicker' }, 'Asks AI'), h('b', { class: 'bn-fl-model', title: model ? model.value : '' }, model ? modelName(model.value) : 'a model chosen at run time'),
          step.json ? h('span', { class: 'bn-tag bn-flow-tag' }, 'JSON') : undefined, step.output === 'image' ? h('span', { class: 'bn-tag bn-flow-tag' }, 'picture') : undefined,
          model?.key ? (model.file ? jumpButton(model.file, model.line, '', model.key, { class: 'bn-link bn-fl-setting', title: 'The setting that names the model' + (step.likely ? ' (matched by name)' : '') }) : h('span', { class: 'bn-fl-setting' }, model.key)) : undefined),
        step.does ? h('div', { class: 'bn-fl-sub' }, step.does) : undefined,
        step.got || step.lineage?.rows.length ? lineageEl(step.lineage, step.models, true, outOf(step), step.got, step.id)
          : step.traced ? tracedEl(step.traced)
          : step.prompts.length ? h('div', { class: 'bn-fl-pages', 'aria-label': 'What it is told' }, step.prompts.map(piece => pageEl(piece, step.id)))
          : h('div', { class: 'bn-muted' }, 'Its prompt is built while it runs, and no run saved a copy.'),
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
        h('div', { class: 'bn-lin-model-text' }, h('span', { class: 'bn-lin-step' }, 'Model'),
          h('b', { title: model?.value || '' }, model ? modelName(model.value) : 'a model chosen while it runs'),
          h('span', { class: 'bn-muted' }, (unused ? 'reads the ' + plural(parts - unused, 'part') + ' in its text' : 'reads all ' + plural(parts, 'part') + ' above') + (!got && view.unresolved ? ' · ' + plural(view.unresolved, 'value') + ' not followed' : '')))),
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
        ...(block.source ? [h('button', { type: 'button', class: 'bn-fl-chip bn-lin-chip k-file bn-got-src', data: { bins: 'assetOpen', file: block.source.file }, title: (block.source.likely ? 'Likely from ' : 'Its text comes from ') + block.source.file }, flowIcon('file', 12), h('span', { class: 'bn-lin-name' }, block.source.file.split('/').pop()))] : []),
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
  // "Rejects when round is 1: "The plan stayed broken: [value]"" → Stops with "The plan stayed broken: …".
  function guardPlain(rule) {
    const quoted = /:\s*"(.*)"\s*$/.exec(rule.text);
    if (quoted) return ['Stops with an error: ', h('q', { class: 'bn-fl-quote' }, clipText(quoted[1].replace(/\[[^\]]*\]/g, '…'), 80))];
    return ['Stops when ' + clipText(rule.text.replace(/^(Rejects|Stops) when\s*/i, ''), 90)];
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
    send('map/answerMeaning', { req: ++seq, id });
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
    const wrong = [...(after.retries || []).map(rule => h('li', {}, flowIcon('retry', 13), h('span', {}, retryPlain(rule)))), ...(after.guards || []).map(rule => h('li', {}, flowIcon('check', 13), h('span', {}, ...guardPlain(rule))))];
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
          const words = step.what || state.story?.names?.[step.key];
          const made = step.makes ? madeBy(step.key, state.result?.process?.steps).length : 0;
          return h('button', { type: 'button', class: 'bn-fl-chip fn' + (state.open.has(id) ? ' on' : '') + (state.lit === id ? ' lit' : ''), data: { bins: 'processToggle', id, prid: id }, 'aria-expanded': String(state.open.has(id)), title: (words ? words + ' · ' : '') + (step.makes ? 'makes a piece of text' + (made ? ', ' + plural(made, 'part') + ' of the last prompts' : '') + ' · ' : '') + callWords(step.counts || {}) + (step.seen ? ' · shown above' : '') },
            step.makes ? flowIcon('file', 12) : undefined, h('code', {}, step.symbol), made ? h('span', { class: 'bn-fl-mini made' }, '×' + made) : undefined, step.counts?.rules ? h('span', { class: 'bn-fl-mini rule' }, String(step.counts.rules)) : undefined);
        })),
        open.map(({ step, id }) => h('div', { class: 'bn-fl-helper' },
          h('div', { class: 'bn-fl-helper-head' }, h('code', {}, step.symbol), step.what || state.story?.names?.[step.key] ? h('span', { class: 'bn-fl-sub' + (step.what ? '' : ' by-ai') }, step.what || state.story.names[step.key], step.what ? undefined : h('span', { class: 'bn-pr-ai-mark', 'aria-label': ', written by AI' }, 'AI')) : undefined,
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
  // A choice that only moves values around (sets x, returns y, calls z) is plumbing, not a turn in
  // the flow: Flow counts it on its call; All details shows it.
  const plumbing = step => step.kind === 'rule' && step.rule === 'choice' && (step.cases || []).every(one => /^(sets|returns|calls|appends?|adds?|keeps?|empty|nothing|none|null)\b/i.test(String(one.outcome).trim()) || /`|\(/.test(String(one.when)));
  // "Runs one for each of parts at the same time": a mark on the call it runs, not a row of its own.
  const eachOf = step => (step.kind === 'rule' && step.rule === 'parallel' ? /^Runs\s+(\S+)\s+for each of\s+(.+?)(\s+at the same time)?$/i.exec(step.text) : null);
  function chartList(steps, parent, state) {
    const { extras, owned } = aiExtras(steps);
    const items = [];
    let helpers = 0, small = 0;
    const loops = new Map();
    for (const step of steps) { const found = eachOf(step); if (found && steps.some(one => one.kind === 'call' && one.symbol === found[1])) { loops.set(found[1], { over: found[2], together: !!found[3] }); owned.add(step); } }
    for (const step of steps) {
      if (owned.has(step) || step.kind === 'read') continue;
      const id = stepIdOf(parent, step);
      if (step.kind === 'call') {
        if (!(step.counts?.ai || step.counts?.ml)) { helpers++; continue; }
        const loop = loops.get(step.symbol);
        items.push(step.seen || !step.steps?.length ? chartNode('seen', step, id, state, undefined, loop) : chartGroup(step, id, state, loop));
        continue;
      }
      if (step.kind === 'rule' && step.rule === 'retry') continue;
      if (plumbing(step)) { small++; continue; }
      const kind = step.kind !== 'rule' ? step.kind : step.rule === 'table' || step.rule === 'choice' ? 'decide' : step.rule === 'parallel' ? 'parallel' : 'check';
      items.push(chartNode(kind, step, id, state, extras.get(step)));
    }
    if (helpers && !items.length) items.push(h('li', { class: 'bn-ch-item k-quiet' }, h('span', { class: 'bn-muted' }, plural(helpers, 'helper') + ' that only prepare things')));
    const list = h('ol', { class: 'bn-ch-list' }, items);
    list.small = small;
    return list;
  }
  const loopMark = loop => (loop ? h('span', { class: 'bn-ch-badge loop', title: 'It runs once for each of ' + loop.over + (loop.together ? ', all at the same time' : '') }, flowIcon('parallel', 11), 'for each of ' + clipText(loop.over, 24) + (loop.together ? ', at once' : '')) : undefined);
  function chartGroup(step, id, state, loop) {
    // A call that only holds another call (a runner around the one that works) shares its header.
    const chain = [step];
    let at = step, inner = id;
    for (let guard = 0; guard < 4; guard++) {
      const kids = (at.steps || []).filter(one => one.kind !== 'read' && !(one.kind === 'call' && !(one.counts?.ai || one.counts?.ml)) && !plumbing(one) && !eachOf(one));
      const only = kids.length === 1 && kids[0].kind === 'call' && !kids[0].seen && kids[0].steps?.length ? kids[0] : undefined;
      if (!only) break;
      // Run once for each of something: the merged header says so.
      const each = (at.steps || []).map(eachOf).find(found => found && found[1] === only.symbol);
      if (each && !loop) loop = { over: each[2], together: !!each[3] };
      inner = stepIdOf(inner, only);
      chain.push(only);
      at = only;
    }
    const last = chain.at(-1), shut = !!state.chartShut?.has(id), words = last.what || state.story?.names?.[last.key] || step.what;
    const body = shut ? undefined : chartList(last.steps, inner, state);
    return h('li', { class: 'bn-ch-item k-group', data: { prid: id } },
      h('div', { class: 'bn-ch-group' + (shut ? ' shut' : '') },
        h('button', { type: 'button', class: 'bn-ch-group-head', data: { bins: 'chartShut', id }, 'aria-expanded': String(!shut), title: (shut ? 'Open ' : 'Fold ') + chain.map(one => one.symbol).join(' › ') },
          h('span', { class: 'bn-ch-fold', 'aria-hidden': 'true' }, flowIcon('more', 12)),
          ...chain.flatMap((one, index) => [index ? h('span', { class: 'bn-muted', 'aria-hidden': 'true' }, '›') : undefined, h('code', { class: index < chain.length - 1 ? 'bn-muted' : '' }, one.symbol)]),
          words ? h('span', { class: 'bn-ch-what' }, clipText(words, 80)) : undefined, loopMark(loop),
          step.counts?.ai ? h('span', { class: 'bn-fl-mini ai' }, 'AI ' + step.counts.ai) : undefined,
          body?.small ? h('span', { class: 'bn-muted bn-ch-small', title: 'Choices that only move values around: see All details' }, '+' + plural(body.small, 'small choice')) : undefined),
        body));
  }
  function chartNode(kind, step, id, state, extras, loop) {
    const open = state.flowOpen === id;
    const label = [];
    let icon_ = kind;
    if (kind === 'ai') {
      const model = step.models?.[0], name = step.answer?.name, parts = step.got?.blocks?.length || step.lineage?.rows?.length;
      label.push(h('b', { class: 'bn-ch-model' }, model ? modelName(model.value) : 'a model'),
        h('span', { class: 'bn-ch-makes' }, ' makes ', h('b', {}, name ? (/s$/.test(name) && !/ss$/.test(name) ? name : (/^[aeiou]/i.test(name) ? 'an ' : 'a ') + name) : step.output === 'image' ? 'a picture' : step.json ? 'JSON' : 'text')),
        parts ? h('span', { class: 'bn-muted' }, ' · from ' + plural(parts, 'part')) : undefined,
        extras?.retry?.length ? h('span', { class: 'bn-ch-badge', title: extras.retry.map(rule => rule.text).join('\n') }, flowIcon('retry', 11), 'retries') : undefined,
        extras?.checks?.length ? h('span', { class: 'bn-ch-badge', title: extras.checks.map(rule => rule.text).join('\n') }, flowIcon('check', 11), plural(extras.checks.length, 'check')) : undefined);
    } else if (kind === 'decide') {
      const head = step.cases?.length && step.text.includes(': ') ? step.text.slice(0, step.text.indexOf(': ')) : step.text;
      label.push(h('span', {}, clipText(head, 70)));
      if (step.cases?.length) label.push(h('span', { class: 'bn-ch-fork' }, step.cases.slice(0, 3).map(one => h('span', { class: 'bn-ch-branch' }, clipText(one.when, 18), ' → ', clipText(String(one.outcome).replace(/["'`]/g, ''), 22))), step.cases.length > 3 ? h('span', { class: 'bn-muted' }, '+' + (step.cases.length - 3)) : undefined));
    } else if (kind === 'check') label.push(h('span', {}, ...guardPlain(step)));
    else if (kind === 'parallel') { icon_ = 'parallel'; label.push(h('span', {}, clipText(step.text, 90))); }
    else if (kind === 'write') { icon_ = 'file'; label.push(h('span', {}, 'saves ', h('b', {}, (step.latest?.file || step.pattern).split('/').pop()))); }
    else if (kind === 'ml') label.push(h('span', {}, clipText(step.text, 90)));
    else if (kind === 'seen') { icon_ = 'follow'; label.push(h('code', {}, step.symbol), loopMark(loop), h('span', { class: 'bn-muted' }, ' · shown above')); }
    const iconName = { ai: 'ai', decide: 'decide', check: 'check', parallel: 'parallel', file: 'file', ml: 'ml', follow: 'follow' }[icon_] || 'helper';
    return h('li', { class: 'bn-ch-item k-' + kind + (open ? ' open' : ''), data: { prid: id } },
      h('button', { type: 'button', class: 'bn-ch-node k-' + kind + (state.lit === id ? ' lit' : ''), data: { bins: kind === 'seen' ? 'processKey' : 'flowPick', id, key: step.key || '' }, 'aria-expanded': kind === 'seen' ? undefined : String(open), title: (step.does || step.what || step.text || '') + (kind === 'seen' ? '' : ' · ' + (open ? 'fold' : 'open') + ' its detail') },
        h('span', { class: 'bn-ch-icon' }, flowIcon(iconName, 14)), h('span', { class: 'bn-ch-label' }, ...label),
        h('span', { class: 'bn-ch-line' }, String(step.line || ''))),
      open ? h('div', { class: 'bn-ch-detail' }, kind === 'decide' ? h('ol', { class: 'bn-fl-list' }, decisionEl(step, id, state, state.prompts))
        : kind === 'ai' || kind === 'ml' || kind === 'check' || kind === 'parallel' ? h('ol', { class: 'bn-fl-list' }, flowNodeEl(step, id, state, 1, extras))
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
    const words = step.what || state.story?.names?.[step.key];
    const shut = state.shut.has(id) || !step.steps;
    return h('li', nodeAttrs('lane', id, state, shut ? ' shut' : ''),
      h('div', { class: 'bn-fl-lane-head' },
        step.steps ? h('button', { type: 'button', class: 'bn-fl-fold', data: { bins: 'processShut', id }, 'aria-expanded': String(!shut), 'aria-label': (shut ? 'Open ' : 'Close ') + step.symbol }, flowIcon('more', 14)) : undefined,
        h('code', {}, step.symbol), words ? h('span', { class: 'bn-fl-lane-what' + (step.what ? '' : ' by-ai') }, words, step.what ? undefined : h('span', { class: 'bn-pr-ai-mark', 'aria-label': ', written by AI' }, 'AI')) : undefined,
        step.counts?.ai ? h('span', { class: 'bn-fl-mini ai' }, 'AI ' + step.counts.ai) : undefined,
        step.seen ? h('span', { class: 'bn-muted' }, 'shown above') : undefined,
        h('button', { type: 'button', class: 'bn-link bn-fl-follow', data: { bins: 'processRoot', key: step.key }, title: 'Start from ' + step.symbol }, flowIcon('follow', 13), step.more ? 'Goes deeper: start here' : 'Start here'),
        lineEl(step)),
      shut ? undefined : flowList(step.steps, id, state, depth + 1));
  }
  function processNodes(close) {
    const state = ui.ai.process, result = state.result, it = result?.process;
    const bar = h('div', { class: 'bn-ai-cardbar' }, h('button', { type: 'button', class: 'bn-link bn-ai-back', data: { bins: 'aiBack' } }, backWords()), close);
    if (!result) return [bar, h('h3', { id: 'bn-ai-heading', tabindex: '-1', class: 'bn-pr-loading' }, 'How it works'), h('p', { class: 'bn-muted', role: 'status' }, 'Following it through the code…')];
    if (result.missing) return [bar, h('h3', { id: 'bn-ai-heading', tabindex: '-1' }, 'How it works'), h('p', { class: 'bn-muted', role: 'status' }, 'Yamori found no AI calls, models or rules to follow from here.')];
    state.prompts = flowPrompts(it.steps);
    const keys = it.part ? ['job:' + it.part, ...(it.stage ? ['stage:' + it.stage] : [])] : [];
    const counts = it.counts || {};
    const head = h('div', { class: 'bn-asset-head bn-fl-head' },
      h('div', { class: 'bn-asset-title' }, h('span', { class: 'bn-kicker' }, 'How it works'), h('h3', { id: 'bn-ai-heading', tabindex: '-1' }, it.what || it.symbol),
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
      : h('section', { class: 'bn-ch', 'aria-label': 'The flow, in order' }, chartList(it.steps, '', state),
        it.cut ? h('p', { class: 'bn-muted' }, 'Shortened here: it goes on. Start from a step to follow it further.') : undefined);
    return [bar, head, story, stats, starts, uses, views, body, leaves];
  }
  // --- a card: what one AI call is told, or how one model is made (map/aiCall, map/mlModel).
  function openAiCard(kind, id) {
    const req = ++seq;
    // From a process, Back returns to it.
    if (ui.ai.process) { ui.ai.trail = [...(ui.ai.trail || []), { process: ui.ai.process }].slice(-12); ui.ai.process = undefined; }
    ui.ai.card = { kind, id, req, more: new Set() };
    ui.ai.entry = id;
    send(kind === 'ml' ? 'map/mlModel' : 'map/aiCall', { req, id });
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
    const showOnMap = keys.length ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'flowGo', path: JSON.stringify(keys) } }, 'Show on the map') : undefined;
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
    const model = it.models.length ? h('div', { class: 'bn-flow-model' }, 'Model: ', ...it.models.slice(0, 2).flatMap((one, at) => [at ? ', ' : '', h('b', {}, one.value), ' (set by ', jumpButton(one.file, one.line, '', one.key, { class: 'bn-link', title: one.file + ':' + one.line }), ')']), it.likely ? h('span', { class: 'bn-muted', title: 'Matched by the names of the function and the setting, not read from the code' }, ' · likely') : undefined) : h('div', { class: 'bn-muted bn-flow-model' }, 'Model chosen at run time');
    const direct = it.callers.filter(item => item.depth === 1), further = it.callers.filter(item => item.depth === 2);
    // A caller by what it does (the map's words), its name on hover; no words: its name.
    const callerWords = item => item.what ? (item.what.length > 60 ? item.what.slice(0, 59).trimEnd() + '…' : item.what).replace(/[.]$/, '') : item.name;
    const callers = direct.length || it.from.length ? h('section', { class: 'bn-ai-sec' }, h('div', { class: 'bn-kicker' }, 'Who calls it'),
      direct.length ? h('div', {}, 'Called by ', ...direct.flatMap((item, at) => [at ? ', ' : '', jumpButton(item.file, item.line, '', callerWords(item), { class: 'bn-link', title: item.name + ' · ' + item.file + ':' + item.line })]), further.length ? h('span', { class: 'bn-muted' }, ', which ' + (direct.length > 1 ? 'are' : 'is') + ' called by ', ...further.flatMap((item, at) => [at ? ', ' : '', jumpButton(item.file, item.line, '', callerWords(item), { class: 'bn-link', title: item.name + ' · ' + item.file + ':' + item.line })])) : undefined) : undefined,
      it.from.length ? h('div', {}, 'Reached from ', ...it.from.flatMap((item, at) => [at ? '; ' : '', h('b', {}, item.partName), ', which ', jumpButton(item.file, item.line, '', item.say || item.label, { class: 'bn-link', title: (item.say ? item.label + ' · ' : '') + item.file + ':' + item.line })])) : undefined) : undefined;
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
    return [h('div', { class: 'bn-ai-cardbar' }, back, close), head, model, summary, callers, got, told, pasted, saved].filter(Boolean);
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
      ? h('div', { class: 'bn-flow-model' }, ...entry.models.slice(0, 2).flatMap((model, at) => [at ? ', ' : '', h('b', {}, model.value), ' (', jumpButton(model.file, model.line, '', model.key, { class: 'bn-link', title: 'Set in ' + model.file + ':' + model.line }), ')']), entry.likely ? h('span', { class: 'bn-muted', title: 'Matched by the names of the function and the setting, not read from the code' }, ' · likely') : undefined)
      : h('div', { class: 'bn-muted bn-flow-model' }, 'Model chosen at run time');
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
      if (ids) { const words = ui.ai.open ? aiQuery().words : [], here = entry => ids.has(entry.id) && aiFits(entry, words); return { ai: data.models.ai.filter(here).length, ml: data.models.ml.filter(here).length }; }
      return (item.members || []).map(countsOf).reduce((sum, one) => ({ ai: sum.ai + one.ai, ml: sum.ml + one.ml }), { ai: 0, ml: 0 });
    }
    const scope = scopeOfItem(item);
    if (!scope || (scope.step && !data.logic)) return { ai: 0, ml: 0 };
    return aiCounts(scope.part, scope.stage, scope.step);
  }
  const scopeOfItem = item => !item?.part ? undefined : item.kind === 'job' ? { part: item.part } : item.kind === 'stage' ? { part: item.part, stage: item.stage }
    : item.kind === 'step' && item.file ? { part: item.part, stage: item.stage, step: item.file + '#' + item.symbol } : undefined;
  function binItem(key) { return (ui.frame?.frame?.layout?.kids || []).find(kid => kid.item?.key === key)?.item; }
  // While the panel is open, the bins that hold AI calls or models stand out; the rest step back.
  // A search for rules lights the bins whose code makes decisions instead.
  function markAi() {
    for (const node of currentBins()) node.classList.remove('bn-ai-has', 'bn-ai-off', 'bn-rules-has');
    if (ui.flow) return;
    const rules = !!ui.rulesLit && !ui.ai.open;
    if (!rules && (!ui.ai.open || !data.models)) return;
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
    if (rules && (!ui.ai.open || ui.rulesLit)) marks.push(h('span', { class: 'bn-badge rules' + (ui.rulesLit ? ' lit' : ''), title: plural(rules, 'rule') + ' in its code and what it calls: choices, lookup tables, limits, checks, retries, runs at the same time. Found in the code, no AI.' }, icon(FLOW_ICON.decide, 9), String(rules), h('span', { class: 'bn-badge-word' }, rules === 1 ? ' rule' : ' rules')));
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
    ui.asset = { file, req: ++seq, ...(range?.line > 0 ? { range } : {}) };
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
    ui.asset = { file: item.file, req: ++seq, prose: { ...item, text }, result: { status: 'found', text } };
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
        prose.fills ? fillsEl(prose) : undefined,
        h('div', { class: 'bn-md prompt' }, markdownNodes(prose.text, richH)));
      proseFills = undefined;
      return;
    }
    const head = h('div', { class: 'bn-asset-head' },
      h('div', { class: 'bn-asset-title' }, h('span', { class: 'bn-kicker' }, asset.range ? 'Part of a file' : 'File'), h('h3', { id: 'bn-asset-heading', tabindex: '-1' }, asset.range?.label || name),
        h('div', { class: 'bn-fc-path' }, asset.range ? 'Lines ' + asset.range.line + '–' + asset.range.end + ' of ' + asset.file : asset.file),
        asset.range ? h('button', { type: 'button', class: 'bn-link', data: { bins: 'assetWhole' } }, 'The whole file') : undefined),
      h('div', { class: 'bn-actions' }, h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'assetEditor' } }, 'Open in editor'), close));
    const status = h('p', { class: 'bn-muted', role: 'status' }, asset.message || '');
    let body;
    if (!result) body = [h('p', { class: 'bn-muted' }, 'Reading…')];
    else if (result.status === 'binary') body = [h('p', { class: 'bn-muted' }, 'This file is not text. Open it in the editor.')];
    else if (result.status !== 'found') body = [h('p', { class: 'bn-muted' }, 'Yamori couldn’t read this file.')];
    else {
      const all = result.text || '', range = asset.range;
      const text = range ? all.split('\n').slice(range.line - 1, range.end).join('\n') : all;
      body = /^(md|mdx|markdown)$/.test(ext)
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
    const grid = binGrid(all.length, inner.w, inner.h, { maxCols: all.length <= 9 && level !== 'stage' && level !== 'step' ? 3 : 4, ...options });
    const container = node ? node.key : 'system';
    const placed = all.map((item, index) => {
      const cell = grid.cells[index], home = { x: inner.x + cell.x, y: inner.y + cell.y }, saved = ui.layout[container + '>' + item.key];
      const at = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? { x: inner.x + saved.x / 10000 * inner.w, y: inner.y + saved.y / 10000 * inner.h } : home;
      return { item, rect: { x: at.x, y: at.y, w: cell.w, h: cell.h }, home, saved: !!saved };
    });
    return { level, kids: placed, inner, groups: grouped.groups, container, review };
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

  // --- drawing: the entered bin, its children, and its siblings (faint, scaled) ---
  function faceClass(rect) { return rect.w >= 400 && rect.h >= 210 ? 'roomy' : rect.h < 58 ? 'tiny' : rect.h < 104 || rect.w < 230 ? 'compact' + (rect.h >= 80 ? ' two' : '') + (rect.h >= 100 ? ' two-gist' : '') + (rect.h < 78 ? ' nogist' : '') : ''; }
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
      onBranch ? h('span', { class: 'bn-badge br-' + onBranch.state, title: branchWords(onBranch).replace('branch', data.branch.ref) + '. Hover for the commits.' }, branchIcon(), ...shortWords(branchWords(onBranch))) : undefined,
      // While a process is shown its stop numbers say it; match counts would only crowd the names.
      !ui.flow && ui.search.counts.has(item.key) ? h('span', { class: 'bn-badge found' }, ui.search.counts.get(item.key) + ' found') : undefined,
      plannedCount(item) && !data.branch?.files ? h('span', { class: 'bn-badge planned', title: 'Plan steps that will change it' }, plannedCount(item) + ' planned') : undefined,
      item.here ? h('span', { class: 'bn-badge here' }, 'here') : undefined,
      item.stale && (item.kind === 'job' || item.kind === 'stage') && item.part ? updateButton(item)
        : item.stale ? h('span', { class: 'bn-badge stale' }, 'Needs update') : undefined,
      item.pinned && !item.here ? h('span', { class: 'bn-badge' }, 'pinned') : undefined,
      aiBadge(item));
  }
  const kicker = item => item.kind === 'flow' ? item.kicker : item.method ? 'Method' : item.kind === 'part' ? 'Class' : item.kind === 'job' ? 'Job' : item.kind === 'stage' ? 'Stage ' + (item.index + 1) : item.kind === 'step' ? (item.shape === 'class' ? 'Class' : item.shape === 'method' ? 'Method' : 'Step ' + (item.index + 1)) : item.kind === 'group' ? (item.level === 'system' ? 'Jobs' : item.level === 'job' ? 'Stages' : 'Steps') : item.kind === 'shared' ? 'Shared code' : '';
  // Trust on the map (docs/specs/local-agent §3.1), only while the local agent watches:
  // fresh, mixed or stale per job, stage and step, with when its code last changed.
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
    const level = item.kind === 'flow' ? item.kicker : item.method ? 'Method' : item.kind === 'stage' ? 'Stage ' + (item.index + 1) + ' of ' + siblings : item.kind === 'step' ? 'Step ' + (item.index + 1) + ' of ' + siblings : item.kind === 'job' ? 'Job' : item.kind === 'group' ? 'Group' : 'Shared code';
    return [level, item.title, item.kind === 'job' ? plural(item.count, 'stage') : item.kind === 'stage' && item.count !== undefined ? plural(item.count, 'step') : item.kind === 'group' ? plural(item.members.length, 'item') + ', grouped as ' + item.why : '',
      item.kind === 'step' ? [item.inner ? plural(item.inner, 'inner step') : '', (item.file || '') + (item.lines ? ' line ' + item.lines[0] : '')].filter(Boolean).join(', ') : '',
      item.here ? 'you are here' : '', branchOf(item) ? branchWords(branchOf(item)) + ' on ' + data.branch.ref : '', plannedCount(item) ? plannedCount(item) + ' planned' : '', item.stale ? 'needs update' : '', trustOf(item) && trustOf(item).trust !== 'fresh' ? 'code changed since the map read it' : ''].filter(Boolean).join(', ');
  }
  function binEl(item, rect, { role = 'listitem', siblings = 0, scale } = {}) {
    const classes = ['bn-bin', item.kind, item.method ? 'method' : '', item.flowKind ? 'f-' + item.flowKind : '', item.own ? 'own' : '', faceClass(rect), item.here ? 'here' : '', item.stale || trustOf(item)?.trust === 'stale' ? (updateLook(item.part).quiet ? 'soon' : 'stale') : '', ui.flash.has(item.key) ? 'flash' : '', ui.search.counts.has(item.key) || item.aliases?.some(key => ui.search.counts.has(key)) ? 'bn-hit' : '', item.entries?.length ? 'entered' : '', plannedCount(item) ? 'willchange' : '', branchOf(item) ? 'br-mark br-' + branchOf(item).state : data.branch?.files && ['job', 'stage', 'step'].includes(item.kind) ? 'br-dim' : ''].filter(Boolean).join(' ');
    // The job's stages, one bar each: hover grows it and names the stage; a click opens it.
    // One node per chip (its bar is drawn by CSS) and one hint per row, filled on hover.
    const chips = item.kind === 'job' && item.stages?.length ? h('div', { class: 'bn-chips', 'aria-hidden': 'true' }, item.stages.slice(0, 14).map((stage, index) => {
      const here = hereIn(item.part, stage.id);
      const chip = h('span', { class: 'bn-chip' + (here ? ' here' : ''), data: { bins: 'stageChip', part: item.part, stage: stage.id, n: index + 1, tip: stage.name + (here ? ' · here' : '') } });
      chip.style.setProperty?.('--step', String(index));
      return chip;
    }), h('span', { class: 'bn-chip-tip' })) : undefined;
    const node = h('div', { class: classes, role, title: item.kind === 'flow' || item.method ? [item.kicker, item.gist || (item.method ? item.title : '')].filter(Boolean).join(': ') : [item.title, item.gist].filter(Boolean).join('\n') || undefined, tabindex: role === 'listitem' ? '-1' : undefined, 'aria-label': role === 'listitem' ? label(item, siblings) : undefined, 'aria-hidden': role === 'listitem' ? undefined : 'true', data: { bin: item.key, drag: role === 'listitem' ? item.key : undefined } },
      kicker(item) ? h('div', { class: 'bn-kicker' }, kicker(item)) : undefined,
      // The functions that only hand the work to this one (a tool, a command): how it is called.
      item.entries?.length ? h('div', { class: 'bn-entries', title: 'These only hand the work to this step: ' + item.entries.map(entry => entry.symbol).join(', ') },
        h('span', { class: 'bn-entries-label' }, 'via'),
        item.entries.slice(0, 2).map(entry => h('button', { type: 'button', class: 'bn-entry', data: { bins: 'jump', file: entry.file, line: entry.lines?.[0] || 1, end: entry.lines?.[1] || '' }, title: entry.title + '\n' + entry.file + ' · it only hands the work to this step · open its code' }, icon(FLOW_ICON.start, 10), h('code', {}, entry.symbol))),
        item.entries.length > 2 ? h('span', { class: 'bn-entries-more', title: item.entries.slice(2).map(entry => entry.symbol).join(', ') }, '+' + (item.entries.length - 2)) : undefined) : undefined,
      h('div', { class: 'bn-head' }, h('div', { class: 'bn-title' }, item.title), badges(item)),
      item.gist ? h('div', { class: 'bn-gist' }, item.gist) : undefined,
      item.handsTo ? h('button', { type: 'button', class: 'bn-handsto', data: { bins: 'handsTo', part: item.handsTo.part, stage: item.handsTo.stage, ref: item.handsTo.ref }, title: 'It only hands the work to ' + item.handsTo.symbol + ' in ' + item.handsTo.stageName + ' · show it' },
        h('span', { 'aria-hidden': 'true' }, '↳ '), 'hands the work to ', h('code', {}, item.handsTo.symbol), h('span', { class: 'bn-muted' }, ' · ' + item.handsTo.stageName)) : undefined,
      chips,
      h('div', { class: 'bn-meta' }, meta(item).filter(Boolean).flatMap((part, index) => index ? [h('span', { 'aria-hidden': 'true' }, '·'), part] : [part]),
        role === 'listitem' && item.kind === 'step' && item.position !== undefined ? h('button', {
          type: 'button', class: 'bn-yamori-step', data: { bins: 'connectionsOpen', key: item.key },
          'aria-label': 'Yamori’s notes for ' + item.title, 'aria-expanded': String(ui.connections?.open && ui.connections.anchor === item.key || false),
          'aria-controls': 'bn-yamori-pin', title: 'Yamori’s notes for this step',
        }, icon('M4 4h16v12h-9l-5 4v-4H4zM8 8h8m-8 4h5')) : undefined));
    place(node, rect, scale);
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
      h('div', { class: 'bn-head' }, h('div', { class: 'bn-title' }, isClass(node) ? node.title : item.title || node.title), badges(item),
        isClass(node) ? h('span', { class: 'bn-scope' }, node.position !== undefined ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'classDoc' } }, 'Pseudocode') : undefined,
          h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'jump', file: node.ref.split('#')[0], line: anatomyOf(node)?.initLine || node.lines?.[0] || 1, end: '' } }, 'Code')) : undefined),
      isClass(node) && (item.what || item.gist || (node.kind === 'step' && node.what)) ? h('div', { class: 'bn-gist bn-class-gist' }, node.what || item.gist) : undefined,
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
  // Math as in the Read panel: $…$, $$…$$, \(…\) and \[…\] through KaTeX (MathML, so no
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
  // A card the local agent drafted (docs/specs/local-agent §3.4): labelled, gist level,
  // its steps linked to their lines. Your main agent's card replaces it for good.
  function draftEl(payload, node, writing = false) {
    const draft = payload.draft, card = draft.card || {};
    return h('div', { class: 'bn-draft' + (draft.stale ? ' stale' : '') },
      h('div', { class: 'bn-draft-head' }, h('span', { class: 'bn-kicker' }, (payload.symbol || node.title) + '()'), h('span', { class: 'bn-draft-label' }, 'drafted locally'), draft.stale ? h('span', { class: 'bn-badge stale' }, 'Needs update') : undefined),
      h('p', { class: 'bn-draft-purpose' }, card.purpose || ''),
      h('ol', { class: 'bn-draft-steps' }, (card.steps || []).map(step => h('li', {}, rich(h('span', {}), step.text), step.lines ? [' ', jumpButton(node.file, step.lines[0], step.lines[1], 'L' + step.lines[0] + (step.lines[1] !== step.lines[0] ? '–' + step.lines[1] : ''), { class: 'bn-draft-src', title: 'Peek at these lines' })] : undefined, step.why ? h('span', { class: 'bn-draft-why' }, 'Why: ' + step.why) : undefined))),
      card.inputs ? h('p', { class: 'bn-draft-io' }, h('b', {}, 'Inputs '), card.inputs) : undefined,
      card.returns ? h('p', { class: 'bn-draft-io' }, h('b', {}, 'Returns '), card.returns) : undefined,
      (card.context || []).map(text => h('p', { class: 'bn-draft-io' }, h('b', {}, 'Outside context '), text)),
      !writing ? h('div', { class: 'bn-draft-actions' },
        h('button', { type: 'button', class: 'bn-btn', data: { bins: 'describe' } }, 'Write full walkthrough'),
        h('span', { class: 'bn-hint' }, 'Includes branch outcomes and source links.')) : undefined);
  }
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

  // Where the project's local agent runs when it is not this window's own (one per project:
  // core watch/lease.ts). Plain words, for the settings and the canvas note activity.
  const AGENT_ELSEWHERE = { editor: 'Running in another editor window', serve: 'Running in the browser map' };
  const elsewhere = where => where && where !== 'here' ? AGENT_ELSEWHERE[where] || AGENT_ELSEWHERE.editor : '';

  function connectionAgentStatus(progress) {
    const phases = { queued: 'Connection note queued', working: 'Explaining a connection', done: 'Finished checking a connection', skipped: 'Skipped a connection note' };
    // Power holds it (core watch/gates.ts powerHold): Low Power Mode, or a battery under 50%.
    const power = progress?.powerWait ? powerWords(progress.powerWait) : '';
    const waiting = { battery: power || 'Waiting for power', memory: 'Waiting for free memory', cpu: 'Waiting for CPU to settle', load: 'Waiting for system load to drop' };
    if (!progress) return 'Status unavailable';
    if (progress.mode === 'preview') return 'Background notes run in the editor' + (power ? ' · ' + power : '');
    if (progress.mode === 'off') return 'Background watcher is off';
    if (progress.mode === 'restricted') return 'Workspace trust required';
    if (progress.mode === 'lite') return 'Local model unavailable';
    if (progress.mode === 'inactive') return 'Background watcher is not running';
    const away = elsewhere(progress.where);
    const phase = progress.activity;
    if (away && !phase) return away + (power ? ' · ' + power : '');
    if (phase?.state === 'deferred') return waiting[phase.reason] || 'Waiting for system resources';
    if (phase?.state === 'working') return phases.working + (phase.file ? ' · ' + phase.file : '');
    if (power) return power;
    return phases[phase?.state] || 'Waiting for idle work';
  }
  // The gate's power detail as a status: "Waiting · on battery at 42% (runs from 50%)".
  function powerWords(detail) {
    return detail === 'on battery' ? 'Waiting for AC power' : 'Waiting · ' + detail;
  }

  function connectionNoteStatus(progress) {
    if (!progress) return '';
    if (!progress.notesSaved) return 'No connection notes saved yet';
    const minutes = Math.max(0, Math.floor((Date.now() - progress.lastNoteAt) / 60000));
    const since = minutes < 1 ? 'just now' : minutes < 60 ? `${plural(minutes, 'minute')} ago`
      : minutes < 1440 ? `${plural(Math.floor(minutes / 60), 'hour')} ago` : `${plural(Math.floor(minutes / 1440), 'day')} ago`;
    return plural(progress.notesSaved, 'saved note') + ' · Last saved ' + since;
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
      node.what || payload?.what ? h('p', { class: 'bn-logic-purpose' }, node.what || payload.what) : undefined,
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
    else if (!payload.sections?.length && writing) {
      doc_.append(describingEl(writing));
      if (payload.draft) doc_.append(draftEl(payload, node, true));
    } else if (!payload.sections?.length && payload.draft) doc_.append(draftEl(payload, node));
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
  function draw({ enter = false } = {}) {
    hideBranchCard();
    const picker = doc().activeElement;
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
    const total = next.kids.filter(entry => entry.item.kind !== 'shared').length;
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
      st.busy ? h('p', { class: 'bn-notice', role: 'status' }, st.busy) : undefined].filter(Boolean));
    // Update buttons follow the work in progress without a redraw.
    for (const button of el.querySelectorAll?.('.bn-update') || []) {
      const look = updateLook(button.dataset.part);
      button.disabled = !!st.busy;
      button.className = 'bn-badge bn-update ' + (look.quiet ? 'soon' : 'stale');
      button.title = look.title;
      button.replaceChildren(textNode(look.label));
    }
    const jobs = partsList(), node = ui.path.at(-1);
    where.textContent = [st.repo || 'This project', node ? '' : plural(jobs.length, 'job')].filter(Boolean).join('  ·  ');
    canvas.el.setAttribute('aria-label', 'Map of ' + (node ? node.title : st.repo || 'the system') + ', ' + (node ? levelOf(node) : 'system') + ' level');
  }
  const levelWords = node => node.kind === 'job' ? 'stages of ' + node.title : node.kind === 'group' ? node.title : node.title;

  // --- moving between levels ---
  function remember() {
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
    ui.path = [...ui.path, nodeOf(entry.item)];
    ui.focusKey = undefined;
    request(ui.path);
    void canvas.setView({ k: 1, x: 0, y: 0 });
    draw({ enter: animate && !reducedMotion() });
    remember();
    trackLearning('visit');
    announce('Showing ' + (entry.item.kind === 'job' ? 'the stages of ' + entry.item.title : entry.item.kind === 'stage' ? 'the steps of ' + entry.item.title : entry.item.kind === 'step' && !entry.item.inner ? 'the file for ' + entry.item.symbol : entry.item.title));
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
  // A plan step's body, as the Plan tab shows it: the change, the why, its proposed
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
        h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'planDetail', step: step.id }, disabled: busy ? true : undefined, title: 'Preview this change as pseudocode (one small AI request, as in the Plan tab)' }, step.after ? 'Regenerate pseudocode' : 'Generate pseudocode'),
        show && (step.places || []).length ? h('button', { type: 'button', class: 'bn-link', data: { bins: 'planShow', step: step.id } }, 'Show on the map') : undefined,
        openPlan ? h('button', { type: 'button', class: 'bn-link', data: { bins: 'openPlan', step: step.id } }, 'Open in Plan') : undefined)];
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
  // The Plan tab writing pseudocode (Generate pseudocode): its progress, or what went wrong.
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

  // --- the Plan view: the same canvas as the extension's Plan tab (planIdeaGraph and
  // planCanvasLayout from guide.js): each idea of the plan, tied to the files it changes;
  // file cards tinted by kind (add, change, remove) with their step numbers; a file or an
  // idea lists its plan steps beside the canvas, each one a click from its bin on the map ---
  const planKit = () => typeof planCanvasLayout === 'function' ? { proposalKind, planIdeaGraph, planFileHeight, planFilePathLines, planCanvasLayout, planPseudocodeDiff: typeof planPseudocodeDiff === 'function' ? planPseudocodeDiff : undefined } : typeof require === 'function' ? require('./guide') : undefined;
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
        // VS Code's Plan tab, where there is one (the browser map has none).
        : [shell().planTab === false ? undefined : h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'openPlan' } }, 'Edit in the Plan tab'),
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

  // --- search: jobs and stages by name here, steps through map/search; hits badge their bins ---
  let searchTimer, searchReq = 0, flowReq = 0, processReq = 0;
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
    searchReq = ++seq;
    send('map/search', { req: searchReq, q: q.slice(0, 200) });
    // The path this runs along, across parts (a Process result at the top).
    ui.search.flow = undefined;
    if (q.trim().length >= 3) { flowReq = ++seq; send('map/flow', { req: flowReq, q: q.slice(0, 200) }); }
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
    const hits = ui.search.q.trim() ? [...traces.filter(hit => hit.exact), ...process, ...traces.filter(hit => !hit.exact), ...aiRows, ...(ui.search.local || []), ...(ui.search.steps || []), ...(ui.search.changes || [])] : [];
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
        h('span', { class: 'bn-kicker' }, 'Open'), h('span', { class: 'bn-result-title' }, title), h('span', { class: 'bn-result-where' }, where))));
      patch(true);
      return;
    }
    results.hidden = !ui.search.q.trim() || !hits.length || ui.search.closed;
    search.setAttribute('aria-expanded', String(!results.hidden));
    if (results.hidden) search.removeAttribute?.('aria-activedescendant');
    else search.setAttribute('aria-activedescendant', 'bn-map-result-' + ui.search.at);
    searchKey.hidden = !!search.value;
    const groupOf = hit => hit.kind === 'change' ? 'Changes' : hit.kind === 'session' ? 'Sessions' : 'Parts';
    const marked = value => {
      const q = ui.search.q.trim();
      if (!q || value === undefined || value === null) return value;
      const parts = String(value).split(new RegExp('(' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig'));
      return parts.length < 2 ? value : parts.map((part, at) => at % 2 ? h('mark', {}, part) : part);
    };
    let group = '';
    const rows = hits.flatMap((hit, index) => {
      const name = groupOf(hit), head = name === group ? [] : [h('div', { class: 'bn-result-group', role: 'presentation' }, name, h('span', {}, String(hits.filter(item => groupOf(item) === name).length)))];
      group = name;
      const kind = hit.kind === 'trace' || hit.kind === 'process' ? 'Process' : hit.kind === 'ai' ? 'AI call' : hit.kind === 'ml' ? 'Model' : hit.kind === 'aiPanel' ? 'AI & models' : hit.kind === 'job' ? 'Job' : hit.kind === 'stage' ? 'Stage' : hit.kind === 'change' ? 'Change' : hit.kind === 'session' ? 'Session' : 'Step';
      return [...head, h('button', { id: 'bn-map-result-' + index, type: 'button', role: 'option', tabindex: '-1', class: 'bn-result' + (index === ui.search.at ? ' on' : ''), 'aria-selected': String(index === ui.search.at), data: { bins: 'hit', index } },
        h('span', { class: 'bn-kicker' }, kind), h('span', { class: 'bn-result-title' }, marked(hit.title)), h('span', { class: 'bn-result-where' }, marked(hit.where)))];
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
    if (hit.kind === 'change') { timelineView.go(hit.sha); announce('The map as it was after: ' + hit.title); return; }
    if (hit.kind === 'aiPanel') { if (!ui.ai.open) openAi({ fromSearch: true }); return; }
    if (hit.kind === 'trace') { openProcess({ file: hit.file, symbol: hit.symbol }); return; }
    if (hit.kind === 'ai' || hit.kind === 'ml') { if (!ui.ai.open) openAi({ fromSearch: true }); openAiCard(hit.kind, hit.id); announce('Going to ' + hit.title); await goPath(hit.keys); return; }
    if (hit.kind === 'process') { if (hit.processId) { processReq = ++seq; send('map/flow', { req: processReq, q: ui.search.q.trim(), process: hit.processId }); } else await openFlow(hit.flow); return; }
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
  async function goPath(keys) {
    if (ui.health) toggleHealth(false);
    if (ui.planView) openPlanView(false);
    if (ui.list) toggleList(false);
    if (ui.path.length) goUp(0);
    ui.animating = false;
    for (const key of keys) {
      // A level's bins may still be on their way: wait for them (a second at most).
      for (let wait = 0; wait < 40 && !ui.frame?.frame.layout.kids.some(kid => kid.item.key === key); wait++) { request(ui.path); await new Promise(resolve => setTimeout(resolve, 25)); draw(); }
      await enter(key, { animate: false });
      if (ui.path.at(-1)?.key !== key) break;
    }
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

  function agentPreferences(scope) {
    return scope === 'pseudocode'
      ? ui.agents?.profile || { provider: '', model: '', speed: 'default' }
      : ui.agents?.local?.defaults;
  }

  function agentFormValue(form) {
    const input = name => form.querySelector('#bn-agent-' + name);
    return form.dataset.agentForm === 'pseudocode'
      ? { provider: input('provider').value, model: input('provider').value ? input('model').value.trim() : '', speed: input('speed').value }
      : { model: input('local-model').value, enabled: input('enabled').checked };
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
    const local = result?.local;
    const localDraft = ui.agentDraft?.local || agentPreferences('local');
    const readiness = { ready: 'Signed in', missing: 'CLI unavailable', signedOut: 'Sign-in needed', unknown: 'Status unknown' };
    const runtime = local && { bundled: 'llama.cpp on demand', 'llama-server': 'llama-server', ollama: 'Ollama', lite: 'Lite mode' }[local.runtime];
    const availability = local && { off: 'Watcher off', restricted: 'Workspace trust required', editor: 'Watcher runs in the editor', inactive: 'Watcher inactive' }[local.mode];
    const gate = local?.gate;
    const readinessNote = local?.runtime === 'lite' ? 'Local model not set up. Run Yamori: Set Up On-Device Model, or yamori watch setup.'
      : gate?.reason === 'battery' ? powerWords(gate.detail || 'on battery') : gate?.ok === false ? 'Waiting · ' + gate.detail : gate?.ok ? 'Ready when needed' : undefined;
    const localOptions = (local?.models || []).map(item => [item.id, item.label + ' · ' + item.size + (item.installed ? '' : ' · Setup may be needed')]);
    if (localDraft && !localOptions.some(([id]) => id === localDraft.model)) localOptions.unshift([localDraft.model, localDraft.model]);
    const watcherToggle = h('input', { type: 'checkbox', id: 'bn-agent-enabled', disabled: locked, 'aria-describedby': 'bn-agent-enabled-hint', data: { agentSetting: '1' } });
    watcherToggle.checked = !!localDraft?.enabled;
    agentsRefresh.disabled = !!ui.agentsReq;
    agentsBody.setAttribute('aria-busy', String(!!ui.agentsReq));
    agentsBody.replaceChildren(...[
      ui.agentsReq ? h('p', { class: 'bn-agents-message', role: 'status' }, ui.agentSaving ? 'Saving agent settings…' : 'Checking agent status…') : undefined,
      ui.agentNotice ? h('p', { class: 'bn-agents-message', role: 'status', tabindex: '-1' }, ui.agentNotice) : undefined,
      result?.editable === false ? h('p', { class: 'bn-agents-message' }, 'Trust this workspace to change agent settings.') : undefined,
      data.parts?.trail ? learningSection() : undefined,
      providers.length ? form('pseudocode', 'Pseudocode', 'This project · Applies to new step walkthroughs',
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
      localDraft ? form('local', 'Yamori', 'On-device model and canvas notes',
        field('enabled', 'Background watcher', 'Check mapped code for changes and write canvas notes during idle time, while a map of this project is on screen and for 5 minutes after. Opening the map again catches up on what changed.', watcherToggle),
        field('local-model', 'Yamori’s model', 'Selecting a model saves the preference without downloading it.', select('local-model', localDraft.model, localOptions)),
        rows(row('Active model', local.model), runtime ? row(runtime, ['off', 'restricted'].includes(local.mode) ? availability : readinessNote || availability || '') : undefined,
          elsewhere(local.where) ? row('Where it runs', elsewhere(local.where)) : undefined,
          local.editorOverride ? row('Editor override', 'Editor settings take precedence.') : undefined),
        save('local', localDraft)) : undefined,
      // Yamori asks: how big a commit's change must be before it is asked about.
      result?.asks ? section('Yamori asks', 'This project · Applies to new commits',
        field('asks-min', 'Ask about a change when at least this many functions run it', 'Or when functions in two other parts run it.',
          h('input', { type: 'number', id: 'bn-agent-asks-min', min: '1', max: '500', step: '1', value: String(result.asks.min), disabled: locked, 'aria-describedby': 'bn-agent-asks-min-hint' })),
        h('div', { class: 'bn-agents-actions' }, h('button', { type: 'button', class: 'bn-btn', data: { bins: 'asksMinSave' }, disabled: locked }, 'Save'))) : undefined,
      result?.connections ? section('Canvas note activity', connectionAgentStatus(result.connections),
        rows(row('Source files checked', `${result.connections.checkedFiles} of ${result.connections.eligibleFiles} supported files`),
          row('Canvas notes', connectionNoteStatus(result.connections)))) : undefined,
      result?.history ? historySection(result.history, section, rows, row, locked) : undefined,
      // Rules for agents: which agents read the file.
      section('Rules for agents', 'Kept in a marked block of AGENTS.md, at the root of this repo.', ...rulesView.settingsLine()),
      section('Runs without AI', 'Rules and Value flow trace the source locally.'),
    ].filter(Boolean));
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

  function refreshAgents(fresh = false, save, extra = {}) {
    if (ui.agentsReq) return;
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
  function dockBranch() {
    const wrap = branchPanel.parentNode, show = !branchPanel.hidden || !assetPanel.hidden || !flowPanel.hidden || !aiPanel.hidden;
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
      else if (what === 'question') settleAsk(Number(target.dataset.id), target.dataset.action, target.closest?.('.bn-ask'));
      else if (what === 'questions') settleAsks(String(target.dataset.ids || '').split(',').map(Number).filter(Boolean), target.dataset.action, target.closest?.('.bn-ask'));
      else if (what === 'agentEarlier') { agent.earlierOpen = !agent.earlierOpen; if (agent.now) agentStrip.replaceChildren(...agentStripEl(agent.now)); }
      else if (what === 'suggestions') { closeMenu(); showSuggestions(); }
      else if (what === 'predictionClose') { endPrediction(); search.focus?.({ preventScroll: true }); }
      else if (what === 'rules') { ui.rulesOpen = !ui.rulesOpen; rulesPill.setAttribute('aria-pressed', String(!!ui.rulesOpen)); if (ui.rulesOpen) rulesView.request(); timelineView.redraw(); announce(ui.rulesOpen ? 'Showing the rules for agents' : 'Showing what needs your attention'); }
      else if (what === 'predictionFollow') void followPrediction();
      else if (what === 'jump') peek(target.dataset.file, target.dataset.line, target.dataset.end);
      else if (what === 'file') { if (!canvas.justDropped()) toggleFileCard(target.dataset.id); }
      else if (what === 'fileClose') closeFile();
      else if (what === 'assetOpen') openAsset(target.dataset.file, target.dataset.line ? { line: Number(target.dataset.line), end: Number(target.dataset.end) || Number(target.dataset.line), label: target.dataset.label || '' } : undefined);
      else if (what === 'assetWhole') { if (ui.asset) { ui.asset.range = undefined; drawAsset(); } }
      else if (what === 'linRead') { const item = linReads[Number(target.dataset.at)]; if (item) openProse(item); }
      else if (what === 'processAi') openProcess({ id: target.dataset.id });
      else if (what === 'flowView') { ui.ai.view = target.dataset.view; drawAi(); }
      else if (what === 'pseudoView') { ui.pseudoView = target.dataset.view; const value = webState.get() || {}; webState.set({ ...value, bins: { ...(value.bins || {}), pseudoView: ui.pseudoView } }); draw(); }
      else if (what === 'flowPick') { const state = ui.ai.process; if (state) { state.flowOpen = state.flowOpen === target.dataset.id ? undefined : target.dataset.id; drawAi(); [...(aiPanel.querySelectorAll?.('[data-prid]') || [])].find(node => node.dataset?.prid === target.dataset.id)?.scrollIntoView?.({ block: 'nearest' }); } }
      else if (what === 'chartShut') { const state = ui.ai.process; if (state) { state.chartShut ||= new Set(); const id = target.dataset.id; if (state.chartShut.has(id)) state.chartShut.delete(id); else state.chartShut.add(id); drawAi(); } }
      else if (what === 'handsTo') void showStepIn(target.dataset.part, target.dataset.stage, 'step:' + target.dataset.ref);
      else if (what === 'gotMore') { const more = ui.gotMore || (ui.gotMore = new Set()), key = target.dataset.key; if (more.has(key)) more.delete(key); else more.add(key); drawAi(); }
      else if (what === 'processKey') { const state = ui.ai.process, id = state?.result?.process && idOfKey(state.result.process.steps, '', target.dataset.key); if (id) { state.open.add(id); showProcessStep(id); } }
      else if (what === 'flowClose') closeFlow(true);
      else if (what === 'flowGo') void goPath(JSON.parse(target.dataset.path || '[]'));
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
      else if (what === 'stageChip') { if (!canvas.justDropped()) void goPath(['job:' + target.dataset.part, 'stage:' + target.dataset.stage]); }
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
      else if (what === 'openPlan') send('openPlan', { step: target.dataset.step });
      else if (what === 'hit') void goHit(Number(target.dataset.index) || 0);
      else if (what === 'method') void openMethod(target.dataset.part, target.dataset.stage, target.dataset.key);
      else if (what === 'classDoc') openLogicSheet('pseudocode');
      else if (what === 'listGo') void goPath(JSON.parse(target.dataset.path || '[]'));
      return;
    }
    const bin = event.target.closest?.('[data-bin]');
    const moved = ui.press && event.clientX !== undefined && Math.hypot(event.clientX - ui.press.x, event.clientY - ui.press.y) >= 4;
    if (bin && !bin.classList.contains('sibling') && !moved && !canvas.justDropped()) { ui.focusKey = bin.dataset.bin; void enter(bin.dataset.bin); }
  });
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
  // A stage chip's hint: its number and name, over the chip, kept inside the bin.
  el.addEventListener('pointerover', event => {
    const chip = event.target?.closest?.('.bn-chip');
    if (!chip) return;
    const row = chip.parentNode, tip = row?.querySelector?.('.bn-chip-tip');
    if (!tip) return;
    tip.replaceChildren(h('b', {}, 'Stage ' + chip.dataset.n), textNode(chip.dataset.tip || ''));
    tip.classList.add('on');
    const width = tip.offsetWidth || 0, room = row.clientWidth || 0, centre = (chip.offsetLeft || 0) + (chip.offsetWidth || 0) / 2;
    tip.style.left = Math.max(0, Math.min(room - width, centre - width / 2)) + 'px';
  });
  el.addEventListener('pointerout', event => {
    const chip = event.target?.closest?.('.bn-chip');
    if (chip && !chip.contains?.(event.relatedTarget)) chip.parentNode?.querySelector?.('.bn-chip-tip')?.classList.remove('on');
  });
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
    if ((event.key === 'Enter' || event.key === ' ') && bin) { event.preventDefault?.(); ui.focusKey = bin.dataset.bin; void enter(bin.dataset.bin); return; }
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
  }

  // --- the local agent's activity (docs/specs/local-agent §6) ---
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
  // What the local agent is doing is a card on the gecko, not a strip over the river: it opens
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
  const askWho = origin => [origin?.mine ? 'You' : origin?.author || 'A teammate', askWhen(origin?.at)].filter(Boolean).join(' · ');
  const ASK_RULE = { added: 'New rule: ', removed: 'Rule gone: ', changed: 'Rule changed: ' };
  function askBehaviour(question, fresh) {
    const { origin, behaviour, words } = question.detail || {};
    const changes = behaviour?.changes || [];
    const parts = [...new Map(changes.flatMap(change => change.parts || []).map(part => [part.id, part])).values()];
    const ai = [...new Map(changes.flatMap(change => change.ai || []).map(one => [one.id, one])).values()];
    const most = Math.max(0, ...changes.map(change => change.affects || 0));
    if (!words) askText(question);
    let i = 0;
    const flow = text => String(text).split(/(\s+)/).filter(Boolean).map(word => /^\s+$/.test(word) ? textNode(' ') : h('span', { class: 'bn-w', style: '--i:' + (i++) }, word));
    const short = text => text.length > 34 ? text.slice(0, 33).trimEnd() + '…' : text;
    const card = h('div', { class: 'bn-ask bn-ask-b' + (fresh ? ' new flowing' : ''), data: { ask: question.id }, role: 'group', 'aria-label': 'What changed with ' + (origin?.subject || 'a commit') },
      h('div', { class: 'bn-ask-from' }, h('i', { 'aria-hidden': 'true' }, '⎇'), askWho(origin)),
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
  // A commit's behaviour change: the casual words once the map's quick model has written them (asked
  // once per question while the panel shows it, map/asksWords), the plain sentence until then.
  function askText(question) {
    const said = question.detail?.words;
    if (question.kind !== 'behaviour' || said) return said ? [said.message, said.question].filter(Boolean).join(' ') : String(question.text);
    if (!(asks.words ||= new Set()).has(question.id)) { asks.words.add(question.id); send('map/asksWords', { req: ++seq, id: question.id }); }
    return String(question.text);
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
    else askBox.hidden = !asks.open;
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
  let mounted = false, size = '';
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
        if (typeof ResizeObserver === 'function') new ResizeObserver(() => { const now = canvas.el.clientWidth + 'x' + canvas.el.clientHeight; if (now !== size) { size = now; if (ui.frame) { draw(); void canvas.setView({ k: 1, x: 0, y: 0 }); } } }).observe(canvas.el);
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
        if (!ui.agentsReq || message.req !== ui.agentsReq) return;
        ui.agentsReq = undefined;
        ui.agentSaving = undefined;
        if (!message.error) ui.agents = message;
        if (message.saved && ui.agentDraft) delete ui.agentDraft[message.saved];
        if (message.history && !message.history.bytes) ui.historyConfirm = false;
        ui.agentNotice = message.error ? 'Couldn’t check agent status. Try Refresh.' : message.saveError
          || (message.saved === 'local' ? 'Yamori’s defaults saved.' : message.saved === 'pseudocode' ? 'Pseudocode settings saved.' : undefined);
        drawAgents();
        if (ui.agentNotice && !agentsPanel.hidden) agentsBody.querySelector?.('[role="status"]')?.focus?.({ preventScroll: true });
        return;
      }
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
        if (message.req === flowReq) { ui.search.flow = message.flow; ui.search.processes = message.processes || []; showResults(); }
        if (message.req === processReq && message.flow) { processReq = 0; void openFlow(message.flow); }
        if (ui.flow && message.req === ui.flow.req) { ui.flow.req = undefined; if (message.flow) { ui.flow.flow = message.flow; askStory(); } drawFlow(); drawLinks(); }
        return;
      }
      if (kind === 'aiCall' || kind === 'mlModel') {
        if (!ui.ai.card || message.req !== ui.ai.card.req) return;
        ui.ai.card.result = message;
        if (message.missing) { modelsRev = undefined; askModels(); }
        // A call's short summary: cached ones come with the card; otherwise the AI CLI is asked.
        if (kind === 'aiCall' && message.card?.pieceList?.length && !message.card.summary) {
          ui.ai.card.summaryReq = ++seq;
          ui.ai.card.summaryStatus = 'asking';
          send('map/aiSummary', { req: ui.ai.card.summaryReq, id: message.card.id });
        }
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
        const state = ui.ai.process;
        if (!state || message.req !== state.req) return;
        state.result = message;
        if (state.refreshing) {
          // The code changed under an open picture: it is drawn again as it is now, with what was
          // opened kept open; its account is not asked again for every edit.
          state.refreshing = false;
          if (message.story) { state.story = message.story; state.storyStale = false; } else if (state.story) state.storyStale = true;
          drawAi();
          return;
        }
        // Lanes on the way to an AI call start open; helpers' chips start shut.
        state.open = new Set();
        state.shut = new Set();
        // Its account and the words for its unnamed functions: saved ones come with it; otherwise the AI CLI is asked.
        if (message.story) state.story = message.story;
        else if ((message.process?.size || 0) >= 3) { state.storyReq = ++seq; state.storyStatus = 'asking'; send('map/processStory', { req: state.storyReq, ...state.root }); }
        drawAi();
        return;
      }
      // A new copy of how the code fits together (made in the background after code changed):
      // the marks, the AI list and an open picture ask again and catch up.
      if (kind === 'wiring') {
        modelsRev = undefined;
        logicRev = undefined;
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
        if (message.req !== logicReq) return;
        data.logic = { parts: message.parts || {}, stages: message.stages || {}, steps: message.steps || {}, total: message.total, ...(message.wraps ? { wraps: message.wraps } : {}), ...(message.order ? { order: message.order } : {}) };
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
        if (message.req !== modelsReq) return;
        data.models = { ai: message.ai || [], ml: message.ml || [], saved: message.saved || [] };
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
      if (kind === 'search') {
        if (message.req !== searchReq) return;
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
      if (kind === 'agentView') { agentView.update(message.agentView); return; }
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
      else if (kind === 'steps' && message.part) { data.steps[message.part] = message; if (data.branch?.files) drawBranchBar(); if (ui.search.steps?.some(item => item.part === message.part)) { for (const item of ui.search.steps) if (item.part === message.part) item.keys = keysForStep(item.hit); showResults(); } }
      else if (kind === 'step' && message.part) data.step[stepKey(message)] = message;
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
      if (kind === 'parts') { askModels(); askLogic(); }
      drawList();
      if (kind === 'system' && message.part && ui.path.some(node => node.part === message.part)) want('steps', { part: message.part });
      if (!ui.landed) land(); else if (!ui.drag) { request(ui.path); if ((kind === 'changes' || kind === 'change') && ui.path.some(node => node.part === message.part) && !editing()) draw(); else patch(); }
    },
    // For tests: where the view is and what it shows.
    probe: () => ({ asks: () => ({ shown: [...asks.shown.keys()], hidden: askBox.hidden, open: asks.open, pill: !askPill.hidden }), setAsksOpen, agent: () => ({ word: agentWord.hidden ? '' : agent.now?.word || 'Thinking', strip: !!agentStrip.children?.length, card: !agentStrip.hidden, keys: [...agent.keys], still: agentStill() }), localGecko: () => agentView.localGecko, geckoFrames: () => agentView.drawn, agentStrip, toggleList, openPlanView, planScene: () => planScene, live: () => live.textContent, draws: ui.draws, layout: ui.layout, rects: () => new Map((ui.frame?.frame.layout.kids || []).map(kid => [kid.item.key, { ...kid.rect }])), path: ui.path.map(node => node.key), level: ui.path.length ? levelOf(ui.path.at(-1)) : 'system', view: canvas.view, canvas, world, frame: ui.frame?.frame, bins: currentBins().map(node => node.dataset.bin), data, enter, goBack, goUp })
  };
}

module.exports = { createBinsView, BINS_STYLE: BINS_STYLE + AGENT_VIEW_STYLE + TIMELINE_STYLE + RULES_STYLE };
