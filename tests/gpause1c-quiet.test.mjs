import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sendStuckEscape } from '../plugins/sleight/lib/stuck-escape.mjs';

const target = { appId: 'test.editor', title: 'Draft', url: undefined };
const observed = escapeQuietSeconds => ({ ...target, status: 'ok', matches: 1, epoch: 'fixture',
  window: 7, pid: 42, processStart: 1.2, targetQuietSeconds: 10, escapeQuietSeconds });
async function unknownQuiet(send) {
  let posts = 0;
  for (const quiet of [null, undefined, NaN, Infinity, -Infinity, '0']) {
    for (const at of [99, 100, 101]) {
      const result = await send(target, {}, { since: 100, clock: () => at,
        identity: async () => observed(quiet), run: async () => { posts++; return { ok: true, posted: true }; } });
      assert.equal(result.posted, false, `quiet=${quiet}, elapsed=${at - 100}`);
    }
  }
  assert.equal(posts, 0);
}
test('GPAUSE1c unknown quiet refuses at zero, negative and positive elapsed time', async t => {
  await unknownQuiet(sendStuckEscape);
  const path = new URL('../plugins/sleight/lib/stuck-escape.mjs', import.meta.url);
  let source = readFileSync(path, 'utf8');
  const fixed = `const elapsed = clock() - since;
  if (!Number.isFinite(elapsed) || elapsed < 0 || !Number.isFinite(observed.escapeQuietSeconds) ||
      observed.escapeQuietSeconds < elapsed / 1000)`;
  assert.ok(source.includes(fixed));
  source = source.replace(fixed, 'if (!(observed.escapeQuietSeconds >= (clock() - since) / 1000))')
    .replace(/from '(\.\/[^']+)'/g, (_, specifier) => `from '${new URL(specifier, path).href}'`);
  const broken = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  await assert.rejects(unknownQuiet(broken.sendStuckEscape), /quiet=null, elapsed=-1/);
  t.diagnostic('broken null-quiet run failed: quiet=null, elapsed=-1, posted=true (expected false)');
});
test('GPAUSE1c Escape needs a valid elapsed clock and accepts proved quiet', async () => {
  let posts = 0;
  const run = async () => { posts++; return { ok: true, posted: true }; };
  for (const at of [99, NaN, Infinity, -Infinity]) {
    assert.equal((await sendStuckEscape(target, {}, { since: 100, clock: () => at,
      identity: async () => observed(1), run })).posted, false);
  }
  for (const at of [100, 101]) {
    assert.equal((await sendStuckEscape(target, {}, { since: 100, clock: () => at,
      identity: async () => observed(1), run })).posted, true);
  }
  assert.equal(posts, 2);
});
