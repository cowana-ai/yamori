// After `changeset version`: core's VERSION (packages/core/src/paths.ts, which `yamori
// --version` and the update check read) follows packages/core/package.json, so a release
// says its own version. A test keeps the two equal.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'core', 'package.json'), 'utf8'));
const file = path.join(ROOT, 'packages', 'core', 'src', 'paths.ts');
const text = fs.readFileSync(file, 'utf8');
const next = text.replace(/export const VERSION = '[^']*';/, `export const VERSION = '${version}';`);
if (next === text) process.exit(0);
fs.writeFileSync(file, next);
console.log(`paths.ts: VERSION ${version}`);
