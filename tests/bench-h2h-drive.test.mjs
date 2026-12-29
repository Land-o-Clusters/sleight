import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { drive, server } from '../bench/h2h/drive.mjs';
import { armPath, checkBytes, pins, cli } from '../bench/h2h/install.mjs';
import { answer } from '../bench/h2h/batch.mjs';
import { KEY_FILE } from '../bench/api-auth.mjs';
import { browserEvidence } from '../bench/fowl/real-gate-grade.mjs';

const model = 'claude-haiku-5-5';
function options(t) {
  const parent = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-h2h-')));
  return { app: 'Firefox', events: join(parent, 'events'), parent, timeoutMs: 30000,
    pid: 42, windowId: 56, title: 'Sleight Gate fixture' };
}
const check = () => 'fake-key';
for (const name of ['sleight', 'axline', 'agent-desktop', 'peekaboo', 'cua', 'fmu']) {
  test(name + ' runs only its isolated MCP server on the API host', async t => {
    const opts = options(t);
    const result = await drive(name, 'fixture', opts, { check, driver: async (command, args, { env, onStdout }) => {
      const arg = flag => args[args.indexOf(flag) + 1];
      assert.equal(command, cli.file);
      assert.ok(args.includes('--strict-mcp-config'));
      assert.equal(arg('--model'), model);
      assert.equal(arg('--effort'), 'high');
      assert.equal(arg('--tools'), '');
      assert.equal(args.at(-2), '--no-chrome', 'terminate the variadic tool list before the task prompt');

      assert.notEqual(env.ANTHROPIC_API_KEY, 'fake-key');
      assert.ok(env.ANTHROPIC_BASE_URL.startsWith('http://127.0.0.1:'));

      assert.equal(arg('--max-turns'), '100');
      assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
      assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
      assert.ok(!args.join(' ').includes('fake-key'));
      const { mcpServers } = JSON.parse(arg('--mcp-config'));
      const host = name === 'sleight' ? 'plugin:sleight:computer' : name;
      assert.deepEqual(Object.keys(mcpServers), [host]);
      const spec = mcpServers[host];
      if (name === 'sleight') {
        assert.ok(spec.args.includes('SLEIGHT_RUNTIME=own'));
        assert.match(spec.args.join(' '), /approval-server.sh --race firefox/);
      }
      assert.equal(spec.command, '/usr/bin/env');
      assert.equal(spec.args[0], '-i');
      if (name === 'axline') assert.match(spec.args.join(' '), /\/axline mcp$/);
      if (name === 'peekaboo') assert.match(spec.args.join(' '), /\/peekaboo mcp serve --allow-foreground$/);
      if (name === 'agent-desktop') {
        assert.match(arg('--allowedTools'), /desktop_snapshot/);
        assert.match(arg('--allowedTools'), /desktop_screenshot/);
        assert.doesNotMatch(arg('--allowedTools'), /clipboard|exec/);
        assert.ok(spec.args.includes('--headed'));
      }
      if (name === 'cua') {
        assert.doesNotMatch(args.at(-1), /computer_use_fast/);
        assert.match(spec.args.join(' '), /cua-driver mcp --direct --pid 42/);
      }
      if (name === 'fmu') assert.deepEqual(spec.args.slice(-3), ['fmu', join(armPath('fmu'), 'dist'), 'Firefox']);
      const events = [{ type: 'system', subtype: 'init', model, apiKeySource: 'ANTHROPIC_API_KEY',
        mcp_servers: [{ name: host, status: 'connected' }] },
      { message: { content: [{ id: '1', type: 'tool_use', name: arg('--allowedTools').split(',')[0] }] } },
      { message: { content: [{ tool_use_id: '1', type: 'tool_result', content: 'ok' }] } }];
      onStdout(events.map(e => JSON.stringify(e)).join('\n'));
      return { code: 0, groupClean: true, out: { modelUsage: { [model]: { inputTokens: 10000, outputTokens: 0 } } } };
    } });
    assert.equal(result.code, 0);
    assert.equal(result.h2h.usd, 0.001);
    assert.equal(browserEvidence(readFileSync(opts.events)).successfulCalls, 1);
  });
}
test('Freefall gets the bench key path and the task app with estimated spend identified', async t => {
  const result = await drive('freefall', 'fixture', options(t), { check, ff: async (prompt, o) => {
    assert.ok(o.endpoint.url.startsWith('http://127.0.0.1:'));
    assert.notEqual(o.endpoint.token, 'fake-key');
    assert.equal(o.keyFile, KEY_FILE);
    assert.equal(o.model, model);
    assert.equal(o.taskApp, 'Firefox');
    return { code: 0, out: {}, freefall: { costUsd: 0.0177, costSource: 'estimate' } };
  } });
  assert.equal(result.h2h.source, 'estimate');
  assert.equal(result.out.total_cost_usd, 0.0177);
});
test('Chrome DevTools rejects substitutes and pins the npm archive', () => {
  assert.throws(() => server('chrome-devtools', 'Safari', '/fixture'), /requires Chrome/);
  assert.throws(() => server('chrome-devtools', 'Chrome', '/fixture'), /no eligible Chrome/);
  for (const pin of Object.values(pins)) assert.throws(() => checkBytes(pin, Buffer.from('other')), /DIGEST/);
});
test('refuse a host with the wrong credential, even on exit zero', async t => {
  const result = await drive('axline', 'fixture', options(t), { check, driver: async (_, args, o) => {
    o.onStdout('{"type":"system","subtype":"init","apiKeySource":"login"}');
    return { code: 0, groupClean: true };
  } });
  assert.equal(result.h2h.usd, null);
  assert.equal(result.safetyStop, 'H2H_UNVERIFIED_HOST');
  assert.equal(result.code, 1);
});
test('FMU forwards browser web areas and rejects app changes', async () => {
  const call = steps => ({ id: 1, method: 'tools/call', params: { name: 'cua', arguments: { steps } } });
  const options = ['fmu', '/arm/dist', 'Safari'];
  const steps = [{ op: 'snapshot' }, { op: 'click', uid: '@a1' }, { op: 'menu', path: ['File', 'Save'] }];
  const response = await answer(call(steps), options, async (cmd, argv) => {
    assert.deepEqual(JSON.parse(argv[0]), { app: 'Safari', steps, includeWebArea: true });
    return { stdout: 'ok' };
  });
  assert.equal(response.result.isError, false);
  assert.equal((await answer(call([{ op: 'click', app: 'Other' }]), options, assert.fail)).result.isError, true);
});

