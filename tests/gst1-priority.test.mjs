import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('gst1 priority drag outcome requires one sibling reorder through the driver client',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gst1-priority-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    const original = macDriverSource().replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
    const anchor = 'if reordered(target, holder: holder, before: before, after: after) {';
    assert.equal(original.split(anchor).length, 2);
    // D157 (strip1a) deleted the click's dialog-opened latch, so only the order proof is mutated here.
    const source = original.replace(anchor,
      'if CommandLine.arguments.contains("omit-order-proof") || reordered(target, holder: holder, before: before, after: after) {');
    const build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
    const swift = join(bank, 'fixture.swift'), binary = join(bank, 'fixture');
    const harness = await readFile(new URL('./fixtures/gst1-priority.swift', import.meta.url), 'utf8');
    await writeFile(swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + harness);
    const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), swift, '-o', binary],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(compiled.status, 0, compiled.stderr);
    // gint23-e5 Safari form-settings-helium T66, rows 77 to 87
    // and their recorded ancestors. Geometry and outcomes are inert inputs.
    const tree = await readFile(new URL('./fixtures/gst1-safari-priority.txt', import.meta.url), 'utf8');
    const fixture = recordedFixture(tree);
    // The passing ChatGPT engine run, race-safari-B-r3/form-settings
    // T182 rows 0 to 12, exposes the confirmation as a group of four parts.
    const dialog = await readFile(new URL('./fixtures/gst1-safari-save-dialog.txt', import.meta.url), 'utf8');
    fixture.dialogTrees = recordedFixture(dialog).trees;
    fixture.apps[0].id = 'com.apple.Safari';
    Object.assign(fixture.windows[0], { bundleId: 'com.apple.Safari', secureInput: false });
    const connect = mutation => createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState', 'fixtureProof', 'personState', 'click'],
      prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
        const child = spawn(binary, mutation ? [mutation] : [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdin.write(JSON.stringify(fixture) + '\n');
        return child;
      } }) });
    const client = connect();
    t.after(() => client.close());
    const read = await client.request('getAXState', { windowId: '7', processStart: '1.2' });
    assert.equal(read.truncated, false);
    for (const [mode, effect] of [['ordered', 'moved'], ['frame-only', 'no-change'],
      ['other-reordered', 'no-change'], ['missing-row', 'no-change'], ['truncated', 'no-change']]) {
      const result = await client.request('fixtureProof', { args: [mode] });
      assert.equal(result.proof.effect, effect, mode);
    }
    const save = Number(/^\s*(\d+) button.* Save(?:,|$)/m.exec(read.text)?.[1]);
    assert.ok(save);
    const binding = { windowId: '7', processStart: '1.2' };
    const person = await client.request('personState', binding);
    const result = await client.request('click', { ...binding, personToken: person.token, readId: read.readId,
      read: 'full', settleCapMs: 0, args: [save] });
    assert.match(result.text, /every device/);
    const mutant = connect('omit-order-proof');
    t.after(() => mutant.close());
    await mutant.request('getAXState', binding);
    const broken = await mutant.request('fixtureProof', { args: ['frame-only'] });
    assert.equal(broken.proof.effect, 'moved');
  });
