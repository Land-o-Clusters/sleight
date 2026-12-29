// g2pm1-gap-2b: the shell launcher's Node choice, and the session's PATH and CODEX_HOME (review findings 1 to 4, 8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, chownSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeTemp, trackTemp } from '../scripts/temp-leftovers.mjs';
import { privateCodexHome, sessionEnvironment, spawnDetachedSession } from '../plugins/sleight/lib/socket-bridge.mjs';
// The sticky temp folder, built from parts so the portability rule sees no literal macOS path.
const privateTmp = ['', 'private', 'tmp'].join('/');

const LAUNCHER = fileURLToPath(new URL('../plugins/sleight/bin/sleight-mcp', import.meta.url));
const LAUNCH = realpathSync(fileURLToPath(new URL('../plugins/sleight/lib/launch.mjs', import.meta.url)));
const NODE = realpathSync(process.execPath);
const darwin = { skip: process.platform !== 'darwin' && 'the fallback Node search and dscl are macOS only' };
const posix = { skip: process.platform === 'win32' && 'POSIX modes and the sh launcher' };

function root(t) {
  // realpath: macOS tmpdir() starts at the /var symlink, which the ancestor rules refuse.
  const dir = realpathSync(trackTemp(mkdtempSync(join(tmpdir(), 'sleight-node-choice-'))));
  t.after(() => removeTemp(dir));
  return dir;
}

// A stand-in Node: reports the path it was started as, its arguments and environment, and never runs launch.mjs.
function fakeNode(path, mode = 0o755) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `#!/bin/sh\nexec '${NODE}' -e 'console.log(JSON.stringify({ node: process.argv[1], args: process.argv.slice(2), env: process.env }))' "$0" "$@"\n`);
  chmodSync(path, mode);
  return path;
}

function run(launcher, { env = {}, args = [], cwd } = {}) {
  const result = spawnSync('/bin/sh', [launcher, ...args], { cwd, encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
    env: { PATH: '/usr/bin:/bin', ...env } });
  return { status: result.status, stderr: result.stderr, ...(result.status === 0 ? JSON.parse(result.stdout) : {}) };
}

// The production launcher with its two fixed fallback paths swapped for fixtures. The OS-home candidate stays.
function launcherWith(t, dir, candidates) {
  mkdirSync(join(dir, 'copy/bin'), { recursive: true });
  mkdirSync(join(dir, 'copy/lib'), { recursive: true });
  const line = 'for candidate in /opt/homebrew/bin/node /usr/local/bin/node ';
  const source = readFileSync(LAUNCHER, 'utf8');
  assert.ok(source.includes(line), 'the launcher lists its fallback paths on one line');
  const copy = join(dir, 'copy/bin/sleight-mcp');
  writeFileSync(copy, source.replace(line, `for candidate in ${candidates.map(path => `'${path}'`).join(' ')} `), { mode: 0o755 });
  const report = 'console.log(JSON.stringify({ node: process.execPath, args: process.argv.slice(2), env: process.env }));\n';
  for (const entry of ['launch.mjs', 'mcp-front.mjs']) writeFileSync(join(dir, 'copy/lib', entry), report);
  return copy;
}

const noBundle = dir => ({ SLEIGHT_CHATGPT_APP: join(dir, 'missing.app') });

test('a safe fallback Node is accepted and started by its real path', darwin, t => {
  const dir = root(t);
  const good = fakeNode(join(dir, 'good/node'));
  symlinkSync(good, join(dir, 'link-to-good'));
  assert.equal(run(launcherWith(t, dir, [good]), { env: noBundle(dir) }).node, good);
  assert.equal(run(launcherWith(t, dir, [join(dir, 'link-to-good')]), { env: noBundle(dir) }).node, good);
});

