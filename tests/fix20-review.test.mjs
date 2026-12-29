import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../plugins/sleight/lib/setup.mjs';
import { doctor } from '../plugins/sleight/lib/launch.mjs';
import { offlineDoctor } from './fixtures/preapproved-storage.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const none = () => [];
const offline = { ...offlineDoctor, platform: 'darwin', turbo: none, codex: none, cursor: none, grok: none, grokbot: none };

for (const command of ['setup', 'doctor']) test(command + ' explains the missing backup and Undo only to Glide review users', async () => {
  for (const selected of ['own', 'engine']) for (const setting of ['1', '0']) {
    const lines = [], env = { SLEIGHT_RUNTIME: selected, SLEIGHT_CHANGE_REVIEW: setting };
    const options = { ...offline, env, exists: () => false, log: line => lines.push(line) };
    if (command === 'setup') await setup({ ...options, glide: () => 0, recordRuntime() {} });
    else await doctor({ ...options, documentation() {}, runtime: () => ({ selected, ok: true, lines: [] }),
      forbiddenTargets: () => '0', env: { ...env, CODEX_HOME: '/fixture/missing', SLEIGHT_CHATGPT_APP: '/fixture/absent' } });
    const notices = lines.filter(line => line.includes('SLEIGHT_CHANGE_REVIEW'));
    assert.equal(notices.length, selected === 'own' && setting === '1' ? 1 : 0, lines.join('\n'));
    if (notices.length) assert.match(notices[0], /backup.*Undo.*SLEIGHT_RUNTIME=engine/i);
  }
});

function reviewSetting(t, setting) {
  const before = process.env.SLEIGHT_CHANGE_REVIEW;
  t.after(() => {
    if (before === undefined) delete process.env.SLEIGHT_CHANGE_REVIEW;
    else process.env.SLEIGHT_CHANGE_REVIEW = before;
  });
  process.env.SLEIGHT_CHANGE_REVIEW = setting;
}

for (const setting of ['1', '0']) test('first Glide tool result with SLEIGHT_CHANGE_REVIEW=' + setting, async t => {
  reviewSetting(t, setting);
  const f = await parityRuntime(t);
  const catalog = await f.request('tools/list');
  assert.doesNotMatch(JSON.stringify(catalog), /SLEIGHT_CHANGE_REVIEW|review_changes/);
  const call = async () => plain((await f.call('menu_bar', { op: 'apps' })).result);
  const first = await call();
  if (setting === '1') {
    assert.match(first, /backup.*Undo.*SLEIGHT_RUNTIME=engine next to SLEIGHT_CHANGE_REVIEW/);
    assert.equal(first.split('SLEIGHT_RUNTIME=engine').length, 2);
  } else assert.doesNotMatch(first, /SLEIGHT_CHANGE_REVIEW/);
  assert.doesNotMatch(await call(), /SLEIGHT_CHANGE_REVIEW/);
});

test('an empty turn leaves the Glide backup notice for the first visible result', async t => {
  reviewSetting(t, '1');
  const f = await parityRuntime(t, { clientInfo: { name: 'codex', version: 'fixture' } });
  const end = await f.call('turn_ended');
  const menu = async () => plain((await f.call('menu_bar', { op: 'apps' })).result);
  assert.match(await menu(), /backup.*Undo.*SLEIGHT_RUNTIME=engine/);
  assert.doesNotMatch(plain(end.result), /SLEIGHT_CHANGE_REVIEW/);
  assert.doesNotMatch(await menu(), /SLEIGHT_CHANGE_REVIEW/);
});

test('a first replay delivers the Glide backup notice once alongside its summary', { skip: replWorkerSkip }, async t => {
  reviewSetting(t, '1');
  const f = await parityRuntime(t);
  const script = { sleightReplay: 1, steps: [{ tool: 'js', args: { code: '1 + 1' }, positions: [] }] };
  const replay = async () => (await f.call('replay', { script })).result;
  const first = await replay();
  assert.equal(JSON.parse(first.content[0].text).ok, true, plain(first));
  assert.match(plain(first), /backup.*Undo.*SLEIGHT_RUNTIME=engine/);
  assert.equal(plain(first).split('SLEIGHT_RUNTIME=engine').length, 2);
  assert.doesNotMatch(plain(await replay()), /SLEIGHT_CHANGE_REVIEW/);
  assert.doesNotMatch(plain((await f.call('menu_bar', { op: 'apps' })).result), /SLEIGHT_CHANGE_REVIEW/);
});
