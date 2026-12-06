// withBundleNames: a page written from functions' source still runs when the bundle renamed
// a helper those functions call (stepSearch → stepSearch2 in dist/).
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { bundleAliases, withBundleNames } = require('../src/views/bundle-names');

const scriptsOf = (html) => [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].map((match) => ({ attrs: match[1], code: match[2] }));

// Shaped like dist/: the page binds helpers by their source names, and the written functions
// call the bundle's names (a renamed helper, a named function expression, a renamed local).
const PAGE = `<!DOCTYPE html><html><body>
<script nonce="abc">
const stepSearch = function stepSearch() { return { queryWords: q => q.split(' ') }; };
const planFileHeight = function planFileHeight2(rows) { return rows * 2; };
const planCanvasLayout = function planCanvasLayout2(rows) { return planFileHeight2(rows) + 1; };
</script>
<script nonce="abc">
const mountStages = function mountStages(node2) { const finder = stepSearch2(); return [finder.queryWords('a b').length, planCanvasLayout(node2)]; };
var result = mountStages(3);
</script></body></html>`;

test('a page whose functions call names the bundle renamed binds them before its first script', () => {
  assert.deepEqual(
    [...bundleAliases(scriptsOf(PAGE).map((script) => script.code).join('\n'))],
    [
      ['planFileHeight2', 'planFileHeight'],
      ['planCanvasLayout2', 'planCanvasLayout'],
      ['stepSearch2', 'stepSearch'],
    ],
  );
  assert.throws(() => {
    const context = vm.createContext({});
    for (const script of scriptsOf(PAGE)) vm.runInContext(script.code, context);
  }, /stepSearch2 is not defined/, 'without it the page stops on the renamed name');

  const html = withBundleNames(PAGE);
  const scripts = scriptsOf(html);
  assert.equal(scripts.length, 3);
  assert.match(scripts[0].attrs, /nonce="abc"/, "it runs under the page's CSP nonce");
  assert.match(scripts[0].attrs, /data-bundle-names/);
  const context = vm.createContext({});
  for (const script of scripts) vm.runInContext(script.code, context);
  assert.deepEqual([...vm.runInContext('result', context)], [2, 7]);
});

test('a page with no renamed names is left as it is', () => {
  const page = '<script nonce="n">const lineDiff = (a, b) => [a, b];\nconst h2 = 1;\nlineDiff(h2, 2);</script>';
  assert.equal(withBundleNames(page), page);
  assert.equal(withBundleNames('<p>no scripts</p>'), '<p>no scripts</p>');
});
