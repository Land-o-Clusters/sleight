// D111 item 1, through the compiled helper: menu_bar close never reports
// closure. The mutant restores a closure claim; it is built and run on its own,
// and fails at an assertion.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { nativeToolsSkip, localInputFixture } from './fixtures/mac-driver-tools.mjs';

const root = mkdtempSync(join(realpathSync(tmpdir()), 'sleight-ggconvd-close-'));
after(() => removeTemp(root));
const resultAnchor = '            var result: DriverObject = ["ok": true, "app": name, "requiresRead": true]\n';
function build(name, change) {
  let source = macDriverSource();
  if (change) { assert.equal(source.split(change[0]).length, 2, 'one close anchor'); source = source.replace(change[0], change[1]); }
  const at = source.lastIndexOf('\ndriverMain()');
  const text = source.slice(0, at) + '\n' + readFileSync(new URL('./fixtures/mac-driver-tools.swift', import.meta.url), 'utf8');
  const file = join(root, name + '.swift'), binary = join(root, name);
  writeFileSync(file, text);
  const r = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path', join(root, 'modules'), file, '-o', binary],
    { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 300000, maxBuffer: 65536 });
  assert.equal(r.status, 0, r.stderr);
  return binary;
}
function closeCase(binary, opener, menu, windows = []) {
  const input = localInputFixture();
  const app = { name: 'Fixture', appId: input.args.appId, pid: input.args.pid, tree: { AXChildren: [
    { AXRole: 'AXMenuBar' }, { AXRole: 'AXMenuBar', AXChildren: [{ ...opener, ...opener.pid === 'PID' ? { pid: input.args.pid } : {}, AXChildren: menu ? [menu] : [] }] },
  ], ...windows === 'missing' ? {} : { AXWindows: windows } } };
  const r = spawnSync(binary, [], { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 10000,
    input: JSON.stringify({ script: 'menubar.js', args: { ...input.args, caller: 'menu_bar', op: 'close', app: 'Fixture' },
      fixture: { ...input.fixture, apps: [app] } }) + '\n', maxBuffer: 1048576 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').at(-1)).result;
}
const cases = [
  ['collapsed opener and menu', { AXExpanded: false }, { AXRole: 'AXMenu', AXExpanded: false }],
  ['expanded menu', { AXExpanded: true }, { AXRole: 'AXMenu', AXExpanded: true }],
  ['contradiction', { AXExpanded: false }, { AXRole: 'AXMenu', AXExpanded: true }],
  ['no opener state', {}, { AXRole: 'AXMenu', AXExpanded: false }],
  ['missing role', {}, { AXTitle: 'Menu' }],
  ['no menu, missing window list', { AXExpanded: false }, null, 'missing'],
  // No popover case: the popover click needs a gate person history this fixture
  // lacks (the same pre-existing gap fails mac-driver-tools.test.mjs:351 on base).
];
function noClaim(results) {
  for (const [label, result] of results) {
    assert.equal(result.ok, true, label + ' ' + JSON.stringify(result));
    assert.equal(Object.hasOwn(result, 'closed'), false, label + ': no closure claim');
    assert.equal(result.requiresRead, true, label + ': a read is required');
  }
}
const run = binary => cases.map(([label, opener, menu, windows]) => [label, closeCase(binary, opener, menu, windows)]);

test('D111: menu_bar close never claims closure, reports Cancel sent or refused, and requires a read',
  { skip: nativeToolsSkip, timeout: 600000 }, () => {
    const head = build('head');
    const results = run(head);
    noClaim(results);
    // This fixture has no gate person history, so the gate may refuse the Cancel; either way no claim.
    assert.ok(['sent', 'refused'].includes(Object.fromEntries(results)['collapsed opener and menu'].cancel));
    const refused = closeCase(head, {}, { AXRole: 'AXMenu', raiseStatus: -1 });
    assert.equal(refused.cancel, 'refused'); assert.equal(typeof refused.error, 'string'); assert.doesNotMatch(refused.error, /DriverFault\(/);
    assert.equal(Object.hasOwn(refused, 'closed'), false);
    // The mutant restores a closure claim. It must build and run, then fail the assertion.
    const mutant = build('mutant', [resultAnchor, resultAnchor.replace('"requiresRead": true]', '"requiresRead": true, "closed": true]')]);
    const broken = run(mutant);
    assert.equal(broken[0][1].closed, true, 'the mutant runs and claims closure');
    assert.throws(() => noClaim(broken), assert.AssertionError);
  });
