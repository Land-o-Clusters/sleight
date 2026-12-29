import test from 'node:test';
import assert from 'node:assert/strict';
import { computer } from '../bench/h2h/computer.mjs';
import { browserEvidence } from '../bench/fowl/real-gate-grade.mjs';
import { computerSources } from '../bench/h2h/build.mjs';
import { pins, checkBytes } from '../bench/h2h/install.mjs';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

test('R1 and R4 offline Swift panel and capture errors reach the recoverable action path', { skip: process.platform !== 'darwin' }, async t => {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-h2h-panel-')));
  const binary = join(dir, 'fixture');
  const options = { encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL' };
  const built = spawnSync('/usr/bin/swiftc', ['-parse-as-library', '-D', 'H2H_OFFLINE',
    ...computerSources, '-o', binary], options);
  assert.equal(built.status, 0, built.stderr);
  assert.equal(spawnSync(binary, ['hosted'], options).status, 0);
  for (const [scenario, code, message] of [['panel', 15, /window/i], ['second', 15, /window/i], ['replaced', 15, /window/i], ['capture', 16, /capture/i], ['front', 11, /H2H_FRONT_APP/]]) {
    const child = spawnSync(binary, [scenario], { ...options, timeout: 5000 });
    assert.equal(child.status, code, scenario);
    await assert.rejects(action({ name: 'screenshot', input: {} }, 'TextEdit', null, 7,
      async () => ({ groupClean: true, exit: { code: child.status } }), 33), message);
  }
});

test('Claude API toolset executes a batch in order and returns measured usage without storing pixels', async () => {
  checkBytes(pins['claude-cu'], Buffer.concat(computerSources.map(file => readFileSync(file))));
  const events = [], calls = [], bodies = [];
  const result = await computer('fixture', { app: 'Safari', timeoutMs: 10000, key: 'fake', emit: e => events.push(JSON.stringify(e)),
    request: async (body, key) => {
      bodies.push(structuredClone(body));
      assert.equal(key, 'fake');
      return { model: body.model, usage: { input_tokens: 31, output_tokens: 7 }, ...(calls.length
        ? { stop_reason: 'end_turn', content: [{ type: 'text', text: 'RESULT: done' }] }
        : { stop_reason: 'tool_use', content: ['screenshot', 'key'].map(name =>
          ({ type: 'tool_use', id: name, name, input: {}, toolset_name: 'computer' })) }) };
    },
    perform: async call => { calls.push(call.name); return call.name === 'key' ? 'ok' : [{ data: 'pixels' }]; } });
  assert.equal(result.code, 0);
  assert.equal(bodies[0].output_config.effort, 'high');
  assert.equal(bodies[0].tools[0].type, 'computer_toolset_20260801');
  assert.deepEqual(calls, ['screenshot', 'key']);
  assert.equal(bodies[1].messages.at(-1).content[0].content[0].data, 'pixels');
  assert.equal(result.out.modelUsage['claude-haiku-5-5'].inputTokens, 62);
  assert.equal(browserEvidence(events.join('\n')).successfulCalls, 2);
  assert.ok(!events.join('').includes('pixels'));
});
test('a foreign toolset is refused before input', async () => {
  const result = await computer('fixture', { app: 'Safari', timeoutMs: 10000, emit() {},
    request: async body => ({ model: body.model, usage: { input_tokens: 30, output_tokens: 3 }, stop_reason: 'tool_use',
      content: [{ type: 'tool_use', name: 'key' }] }), perform: () => assert.fail() });
  assert.match(result.reason, /unexpected tool/);
});

import { action, nativePreparation, probeComputer } from '../bench/h2h/computer.mjs';
import { executeRealTask } from '../bench/real-run.mjs';
import { drive } from '../bench/h2h/drive.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

test('probe checks grants without input', () => {
  assert.throws(() => probeComputer(() => { throw Object.assign(Error(), { status: 10 }); }), /H2H_GRANT/);
  probeComputer((file, args) => assert.deepEqual(args, ['--probe']));
});
for (const name of ['claude-cu', 'freefall']) test(name + ' verifies native focus before timing and refuses submission on failure', async t => {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-cu-')));
  const order = [];
  t.mock.method(Date, 'now', () => { order.push('clock'); return 100; });
  const ctx = { dir };
  const task = { app: 'Finder', prompt: () => 'p', check: () => false,
    setup() { order.push('setup'); ctx.windowLeases = [{ pid: 42 }]; } };
  const row = await executeRealTask(task, ctx,
    { lockHeld: true, prepareDrive: nativePreparation(name, task, ctx, undefined, async (call, app, signal, pid) => {
      await Promise.resolve();
      order.push([call.name, app, pid]); throw Error('H2H_FRONT_APP');
    }), drive: (prompt, ctx, callbacks) => {
      order.push('drive');
      return drive(name, prompt, { ...callbacks, events: join(dir, 'events') }, { check: () => 'fake', cu: assert.fail, ff: assert.fail });
    } });
  assert.deepEqual(order.slice(0, 4), ['setup', ['activate', 'Finder', 42], 'clock', 'drive']);
  assert.equal(row.h2h.harnessFault, 'H2H_FRONT_APP');
  assert.equal(row.h2h.source, 'pre-submit');
  assert.equal(row.h2h.usd, 0);
});
test('bad input and missed hit tests return tool errors, lost grants or focus end as harness faults', async () => {
  for (const code of [12, 10, 11, 13]) {
    let turns = 0;
    const run = await computer('task', { app: 'Firefox', pid: 55, timeoutMs: 1000, emit() {},
      perform: (...args) => action(...args, async (_, __, { input }) => {
        assert.equal(JSON.parse(input.read()).pid, 55);
        return { groupClean: true, exit: { code } };
      }),
      request: async body => {
        if (turns++) {
          assert.equal(body.messages.at(-1).content[0].is_error, true);
          return { model: body.model, usage: { input_tokens: 3, output_tokens: 2 }, stop_reason: 'end_turn', content: [] };
        }
        return { model: body.model, usage: { input_tokens: 3, output_tokens: 2 }, stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 'x', name: 'key', input: { text: 'return' }, toolset_name: 'computer' }] };
      } });
    assert.equal(turns, code === 12 ? 2 : 1);
    if (code !== 12) assert.match(run.harnessFault, /^H2H_/);
  }
});

