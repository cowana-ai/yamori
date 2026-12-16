// biome-ignore-all lint/suspicious/noExplicitAny: fakes for child processes and server replies.
// W1 of the local agent (docs/specs/local-agent): runtime detection, the opt-in model
// download with its checksum, lite mode, and the busy and battery gates.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  availableMemory,
  checkGates,
  darwinAvailable,
  type GateProbe,
  powerGate,
  powerHold,
} from '../src/watch/gates.ts';
import { type CatalogModel, ChecksumError, downloadModel, installedModel, MODELS } from '../src/watch/models.ts';
import { chatFor, fallbackFor } from '../src/watch/queue.ts';
import { detectRuntime, isLoopback, LocalServer } from '../src/watch/runtime.ts';
import { installLlamaServer, runtimeArchive } from '../src/watch/runtime-install.ts';
import { AgentRuntime, watchSettings } from '../src/watch/service.ts';
import { installLocalSetup, localDownloads, planLocalSetup } from '../src/watch/setup.ts';

const tempHome = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-watch-')));
const listAll = (dir: string): string[] =>
  fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String) : [];
const nothingRunning: typeof fetch = async () => {
  throw new TypeError('fetch failed');
};
const probe = (over: Partial<GateProbe> = {}): GateProbe & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    platform: 'linux',
    onAC: async () => {
      calls.push('ac');
      return true;
    },
    cpu: async () => {
      calls.push('cpu');
      return 0.1;
    },
    loadavg: () => [0.5, 0.5, 0.5],
    cores: () => 8,
    freemem: () => 16e9,
    ...over,
  };
};
const spawnSpy = () => {
  const calls: { command: string; args: string[] }[] = [];
  const spawn = (command: string, args: string[]) => {
    calls.push({ command, args });
    return { pid: 1, exitCode: null, kill: () => true, once: () => undefined } as any;
  };
  return { calls, spawn };
};

test('a clean setup is lite: nothing is downloaded, written or started', async () => {
  const home = tempHome();
  try {
    const urls: string[] = [];
    const fetcher: typeof fetch = async (url) => {
      urls.push(String(url));
      throw new TypeError('fetch failed');
    };
    const runtime = await detectRuntime({ home, fetch: fetcher, which: () => undefined });
    assert.equal(runtime.kind, 'lite');
    assert.match(runtime.reason ?? '', /not downloaded/);
    assert.ok(urls.length > 0 && urls.every(isLoopback), 'only this machine is asked');
    assert.deepEqual(listAll(home), [], 'nothing on disk until the user agrees');

    const { calls, spawn } = spawnSpy();
    const gates = probe();
    const agent = new AgentRuntime(watchSettings({ enabled: true }), {
      home,
      fetch: fetcher,
      spawn,
      probe: gates,
      which: () => undefined,
    });
    const got = await agent.acquire();
    assert.equal(got.kind, 'lite');
    assert.equal(calls.length, 0, 'lite never starts a model process');
    assert.deepEqual(gates.calls, [], 'lite does not even measure the machine');
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

const tiny = (bytes: Buffer, sha256 = crypto.createHash('sha256').update(bytes).digest('hex')): CatalogModel => ({
  ...MODELS['qwen3-4b'],
  bytes: bytes.length,
  sha256,
});
const serving =
  (bytes: Buffer): typeof fetch =>
  async () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(bytes.subarray(0, 5));
          c.enqueue(bytes.subarray(5));
          c.close();
        },
      }),
      { status: 200 },
    );

