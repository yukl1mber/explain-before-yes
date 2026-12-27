'use strict';
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parse } = require('./parse');
const { resolvePath, expandGlob, lstat, measure, isInside } = require('./files');

// ---------- wording ----------

const num = (n) => n.toLocaleString('en-US');
const count = (n, one, many = one + 's') => `${num(n)} ${n === 1 ? one : many}`;

function size(bytes) {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
  return `${bytes >= 10 || i === 0 ? Math.round(bytes) : bytes.toFixed(1)} ${units[i]}`;
}

// File names can contain anything, so don't let one fake extra lines in the message.
const clean = (name) => {
  const s = name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '?');
  return s.length > 80 ? s.slice(0, 77) + '...' : s;
};
const quote = (name) => `"${clean(name)}"`;

function list(names, max = 3) {
  const shown = names.slice(0, max).map(quote);
  const rest = names.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} and ${num(rest)} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0];
}

const CANT_TELL_DELETE =
  "This deletes files, but I can't tell which ones or how many. Before you say yes, ask Claude to list them.";
const CANT_TELL_GIT =
  "This can throw away unsaved work, but I can't tell how much. Before you say yes, ask Claude what would be lost.";

// ---------- deleting files ----------

function explainDelete(targets, ctx, { foldersToo = true } = {}) {
  if (!targets.length || targets.some((t) => t.dynamic) || !ctx.cwd) return CANT_TELL_DELETE;
  const found = new Set();
  let missing = 0;
  for (const t of targets) {
    let paths;
    if (t.glob) paths = expandGlob(t.text, ctx.cwd, ctx.shell);
    else {
      const p = resolvePath(t.text, ctx.cwd, ctx.shell);
      paths = p === null ? null : [p];
    }
    if (paths === null) return CANT_TELL_DELETE;
    for (const p of paths) {
      const st = lstat(p);
      if (!st) missing++;
      else if (foldersToo || !st.isDirectory()) found.add(p);
    }
  }
  // Skip things that sit inside another thing on the list, so nothing counts twice.
  const all = [...found];
  const tops = all.length > 2000 ? all : all.filter((p) => !all.some((q) => q !== p && isInside(p, q)));

  if (!tops.length) {
    // An earlier part of the same command might create the files first.
    return missing && ctx.earlierCommands
      ? "This deletes files that don't exist yet, so I can't count them. An earlier part of the same command may create them."
      : null;
  }

  const folders = tops.filter((p) => lstat(p)?.isDirectory());
  const files = tops.filter((p) => !folders.includes(p));
  const total = measure(tops);
  const atLeast = total.complete ? '' : 'at least ';
  const label = (p) => path.basename(p) || p;
  const lines = [];

  if (tops.length === 1 && folders.length === 1) {
    lines.push(total.files || !total.complete
      ? `This deletes the folder ${quote(label(tops[0]))} and everything in it: ${atLeast}${count(total.files, 'file')} (${size(total.bytes)}).`
      : `This deletes the folder ${quote(label(tops[0]))}. It has no files in it.`);
  } else if (tops.length === 1) {
    lines.push(`This deletes the file ${quote(label(tops[0]))} (${size(total.bytes)}).`);
  } else if (!folders.length) {
    lines.push(`This deletes ${count(files.length, 'file')} (${size(total.bytes)}): ${list(files.map(label))}.`);
  } else {
    lines.push(`This deletes ${atLeast}${count(total.files, 'file')} (${size(total.bytes)}), including everything in ${count(folders.length, 'folder')}: ${list(folders.map(label))}.`);
  }
  lines.push(tops.length === 1 && !folders.length
    ? "It won't go to the Recycle Bin or Trash, so you can't get it back from there."
    : "They won't go to the Recycle Bin or Trash, so you can't get them back from there.");

  const home = os.homedir();
  if (tops.some((p) => path.parse(p).root === p)) lines.push('STOP: this is a whole drive. Say no unless you are completely sure.');
  else if (tops.some((p) => isInside(home, p))) lines.push('STOP: this includes your whole personal folder. Say no unless you are completely sure.');
  else if (ctx.project && tops.some((p) => isInside(ctx.project, p))) lines.push('Careful: this is the whole project you are working in.');
  else if (ctx.project) {
    const outside = tops.filter((p) => !isInside(p, ctx.project));
    if (outside.length) lines.push(`Careful: this is outside the project you are working in: ${list(outside, 2)}.`);
  }
  if (missing) lines.push(`(${count(missing, 'other item')} in the command ${missing === 1 ? "doesn't" : "don't"} exist right now.)`);
  return lines.join('\n');
}

