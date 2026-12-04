// The stage screen's own code (views/stages.js), split from the stages and
// map-api tests when those moved to core in C3.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMapClient } = require('../src/views/stages');

test('the stage screen script parses', () => {
  const html = require('../src/views/stages').stagesHTML();
  // KaTeX, then the page script: each one parses.
  const scripts = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  assert.equal(scripts.length, 2);
  for (const script of scripts) assert.doesNotThrow(() => new Function(script));
});

test('the map client drops a reply older than the latest request of its kind, and serves a layer from cache until rev moves', () => {
  const sent = [],
    client = createMapClient((message) => sent.push(message));
  const first = client.ask('stage', { part: 'p', stage: 'a' });
  const second = client.ask('stage', { part: 'p', stage: 'b' });
  assert.equal(client.receive({ type: 'map/stage', req: second, part: 'p', stage: 'b', rev: 4, steps: [] }), true);
  assert.equal(
    client.receive({ type: 'map/stage', req: first, part: 'p', stage: 'a', rev: 4, steps: [] }),
    false,
    'the late reply to the first click is dropped',
  );
  assert.equal(client.data.stage.stage, 'b');
  assert.equal(
    client.receive({ type: 'map/system', req: 0, part: 'p', rev: 4, parts: [], stages: [] }),
    true,
    "the controller's own push (req 0) is shown when nothing newer was asked",
  );
  // Same layer, same revision: no new request.
  const count = sent.length;
  assert.equal(client.ask('stage', { part: 'p', stage: 'b' }, 4), 0);
  assert.equal(sent.length, count);
  assert.equal(client.data.stage.stage, 'b');
  assert.ok(client.ask('stage', { part: 'p', stage: 'b' }, 5) > 0, 'after a write it asks again');
  assert.equal(sent.length, count + 1);
  assert.equal(client.receive({ type: 'map/shell', state: {} }), false);
  assert.equal(client.receive({ type: 'stages' }), false);
});
