'use strict';
// YAML as the map's reader shows it, for a person rather than a parser. Readable: the comment at the
// top as a short introduction, plain settings as label and value rows, and a list of entries (a
// list of questions, of checks) as cards, each led by its longest text, its short fields as tags
// and the comment above it as a note. As written: the file's own lines, coloured as code is.
// The readable view understands block mappings and lists, inline {…} and […], plain, quoted and
// block (| >) text and comments; a file using anything else (anchors, tags, several documents)
// opens as written. Every piece of text becomes a text node through h(). One self-contained
// function each, because the page is written from its source (stagesClient() in stages.js).

// prose(text) turns a comment or a long value into nodes (inline `code` and the like).
function yamlNodes(text, h, prose) {
  const src = String(text || '').replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
  const lines = src.split('\n');
  const fail = () => { throw new Error('not readable'); };
  // A line's comment, outside quotes: "key: value  # note" → note.
  const splitComment = line => {
    let quote = '';
    for (let at = 0; at < line.length; at++) {
      const char = line[at];
      if (quote) { if (char === quote && line[at - 1] !== '\\') quote = ''; continue; }
      if (char === '"' || char === "'") { if (at === 0 || /[\s:[{,-]/.test(line[at - 1])) quote = char; continue; }
      if (char === '#' && (at === 0 || /\s/.test(line[at - 1]))) return [line.slice(0, at).replace(/\s+$/, ''), line.slice(at + 1).trim()];
    }
    return [line.replace(/\s+$/, ''), ''];
  };
  const rows = lines.map(line => {
    const indent = line.length - line.trimStart().length;
    const [code, comment] = splitComment(line);
    return { indent, code: code.trim(), comment, blank: !line.trim() };
  });
  if (rows.some(row => /^(---|\.\.\.)$/.test(row.code)) && rows.filter(row => row.code === '---').length > (rows.find(row => row.code)?.code === '---' ? 1 : 0)) return null;
  // A value written in one piece: quoted, a number, a flag, a word, or inline {…} / […].
  const scalar = raw => {
    const value = raw.trim();
    if (/^[&*!]/.test(value)) fail();
    if (/^"/.test(value)) {
      if (!/"$/.test(value) || value.length < 2) fail();
      return { t: 'text', v: value.slice(1, -1).replace(/\\n/g, '\n').replace(/\\t/g, '  ').replace(/\\(["\\])/g, '$1') };
    }
    if (/^'/.test(value)) {
      if (!/'$/.test(value) || value.length < 2) fail();
      return { t: 'text', v: value.slice(1, -1).replace(/''/g, "'") };
    }
    if (value === '' || value === '~' || value === 'null') return { t: 'empty' };
    return { t: 'text', v: value };
  };
  const flow = raw => {
    let at = 0;
    const value = raw.trim();
    const space = () => { while (/\s/.test(value[at] || '')) at++; };
    const item = () => {
      space();
      if (value[at] === '{') { at++; const entries = []; space(); while (value[at] !== '}') { if (at >= value.length) fail(); const key = word(':'); if (value[at] !== ':') fail(); at++; entries.push({ key: key.v, value: item(), notes: [] }); space(); if (value[at] === ',') { at++; space(); } } at++; return { t: 'map', entries }; }
      if (value[at] === '[') { at++; const items = []; space(); while (value[at] !== ']') { if (at >= value.length) fail(); items.push({ value: item(), notes: [] }); space(); if (value[at] === ',') { at++; space(); } } at++; return { t: 'list', items }; }
      return word();
    };
    const word = stop => {
      space();
      const start = at;
      if (value[at] === '"' || value[at] === "'") {
        const quote = value[at++];
        while (at < value.length && !(value[at] === quote && value[at - 1] !== '\\' && !(quote === "'" && value[at + 1] === "'" && at++))) at++;
        at++;
        return scalar(value.slice(start, at));
      }
      while (at < value.length && !/[,\]}]/.test(value[at]) && !(stop && value[at] === stop && /\s|$/.test(value[at + 1] || ''))) at++;
      return scalar(value.slice(start, at));
    };
    const out = item();
    space();
    if (at < value.length) fail();
    return out;
  };
  // An inline value, joined across lines while its brackets or quotes are open, or while plain text
  // runs on to lines deeper than its key (folded into one line, as YAML reads it).
  const inline = (first, index, indent) => {
    let value = first, next = index;
    // A quote opens only where a value starts (after a space, a bracket, a comma or a colon), so an
    // apostrophe in plain text (the chart's) is just a letter.
    const open = () => { let depth = 0, quote = '', prev = ' '; for (const char of value) { if (quote) { if (char === quote) quote = ''; prev = char; continue; } if ((char === '"' || char === "'") && /[\s{[,:]/.test(prev)) quote = char; else if ('{['.includes(char)) depth++; else if ('}]'.includes(char)) depth--; prev = char; } return depth > 0 || !!quote; };
    const unclosed = () => {
      const quote = value[0];
      if (quote === '"') return !/[^\\]"$/.test(value) || value.length < 2;
      return (/'+$/.exec(value)?.[0].length || 0) % 2 === 0 || value.length < 2;
    };
    const take = () => { next++; if (next >= rows.length) fail(); value += ' ' + lines[next].trim(); };
    if (/^[{[]/.test(value)) while (open()) take();
    else if (/^["']/.test(value)) while (unclosed()) take();
    else while (next + 1 < rows.length && !rows[next + 1].blank && rows[next + 1].code && rows[next + 1].indent > indent && !KEY.test(rows[next + 1].code) && !/^-(\s|$)/.test(rows[next + 1].code)) take();
    return [/^[{[]/.test(value) ? flow(value) : scalar(value), next + 1];
  };
  // Text over several lines: | keeps the lines, > joins them; plain text runs on to deeper lines.
  const blockText = (style, index, indent) => {
    const kept = [];
    let next = index;
    while (next < lines.length && (rows[next].blank || lines[next].length - lines[next].trimStart().length > indent)) { kept.push(lines[next]); next++; }
    while (kept.length && !kept.at(-1).trim()) kept.pop();
    const cut = Math.min(...kept.filter(line => line.trim()).map(line => line.length - line.trimStart().length));
    const body = kept.map(line => line.slice(Number.isFinite(cut) ? cut : 0));
    return [{ t: 'text', v: style.startsWith('|') ? body.join('\n') : body.join('\n').replace(/([^\n])\n(?=[^\n])/g, '$1 ') }, next];
  };
  const KEY = /^((?:"[^"]*"|'[^']*'|[^\s:#'"{[][^:#]*?))\s*:(?:\s+(.*)|)$/;
  // The value after a key or a dash: inline, a block of text, or what the deeper lines hold.
  const valueAt = (rest, index, indent) => {
    if (rest === undefined || rest === '') return block(index, indent);
    if (/^[|>][+-]?\d*$/.test(rest)) return blockText(rest, index, indent);
    return inline(rest, index - 1, indent);
  };
  // The lines at one indent from index: a mapping, a list or a run of plain text.
  function block(index, parent) {
    let at = index;
    const notes = [];
    while (at < rows.length && (rows[at].blank || !rows[at].code)) { if (rows[at].comment && rows[at].indent > parent) notes.push(rows[at].comment); at++; }
    if (at >= rows.length || rows[at].indent <= parent && !(rows[at].indent === parent && /^-(\s|$)/.test(rows[at].code) && parent >= 0)) return [{ t: 'empty' }, index];
    const indent = rows[at].indent;
    const list = /^-(\s|$)/.test(rows[at].code);
    const node = list ? { t: 'list', items: [] } : { t: 'map', entries: [] };
    let pending = notes;
    while (at < rows.length) {
      const row = rows[at];
      if (row.blank || !row.code) { if (row.comment && row.indent >= indent) pending.push(row.comment); at++; continue; }
      if (row.indent < indent || (row.indent > indent)) { if (row.indent > indent) fail(); break; }
      if (list) {
        if (!/^-(\s|$)/.test(row.code)) break;
        const rest = row.code.replace(/^-\s*/, '');
        const keyed = KEY.exec(rest);
        let value;
        if (keyed && !/^[{["']/.test(rest)) {
          // "- id: x" starts a mapping whose other keys sit under the dash's text.
          const inner = indent + (row.code.length - rest.length);
          rows[at] = { ...row, indent: inner, code: rest };
          [value, at] = block(at, inner - 1);
        } else [value, at] = valueAt(rest, at + 1, indent);
        node.items.push({ value, notes: pending });
      } else {
        const keyed = KEY.exec(row.code);
        if (!keyed) fail();
        const key = keyed[1].replace(/^["']|["']$/g, '');
        let value;
        // key:\n- a: a list may sit at the key's own indent.
        if ((keyed[2] === undefined || keyed[2] === '') && rows.slice(at + 1).find(one => one.code)?.indent === indent && /^-(\s|$)/.test(rows.slice(at + 1).find(one => one.code).code)) [value, at] = block(at + 1, indent - 1);
        else [value, at] = valueAt(keyed[2], at + 1, indent);
        node.entries.push({ key, value, notes: pending, ...(row.comment ? { note: row.comment } : {}) });
      }
      pending = [];
    }
    return [node, at];
  }

  let doc;
  try {
    const start = rows.findIndex(row => row.code && row.code !== '---');
    if (start < 0) return null;
    // The comment above the first line of code is the introduction, not a note on its first key.
    [doc] = block(start, -1);
    if (doc.t === 'empty') return null;
  } catch {
    return null;
  }

  // ---- The readable view ----
  const intro = [];
  for (const row of rows) { if (row.code) break; if (!row.blank || intro.length) intro.push(row.comment); }
  const words = key => String(key).replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
  const isText = node => node.t === 'text';
  const short = node => (isText(node) && node.v.length <= 60 && !node.v.includes('\n')) || (node.t === 'list' && node.items.every(one => isText(one.value) && one.value.v.length <= 40) && node.items.length <= 8);
  const chips = node => node.t === 'list' ? node.items.map(one => one.value.v).join(', ') : node.t === 'empty' ? '—' : node.v;
  const paragraph = value => h('div', { class: 'bn-yaml-text' }, ...prose(value));
  const noteEl = notes => notes.length ? h('div', { class: 'bn-yaml-note' }, ...prose(notes.join(' '))) : undefined;
  function value(node, depth) {
    if (node.t === 'empty') return h('span', { class: 'bn-yaml-empty' }, 'empty');
    if (isText(node)) return node.v.length > 60 || node.v.includes('\n') ? paragraph(node.v) : h('span', { class: 'bn-yaml-value' }, node.v);
    if (node.t === 'map') return mapping(node, depth);
    if (node.items.every(one => isText(one.value) || one.value.t === 'empty')) {
      return short(node) ? h('span', { class: 'bn-yaml-value' }, chips(node)) : h('ul', { class: 'bn-yaml-list' }, node.items.map(one => h('li', {}, ...(one.notes.length ? [noteEl(one.notes)] : []), value(one.value, depth + 1))));
    }
    // A list of entries: each a card.
    return h('div', { class: 'bn-yaml-cards' }, node.items.map(one => card(one, depth + 1)));
  }
  function mapping(node, depth) {
    const out = [];
    let facts = [];
    const flush = () => { if (facts.length) out.push(h('dl', { class: 'bn-yaml-facts' }, ...facts)); facts = []; };
    for (const entry of node.entries) {
      if (short(entry.value) || entry.value.t === 'empty') {
        facts.push(h('dt', {}, words(entry.key)), h('dd', {}, value(entry.value, depth), noteEl([...entry.notes, ...(entry.note ? [entry.note] : [])])));
        continue;
      }
      flush();
      const count = entry.value.t === 'list' ? entry.value.items.length : entry.value.t === 'map' ? entry.value.entries.length : 0;
      out.push(h('section', { class: 'bn-yaml-section depth-' + Math.min(depth, 3) },
        h('div', { class: 'bn-yaml-head' }, h('span', { class: 'bn-yaml-title' }, words(entry.key)), count && entry.value.t === 'list' ? h('span', { class: 'bn-yaml-count' }, String(count)) : undefined),
        noteEl([...entry.notes, ...(entry.note ? [entry.note] : [])]), value(entry.value, depth + 1)));
    }
    flush();
    return h('div', { class: 'bn-yaml-map' }, ...out);
  }
  // One entry of a list: its name, its longest text as the body, its short fields as tags.
  function card(item, depth) {
    const node = item.value;
    if (node.t !== 'map') return h('div', { class: 'bn-yaml-card' }, noteEl(item.notes), value(node, depth));
    const name = node.entries.find(entry => /^(id|name|key|title|label|slug)$/i.test(entry.key) && isText(entry.value) && entry.value.v.length <= 60);
    const texts = node.entries.filter(entry => entry !== name && isText(entry.value) && (entry.value.v.length > 60 || entry.value.v.includes('\n')));
    const main = texts.sort((a, b) => b.value.v.length - a.value.v.length)[0];
    const rest = node.entries.filter(entry => entry !== name && entry !== main);
    const tags = rest.filter(entry => short(entry.value));
    const deeper = rest.filter(entry => !short(entry.value));
    return h('div', { class: 'bn-yaml-card' },
      name ? h('div', { class: 'bn-yaml-name' }, name.value.v) : undefined,
      noteEl(item.notes),
      main ? paragraph(main.value.v) : undefined,
      tags.length ? h('div', { class: 'bn-yaml-tags' }, tags.map(entry => h('span', { class: 'bn-yaml-tag', title: entry.key }, h('span', { class: 'bn-yaml-tag-key' }, words(entry.key)), ' ', chips(entry.value)))) : undefined,
      deeper.length ? mapping({ t: 'map', entries: deeper }, depth + 1) : undefined);
  }
  return [
    intro.some(line => line) ? h('div', { class: 'bn-yaml-intro' }, ...intro.join('\n').split(/\n\s*\n/).map(part => h('p', {}, ...prose(part.replace(/\n/g, ' '))))) : undefined,
    value(doc, 0),
  ].filter(Boolean);
}

// The file as written, its keys, text, numbers and comments coloured as code is.
function yamlSource(text, h) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const tokens = line => {
    const out = [];
    const comment = /(^|\s)#.*$/.exec(line);
    let code = comment && !/["'][^"']*#/.test(line.slice(0, comment.index + 1)) ? line.slice(0, comment.index + comment[1].length) : line;
    const note = code.length < line.length ? line.slice(code.length) : '';
    const keyed = /^(\s*(?:-\s+)?)([^\s:#'"][^:#]*?|"[^"]*"|'[^']*')(:)(\s|$)/.exec(code);
    if (keyed) { out.push(h('span', { class: 'y-dash' }, keyed[1]), h('span', { class: 'y-key' }, keyed[2]), h('span', { class: 'y-punct' }, keyed[3])); code = code.slice(keyed[0].length - keyed[4].length); }
    else { const dash = /^(\s*-\s+)/.exec(code); if (dash) { out.push(h('span', { class: 'y-dash' }, dash[1])); code = code.slice(dash[1].length); } }
    for (const piece of code.split(/("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|\b-?\d[\d_.]*\b|\b(?:true|false|null|yes|no)\b|[{}[\],])/)) {
      if (!piece) continue;
      out.push(/^["']/.test(piece) ? h('span', { class: 'y-str' }, piece) : /^(-?\d|true|false|null|yes|no)/.test(piece) ? h('span', { class: 'y-num' }, piece) : /^[{}[\],]$/.test(piece) ? h('span', { class: 'y-punct' }, piece) : h('span', { class: 'y-plain' }, piece));
    }
    if (note) out.push(h('span', { class: 'y-com' }, note));
    return out;
  };
  return h('div', { class: 'bn-source-code bn-asset-text bn-yaml-raw', tabindex: '0', role: 'region', 'aria-label': 'File text' },
    h('div', { class: 'bn-source-lines' }, lines.slice(0, 4000).map((line, index) => h('div', { class: 'bn-source-row' }, h('span', { class: 'bn-source-gutter', 'aria-hidden': 'true' }, String(index + 1)), h('code', {}, ...tokens(line))))));
}

module.exports = { yamlNodes, yamlSource };