test('computer deadlines distinguish a first request, an in-flight action and outer cancellation', async t => {
  for (const phase of ['first', 'usage', 'action', 'cancel', 'fault']) {
    const deadline = new AbortController(), owner = new AbortController();
    const timer = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
    const expire = () => deadline.abort(new DOMException('deadline', 'TimeoutError'));
    const result = await computer('task', { signal: owner.signal, timeoutMs: 1000, emit() {},
      request: async (body, key, signal) => {
        if (phase === 'first') { expire(); signal.throwIfAborted(); }
        if (phase === 'usage') {
          expire();
          return { model: body.model, usage: { input_tokens: 10, output_tokens: 1 }, stop_reason: 'end_turn', content: [] };
        }
        return { model: body.model, usage: { input_tokens: 0, output_tokens: 0 }, stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: '1', name: 'screenshot', input: {}, toolset_name: 'computer' }] };
      },
      perform: async (call, app, signal) => {
        if (phase === 'cancel') owner.abort();
        else expire();
        if (phase === 'fault') throw Error('H2H_GROUP_UNCLEAN');
        return action(call, app, signal, undefined, async () => ({ groupClean: true, cancelled: true, exit: { code: null } }));
      } });
    timer.mock.restore();
    assert.equal(result.code, 1);
    assert.equal(result.timedOut, phase !== 'cancel');
    assert.equal(result.cancelled, phase === 'cancel');
    if (phase === 'first') assert.equal(result.harnessFault, 'DRIVER_TIMEOUT');
    if (phase === 'action' || phase === 'usage') {
      assert.equal(result.reason, 'timeout');
      assert.equal(result.harnessFault, undefined);
    }
    if (phase === 'fault') {
      assert.equal(result.harnessFault, 'H2H_GROUP_UNCLEAN');
      assert.equal(result.groupClean, false);
    }
  }
});