// Splits words into options and targets for rm-style commands.
function unixArgs(words) {
  const flags = [];
  const targets = [];
  let onlyTargets = false;
  for (const w of words) {
    if (!onlyTargets && w.text === '--') onlyTargets = true;
    else if (!onlyTargets && !w.dynamic && w.text.length > 1 && w.text.startsWith('-')) flags.push(w.text);
    else targets.push(w);
  }
  return { flags, targets };
}

function explainRm(words, ctx) {
  const { flags, targets } = unixArgs(words);
  if (flags.some((f) => f === '--help' || f === '--version')) return null;
  const recursive = flags.some((f) => f === '--recursive' || /^-[^-]*[rR]/.test(f));
  return explainDelete(targets, ctx, { foldersToo: recursive });
}

function explainRemoveItem(words, ctx) {
  const targets = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.dynamic || !/^-[a-z]/i.test(w.text)) { targets.push(w); continue; }
    const name = w.text.slice(1).toLowerCase();
    if (/^(whatif|wi)$/.test(name)) return null; // a practice run that deletes nothing
    if (/^(include|inc|exclude|exc|filter|fil|stream)/.test(name)) return CANT_TELL_DELETE;
    if (/^(erroraction|ea|warningaction|wa|errorvariable|ev|credential)$/.test(name)) i++;
  }
  return explainDelete(targets, ctx);
}

function explainCmdDelete(words, ctx) {
  // del /s also searches every subfolder, which we don't try to copy.
  const switches = words.filter((w) => /^\/[a-z]/i.test(w.text)).map((w) => w.text.toLowerCase());
  const targets = words.slice(1).filter((w) => !/^\/[a-z](:.*)?$/i.test(w.text));
  const isDel = /^(del|erase)$/i.test(words[0].text);
  if (isDel && switches.includes('/s')) return CANT_TELL_DELETE;
  return explainDelete(targets.map((t) => ({ ...t, dynamic: t.dynamic || /%/.test(t.text) })), ctx);
}

// ---------- git ----------

function git(cwd, args) {
  try {
    return execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], {
      cwd, encoding: 'utf8', timeout: 4000, windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
    });
  } catch { return null; }
}
const nulList = (out) => out.split('\0').filter(Boolean);

const LOST = "There's no undo for this.";

function lostEdits(names) {
  return `This throws away the unsaved changes in ${count(names.length, 'file')}: ${list(names)}.\n${LOST}`;
}

