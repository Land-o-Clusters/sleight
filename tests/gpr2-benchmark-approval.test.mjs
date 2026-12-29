// Replay the first open from the recorded gint4 TextEdit failure. Only the
// temporary file path changes. The real relay, runtime and driver client run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { benchmarkDecision } from '../bench/approve.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const trace = JSON.parse(readFileSync(new URL('./fixtures/gpr2e-open-trace.json', import.meta.url), 'utf8'));
const env = { BENCH_SUITE: 'world', BENCH_WORLD_TASKS: '["textedit-save","textedit-drag"]' };

test('the recorded open passes the benchmark hook and acquisition reuses its exact app approval', { skip: replWorkerSkip }, async t => {
  const previous = process.env.SLEIGHT_APPROVAL_PROMPT;
  process.env.SLEIGHT_APPROVAL_PROMPT = 'client';
  t.after(() => {
    if (previous === undefined) delete process.env.SLEIGHT_APPROVAL_PROMPT;
    else process.env.SLEIGHT_APPROVAL_PROMPT = previous;
  });
  let replaced = false;
  let documentURL, readId = 0;
  const events = [];
  const f = await parityRuntime(t, {
    capabilities: { elicitation: { form: {} } },
    elicit({ params }) {
      events.push(params);
      return benchmarkDecision({ mcp_server_name: 'plugin:sleight:computer', ...params,
        requested_schema: params.requestedSchema }, env)?.hookSpecificOutput ?? { action: 'decline' };
    },
    nativeRequest(method, params, window) {
      if (method === 'localTool' && params.args?.[1]?.op === 'open') {
        documentURL = pathToFileURL(params.args[1].path).href;
      }
      // The approval trace records the open call, not a tree. Model its
      // successful document using the root URL field in gmb1-textedit-window.txt
      // (2026-11-14T10-03-12-538Z TextEdit window-drag recording).
      if (method === 'getAXState') return { window, readId: ++readId, truncated: false,
        text: `Window: "${window.title}", App: TextEdit.\n0 standard window ${window.title}${documentURL ? ', URL: ' + documentURL : ''}\n\t1 button Done` };
      if (method !== 'resolveApp') return;
      const path = '/System/Applications/TextEdit.app';
      return { app: { id: window.bundleId, name: window.app, path, running: true, pid: window.pid,
        processStart: window.processStart, ...params.inspectGrant ? { identity: {
          bundleId: window.bundleId, path, executablePath: path + '/Contents/MacOS/TextEdit',
          codeIdentifier: window.bundleId, signingAuthority: 'apple', teamIdentifier: '',
          cdHash: (replaced ? 'b' : 'a').repeat(40),
        } } : {} }, windows: [window] };
    },
  });
  const path = join(f.directory, 'bac970f3.txt');
  writeFileSync(path, 'fixture');
  const open = () => f.call(trace.call.name, { ...trace.call.arguments, path });
  const result = await open();
  assert.notEqual(result.result.isError, true, plain(result.result));
  assert.deepEqual(events, [{ ...trace.elicitation,
    message: 'Allow Computer Use in "com.apple.TextEdit" to open "bac970f3.txt"?' }]);
  assert.equal(f.calls.filter(row => row.method === 'localTool' && row.params.args[1].op === 'open').length, 1);
  assert.ok(f.calls.some(row => row.method === 'getAXState'), 'automatic acquisition reads the opened window');
  assert.match(plain(result.result), /Window handle:/);
  const read = () => f.call('js', { code: 'var app = await cua.getApp("TextEdit"); await app.getAXState({ disableDiffing: true });' });
  assert.notEqual((await open()).result.isError, true);
  assert.equal(events.length, 1, 'the same app reuses its session approval');
  assert.notEqual((await read()).result.isError, true);

  replaced = true;
  const replacement = await open();
  assert.notEqual(replacement.result.isError, true, plain(replacement.result));
  assert.equal(events.length, 2, 'a replacement signature needs another benchmark decision');
  assert.notEqual((await read()).result.isError, true);

  f.patch({ bundleId: 'org.fixture.Other', app: 'TextEdit' });
  const before = f.calls.filter(row => row.method === 'localTool').length;
  assert.equal((await open()).result.isError, true, 'a foreign bundle named TextEdit is outside the allowlist');
  assert.equal(events.length, 3);
  assert.equal(f.calls.filter(row => row.method === 'localTool').length, before, 'unapproved app opens nothing');
  assert.deepEqual(f.cards, []);
  assert.deepEqual(f.writes, [], 'no Always allow is written');
});
