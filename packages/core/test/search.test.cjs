'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { stepSearch } = require('../src/shared/text.ts');
const { budget } = require('./helpers/timing.cjs');

const steps = [
  { stage: 'Set up the month', what: 'Creates the billing folder for the month and writes its terms.', symbol: 'init_month', file: 'billing/tools.py' },
  { stage: 'Propose invoices', what: 'Offers the monthly invoice proposal as a tool.', symbol: 'propose_monthly_invoices', file: 'billing/tools.py' },
  { stage: 'Propose invoices', what: 'Chooses the best discounts for each invoice and keeps the winner.', symbol: 'choose_discounts', file: 'billing/decisions_handler.py' },
  { stage: 'Scrape web pages', what: 'Fetches each link and keeps the readable text.', symbol: 'fetch_links', file: 'billing/scraping_handler.py' },
  { stage: 'Scrape web pages', what: 'Turns one page into plain text.', symbol: 'page_text', file: 'billing/scraping_handler.py' },
  { stage: 'Save chosen invoices', what: 'Writes the invoices file.', symbol: 'save_invoices', file: 'billing/store.py', decisions: [{ text: 'Stops if the month folder is missing' }] }
];
const finder = stepSearch();
const names = (query, items = steps) => finder.rank(items, finder.queryWords(query), step => finder.stepFields(step, step.stage, step.file.split('/').pop())).map(hit => hit.item.symbol);

test('search ranks every step with at least half the words: synonyms, typos, field weights', () => {
  // "scrape page": the scraping_handler steps (their stage, file and words).
  const scrape = names('scrape page');
  assert.deepEqual(scrape.slice(0, 2).sort(), ['fetch_links', 'page_text']);
  // "pick invoice": pick ~ choose.
  assert.ok(names('pick invoice').includes('choose_discounts'), 'synonyms count');
  assert.equal(names('pick discount')[0], 'choose_discounts');
  // One typo.
  assert.equal(names('propse')[0], 'propose_monthly_invoices');
  // A word in the step text outranks the same word only in a file name.
  assert.deepEqual(names('scraping'), ['fetch_links', 'page_text']);
  const weighted = names('folder');
  assert.equal(weighted[0], 'init_month', 'what (3) before a decision text (1)');
  assert.ok(weighted.includes('save_invoices'), 'decisions are searched');
  assert.deepEqual(names('database migration'), []);
  assert.ok(names('invoice').length <= 50);
});

test('search: 600 steps rank in at most 10 ms', () => {
  const many = Array.from({ length: 600 }, (_, index) => ({ ...steps[index % steps.length], symbol: steps[index % steps.length].symbol + index, what: steps[index % steps.length].what + ' Variant ' + index }));
  names('pick invoice', many); // warm the token cache once, as the open map does
  // CPU time of this process, best of five: the cost of ranking, not of waiting while
  // other test files hold the CPU.
  const cpu = run => Math.min(...Array.from({ length: 5 }, () => { const start = process.cpuUsage(); run(); const used = process.cpuUsage(start); return (used.user + used.system) / 1000; }));
  const times = ['pick invoice', 'scrape page', 'propse', 'month folder terms'].map(query => cpu(() => names(query, many)));
  assert.ok(Math.max(...times) <= budget(10), 'ranked in ' + Math.max(...times).toFixed(2) + ' ms');
  const cold = cpu(() => { const fresh = stepSearch(); fresh.rank(many, fresh.queryWords('scrape page'), step => fresh.stepFields(step, step.stage, step.file)); });
  assert.ok(cold <= budget(30), 'even cold (' + cold.toFixed(1) + ' ms)');
});

test('search across parts (map/search) uses the same ranking', () => {
  const { searchPayload } = require('../src/stages/map-api.ts');
  const rows = steps.map((step, index) => ({ ...step, position: index, line_start: index + 1, part: index < 3 ? 'billing' : 'publish', partName: index < 3 ? 'Billing' : 'Publish', stageName: step.stage, stage: 's' + index }));
  const reply = searchPayload(rows, 'scrape page', 7);
  assert.equal(reply.rev, 7);
  assert.deepEqual(reply.hits.slice(0, 2).map(hit => [hit.part, hit.symbol]).sort(), [['publish', 'fetch_links'], ['publish', 'page_text']]);
  assert.deepEqual(Object.keys(reply.hits[0]).sort(), ['file', 'line', 'part', 'partName', 'position', 'stage', 'stageName', 'symbol', 'what']);
});