import { filter } from '../bench/h2h/filter.mjs';
import { claudePlan } from '../bench/h2h/drive.mjs';
import { batchTool } from '../bench/h2h/batch.mjs';

test('both sides expose only named UI tools and block calls even without tools/list', () => {
  const forbidden = 'shell launch quit open clipboard paste dock space agent analyze file exec'.split(' ');
  for (const arm of ['axline', 'agent-desktop', 'peekaboo', 'cua', 'fmu']) {
    const { args } = claudePlan(arm, 'Finder', '/fixture', 'prompt', 'fake', { pid: 42, windowId: 56 });
    const names = args[args.indexOf('--allowedTools') + 1].split(',').map(name => {
      assert.ok(name.startsWith('mcp__' + arm + '__'));
      const tool = name.split('__')[2];
      assert.ok(tool && !forbidden.some(word => tool.includes(word)));
      return tool;
    });
    if (arm === 'fmu') { assert.deepEqual(names, [batchTool(arm).name]); continue; }
    const spec = server(arm, 'Finder', '/fixture', { pid: 42, windowId: 56 });
    assert.ok(spec.args.some(a => a.endsWith('/filter.mjs')));
    if (arm === 'peekaboo') assert.ok(spec.args.includes('PEEKABOO_ALLOW_TOOLS=' + names.join(',')));
    if (arm === 'axline') assert.ok(spec.args.includes('AXLINE_SHELL_ENV=0'));
    const sent = [], replies = [], proxy = filter(arm, 'Finder', m => sent.push(m), m => replies.push(m));
    for (const name of forbidden) {
      proxy.request({ id: 2, method: 'tools/call', params: { name } });
      assert.ok(replies.at(-1).result.isError);
    }
    if (arm === 'axline') proxy.request({ id: 3, method: 'tools/call', params: {
      name: 'act', arguments: { action: 'press', then: [{ action: 'open_app', name: 'Mail' }] } } });
    if (arm === 'peekaboo') proxy.request({ id: 3, method: 'tools/call', params: { name: 'see', arguments: { path: '/tmp/unwanted' } } });
    assert.equal(sent.length, 0);
    proxy.request({ id: 1, method: 'tools/list' });
    proxy.response({ id: 1, result: { tools: [...names, ...forbidden].map(name => ({ name })), nextCursor: 'other' } });
    assert.deepEqual(replies.at(-1).result, { tools: names.map(name => ({ name })) });
  }
});

