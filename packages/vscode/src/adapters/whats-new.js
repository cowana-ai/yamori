// What's new: VS Code and Cursor update Yamori by themselves; the first start after an update
// says so once, with the release's first change from the changelog the extension ships, and
// See what's new opens that changelog. Nothing on a first install, nothing in tests, no
// network: it compares the version this editor last ran with the one running now.
const fs = require('node:fs');
const path = require('node:path');
const { newer } = require('yamori/internal/cli/update-check');

const KEY = 'yamoriVersion';

// The release's first change: "### 0.29.0 · date" then "- **Title.** words" (the root
// CHANGELOG.md, packed into the extension), as "Title".
function newestChange(changelog, version) {
  const at = String(changelog || '').indexOf('### ' + version + ' ·');
  if (at < 0) return undefined;
  const bullet = changelog
    .slice(at)
    .split(/\n### /)[0]
    .split('\n')
    .find((line) => /^- /.test(line));
  if (!bullet) return undefined;
  const bold = /^- \*\*([^*]+?)\.?\*\*/.exec(bullet);
  const words = bold ? bold[1] : bullet.slice(2).replace(/[*`]/g, '');
  return words.length > 120 ? words.slice(0, 119).trimEnd() + '…' : words.replace(/\.$/, '');
}

function changelogOf(context) {
  for (const file of [
    path.join(context.extensionPath || '', 'CHANGELOG.md'),
    path.join(context.extensionPath || '', '..', '..', 'CHANGELOG.md'),
  ])
    if (context.extensionPath && fs.existsSync(file)) return file;
  return undefined;
}

/** @param {any} context @param {any} api */
async function whatsNew(context, api, { read = (file) => fs.readFileSync(file, 'utf8') } = {}) {
  const version = context.extension?.packageJSON?.version || require('../../package.json').version;
  const last = context.globalState?.get(KEY);
  if (last !== version) await context.globalState?.update(KEY, version);
  // Tests and test hosts: nothing to say.
  if (context.extensionMode === undefined || context.extensionMode === api.ExtensionMode?.Test) return undefined;
  if (!last || !newer(version, last)) return undefined;
  const file = changelogOf(context);
  let headline;
  try {
    headline = file ? newestChange(read(file), version) : undefined;
  } catch {
    headline = undefined;
  }
  const action = 'See what’s new';
  const message = 'Yamori updated to ' + version + (headline ? ': ' + headline + '.' : '.');
  const choice = await api.window.showInformationMessage(message, action);
  if (choice === action && file) await api.commands.executeCommand('markdown.showPreview', api.Uri.file(file));
  return message;
}

module.exports = { whatsNew, newestChange };
