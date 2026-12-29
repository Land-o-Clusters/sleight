// Offline review of the write guard's pinned base and current entry point.
// Run this file separately with node --test from a full lane checkout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as head from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { bypassBanks, conditionalDirectories, fixture, ordinaryCommands, refuses, reviewOptions } from '../tests/fixtures/gd7-review-harness.mjs';
import { interpreterOrdinaryCommands } from '../tests/fixtures/gport164b-ordinary-commands.mjs';
import { falseRefusalCommands } from '../tests/fixtures/gwg1-ordinary-commands.mjs';
import { hostDiskStat } from '../tests/fixtures/host-fs-stat.mjs';

const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const baseRevision = '585830e329119cd9b3b9103bb5955c6f750d80f3';
const sourceRevision = '7385daae40c488769263b8a5056e0bd10ece8239';
const reviewedRevision = 'f355edf08d7741651a5382eecbe92d1c72f79163';
const guardPath = 'plugins/sleight/hooks/preapproved-write-guard.mjs';
const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
const guardSource = git('show', baseRevision + ':' + guardPath);
const guardURL = new URL('../' + guardPath, import.meta.url);
function loadGuard(source) {
  const imports = source.replace(/(from ')(\.\.?\/[^']+)/g, (_, prefix, file) => prefix + new URL(file, guardURL));
  return import('data:text/javascript;base64,' + Buffer.from(imports).toString('base64'));
}
const base = await loadGuard(guardSource);
const reviewed = await loadGuard(git('show', reviewedRevision + ':' + guardPath));
const opts = { cwd: '/fixture/project', home: '/fixture/home', platform: 'darwin' };

async function compare(commands, options, candidate = head) {
  const counts = { inputs: 0, base: 0, head: 0, lost: 0, added: 0 };
  for (const command of commands) {
    const before = await refuses(base, command, options);
    const after = await refuses(candidate, command, options);
    counts.inputs++;
    if (before) counts.base++;
    if (after) counts.head++;
    if (before && !after) counts.lost++;
    if (after && !before) counts.added++;
  }
  return counts;
}

test('the moved base guard has the pinned bytes', () => {
  const moved = readFileSync(new URL('./preapproved-write-guard-base.mjs', guardURL), 'utf8');
  assert.equal(moved, guardSource);
  for (const file of [
    'plugins/sleight/hooks/shell-words.mjs',
    'plugins/sleight/lib/code-line-terminators.mjs',
    'plugins/sleight/lib/settings-command-policy.mjs',
  ]) {
    assert.equal(readFileSync(new URL('../' + file, import.meta.url), 'utf8'), git('show', baseRevision + ':' + file));
  }
});

test('the head preserves launcher checks independently of inline candidates', async t => {
  const witnesses = [
    ['Sonnet leading options', 'node --conditions dev sleight-mcp menu -p'],
    ['Sonnet positional Node', 'node tool.js sleight-mcp menu -p'],
    ['Sonnet positional Python', 'python3 tool.py sleight-mcp allow -c'],
    ['Astra trailing data', 'node tool.js sleight-mcp watch list -p 7'],
    ['Astra direct entry with redirect', 'node --print=2 -- ./launch.mjs allow list > a.txt'],
    ['Inherited print false refusal', 'node -p sleight-mcp allow'],
  ];
  const losses = [];
  for (const [name, command] of witnesses) {
    const input = { tool: 'Bash', command };
    const before = await base.preapprovedWriteTarget(input, opts);
    const oldHead = await reviewed.preapprovedWriteTarget(input, opts);
    const after = await head.preapprovedWriteTarget(input, opts);
    assert.equal(before, base.PROTECTED.launcher, name);
    assert.equal(oldHead, undefined, name);
    t.diagnostic(name + ' = ' + (after === before ? 'preserved' : 'lost'));
    if (after !== before) losses.push(name);
  }
  assert.deepEqual(losses, []);
});

test('the pinned bank and all three ordinary banks', async t => {
  const f = fixture(), previous = process.cwd();
  process.chdir(f.options.cwd);
  try {
    const pinned = [
      ['GWG1', falseRefusalCommands, opts],
      ['GD7 ordinary', ordinaryCommands, f.options],
      ...Object.entries(bypassBanks).map(([name, cases]) => [name, cases, reviewOptions]),
      ['conditional directories', conditionalDirectories, reviewOptions],
    ];
    const totals = { inputs: 0, base: 0, head: 0, lost: 0, added: 0 };
    for (const [name, commands, options] of pinned) {
      const result = await compare(commands, options);
      for (const key of Object.keys(totals)) totals[key] += result[key];
      if (name === 'GWG1' || name === 'GD7 ordinary') {
        t.diagnostic(name + ' ' + JSON.stringify(result));
        assert.equal(result.head, 0);
      }
    }
    t.diagnostic('pinned bank ' + JSON.stringify(totals));
    assert.equal(totals.inputs, 4393);
    assert.equal(totals.base, 1976);
    assert.equal(totals.lost, 0);
    const third = await compare(interpreterOrdinaryCommands, f.options);
    t.diagnostic('third ordinary ' + JSON.stringify(third));
    assert.equal(third.inputs, 80);
    assert.equal(third.head, 0);
  } finally {
    process.chdir(previous);
    f.close();
  }
});

