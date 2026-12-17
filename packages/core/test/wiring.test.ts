// biome-ignore-all lint/suspicious/noExplicitAny: graph records and fixture shapes.
// Cross-program wiring without a model (stages/wiring.ts): what each part offers and where
// other parts use it, by name, in several languages and frameworks, with the assets they
// share. The fixtures are small projects of different shapes; nothing here names a real one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import project from '../src/project/graph.cjs';
import { listProjectFiles } from '../src/stages/datafiles.ts';
import { computeWiring, configScalars, literalValue, type Part, type Wiring, wiringKey } from '../src/stages/wiring.ts';

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'wiring');
const indexer = new project.Indexer();

async function wire(name: string, parts: Part[]): Promise<{ wiring: Wiring; root: string; cleanup: () => void }> {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-wiring-')));
  const root = path.join(temp, name);
  fs.cpSync(path.join(FIXTURES, name), root, { recursive: true });
  const graph = await project.scanFolder(root, undefined, indexer);
  const wiring = await computeWiring({
    root,
    graph,
    parts,
    indexer,
    listFiles: () => listProjectFiles(root, { skip: ['node_modules', '.git'] }),
  });
  return { wiring, root, cleanup: () => fs.rmSync(temp, { recursive: true, force: true }) };
}
const pair = (wiring: Wiring, from: string, to: string) =>
  wiring.partLinks.find((link) => link.from === from && link.to === to);
const linksBetween = (wiring: Wiring, from: string, to: string) =>
  wiring.links.filter((link) => link.from.part === from && (link.to.part === to || link.candidates?.includes(to)));

test('literals read the same in every language, with interpolations as *', () => {
  assert.equal(literalValue('"plain"'), 'plain');
  assert.equal(literalValue('f"{base}/api/{x}"'), '*/api/*');
  assert.equal(literalValue('`${base}/api/build`'), '*/api/build');
  assert.equal(literalValue("r'C:\\\\x'"), 'C:\\\\x');
  assert.equal(literalValue('"""doc"""'), 'doc');
  assert.equal(literalValue('r#"raw"#'), 'raw');
});

test('config files give every value with the block it sits in', () => {
  const yaml = configScalars('a.yaml', 'servers:\n  py:\n    command: uv\n    args: [--directory, tools_py]\n');
  assert.deepEqual(
    yaml.filter((item) => item.value === 'tools_py').map((item) => item.path),
    [['servers', 'py', 'args']],
  );
  const toml = configScalars('pyproject.toml', '[project.scripts]\ntool = "src.cli:main"\n');
  assert.deepEqual(
    toml.map((item) => [item.value, item.path.join('.')]),
    [
      ['tool', 'project.scripts'],
      ['src.cli:main', 'project.scripts.tool'],
    ],
  );
  const json = configScalars('a.json', '{"stages": {"draw": {"tool": "render_image"}}}');
  assert.ok(json.some((item) => item.value === 'render_image' && item.path.join('.') === 'stages.draw.tool'));
});

