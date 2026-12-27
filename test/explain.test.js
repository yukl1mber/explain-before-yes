'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { explain, CANT_TELL_DELETE, CANT_TELL_GIT } = require('../src/explain');

const WINDOWS = process.platform === 'win32';

// Every test gets its own throwaway folder with fake files.
function sandbox(t) {
  const outer = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eby-')));
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));
  const dir = path.join(outer, 'project');
  fs.mkdirSync(path.join(dir, 'photos', 'old'), { recursive: true });
  for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(dir, 'photos', 'old', `p${i}.jpg`), 'x'.repeat(100));
  fs.writeFileSync(path.join(dir, 'photos', 'keep.jpg'), 'x');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'aaa');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'bbb');
  fs.writeFileSync(path.join(dir, '.hidden.txt'), 'h');
  fs.writeFileSync(path.join(dir, 'my notes.txt'), 'n');
  fs.writeFileSync(path.join(outer, 'outside.txt'), 'o');
  const sh = (c, extra) => explain(c, { cwd: dir, ...extra });
  const ps = (c) => explain(c, { cwd: dir, shell: 'powershell' });
  return { dir, outer, sh, ps };
}

function repo(t) {
  const s = sandbox(t);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd: s.dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('add', 'a.txt', 'b.txt');
  git('commit', '-qm', 'one');
  return { ...s, git };
}

test('a folder: real file count and size', (t) => {
  const { sh } = sandbox(t);
  const m = sh('rm -rf photos/old');
  assert.match(m, /folder "old" and everything in it: 12 files \(1\.2 KB\)/);
  assert.match(m, /won't go to the Recycle Bin/);
});

test('single file, quoted name, several files', (t) => {
  const { sh } = sandbox(t);
  assert.match(sh('rm a.txt'), /the file "a\.txt" \(3 bytes\)/);
  assert.match(sh('rm "my notes.txt"'), /"my notes\.txt"/);
  assert.match(sh('rm my\\ notes.txt'), /"my notes\.txt"/);
  assert.match(sh('rm a.txt b.txt'), /2 files \(6 bytes\): "a\.txt" and "b\.txt"/);
});

test('nothing is counted twice', (t) => {
  const { sh } = sandbox(t);
  assert.match(sh('rm -rf photos photos/old photos/old/p1.jpg'), /13 files/);
});

test('* follows each shell\'s rules for hidden files', (t) => {
  const { sh, ps } = sandbox(t);
  assert.match(sh('rm *.txt'), /3 files/);
  assert.match(ps('Remove-Item *.txt'), /4 files/);
  assert.match(sh('rm "*.txt" a.txt'), /the file "a\.txt"/); // quoted * is not a wildcard
});

test('follows cd, and gives up when it cannot', (t) => {
  const { sh } = sandbox(t);
  assert.match(sh('cd photos && rm -r old'), /12 files/);
  assert.equal(sh('cd "$X" && rm -r old'), CANT_TELL_DELETE);
});

test('never guesses', (t) => {
  const { sh, ps } = sandbox(t);
  for (const c of ['rm -rf "$DIR"', 'rm -rf $(cat list)', 'rm `cat list`', 'rm {a,b}.txt', 'rm **/*.txt', 'find . -name "*.jpg" -delete',
    'find . -exec rm {} \\;', 'ls | xargs rm -f', 'for f in *; do rm "$f"; done']) assert.equal(sh(c), CANT_TELL_DELETE, c);
  for (const c of ['Get-ChildItem | Remove-Item', 'Remove-Item $x', 'Get-ChildItem | ForEach-Object { Remove-Item $_ }',
    'Remove-Item * -Include *.txt']) assert.equal(ps(c), CANT_TELL_DELETE, c);
});

test('PowerShell and cmd', (t) => {
  const { sh, ps } = sandbox(t);
  assert.match(ps('Remove-Item -Recurse -Force .\\photos\\old'.replaceAll('\\', path.sep)), /12 files/);
  assert.match(ps('Remove-Item -Path a.txt,b.txt -ErrorAction SilentlyContinue'), /2 files/);
  assert.equal(ps('Remove-Item a.txt -WhatIf'), null);
  assert.match(sh('powershell -NoProfile -Command "Remove-Item a.txt"'), /"a\.txt"/);
  assert.match(sh('cmd //c "rd /s /q photos"'), /13 files/);
  assert.match(sh('cmd /c del /q a.txt'), /"a\.txt"/);
});

test('finds deletes hidden inside longer commands', (t) => {
  const { sh } = sandbox(t);
  for (const c of ['npm test; rm a.txt', 'true && sudo rm a.txt', 'bash -c "rm a.txt"', '(rm a.txt)', 'rm a.txt 2>/dev/null', 'rm a.txt >log 2>&1',
    'FOO=1 rm a.txt', '/bin/rm a.txt', 'if true; then rm a.txt; fi']) assert.match(sh(c) ?? '', /the file "a\.txt"/, c);
});

test('stays quiet when nothing is deleted', (t) => {
  const { sh } = sandbox(t);
  for (const c of ['ls', 'echo "rm -rf photos"', "git commit -m 'rm a.txt'", 'npm run rm', '# rm a.txt', 'rm missing.txt', 'rm photos',
    'cat <<EOF\nrm a.txt\nEOF', 'rm --help']) assert.equal(sh(c), null, c);
  assert.match(sh('cat <<EOF\nhi\nEOF\nrm a.txt'), /"a\.txt"/);
  assert.match(sh('make && rm out.bin'), /don't exist yet/);
});

test('extra warnings for big or surprising places', (t) => {
  const { sh, dir, outer } = sandbox(t);
  assert.match(sh('rm ../outside.txt'), /outside the project/);
  assert.match(sh(`rm -rf "${dir.replaceAll('\\', '/')}"`), /whole project/);
  assert.doesNotMatch(sh('rm a.txt'), /Careful|STOP/);
  // A pretend home folder, so the test never scans the real one.
  const key = WINDOWS ? 'USERPROFILE' : 'HOME';
  const old = process.env[key];
  process.env[key] = outer;
  try { assert.match(sh('rm -rf ~'), /STOP: this includes your whole personal folder/); } finally { process.env[key] = old; }
});

test('a tricky file name cannot add fake lines', { skip: WINDOWS }, (t) => {
  const { sh, dir } = sandbox(t);
  fs.writeFileSync(path.join(dir, 'x\nThis is safe.zip'), '');
  assert.match(sh('rm *.zip'), /"x\?This is safe\.zip"/);
});

test('does not follow links to other folders', (t) => {
  const { sh, dir, outer } = sandbox(t);
  fs.mkdirSync(path.join(outer, 'big'));
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(outer, 'big', `${i}`), '');
  fs.mkdirSync(path.join(dir, 'links'));
  fs.symlinkSync(path.join(outer, 'big'), path.join(dir, 'links', 'l'), 'junction');
  assert.match(sh('rm -rf links'), /1 file /);
});

test('git: throwing away edits', (t) => {
  const { sh, dir, git } = repo(t);
  for (const c of ['git reset --hard', 'git checkout -- a.txt', 'git restore .', 'git checkout .', 'git checkout -f main']) assert.equal(sh(c), null, c);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'changed');
  for (const c of ['git reset --hard', 'git reset --hard HEAD', 'git checkout -- a.txt', 'git checkout a.txt', 'git checkout .', 'git restore a.txt',
    'git checkout -f main', 'git switch --discard-changes main', `git -C . reset --hard`]) assert.match(sh(c) ?? '', /unsaved changes in 1 file: "a\.txt"/, c);
  for (const c of ['git reset', 'git restore --staged a.txt', 'git checkout -b new', 'git checkout main', 'git checkout -- b.txt', 'git status']) assert.equal(sh(c), null, c);
  assert.equal(sh('git reset --hard $REF'), CANT_TELL_GIT);
  git('commit', '-qam', 'two');
  assert.match(sh('git reset --hard HEAD~1'), /This removes your last saved version/);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'changed');
});

