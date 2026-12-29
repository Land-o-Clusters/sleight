import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { doctor } from '../plugins/sleight/lib/launch.mjs';
import { offlineDoctor } from './fixtures/preapproved-storage.mjs';

const none = () => [];
const offline = { ...offlineDoctor, platform: 'darwin', turbo: none, codex: none, cursor: none, grok: none, grokbot: none };

for (const selected of ['own', 'engine']) test('doctor reports the terminal preference on ' + selected, async t => {
  const home = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-terminals-')));
  const dir = join(home, 'plugins/cache/openai-bundled/unified-computer-use/26.1023.50603');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { cua_repl: {
    command: process.execPath, args: [join(home, 'absent.mjs')], env: { CUA_REPL_NODE_REPL_PATH: join(home, 'absent') } } } }));
  for (const value of ['0', 'YES']) {
    const lines = [];
    await doctor({ ...offline, env: { SLEIGHT_RUNTIME: selected, CODEX_HOME: home, SLEIGHT_SURFACES: 'computer' },
      runtime: () => ({ selected, ok: true, lines: [] }), documentation() {}, forbiddenTargets: () => value,
      log: line => lines.push(line) });
    const line = lines.find(line => line.startsWith('Glide apps'));
    assert.match(line, value === '0' ? /terminals refused/ : /terminals.*approval.*warning/i);
  }
});
