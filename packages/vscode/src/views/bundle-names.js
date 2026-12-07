'use strict';
// Webview pages are written partly from functions' own source (Function.prototype.toString):
// `const stepSearch = ${stepSearch.toString()};` binds a helper by its name, and the functions
// written into the page call it by that name. In dist/ esbuild renames a module-level name that
// another bundled module also declares (stepSearch → stepSearch2), so those functions' source
// calls the new name, which the page never binds: in VS Code the map stopped at "Scanning
// project…" on "stepSearch2 is not defined". withBundleNames finds such names in a page's
// scripts and, before the first script runs, binds each to the page's top-level name it came
// from. A name that is really a local (a parameter, `node2`) only gets a global it never reads.

const DECLARED_AT_TOP = /^(?:const|let|var|class|(?:async\s+)?function\*?)\s+([A-Za-z_$][\w$]*)/gm;
// Names the page declares itself. A named function expression (`= function planFileHeight2(`)
// binds its name only inside its own body, so it does not count.
const DECLARED = /\b(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)|(?<![=(,:?&|]\s*|return\s+|=>\s*)\bfunction\*?\s+([A-Za-z_$][\w$]*)/g;
const NUMBERED = /(?<![\w$.'"])([A-Za-z_$][\w$]*?)(\d+)(?![\w$])/g;

// Map of renamed name → the top-level name it stands for, e.g. stepSearch2 → stepSearch.
function bundleAliases(code) {
  const top = new Set([...code.matchAll(DECLARED_AT_TOP)].map((match) => match[1]));
  const declared = new Set([...code.matchAll(DECLARED)].map((match) => match[1] || match[2]));
  const aliases = new Map();
  for (const [name, base] of code.matchAll(NUMBERED)) if (top.has(base) && !declared.has(name)) aliases.set(name, base);
  return aliases;
}

function withBundleNames(html) {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  if (!scripts.length) return html;
  const aliases = bundleAliases(scripts.map((match) => match[2]).join('\n;\n'));
  if (!aliases.size) return html;
  const [first] = scripts, nonce = /\bnonce="([^"]+)"/.exec(first[1])?.[1];
  const lines = [...aliases].map(([alias, name]) => `Object.defineProperty(globalThis, ${JSON.stringify(alias)}, { configurable: true, get: () => ${name} });`);
  return `${html.slice(0, first.index)}<script${nonce ? ` nonce="${nonce}"` : ''} data-bundle-names>\n${lines.join('\n')}\n</script>\n${html.slice(first.index)}`;
}

module.exports = { bundleAliases, withBundleNames };
