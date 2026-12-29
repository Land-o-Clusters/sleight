import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { CHARACTER_ROWS, characterDecision } from '../plugins/sleight/lib/hand/character-decisions.mjs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { readPermissions, createPermissionCheck } from '../plugins/sleight/lib/permissions.mjs';
import { loadPreapproved, listPreapproved, livePreapproved } from '../plugins/sleight/lib/preapproved.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

function bank(t) {
  const dir = fs.realpathSync(trackTemp(fs.mkdtempSync(join(tmpdir(), 'sleight-sa1d-'))));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function readerFixture(t) {
  const dir = bank(t), folder = join(dir, 'Library/Application Support/sleight');
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const permissions = join(folder, 'permissions.json'), approved = join(folder, 'preapproved.json');
  fs.writeFileSync(permissions, JSON.stringify({ version: 1, apps: [], sites: ['https://example.test'] }), { mode: 0o600 });
  fs.writeFileSync(approved, JSON.stringify({ version: 1, apps: [{ app: 'Fixture', riskLevel: 'low' }] }), { mode: 0o600 });
  const fixed = join(userInfo().homedir, 'Library/Application Support/sleight/preapproved.json');
  const io = { ...fs, realpathSync: path => path === fixed ? fixed : fs.realpathSync(path) };
  for (const method of ['lstatSync', 'openSync']) io[method] = (path, ...args) => fs[method](path === fixed ? approved : path, ...args);
  return { dir, permissions, approved, io };
}
test('SA1D F22: permissions rejects real hard links and notices a new alias mid-session', t => {
  const { dir, permissions } = readerFixture(t);
  assert.equal(readPermissions(permissions).state, 'ok');
  const check = createPermissionCheck({ path: permissions });
  assert.equal(check.state().state, 'ok');
  fs.linkSync(permissions, join(dir, 'alias'));
  assert.equal(fs.lstatSync(permissions).nlink, 2);
  assert.equal(readPermissions(permissions).state, 'unsafe');
  assert.equal(check.state().state, 'unsafe');
  fs.unlinkSync(join(dir, 'alias'));
  assert.equal(check.state().state, 'ok');
});
test('SA1D F22: preapproval startup, listing and live reads reject real hard links', t => {
  const { dir, approved, io } = readerFixture(t);
  const initial = loadPreapproved(io);
  assert.equal(initial.allows('Fixture', 'low'), true);
  const live = livePreapproved(initial, { io, file: approved, load: () => loadPreapproved(io) });
  assert.equal(listPreapproved({ home: dir }).length, 1);
  fs.linkSync(approved, join(dir, 'alias'));
  assert.throws(() => loadPreapproved(io), /link/i);
  assert.throws(() => listPreapproved({ home: dir }), /link/i);
  assert.equal(live.allows('Fixture', 'low'), false);
});
test('SA1D F22: preapproval validates nlink again after opening', t => {
  const { io } = readerFixture(t), original = io.fstatSync;
  io.fstatSync = fd => { const info = original(fd); info.nlink = 2; return info; };
  assert.throws(() => loadPreapproved(io), /link/i);
});

// Exercise the production trace function without starting an engine, app or worker.
const launchSource = fs.readFileSync(new URL('../plugins/sleight/lib/launch.mjs', import.meta.url), 'utf8');
function traceFactory(source = launchSource, overrides = {}) {
  const body = source.slice(source.indexOf('function traceTo('), source.indexOf('\nexport function approvalLogging'));
  assert.match(body, /^function traceTo\(/);
  const { default: ignored, ...filesystem } = fs;
  const bindings = { ...filesystem, CHARACTER_ROWS, characterDecision, join, homedir: () => '/unused', process: { pid: process.pid, getuid: () => process.getuid(), stderr: { write() {} } }, ...overrides };
  return Function(...Object.keys(bindings), body + '\nreturn traceTo;')(...Object.values(bindings));
}
const engineSource = fs.readFileSync(new URL('../plugins/sleight/lib/legacy-engine/start.mjs', import.meta.url), 'utf8');
function loggingBeforeStartup(source) {
  const run = source.slice(source.indexOf('  await recoverClipboard();'));
  assert.ok(run.indexOf('logging(preapproved)') > 0 && run.indexOf('logging(preapproved)') < run.indexOf('const prepared = shellRoute'),
    'the relay exclusively creates its trace before startup can fork a trace-writing worker');
}
test('SA1D trace: exclusive creation precedes startup workers', () => loggingBeforeStartup(engineSource));
test('SA1D broken variant caught: trace initialization after worker startup', () => {
  const block = 'const { trace, grantAudit } = logging(preapproved);';
  const mutant = replaceOnce(engineSource, block, '').replace('directBrowser = prepared.directBrowser;', block + '\n  directBrowser = prepared.directBrowser;');
  assert.throws(() => loggingBeforeStartup(mutant), { code: 'ERR_ASSERTION' });
});
test('SA1D trace: creates a 0700 directory and 0600 file even under a permissive umask', t => {
  const dir = join(bank(t), 'trace'), previous = process.umask(0);
  try {
    const trace = traceFactory()(dir);
    trace('sent', { secret: 'fixture' });
    assert.equal(fs.lstatSync(dir).mode & 0o777, 0o700);
    const file = join(dir, `trace-${process.pid}.jsonl`);
    assert.equal(fs.lstatSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).msg.secret, 'fixture');
  } finally { process.umask(previous); }
});
test('SA1D trace: existing files and symlinks refuse instead of appending', t => {
  for (const symlink of [false, true]) {
    const dir = bank(t), file = join(dir, `trace-${process.pid}.jsonl`), target = join(dir, 'target');
    fs.writeFileSync(target, 'private fixture', { mode: 0o600 });
    if (symlink) fs.symlinkSync(target, file); else fs.writeFileSync(file, 'existing', { mode: 0o600 });
    assert.throws(() => { const trace = traceFactory()(dir); trace('sent', {}); });
    assert.equal(fs.readFileSync(target, 'utf8'), 'private fixture');
    if (!symlink) assert.equal(fs.readFileSync(file, 'utf8'), 'existing');
  }
});
test('SA1D trace: tightens an owned directory and refuses a symlinked directory', t => {
  const root = bank(t), dir = join(root, 'Library', 'Logs', 'sleight'), link = join(root, 'link');
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 }); fs.symlinkSync(dir, link);
  assert.equal(typeof traceFactory(launchSource, { homedir: () => root })('1'), 'function');
  assert.equal(fs.lstatSync(dir).mode & 0o777, 0o700);
  assert.throws(() => traceFactory()(link));
});