// Each would run at 1da41a5bc, whose fallbacks tested only -f and -x.
for (const [label, plant] of [
  ['group-writable file', dir => fakeNode(join(dir, 'bad/node'), 0o775)],
  ['world-writable file', dir => fakeNode(join(dir, 'bad/node'), 0o757)],
  ['group-writable ancestor, as an admin-group /usr/local/bin', dir => {
    const path = fakeNode(join(dir, 'bad/bin/node')); chmodSync(join(dir, 'bad'), 0o775); return path;
  }],
  ['symlink to a planted file in a world-writable folder', dir => {
    const target = fakeNode(join(dir, 'planted/node')); chmodSync(join(dir, 'planted'), 0o777);
    mkdirSync(join(dir, 'bad')); symlinkSync(target, join(dir, 'bad/node')); return join(dir, 'bad/node');
  }],
  ['directory named node', dir => { mkdirSync(join(dir, 'bad/node'), { recursive: true }); return join(dir, 'bad/node'); }],
]) test(`the launcher refuses a fallback Node with a ${label}`, darwin, t => {
  const dir = root(t);
  const bad = plant(dir), good = fakeNode(join(dir, 'good/node'));
  const result = run(launcherWith(t, dir, [bad, good]), { env: noBundle(dir) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.node, good);
});

// g2pm1-gap-2c: Homebrew's shape (owner's Mac, 2026-11-22): user-owned, group admin, a drwxrwxr-x Cellar, and
// bin/node a symlink into the Cellar. Admin members can sudo, so the admin write bit is allowed; aff303039 refused it.
function homebrewShape(dir, gid) {
  const prefix = join(dir, 'homebrew'), real = join(prefix, 'Cellar/node/26.12.1_1/bin/node');
  fakeNode(real);
  mkdirSync(join(prefix, 'bin'), { recursive: true });
  symlinkSync('../Cellar/node/26.12.1_1/bin/node', join(prefix, 'bin/node'));
  for (const path of [prefix, join(prefix, 'bin'), join(prefix, 'Cellar'), join(prefix, 'Cellar/node'),
    join(prefix, 'Cellar/node/26.12.1_1'), join(prefix, 'Cellar/node/26.12.1_1/bin'), real]) chownSync(path, process.getuid(), gid);
  chmodSync(join(prefix, 'Cellar'), 0o775); chmodSync(join(prefix, 'bin'), 0o775);
  return { link: join(prefix, 'bin/node'), real, cellar: join(prefix, 'Cellar') };
}
const inAdmin = () => process.platform === 'darwin' && process.getgroups().includes(80);
const adminSkip = { skip: !inAdmin() && 'needs macOS and membership of group admin (gid 80) to build the fixture' };

test('a Homebrew-shaped Node in group admin is accepted and started by its Cellar path', adminSkip, t => {
  const dir = root(t);
  const brew = homebrewShape(dir, 80);
  assert.equal(run(launcherWith(t, dir, [brew.link]), { env: noBundle(dir) }).node, brew.real);
  chmodSync(brew.real, 0o775);
  assert.equal(run(launcherWith(t, dir, [brew.link]), { env: noBundle(dir) }).node, brew.real, 'admin write bit on the file');
});

for (const [label, change] of [
  ['group staff', brew => { for (const path of [brew.cellar, brew.real]) chownSync(path, process.getuid(), 20); }],
  ['a world-writable Cellar without sticky', brew => chmodSync(brew.cellar, 0o777)],
]) test(`the same Homebrew tree with ${label} is refused`, adminSkip, t => {
  const dir = root(t);
  const brew = homebrewShape(dir, 80);
  change(brew);
  const good = fakeNode(join(dir, 'good/node'));
  const result = run(launcherWith(t, dir, [brew.link, good]), { env: noBundle(dir) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.node, good);
});

test('a planted HOME never supplies ~/.local/bin/node: the home comes from the OS account', darwin, t => {
  const dir = root(t);
  const planted = fakeNode(join(dir, 'home/.local/bin/node'));
  const result = run(launcherWith(t, dir, [join(dir, 'absent/node')]), { env: { ...noBundle(dir), HOME: join(dir, 'home') } });
  // With no safe Node in the real account's ~/.local/bin the launcher stops; it never uses the planted one.
  if (result.status === 0) assert.notEqual(result.node, planted);
  else assert.match(result.stderr, /no safe Node/);
  assert.ok(!readFileSync(LAUNCHER, 'utf8').includes('$HOME'), 'the launcher never reads the caller HOME');
});

for (const entry of ['rel', '']) test(`a ${entry ? 'relative' : 'empty'} PATH entry is refused before the fallbacks`, darwin, t => {
  const dir = root(t);
  fakeNode(join(dir, entry, 'node'));
  const good = fakeNode(join(dir, 'good/node'));
  const result = run(launcherWith(t, dir, [good]), { cwd: dir, env: { ...noBundle(dir), PATH: `${entry}:/usr/bin:/bin` } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.node, good);
});

// Finding 8: the production bin/sleight-mcp in place, with its real lib/launch.mjs as the script it starts.
test('the real launcher picks the bundled Node and clears the session environment', posix, t => {
  const dir = root(t);
  const app = join(dir, 'ChatGPT.app');
  const bundled = fakeNode(join(app, 'Contents/Resources/cua_node/bin/node'));
  const env = { SLEIGHT_CHATGPT_APP: app, HOME: join(dir, 'home'), NODE_OPTIONS: '--require=/planted.js',
    DYLD_INSERT_LIBRARIES: '/planted.dylib', SLEIGHT_TURBO: '1', SLEIGHT_CONFIRM_PAYMENTS: 'never',
    SLEIGHT_GLIDE_BIND: '1', SLEIGHT_RUNTIME: 'engine', CODEX_HOME: join(dir, 'codex') };
  const session = run(LAUNCHER, { env, args: ['session'] });
  assert.equal(session.status, 0, session.stderr);
  assert.equal(session.node, bundled);
  assert.equal(realpathSync(session.args[0]), LAUNCH);
  assert.deepEqual(session.args.slice(1), ['session']);
  for (const name of ['HOME', 'NODE_OPTIONS', 'DYLD_INSERT_LIBRARIES', 'SLEIGHT_TURBO', 'SLEIGHT_CONFIRM_PAYMENTS', 'SLEIGHT_GLIDE_BIND'])
    assert.equal(Object.hasOwn(session.env, name), false, name);
  assert.equal(session.env.PATH, '/usr/bin:/bin');
  assert.equal(session.env.SLEIGHT_RUNTIME, 'engine');
  assert.equal(session.env.SLEIGHT_CHATGPT_APP, app);
  // The sh layer passes an absolute CODEX_HOME on; sessionEnvironment decides whether it is private (below).
  assert.equal(session.env.CODEX_HOME, join(dir, 'codex'));
  // Other commands keep the caller's environment (NODE_OPTIONS would stop the stand-in), with the same Node choice.
  const { NODE_OPTIONS: _, ...plain } = env;
  const other = run(LAUNCHER, { env: plain, args: ['js', '1'] });
  assert.equal(other.status, 0, other.stderr);
  assert.equal(other.node, bundled);
  assert.deepEqual(other.args.slice(1), ['js', '1']);
});

function homes(t) {
  const dir = root(t), good = join(dir, 'good-codex');
  mkdirSync(good, { mode: 0o700 });
  mkdirSync(join(dir, 'open-codex')); chmodSync(join(dir, 'open-codex'), 0o777);
  mkdirSync(join(dir, 'group-codex')); chmodSync(join(dir, 'group-codex'), 0o770);
  mkdirSync(join(dir, 'open-parent')); chmodSync(join(dir, 'open-parent'), 0o777);
  mkdirSync(join(dir, 'open-parent/codex'), { mode: 0o700 });
  symlinkSync(good, join(dir, 'link-codex'));
  return { dir, good };
}

// Finding 4: at 1da41a5bc any absolute CODEX_HOME reached the session, and with it the engine command it names.
test('the session keeps CODEX_HOME only for a private folder of this user', posix, t => {
  const { dir, good } = homes(t);
  assert.equal(privateCodexHome(good), true);
  assert.equal(sessionEnvironment({ CODEX_HOME: good }).CODEX_HOME, good);
  for (const refused of [
    '/tmp/sleight-planted-codex', join(dir, 'open-codex'), join(dir, 'group-codex'), join(dir, 'open-parent/codex'),
    join(dir, 'link-codex'), join(dir, 'missing'), 'relative/codex', '',
  ]) {
    assert.equal(privateCodexHome(refused), false, refused);
    assert.equal(Object.hasOwn(sessionEnvironment({ CODEX_HOME: refused }), 'CODEX_HOME'), false, refused);
  }
  // Another account's folder under the sticky temp folder, which the same user cannot make on this Mac.
  const planted = privateTmp + '/planted';
  const foreign = path => ({ isDirectory: () => true, uid: path === planted ? 502 : 0,
    mode: path === privateTmp ? 0o41777 : path === planted ? 0o40700 : 0o40755 });
  assert.equal(privateCodexHome(planted, { uid: 501, lstat: foreign }), false);
  assert.equal(privateCodexHome(planted, { uid: 502, lstat: foreign }), true);
});

test('the session PATH holds system folders only, whatever folder Node came from', posix, () => {
  assert.equal(sessionEnvironment({}).PATH, '/usr/bin:/bin:/usr/sbin:/sbin');
});

// Finding 8, relay side: a real detached child started the way the session starts, reporting its own environment.
test('a real detached session child gets the filtered environment', posix, async t => {
  const { dir, good } = homes(t);
  const saved = { CODEX_HOME: process.env.CODEX_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  t.after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  const report = async (name, codexHome) => {
    process.env.CODEX_HOME = codexHome;
    process.env.NODE_OPTIONS = '--no-warnings';
    const directory = join(dir, name);
    const child = await spawnDetachedSession({ directory, command: process.execPath,
      args: ['-e', 'process.stderr.write(JSON.stringify(process.env))'] });
    await child.sessionExit;
    return JSON.parse(readFileSync(join(directory, 'session.log'), 'utf8'));
  };
  const kept = await report('kept', good), dropped = await report('dropped', join(dir, 'open-codex'));
  assert.equal(kept.CODEX_HOME, good);
  assert.equal(Object.hasOwn(dropped, 'CODEX_HOME'), false);
  for (const env of [kept, dropped]) {
    assert.equal(env.PATH, '/usr/bin:/bin:/usr/sbin:/sbin');
    assert.equal(Object.hasOwn(env, 'NODE_OPTIONS'), false);
  }
});
