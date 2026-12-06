// In VS Code the map lives inside the project panel's page (guide.js), whose own CSS once
// styled every <aside>, <header> and <h2> on the page: the map's suggestion card stretched
// to the map's full height, and its panels' headings got the panel's underline. The
// standalone page (stagesHTML, the browser map) has none of that. Element-wide rules the
// panel adds must stay out of #stages-view.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mapHTML } = require('../src/views/guide');
const { stagesHTML } = require('../src/views/stages');

const cssOf = (html) =>
  [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
    .map((match) => match[1])
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');

// Selectors that reach elements by type alone: no class or id anywhere in them.
function elementWide(css) {
  const found = new Set();
  const parts = css.split(/([{}])/);
  for (let i = 0; i < parts.length - 1; i++) {
    if (parts[i + 1] !== '{') continue;
    const prelude = parts[i].trim();
    if (!prelude || prelude.startsWith('@')) continue;
    for (const selector of prelude.split(',').map((item) => item.trim())) {
      if (!selector || /^(from|to|\d)/.test(selector) || /[.#]/.test(selector)) continue;
      if (/^(:root|html|body|\*)$/.test(selector)) continue;
      found.add(selector);
    }
  }
  return found;
}

test("the project panel's own element rules stay out of the map", () => {
  const standalone = elementWide(cssOf(stagesHTML()));
  const added = [...elementWide(cssOf(mapHTML('auto')))].filter((selector) => !standalone.has(selector));
  // Rules that leave the map as it is: hidden asides are hidden there too, reduced motion
  // stops animation everywhere, the page's own header is a child of <body>, <body> itself
  // only gets the Plan tab's colour variables, and keyboard focus rings only show on focus.
  const harmless = ['aside[hidden]', '*::before', '*::after', 'body[data-chat-focused="true"] > header'];
  const keep = (selector) => harmless.includes(selector) || /^body\[[^\s>+~]*\]$/.test(selector) || /^\w+:focus-visible$/.test(selector);
  assert.deepEqual(
    added.filter((selector) => !keep(selector)),
    [],
    'guard it with :where(:not(#stages-view *))',
  );
  assert.match(cssOf(mapHTML('auto')), /aside:where\(:not\(#stages-view \*\)\) \{[^}]*height: 100%/);
});
