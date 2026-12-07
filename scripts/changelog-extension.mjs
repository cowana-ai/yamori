// After `changeset version`: the extension's changelog stays the root CHANGELOG.md
// (the Marketplace page shows it, in its own "### 0.29.0 · date" style). Changesets
// writes the new entries to packages/vscode/CHANGELOG.md; this copies the newest
// section to the top of the root changelog, so the Version Packages PR shows the entry
// where it will be edited before release. packages/vscode/CHANGELOG.md stays: the
// changesets action reads it for the PR's description, and package-vsix.mjs always
// packs the root one.
// Core keeps its own packages/core/CHANGELOG.md as changesets writes it.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const generated = path.join(ROOT, 'packages', 'vscode', 'CHANGELOG.md');
const root = path.join(ROOT, 'CHANGELOG.md');
if (!fs.existsSync(generated)) process.exit(0);

const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'vscode', 'package.json'), 'utf8'));
const text = fs.readFileSync(generated, 'utf8');
// The newest "## <version>" section, without changesets' "### Minor Changes" headings.
const section = text.split(/^## /m).find((part) => part.startsWith(`${version}\n`));
if (!section) process.exit(0);
const bullets = section
  .split('\n')
  .slice(1)
  .filter((line) => !/^###\s/.test(line))
  // "- 1a2b3c4: text" → "- text"
  .map((line) => line.replace(/^- [0-9a-f]{7,40}: /, '- '))
  .join('\n')
  .trim();
const current = fs.readFileSync(root, 'utf8');
if (current.includes(`### ${version} ·`)) process.exit(0);
const day = new Date().toISOString().slice(0, 10);
const entry = `### ${version} · ${day}\n\n${bullets}\n`;
fs.writeFileSync(root, current.replace(/^# Changelog\n+/, `# Changelog\n\n${entry}\n`));
console.log(`CHANGELOG.md: added ${version}`);
