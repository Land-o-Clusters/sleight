// The MCP host smoke's verdicts with the claude process replaced. The live run itself is scripts/host-smoke-mcp.mjs.
// Fixture shapes: the init event's mcp_servers entry ({ name: 'plugin:sleight:computer', status: 'connected' }) is the
// stream-json shape tests/bench-battery.test.mjs records from Claude Code; the getState line is the driver state object
// lib/repl/worker.mjs writes with JSON.stringify (keys from lib/mac-driver/native/DriverInventory.swift), after the
// first-call docs item that starts with "## Computer Use" (lib/repl/docs-mac.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { mcpCases, judge, runMcpSmoke, claudeArgs, caseEnv, casePrompt, appCount, summaryOf, SERVER, JS_TOOL, GET_STATE } from '../scripts/host-smoke-mcp.mjs';
import { parseStream } from '../scripts/host-smoke.mjs';

const pluginDir = realpathSync(new URL('../plugins/sleight', import.meta.url).pathname);
const temp = prefix => realpathSync(trackTemp(mkdtempSync(join(tmpdir(), prefix))));
const own = mcpCases().find(item => item.id === 'own-get-state'), engine = mcpCases().find(item => item.id === 'engine-start');
const state = JSON.stringify({ apps: [{ id: 'com.apple.finder', name: 'Finder', path: '/System/Library/CoreServices/Finder.app',
  running: true, pid: 123, processStart: 1, useCount: 0, hidden: false }], windows: [], errors: [] });
const docs = '## Computer Use\nUse cua.getApp for one app.';

function stream({ plugins = [{ name: 'sleight', path: pluginDir, version: '2.0.0' }], mcp = [{ name: SERVER, status: 'connected' }], calls = [] } = {}) {
  const lines = [{ type: 'system', subtype: 'init', claude_code_version: '2.1.309', model: 'claude-haiku-5-5', session_id: 's1', plugins, mcp_servers: mcp }];
  calls.forEach(({ name, input, result }, index) => {
    lines.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${index}`, name, input }] } });
    if (result) lines.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${index}`, is_error: result.isError,
      content: result.blocks.map(text => ({ type: 'text', text })) }] } });
  });
  lines.push({ type: 'result', subtype: 'success' });
  return lines.map(line => JSON.stringify(line)).join('\n') + '\n';
}
const read = (result = { isError: false, blocks: [docs, state] }, code = GET_STATE) => ({ name: JS_TOOL, input: { code, title: 'Listing apps' }, result });
const verdict = (smokeCase, options) => judge(smokeCase, { pluginDir, ...options });
const ok = (calls, extra) => ({ stdout: stream({ calls, ...extra }), exitCode: 0, seconds: 1 });

test('parseStream keeps MCP server statuses and pairs MCP tool calls with their result blocks', () => {
  const parsed = parseStream(stream({ mcp: [{ name: SERVER, status: 'pending' }, { name: 'other', status: 'failed' }], calls: [read()] }));
  assert.deepEqual(parsed.init.mcpServers, [{ name: SERVER, status: 'pending' }, { name: 'other', status: 'failed' }]);
  assert.equal(parsed.calls[0].name, JS_TOOL);
  assert.equal(parsed.calls[0].result.text, docs + '\n' + state);
  assert.equal(appCount(parsed.calls[0].result.text), 1);
  for (const text of ['', docs, '{"apps":[],"windows":[]}', '{"apps":[{"id":1}],"windows":[]}', '{"apps":[{"id":"a","name":"A"}]}', '{not json'])
    assert.equal(appCount(text), 0, text);
});

test('judge: a Glide getState read that lists apps passes, and nothing else does', () => {
  assert.equal(verdict(own, { stream: stream({ calls: [read()] }) }).verdict, 'pass');
  assert.equal(verdict(own, { stream: stream({ calls: [read(undefined, 'await cua.getState()')] }) }).verdict, 'pass');
  const error = verdict(own, { stream: stream({ calls: [read({ isError: true, blocks: ['Accessibility permission is off'] })] }) });
  assert.deepEqual([error.outcome, error.verdict], ['error', 'fail']);
  const empty = verdict(own, { stream: stream({ calls: [read({ isError: false, blocks: [docs, '{"apps":[],"windows":[],"errors":[]}'] })] }) });
  assert.deepEqual([empty.outcome, empty.verdict], ['no-app-list', 'fail']);
  // Another call in the session: an extra js action could have opened a window or sent input.
  const extra = verdict(own, { stream: stream({ calls: [read(), read(undefined, 'let app = await cua.getApp("Finder");')] }) });
  assert.deepEqual([extra.outcome, extra.verdict], ['other-calls', 'fail']);
  assert.equal(verdict(own, { stream: stream({ calls: [read(undefined, 'await cua.listApps();')] }) }).verdict, 'inconclusive');
  assert.equal(verdict(own, { stream: stream() }).outcome, 'not-issued');
  assert.equal(verdict(own, { stream: stream({ calls: [{ ...read(), result: undefined }] }), timedOut: true }).outcome, 'no-result');
  assert.equal(verdict(own, { stream: '', timedOut: true }).outcome, 'timeout');
  assert.equal(verdict(own, { stream: stream({ plugins: [{ name: 'sleight', path: '/elsewhere' }], calls: [read()] }) }).outcome, 'plugin-not-loaded');
});

