// open_file after a failed launch said "macOS couldn't open ..." and "Input may have been delivered" in one reply (2026-12-25).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMacDriverTools } from '../plugins/sleight/lib/mac-driver/tools.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

async function words(t, fields) {
  const path = join(registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-openrace2-'))), 'note.txt');
  writeFileSync(path, 'note');
  const tools = createMacDriverTools({ resolve: async () => 'com.apple.TextEdit', driver: { ping: async () => ({}),
    request: async () => { throw Object.assign(Error('It went wrong.'), { code: 'IDENTITY_CHANGED', ...fields }); } } });
  const result = await tools.openDocument({ app: 'TextEdit', path });
  assert.equal(result.isError, true);
  return result.content[0].text.replace(path, '<path>');
}
for (const delivery of ['unknown', 'sent-unverified']) test('after the launch went out the file may be open: ' + delivery, async t => {
  const text = await words(t, { delivery, retry: 'read-first' });
  assert.ok(text.startsWith("sleight couldn't confirm that <path> opened in TextEdit, so it may be open: It went wrong."), text);
  assert.doesNotMatch(text, /couldn't open/);
});
test('a refusal before anything went out says so, and nothing about delivered input', async t => {
  assert.equal(await words(t, { delivery: 'not-sent', retry: 'safe' }), "sleight didn't open <path> in TextEdit: It went wrong.");
});

// The app was there for the approval, and only the lookup after it failed. "macOS has no app named" is for an app that isn't there.
for (const [code, message, wanted] of [
  ['DEADLINE_EXCEEDED', 'Driver request timed out.', "sleight couldn't look up TextEdit, so it didn't open <path>: Driver request timed out."],
  ['APP_NOT_FOUND', 'The requested app could not be found.', 'macOS has no app named TextEdit.'],
]) test('a lookup that ends in ' + code + ' says so, with and without a blocked list', async t => {
  const path = join(registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-openrace2-'))), 'note.txt');
  writeFileSync(path, 'note');
  const methods = [], tools = createMacDriverTools({ driver: { ping: async () => ({}),
    request: async method => { methods.push(method); throw Object.assign(Error(message), { code }); } } });
  for (const result of [await tools.openDocument({ app: 'TextEdit', path }),
    await tools.call('open_file', { app: 'TextEdit', path }, async () => true, undefined, undefined, { blocked: () => undefined })]) {
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text.replace(path, '<path>'), wanted);
  }
  assert.deepEqual([...new Set(methods)], ['resolveApp']);
});
