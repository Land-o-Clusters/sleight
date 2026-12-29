import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, realpathSync, mkdtempSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PreapprovedApps, addPreapproved, cleanPreapproved, listPreapproved, preapprovedFile, removePreapproved } from '../plugins/sleight/lib/preapproved.mjs';
import { allowCommand } from '../plugins/sleight/lib/launch.mjs';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';

const home = t => trackTemp(registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-always-')))));
const now = new Date('2026-10-10T15:00:00Z');

test('Always upgrades a legacy launch team at the same ceiling and never lowers risk', t => {
  const h = home(t), app = 'org.test.Editor';
  addPreapproved(app, 'high', { home: h, now });
  assert.equal(new PreapprovedApps({ version: 1, apps: listPreapproved({ home: h }) }).launchTeam(app), undefined);
  assert.equal(addPreapproved(app, 'low', { home: h, now, launchTeam: 'FIXTURE123' }), true);
  let list = listPreapproved({ home: h });
  assert.equal(list[0].riskLevel, 'high'); assert.equal(list[0].launchTeam, 'FIXTURE123');
  assert.equal(new PreapprovedApps({ version: 1, apps: list }).launchTeam(app), 'FIXTURE123');
  assert.equal(addPreapproved(app, 'low', { home: h, now, launchTeam: 'OTHERTEAM1' }), true);
  list = listPreapproved({ home: h }); assert.equal(list[0].launchTeam, 'OTHERTEAM1');
  assert.throws(() => addPreapproved(app, 'low', { home: h, now, launchTeam: 'unverified' }));
});
test('duplicate grants with conflicting or missing teams have no launch binding', () => {
  for (const launchTeam of [undefined, 'OTHERTEAM1']) {
    const list = new PreapprovedApps({ version: 1, apps: [
      { app: 'Editor', riskLevel: 'high', launchTeam: 'FIXTURE123' },
      { app: 'Editor', riskLevel: 'low', ...launchTeam ? { launchTeam } : {} },
      { app: 'Editor', riskLevel: 'high', launchTeam: 'FIXTURE123' },
    ] });
    assert.equal(list.launchTeam('Editor'), undefined); assert.equal(list.allows('Editor', 'high'), false);
  }
});

test('Always allow creates a private list with the date, keeps hand entries, and raises but never lowers a level', t => {
  const h = home(t);
  assert.equal(addPreapproved('com.apple.TextEdit', 'medium', { home: h, now }), true);
  const file = preapprovedFile(h);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).apps, [{ app: 'com.apple.TextEdit', riskLevel: 'medium', added: '2026-10-10', source: 'always-allow' }]);
  assert.equal(addPreapproved('com.apple.TextEdit', 'low', { home: h, now }), false);
  assert.equal(addPreapproved('com.apple.TextEdit', 'high', { home: h, now }), true);
  assert.equal(listPreapproved({ home: h })[0].riskLevel, 'high');
  writeFileSync(file, JSON.stringify({ version: 1, apps: [{ app: 'Calculator', riskLevel: 'high' }] }), { mode: 0o600 });
  addPreapproved('Chess', 'low', { home: h, now });
  assert.deepEqual(listPreapproved({ home: h }).map(a => a.app), ['Calculator', 'Chess']);
  assert.equal(removePreapproved('Calculator', { home: h }), true);
  assert.equal(removePreapproved('Calculator', { home: h }), false);
  assert.deepEqual(listPreapproved({ home: h }).map(a => a.app), ['Chess']);
});

test('the list refuses a bad date or source, a shared file, and a bad level', t => {
  assert.throws(() => new PreapprovedApps({ version: 1, apps: [{ app: 'A', riskLevel: 'low', added: 'yesterday' }] }));
  assert.throws(() => new PreapprovedApps({ version: 1, apps: [{ app: 'A', riskLevel: 'low', source: 'claude' }] }));
  assert.throws(() => addPreapproved('A', 'extreme', { home: home(t), now }));
  const h = home(t);
  mkdirSync(join(h, 'Library/Application Support/sleight'), { recursive: true, mode: 0o700 });
  writeFileSync(preapprovedFile(h), JSON.stringify({ version: 1, apps: [] }), { mode: 0o666 });
  chmodSync(preapprovedFile(h), 0o666);
  assert.throws(() => addPreapproved('A', 'low', { home: h, now }), /writable/);
});

test('sleight-mcp allow lists and removes', () => {
  const out = [];
  const apps = [{ app: 'Calculator', riskLevel: 'high' }, { app: 'com.apple.TextEdit', riskLevel: 'medium', added: '2026-10-10', source: 'always-allow' }];
  assert.equal(allowCommand(['allow', 'list'], { list: () => apps, out: t => out.push(t) }), 0);
  assert.match(out[0], /Calculator {2}high\ncom\.apple\.TextEdit {2}medium {2}added 2026-10-10 by Always allow/);
  assert.equal(allowCommand(['allow', 'remove', 'Calculator'], { remove: () => true, out: t => out.push(t) }), 0);
  assert.match(out[1], /Removed Calculator/);
  assert.equal(allowCommand(['allow'], { out: t => out.push(t) }), 2);
});