test('the pinned disk census preserves every refusal', async t => {
  const scripts = git('ls-tree', '-r', '-z', '--name-only', baseRevision, '--', 'bench', 'tests')
    .split('\0').filter(path => /\.[cm]?js$/.test(path));
  const pinnedFiles = new Map(['bench/prompt-budget.mjs', 'tests/preapproved-write-guard.test.mjs']
    .map(path => [root + '/' + path, git('show', sourceRevision + ':' + path)]));
  const options = { ...opts, cwd: root, pluginRoot: root + '/plugins/sleight', stat: hostDiskStat,
    read: async path => pinnedFiles.get(path) ?? readFileSync(path, 'utf8') };
  for (const [directory, inputs, before] of [['bench', 654, 24], ['tests', 1875, 109]]) {
    const commands = scripts.filter(path => path.startsWith(directory + '/')).map(path => 'node ' + JSON.stringify(path));
    const result = await compare(commands, options);
    t.diagnostic('census ' + directory + ' ' + JSON.stringify(result));
    assert.equal(result.inputs, inputs);
    assert.equal(result.base, before);
    assert.equal(result.lost, 0);
  }
});

function* argvGrid() {
  const interpreters = ['node', 'python3', 'ruby', 'perl', 'php', 'bun', 'deno', 'expect', 'tclsh', 'osascript'];
  const leadingOptions = ['', 'tool.js', './fixtures/example.py', '--conditions dev', '--title demo', '-c', '-p',
    '--print=2 --', '--require local.cjs tool.js', '-- tool.js', '-e 0', '--eval=0', '-I lib tool.js', '-m example'];
  const launchers = ['sleight-mcp', 'sleight', '~/.local/bin/sleight', '/fixture/bin/launch.mjs', './launch.mjs', 'palette-demo'];
  const families = ['menu', 'allow', 'watch', 'routine', 'runs', 'permissions', 'record', 'status'];
  const trailingFlags = ['', '-p', '-c', '-e', '--print', '--eval=0', '-p 7', 'list -p', 'list > a.txt', '-- --print'];
  for (const interpreter of interpreters)
    for (const leading of leadingOptions)
      for (const launcher of launchers)
        for (const family of families)
          for (const flag of trailingFlags)
            yield [interpreter, leading, launcher, family, flag].filter(Boolean).join(' ');
}

test('generated interpreter argv grid preserves every refusal', async t => {
  const previous = await compare(argvGrid(), opts, reviewed);
  const result = await compare(argvGrid(), opts);
  t.diagnostic('reviewed head ' + JSON.stringify(previous));
  t.diagnostic('fixed head ' + JSON.stringify(result));
  assert.ok(previous.lost > 0);
  assert.equal(result.inputs, 67200);
  assert.equal(result.lost, 0);
});

test('a documentation file read as data can still refuse', async t => {
  const path = opts.cwd + '/README.md';
  const bytes = 'The program is `sleight-mcp`.\n';
  const command = "perl -ne 'print if /usage/' README.md";
  const options = {
    ...opts,
    stat: async file => file === path ? { kind: 'file', size: bytes.length, realPath: file }
      : [opts.cwd, opts.cwd + '/.git'].includes(file) ? { kind: 'dir', realPath: file } : undefined,
    read: async () => bytes,
  };
  const result = await compare([command], options);
  t.diagnostic(JSON.stringify(result));
  assert.deepEqual(result, { inputs: 1, base: 0, head: 1, lost: 0, added: 1 });
});

test('the base-decision mutant loses the named-entry refusal', async () => {
  const source = readFileSync(guardURL, 'utf8');
  const anchor = '  return baseline ?? additionalWriteTarget(input, options);';
  assert.equal(source.split(anchor).length - 1, 1);
  const mutant = await loadGuard(source.replace(anchor, '  return additionalWriteTarget(input, options);'));
  const input = { tool: 'Bash', command: 'node --print=2 -- ./launch.mjs allow list > a.txt' };
  assert.equal(await head.preapprovedWriteTarget(input, opts), head.PROTECTED.launcher);
  assert.equal(await mutant.preapprovedWriteTarget(input, opts), undefined);
});
