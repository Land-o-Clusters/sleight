import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';
import { doctorLines } from '../plugins/sleight/lib/direct-browser/turbo-setup.mjs';
import { callLocalTool, doctor } from '../plugins/sleight/lib/launch.mjs';
import { offlineDoctor } from './fixtures/preapproved-storage.mjs';

const browser = { name: 'Fixture', executable: '/fixture/browser' };
for (const data of [
  { state: 'absent', detected: { ok: true } }, { state: 'opted-out' },
  { state: 'stale', owner: { pluginRoot: '/other', move: 'move' }, browser, port: true },
  { state: 'current', browser, port: false, helpers: true },
  { state: 'current', browser, port: true, helpers: false },
]) test('optional turbo state is a note ' + JSON.stringify(data), () => {
  const report = doctorLines(data).join('\n');
  assert.doesNotMatch(report, /PROBLEM|Claude Code/);
  assert.match(report, /^note +/m);
});
test('unsafe turbo files and unusable executables remain problems', () => {
  for (const d of [{ state: 'unsafe' }, { state: 'stale', browser }, { state: 'current', browser, executableProblem: 'missing' }])
    assert.match(doctorLines(d).join('\n'), /^PROBLEM +/m);
});
test('menu permission advice works in any host', async () => {
  const result = await callLocalTool('menu_bar', { op: 'apps' }, null,
    () => ({ error: 'denied', accessibility: true }));
  assert.match(result.content[0].text, /Accessibility/);
  assert.doesNotMatch(result.content[0].text, /Claude Code/);
});
test('failed ChatGPT helper inventory with no stale job points to setup', async t => {
  const root = registerTemp(t, trackTemp(mkdtempSync(join(tmpdir(), 'sleight-inventory-'))));
  const dir = join(root, 'plugins/cache/openai-bundled/unified-computer-use/1.0');
  const script = fileURLToPath(new URL('fixtures/helper-probe-server.mjs', import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { cua_repl: { command: process.execPath,
    args: [script], env: { CUA_REPL_NODE_REPL_PATH: script, SKY_CUA_SERVICE_PATH: script } } } }));
  const lines = [], empty = () => [];
  const result = await doctor({ ...offlineDoctor, platform: 'darwin', log: line => lines.push(line),
    env: { CODEX_HOME: root, SLEIGHT_SURFACES: 'computer', SLEIGHT_RUNTIME: 'engine' },
    runtime: () => ({ selected: 'engine', lines: [] }), turbo: empty, codex: empty, cursor: empty,
    grok: empty, grokbot: empty, documentation: empty, forbiddenTargets: () => '0', launchctlList: async () => '',
    liveRead: () => ({ ok: false, error: 'startup request failed' }) });
  assert.equal(result, 1);
  assert.match(lines.join('\n'), /live read FAILED[\s\S]*sleight-mcp setup/);
  assert.doesNotMatch(lines.join('\n'), /Computer Use is on in Codex/);
});
