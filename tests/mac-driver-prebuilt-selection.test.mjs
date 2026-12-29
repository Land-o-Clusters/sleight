import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, writeFile, rm, mkdir } from 'node:fs/promises';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { macDriverBuildInfo, prepareMacDriver } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { helperBuildRecipes } from '../plugins/sleight/lib/direct-browser/host-cache.mjs';
import { MAC_DRIVER_RELEASE_PIN } from '../plugins/sleight/lib/mac-driver/host.mjs';

// GI1 I8: offline prebuilt selection. The artifact is inert bytes, signing and
// architecture tools are stubbed, and compilation is a counter. Nothing is
// compiled, signed or launched, so this file runs on any host without Xcode.
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = macDriverBuildInfo();
const hostURL = new URL('../plugins/sleight/lib/mac-driver/host.mjs', import.meta.url);
const hostText = readFileSync(hostURL, 'utf8')
  .replace(/from '(\.[^']+)'/g, (_, path) => `from '${new URL(path, hostURL).href}'`)
  .replace("from 'node:child_process'", "from './child.mjs'");

const childStub = `export const calls = [];
export const reply = { lipo: 'arm64', identifier: 'com.sleight.glide-engine', verifyStatus: 0, during: null };
export function reset() {
  calls.length = 0;
  Object.assign(reply, { lipo: 'arm64', identifier: 'com.sleight.glide-engine', verifyStatus: 0, during: null });
}
export function spawnSync(file, args, options) {
  calls.push({ file, args: [...args], options });
  reply.during?.(file, args);
  if (file === '/usr/bin/lipo') return { status: 0, signal: null, stdout: reply.lipo + '\\n', stderr: '' };
  if (args[0] === '--verify') return { status: reply.verifyStatus, signal: null, stdout: '', stderr: '' };
  return { status: 0, signal: null, stdout: '',
    stderr: 'Identifier=' + reply.identifier + '\\nTeamIdentifier=not set\\nSignature=adhoc\\n' };
}
`;

async function selection(t) {
  const root = registerTemp(t, await mkdtemp(join(await realpath(tmpdir()), 'sleight-prebuilt-selection-')));
  await writeFile(join(root, 'child.mjs'), childStub);
  await writeFile(join(root, 'host.mjs'), hostText);
  const url = name => new URL(name, new URL('file://' + root + '/'));
  const child = await import(url('child.mjs'));
  const host = await import(url('host.mjs'));
  const variant = async (name, from, to) => {
    assert.equal(hostText.split(from).length, 2, `mutant ${name} must remove exactly one check`);
    await writeFile(join(root, `host-${name}.mjs`), hostText.replace(from, to));
    return import(url(`host-${name}.mjs`));
  };
  const binary = join(root, 'glide-engine');
  const bytes = Buffer.from('inert glide-engine fixture, never executed\n'.repeat(64));
  await writeFile(binary, bytes, { mode: 0o700 });
  const pin = Object.freeze({ ...identity, arch: 'arm64', kind: 'adhoc', teamId: null,
    identifier: 'com.sleight.glide-engine', sha256: digest(bytes) });
  const counters = { compiles: 0, probes: 0, refusals: [] };
  let builds = 0;
  // Stands in for the existing source build: a receipt the source path accepts.
  const prepare = async options => {
    counters.compiles++;
    const directory = join(root, `compiled-${builds++}`); await mkdir(directory, { mode: 0o700 });
    const sources = Object.fromEntries(options.inventory.files.map(row => [row.path.split('/').at(-1), row.sha256]));
    const compiled = Buffer.from('inert compiled fixture');
    await writeFile(join(directory, 'glide-engine'), compiled, { mode: 0o700 });
    const record = join(directory, 'build.json');
    await writeFile(record, JSON.stringify({ protocol: 1, arch: process.arch, sources, recipes: helperBuildRecipes(sources),
      binaries: { 'glide-engine': digest(compiled) } }), { mode: 0o600 });
    return { status: 'ready', directory, record };
  };
  const select = async ({ implementation = host, loader = {}, cached = () => true, tools } = {}) => {
    child.calls.length = 0; counters.compiles = 0; counters.probes = 0; counters.refusals = [];
    const result = await prepareMacDriver({ platform: 'darwin', cacheRoot: join(root, 'cache'), cached, prepare,
      tools: tools ?? (async () => { counters.probes++; return true; }),
      prebuilt: id => implementation.preparePrebuiltMacDriver({ ...id, arch: 'arm64', binary, pin, allowAdHoc: true,
        onRefusal: reason => counters.refusals.push(reason), ...loader }) });
    return { origin: result.origin ?? result.code, compiles: counters.compiles, probes: counters.probes,
      tools: child.calls.length, refusals: counters.refusals };
  };
  return { root, binary, bytes, pin, child, select, variant };
}

