// setValue on a web page's checkbox, switch or radio button: Chrome calls it settable and ignores the write, Safari
// calls it not settable. The real helper refuses both before any input and says what the box reads. Native is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from './helpers/native-launch.mjs';
import { macDriverSource, validateMacDriverFixtureInvocation } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { removeTemp } from '../scripts/temp-leftovers.mjs';

const binding = { windowId: '7', processStart: '1.2' };
const frame = { x: 0, y: 0, width: 100, height: 100 };
const node = (AXRole, AXTitle, children = [], extra = {}) => ({ AXRole, AXTitle, frame, pid: 42, actions: [], children, ...extra });
const fixture = (control, web) => ({ apps: [{ id: 'com.apple.TextEdit', name: 'TextEdit', pid: 42, processStart: '1.2', useCount: 0 }],
  windows: [{ windowId: '7', pid: 42, processStart: '1.2', app: 'TextEdit', title: 'Prefs', bundleId: 'com.apple.TextEdit', bounds: frame,
    onScreen: true, layer: 0, hidden: false }],
  trees: { '7': node('AXWindow', 'Prefs', web ? [node('AXWebArea', 'Prefs', [control])] : [control],
    { AXSubrole: 'AXStandardWindow', AXMinimized: false, AXFullScreen: false }) } });

test('a web choice is refused before any input, and a native one is still written',
  { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'sleight-web-choice-'));
    t.after(() => removeTemp(root));
    const source = macDriverSource(), build = /^let driverBuild = "([a-f0-9]{64})"/m.exec(source)[1];
    const file = join(root, 'choice.swift'), binary = join(root, 'choice');
    writeFileSync(file, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' +
      readFileSync(new URL('./fixtures/web-choice.swift', import.meta.url), 'utf8'), { flag: 'wx', mode: 0o600 });
    const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), file, '-o', binary],
      { encoding: 'utf8', timeout: 480000, killSignal: 'SIGKILL', maxBuffer: 65536 }, { validateInvocation: validateMacDriverFixtureInvocation });
    assert.equal(compiled.status, 0, compiled.stderr);
    async function set(role, AXValue, settable, web) {
      const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState', 'setValue', 'personState', 'fixtureState'],
        prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
          const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.write(JSON.stringify(fixture(node(role, 'Remember', [], { AXValue, settable }), web)) + '\n');
          return child;
        } }) });
      try {
        const read = await client.request('getAXState', binding);
        const row = Number(/^\s*(\d+) .*Remember/m.exec(read.text)?.[1]);
        const person = await client.request('personState', binding);
        const reply = await client.request('setValue', { ...binding, readId: read.readId, personToken: person.token, args: [row, true] })
          .catch(error => error);
        return { reply, effects: (await client.request('fixtureState')).effects };
      } finally { await client.close(); }
    }
    for (const [label, role, value, settable, reason] of [['Chrome checkbox', 'AXCheckBox', 0, true, 'web-choice-off'],
      ['Safari checkbox', 'AXCheckBox', 1, false, 'web-choice-on'], ['radio button', 'AXRadioButton', 0, true, 'web-choice-off'],
      ['switch', 'AXSwitch', 1, true, 'web-choice-on'], ['mixed box', 'AXCheckBox', 2, true, 'web-choice']]) {
      const { reply, effects } = await set(role, value, settable, true);
      assert.deepEqual([reply.code, reply.delivery, reply.reason, effects], ['VALUE_NOT_SETTABLE', 'not-sent', reason, []], label);
    }
    const native = await set('AXCheckBox', 0, true, false);
    assert.deepEqual([native.reply.delivery, native.effects], ['sent-unverified', ['AXValue']], JSON.stringify(native.reply));
  });