function explainGit(words, ctx) {
  let cwd = ctx.cwd;
  let i = 0;
  for (; i < words.length && words[i].text.startsWith('-'); i++) {
    if (words[i].text === '-C') {
      const dir = words[++i];
      cwd = !dir || dir.dynamic || !cwd ? null : resolvePath(dir.text, cwd, ctx.shell);
    } else if (words[i].text === '-c') i++;
    else if (/^--(git-dir|work-tree)/.test(words[i].text)) cwd = null;
  }
  const sub = words[i]?.text;
  const rest = words.slice(i + 1);
  const args = rest.map((w) => w.text);
  const has = (...names) => args.some((a) => names.includes(a));
  const short = (letter) => args.some((a) => new RegExp(`^-[a-zA-Z]*${letter}`).test(a));
  const unknown = !cwd || rest.some((w) => w.dynamic);
  const dash = args.indexOf('--');
  const plain = (dash === -1 ? args : args.slice(0, dash)).filter((a) => !a.startsWith('-'));
  const afterDash = dash === -1 ? [] : args.slice(dash + 1);
  const isVersion = (name) => git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`]) !== null;
  const diff = (extra) => {
    const out = git(cwd, ['diff', '--no-ext-diff', '--name-only', '-z', ...extra]);
    if (out === null) return CANT_TELL_GIT;
    const names = nulList(out);
    return names.length ? lostEdits(names) : null;
  };

  if (sub === 'reset') {
    if (!has('--hard')) return null;
    if (unknown) return CANT_TELL_GIT;
    const lines = [];
    const edits = diff(['HEAD', '--']);
    if (edits === CANT_TELL_GIT) return edits;
    if (edits) lines.push(edits);
    if (plain[0]) {
      if (!isVersion(plain[0])) return CANT_TELL_GIT;
      const n = Number(git(cwd, ['rev-list', '--count', `${plain[0]}..HEAD`, '--']) ?? 0);
      if (n) lines.push(`${edits ? 'It also' : 'This'} removes your last ${n === 1 ? 'saved version (commit)' : `${num(n)} saved versions (commits)`} from the project. An expert may be able to recover ${n === 1 ? 'it' : 'them'} for a while.`);
    }
    return lines.length ? lines.join('\n') : null;
  }

  if (sub === 'clean') {
    if (has('--dry-run') || short('n')) return null;
    if (!has('--force') && !short('f')) return null; // git refuses to run without -f
    if (unknown) return CANT_TELL_GIT;
    // Ask git itself for a practice run with the same options.
    const out = git(cwd, ['-c', 'core.quotePath=false', 'clean', '-n', ...args]);
    if (out === null) return CANT_TELL_GIT;
    const names = out.split('\n').filter((l) => l.startsWith('Would remove '))
      .map((l) => l.slice(13).replace(/^"(.*)"$/, '$1'));
    if (!names.length) return null;
    const total = measure(names.map((n) => path.resolve(cwd, n)));
    return `This deletes ${total.complete ? '' : 'at least '}${count(total.files, 'file')} (${size(total.bytes)}) that ${total.files === 1 ? 'was' : 'were'} never saved in Git: ${list(names)}.\n${LOST}`;
  }

  if (sub === 'restore') {
    const staged = has('--staged') || short('S');
    const worktree = has('--worktree') || short('W');
    if (staged && !worktree) return null; // only un-marks files; nothing is lost
    if (unknown || args.some((a) => /^(-s|--source|--pathspec-from-file)/.test(a))) return CANT_TELL_GIT;
    return diff([...(staged ? ['HEAD'] : []), '--', ...plain, ...afterDash]);
  }

  if (sub === 'checkout' || sub === 'switch') {
    const force = has('--force', '--discard-changes') || short('f');
    if (unknown) return force || dash !== -1 ? CANT_TELL_GIT : null;
    if (force) return diff(['HEAD', '--']);
    if (sub === 'switch' || short('b') || short('B') || has('--orphan')) return null;
    const version = plain.length && isVersion(plain[0]) ? plain[0] : null;
    const paths = [...(version ? plain.slice(1) : plain), ...afterDash];
    return paths.length ? diff([...(version ? ['HEAD'] : []), '--', ...paths]) : null;
  }

  if (sub === 'stash' && (args[0] === 'drop' || args[0] === 'clear')) {
    if (!cwd) return CANT_TELL_GIT;
    const out = git(cwd, ['stash', 'list']);
    if (out === null) return CANT_TELL_GIT;
    const n = args[0] === 'drop' ? Math.min(1, out.split('\n').filter(Boolean).length) : out.split('\n').filter(Boolean).length;
    return n ? `This deletes ${count(n, 'set')} of changes that you put aside for later (a "stash").\n${LOST}` : null;
  }
  return null;
}

// ---------- finding the risky parts of a command ----------

const PREFIXES = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{', 'time',
  'sudo', 'command', 'builtin', 'nohup', 'exec', 'rtk', 'bypass']);
const PS_REMOVE = new Set(['remove-item', 'rm', 'ri', 'del', 'erase', 'rd', 'rmdir']);
const commandName = (text) => text.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');

function explainWords(all, ctx, depth) {
  let words = all;
  while (words.length && (PREFIXES.has(words[0].text) || /^[A-Za-z_]\w*=/.test(words[0].text))) words = words.slice(1);
  if (words.length && commandName(words[0].text) === 'env') {
    words = words.slice(1);
    while (words.length && /^(-|[A-Za-z_]\w*=)/.test(words[0].text)) words = words.slice(1);
  }
  if (!words.length || words[0].dynamic) return [];
  const name = commandName(words[0].text);
  const rest = words.slice(1);
  const one = (message) => (message ? [message] : []);

  if (['cd', 'pushd', 'chdir', 'set-location', 'sl', 'push-location'].includes(name)) {
    const target = rest.find((w) => !/^-[a-z]/i.test(w.text) && w.text !== '--');
    if (!target) ctx.cwd = name === 'cd' && ctx.shell === 'bash' ? os.homedir() : ctx.cwd;
    else ctx.cwd = target.dynamic || target.glob || target.text === '-' || !ctx.cwd ? null : resolvePath(target.text, ctx.cwd, ctx.shell);
    return [];
  }
  if (name === 'popd' || name === 'pop-location') { ctx.cwd = null; return []; }

  // A shell started inside the command: look inside it too.
  if (depth < 3) {
    const at = (re) => rest.findIndex((w) => re.test(w.text));
    let inner = -1;
    let shell = ctx.shell;
    if (['bash', 'sh', 'zsh', 'dash'].includes(name)) { inner = at(/^-[a-z]*c$/); shell = 'bash'; }
    if (['powershell', 'pwsh'].includes(name)) { inner = at(/^-c(o(m(m(a(n(d)?)?)?)?)?)?$/i); shell = 'powershell'; }
    if (inner !== -1 && rest[inner + 1]) {
      const code = shell === 'bash' ? rest[inner + 1].text : rest.slice(inner + 1).map((w) => w.text).join(' ');
      return explainAll(code, { ...ctx, shell }, depth + 1);
    }
    const c = name === 'cmd' ? at(/^\/{1,2}[ck]$/i) : -1;
    if (c !== -1) {
      let sub = rest.slice(c + 1);
      if (sub.length === 1) sub = parse(sub[0].text, 'powershell')[0] ?? [];
      // Git Bash users double the slash: cmd //c del //q
      sub = sub.map((w) => ({ ...w, text: w.text.replace(/^\/\/(?=[a-z]$)/i, '/') }));
      if (sub.length && /^(del|erase|rd|rmdir)$/i.test(sub[0].text)) return one(explainCmdDelete(sub, { ...ctx, shell: 'powershell' }));
      return [];
    }
  }

  if (ctx.shell === 'powershell' && PS_REMOVE.has(name)) return one(explainRemoveItem(rest, ctx));
  if (name === 'rm' || name === 'unlink' || name === 'shred') {
    if (name === 'shred' && !rest.some((w) => /^(-[a-z]*u|--remove)/.test(w.text))) return [];
    return one(explainRm(rest, ctx));
  }
  if (name === 'git') return one(explainGit(rest, ctx));
  if (name === 'find' && rest.some((w, i) => w.text === '-delete' ||
      (/^-(exec|execdir|ok|okdir)$/.test(w.text) && commandName(rest[i + 1]?.text ?? '') === 'rm'))) return [CANT_TELL_DELETE];
  if (name === 'xargs' && rest.some((w) => commandName(w.text) === 'rm')) return [CANT_TELL_DELETE];
  return [];
}

function explainAll(command, ctx, depth = 0) {
  const messages = [];
  for (const words of parse(command, ctx.shell)) {
    messages.push(...explainWords(words, ctx, depth));
    if (!/^(cd|echo|set-location|pwd|ls)$/i.test(words[0].text)) ctx.earlierCommands = true;
  }
  return messages;
}

/**
 * Explains a command in plain words, or returns null when there is nothing to say.
 * @param {string} command
 * @param {{cwd: string, project?: string, shell?: 'bash'|'powershell'}} options
 */
function explain(command, { cwd, project = cwd, shell = 'bash' }) {
  const messages = [...new Set(explainAll(command, { cwd, project, shell, earlierCommands: false }))];
  return messages.length ? messages.join('\n\n') : null;
}

module.exports = { explain, CANT_TELL_DELETE, CANT_TELL_GIT };
