// Constructed macOS paths are synthetic validation and redaction data, never allocation roots.
const MAC_USERS = ['', 'Users', ''].join('/');
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateIdentity, privateMatches, privateTrackedPath } from '../scripts/lib/public-privacy.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

test('private identity checks use literal home and username values and exempt generic CI users', () => {
  const identity = { home: `${MAC_USERS}fixture.user`, username: 'fixture.user' };
  assert.deepEqual(privateMatches(`${MAC_USERS}fixture.user/file`, identity), ['home path', 'username']);
  assert.deepEqual(privateMatches('fixtureXuser', identity), []);
  for (const username of ['abc', 'runner', 'root', 'gitlab-runner', 'circleci']) {
    assert.deepEqual(privateMatches(username, { home: '/home/fixture', username }), []);
    assert.deepEqual(privateMatches('/home/fixture/file', { home: '/home/fixture', username }), ['home path']);
  }
  assert.deepEqual(privateMatches('~/fixture', identity), []);
  const username = 'volume'.slice(2);
  const short = { username, home: MAC_USERS + username };
  assert.deepEqual(privateMatches('volume Volumes nightly-lume-v0.7.1', short), []);
  assert.deepEqual(privateMatches(`volume @${short.username}`, short), ['username']);
  assert.deepEqual(privateMatches(`${short.home}/file`, short), ['home path', 'username']);
  assert.deepEqual(privateMatches('prefixfixture.userSuffix', identity), ['username']);
});

test('the account name is found as whole words, and a one-word account label is no name', () => {
  const identity = { home: '/home/fixture', username: 'fixture.user', name: 'Robin Fixtures' };
  for (const text of ['menu item Log Out Robin Fixtures…', 'by robin fixtures', 'Fixtures, R.']) assert.deepEqual(privateMatches(text, identity), ['full name']);
  for (const text of ['Log Out Robin…', 'myFixturesList', 'fixtures_dir1']) assert.deepEqual(privateMatches(text, { ...identity, name: 'Robin Fixturesly' }), []);
  assert.deepEqual(privateMatches('the runner stopped', { home: '/home/fixture', username: 'ci', name: 'Runner' }), []);
});

test('private evidence and root reports are forbidden while nested public reports remain allowed', () => {
  assert.equal(privateTrackedPath('race-1017/private.json'), 'private evidence directory');
  assert.equal(privateTrackedPath('vp1-REPORT.md'), 'root lane report');
  assert.equal(privateTrackedPath('docs/example-REPORT.md'), null);
  assert.equal(privateTrackedPath('bench/validation/audit-140.mjs'), null);
});

test('every tracked file is safe for the public tree', () => {
  const identity = privateIdentity();
  const files = execFileSync('/usr/bin/git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' }).split('\0').filter(Boolean);
  assert.ok(files.length, 'No tracked files were inspected');
  const hits = [];
  for (const file of files) {
    const forbidden = privateTrackedPath(file);
    if (forbidden) hits.push(`${file}: ${forbidden}`);
    for (const kind of privateMatches(readFileSync(join(root, file)).toString('utf8'), identity)) {
      hits.push(`${file}: ${kind}`);
    }
  }
  assert.deepEqual(hits, [], `Public tree contains private material:\n${hits.join('\n')}`);
});
test('recorded escapes separate account names from the preceding word', () => {
  const identity = { name: 'Quill Bramblewick' };
  for (const escape of ['\\t', '\\n', '\\r', '\\u00A0']) {
    assert.deepEqual(privateMatches('label' + escape + 'Bramblewick', identity), ['full name']);
  }
  assert.deepEqual(privateMatches('labelBramblewick', identity), []);
});

test('literal path separators do not create a surname boundary', () => {
  const identity = { name: 'Quill Racks' };
  for (const path of ['C:\\Tracks', JSON.stringify('C:\\tracks')])
    assert.deepEqual(privateMatches(path, identity), []);
  assert.deepEqual(privateMatches('\\'.repeat(3) + 'trAcKs', identity), ['full name']);
});

test('a Mac without an account name cannot certify the public tree', () => {
  for (const read of [() => '  ', () => { throw Error('lookup failed'); }])
    assert.throws(() => privateIdentity('darwin', read), /macOS account name/);
  assert.equal(privateIdentity('darwin', () => 'Quill Bramblewick\n').name, 'Quill Bramblewick');
});
