import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { windowCover } from '../bench/fowl/window-cover.mjs';
import { executeRealTask } from '../bench/real-run.mjs';
import { lifecycle, readPhases, saveSlot, slotFacts, wrapNative } from '../bench/release-ab/v200/slot.mjs';

// The two target IDs and PID are from gint23-e5/native-haiku-textedit-two-windows-G-r1/phases.json.
// The cover shapes are the Installer windows from gint21b-e5/firefox-haiku-size-guide-G-r1/browser/results.json.
const pid = 8478, windows = [70809, 70810];
const covering = fraction => ({ owner: 'Installer', layer: 0, fraction });
const row = { kind: 'native-haiku', task: 'textedit-two-windows', id: 'native-haiku-textedit-two-windows-G-r1' };

async function replay(t, wrap, fraction, { unbound = false } = {}) {
  const dir = registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'glh2-native-')));
  const ctx = { dir: join(dir, 'fixture') }, session = lifecycle(dir);
  const order = [], calls = [];
  const task = {
    setup() {
      order.push('ready');
      ctx.fixtureDiagnostics = windows.map(windowNumber => ({ pid, bundle: 'com.apple.TextEdit',
        ...(!unbound && { fixtureWindow: { windowNumber } }) }));
    },
    prompt: () => 'offline',
    check: () => 'fixture check failed',
  };
  const options = {
    lockHeld: true,
    drive: async () => {
      const phase = readPhases(dir);
      order.push(phase.phase);
      return { code: 0, groupClean: true };
    },
  };
  const readCover = (pid, options) => windowCover(pid, { ...options, binary: async () => 'fake-window-cover',
    run: async (_, args) => {
      calls.push(args);
      return JSON.stringify({ ok: true, covering: [covering(args.includes('window=70810') ? fraction : 0.001)] });
    },
  });
  const wrapped = wrap(task, ctx, options, session, { readCover });
  const result = await executeRealTask(wrapped.task, ctx, wrapped.options);
  session.graded(result);
  const phase = readPhases(dir);
  return { order, calls, slot: saveSlot(dir, row, slotFacts({}, phase, undefined, true)) };
}

test('native start measures both recorded windows and grades their cover with the browser rule', async t => {
  const oracle = ({ calls, order, slot }) => {
    assert.deepEqual(calls, windows.map(id => [String(pid), 'titles', 'window=' + id]));
    assert.deepEqual(order, ['ready', 'agent']);
    assert.equal(slot.verdict.rule, 3);
    assert.equal(slot.class, 'harness-skip');
    assert.equal(slot.reason, 'covered by Installer (25%)');
  };
  oracle(await replay(t, wrapNative, 0.254));
  const uncovered = await replay(t, wrapNative, 0.001);
  assert.equal(uncovered.slot.class, 'glide-fail');
  const unbound = await replay(t, wrapNative, 0.254, { unbound: true });
  assert.deepEqual(unbound.calls, []);
  assert.equal(unbound.slot.class, 'glide-fail');
  const url = new URL('../bench/release-ab/v200/slot.mjs', import.meta.url);
  const source = readFileSync(url, 'utf8');
  const anchor = 'await sampleNativeCover(context, session, readCover);';
  assert.equal(source.split(anchor).length, 2);
  const changed = source.replace(anchor, '')
    .replaceAll(/from '(\.\.?\/[^']+)'/g, (_, path) => 'from ' + JSON.stringify(new URL(path, url).href))
    .replaceAll('import.meta.url', JSON.stringify(url.href));
  const mutant = await import('data:text/javascript;base64,' + Buffer.from(changed).toString('base64'));
  const broken = await replay(t, mutant.wrapNative, 0.254);
  assert.equal(broken.slot.class, 'glide-fail');
  assert.throws(() => oracle(broken), assert.AssertionError);
  t.diagnostic('mutant=omit-native-cover-sample originalOracle=FAIL');
});