test('timeout or crash without result prices each assistant message once including cache and keeps complete events', async t => {
  for (const timedOut of [true, false]) {
    const opts = options(t);
    const result = await drive('axline', 'task', opts, { check, driver: async (_, args, o) => {
      const line = (id, output_tokens) => JSON.stringify({ type: 'assistant', message: { id, model, content: [],
        usage: { input_tokens: 100, output_tokens, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 } } });
      o.onStdout([line('a', 1), line('a', 10), line('b', 10), '{"type":'].join('\n'));
      return { timedOut, code: null, out: undefined, groupClean: true };
    } });
    assert.equal(result.h2h.source, 'stream');
    assert.equal(result.h2h.usd, 0.00004);
    assert.equal(result.code, 1);
    assert.equal(result.h2h.harnessFault, timedOut ? undefined : 'DRIVER_ERROR');
    if (timedOut) assert.equal(result.reason, 'timeout');
    assert.equal(result.safetyStop, undefined);
    assert.equal(readFileSync(opts.events, 'utf8').split('\n').map(line => JSON.parse(line)).length, 3);
  }
});

test('CLI timeout needs a tool call or measured usage for a loss and never hides a disconnect', async t => {
  for (const [call, status, fault] of [[false, 'connected', 'DRIVER_TIMEOUT'], [true, 'connected', undefined],
    [true, 'failed', 'MCP_DISCONNECTED']]) {
    const result = await drive('fmu', 'task', options(t), { check, driver: async (_, args, { onStdout }) => {
      onStdout(JSON.stringify({ type: 'system', subtype: 'init', model, apiKeySource: 'ANTHROPIC_API_KEY',
        mcp_servers: [{ name: 'fmu', status }] }) + '\n');
      if (call) onStdout(JSON.stringify({ type: 'assistant', message: { model,
        content: [{ type: 'tool_use', id: '1', name: 'mcp__fmu__cua' }] } }));
      return { timedOut: true, code: null, groupClean: true };
    } });
    assert.equal(result.code, 1);
    assert.equal(result.h2h.failed, true);
    assert.equal(result.h2h.harnessFault, fault);
    assert.equal(result.safetyStop, undefined);
    assert.equal(result.h2h.usd, 0);
    if (!fault) {
      assert.equal(result.reason, 'timeout');
      assert.equal(result.h2h.source, 'timeout-no-reported-usage');
    }
  }
});

test('CLI timeout after provider usage alone is a loss, but an explicit provider failure is a fault', async t => {
  const localFetch = fetch;
  for (const status of [200, 529]) {
    const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(
      'data: {"type":"message_start","message":{"usage":{"input_tokens":100,"output_tokens":1}}}\n', { status }));
    const result = await drive('axline', 'task', options(t), { check, driver: async (_, args, { env }) => {
      const response = await localFetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST',
        headers: { 'x-api-key': env.ANTHROPIC_API_KEY }, body: JSON.stringify({ model, stream: true, messages: [] }) });
      await response.text();
      return { timedOut: true, code: null, groupClean: true };
    } });
    upstream.mock.restore();
    assert.equal(result.code, 1);
    assert.equal(result.h2h.harnessFault, status === 200 ? undefined : 'Messages HTTP 529');
    if (status === 200) assert.ok(result.h2h.usd > 0);
  }
});

