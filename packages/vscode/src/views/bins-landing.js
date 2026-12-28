'use strict';
// What stands between a feature and the project, in plain words, for bins-worktrees.js: how much it touches
// (Risk), what each reason means and what to do about it, and which feature could land first (Landing order).
// Every word is worked out from what is known already: what git and the code say of two features (core's
// answers), a failed test run in the agents' own logs, and which area of the project the changed files are in.
// Nothing is guessed: while something is not read yet it says so, and a feature is never called ready before it
// was compared with the others. No file is ever named: only its area is. Nothing here lands anything.
//
// One feature is told of as { name, label, agent, state, tests, files, loaded, checking, troubles, base, parts,
// assumed }. troubles: [{ kind: 'bad' | 'clash' | 'open', other, label, means }]; base: the branch git cannot
// join it with, and baseMeans why; means: what was said of the two already, in a sentence; checking: it is not
// compared with every other one yet; assumed: how many things its agent decided by itself.

function createBinsLanding({ agentIcon, h, join, plural }) {
  // --- the area of a changed file ---------------------------------------------------------------------
  // Words of a path: folders, and the parts of a name (userAuth.ts is "user", "auth", "ts").
  const wordsOf = file => String(file).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  // Tests, notes and lists of packages change nothing the project does.
  const aside = (file, words) => words.some(word => ['test', 'tests', 'spec', 'specs', 'fixtures', 'lock', 'lockfile'].includes(word)) || /\.(md|mdx|txt|snap|svg|png|jpe?g|gif|webp)$|(^|\/)(package-lock\.json|LICENSE|CHANGELOG)/i.test(file);
  const has = (...names) => words => names.some(name => words.includes(name));
  const RISKY = [
    ['Payments & billing', has('payment', 'payments', 'billing', 'invoice', 'invoices', 'stripe', 'paypal', 'payout', 'payouts', 'refund', 'refunds')],
    ['Sign-in & security', has('auth', 'authentication', 'authorization', 'oauth', 'oauth2', 'login', 'signin', 'password', 'passwords', 'credential', 'credentials', 'permission', 'permissions', 'secret', 'secrets', 'jwt', 'security')],
    ['Database', (words, file) => /\.(sql|prisma)$/i.test(file) || has('migration', 'migrations', 'alembic')(words) || (words.includes('schema') && has('db', 'database', 'drizzle', 'models')(words)), true],
    ['Release & deploy', (words, file) => /(^|\/)(\.github\/workflows\/|Dockerfile|docker-compose|\.env)|\.tf$|(^|\/)(wrangler|fly|vercel|netlify)\.(toml|json|jsonc)$/i.test(file) || has('deploy', 'deployment', 'deployments', 'terraform', 'kubernetes', 'k8s', 'helm')(words), true],
  ];
  const SHARED = [['Shared API', (words, file) => /\.(proto|graphql)$/i.test(file) || has('api', 'openapi', 'graphql', 'routes')(words)], ['Shared state', has('store', 'stores', 'redux', 'reducer', 'reducers')]];
  const PLAIN = [['UI & styling', (words, file) => /\.(css|scss|less|html|jsx|tsx|vue|svelte)$/i.test(file) || has('ui', 'views', 'components', 'styles')(words)]];
  function areasOf(files = []) {
    const real = files.map(file => ({ file, words: wordsOf(file) })).filter(({ file, words }) => !aside(file, words));
    const found = list => list.filter(([, fits]) => real.some(({ file, words }) => fits(words, file)));
    const risky = found(RISKY);
    return { risky: risky.map(([name]) => name), undo: risky.some(([, , hard]) => hard), shared: found(SHARED).map(([name]) => name), plain: found(PLAIN).map(([name]) => name), real: real.length };
  }

  // --- the last test run --------------------------------------------------------------------------------
  // Only what is on record: with no run at all, nothing is said.
  const failedOf = ({ state, tests }) => (tests ? tests.state : state) === 'failed';
  const failedWords = ({ tests }) => (tests?.failed ? (tests.passed ? tests.failed + ' of ' : '') + plural(tests.failed + (tests.passed || 0), 'test') + ' did not pass.' : 'Something its tests check does not work as expected.') + (tests?.stale ? ' It was changed after that.' : '');

  // --- how much it touches ----------------------------------------------------------------------------------
  const SAY = { bad: 'Wrong result with ', clash: 'Git clash with ', open: 'Meets ' };
  // One sentence for each kind, however many it is with.
  const say = (troubles, kind) => { const own = troubles.filter(trouble => trouble.kind === kind), names = own.map(trouble => trouble.label); return names.length ? [{ words: SAY[kind] + (names.length > 3 ? names.slice(0, 2).join(', ') + ' and ' + (names.length - 2) + ' others' : join(names)), others: own.map(trouble => trouble.other) }] : []; };
  // What a change in each area can do, what to do next, and what an agent is asked to check there.
  const CARE = {
    'Payments & billing': ['A mistake here can charge people the wrong amount.', 'try a payment, one that is refused and a refund before merging.', 'Try a payment, one that is refused and a refund. Check that each amount is right and that nobody is charged twice.'],
    'Sign-in & security': ['A mistake here can lock people out, or let the wrong people in.', 'before merging, check who can get in and what each of them can see.', 'Check who can sign in, who cannot, and that nobody sees what is not theirs. Check that no password or key is written in the code.'],
    Database: ['This changes how data is kept. Once it has run on real data it can be hard to take back.', 'before merging, make sure there is a backup and a way to undo it.', 'Check what happens to the data that is there already, and that nothing is lost. Tell me how to undo it.'],
    'Release & deploy': ['This changes how the project reaches the people who use it. A mistake can stop a release or take it down.', 'know how to go back to the version before.', 'Check that the project still builds and can be released, and that no setting is missing. Tell me how to go back to the version before.'],
  };
  const LOWER = name => name[0].toLowerCase() + name.slice(1);
  const NO_JOIN = 'Git can’t merge the two by itself.';
  // Each reason: what is so (words), what it means, what to do next, and what an agent is asked to do about it;
  // fix: something is wrong now, not only to be checked.
  function riskOf(one) {
    const { label, troubles = [], base, baseMeans, parts = 0, loaded, checking, files } = one, areas = areasOf(files);
    const of = (kind, more) => say(troubles, kind).map(({ words }) => { const own = troubles.filter(trouble => trouble.kind === kind); return { words, ...more(own, join(own.map(trouble => trouble.label)), own.length === 1 ? own[0].means : '') }; });
    const high = [
      ...of('clash', (own, them, means) => ({ fix: true, means: means || (own.length > 1 ? 'Git can’t merge it with any of these by itself.' : NO_JOIN), 
        ask: 'Look at what ' + label + ' and ' + them + ' changed in the same place, and plan how they go together with nothing lost. Tell me the plan before you change anything outside ' + label + '.' })),
      ...(base ? [{ words: 'Git clash with ' + base, fix: true, means: baseMeans || NO_JOIN, next: 'the two have to be put together before it can be joined.',
        ask: 'Bring the newest ' + base + ' into ' + label + ' and put the two together, so that what each of them does still works. If they want opposite things, ask me which to keep.' }] : []),
      ...of('bad', (own, them, means) => ({ fix: true, means: means || 'Each works alone, and together they give a wrong result.',
        ask: 'Find out why ' + label + ' comes out wrong together with ' + them + ', and make ' + label + ' fit. If the other side has to change, tell me instead of changing it.' })),
      ...(failedOf(one) ? [{ words: 'Its last test run failed', fix: true, means: failedWords(one), next: 'find out why before it is joined.',
        ask: 'Find out why the tests fail and fix what is wrong, not the tests. Then run them again and tell me what passed.' }] : []),
      ...areas.risky.map(name => ({ words: 'Changes ' + (name === 'Database' ? 'the ' : '') + LOWER(name), means: CARE[name][0], next: CARE[name][1], ask: CARE[name][2] })),
    ];
    const medium = [
      ...of('open', (own, them, means) => ({ means: means || 'Both work on the same thing, and Yamori can’t tell whether they fit.', ask: 'Check that ' + label + ' still works together with ' + them + ', and tell me if anything comes out wrong.' })),
      ...(parts > 2 ? [{ words: 'Changes ' + parts + ' parts', means: 'The more it touches, the easier it is to miss something.', ask: 'Go through each part ' + label + ' changes and check that what worked before still works.' }] : []),
      ...areas.shared.map(name => ({ words: name === 'Shared API' ? 'Changes a shared API' : 'Changes shared state', means: 'Other parts rely on this, also ones that are not changed here.', next: 'check that what uses it still works before merging.', ask: 'Find everything that uses the ' + LOWER(name).replace('api', 'API') + ' ' + label + ' changes, and check that it still works.' })),
    ];
    // What is known to be serious is said at once; that something is small only when all of it was read.
    const unread = !loaded ? 'Still reading what it changes' : checking ? 'Still comparing it with the other features' : !parts && areas.real ? 'The map does not show what it changes yet' : '';
    const level = high.length ? 'high' : unread ? 'unknown' : medium.length ? 'medium' : 'low';
    return { level, why: { high, medium, unknown: [{ words: unread }], low: [{ words: 'Self-contained code change' }] }[level] };
  }
  // The message that hands it to an agent: every reason, what is asked about each, and how far it may go.
  function riskNote(one) {
    const why = riskOf(one).why.filter(reason => reason.ask), fix = why.some(reason => reason.fix);
    if (!why.length) return undefined;
    return { fix, note: (fix ? 'Please sort this out before ' : 'Please check this before ') + one.label + ' is merged.\n\n'
      + why.map(({ words, means, ask }) => '- ' + words + '. ' + means + '\n  ' + ask).join('\n')
      + '\n\n' + (fix ? 'Work only in ' + one.label + ', and run its tests when you are done.' : 'Only look: do not change anything until I agree.') + ' Do not merge or push. Then tell me in ordinary words what you ' + (fix ? 'did' : 'checked') + ', and what I need to decide.' };
  }
  // The reasons themselves, a line or two each: what is so, and what to look at. What is between it and another
  // feature, and how much it touches, are said elsewhere (bins-worktrees.js). `told`: the clash with its base is one of those.
  function checks(one, told) {
    const why = riskOf({ ...one, troubles: [], checking: false, ...(told ? { base: undefined } : {}) }).why.filter(({ next }) => next);
    return why.length ? [h('ul', { class: 'bn-wt-checks' }, why.map(({ words, means, next }) => h('li', {}, h('p', {}, words + '. ' + means), h('p', { class: 'bn-wt-quiet' }, next[0].toUpperCase() + next.slice(1)))))] : [];
  }

  // --- which could land first ---------------------------------------------------------------------------------
  const GROUPS = { ready: 'Ready to land', check: 'Still checking', review: 'Needs a decision', blocked: 'Blocked' };
  const SHORT = { ready: 'ready', check: 'checking', review: 'review', blocked: 'blocked' };
  function placeOf(one) {
    const { troubles = [], base, state, assumed = 0 } = one;
    // A test that fails while its agent is at it is part of the work.
    const failed = state === 'failed' || (state !== 'working' && failedOf(one));
    const stops = [...say(troubles, 'clash'), ...(base ? [{ words: 'Git clash with ' + base }] : []), ...(failed ? [{ words: 'Tests failed' }] : [])];
    if (stops.length) return { group: 'blocked', reasons: stops };
    const asks = [...say(troubles, 'bad'), ...say(troubles, 'open')];
    if (state === 'waiting') asks.push({ words: 'Waiting for you' });
    if (state === 'working') asks.push({ words: 'Still working' });
    if (assumed) asks.push({ words: 'Its agent decided ' + (assumed === 1 ? 'something' : assumed + ' things') + ' on its own' });
    if (asks.length) return { group: 'review', reasons: asks };
    return one.checking ? { group: 'check', reasons: [{ words: 'Not compared with every other feature yet' }] } : { group: 'ready', reasons: [{ words: 'No clashes or open meetings' }] };
  }
  // The same answer for the same facts: by group, then how many it clashes or meets with, then by name.
  function orderOf(list) {
    const names = Object.keys(GROUPS), count = one => (one.troubles?.length || 0) + (one.base ? 1 : 0);
    const rows = list.map(one => ({ one, ...placeOf(one) })).sort((a, b) => names.indexOf(a.group) - names.indexOf(b.group) || count(a.one) - count(b.one) || a.one.label.localeCompare(b.one.label));
    return rows.map((row, at) => {
      // Of those it clashes with, the one that comes first in this order.
      const [first, ...rest] = row.reasons, other = row.group === 'blocked' && rows.slice(0, at).find(one => first.others?.includes(one.one.name));
      return { ...row, at: at + 1, why: [first.words + (other ? ' — land ' + other.one.label + ' first' : ''), ...rest.slice(0, 1).map(reason => reason.words)].join(' · ') };
    });
  }
  // On the line above the map: how many are in each group, only those there are.
  function counts(list) {
    const rows = orderOf(list);
    return Object.keys(GROUPS).map(group => ({ group, count: rows.filter(row => row.group === group).length })).filter(one => one.count).map(({ group, count }) => ({ group, count, words: count + ' ' + SHORT[group] }));
  }
  const dots = list => h('span', { class: 'bn-wt-counts' }, counts(list).map(({ group, count, words }) => h('span', { class: 'bn-wt-count ' + group }, String(count), h('span', { class: 'word' }, ' ' + words.split(' ')[1]))));
  // `ask`: what sends one of them to an agent; undefined for what needs nothing said.
  function orderPart(list, ask) {
    const rows = orderOf(list);
    return [h('div', { class: 'bn-wt-orderhead' }, h('h3', { id: 'bn-wt-order-title', tabindex: '-1' }, 'Landing order'), h('button', { type: 'button', class: 'bn-btn sm bn-close', data: { bins: 'worktreeOrder' }, 'aria-label': 'Close the landing order' }, '×')),
      ...Object.entries(GROUPS).flatMap(([group, title]) => {
        const own = rows.filter(row => row.group === group);
        return own.length ? [h('section', { class: 'bn-wt-group ' + group, 'aria-label': title }, h('h4', {}, title),
          h('ol', { start: String(own[0].at) }, own.map(row => h('li', {},
            h('button', { type: 'button', class: 'bn-wt-landing', data: { bins: 'worktreeLanding', name: row.one.name }, title: 'Show ' + row.one.label + ' on the map' },
              h('span', { class: 'n' }, String(row.at)), agentIcon(row.one.agent), h('span', { class: 'what' }, h('b', {}, row.one.label), h('span', { class: 'why' }, row.why))),
            group === 'blocked' || group === 'review' ? ask(row.one) : undefined))))] : [];
      }),
      h('p', { class: 'bn-wt-quiet' }, 'Order is a suggestion based on current clashes and checks.')];
  }
  return { areasOf, checks, counts, dots, failedOf, orderOf, orderPart, riskNote, riskOf };
}

