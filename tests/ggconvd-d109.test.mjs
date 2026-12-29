// D109 (2026-12-10) fail-closed rulings for batch D, with a mutant per item that
// restores the old behaviour and must fail. Pure Node: items 1 and 4. Items 2 and
// 3 run natively (ggconvd-menu-close.test.mjs, ggconvd-text-move.test.mjs E1 34).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';

const dir = mkdtempSync(join(realpathSync(tmpdir()), 'sleight-ggconvd-d109-'));
after(() => removeTemp(dir));
let serial = 0;
// Imports a library module with one exact anchor replaced. Relative imports are
// rewritten to the original files, so only the named module differs.
async function load(relative, change) {
  const url = new URL(relative, import.meta.url);
  let text = readFileSync(url, 'utf8');
  if (change) {
    const [before, after] = change;
    assert.equal(text.split(before).length, 2, 'one mutation anchor: ' + before.slice(0, 60));
    text = text.replace(before, after);
  }
  text = text.replace(/from '(\.\.?\/[^']+)'/g, (_, path) => `from '${new URL(path, url).href}'`);
  const file = join(dir, `module-${++serial}.mjs`);
  writeFileSync(file, text);
  return import(pathToFileURL(file).href);
}

const window = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.example.Editor',
  app: 'Editor', title: 'Draft', identityVerified: true, bounds: { x: 0, y: 0, width: 800, height: 600 } };

test('cross-window text moves accept the native sent-unverified receipt without claiming verification', async () => {
  const { createCrossWindowTextMove } = await load('../plugins/sleight/lib/mac-driver/cross-window-text-move.mjs');
  const destination = { ...window, windowId: '202' };
  const success = { ok: true, path: 'accessibility', windowId: '101', toWindowId: '202', textChanged: true,
    delivery: 'sent-unverified', deliveryVerified: false };
  let receipt = { ...success, edits: 2, extra: 'private text' };
  const move = createCrossWindowTextMove({
    current() {}, schedule: run => run(), bindings: () => ({ source: window, destination }),
    inputForWindows: (_windows, perform) => perform(),
    driver: { request(method, params) {
      if (method === 'resolveApp') return { app: { ...window, id: window.bundleId, running: true } };
      if (method === 'verifyWindowIdentity') return { window: params.windowId === '101' ? window : destination };
      assert.equal(method, 'localTool');
      return receipt;
    } },
  });
  const run = () => move('drag.js', { app: 'Editor', windowId: 101, toWindowId: 202,
    from: 'the current text selection', to: 'end of line 2' });
  assert.deepEqual(await run(), success);
  for (const [patch, code] of [
    [{ clipboardChanged: true }, 'CLIPBOARD_CHANGED'],
    [{ ok: false, code: 'SECURE_FIELD' }, 'SECURE_FIELD'],
    [{ toWindowId: '303' }, 'DRIVER_PROTOCOL'],
    [{ delivery: 'unknown' }, 'DRIVER_PROTOCOL'],
    [{ textChanged: false }, 'DRIVER_PROTOCOL'],
  ]) {
    receipt = { ...success, ...patch };
    const result = await run();
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
  }
});

async function sameWindowDrag(module) {
  const calls = [], scripts = [];
  const driver = { ping: async () => ({ build: 'a'.repeat(64) }), async request(method) {
    if (method === 'inputGateState') return { enabled: true };
    calls.push(method);
    return method === 'resolveApp' ? { app: { id: window.bundleId, pid: window.pid, processStart: window.processStart, running: true } } : { window };
  } };
  const inputRegistrar = await prepareMacInputRegistrar(driver, 'a'.repeat(64));
  const services = module.createMacRuntimeTools({ driver, inputRegistrar, bindings: () => { calls.push('bindings'); return { source: window }; },
    runLocal: async script => { scripts.push(script); return { ok: true }; },
    dispatchTextDrag: async () => { calls.push('native'); return { ok: true, path: 'accessibility', windowId: 101, textChanged: true, deliveryVerified: true }; } });
  let error;
  try { await services.localTools.call('drag', { app: 'Editor', windowId: 101, from: 'the current text selection', to: 'end of line 1' }, async () => true); }
  catch (caught) { error = caught; }
  return { error, calls, scripts };
}

// strip3 (D157) deleted D109 item 1: the same-window move reaches the native helper with no drag.js.
test('D109 1 (deleted by strip3): the same-window move reaches the native helper', async () => {
  const head = await sameWindowDrag(await load('../plugins/sleight/lib/mac-driver/runtime-tools.mjs'));
  assert.equal(head.error, undefined, head.error?.message);
  assert.ok(head.calls.includes('native'), JSON.stringify(head.calls));
  assert.ok(!head.scripts.includes('drag.js'), JSON.stringify(head.scripts));
});

test('D109 4: window-specific undo advice needs both verified windows named by the receipt', async () => {
  const a = '101', b = '202';
  const failure = { ok: false, path: 'accessibility', code: 'TARGET_CHANGED', outcome: 'inserted but not cut', reason: 'cut-guard' };
  const unverified = { ...failure, outcome: 'unverified' };
  const check = decode => {
    assert.match(decode({ ...failure, windowId: a, toWindowId: b }, a, b).error, /Cmd\+Z in window B/);
    assert.match(decode({ ...unverified, windowId: a, toWindowId: b }, a, b).error, /Cmd\+Z in window A/);
    for (const receipt of [{ ...failure, windowId: a, toWindowId: '999' }, { ...unverified, windowId: a, toWindowId: '999' },
      { ...unverified, windowId: '999', toWindowId: b }, { ...unverified, windowId: a, toWindowId: b, path: 'background' }]) {
      const decoded = decode(receipt, a, b);
      assert.equal(decoded.outcome, 'unknown', JSON.stringify(decoded));
      assert.doesNotMatch(decoded.error, /Cmd\+Z/); assert.match(decoded.error, /Read both windows/);
    }
  };
  check((await load('../plugins/sleight/lib/mac-driver/cross-window-text-move.mjs')).crossWindowMoveReceipt);
  const broken = await load('../plugins/sleight/lib/mac-driver/cross-window-text-move.mjs',
    ["  const outcome = !valid ? 'unknown' : outcomes.has(value.outcome) ? value.outcome :",
     "  const outcome = valid && outcomes.has(value.outcome) ? value.outcome :"]);
  assert.throws(() => check(broken.crossWindowMoveReceipt), assert.AssertionError, 'the old decoder advises Cmd+Z in A for a wrong destination');
});
