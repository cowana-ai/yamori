'use strict';
// Loose word search over steps, shared by the stage webview (through stagesClient())
// and the controller (search across every part): lower case, simple endings dropped
// ("selection" finds "selects"), one typo allowed in longer words, and a few plain
// verbs that mean the same thing.

function stepSearch() {
  const stem = word => word.length > 4 ? word.replace(/(ations?|ions?|ings?|ers?|ed|es|s)$/, '') || word : word;
  const queryWords = text => String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 1).map(stem);
  const tokensOf = text => String(text || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stem);
  const SAME = [['select', 'pick', 'choose', 'chosen', 'winner'], ['save', 'write', 'store', 'persist'], ['load', 'read', 'open'], ['fetch', 'download', 'scrape', 'get'], ['delete', 'remove', 'drop'], ['retry', 'again', 'repeat'], ['limit', 'cap', 'max', 'most'], ['error', 'fail', 'exception'], ['rank', 'score', 'sort'], ['check', 'validate', 'verify'], ['ask', 'prompt'], ['search', 'find', 'query']].map(group => group.map(stem));
  function near(a, b) {
    if (a === b || b.startsWith(a) || (a.length >= 4 && a.startsWith(b) && b.length >= 4)) return true;
    if (a.length < 5 || Math.abs(a.length - b.length) > 1) return false;
    let edits = 0, i = 0, j = 0;
    while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++edits > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } }
    return edits + (a.length - i) + (b.length - j) <= 1;
  }
  const close = (word, token) => near(word, token) || SAME.some(group => group.some(other => near(word, other)) && group.some(other => near(other, token)));
  // Items that have the most of the words (at least half), best first.
  function find(items, words, textOf) {
    const scored = items.map((item, order) => {
      const tokens = tokensOf(textOf(item));
      return { item, order, exact: words.filter(word => tokens.some(token => near(word, token))).length, score: words.filter(word => tokens.some(token => close(word, token))).length };
    });
    const best = Math.max(0, ...scored.map(item => item.score));
    if (best < Math.max(1, Math.ceil(words.length / 2))) return [];
    return scored.filter(item => item.score === best).sort((a, b) => b.exact - a.exact || a.order - b.order).map(item => item.item);
  }
  const matches = (text, words) => tokensOf(text).some(token => words.some(word => close(word, token)));

  // Tokens of a field, stemmed and as written ("propose" stays findable by "propse"), cached by text.
  const cache = new Map();
  function fieldTokens(text) {
    text = String(text || '');
    let tokens = cache.get(text);
    if (!tokens) {
      if (cache.size > 20000) cache.clear();
      const raw = text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      tokens = [...new Set([...raw.map(stem), ...raw])];
      cache.set(text, tokens);
    }
    return tokens;
  }
  // Every item with at least half the words, best first: words matched (synonyms count),
  // then words matched as written, then the weight of the field that matched most
  // (fieldsOf(item) → [[text, weight], …]), then reading order. At most `limit`.
  function rank(items, words, fieldsOf, { limit = 50 } = {}) {
    if (!words.length) return [];
    // A word's same-meaning group, worked out once per query.
    const variants = words.map(word => [word, ...SAME.filter(group => group.some(other => near(word, other))).flat()]);
    const need = Math.max(1, Math.ceil(words.length / 2)), out = [];
    items.forEach((item, order) => {
      const fields = fieldsOf(item).map(([text, weight]) => ({ tokens: fieldTokens(text), weight, hits: 0 }));
      let score = 0, exact = 0;
      words.forEach((word, index) => {
        let found = false, plain = false;
        for (const field of fields) {
          const exactHere = field.tokens.some(token => near(word, token));
          const here = exactHere || field.tokens.some(token => variants[index].some(other => near(other, token)));
          if (here) { field.hits++; found = true; }
          if (exactHere) plain = true;
        }
        if (found) score++;
        if (plain) exact++;
      });
      if (score < need) return;
      const best = fields.reduce((top, field) => field.hits > top.hits || (field.hits === top.hits && field.weight > top.weight) ? field : top, { hits: 0, weight: 0 });
      out.push({ item, score, exact, weight: best.weight, order });
    });
    return out.sort((a, b) => b.score - a.score || b.exact - a.exact || b.weight - a.weight || a.order - b.order).slice(0, limit);
  }
  // The fields searched for one step row (map/steps), with their weights.
  const stepFields = (row, stageName, fileName) => [[row.what, 3], [row.symbol, 2], [row.owner, 2], [stageName, 2], [row.kind, 1], [fileName, 1], [(row.decisions || []).map(item => item.text).join(' '), 1], [(row.kinds || []).join(' '), 1]];
  return { queryWords, find, matches, close, tokensOf, rank, stepFields };
}

module.exports = { stepSearch };