const BINS_LANDING_STYLE = `
/* What to look at before a feature is joined: plain lines, no box and no level. */
.st-bins .bn-wt-checks { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; overflow-wrap: anywhere; }
/* The button on the line, and the list under it. */
.st-bins .bn-wt-land { all: unset; box-sizing: border-box; flex: none; cursor: pointer; display: flex; align-items: center; gap: 8px; padding: 4px 8px; border-radius: 6px; color: var(--bn-muted); white-space: nowrap; }
.st-bins .bn-wt-land[hidden], .st-bins .bn-wt-order[hidden] { display: none; }
.st-bins button.bn-wt-land:hover:not(:disabled), .st-bins .bn-wt-land[aria-expanded="true"] { background: color-mix(in oklch, var(--bn-ink) 7%, transparent); color: var(--bn-ink); }
.st-bins :is(.bn-wt-land, .bn-wt-landing):focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -2px; }
.st-bins .bn-wt-counts { display: inline-flex; gap: 9px; font-size: 11.5px; font-variant-numeric: tabular-nums; }
.st-bins :is(.bn-wt-count, .bn-wt-group) { --tone: var(--bn-muted); }
.st-bins :is(.bn-wt-count, .bn-wt-group).ready { --tone: var(--br-new-c); }
.st-bins :is(.bn-wt-count, .bn-wt-group).review { --tone: var(--bn-changed); }
.st-bins :is(.bn-wt-count, .bn-wt-group).blocked { --tone: var(--bn-danger); }
.st-bins .bn-wt-count::before, .st-bins .bn-wt-group h4::before { content: ''; display: inline-block; width: 7px; height: 7px; margin-right: 5px; border-radius: 50%; background: var(--tone); }
.st-bins .bn-wt-order { position: absolute; top: calc(100% + 2px); right: 8px; box-sizing: border-box; width: min(420px, calc(100% - 16px)); max-height: 60vh; overflow: auto; overscroll-behavior: contain; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; padding: 10px; border: 1px solid var(--bn-border); border-radius: 8px; background: var(--bn-surface); box-shadow: 0 8px 24px rgba(0, 0, 0, .18); line-height: 1.45; }
.st-bins .bn-wt-order :is(h3, h4, p, ol) { margin: 0; }
.st-bins .bn-wt-orderhead { display: flex; align-items: center; justify-content: space-between; }
.st-bins .bn-wt-orderhead h3 { padding-left: 6px; font-size: 13.5px; outline: none; }
.st-bins .bn-wt-group h4 { padding: 0 6px 3px; font-size: 12px; font-weight: 600; color: var(--bn-muted); }
.st-bins .bn-wt-group ol { list-style: none; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; }
.st-bins .bn-wt-landing { all: unset; box-sizing: border-box; cursor: pointer; width: 100%; display: flex; align-items: flex-start; gap: 8px; padding: 6px; border-radius: 6px; }
.st-bins button.bn-wt-landing:hover:not(:disabled) { background: color-mix(in oklch, var(--bn-ink) 7%, transparent); }
.st-bins .bn-wt-landing .n { flex: none; min-width: 18px; border-radius: 9px; text-align: center; font-size: 11px; line-height: 18px; font-weight: 600; background: color-mix(in srgb, var(--bn-ink) 9%, transparent); color: var(--bn-ink); font-variant-numeric: tabular-nums; }
.st-bins .bn-wt-landing .bn-av-icon { flex: none; width: 14px; height: 14px; margin-top: 2px; }
.st-bins .bn-wt-landing .what { min-width: 0; display: grid; overflow-wrap: anywhere; }
.st-bins .bn-wt-landing b { font-weight: 600; color: var(--bn-ink); }
.st-bins .bn-wt-landing .why { font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-wt-group .bn-wt-send { margin: 0 6px 6px 54px; }
.st-bins .bn-wt-group .bn-wt-send.open { margin-left: 6px; }
.st-bins .bn-wt-order > .bn-wt-quiet { padding: 0 6px; font-size: 11.5px; }
@container (max-width: 900px) { .st-bins .bn-wt-count .word { display: none; } }
`;

module.exports = { createBinsLanding, BINS_LANDING_STYLE };