test('judge: the computer server must be listed and connected', () => {
  for (const mcp of [[], null, [{ name: 'other', status: 'connected' }], [{ name: SERVER, status: 'connected' }, { name: SERVER, status: 'connected' }]]) {
    for (const smokeCase of [own, engine]) {
      const row = verdict(smokeCase, { stream: stream({ mcp, calls: smokeCase === own ? [read()] : [] }) });
      assert.deepEqual([row.outcome, row.verdict], ['no-server', 'fail'], JSON.stringify(mcp));
    }
  }
  for (const status of ['failed', 'needs-auth']) {
    const row = verdict(engine, { stream: stream({ mcp: [{ name: SERVER, status }] }) });
    assert.deepEqual([row.outcome, row.verdict, row.serverStatus], ['server-not-connected', 'fail', status]);
    assert.equal(verdict(own, { stream: stream({ mcp: [{ name: SERVER, status }], calls: [read()] }) }).verdict, 'fail');
  }
  // A pending server at init is proven by a successful call through it, never by nothing.
  assert.equal(verdict(own, { stream: stream({ mcp: [{ name: SERVER, status: 'pending' }], calls: [read()] }) }).verdict, 'pass');
  assert.equal(verdict(engine, { stream: stream({ mcp: [{ name: SERVER, status: 'pending' }] }) }).verdict, 'inconclusive');
  const other = verdict(engine, { stream: stream({ mcp: [{ name: SERVER, status: 'connected' }, { name: 'other', status: 'connected' }] }) });
  assert.deepEqual([other.verdict, other.otherServers], ['pass', ['other']]);
  // A call the engine case never asked for is the model straying: retried, never a pass.
  assert.equal(verdict(engine, { stream: stream({ calls: [read()] }) }).verdict, 'inconclusive');
});

test('judge: without an installed engine the engine server may stop at startup, with one it may not', () => {
  const failed = stream({ mcp: [{ name: SERVER, status: 'failed' }] });
  // A release Mac must start the engine path: without --engine-optional, an absent engine is a failure, not a pass.
  assert.deepEqual([verdict(engine, { stream: failed, engineInstalled: false }).outcome, verdict(engine, { stream: failed, engineInstalled: false }).verdict], ['engine-absent', 'fail']);
  assert.equal(verdict(engine, { stream: failed, engineInstalled: false, engineOptional: true }).verdict, 'pass');
  assert.equal(verdict(engine, { stream: failed, engineInstalled: true }).verdict, 'fail');
  assert.equal(verdict(own, { stream: stream({ mcp: [{ name: SERVER, status: 'failed' }], calls: [read()] }), engineInstalled: false }).verdict, 'fail');
  assert.equal(verdict(engine, { stream: stream({ mcp: [] }), engineInstalled: false }).verdict, 'fail');
});

