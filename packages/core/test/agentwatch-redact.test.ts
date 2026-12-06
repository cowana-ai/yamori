// Redaction: every secret pattern the spec names is seeded and hidden; ordinary code,
// hashes and ids stay as they are.
import assert from 'node:assert/strict';
import test from 'node:test';
import { entropy, HIDDEN, looksRandom, redact } from '../src/agentwatch/redact.ts';

// Fake values with the right shape (never real credentials).
const SEEDED: [string, string][] = [
  ['aws key id', 'aws_access_key_id AKIAABCDEFGHIJKLMNOP here'],
  ['openai key', 'key sk-proj-AbCdEfGhIjKlMnOpQrStUv123456'],
  ['anthropic key', 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv123456'],
  ['github token', 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'],
  ['github pat', 'github_pat_11ABCDEFG0123456789_abcdefghijklmnop'],
  ['slack token', 'xoxb-1234567890-abcdefghij'],
  ['google key', 'AIzaSyA1234567890abcdefghijklmnopqrstuv'],
  ['jwt', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'],
  ['private key', '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----'],
  ['bearer', 'curl -H "Authorization: Bearer abc.def.ghi" https://example.test'],
  ['env secret', 'export STRIPE_SECRET=live_value_123'],
  ['env password', 'DB_PASSWORD=hunter22 npm start'],
  ['quoted token', "const token = 'tok_live_abcdef'"],
  ['json api key', '{"api_key": "abcd1234efgh"}'],
  ['url credentials', 'git clone https://bob:s3cret@example.test/repo.git'],
  ['high entropy', 'value Zq8Lx2Vb9Nw4Rt7Ky1Pm5Hd3Gf6Js0Ac'],
];

test('redact: each seeded secret is hidden and counted, in a claim, a diff and a command', () => {
  for (const [name, text] of SEEDED) {
    for (const wrap of [
      (t: string) => `All tests pass. ${t}`,
      (t: string) => `+${t}`,
      (t: string) => `echo ${t} && npm test`,
    ]) {
      const input = wrap(text);
      const out = redact(input);
      assert.ok(out.count >= 1, `${name}: counted in ${JSON.stringify(input)}`);
      assert.ok(out.text.includes(HIDDEN), `${name}: hidden in ${JSON.stringify(out.text)}`);
    }
  }
  assert.equal(redact('export STRIPE_SECRET=live_value_123').text, `export STRIPE_SECRET=${HIDDEN}`);
  assert.equal(
    redact('git clone https://bob:s3cret@example.test/repo.git').text,
    `git clone https://${HIDDEN}@example.test/repo.git`,
  );
  assert.ok(
    !redact('-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----').text.includes('MIIE'),
  );
});

test('redact: code, hashes, ids and paths without secrets stay as they are', () => {
  const plain = [
    'const token = getToken(request);',
    'if (password.length < 8) throw new Error("short");',
    'git checkout 647bc12325ab1513bd965c824a47a20b006773f8',
    'session ab4a9c4a-353b-4dc2-be0e-0dc817716ab0',
    'call_a9c2fbe963be44fa9a594bc9be7bdbdf',
    'test_weighted_refund_with_partial_discount_applied_twice',
    'packages/core/src/agentwatch/parsers/claude.ts',
    'TOKEN=$GITHUB_TOKEN npm run release',
    'https://github.com/cowana-ai/yamori',
  ];
  for (const text of plain) assert.deepEqual(redact(text), { text, count: 0 }, text);
});

test('redact: the repo and home folders become short forms, longest first, and are counted', () => {
  const out = redact('/Users/sam/code/app/src/a.ts and /Users/sam/.ssh and /Users/sammy/x', {
    paths: [
      ['/Users/sam', '~'],
      ['/Users/sam/code/app', '.'],
    ],
  });
  assert.equal(out.text, './src/a.ts and ~/.ssh and /Users/sammy/x');
  assert.equal(out.count, 2);
});

test('entropy and looksRandom', () => {
  assert.equal(entropy('aaaa'), 0);
  assert.equal(entropy('abcd'), 2);
  assert.equal(looksRandom('Zq8Lx2Vb9Nw4Rt7Ky1Pm5Hd3Gf6Js0Ac'), true);
  assert.equal(looksRandom('0123456789abcdef0123456789abcdef'), false);
  assert.equal(looksRandom('short1A'), false);
});