test('Messages 429 and 529 back off within the deadline and report an exhausted first turn', async () => {
  const waits = [];
  const result = await computer('task', { timeoutMs: 20000, pause: async ms => waits.push(ms),
    request: async () => { throw Object.assign(Error('busy'), { status: waits.length ? 529 : 429 }); } });
  assert.deepEqual(waits, [1000, 2000, 4000]);
  assert.equal(result.harnessFault, 'busy');
  assert.equal(result.out.num_turns, 0);
});

import { messagesEndpoint } from '../bench/h2h/messages.mjs';

test('direct history preserves all cached bytes and tool IDs across 100 image turns', async () => {
  let turn = 0, prefix = [];
  const result = await computer('task', { timeoutMs: 1000, emit() {},
    perform: async call => [{ type: 'image', data: call.id }],
    request: async body => {
      assert.deepEqual(body.cache_control, { type: 'ephemeral' });
      assert.deepEqual(body.messages.slice(0, prefix.length), prefix);
      prefix = structuredClone(body.messages);
      const blocks = body.messages.flatMap(m => m.content).filter(b => b.type === 'tool_result');
      assert.equal(blocks.length, turn * 2);
      const images = blocks.flatMap(b => b.content).filter(c => c.type === 'image');
      assert.deepEqual(images.map(i => i.data), blocks.map(b => b.tool_use_id));
      turn++;
      return { model: body.model, usage: { input_tokens: 10, output_tokens: 3 }, stop_reason: 'tool_use',
        content: ['a', 'b'].map(s => ({ type: 'tool_use', name: 'screenshot', id: s + turn, input: {}, toolset_name: 'computer' })) };
    } });
  assert.equal(result.reason, 'computer turn limit');
  assert.equal(turn, 100);
});

test('the authenticated CLI boundary preserves images before the fixed upstream request', async t => {
  let sent;
  const endpoint = await messagesEndpoint('fake-key', { request: async (url, options) => {
    sent = { url, ...options };
    return new Response('fixture');
  } });
  t.after(() => endpoint.close());
  const messages = [{ role: 'user', content: Array.from({ length: 7 }, (_, i) =>
    ({ type: 'tool_result', tool_use_id: String(i), content: [{ type: 'image', data: String(i) }] })) }];
  const call = (token, path = '/v1/messages') => fetch(endpoint.url + path, { method: 'POST', headers: { 'x-api-key': token },
    body: JSON.stringify({ messages, model: 'claude-haiku-5-5' }) });
  assert.equal((await call('bad')).status, 403);
  assert.equal((await call(endpoint.token, '/other')).status, 403);
  assert.equal(sent, undefined);
  assert.equal(await (await call(endpoint.token)).text(), 'fixture');
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(sent.headers['x-api-key'], 'fake-key');
  assert.equal(JSON.parse(sent.body).output_config.effort, 'high');
  const blocks = JSON.parse(sent.body).messages[0].content;
  assert.equal(blocks.length, 7);
  assert.deepEqual(blocks.flatMap(b => b.content).filter(b => b.type === 'image').map(b => b.data), ['0', '1', '2', '3', '4', '5', '6']);
});