const flip = path => { const bytes = readFileSync(path); bytes[100] ^= 1; writeFileSync(path, bytes); };

// Each row: the change, the expected counters, and the single check whose
// removal must let the same fixture skip compilation.
const rows = [
  { name: 'stale source', loader: { pin: 'sourceHash' }, reason: 'source-hash', tools: 0,
    omit: "    if (!hash(sourceHash) || pin.sourceHash !== sourceHash) refuse('source-hash');\n" },
  { name: 'stale build id', loader: { pin: 'build' }, reason: 'build-id', tools: 0,
    omit: "    if (!hash(build) || pin.build !== build) refuse('build-id');\n" },
  { name: 'Node under Rosetta on an arm64 artifact', loader: { arch: 'x64' }, reason: 'architecture', tools: 0,
    omit: "    if (arch !== 'arm64' || pin.arch !== arch) refuse('architecture');\n" },
  { name: 'artifact that is not arm64', setup: f => { f.child.reply.lipo = 'x86_64'; }, reason: 'architecture', tools: 3,
    omit: "  if (tool('/usr/bin/lipo', ['-archs', binary], 'architecture').stdout.trim() !== 'arm64')\n    refuse('architecture', 'HOST_SIGNATURE_MISMATCH');\n" },
  { name: 'altered bytes before verification', setup: f => flip(f.binary), reason: 'binary-hash', tools: 0,
    omit: "      if (digest(readFileSync(binary)) !== pin.sha256) refuse('binary-hash');\n" },
  { name: 'altered bytes during verification',
    setup: f => { f.child.reply.during = file => { if (file === '/usr/bin/lipo') flip(f.binary); }; },
    reason: 'binary-hash', tools: 3, restore: true,
    omit: "    verifyMacDriverSignature({ binary, pin, allowAdHoc });\n    validate();\n",
    keep: "    verifyMacDriverSignature({ binary, pin, allowAdHoc });\n" },
  { name: 'signature that does not verify', setup: f => { f.child.reply.verifyStatus = 1; }, reason: 'signature', tools: 2,
    omit: "  tool('/usr/bin/codesign', [...args, binary]);\n" },
  { name: 'another signing identifier', setup: f => { f.child.reply.identifier = 'com.other.driver'; }, reason: 'identifier', tools: 1,
    omit: "  if (!stderr.split('\\n').includes('Identifier=' + pin.identifier)) refuse('identifier', 'HOST_SIGNATURE_MISMATCH');\n" },
  { name: 'absent artifact', setup: f => rm(f.binary), reason: 'file', tools: 0 },
];

const loaderOptions = (f, loader = {}) => loader.pin
  ? { ...loader, pin: { ...f.pin, [loader.pin]: '1'.repeat(64) } } : loader;

test('only the exact trusted fixture skips compilation; it needs no Apple tools probe', async t => {
  const f = await selection(t);
  const accepted = await f.select({ tools: () => assert.fail('a prebuilt receipt never probes Apple tools') });
  assert.deepEqual(accepted, { origin: 'prebuilt', compiles: 0, probes: 0, tools: 3, refusals: [] });
  assert.deepEqual(f.child.calls.map(({ file, args }) => [file, args[0]]),
    [['/usr/bin/codesign', '--display'], ['/usr/bin/codesign', '--verify'], ['/usr/bin/lipo', '-archs']]);
  t.diagnostic(`exact fixture: ${JSON.stringify(accepted)}`);
});

