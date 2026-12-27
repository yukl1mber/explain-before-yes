'use strict';
// Splits a shell command line into simple commands. It never runs anything.
// Each word is { text, dynamic, glob }. "dynamic" means the real value is only
// known when the command runs (variables, command output), so we must not guess.

function stripHeredocs(src) {
  const out = [];
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const m = /(?:^|[^<])<<(-?)\s*(['"]?)([A-Za-z_]\w*)\2/.exec(lines[i]);
    if (!m) continue;
    const isEnd = (l) => (m[1] ? l.replace(/^\t+/, '') : l).trimEnd() === m[3];
    const end = lines.findIndex((l, j) => j > i && isEnd(l));
    if (end !== -1) i = end;
  }
  return out.join('\n');
}

function parse(source, shell) {
  const ps = shell === 'powershell';
  const src = ps ? source : stripHeredocs(source);
  const esc = ps ? '`' : '\\';
  const commands = [];
  let words = [];
  let word = null;
  let skipNext = false; // the next word is a redirect target such as /dev/null
  let i = 0;

  const start = () => (word ??= { text: '', dynamic: false, glob: false });
  const endWord = () => {
    if (word) {
      if (skipNext) skipNext = false;
      else words.push(word);
    }
    word = null;
  };
  const endCommand = () => {
    endWord();
    skipNext = false;
    if (words.length) commands.push(words);
    words = [];
  };
  // Skips "( ... )" starting at the opening bracket.
  const skipParens = () => {
    let depth = 0;
    for (; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')' && --depth === 0) { i++; return; }
    }
  };
  const dollar = () => {
    start().dynamic = true;
    word.text += '$';
    i++;
    if (src[i] === '(') skipParens();
    else if (src[i] === '{') {
      while (i < src.length && src[i] !== '}') word.text += src[i++];
      if (i < src.length) word.text += src[i++];
    }
  };

  while (i < src.length) {
    const c = src[i];
    if (c === esc && i + 1 < src.length) {
      if (src[i + 1] === '\n') i += 2;
      else if (src[i + 1] === '\r' && src[i + 2] === '\n') i += 3;
      else { start().text += src[i + 1]; i += 2; }
    } else if (c === "'") {
      start();
      i++;
      while (i < src.length) {
        if (src[i] === "'") {
          if (ps && src[i + 1] === "'") { word.text += "'"; i += 2; continue; }
          break;
        }
        word.text += src[i++];
      }
      i++;
    } else if (c === '"') {
      start();
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === esc && (ps || '"\\$`\n'.includes(src[i + 1]))) {
          word.text += src[i + 1] ?? '';
          i += 2;
        } else if (src[i] === '$') dollar();
        else if (!ps && src[i] === '`') { word.dynamic = true; i++; }
        else word.text += src[i++];
      }
      i++;
    } else if (c === '$') dollar();
    else if (!ps && c === '`') {
      start().dynamic = true;
      i++;
      while (i < src.length && src[i] !== '`') i++;
      i++;
    } else if (c === '#' && !word) {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '>' || c === '<' || (c === '&' && src[i + 1] === '>')) {
      if (word && /^[\d*]$/.test(word.text)) word = null;
      else endWord();
      if (c === '&') i++;
      while (src[i] === '>' || src[i] === '<') i++;
      if (src[i] === '&') {
        i++;
        while (/[\d-]/.test(src[i] ?? '')) i++;
      } else skipNext = true;
    } else if (c === '|' || c === '\n' || c === ';' || c === '&' || c === '(' || c === ')' ||
               (ps && (c === '{' || c === '}'))) {
      endCommand();
      i++;
    } else if (/\s/.test(c)) {
      endWord();
      i++;
    } else if (ps && c === ',') {
      endWord();
      i++;
    } else {
      start().text += c;
      if (c === '*' || c === '?' || c === '[') word.glob = true;
      if (!ps && c === '{' && /^\{[^}\s]*(,|\.\.)/.test(src.slice(i))) word.dynamic = true;
      i++;
    }
  }
  endCommand();
  return commands;
}

module.exports = { parse };
