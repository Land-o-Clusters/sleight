import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { RoutineStore, routineCommand } from '../plugins/sleight/lib/routines.mjs';

test('routine list checks the scheduled Node even after changing the current Node', async t => {
  const home = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-routine-'))));
  const node = join(home, 'old & bundled node');
  writeFileSync(node, 'fixture', { mode: 0o700 });
  const store = new RoutineStore({ home, launcher: () => '/fixture/bin/sleight-mcp', node, launchctl() {}, confirm: () => true, preapproved: () => ({ allows: () => true }) });
  const steps = ['let app = await cua.getApp("com.apple.calculator");', 'await app.click({"id":"Seven"});']
    .map(code => ({ tool: 'js', args: { code }, positions: [] }));
  const plan = await store.add({ sleightReplay: 1, steps }, '15m');
  const list = async () => {
    let result;
    await routineCommand(['list'], { store: new RoutineStore({ home }), print: text => { result = JSON.parse(text); } });
    return result[0];
  };
  assert.deepEqual(await list(), { id: plan.id, seconds: 900, paused: false });
  unlinkSync(node);
  const { warning } = await list();
  assert.match(warning, /routine can't run.*Node.*gone/);
  assert.ok(warning.includes('Copy ' + join(plan.directory, 'script.json')), warning);
  assert.match(warning, /remove the routine and add it again/);
});
