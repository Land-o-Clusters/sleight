import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { doctor } from '../plugins/sleight/lib/launch.mjs';
import { resolveServer, restartLaunchFiles } from '../plugins/sleight/lib/legacy-engine/engine-config.mjs';
import { unwrappedLaunch } from '../plugins/sleight/lib/legacy-engine/engine-launch.mjs';
import { launchShapeCheck } from '../bench/compat.mjs';
import { captureIdentity } from '../bench/hand/event-channel-live.mjs';
import { engineIdentity } from '../bench/acquisition-probe.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { offlineDoctor } from './fixtures/preapproved-storage.mjs';

// Recorded from the ChatGPT 26.1209.22210 Codex cache with the home directory replaced by __HOME__.
const recorded = readFileSync(new URL('./fixtures/engine-26.1209.22210-mcp.json', import.meta.url), 'utf8');

function fixture(t) {
  const home = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-engine-direct-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const app = join(home, 'ChatGPT.app');
  const env = { SLEIGHT_RUNTIME: 'engine', CODEX_HOME: join(home, '.codex'), SLEIGHT_CHATGPT_APP: app, SLEIGHT_SURFACES: 'computer' };
  const config = recorded.replaceAll('__HOME__', home).replaceAll('/Applications/ChatGPT.app', app);
  const dir = join(env.CODEX_HOME, 'plugins/cache/openai-bundled/unified-computer-use/26.1209.22210');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.mcp.json'), config);
  const server = JSON.parse(config).mcpServers.cua_repl;
  mkdirSync(dirname(server.command), { recursive: true });
  writeFileSync(server.command, 'node_repl bytes');
  mkdirSync(server.env.SKY_CUA_SERVICE_PATH, { recursive: true });
  writeFileSync(join(app, 'Contents/Info.plist'), '<key>CFBundleShortVersionString</key><string>26.1210.1</string>');
  return { env, server };
}

test('26.1209 runs node_repl directly and needs no script at restart', () => {
  const { command, args, env_vars } = JSON.parse(recorded).mcpServers.cua_repl;
  assert.equal(command, '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl');
  assert.deepEqual(args, ['--require-browser-access']);
  assert.deepEqual(env_vars, ['BROWSER_USE_ACCESS_EXECUTOR_ID', 'BROWSER_USE_ACCESS_PIPE_PATH', 'BROWSER_USE_ACCESS_VERIFYING_IDENTITY']);
  assert.deepEqual(unwrappedLaunch(command, args), { runtime: command, args, nodeRepl: true });
  assert.deepEqual(restartLaunchFiles(command, args), [['runtime', command]]);
  for (const runtime of ['node_repl', './node_repl', '/app/other_node_repl']) {
    assert.deepEqual(unwrappedLaunch(runtime, args), { runtime, args });
  }
});

// Recorded from the ChatGPT 26.1212.21740 Codex cache on 2026-12-14, the same way.
test('26.1212 keeps the 26.1209 launch: command, flag, pass-through names and env keys', () => {
  const later = JSON.parse(readFileSync(new URL('./fixtures/engine-26.1212.21740-mcp.json', import.meta.url), 'utf8')).mcpServers.cua_repl;
  const earlier = JSON.parse(recorded).mcpServers.cua_repl;
  for (const key of ['command', 'args', 'env_vars']) assert.deepEqual(later[key], earlier[key], key);
  assert.deepEqual(Object.keys(later.env).sort(), Object.keys(earlier.env).sort());
  assert.equal(later.env.BROWSER_USE_CODEX_APP_VERSION, '26.1212.21740');
  assert.deepEqual(unwrappedLaunch(later.command, later.args), { runtime: later.command, args: later.args, nodeRepl: true });
  assert.deepEqual(restartLaunchFiles(later.command, later.args), [['runtime', later.command]]);
});

test('resolveServer labels the direct app binary with the installed version only when present', t => {
  const { env, server } = fixture(t);
  const resolved = resolveServer(env);
  assert.equal(resolved.version, '26.1210.1');
  assert.equal(resolved.configVersion, '26.1209.22210');
  rmSync(server.command);
  assert.equal(resolveServer(env).version, '26.1209.22210');
});

test('doctor reaches the read with the direct command and flag, and stops if the binary disappears', async t => {
  const { env, server } = fixture(t);
  const lines = [], reads = [], none = () => [];
  const check = () => doctor({ ...offlineDoctor, env, log: line => lines.push(line),
    preparedRuntime: () => undefined, runtime: () => ({ selected: 'engine', ok: true, lines: [] }), settings: none, documentation: () => {},
    turbo: none, hand: none, permissions: none, codex: none, cursor: none, grok: none, grokbot: none, forbiddenTargets: () => '0',
    liveRead: async ({ command, args }) => { reads.push({ command, args }); return { ok: true }; } });
  assert.equal(await check(), 0, lines.join('\n'));
  assert.ok(lines.includes(`ok        node_repl: ${server.command}`));
  assert.doesNotMatch(lines.join('\n'), /MISSING|server script|exec wrapper/);
  rmSync(server.command);
  assert.equal(await check(), 1);
  assert.ok(lines.includes(`MISSING   node_repl: ${server.command}`));
  assert.deepEqual(reads, [{ command: server.command, args: server.args }]);
});

test('compat checks the direct binary without running it or reporting a wrapper', async t => {
  const { server } = fixture(t);
  let calls = 0;
  const check = () => launchShapeCheck({ server, run: async () => { calls++; throw Error('unexpected launch'); } });
  const { result } = await check();
  assert.equal(result.status, 'pass', result.reason);
  assert.deepEqual(result.shape, ['--require-browser-access']);
  assert.match(result.reason, /^direct node_repl, 1 program argument$/);
  assert.equal(result.wrapper, undefined);
  rmSync(server.command);
  assert.equal((await check()).result.status, 'fail');
  assert.equal(calls, 0);
});

test('both benchmark identities hash the direct binary as the entrypoint', t => {
  const { server } = fixture(t);
  const { engine } = captureIdentity(server);
  assert.equal(engine.entrypointArgIndex, null);
  assert.equal(engine.entrypointSha256, engineIdentity(server).files[server.command]);
  assert.equal(engine.argCount, 1);
});
