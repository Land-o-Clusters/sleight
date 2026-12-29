import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// Each bank contributes the address row and ancestry from its last full read,
// the original tool call, the guarded-text event, and the to-client refusal.
const lines = readFileSync(new URL('./fixtures/gtxt1-safari-url.jsonl', import.meta.url), 'utf8')
  .trimEnd().split('\n').map(line => JSON.parse(line));
const cases = [];
for (let i = 0; i < lines.length; i += 4) {
  const [{ bank, tree }, call, guarded, stop] = lines.slice(i, i + 4);
  const code = call.message.content.find(item => item.type === 'tool_use').input.code;
  const [, handle, quoted] = /await (\w+)\.typeText\(("[^"]+")\)/.exec(code);
  const result = stop.msg.result;
  const refusal = result.content.find(item => item.text?.includes('step=text-receiver')).text;
  const [, role, subrole, sameWindow, attachedPopup, oldPartial] =
    /receiverRole=(\w+); receiverSubrole=(\w+); sameWindow=(\w+); attachedPopup=(\w+); oldPartial=(\w+);/.exec(refusal);
  // Keep the recorded address index while replacing unrelated AX rows.
  const numbered = [];
  for (const row of tree) {
    const number = /^\s*(\d+) /.exec(row)?.[1];
    while (number !== undefined && numbered.length - 1 < Number(number)) {
      const index = numbered.length - 1;
      numbered.push('\t'.repeat(index < 96 ? 1 : 2) + index + ' container');
    }
    numbered.push(row);
  }
  cases.push({ bank, tree: numbered.join('\n'), code, handle, quoted, window: result._meta['codex/toolSurface'].window,
    fault: { code: 'TARGET_CHANGED', step: 'text-receiver', delivery: 'unknown', retry: 'read-first',
      personTookOver: Boolean(guarded.msg.personInput), charactersDelivered: guarded.msg.charactersDelivered,
      textReceiver: { role, subrole, sameWindow, attachedPopup, oldPartial } },
  });
}
const diagnostics = result => result.content.map(item => item.text?.split(/^Window: /m)[0]).filter(Boolean).join('\n');
const read = 'getAXState({ disableDiffing: true })';

async function replay(t, sample, { tree = sample.tree, code = sample.code, fault = sample.fault } = {}) {
  const posts = [];
  const h = await fixture(t, { initial: tree, windowPatch: sample.window, realPolicy: true,
    // The recording ended with only a partial read for the recovery advice.
    readTruncated: () => posts.includes('typeText'),
    onRequest(method, params, { window }) {
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart, running: true }, windows: [window] };
      if (!['click', 'pressKey', 'typeText', 'setValue'].includes(method)) return;
      assert.equal(params.windowId, sample.window.windowId);
      posts.push(method);
      if (method === 'typeText') throw Object.assign(Error(fault.code + ' step=' + fault.step), fault);
      return { window, delivery: 'sent-verified' };
    },
  });
  const acquired = await h.js(`let ${sample.handle} = await cua.getApp({windowId: "${sample.window.windowId}"}); await ${sample.handle}.${read};`);
  assert.equal(acquired.isError, false, JSON.stringify({
    calls: h.calls.map(call => call.method),
    errors: acquired.content.filter(item => item.text?.startsWith('sleight:')),
  }));
  const stopped = await h.js(code);
  assert.equal(stopped.isError, true);
  assert.deepEqual(posts, ['click', 'typeText'], 'the recorded Return never reaches the driver');
  return stopped;
}

for (const sample of cases) test(`GTXT1 replays the ${sample.bank} address stop`, { skip: replWorkerSkip }, async t => {
  const stopped = await replay(t, sample);
  const out = diagnostics(stopped), count = sample.fault.charactersDelivered;
  assert.match(out, /TARGET_CHANGED/);
  assert.match(out, new RegExp(`(?:${count} of 56 characters|prefix of ${count} characters)`));
  assert.match(out, /sameWindow=yes; attachedPopup=no/);
  // strip1b deleted mac-safety's textOpenRecovery mark, so the stop carries the general fill advice in place of the
  // open() advice.
  assert.match(out, /Use app\.fill\(<field>, "<full text>"\)/);
  assert.ok(!out.includes(JSON.parse(sample.quoted)), 'diagnostics omit the URL');
});

const sample = cases[2];
for (const [label, change] of [
  ['ordinary text', { code: sample.code.replace(sample.quoted, '"plain search words"') }],
  ['unsupported scheme', { code: sample.code.replace(sample.quoted, '"file:///private/test"') }],
  ['another field', { tree: sample.tree.replaceAll('WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD', 'OTHER_FIELD')
    .replace('ID: OTHER_FIELD,', 'Value: private-field-text, ID: OTHER_FIELD,') }],
  ['unproven window', { fault: { ...sample.fault, textReceiver: { ...sample.fault.textReceiver, sameWindow: 'unknown' } } }],
  ['value changed', { fault: { ...sample.fault, step: 'text-value', textReceiver: undefined } }],
  ['person input', { fault: { ...sample.fault, code: 'PERSON_TOOK_OVER', step: undefined,
    personTookOver: true, textReceiver: undefined } }],
]) test(`GTXT1 preserves the stop for ${label}`, { skip: replWorkerSkip }, async t => {
  const stopped = await replay(t, sample, change);
  const out = diagnostics(stopped);
  assert.doesNotMatch(out, /app\.open\(<the URL>\)/);
  if (label === 'person input') assert.match(out, /PERSON_TOOK_OVER/);
  else assert.match(out, /TARGET_CHANGED/);
  assert.doesNotMatch(out, /private-field-text/);
});
