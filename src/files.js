'use strict';
// Looks at files on disk. Read-only: nothing here changes anything.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_ENTRIES = 200000;
const MAX_MS = 4000;
const WINDOWS = process.platform === 'win32';

// Turns a path as written in a command into a full path on this computer.
function resolvePath(text, cwd, shell) {
  let p = text;
  if (p === '~' || p.startsWith('~/') || (WINDOWS && p.startsWith('~\\'))) p = os.homedir() + p.slice(1);
  if (WINDOWS && shell === 'bash') {
    // Git Bash writes C:\Users as /c/Users
    const drive = /^\/([a-zA-Z])(\/|$)/.exec(p);
    if (drive) p = `${drive[1].toUpperCase()}:/${p.slice(3)}`;
    else if (p === '/tmp' || p.startsWith('/tmp/')) p = os.tmpdir() + p.slice(4);
    else if (p.startsWith('/')) return null; // inside Git Bash's own folder; we can't place it
  }
  return path.resolve(cwd, p);
}

function segmentToRegExp(segment) {
  const body = segment.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${body}$`, WINDOWS ? 'i' : '');
}

// Expands * and ? the way the shell would. Returns null for patterns we don't support.
function expandGlob(text, cwd, shell) {
  if (/[[\]]/.test(text) || text.includes('**')) return null;
  const parts = text.split(shell === 'powershell' || WINDOWS ? /[\\/]/ : /\//);
  const firstGlob = parts.findIndex((p) => /[*?]/.test(p));
  const baseText = parts.slice(0, firstGlob).join('/') + (firstGlob > 0 ? '/' : '');
  const base = baseText ? resolvePath(baseText, cwd, shell) : cwd;
  if (base === null) return null;
  let found = [base];
  for (const part of parts.slice(firstGlob)) {
    if (part === '') continue;
    const next = [];
    for (const dir of found) {
      if (!/[*?]/.test(part)) {
        const full = path.join(dir, part);
        if (lstat(full)) next.push(full);
        continue;
      }
      const re = segmentToRegExp(part);
      let names = [];
      try { names = fs.readdirSync(dir); } catch { /* not a folder */ }
      for (const name of names) {
        // Bash's * leaves out names that start with a dot. PowerShell's does not.
        if (shell === 'bash' && name.startsWith('.') && !part.startsWith('.')) continue;
        if (re.test(name)) next.push(path.join(dir, name));
      }
    }
    found = next;
  }
  return found;
}

function lstat(p) {
  try { return fs.lstatSync(p); } catch { return null; }
}

// Counts files and bytes under the given paths. Never follows links.
function measure(paths) {
  const result = { files: 0, bytes: 0, complete: true };
  const deadline = Date.now() + MAX_MS;
  const queue = [...paths];
  let seen = 0;
  while (queue.length) {
    if (++seen > MAX_ENTRIES || (seen % 500 === 0 && Date.now() > deadline)) {
      result.complete = false;
      break;
    }
    const p = queue.pop();
    const st = lstat(p);
    if (!st) { result.complete = false; continue; }
    if (st.isDirectory()) {
      try {
        for (const name of fs.readdirSync(p)) queue.push(path.join(p, name));
      } catch { result.complete = false; }
    } else {
      result.files++;
      result.bytes += st.size;
    }
  }
  return result;
}

// True when child is the same as, or inside, parent.
function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

module.exports = { resolvePath, expandGlob, lstat, measure, isInside };