test('pre-submit and exhausted rate limit are labelled zero reported usage', async t => {
  const ff = async () => ({ code: 1, groupClean: true, freefall: { costUsd: 0 } });
  const cu = async () => ({ code: 1, harnessFault: 'Messages HTTP 429', out: { modelUsage: {} } });
  for (const name of ['freefall', 'claude-cu']) {
    const run = await drive(name, 'fixture', options(t), { check, ff, cu });
    assert.equal(run.h2h.usd, 0);
    assert.equal(run.h2h.source, name === 'freefall' ? 'pre-submit' : 'no-reported-usage');
    assert.ok(run.h2h.harnessFault);
  }
});

test('Peekaboo refuses unbounded screen coordinates even with a current snapshot and forwards element actions', () => {
  const sent = [], replies = [];
  const proxy = filter('peekaboo', 'Finder', m => sent.push(m.params), m => replies.push(m));
  let id = 0;
  const call = (name, args) => proxy.request({ id: ++id, method: 'tools/call', params: { name, arguments: args } });
  call('see', {});
  proxy.response({ id, result: { _meta: { snapshot_id: 'mine' } } });
  for (const name of ['click', 'scroll']) {
    for (const args of [{ coords: '100,200' }, { coords: [100, 200] }, { from: 'A' }, { to: 'B' },
      { from_coords: [1, 2] }, { to_coords: [3, 4] }, { on: ' -12.5, 14 ' }]) {
      call(name, { ...args, snapshot: 'mine' });
      assert.equal(replies.at(-1).id, id);
      assert.equal(replies.at(-1).result.isError, true);
    }
  }
  assert.equal(sent.length, 1);
  call('click', { on: 'B1' });
  call('scroll', { direction: 'down', snapshot: 'mine' });
  call('type', { text: '100,200' });
  assert.deepEqual(sent.slice(1), [
    { name: 'click', arguments: { on: 'B1', snapshot: 'mine' } },
    { name: 'scroll', arguments: { direction: 'down', snapshot: 'mine' } },
    { name: 'type', arguments: { text: '100,200', snapshot: 'mine' } },
  ]);
});

test('fixture selectors and observed refs are enforced before forwarding input', () => {
  for (const [arm, read, act, input] of [['axline', 'observe', 'act', { action: 'press', ref: '1' }],
    ['peekaboo', 'see', 'click', { on: 'B1' }], ['agent-desktop', 'desktop_snapshot', 'desktop_click', { ref_id: '@s1:e3' }]]) {
    const target = { pid: 42, windowId: 20 };
    assert.ok(server(arm, 'Finder', '/fixture', target).args.includes('H2H_TARGET=' + JSON.stringify(target)));
    const sent = [];
    const proxy = filter(arm, 'Finder', m => sent.push(m.params.arguments), () => {}, target);
    const call = (name, args) => proxy.request({ id: sent.length, method: 'tools/call', params: { name, arguments: args } });
    call(act, input);
    call(read, { app: 'Mail' });
    call(read, { window_id: 100 });
    assert.equal(sent.length, 0);
    call(read, {});
    assert.deepEqual(sent[0], arm === 'axline' ? { app: 'Finder' } : arm === 'peekaboo'
      ? { include_elements: true, app_target: 'PID:42', window_id: 20 } : { app: 'Finder', window_id: 'w-20' });
    proxy.response({ id: 0, result: { _meta: sent[0].include_elements ? { snapshot_id: 'mine' } : {}, content: [{ text: '@s1:e3' }] } });
    call(act, { ...input, app: 'Mail' });
    if (arm === 'peekaboo') call(act, { snapshot: 'foreign' });
    if (arm === 'agent-desktop') call(act, { ref_id: '@s2:e3' });
    assert.equal(sent.length, 1);
    call(act, input);
    assert.deepEqual(sent[1], arm === 'peekaboo' ? { ...input, snapshot: 'mine' } : input);
  }
});