function replaceOnce(source, before, after) {
  assert.ok(before instanceof RegExp ? before.test(source) : source.includes(before), `mutation precondition: ${before}`);
  if (before instanceof RegExp) before.lastIndex = 0;
  return source.replace(before, after);
}
async function moduleVariant(url, before, after) {
  const source = replaceOnce(fs.readFileSync(url, 'utf8'), before, after)
    .replace(/(from\s+['"])(\.[^'"]+)(['"])/g, (_, lead, path, tail) => lead + new URL(path, url).href + tail);
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
}
test('SA1D broken variant caught: F22 permission reader without nlink', async t => {
  const { dir, permissions } = readerFixture(t);
  fs.linkSync(permissions, join(dir, 'alias'));
  const mutant = await moduleVariant(new URL('../plugins/sleight/lib/permissions.mjs', import.meta.url), 'stat.nlink !== 1 || ', '');
  assert.throws(() => assert.equal(mutant.readPermissions(permissions).state, 'unsafe'), { code: 'ERR_ASSERTION' });
});
test('SA1D broken variant caught: F22 preapproval reader without nlink', async t => {
  const { dir, approved, io } = readerFixture(t);
  fs.linkSync(approved, join(dir, 'alias'));
  const mutant = await moduleVariant(new URL('../plugins/sleight/lib/preapproved.mjs', import.meta.url), "if (stat.nlink !== 1) throw error('hard links are refused');", '');
  assert.throws(() => assert.throws(() => mutant.loadPreapproved(io), /link/i), { code: 'ERR_ASSERTION' });
});
test('SA1D broken variant caught: F22 preapproval only checks before open', async t => {
  const { io } = readerFixture(t), original = io.fstatSync;
  io.fstatSync = fd => { const info = original(fd); info.nlink = 2; return info; };
  const mutant = await moduleVariant(new URL('../plugins/sleight/lib/preapproved.mjs', import.meta.url), 'validate(opened, uid);', '');
  assert.throws(() => assert.throws(() => mutant.loadPreapproved(io), /link/i), { code: 'ERR_ASSERTION' });
});
for (const [name, before, after, check] of [
  ['directory mode', 'recursive: true, mode: 0o700', 'recursive: true, mode: 0o755', (make, dir) => {
    make(dir); assert.equal(fs.lstatSync(dir).mode & 0o777, 0o700);
  }],
  ['file mode', 'constants.O_NOFOLLOW, 0o600', 'constants.O_NOFOLLOW, 0o644', (make, dir) => {
    make(dir); assert.equal(fs.lstatSync(join(dir, `trace-${process.pid}.jsonl`)).mode & 0o777, 0o600);
  }],
  ['exclusive file creation', ' | constants.O_EXCL', '', (make, dir) => {
    fs.mkdirSync(dir, { mode: 0o700 }); fs.writeFileSync(join(dir, `trace-${process.pid}.jsonl`), 'existing', { mode: 0o600 });
    assert.throws(() => make(dir));
  }],
  ['directory validation', /(?:directory|opened)\.uid !== process\.getuid\(\)/g, 'false', (make, dir) => {
    fs.mkdirSync(dir, { mode: 0o700 }); assert.throws(() => make(dir));
  }],
]) test(`SA1D broken variant caught: trace ${name}`, t => {
  const dir = join(bank(t), 'trace'), source = replaceOnce(launchSource, before, after);
  const overrides = name === 'directory mode' ? { mkdirSync: (path, opts) => {
    assert.equal(opts.mode, 0o700, 'directory must be private at creation'); fs.mkdirSync(path, opts);
  } } : name === 'directory validation' ? Object.fromEntries(['lstatSync', 'fstatSync'].map(method => [method, (...args) => {
    const info = fs[method](...args); info.uid = process.getuid() + 1; return info;
  }])) : {};
  const make = traceFactory(source, overrides);
  assert.throws(() => check(make, dir), { code: 'ERR_ASSERTION' });
});
