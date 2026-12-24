'use strict';
// What every Yamori page shares: the colour roles, plain controls and the gecko.
const BASE_STYLES = `:root {
  color-scheme: dark;
  --read-page: #161616; --read-surface: #1b1b1b; --read-header: #222; --read-ink: #f5f5f5;
  --read-muted: #b6b6b6; --read-border: #626262; --read-accent: #f5f5f5; --read-on-accent: #161616;
  --read-note-bg: #262626; --read-note-ink: #dedede; --read-context-bg: #262626; --read-context-ink: #ededed;
  --read-mark-bg: #353535; --read-mark-ink: #fff; --read-hover: #303030; --read-error: #fff;
}
body.vscode-light:not([data-palette="slate"]), body[data-palette="paper"] {
  color-scheme: light;
  --read-page: #fafafa; --read-surface: #fff; --read-header: #f2f2f2; --read-ink: #171717;
  --read-muted: #555; --read-border: #858585; --read-accent: #171717; --read-on-accent: #fff;
  --read-note-bg: #f0f0f0; --read-note-ink: #343434; --read-context-bg: #f0f0f0; --read-context-ink: #292929;
  --read-mark-bg: #e4e4e4; --read-mark-ink: #111; --read-hover: #eaeaea; --read-error: #111;
}
body[data-palette="slate"] { color-scheme: dark; }
body[data-palette="auto"] {
  --read-page: var(--vscode-sideBar-background, light-dark(oklch(98% .004 255), oklch(21% .008 255)));
  --read-surface: var(--vscode-editorWidget-background, light-dark(oklch(96% .005 255), oklch(25% .009 255)));
  --read-ink: var(--vscode-foreground, light-dark(oklch(25% .012 255), oklch(87% .012 255)));
  --read-muted: var(--vscode-descriptionForeground, light-dark(oklch(44% .012 255), oklch(66% .012 255)));
  --read-border: var(--vscode-panel-border, light-dark(oklch(81% .012 255), oklch(33% .012 255)));
  --read-accent: var(--vscode-button-background, light-dark(oklch(44% .14 252), oklch(45% .095 252)));
  --read-on-accent: var(--vscode-button-foreground, oklch(96% .015 252));
  --read-link: var(--vscode-textLink-foreground, light-dark(oklch(43% .14 252), oklch(76% .12 252)));
  --read-header: color-mix(in srgb, var(--read-ink) 4%, var(--read-page));
  --read-hover: color-mix(in srgb, var(--read-ink) 9%, var(--read-page));
  --read-mark-bg: color-mix(in srgb, var(--read-ink) 12%, var(--read-page));
  --read-note-bg: var(--read-header); --read-context-bg: var(--read-header);
  --read-note-ink: var(--read-muted); --read-context-ink: var(--read-ink);
  --read-mark-ink: var(--read-ink);
  --read-error: var(--vscode-errorForeground, var(--read-ink));
}
* { box-sizing: border-box; }
body { --flow: var(--read-ink); --value: var(--read-ink); --string: var(--read-ink); --output: var(--read-ink); --note: var(--read-note-ink); --call: var(--read-ink); margin: 0; background: var(--read-page); color: var(--read-ink); font: 13px/1.6 var(--vscode-font-family, system-ui); }
button { font: inherit; color: inherit; cursor: pointer; border: 1px solid transparent; border-radius: 0; background: transparent; padding: 5px 9px; transition: background 120ms, transform 120ms, box-shadow 120ms; }
button:hover:not(:disabled) { background: var(--read-hover); }
button:focus-visible, summary:focus-visible { outline: 2px solid var(--read-ink); outline-offset: 3px; }
button:disabled { opacity: .45; cursor: default; }
`;
const LOGO = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" shape-rendering="crispEdges"><path fill="#888" d="M3 8h9V5h4V3h5v2h3v8h-3v3h3v3h3v3h-5v-2h-4v3h3v4h4v3h-8v-5h-3v5H7v-3h4v-5H8v-4H5v-3h7v-2H6v-2H3z"/><path fill="#fafafa" d="M16 5h4v4h-4zM12 16h9v3h-9z"/><path fill="#161616" d="M17 6h3v1h-3zM2 17h27v2H2z"/></svg>');

module.exports = { BASE_STYLES, LOGO };