test('Freefall counts cumulative SSE deltas once and refuses a request beyond the remaining credit', async t => {
  let calls = 0;
  const endpoint = await messagesEndpoint('fake', { credit: 0.0013, request: async () => {
    calls++;
    return new Response('data: {"type":"message_start","message":{"usage":{"input_tokens":4500,"output_tokens":1}}}\n' +
      'data: {"type":"message_delta","usage":{"output_tokens":200}}\n');
  } });
  t.after(() => endpoint.close());
  const call = () => fetch(endpoint.url + '/v1/messages', { method: 'POST', headers: { 'x-api-key': endpoint.token },
    body: JSON.stringify({ messages: [], model: 'claude-haiku-5-5', max_tokens: 200, stream: true }) });
  assert.equal((await call()).status, 200);
  assert.equal(endpoint.costUsd, 0.00055);
  assert.equal((await call()).status, 402);
  assert.equal(endpoint.capped, true);
  assert.equal(calls, 1);
});

test('zoom returns pixels, closed windows return text, and dated models retain alias billing', async () => {
  for (const code of [0, 14]) {
    const response = await action({ name: 'zoom', input: { region: [2, 1, 50, 60] } }, 'Safari', null, 3,
      async () => ({ groupClean: true, exit: { code }, stdout: 'image' }));
    if (code === 14) assert.match(response, /No fixture window/);
    else assert.equal(response[0].source.data, 'image');
  }
  let turn = 0;
  const result = await computer('task', { timeoutMs: 1000, emit() {}, perform: async () => 'ok',
    request: async body => {
      assert.equal(body.tools[0].configs.zoom, undefined);
      assert.equal(body.tools[0].configs.left_click_drag, undefined);
      assert.equal(body.tools[0].configs.left_mouse_down.enabled, false);
      return { model: body.model + '-20261219', usage: { input_tokens: 2, output_tokens: 1 },
        ...(turn++ ? { stop_reason: 'end_turn', content: [] } : { stop_reason: 'tool_use',
          content: [{ type: 'tool_use', name: 'zoom', toolset_name: 'computer', id: 'z', input: {} }] }) };
    } });
  assert.equal(result.code, 0);
  assert.equal(result.out.modelUsage['claude-haiku-5-5'].inputTokens, 4);
});

test('F2 changed or multiple fixture windows give the model a recoverable tool error, front-app loss still stops', async () => {
  const run = code => async () => ({ exit: { code }, groupClean: true });
  const call = { name: 'screenshot', input: {}, id: 's', type: 'tool_use', toolset_name: 'computer' };
  await assert.rejects(action(call, 'TextEdit', null, 7, run(11), 33), /H2H_FRONT_APP/);
  const responses = [];
  const result = await computer('fixture', { app: 'TextEdit', pid: 7, windowId: 33, timeoutMs: 5000, emit() {},
    perform: (op, app, signal, pid) => op.name === 'screenshot' ? action(op, app, signal, pid, run(15), 33) : 'ok',
    request: async body => {
      responses.push(body.messages.at(-1));
      const n = responses.length;
      return { model: body.model, usage: { input_tokens: 1, output_tokens: 1 },
        stop_reason: n < 3 ? 'tool_use' : 'end_turn', content: n === 1 ? [call] :
          n === 2 ? [{ ...call, id: 'w', name: 'wait', input: { duration: 0 } }] : [{ type: 'text', text: 'done' }] };
    } });
  assert.equal(result.harnessFault, undefined);
  assert.equal(result.code, 0);
  assert.equal(responses[1].content[0].is_error, true);
  assert.match(responses[1].content[0].content, /window/i);
  assert.equal(responses[1].content[0].tool_use_id, 's');
});

test('the default executor pin survives model-supplied expected and drag endpoints travel together', async () => {
  const call = { name: 'left_click_drag', input: { start_coordinate: [12,34], coordinate: [20,50], expected: 101 } };
  await action(call, 'TextEdit', null, 13, async (_, args, { input }) => {
    let raw = '';
    for await (const chunk of input) raw += chunk;
    assert.deepEqual(JSON.parse(raw), { name: 'left_click_drag', start_coordinate: [12,34], coordinate: [20,50],
      pid: 13, windowId: 33, app: 'TextEdit' });
    return { exit: { code: 0 }, groupClean: true, stdout: 'ok' };
  }, 33);
});
