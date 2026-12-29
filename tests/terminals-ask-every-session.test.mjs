// Terminals ask in every session (LAWS D189, point 3). Versions before 2.0 could save one, so an old entry stays in the
// person's file, opens nothing, and the doctor says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PreapprovedApps, loadPreapproved, preapprovedFile } from '../plugins/sleight/lib/preapproved.mjs';
import { approvalOptions, doctor } from '../plugins/sleight/lib/launch.mjs';
import { offlineDoctor } from './fixtures/preapproved-storage.mjs';
import { card, session, tick } from './fixtures/approval-session.mjs';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';

const TERMINALS = [['com.apple.Terminal', 'Terminal'], ['com.googlecode.iterm2', 'iTerm2'], ['dev.warp.Warp-Stable', 'Warp']];
const saved = (...ids) => ({ version: 1, apps: ids.map(app => ({ app, riskLevel: 'high', added: '2026-11-02', source: 'always-allow' })) });
const catalog = [...TERMINALS.map(([id, name]) => ({ id, name })), { id: 'com.apple.TextEdit', name: 'TextEdit' }];

test('a saved terminal asks all the same, at the Mac and away', async t => {
  for (const [app, name] of TERMINALS) for (const idleSeconds of [0, 999]) {
    const h = session(t, { panel: true, idleSeconds, apps: catalog, preapproved: new PreapprovedApps(saved(app, 'com.apple.TextEdit')) });
    h.engine(card('t', { app, name })); await tick();
    assert.equal(h.cards.length, 1, name); assert.notEqual(h.action('t'), 'accept', name);
    h.engine(card('e', { app: 'com.apple.TextEdit', name: 'TextEdit' })); await tick();
    assert.equal(h.action('e'), 'accept', 'other saved apps still open');
  }
});
// The shipped panel can't save anything, in any host that uses it. Glide's card leaves Always out for an app with a warning.
test('no card the ChatGPT engine path ships offers Always for a terminal', async t => {
  for (const [app, name] of TERMINALS) for (const idleSeconds of [0, 999]) {
    const writes = [], shown = [];
    const { ask } = approvalOptions({ CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, async (_message, _scoped, options) => { shown.push(options?.always === true); return 'always'; });
    const h = session(t, { ask, idleSeconds, apps: catalog, alwaysAllow: (...entry) => writes.push(entry) });
    h.engine(card('c', { app, name })); await tick();
    assert.deepEqual(shown, [false], name); assert.deepEqual(writes, [], name); assert.notEqual(h.action('c'), 'accept', name);
  }
});
test('the doctor names the ignored entries once, and the file keeps them', async t => {
  const home = registerTemp(t, trackTemp(fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'sleight-terminals-'))))), file = preapprovedFile(home);
  fs.mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  const io = { ...fs, lstatSync: () => fs.lstatSync(file), openSync: (_path, ...args) => fs.openSync(file, ...args), realpathSync: path => path };
  for (const [ids, line] of [[['com.apple.Terminal', 'com.apple.TextEdit'], 'com.apple.Terminal is a terminal on your Always list.'],
    [['com.apple.Terminal', 'dev.warp.Warp-Stable'], 'com.apple.Terminal, dev.warp.Warp-Stable are terminals on your Always list.'], [['com.apple.TextEdit']]]) {
    const text = JSON.stringify(saved(...ids)); fs.writeFileSync(file, text, { mode: 0o600 });
    const lines = [];
    await doctor({ ...offlineDoctor, turbo: async () => [], preapprovedIO: io, env: { SLEIGHT_RUNTIME: 'engine', CODEX_HOME: join(home, 'missing') }, log: row => lines.push(row) });
    assert.deepEqual(lines.filter(row => /Always list/.test(row)), line ? [`note      ${line} sleight ignores that and asks in every session.`] : []);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.equal(loadPreapproved(io).allows('com.apple.Terminal', 'low'), false);
  }
});