test('every mismatch refuses with its fixed reason and compiles from source once', async t => {
  for (const row of rows) await t.test(row.name, async t => {
    const f = await selection(t);
    // Passing control on the identical fixture before the change.
    assert.equal((await f.select()).origin, 'prebuilt');
    f.child.reset();
    await row.setup?.(f);
    const refused = await f.select({ loader: loaderOptions(f, row.loader) });
    assert.deepEqual(refused, { origin: 'source', compiles: 1, probes: 0, tools: row.tools, refusals: [row.reason] });
    t.diagnostic(`${row.name}: ${JSON.stringify(refused)}`);
    if (!row.omit) return;
    // Without its check, the same fixture skips compilation: the check is load-bearing.
    // The hook altered the bytes once already; start the mutant from the pinned bytes.
    if (row.restore) await writeFile(f.binary, f.bytes);
    const mutant = await f.variant(row.reason + '-' + rows.indexOf(row), row.omit, row.keep ?? '');
    const unchecked = await f.select({ implementation: mutant, loader: loaderOptions(f, row.loader) });
    assert.equal(unchecked.origin, 'prebuilt', `omitting the ${row.reason} check admits ${row.name}`);
    assert.equal(unchecked.compiles, 0);
  });
});

test('an absent pin inspects nothing and compiles, with no refusal line', async t => {
  const f = await selection(t);
  const absent = await f.select({ loader: { pin: null, onRefusal: () => assert.fail('no pin is not a refusal') } });
  assert.deepEqual(absent, { origin: 'source', compiles: 1, probes: 0, tools: 0, refusals: [] });
  const missing = await f.select({ loader: { pin: null, binary: join(f.root, 'absent') } });
  assert.deepEqual(missing, absent);
});

test('the shipped loader has no pin at this tree, so preparation compiles from source',
  { skip: MAC_DRIVER_RELEASE_PIN !== null }, async t => {
    const root = registerTemp(t, await mkdtemp(join(await realpath(tmpdir()), 'sleight-prebuilt-default-')));
    const writes = [];
    t.mock.method(process.stderr, 'write', message => { writes.push(message); return true; });
    let compiles = 0;
    const result = await prepareMacDriver({ platform: 'darwin', cacheRoot: root, cached: () => true,
      tools: () => assert.fail('a cached fixture needs no tool probe'),
      prepare: async () => { compiles++; return { status: 'unavailable', code: 'HOST_BUILD_BUSY' }; } });
    assert.deepEqual(result, { status: 'unavailable', code: 'HOST_BUILD_BUSY' });
    assert.equal(compiles, 1);
    assert.deepEqual(writes, []);
  });

test('a refused artifact keeps the build policy: missing Apple tools stop before any compile', async t => {
  const f = await selection(t);
  flip(f.binary);
  let probes = 0;
  const refused = await f.select({ cached: () => false, tools: async () => { probes++; return false; } });
  assert.deepEqual(refused, { origin: 'APPLE_TOOLS_MISSING', compiles: 0, probes: 0, tools: 0, refusals: ['binary-hash'] });
  assert.equal(probes, 1);
});

test('the default refusal line names only the reason', async t => {
  const f = await selection(t);
  const writes = [];
  t.mock.method(process.stderr, 'write', message => { writes.push(message); return true; });
  flip(f.binary);
  const host = await import(new URL('file://' + join(f.root, 'host.mjs')));
  assert.equal(host.preparePrebuiltMacDriver({ ...identity, arch: 'arm64', binary: f.binary, pin: f.pin, allowAdHoc: true }), null);
  assert.deepEqual(writes, ['sleight: prebuilt Mac helper refused (binary-hash); using source compilation.\n']);
});
