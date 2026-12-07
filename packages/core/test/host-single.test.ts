// One Yamori map host per project folder (src/host/single.ts): a running host is recorded under
// Yamori's home; a second start finds it only when its process is alive and it answers for
// that folder; a host's own record goes when it stops. Temp folders and a temp home only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { claimHost, hostFile, releaseHost, runningHost } from '../src/host/single.ts';

test('a second start finds the folder’s running host; a dead process, a silent port or another folder’s host does not count', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-hosts-'));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerly-')));
  // Another process stands in for the running host (the test's parent is alive and not us).
  const pid = process.ppid;
  let answer: object = { root, pid };
  const server = http.createServer((req, res) => {
    if (req.url === '/whoami') res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const record = { pid, port, url: `http://localhost:${port}/`, root, startedAt: 1 };
  try {
    assert.equal(await runningHost(root, { home }), undefined, 'nothing recorded');
    claimHost(record, { home });
    assert.match(hostFile(root, { home }), new RegExp(`hosts[\\\\/]${path.basename(root)}-[0-9a-f]{16}\\.json$`));
    assert.deepEqual(await runningHost(root, { home }), record, 'alive and answering for this folder');
    answer = { root: '/somewhere/else', pid };
    assert.equal(await runningHost(root, { home }), undefined, 'answers for another folder');
    answer = { root, pid };
    claimHost({ ...record, pid: 2_147_483_646 }, { home });
    assert.equal(await runningHost(root, { home }), undefined, 'its process is gone');
    claimHost({ ...record, url: 'http://localhost:1/' }, { home });
    assert.equal(await runningHost(root, { home, timeout: 500 }), undefined, 'nothing answers on its port');
    // Our own record is ours: a start never finds itself; release removes only our own.
    claimHost({ ...record, pid: process.pid }, { home });
    assert.equal(await runningHost(root, { home }), undefined);
    releaseHost(root, { home });
    assert.equal(fs.existsSync(hostFile(root, { home })), false);
    claimHost(record, { home });
    releaseHost(root, { home });
    assert.equal(fs.existsSync(hostFile(root, { home })), true, 'another host’s record stays');
  } finally {
    server.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
