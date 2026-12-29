import test from 'node:test';
import assert from 'node:assert/strict';
import { parityRuntime } from './fixtures/gpm7-runtime.mjs';

const switches = { OPEN_FILE: ['open_file'], MENU_BAR: ['menu_bar', 'notifications'], SELECT_WINDOW: ['select_window'], DRAG: ['drag'] };
for (const [key, disabled] of Object.entries(switches)) test('Glide respects SLEIGHT_' + key + '=0', async t => {
  const name = 'SLEIGHT_' + key, previous = process.env[name];
  t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  process.env[name] = '0';
  const f = await parityRuntime(t);
  const catalog = (await f.request('tools/list')).result.tools.map(tool => tool.name);
  for (const tool of Object.values(switches).flat()) assert.equal(catalog.includes(tool), !disabled.includes(tool), tool);
  for (const tool of disabled) {
    const reply = await f.call(tool, tool === 'menu_bar' ? { op: 'apps' } : tool === 'notifications' ? { op: 'list' } : {});
    assert.equal(reply.error?.code, -32601, JSON.stringify(reply));
  }
  assert.equal(f.calls.some(row => row.method === 'localTool'), false);
  assert.equal(f.cards.length, 0);
});