test('the model download needs consent, shows progress and aborts on a bad checksum', async () => {
  const home = tempHome();
  try {
    const bytes = Buffer.from('not really a gguf, but bytes');
    await assert.rejects(
      downloadModel('qwen3-4b', { consent: false, home, fetch: serving(bytes) }),
      /2\.5 GB\) needs your OK/,
    );
    assert.deepEqual(listAll(home), []);

    await assert.rejects(
      downloadModel('qwen3-4b', { consent: true, home, fetch: serving(bytes), catalog: tiny(bytes, 'f'.repeat(64)) }),
      (error: Error) => error instanceof ChecksumError,
    );
    assert.deepEqual(listAll(path.join(home, 'models')), [], 'a bad download leaves nothing');
    assert.equal(installedModel('qwen3-4b', home), undefined);

    const seen: number[] = [];
    const file = await downloadModel('qwen3-4b', {
      consent: true,
      home,
      fetch: serving(bytes),
      catalog: tiny(bytes),
      onProgress: (received) => seen.push(received),
    });
    assert.deepEqual(seen, [5, bytes.length]);
    assert.equal(fs.readFileSync(file, 'utf8'), bytes.toString());
    assert.equal(installedModel('qwen3-4b', home), undefined, 'the real catalog entry wants its own size and sum');
    await assert.rejects(downloadModel('my-model', { consent: true, home }), /not a model Yamori can download/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('a clean install offers the runtime and model, while ready servers need neither', async () => {
  const archive = runtimeArchive('darwin', 'arm64');
  assert.ok(archive);
  const plan = await planLocalSetup({
    model: 'qwen3.5-4b',
    detect: async () => ({ kind: 'lite' }),
    installed: () => undefined,
    find: () => undefined,
    archive: () => archive,
  });
  assert.deepEqual(localDownloads(plan), ['llama.cpp runtime (17 MB)', 'Qwen3.5-4B (Q4_K_M) (3.0 GB)']);
  const installed: string[] = [];
  await installLocalSetup(plan, {
    install: async (asset) => {
      installed.push(asset.label);
    },
    download: async (model, options) => {
      assert.equal(options.consent, true);
      installed.push(model);
      return '/model.gguf';
    },
  });
  assert.deepEqual(installed, ['llama.cpp runtime', 'qwen3.5-4b']);
  const installedModelOnly = await planLocalSetup({
    model: 'qwen3.5-4b',
    detect: async () => ({ kind: 'lite' }),
    installed: () => ({ path: '/model.gguf', memory: 4e9 }),
    find: () => undefined,
    archive: () => archive,
  });
  assert.deepEqual(localDownloads(installedModelOnly), ['llama.cpp runtime (17 MB)']);
  const ready = await planLocalSetup({
    model: 'qwen3.5-4b',
    detect: async () => ({ kind: 'ollama', model: 'qwen3.5:4b' }),
  });
  assert.deepEqual(localDownloads(ready), []);
});

test('the runtime is unpacked only after verification and published as a complete directory', async () => {
  const home = tempHome();
  const archive = runtimeArchive('darwin', 'arm64');
  assert.ok(archive);
  const bytes = Buffer.from('fixture');
  const asset = { ...archive, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  try {
    let extractions = 0;
    const options = {
      home,
      fetch: serving(bytes),
      verify: async () => undefined,
      extract: async (_source: string, destination: string) => {
        extractions++;
        const folder = path.join(destination, asset.archiveRoot);
        fs.mkdirSync(folder);
        fs.writeFileSync(path.join(folder, asset.executable), 'fixture executable');
      },
    };
    await assert.rejects(installLlamaServer({ ...asset, sha256: 'a'.repeat(64) }, options), ChecksumError);
    assert.equal(extractions, 0);
    assert.deepEqual(fs.readdirSync(path.join(home, 'runtime')), []);
    await installLlamaServer(asset, options);
    await installLlamaServer(asset, options);
    assert.equal(extractions, 1);
    assert.equal(
      fs.readFileSync(path.join(home, 'runtime', asset.directory, asset.executable), 'utf8'),
      'fixture executable',
    );
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('stopping a pending runtime start prevents a background process', async () => {
  const { calls, spawn } = spawnSpy();
  const server = new LocalServer(
    { kind: 'bundled', binary: '/opt/bin/llama-server', modelPath: '/models/model.gguf' },
    { port: async () => 8089, spawn },
  );
  const starting = server.ensure();
  server.stop();
  await assert.rejects(starting, /Stopped while starting/);
  assert.deepEqual(calls, []);
});

test('BYO and catalog models are found; llama-server is started with --jinja on loopback', async () => {
  const home = tempHome();
  try {
    fs.mkdirSync(path.join(home, 'models'));
    fs.writeFileSync(path.join(home, 'models', 'my-coder.gguf'), 'x');
    const runtime = await detectRuntime({
      home,
      model: 'my-coder',
      fetch: nothingRunning,
      which: () => '/opt/bin/llama-server',
    });
    assert.equal(runtime.kind, 'bundled');
    assert.equal(runtime.modelPath, path.join(home, 'models', 'my-coder.gguf'));
    assert.equal(installedModel('../etc/passwd', home), undefined, 'a model name is never a path');

    const { calls, spawn } = spawnSpy();
    const health: typeof fetch = async (url) =>
      String(url).endsWith('/health') ? new Response('{}') : nothingRunning(url);
    const agent = new AgentRuntime(watchSettings({ enabled: true, model: 'my-coder' }), {
      home,
      spawn,
      fetch: health,
      probe: probe(),
      which: () => '/opt/bin/llama-server',
    });
    const got = await agent.acquire();
    assert.equal(got.kind, 'model');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.command, '/opt/bin/llama-server');
    assert.ok(calls[0]?.args.includes('--jinja'));
    assert.equal(calls[0]?.args[calls[0].args.indexOf('--host') + 1], '127.0.0.1');
    await agent.acquire();
    assert.equal(calls.length, 1, 'one server, reused');
    agent.stop();
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('busy or on battery: the server is not started and the work is deferred', async () => {
  const bundled = async () => ({
    kind: 'bundled' as const,
    binary: '/opt/bin/llama-server',
    modelPath: '/m.gguf',
    memory: 4e9,
  });
  for (const [over, reason] of [
    [{ onAC: async () => false }, 'battery'],
    [{ cpu: async () => 0.9 }, 'cpu'],
    [{ loadavg: () => [6, 6, 6] }, 'load'],
    [{ freemem: () => 2e9 }, 'memory'],
  ] as const) {
    const { calls, spawn } = spawnSpy();
    const agent = new AgentRuntime(watchSettings({ enabled: true }), { detect: bundled, spawn, probe: probe(over) });
    const got = await agent.acquire();
    assert.equal(got.kind, 'deferred', reason);
    assert.equal(got.kind === 'deferred' && got.gate.reason, reason);
    assert.equal(calls.length, 0, `${reason}: no server`);
  }
  // Unknown power (a desktop) counts as AC; Windows has no load average.
  assert.equal((await checkGates(probe({ onAC: async () => undefined }))).ok, true);
  assert.equal((await checkGates(probe({ platform: 'win32', loadavg: () => [99] }))).ok, true);
});

test('on battery the agent runs at 50% or more; Low Power Mode or a lower or unknown charge holds it', async () => {
  // At 94% on battery it used to wait for AC power all the same.
  assert.equal(powerHold({ ac: false, percent: 94, lowPower: false }), undefined);
  assert.equal(powerHold({ ac: false, percent: 50 }), undefined);
  assert.deepEqual(powerHold({ ac: false, percent: 42 }), {
    ok: false,
    reason: 'battery',
    detail: 'on battery at 42% (runs from 50%)',
  });
  assert.deepEqual(powerHold({ ac: false }), { ok: false, reason: 'battery', detail: 'on battery' }, 'no charge read');
  assert.equal(powerHold({ ac: false, percent: 94, lowPower: true })?.detail, 'Low Power Mode is on');
  assert.equal(powerHold({ ac: true, lowPower: true })?.detail, 'Low Power Mode is on', 'on AC too');
  assert.equal(powerHold({ ac: true }), undefined);
  assert.equal(powerHold({}), undefined, 'a desktop that cannot tell');
  assert.equal(powerHold({ ac: false, percent: 70 }, 0.8)?.detail, 'on battery at 70% (runs from 80%)');
  // The whole gate: a probe with the power state, then the machine's other checks.
  const battery = (power: { ac?: boolean; percent?: number; lowPower?: boolean }) =>
    probe({ power: async () => power, onAC: async () => power.ac });
  assert.equal((await checkGates(battery({ ac: false, percent: 94 }))).ok, true);
  assert.equal((await checkGates(battery({ ac: false, percent: 20 }))).reason, 'battery');
  assert.equal((await checkGates(battery({ ac: true, lowPower: true }))).detail, 'Low Power Mode is on');
  const busy = { ...battery({ ac: false, percent: 94 }), cpu: async () => 0.9 };
  assert.equal((await checkGates(busy)).reason, 'cpu', 'on battery at 94%, the other checks still apply');
  // A probe with no power state: onAC alone, as before.
  assert.equal((await powerGate(probe({ onAC: async () => false })))?.detail, 'on battery');
});

// vm_stat on a 16 GB Mac in normal use: about 4 GB in free, inactive, purgeable and
// speculative pages, while the kernel says 46% of memory is available.
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                6000.
Pages active:                            200000.
Pages inactive:                          225000.
Pages speculative:                         6000.
Pages throttled:                              0.
Pages wired down:                        190000.
Pages purgeable:                           6000.
`;
const COUNTED = (6000 + 225000 + 6000 + 6000) * 16384;
const TOTAL = 17.18e9;

test("a Mac's free memory: the kernel's available share while pressure is normal, else the page count", async () => {
  const mac = (over: { vmStat?: string; level?: number; pressure?: number }) =>
    darwinAvailable({ vmStat: VM_STAT, level: 46, pressure: 1, total: TOTAL, freemem: 0.1e9, ...over });
  assert.equal(mac({}), 0.46 * TOTAL, 'normal pressure: macOS can compress and drop cached files');
  assert.ok(mac({}) > 5e9 && COUNTED < 5e9, 'the 5 GB model fits by the kernel, not by the page count');
  assert.equal(mac({ pressure: 2 }), COUNTED, 'warning: the page count stands');
  assert.equal(mac({ pressure: 4 }), COUNTED, 'critical: the page count stands');
  assert.equal(mac({ level: Number.NaN }), COUNTED, 'no level: the page count');
  assert.equal(mac({ level: 140 }), COUNTED, 'a level out of range is ignored');
  assert.equal(mac({ level: 10 }), COUNTED, 'the larger of the two');
  assert.equal(mac({ vmStat: '', pressure: 2 }), 0.1e9, 'no vm_stat: os.freemem()');
  // As the gate reads them: vm_stat, then sysctl's two values on one line each.
  const reads = (sysctl: string) => async (file: string) => (file.endsWith('vm_stat') ? VM_STAT : sysctl);
  const total = os.totalmem();
  assert.equal(await availableMemory('darwin', reads('46\n1\n')), Math.max(COUNTED, 0.46 * total));
  assert.equal(await availableMemory('darwin', reads('46\n2\n')), COUNTED);
  assert.equal(await availableMemory('darwin', reads('')), COUNTED, 'sysctl failed: the page count');
});

test("a model this host already loaded is not counted against the next job's free memory", async () => {
  const { calls, spawn } = spawnSpy();
  let free = 6e9;
  const agent = new AgentRuntime(watchSettings(), {
    detect: async () => ({ kind: 'bundled' as const, binary: '/bin/llama', modelPath: '/m.gguf', memory: 5e9 }),
    spawn,
    fetch: async () => new Response('{}'),
    probe: probe({ freemem: () => free }),
  });
  try {
    assert.equal((await agent.acquire()).kind, 'model');
    assert.equal(calls.length, 1);
    // The loaded model now holds about 4 GB: the next job only needs headroom.
    free = 1.9e9;
    assert.equal((await agent.acquire()).kind, 'model', 'the loaded model is reused');
    assert.equal(calls.length, 1, 'no second server');
    free = 0.5e9;
    const starved = await agent.acquire();
    assert.equal(starved.kind === 'deferred' && starved.gate.detail, '0.5 GB free, needs 0.8 GB');
    // Once the server stops, a new start needs the model's memory again.
    agent.stop();
    free = 1.9e9;
    const cold = await agent.acquire();
    assert.equal(cold.kind === 'deferred' && cold.gate.detail, '1.9 GB free, needs 5.0 GB');
    assert.equal(calls.length, 1);
  } finally {
    agent.stop();
  }
});

test('a running Ollama or OpenAI-compatible server is reused; a remote endpoint is refused', async () => {
  const ollama: typeof fetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith('/api/tags'))
      return Response.json({
        models: [{ name: 'llama3:8b' }, { name: 'qwen3:4b-instruct-2507-q4_K_M' }, { name: 'qwen3:4b-cloud' }],
      });
    if (u.endsWith('/api/show'))
      return Response.json({
        capabilities: JSON.parse(String(init?.body)).model.startsWith('qwen3')
          ? ['completion', 'tools']
          : ['completion'],
      });
    throw new TypeError('fetch failed');
  };
  const found = await detectRuntime({ fetch: ollama, home: '/nonexistent', model: 'qwen3-4b' });
  assert.deepEqual(found, {
    kind: 'ollama',
    url: 'http://127.0.0.1:11434',
    model: 'qwen3:4b-instruct-2507-q4_K_M',
    tools: true,
  });

  const llama: typeof fetch = async (url) =>
    String(url) === 'http://127.0.0.1:8080/v1/models'
      ? Response.json({ data: [{ id: 'hermes-local' }] })
      : nothingRunning(url);
  assert.equal((await detectRuntime({ fetch: llama, home: '/nonexistent', which: () => undefined })).kind, 'lite');
  assert.deepEqual(await detectRuntime({ endpoint: 'http://127.0.0.1:8080', fetch: llama, home: '/nonexistent' }), {
    kind: 'llama-server',
    url: 'http://127.0.0.1:8080',
    model: 'hermes-local',
  });

  let asked = false;
  const remote = await detectRuntime({
    endpoint: 'https://api.example.com/v1',
    fetch: async () => {
      asked = true;
      return new Response('{}');
    },
  });
  assert.equal(remote.kind, 'lite');
  assert.equal(asked, false, 'repo text never leaves the machine: a remote URL is not even asked');
});

test('automatic runtime selection finds Qwen3.5-4B without substituting Qwen3 or other sizes', async () => {
  const tagList = ['qwen3:4b', 'qwen3.5:9b', 'qwen3.5:4b-cloud', 'qwen3.5:4b-q4_K_M'];
  const fetcher: typeof fetch = async (url, request) => {
    if (String(url).endsWith('/api/tags')) return Response.json({ models: tagList.map((name) => ({ name })) });
    if (String(url).endsWith('/api/show')) {
      assert.deepEqual(JSON.parse(String(request?.body)), { model: 'qwen3.5:4b-q4_K_M' });
      return Response.json({ capabilities: ['completion', 'tools'] });
    }
    if (String(url).endsWith('/v1/models'))
      return Response.json({ data: [{ id: 'Qwen3-4B-Q4_K_M.gguf' }, { id: '/models/Qwen3.5-4B-Q4_K_M.gguf' }] });
    return nothingRunning(url);
  };
  const options = { fetch: fetcher, home: '/nonexistent', which: () => undefined };
  const pulled = await detectRuntime(options);
  assert.equal(pulled.model, 'qwen3.5:4b-q4_K_M');
  assert.equal(pulled.tools, true);
  assert.equal(pulled.catalog?.template?.enable_thinking, false);

  tagList.pop();
  const served = await detectRuntime(options);
  assert.equal(served.kind, 'llama-server');
  assert.equal(served.model, '/models/Qwen3.5-4B-Q4_K_M.gguf');
  assert.equal(served.catalog?.id, 'qwen3.5-4b');
});

test('the local-agent chat and quick fallback request non-thinking Ollama responses', async () => {
  const model = 'qwen3.5:4b',
    originalFetch = globalThis.fetch;
  const calls: unknown[] = [];
  globalThis.fetch = async (url, init) => {
    const location = String(url);
    if (location.endsWith('/api/tags')) return Response.json({ models: [{ name: model }] });
    if (location.endsWith('/api/show')) return Response.json({ capabilities: ['completion', 'tools'] });
    assert.ok(location.endsWith('/api/chat'));
    calls.push(JSON.parse(String(init?.body)).think);
    return Response.json({ message: { content: 'A local answer' }, model });
  };
  try {
    const url = 'http://127.0.0.1:11434';
    const runtime = { kind: 'ollama' as const, model, catalog: MODELS['qwen3.5-4b'] };
    const chat = chatFor(runtime, url);
    const input = {
      messages: [{ role: 'user' as const, content: 'Summarize this step' }],
      temperature: 0,
      signal: new AbortController().signal,
      timeout: 1000,
    };
    assert.equal((await chat(input)).content, 'A local answer');
    assert.equal((await fallbackFor(runtime, url, chat)(input)).content, 'A local answer');
    assert.deepEqual(calls, [false, false]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('watcher settings default on, honor explicit opt-out, and are clamped', () => {
  assert.deepEqual(watchSettings(), {
    enabled: true,
    showActivity: true,
    model: 'qwen3.5-4b',
    endpoint: 'auto',
    mutationN: 5,
    mutantCap: 40,
    maxSteps: 8,
  });
  assert.equal(watchSettings({ maxSteps: 99, mutationN: 0, enabled: 'yes' }).maxSteps, 8);
  assert.equal(watchSettings({ mutationN: 0 }).mutationN, 5);
  assert.equal(watchSettings({ enabled: false }).enabled, false);
});

test('short summaries can page weights on a low-memory Mac and release the server when finished', async () => {
  const catalog = MODELS['qwen3.5-4b'];
  const runtime = {
    kind: 'bundled' as const,
    catalog,
    memory: catalog.memory,
    binary: '/bin/llama',
    modelPath: '/m.gguf',
  };
  const { calls, spawn } = spawnSpy();
  let pressure = 4;
  let free = 2.7e9;
  const agent = new AgentRuntime(watchSettings(), {
    detect: async () => runtime,
    spawn,
    fetch: async () => new Response('{}'),
    probe: probe({ platform: 'darwin', memoryPressure: async () => pressure, freemem: () => free }),
  });
  try {
    assert.equal((await agent.acquire('summary')).kind, 'deferred');
    pressure = 2;
    assert.equal((await agent.acquire()).kind, 'deferred');
    free = 0.5e9;
    assert.equal((await agent.acquire('summary')).kind, 'deferred');
    assert.equal(calls.length, 0);
    free = 2.7e9;
    const job = await agent.acquire('summary');
    assert.equal(job.kind, 'model');
    assert.ok(calls[0]?.args.includes('--no-warmup'));
    assert.equal((await agent.acquire('summary')).kind, 'deferred', 'one temporary model at a time');
    if (job.kind === 'model') job.release?.();
    free = 8e9;
    assert.equal((await agent.acquire()).kind, 'model');
    assert.equal(calls.length, 2);
    assert.ok(!calls[1]?.args.includes('--no-warmup'));
  } finally {
    agent.stop();
  }
});