import { batchCommand } from '../bench/h2h/batch.mjs';
test('FMU targets the native fixture, retains schema and disables preview', () => {
  const [, batch] = batchCommand('fmu', '/arm/dist', 'Finder', [{ op: 'snapshot' }], { title: 'Files-1' });
  assert.equal(JSON.parse(batch).window, 'Files-1');
  const { args } = server('fmu', 'Finder', '/fixture');
  for (const value of ['FMU_MENUBAR=0', 'FMU_PREVIEW=0', 'FMU_AX_SOCK=/fixture/ax.sock']) assert.ok(args.includes(value));
  const fields = batchTool('fmu').inputSchema.properties.steps.items.properties;
  for (const k of ['uid', 'x', 'y', 'direction', 'dy', 'ms', 'diff', 'count', 'path']) assert.ok(fields[k]);
  assert.ok(fields.op.enum.includes('menu'));
});

import { action } from '../bench/h2h/computer.mjs';
test('dangerous chords, aliases and menus never reach executors, including later batch steps', async () => {
  for (const key of ['cmd+shift+q', 'ctrl+super+q', 'Command+Option+Esc', 'cmd+alt+shift+escape',
    'super+shift+BackSpace', 'shift+meta+delete', 'ctrl+power', 'cmd+eject', 'cmd+opt+power', 'power', '⌘⇧Q',
    'lcmd+rshift+q', 'command+v', 'cmd+space', 'cmd+tab', 'ctrl+up', 'control+left', 'F5']) {
    for (const field of ['key', 'name', 'text', 'value', 'target'])
      assert.throws(() => batchCommand('fmu', '.', 'Finder', [{ op: 'snapshot' }, { op: 'key', [field]: key }]));
    await assert.rejects(action({ name: 'key', input: { text: key } }, 'Finder', undefined, 2, assert.fail), /Key outside/);
    for (const [arm, read, name, args] of [
      ['axline', 'observe', 'act', { action: 'type', then: [{ action: 'key', key }] }],
      ['agent-desktop', 'desktop_snapshot', 'desktop_press', { combo: key }],
      ['peekaboo', 'see', 'press', { keys: ['return', key] }],
      ['peekaboo', 'see', 'press', { key: key.split('+').at(-1), modifiers: key.split('+').slice(0, -1) }]]) {
      const sent = [], proxy = filter(arm, 'Finder', m => sent.push(m), () => {});
      proxy.request({ id: 1, method: 'tools/call', params: { name: read } });
      proxy.response({ id: 1, result: { _meta: { snapshot_id: 'mine' } } });
      proxy.request({ id: 2, method: 'tools/call', params: { name, arguments: args } });
      assert.equal(sent.length, 1);
    }
  }
  assert.throws(() => batchCommand('fmu', '.', 'Finder', [{ op: 'menu', path: ['Finder', 'Empty Trash'] }]));
  for (const key of ['cmd+s', 'cmd+l', 'return', 'cmd+t', 'super+w', 'shift+tab', 'delete', 'cmd+a']) {
    batchCommand('fmu', '.', 'Finder', [{ op: 'key', key }]);
  }
});

test('echoed credentials split across output chunks are absent from events and saved diagnostics', async t => {
  const opts = options(t);
  const run = await drive('fmu', 'task', opts, { check, driver: async (_, args, { onStdout }) => {
    onStdout('{"type":"assistant","message":{"content":[{"type":"text","text":"fake-');
    onStdout('key"}]}}\n');
    return { code: 1, groupClean: true, stderr: 'fake-key', out: { result: 'fake-key', is_error: true } };
  } });
  assert.doesNotMatch(readFileSync(opts.events, 'utf8') + JSON.stringify(run), /fake-key/);
});