test('a Python and TypeScript monorepo: tools, commands, routes and shared files, by name', async () => {
  const parts = [
    { id: 'runner', folder: 'runner' },
    { id: 'py', folder: 'tools_py' },
    { id: 'ts', folder: 'tools_ts' },
    { id: 'web', folder: 'web' },
  ];
  const { wiring, cleanup } = await wire('polyglot', parts);
  try {
    // What each part offers, found by the rule table.
    const offered = (kind: string) =>
      wiring.offers
        .filter((offer) => offer.kind === kind)
        .map((offer) => `${offer.site.part}:${offer.name}`)
        .sort();
    assert.deepEqual(offered('tool'), ['py:apply_feedback', 'py:summarize', 'ts:apply_feedback', 'ts:render_image']);
    assert.ok(offered('route').includes('py:/api/items/{item_id}'), 'a FastAPI route with extra arguments');
    assert.ok(offered('route').includes('ts:/api/build'), 'a switch label that is a route');
    assert.ok(offered('command').includes('py:approve'), 'a typer subcommand');
    assert.ok(offered('entry').includes('py:pywork'), 'a pyproject script');
    assert.ok(offered('script').includes('ts:cli'), 'a package.json script');

    // The runner calls a Python tool by name, and runs both programs' command lines.
    const runnerPy = linksBetween(wiring, 'runner', 'py');
    assert.ok(
      runnerPy.some((link) => link.kind === 'tool' && link.name === 'summarize' && link.confidence === 'exact'),
    );
    assert.ok(runnerPy.some((link) => link.kind === 'command' && link.name === 'pywork'));
    assert.ok(
      runnerPy.some((link) => link.kind === 'command' && link.name === 'approve' && link.to.symbol === 'approve'),
      'the subcommand after its program',
    );
    assert.ok(
      linksBetween(wiring, 'runner', 'ts').some((link) => link.kind === 'command' && link.name === 'cli'),
      'npm --prefix <dir> run cli',
    );

    // Config: a tool both servers offer resolves to the one the block's server points at.
    const fix = wiring.links.find(
      (link) => link.name === 'apply_feedback' && link.from.file === 'runner/pipeline.yaml',
    );
    assert.equal(fix?.to.part, 'py');
    assert.equal(fix?.confidence, 'exact');
    assert.ok(
      wiring.links.some(
        (link) => link.name === 'render_image' && link.from.file === 'runner/pipeline.yaml' && link.to.part === 'ts',
      ),
    );

    // A dict of labels names tools but calls nothing.
    const labelLine = 8;
    assert.ok(
      !wiring.links.some((link) => link.from.file === 'runner/run.py' && link.from.line === labelLine),
      'labels are not calls',
    );

    // The web client asks both servers for routes; another company's API is not ours.
    assert.ok(
      linksBetween(wiring, 'web', 'py').some((link) => link.kind === 'route'),
      '`${base}/api/items/${id}`',
    );
    assert.ok(
      linksBetween(wiring, 'web', 'ts').some((link) => link.kind === 'route' && link.name === 'POST /api/build'),
    );
    assert.ok(
      !wiring.links.some((link) => link.from.file === 'web/src/api.ts' && link.from.line === 10),
      'https://api.example.com is outside the project',
    );

    // Assets: a shared style guide, a prompt kept as code, and a file handed over.
    const guide = wiring.assets.find((asset) => asset.path === 'assets/style/guide.md');
    assert.deepEqual(
      [...new Set([...(guide?.users || []), ...(guide?.readers || [])].map((site) => site.part))].sort(),
      ['py', 'ts'],
    );
    assert.equal(wiring.assets.find((asset) => asset.path === 'tools_ts/src/prompts.ts')?.kind, 'prompt');
    // Named in a module-level constant: read where that constant is used.
    const tone = wiring.assets.find((asset) => asset.path === 'assets/style/tone.md');
    assert.ok(
      tone?.users.some((site) => site.file === 'tools_ts/src/server.ts' && site.symbol === 'rules'),
      JSON.stringify(tone?.users),
    );
    const outline = wiring.assets.find((asset) => asset.pattern === 'outline.md');
    assert.ok(
      outline?.writers.some((site) => site.part === 'py') && outline.readers.some((site) => site.part === 'ts'),
    );
    assert.ok(
      wiring.links.some(
        (link) =>
          link.kind === 'file' && link.name === 'outline.md' && link.from.part === 'py' && link.to.part === 'ts',
      ),
    );

    // One line per pair of parts, labelled from what passes along it.
    assert.match(pair(wiring, 'runner', 'py')?.label || '', /^calls tool summarize/);
    assert.ok(pair(wiring, 'web', 'ts'));
    assert.ok(!pair(wiring, 'py', 'runner'), 'nothing flows back');
  } finally {
    cleanup();
  }
});

test('Go, Java and Rust services, a shell script and class route prefixes', async () => {
  const parts = [
    { id: 'svc', folder: 'svc' },
    { id: 'ops', folder: 'ops' },
    { id: 'billing', folder: 'billing' },
    { id: 'jobs', folder: 'jobs' },
  ];
  const { wiring, cleanup } = await wire('services', parts);
  try {
    const routes = wiring.offers
      .filter((offer) => offer.kind === 'route')
      .map((offer) => `${offer.site.part}:${offer.name}`);
    assert.ok(routes.includes('svc:/healthz') && routes.includes('svc:/v1/users/{id}'), 'net/http and a router');
    assert.ok(
      routes.includes('billing:/billing/invoices/{id}'),
      'the class @RequestMapping prefix joins the method route',
    );
    assert.ok(routes.includes('jobs:/jobs'), 'a Rust attribute route');
    assert.ok(
      wiring.offers.some((offer) => offer.kind === 'entry' && offer.name === 'svc' && offer.site.part === 'svc'),
      'cmd/svc/main.go',
    );

    assert.ok(
      linksBetween(wiring, 'ops', 'svc').some((link) => link.kind === 'route'),
      'http://localhost:8080/v1/users/{uid}',
    );
    assert.ok(linksBetween(wiring, 'ops', 'billing').some((link) => link.kind === 'route'));
    assert.ok(
      linksBetween(wiring, 'ops', 'svc').some((link) => link.kind === 'command' && link.from.file === 'ops/deploy.sh'),
      'svc serve in a script',
    );
    assert.ok(
      linksBetween(wiring, 'jobs', 'svc').some((link) => link.kind === 'command'),
      'Command::new("svc")',
    );
  } finally {
    cleanup();
  }
});

