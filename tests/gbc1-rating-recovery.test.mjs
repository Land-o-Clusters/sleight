import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const recordings = JSON.parse(readFileSync(new URL('./fixtures/gbc1-rating-recordings.json', import.meta.url)));
const ratings = [47, 62, 69, 84];
const testOptions = { skip: replWorkerSkip, timeout: 15000 };
const screenshot = { mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' };

async function fixture(t, recording, { unverified = false } = {}) {
  const [, title, app] = /^Window: "(.*)", App: (.*)\./.exec(recording.before);
  const bundleId = 'com.apple.Safari';
  const checked = new Set();
  let readId = 0, truncated = unverified;
  const f = await parityRuntime(t, {
    nativeRequest(method, params, window) {
      if (method === 'resolveApp') return {
        app: { id: bundleId, name: app, pid: window.pid, processStart: window.processStart,
          path: '/Applications/Safari.app' }, windows: [window],
      };
      if (method === 'getAXState') {
        const tree = recording.before.split('\n').map(line => {
          const row = /^\s*(\d+) radio button\b/.exec(line);
          return row && checked.has(Number(row[1])) ? recording.checked[row[1]].slice(2) : line;
        });
        if (checked.size && truncated) tree.length = tree.findIndex(line => /^\s*48 /.test(line));
        return { window, readId: ++readId, truncated: checked.size > 0 && truncated, text: tree.join('\n') };
      }
      if (method === 'getScreenshot') return { window, screenshot };
      if (method === 'click') {
        const [row] = params.args;
        assert.ok(ratings.includes(row), `native click ${row}`);
        assert.ok(!checked.has(row), `radio ${row} must only be posted once`);
        checked.add(row);
        return { window, delivery: row === 47 && unverified ? 'sent-unverified' : 'sent-verified',
          requiresRead: true, retry: 'read-first' };
      }
    },
  });
  f.patch({ windowId: recording.windowId, title, app, bundleId });
  const js = async code => (await f.call('js', { code })).result;
  assert.equal((await js(`var app = await cua.getApp({windowId: "${recording.windowId}"});`)).isError, false);
  return { js, fullRead: () => { truncated = false; },
    clicks: () => f.calls.filter(row => row.method === 'click').map(row => row.params.args[0]) };
}

// D157 deleted the read-first refusal after an unverified click with no complete read; the plain replay stays.
for (const recording of recordings) {
  const lane = recording.source.split('-')[0];
  test(`GBC1 ${lane} posts each retained rating once`, testOptions, async t => {
    const f = await fixture(t, recording);
    const result = await f.js(recording.cell);
    const out = plain(result);
    assert.equal(result.isError, false, out);
    assert.deepEqual(f.clicks(), ratings);
    const read = await f.js('await app.getAXState({disableDiffing: true});');
    for (const rating of ratings) assert.match(plain(read), new RegExp(`^.*\\b${rating} radio button \\(checked,.*Value: 1$`, 'm'));
  });
}
