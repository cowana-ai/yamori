'use strict';

// A small lexer for read-only excerpts. Keep every character and only attach
// token classes. Running it across the lines keeps strings and block comments intact.
function sourceTokens(lines, language = '') {
  const python = /^python$/i.test(language);
  const hashComments = /^(python|ruby|bash|sh|shell|powershell|perl|r|toml|yaml)$/i.test(language);
  const comments = hashComments ? '#[^\\n]*' : '/\\*[\\s\\S]*?(?:\\*/|$)|//[^\\n]*';
  const blockStrings = python ? '"""[\\s\\S]*?(?:"""|$)|' + "'''[\\s\\S]*?(?:'''|$)|" : '\x60(?:\\\\[\\s\\S]|[^\x60\\\\])*(?:\x60|$)|';
  const strings = blockStrings + '"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'';
  const pattern = new RegExp([
    '(?<note>' + comments + ')',
    '(?<str>' + strings + ')',
    '(?<num>\\b(?:0[xX][0-9a-fA-F_]+|0[bBoO][0-9_]+|\\d[\\d_]*(?:\\.[\\d_]+)?(?:[eE][+-]?\\d+)?n?)\\b)',
    '(?<word>[A-Za-z_$][\\w$]*)',
  ].join('|'), 'g');
  const keywords = new Set(('and as async await break case catch class const continue def defer del do else elif enum except export extends ' +
    'fallthrough finally fn for from func function global go if impl import in interface is lambda let match mod new nonlocal not or ' +
    'package pass private protected pub public raise range return select self static struct super switch throw try type typeof ' +
    'use var void when while with yield').split(' '));
  const value = /^(?:true|false|null|undefined|None|True|False|nil)$/;
  const text = lines.join('\n'), rows = [[]];
  function push(token, kind) {
    for (const [index, part] of token.split('\n').entries()) {
      if (index) rows.push([]);
      if (!part) continue;
      const row = rows.at(-1), last = row.at(-1);
      if (last?.kind === kind) last.text += part;
      else row.push({ text: part, kind });
    }
  }
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    push(text.slice(at, match.index), '');
    const token = match[0];
    let kind = match.groups.word ? '' : Object.keys(match.groups).find(key => match.groups[key]);
    if (match.groups.word) {
      if (keywords.has(token)) kind = 'key';
      else if (value.test(token) || /^[A-Z][A-Za-z0-9_]+$/.test(token)) kind = 'type';
      else if (/^[ \t]*\(/.test(text.slice(match.index + token.length, match.index + token.length + 24))) kind = 'fn';
    }
    push(token, kind);
    at = match.index + token.length;
  }
  push(text.slice(at), '');
  return rows;
}

module.exports = { sourceTokens };