test('everyday words link nothing between parts', async () => {
  const { wiring, cleanup } = await wire('quiet', [
    { id: 'a', folder: 'a' },
    { id: 'b', folder: 'b' },
  ]);
  try {
    assert.deepEqual(wiring.partLinks, []);
    assert.equal(
      wiring.offers.filter((offer) => offer.kind === 'route' && offer.name === '/').length,
      1,
      'a root route is offered',
    );
    assert.deepEqual(
      wiring.links.filter((link) => link.kind !== 'import'),
      [],
      '"/", "main", "run" and "test" are not calls',
    );
  } finally {
    cleanup();
  }
});

test('the wiring key changes with a config file and stays put otherwise', async () => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-wiring-key-')));
  const root = path.join(temp, 'polyglot');
  fs.cpSync(path.join(FIXTURES, 'polyglot'), root, { recursive: true });
  try {
    const graph = await project.scanFolder(root, undefined, indexer);
    const parts = [{ id: 'runner', folder: 'runner' }];
    const listFiles = () => listProjectFiles(root, { skip: ['.git'] });
    const first = wiringKey({ root, graph, parts, listFiles });
    assert.equal(wiringKey({ root, graph, parts, listFiles }), first);
    fs.appendFileSync(path.join(root, 'runner', 'pipeline.yaml'), '  extra:\n    server: pyserver\n');
    assert.notEqual(wiringKey({ root, graph, parts, listFiles }), first);
    assert.notEqual(wiringKey({ root, graph, parts: [...parts, { id: 'web', folder: 'web' }], listFiles }), first);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('where the code asks a model: the helper that sends it, the model setting it reads, its prompt', async () => {
  const { wiring, cleanup } = await wire('polyglot', [
    { id: 'runner', folder: 'runner' },
    { id: 'py', folder: 'tools_py' },
    { id: 'ts', folder: 'tools_ts' },
    { id: 'web', folder: 'web' },
  ]);
  try {
    const at = (symbol: string) => wiring.ai.find((item) => item.site.symbol === symbol);
    // Programs named after a model family are not models.
    assert.ok(
      !wiring.models.some((model) => ['llama-server', 'claude-code'].includes(model.value)),
      JSON.stringify(wiring.models.map((model) => model.value)),
    );
    // A config value is a model setting, with its keys.
    assert.ok(
      wiring.models.some(
        (model) => model.key === 'planner.model' && model.value === 'openai/gpt-5.2' && model.source === 'config',
      ),
    );
    // planPictures reads cfg.planner.model and the planner's prompt, and calls the helper.
    assert.deepEqual(
      [
        at('planPictures')?.calls,
        at('planPictures')?.models.map((model) => model.value),
        at('planPictures')?.prompts,
        at('planPictures')?.output,
      ],
      [['complete'], ['openai/gpt-5.2'], ['tools_ts/src/plan_prompt.ts'], 'text'],
    );
    assert.equal(at('planPictures')?.modelsBy, 'code');
    // drawOne gets its model passed down: from its caller's helper (artModel → cfg.art.model).
    assert.deepEqual(
      [at('drawOne')?.output, at('drawOne')?.models.map((model) => model.value)],
      ['image', ['openai/gpt-image-1']],
    );
    // Listing models is not asking one; the helpers themselves are not call sites.
    assert.ok(
      !wiring.ai.some((item) => ['listModels', 'send', 'complete', 'generateImage'].includes(item.site.symbol || '')),
    );
    // A Python method call to the client (client.chat): the model only by name, so likely.
    assert.deepEqual(
      [at('judge_image')?.models.map((model) => model.value), at('judge_image')?.modelsBy],
      [['anthropic/claude-judge-1'], 'name'],
    );
  } finally {
    cleanup();
  }
});
