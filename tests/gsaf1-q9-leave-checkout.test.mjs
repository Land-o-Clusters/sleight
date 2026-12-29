import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createIntentVerbs } from '../plugins/sleight/lib/repl/intent-verbs.mjs';

const rows = ['./fixtures/gsaf1-q9-trace.jsonl', './fixtures/gsaf2-d44-trace.jsonl'].flatMap(file =>
  readFileSync(new URL(file, import.meta.url), 'utf8').trim().split('\n').map(JSON.parse));
const row = name => rows.find(at => at.index === name);
const mdn = 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/418';
const shop = 'http://127.0.0.1:5420/t/shipping-link/shop/';
const handoff = 'http://127.0.0.1:5420/t/handoff/shop/';
async function replayOpen(name, url) {
  const read = row(name).wire.find(w => w.method === 'getAXState').answer;
  const posts = [];
  const verbs = createIntentVerbs({
    scope: (_name, _args, run) => run(), write() {}, rearm() {},
    read: async () => ({ ...read, bundleId: read.window.bundleId }),
    act(method, ...args) {
      posts.push([method, ...args]);
      return { delivery: 'sent-verified' };
    },
  });
  await verbs.open(url, { timeoutMs: 0 });
  return posts;
}

for (const [name, url] of [['q9-firefox', mdn], ['q9-safari', shop], ['d44-firefox-exit', handoff]]) {
  test(`${name} open uses the address shortcut, then writes the requested URL once`, async () => {
    assert.deepEqual(await replayOpen(name, url), [['pressKey', 'super+l'], ['typeText', url], ['pressKey', 'Return']]);
  });
}