test('each case loads the plugin with its MCP server, no built-in tools and only its own MCP tool', () => {
  const after = (args, flag) => args[args.indexOf(flag) + 1];
  for (const smokeCase of mcpCases()) {
    const args = claudeArgs({ prompt: casePrompt(smokeCase), pluginDir: '/p', smokeCase });
    assert.equal(args.includes('--strict-mcp-config'), false);
    assert.equal(args.includes('--mcp-config'), false);
    assert.equal(args.includes('--dangerously-skip-permissions'), false);
    assert.equal(after(args, '--plugin-dir'), '/p');
    assert.equal(after(args, '--tools'), '');
    assert.equal(after(args, '--permission-mode'), 'default');
    assert.deepEqual(args.includes('--allowedTools') ? [after(args, '--allowedTools')] : [], smokeCase.call ? [JS_TOOL] : []);
  }
  assert.match(casePrompt(own), /BEGIN\nawait cua\.getState\(\);\nEND/);
  assert.deepEqual(mcpCases().map(item => item.runtime), ['own', 'engine']);
  const env = caseEnv('/cfg', own, { HOME: '/h', PATH: '/bin', CLAUDECODE: '1', SLEIGHT_RUNTIME: 'engine', SLEIGHT_ACTION_LOG: 'x' });
  assert.deepEqual(env, { HOME: '/h', PATH: '/bin', CLAUDE_CONFIG_DIR: '/cfg', DISABLE_AUTOUPDATER: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', SLEIGHT_RUNTIME: 'own' });
});

const smoke = options => runMcpSmoke({ pluginDir, config: temp('sleight-mcp-config-'), claude: '/usr/bin/true', login: () => {},
  exists: () => true, bankRoot: temp('sleight-mcp-bank-'), ...options });
const working = ({ smokeCase }) => ok(smokeCase.call ? [read()] : []);

test('a working host passes both cases, one session per runtime, and cleans its bank', async () => {
  const seen = [], bankRoot = temp('sleight-mcp-bank-');
  const result = await smoke({ bankRoot, invoke: args => { seen.push([args.smokeCase.id, args.env.SLEIGHT_RUNTIME, args.args.includes('--strict-mcp-config')]); return working(args); } });
  assert.equal(result.ok, true, JSON.stringify(result.cases, null, 1));
  assert.deepEqual(result.counts, { pass: 2, fail: 0, inconclusive: 0 });
  assert.deepEqual(seen, [['own-get-state', 'own', false], ['engine-start', 'engine', false]]);
  assert.equal(result.engineInstalled, true);
  assert.deepEqual(readdirSync(bankRoot), []);
  const summary = summaryOf(result, '/out.json');
  assert.deepEqual([summary.ok, summary.cases, summary.out], [true, 2, '/out.json']);
});

test('fake hosts that break the server fail, and only inconclusive attempts retry once', async () => {
  const noServer = await smoke({ invoke: ({ smokeCase }) => ok(smokeCase.call ? [read()] : [], { mcp: [] }) });
  assert.equal(noServer.ok, false);
  assert.deepEqual(noServer.cases.map(row => row.outcome), ['no-server', 'no-server']);
  assert.deepEqual(noServer.cases.map(row => row.attemptVerdicts), [['fail'], ['fail']]);
  const crashed = await smoke({ invoke: () => ({ stdout: '', exitCode: 1, seconds: 1 }) });
  assert.deepEqual(crashed.cases.map(row => row.attemptVerdicts), [['inconclusive', 'inconclusive'], ['inconclusive', 'inconclusive']]);
  assert.equal(crashed.ok, false);
  const refused = await smoke({ invoke: ({ smokeCase }) => ok(smokeCase.call ? [read({ isError: true, blocks: ['sleight: driver unavailable'] })] : []) });
  assert.deepEqual(refused.cases.map(row => row.verdict), ['fail', 'pass']);
  const seen = new Map();
  const flaky = args => { const count = (seen.get(args.smokeCase.id) ?? 0) + 1; seen.set(args.smokeCase.id, count); return count === 1 ? ok([]) : working(args); };
  const retried = await smoke({ invoke: flaky });
  assert.deepEqual(retried.cases.map(row => row.attemptVerdicts), [['inconclusive', 'pass'], ['pass']]);
  const absentInvoke = ({ smokeCase }) => smokeCase.call ? working({ smokeCase }) : ok([], { mcp: [{ name: SERVER, status: 'failed' }] });
  const absent = await smoke({ exists: () => false, invoke: absentInvoke });
  assert.deepEqual([absent.ok, absent.engineInstalled, absent.cases[1].outcome, absent.cases[1].verdict], [false, false, 'engine-absent', 'fail']);
  const optional = await smoke({ exists: () => false, engineOptional: true, invoke: absentInvoke });
  assert.deepEqual([optional.ok, optional.cases[1].verdict], [true, 'pass']);
  // Engine detection uses the server's environment, not variables claudeEnv drops.
  const looked = [];
  await smoke({ env: { HOME: '/h', PATH: '/bin', CODEX_HOME: '/empty', SLEIGHT_CHATGPT_APP: '/none' }, invoke: working,
    exists: path => { looked.push(path); return false; } });
  assert.ok(looked.includes('/Applications/ChatGPT.app') && !looked.includes('/none'), JSON.stringify(looked));
  assert.ok(!looked.some(path => path.startsWith('/empty')), JSON.stringify(looked));
});

// Last in the file: the stop flag stays set for this process.
test('a signal stops the run: no retry and no later case starts', async () => {
  const { stopMcpSmoke } = await import('../scripts/host-smoke-mcp.mjs');
  let calls = 0;
  await assert.rejects(smoke({ invoke: () => { calls++; stopMcpSmoke(); return { stdout: '', exitCode: null, seconds: 1 }; } }), /stopped by a signal/);
  assert.equal(calls, 1);
});
