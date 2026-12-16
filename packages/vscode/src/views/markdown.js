'use strict';
// Markdown as the map's reader shows it: headings, paragraphs, lists, quotes, code blocks,
// tables, front matter, and inline code, bold, italic and links. Escape first: every piece of
// text becomes a text node through h(), nothing is parsed as HTML, and a link shows its text
// with the address as a tooltip instead of navigating. One self-contained function, because
// the page is written from its source (stagesClient() in stages.js).

function markdownNodes(text, h) {
  // HTML comments are notes to whoever edits the file, hidden as rendered Markdown hides them.
  const lines = String(text || '').replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->\n?/g, '').split('\n');
  const out = [];
  // Inline: `code`, **bold**, __bold__, *italic*, _italic_ and [text](address).
  const INLINE = [
    [/`([^`\n]+)`/, match => h('code', {}, match[1])],
    [/\*\*([^*\n]+)\*\*|__([^_\n]+)__/, match => h('strong', {}, ...inline(match[1] ?? match[2]))],
    [/\*([^*\s][^*\n]*?)\*|(?<![\w])_([^_\s][^_\n]*?)_(?![\w])/, match => h('em', {}, ...inline(match[1] ?? match[2]))],
    [/\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/, match => h('span', { class: 'bn-md-link', title: match[2] }, ...inline(match[1]))],
  ];
  function inline(value) {
    const parts = [];
    let rest = String(value);
    while (rest) {
      let best;
      for (const [pattern, make] of INLINE) {
        const match = pattern.exec(rest);
        if (match && (!best || match.index < best.match.index)) best = { match, make };
      }
      if (!best) { parts.push(rest); break; }
      if (best.match.index) parts.push(rest.slice(0, best.match.index));
      parts.push(best.make(best.match));
      rest = rest.slice(best.match.index + best.match[0].length);
    }
    return parts;
  }
  const isFence = line => /^\s*(```|~~~)/.test(line);
  const isHeading = line => /^\s{0,3}#{1,6}\s/.test(line);
  const isRule = line => /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line);
  const isItem = line => /^\s*([-*+]|\d+[.)])\s+/.test(line);
  const isQuote = line => /^\s{0,3}>/.test(line);
  const isTableRow = line => /^\s*\|.*\|\s*$/.test(line);
  const isTableRule = line => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
  const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
  let i = 0;
  // Front matter: shown as it is, apart from the text.
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) { out.push(h('pre', { class: 'bn-md-front' }, lines.slice(1, end).join('\n'))); i = end + 1; }
  }
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (isFence(line)) {
      const fence = /^\s*(```|~~~)/.exec(line)[1], lang = line.trim().slice(3).trim();
      const body = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence); i++) body.push(lines[i]);
      i++;
      out.push(h('pre', { class: 'bn-md-code', ...(lang ? { 'data-lang': lang } : {}) }, h('code', {}, body.join('\n'))));
      continue;
    }
    if (isHeading(line)) {
      const level = /^\s*(#+)/.exec(line)[1].length;
      out.push(h('h' + Math.min(6, level + 1), { class: 'bn-md-h' }, ...inline(line.replace(/^\s*#+\s*/, '').replace(/\s+#+\s*$/, ''))));
      i++;
      continue;
    }
    if (isRule(line)) { out.push(h('hr', { class: 'bn-md-rule' })); i++; continue; }
    if (isTableRow(line) && i + 1 < lines.length && isTableRule(lines[i + 1])) {
      const head = cells(line), rows = [];
      for (i += 2; i < lines.length && isTableRow(lines[i]); i++) rows.push(cells(lines[i]));
      out.push(h('div', { class: 'bn-md-table' }, h('table', {},
        h('thead', {}, h('tr', {}, ...head.map(cell => h('th', {}, ...inline(cell))))),
        h('tbody', {}, ...rows.map(row => h('tr', {}, ...head.map((_, index) => h('td', {}, ...inline(row[index] || '')))))))));
      continue;
    }
    if (isQuote(line)) {
      const body = [];
      for (; i < lines.length && isQuote(lines[i]); i++) body.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
      out.push(h('blockquote', { class: 'bn-md-quote' }, ...markdownNodes(body.join('\n'), h)));
      continue;
    }
    if (isItem(line)) {
      // Items nest by indentation; a line that is not an item continues the one above.
      const root = { indent: -1, list: undefined, items: [] }, stack = [root];
      for (; i < lines.length && (isItem(lines[i]) || (lines[i].trim() && /^\s+/.test(lines[i]) && !isFence(lines[i]))); i++) {
        const raw = lines[i], indent = raw.length - raw.trimStart().length;
        if (!isItem(raw)) { const last = stack.at(-1).items.at(-1); if (last) last.text += ' ' + raw.trim(); continue; }
        const ordered = /^\s*\d/.test(raw);
        while (stack.length > 1 && indent <= stack.at(-1).indent) stack.pop();
        let level = stack.at(-1);
        const parentItem = level.items.at(-1);
        if (parentItem && indent > level.indent + 1 && stack.length < 6) {
          const child = { indent, ordered, items: [] };
          parentItem.children = child;
          stack.push(child);
          level = child;
        } else if (level === root) { root.ordered ??= ordered; root.indent = Math.max(root.indent, -1); }
        level.items.push({ text: raw.replace(/^\s*([-*+]|\d+[.)])\s+/, '') });
      }
      const listOf = level => h(level.ordered ? 'ol' : 'ul', { class: 'bn-md-list' },
        ...level.items.map(item => h('li', {}, ...inline(item.text.replace(/^\[( |x)\]\s+/i, (_, mark) => (mark === ' ' ? '☐ ' : '☑ '))), item.children ? listOf(item.children) : undefined)));
      out.push(listOf(root));
      continue;
    }
    const para = [];
    for (; i < lines.length && lines[i].trim() && !isFence(lines[i]) && !isHeading(lines[i]) && !isItem(lines[i]) && !isQuote(lines[i]) && !isRule(lines[i]) && !(isTableRow(lines[i]) && isTableRule(lines[i + 1] || '')); i++) para.push(lines[i].trim());
    out.push(h('p', { class: 'bn-md-p' }, ...inline(para.join(' ').replace(/[ \t]{2,}/g, ' '))));
  }
  return out;
}

module.exports = { markdownNodes };
