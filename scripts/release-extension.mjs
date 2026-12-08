// Publishes the extension when its version is newer than what the VS Code Marketplace
// and Open VSX have (the release workflow runs it after "Version packages" is merged).
// --pre-release publishes it as a Marketplace pre-release (the Marketplace suggests odd
// minor versions for those; this repo hasn't used that convention, so it is opt-in).
// node scripts/release-extension.mjs [--dry-run] [--pre-release]   (OVSX_PAT in the environment)
// The Marketplace has no global tokens since 2026-12-01: in GitHub Actions vsce signs in
// through the publisher's Trusted Publishing policy (--oidc); elsewhere it needs VSCE_PAT.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(import.meta.dirname, '..');
const ID = 'cowana-ai.yamori';
const dry = process.argv.includes('--dry-run');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'vscode', 'package.json'), 'utf8'));
const bin = (specifier) => fileURLToPath(import.meta.resolve(specifier));
const VSCE = bin('@vscode/vsce/vsce');
const OVSX = path.join(path.dirname(bin('ovsx/package.json')), 'bin', 'ovsx');
const run = (file, args, options = {}) =>
  execFileSync(process.execPath, [file, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    ...options,
  });

const newer = (a, b) => {
  const [x, y] = [a, b].map((v) =>
    String(v || '0')
      .split(/[.-]/)
      .map(Number),
  );
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
let marketplace = '0.0.0';
try {
  marketplace = JSON.parse(run(VSCE, ['show', ID, '--json'])).versions?.[0]?.version ?? marketplace;
} catch {
  /* Not listed yet. */
}
const openVsx = await fetch(`https://open-vsx.org/api/${ID.replace('.', '/')}`)
  .then((reply) => (reply.ok ? reply.json() : {}))
  .then(
    (value) => value.version ?? '0.0.0',
    () => '0.0.0',
  );
const preRelease = process.argv.includes('--pre-release');
const toMarketplace = newer(version, marketplace);
const toOpenVsx = newer(version, openVsx);
console.log(
  `extension ${version}${preRelease ? ' (pre-release)' : ''}: Marketplace has ${marketplace}, Open VSX has ${openVsx}`,
);
if (!toMarketplace && !toOpenVsx) process.exit(0);

const flag = preRelease ? ['--pre-release'] : [];
run(path.join(ROOT, 'packages', 'vscode', 'scripts', 'package-vsix.mjs'), flag, { stdio: 'inherit' });
const vsix = path.join(ROOT, `yamori-${version}.vsix`);
if (dry) {
  console.log(
    `dry run: would publish ${path.basename(vsix)} to${toMarketplace ? ' the Marketplace' : ''}${toOpenVsx ? ' Open VSX' : ''}`,
  );
  process.exit(0);
}
const marketplaceAuth = process.env.VSCE_PAT || !process.env.ACTIONS_ID_TOKEN_REQUEST_URL ? [] : ['--oidc'];
if (toMarketplace)
  run(VSCE, ['publish', '--packagePath', vsix, ...marketplaceAuth, ...flag], {
    stdio: 'inherit',
  });
if (toOpenVsx) run(OVSX, ['publish', vsix, ...flag], { stdio: 'inherit' });