test('git: clean and stash', (t) => {
  const { sh, dir, git } = repo(t);
  assert.match(sh('git clean -fd'), /15 files .* never saved in Git/);
  assert.match(sh('git clean -f'), /2 files/);
  assert.equal(sh('git clean -nfd'), null);
  assert.ok(fs.existsSync(path.join(dir, 'photos', 'keep.jpg'))); // explaining must not delete
  assert.equal(sh('git stash clear'), null);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'changed');
  git('stash');
  assert.match(sh('git stash drop'), /1 set of changes/);
});

test('the hook speaks Claude Code\'s format', (t) => {
  const { dir } = sandbox(t);
  const run = (event) => spawnSync(process.execPath, [path.join(__dirname, '../src/hook.js')], { input: typeof event === 'string' ? event : JSON.stringify({ cwd: dir, tool_name: 'Bash', ...event }), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir } });
  const ask = JSON.parse(run({ tool_input: { command: 'rm a.txt' } }).stdout).hookSpecificOutput;
  assert.equal(ask.permissionDecision, 'ask');
  assert.match(ask.permissionDecisionReason, /a\.txt/);
  assert.match(JSON.parse(run({ permission_mode: 'bypassPermissions', tool_input: { command: 'rm a.txt' } }).stdout).systemMessage, /a\.txt/);
  for (const e of [{ tool_input: { command: 'ls' } }, { tool_input: {} }, 'not json']) {
    const r = run(e);
    assert.equal(r.stdout, '');
    assert.equal(r.status, 0);
  }
  assert.ok(fs.existsSync(path.join(dir, 'a.txt')));
});
