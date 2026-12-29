import test from 'node:test';
import assert from 'node:assert/strict';
import { glideJsDescription } from '../plugins/sleight/lib/tool-description.mjs';
import { windowAcquisition } from '../plugins/sleight/lib/window-acquisition.mjs';

test('AB20 survey p09 r1 #1 inventory cannot answer the title used in #2', t => {
  const prompt = glideJsDescription();
  t.diagnostic(Buffer.byteLength(prompt) + ' bytes, ' + prompt.split('\n').slice(0, 3).join('\n'));
  // Only the requested app from #1. The other 262 apps and errors carry no window information.
  const inventory = { apps: [{ id: 'com.apple.Safari', name: 'Safari', running: true, useCount: 0 }], windows: [] };
  const title = 'Sleight Gate d98f9db1-4a87-447f-9175-6f3a2c04f96a';
  assert.ok(!JSON.stringify(inventory).includes(title));
  const example = prompt.match(/let app = await cua\.getApp\([^\n;]*?\)/)[0];
  const code = example.replace(/<[^>]+>/, title).replace('"Safari"', JSON.stringify(inventory.apps[0].name));
  const selection = windowAcquisition(code)?.select?.title;
  t.diagnostic('first example selects ' + (selection ?? 'no title'));
  assert.equal(selection, title);
  assert.match(prompt, /getState\(\).*apps.*no windows/);
});

test('the first example requests the current title without promising arbitrary endings', () => {
  assert.match(glideJsDescription(), /window:"<exact current title>"/);
  assert.doesNotMatch(glideJsDescription(), /char ending/);
});
