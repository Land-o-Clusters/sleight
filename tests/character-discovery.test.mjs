import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { createCursorPicker } from '../plugins/sleight/lib/hand/cursor-picker.mjs';
import { handCommand, writeHandSetting } from '../plugins/sleight/lib/hand/command.mjs';
import { readHandConfig } from '../plugins/sleight/lib/hand/settings.mjs';

test('/sleight gives the person a terminal route to characters', () => {
  const pane = fs.readFileSync('plugins/sleight/hooks/register.tsx', 'utf8').split("component: 'Pane', requestId: PANE }, async")[1];
  assert.ok(/Characters.*terminal.*sleight-mcp.*menu.*Cursor/.test(pane));
});

test('a live hand channel offers and refreshes Cursor even when unchecked', () => {
  const host = fs.readFileSync('plugins/sleight/lib/direct-browser/native/consent-host.swift', 'utf8');
  const wiring = host.split('\n').filter(line => /cursorPicker.install|writeCursorPickerEvent.*refresh|var offersCursor|var cursor: Bool/.test(line));
  assert.ok(wiring.some(line => line.includes('var offersCursor: Bool { settingsMenu || hand != nil }')) &&
    wiring.some(line => line.includes('cursorPicker.install(in: menu, enabled: offersCursor)')) &&
    wiring.some(line => line.includes('offersCursor') && line.includes('refresh')), wiring.join('\n'));
});

test('picking Mabel from a fresh menu saves the choice and explains how to show her', async t => {
  const home = registerTemp(t, fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'sleight-discovery-'))));
  const path = join(home, 'hand.json');
  const picker = createCursorPicker({ home, root: join(home, 'characters'), env: {}, pluginCatalog: async () => [],
    writeSetting: setting => writeHandSetting(setting, { path }) });
  const { rows } = await picker.catalog();
  assert.equal(fs.existsSync(path), false);
  const { op, style, character } = rows.find(row => row.title === 'Everyday').children.find(row => row.character === 'mabel');
  const result = await picker.apply({ op, style, character });
  assert.equal(result.ok, true);
  assert.equal(readHandConfig(path).character, 'mabel');
  assert.equal(readHandConfig(path).state, 'off');
  assert.match(result.text, /mabel.*Ghost Hand/i);
  let output = '';
  assert.equal(handCommand(['on'], { path, env: {}, out: line => { output += line; } }), 0);
  assert.match(output, /character.*sleight-mcp menu.*Cursor/i);
  assert.equal(readHandConfig(path).state, 'on');
  assert.equal(readHandConfig(path).character, 'mabel');
});