// FA6: launchTeam does not change risk ceilings. The 2.0 path separately enforces the recorded signer.
const teamless = [{ app: 'com.apple.TextEdit', riskLevel: 'medium', source: 'always-allow', added: '2026-11-10' },
  { app: 'com.example.Tool', riskLevel: 'low' }, { app: 'com.example.Tool', riskLevel: 'high' }];
const teamed = teamless.map((entry, i) => ({ ...entry, launchTeam: ['apple', 'FIXTURE123', 'FIXTURE123'][i] }));
test('launchTeam entries grant exactly what the same entries grant without it', t => {
  const without = new PreapprovedApps({ version: 1, apps: teamless }), withTeam = new PreapprovedApps({ version: 1, apps: teamed });
  assert.deepEqual(withTeam.list(), without.list()); assert.equal(withTeam.size, without.size);
  assert.equal(withTeam.duplicates, without.duplicates);
  for (const app of ['com.apple.TextEdit', 'com.example.Tool', 'apple', 'FIXTURE123', 'Mail']) for (const risk of ['low', 'medium', 'high']) {
    assert.equal(withTeam.allows(app, risk), without.allows(app, risk), `${app} ${risk}`);
  }
  const [h, plain] = [home(t), home(t)];
  for (const [where, apps] of [[h, teamed], [plain, teamless]]) {
    mkdirSync(join(where, 'Library/Application Support/sleight'), { recursive: true, mode: 0o700 });
    writeFileSync(preapprovedFile(where), JSON.stringify({ version: 1, apps }), { mode: 0o600 });
  }
  assert.deepEqual(listPreapproved({ home: h }).map(({ launchTeam, ...entry }) => entry), listPreapproved({ home: plain }));
  assert.deepEqual(listPreapproved({ home: h }).map(a => [a.app, a.riskLevel, a.launchTeam]), [['com.apple.TextEdit', 'medium', 'apple'], ['com.example.Tool', 'low', 'FIXTURE123']]);
  // An edit keeps a team every copy agrees on and adds none.
  assert.equal(addPreapproved('Chess', 'low', { home: h, now }), true);
  assert.equal(addPreapproved('com.apple.TextEdit', 'high', { home: h, now }), true);
  assert.deepEqual(JSON.parse(readFileSync(preapprovedFile(h), 'utf8')).apps.map(a => [a.app, a.riskLevel, a.launchTeam]),
    [['com.apple.TextEdit', 'high', 'apple'], ['com.example.Tool', 'low', 'FIXTURE123'], ['Chess', 'low', undefined]]);
  assert.equal(removePreapproved('com.apple.TextEdit', { home: h }), true);
  assert.deepEqual(listPreapproved({ home: h }).map(a => a.app), ['com.example.Tool', 'Chess']);
});
test('duplicates that disagree on launchTeam rewrite without one', () => {
  for (const [firstRisk, secondRisk] of [['high', 'low'], ['low', 'high']]) {
    for (const [second, kept] of [['FIXTURE123', 'FIXTURE123'], ['OTHERTEAM1', undefined], [undefined, undefined]]) {
      const apps = [{ app: 'A', riskLevel: firstRisk, launchTeam: 'FIXTURE123' }, { app: 'A', riskLevel: secondRisk, ...(second && { launchTeam: second }) }];
      assert.deepEqual(cleanPreapproved({ version: 1, apps }).apps.map(a => [a.riskLevel, a.launchTeam]), [['low', kept]]);
      apps.push({ app: 'A', riskLevel: 'medium', launchTeam: 'FIXTURE123' });
      assert.deepEqual(cleanPreapproved({ version: 1, apps }).apps.map(a => [a.riskLevel, a.launchTeam]), [['low', kept]]);
    }
  }
});
test('a malformed launchTeam still rejects the whole list, like any unknown shape', () => {
  for (const launchTeam of [42, null, true, [], {}, '', 'adhoc', 'lowercase1', 'TOO-LONG-TEAM', 'APPLE', ' apple']) {
    assert.throws(() => new PreapprovedApps({ version: 1, apps: [...teamless, { app: 'B', riskLevel: 'low', launchTeam }] }), /invalid app entry/, String(launchTeam));
  }
  assert.throws(() => new PreapprovedApps({ version: 1, apps: [{ app: 'B', riskLevel: 'low', launchTeam: 'apple', signer: 'apple' }] }), /invalid app entry/);
});
