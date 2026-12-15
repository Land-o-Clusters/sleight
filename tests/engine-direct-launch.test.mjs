import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { offlineDoctor } from './fixtures/preapproved-storage.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { doctor, resolveServer, restartLaunchFiles, shellExecWrapper, unwrappedLaunch } from '../plugins/sleight/lib/launch.mjs';
import { NODE_REPL_REL } from '../plugins/sleight/lib/setup.mjs';
import { launchShapeCheck } from '../bench/compat.mjs';
import { captureIdentity } from '../bench/hand/event-channel-live.mjs';
import { engineIdentity } from '../bench/acquisition-probe.mjs';

// Recording: ~/.codex/plugins/cache/openai-bundled/unified-computer-use/26.1212.21740/.mcp.json, written by ChatGPT
// 26.1212.21740 (installed 2026-12-14 20:32Z), copied 2026-12-14 with the home directory as __HOME__.
const RECORDED = readFileSync(fileURLToPath(new URL('./fixtures/engine-26.1212.21740-mcp.json', import.meta.url)), 'utf8');
const APP_REPL = '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl';
const recorded = (home, app) => JSON.parse(RECORDED.split('__HOME__').join(home).split('/Applications/ChatGPT.app').join(app)).mcpServers.cua_repl;
const plist = version => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>
`;

test('the recorded 26.1212 launch runs the app node_repl directly with one flag', () => {
  const server = JSON.parse(RECORDED).mcpServers.cua_repl;
  assert.equal(server.command, APP_REPL);
  assert.deepEqual(server.args, ['--require-browser-access']);
  assert.equal(server.env.CUA_REPL_NODE_REPL_PATH, undefined);
  assert.equal(shellExecWrapper(server.command, server.args), undefined);
  assert.deepEqual(unwrappedLaunch(server.command, server.args), { runtime: APP_REPL, args: ['--require-browser-access'], nodeRepl: true });
  // An engine restart checks node_repl itself: no script, and the flag is no file.
  assert.deepEqual(restartLaunchFiles(server.command, server.args), [['runtime', APP_REPL]]);
});

test('only an absolute node_repl command reads as the server itself', () => {
  assert.equal(unwrappedLaunch('node_repl', ['--require-browser-access']).nodeRepl, undefined);
  assert.equal(unwrappedLaunch('/a/node_repl.sh', []).nodeRepl, undefined);
  assert.equal(unwrappedLaunch('/a/node', ['/a/cua-repl.mjs']).nodeRepl, undefined);
  assert.deepEqual(restartLaunchFiles('/a/node_repl', ['--flag', '/a/extra.mjs']), [['runtime', '/a/node_repl'], ['argument', '/a/extra.mjs']]);
});

function world(t, { server: edit = server => server, files = true } = {}) {
  const root = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-engine-direct-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home'), app = join(root, 'ChatGPT.app');
  const codexHome = join(home, '.codex');
  const dir = join(codexHome, 'plugins/cache/openai-bundled/unified-computer-use/26.1212.21740');
  mkdirSync(dir, { recursive: true });
  const server = edit(recorded(home, app), { root, app });
  writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { cua_repl: server } }));
  mkdirSync(join(app, 'Contents'), { recursive: true });
  writeFileSync(join(app, 'Contents/Info.plist'), plist('26.1212.21740'));
  if (files) {
    mkdirSync(join(app, NODE_REPL_REL, '..'), { recursive: true });
    writeFileSync(join(app, NODE_REPL_REL), '');
    mkdirSync(server.env.SKY_CUA_SERVICE_PATH, { recursive: true });
  }
  return { root, home, app, server, env: { CODEX_HOME: codexHome, SLEIGHT_CHATGPT_APP: app, SLEIGHT_SURFACES: 'computer' } };
}

async function runDoctor(w) {
  const lines = [], reads = [];
  const none = () => [];
  const rc = await doctor({ ...offlineDoctor, env: w.env, log: line => lines.push(line), app: undefined,
    runtime: () => ({ selected: 'engine', ok: true, lines: [] }), settings: none, documentation: () => {},
    turbo: none, hand: none, permissions: none, codex: none, cursor: none, grok: none, grokbot: none, forbiddenTargets: () => '0',
    liveRead: async server => { reads.push(server); return { ok: true }; } });
  return { rc, lines, text: lines.join('\n'), reads };
}

test('the doctor passes its file checks on the 26.1212 direct launch and reads live through it', async t => {
  const w = world(t);
  const { rc, lines, text, reads } = await runDoctor(w);
  assert.equal(rc, 0, text);
  assert.ok(lines.includes(`ok        node_repl: ${join(w.app, NODE_REPL_REL)}`), text);
  assert.equal(lines.some(line => /server script|ok {8}node:|MISSING|shell:|launch {4}/.test(line)), false, text);
  assert.ok(lines.includes('Codex computer-use 26.1212.21740'), text);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].command, join(w.app, NODE_REPL_REL));
  assert.deepEqual(reads[0].args, ['--require-browser-access']);
  // The configured env goes to the engine as Codex wrote it, apart from the surfaces sleight picks.
  assert.equal(reads[0].env.NODE_REPL_NODE_PATH, w.server.env.NODE_REPL_NODE_PATH);
  assert.equal(reads[0].env.CUA_REPL_ENABLED_SURFACES, 'computer');
});

test('the doctor reports a missing direct node_repl before its live read', async t => {
  const w = world(t, { files: false });
  mkdirSync(w.server.env.SKY_CUA_SERVICE_PATH, { recursive: true });
  const { rc, text, reads } = await runDoctor(w);
  assert.equal(rc, 1);
  assert.match(text, /MISSING {3}node_repl: .*node_repl/);
  assert.equal(reads.length, 0);
});

test('resolveServer relabels a direct app node_repl with the installed version', t => {
  const w = world(t);
  writeFileSync(join(w.app, 'Contents/Info.plist'), plist('26.1213.1'));
  const s = resolveServer(w.env);
  assert.equal(s.command, join(w.app, NODE_REPL_REL));
  assert.deepEqual(s.args, ['--require-browser-access']);
  assert.equal(s.version, '26.1213.1');
  assert.equal(s.configVersion, '26.1212.21740');
  const other = world(t, { server: (server, { root }) => ({ ...server, command: join(root, 'node_repl') }) });
  writeFileSync(join(other.root, 'node_repl'), '');
  assert.equal(resolveServer(other.env).version, '26.1212.21740');
});

test('compat launch-shape passes the direct launch without running node_repl', async t => {
  const w = world(t);
  const s = resolveServer(w.env);
  const run = async () => { throw new Error('nothing may run'); };
  const { result } = await launchShapeCheck({ server: s, env: w.env, run });
  assert.equal(result.status, 'pass', result.reason);
  assert.equal(result.reason, 'direct node_repl, 1 program argument');
  assert.deepEqual(result.shape, ['--require-browser-access']);
  const missing = await launchShapeCheck({ server: { ...s, command: join(w.root, 'gone/node_repl') }, env: w.env, run });
  assert.equal(missing.result.status, 'fail');
  assert.equal(missing.result.reason, 'missing node_repl');
});

test('bench engine identities hash the direct node_repl as the entrypoint', t => {
  const w = world(t);
  writeFileSync(join(w.app, NODE_REPL_REL), 'node_repl bytes');
  const s = resolveServer(w.env);
  const identity = captureIdentity(s);
  assert.equal(identity.engine.entrypointArgIndex, null);
  assert.equal(identity.engine.entrypointSha256, identity.engine.commandSha256);
  assert.equal(JSON.stringify(identity).includes(w.app), false);
  assert.ok(engineIdentity(s).files[join(w.app, NODE_REPL_REL)]);
});
