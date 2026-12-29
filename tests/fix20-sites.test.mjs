import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { createPermissionCheck } from '../plugins/sleight/lib/permissions.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const unknown = /can't tell which site/;
for (const [label, bundleId, url, expected] of [
  ['native', 'com.apple.calculator', undefined, /Done/],
  ['allow-only', 'com.apple.calculator', undefined, /Done/],
  ['known browser', 'com.apple.Safari', undefined, unknown],
  ['registered browser', 'org.example.Browser', undefined, unknown],
  ['embedded web area', 'com.example.Reader', undefined, unknown],
  ['blocked page', 'com.apple.Safari', 'https://example.com/', /You blocked sleight/],
  ['blocked embedded page', 'com.example.Reader', 'https://example.com/', /You blocked sleight/],
  ['other page', 'com.apple.Safari', 'https://other.example/', /Done/],
]) test('Glide with site limits reads ' + label, { skip: replWorkerSkip }, async t => {
  const path = join(registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-sites-')))), 'permissions.json');
  const limits = label === 'allow-only' ? { sites: [], only: ['https://other.example'] } : { sites: ['https://example.com'] };
  writeFileSync(path, JSON.stringify({ version: 1, apps: [], ...limits }), { mode: 0o600 });
  const permissions = createPermissionCheck({ path });
  assert.equal(permissions.state().state, 'ok');
  const app = bundleId === 'com.apple.calculator' ? 'Calculator' : 'Fixture';
  let readId = 0;
  const f = await parityRuntime(t, { permissions, browserLookup: async () => ({ ok: true, ids: ['org.example.Browser'] }),
    nativeRequest(method, params, window) {
      if (method === 'getAXState') return { window, readId: ++readId, truncated: false,
        // The page's own address comes beside the text, as the helper sends it. No window has one.
        text: 'Window: "Draft", App: ' + app + '.\n0 standard window Draft\n\t1 button Done' + (label === 'embedded web area' ? '\n\t2 web area' : ''),
        ...url ? { pages: [url] } : {} };
    } });
  f.patch({ bundleId, app });
  const { result } = await f.call('js', { code: 'var target = await cua.getApp("' + app + '");' });
  assert.ok(f.calls.some(row => row.method === 'getAXState'), plain(result));
  assert.match(plain(result), expected);
});
