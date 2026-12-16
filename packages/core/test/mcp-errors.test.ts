// A server whose own files were replaced by an update (npm i -g yamori under a running
// `yamori mcp`) says to restart it, not "busy, try again"; any other missing module stays busy.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { BUDGETS, tokens } from '../src/mcp/budgets.ts';
import { toolError, updatedUnder } from '../src/mcp/errors.ts';
import { installedPackage, VERSION } from '../src/paths.ts';

const require = createRequire(import.meta.url);
// Real errors, as Node throws them: an ESM import and a CommonJS require of a file that isn't there.
async function missingImport(file: string): Promise<unknown> {
  try {
    await import(pathToFileURL(file).href);
  } catch (error) {
    return error;
  }
  throw new Error(`${file} exists`);
}
function missingRequire(file: string): unknown {
  try {
    require(file);
  } catch (error) {
    return error;
  }
  throw new Error(`${file} exists`);
}
const answer = (error: unknown) => JSON.parse(toolError(error).content[0]!.text);

test('core reads its own package folder and the version installed there now', () => {
  const own = installedPackage();
  assert.ok(own, 'from source, core knows its folder');
  assert.equal(path.basename(own.dir), 'core');
  assert.equal(own.version, VERSION, 'the checkout runs the version it has');
});

test("a file of Yamori's own gone under a running server: restart_needed, naming both versions", async () => {
  const dir = installedPackage()!.dir;
  for (const error of [
    await missingImport(path.join(dir, 'dist', 'api-gone0000.js')),
    missingRequire(path.join(dir, 'dist', 'engine-gone0000.cjs')),
  ]) {
    const later = updatedUnder(error, { dir, version: '99.0.0' });
    assert.equal(later?.code, 'restart_needed', String(error));
    assert.equal(
      later!.message,
      `Yamori was updated while this server ran (${VERSION}, now 99.0.0). Restart Yamori's MCP server.`,
    );
    assert.match(later!.hint!, /Reconnect it in your agent's MCP list/);
    // Same version (a reinstall): no versions to name.
    assert.equal(
      updatedUnder(error, { dir, version: VERSION })!.message,
      "Yamori was updated while this server ran. Restart Yamori's MCP server.",
    );
    // As the agent sees it: the hint fits the error budget, and no path leaks.
    const value = answer(error);
    assert.equal(value.error, 'restart_needed');
    assert.match(value.hint, /start a new session; retrying won't help/);
    assert.ok(tokens(toolError(error).content[0]!.text) <= BUDGETS.error);
    assert.doesNotMatch(toolError(error).content[0]!.text, /\/Users\/|\/private\/|\/tmp\/|<path>/);
  }
});

test('other failures stay busy: a module outside Yamori, a sibling folder, or no module error at all', async () => {
  const dir = installedPackage()!.dir;
  const outside = await missingImport(path.join(path.dirname(dir), 'elsewhere', 'gone.js'));
  const sibling = await missingImport(`${dir}-plugin${path.sep}gone.js`);
  for (const error of [outside, sibling, new Error(`Cannot find module '${dir}${path.sep}x.js'`)]) {
    assert.equal(updatedUnder(error), undefined, String(error));
    assert.equal(answer(error).error, 'busy');
  }
});
