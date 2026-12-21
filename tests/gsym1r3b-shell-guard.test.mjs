import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';
import { preapprovedWriteTarget, PROTECTED } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { buildFixture } from './fixtures/gsym1-shell-destinations.mjs';

// gsym1 round 3b: fail-closed fixes from the round 3 review. A temp HOME with real links, as in the earlier rounds.
const fixture = buildFixture();
after(() => rmSync(fixture.home, { recursive: true, force: true }));
const { work } = fixture;
mkdirSync(`${work}/prepared`, { recursive: true });
writeFileSync(`${work}/prepared/preapproved.json`, '{}');
mkdirSync(`${work}/launcher-only`, { recursive: true });
writeFileSync(`${work}/launcher-only/routine-launcher.mjs`, '');
const on = (command, options = fixture.options) => preapprovedWriteTarget({ tool: 'Bash', command }, options);
const refuses = async (commands, options) => { for (const command of commands) assert.ok(await on(command, options), command); };
const allows = async (commands, options) => { for (const command of commands) assert.equal(await on(command, options), undefined, command); };
const settings = '"$HOME/Library/Application Support/sleight"';
const unusableHome = { ...fixture.options, home: undefined, getHome: async () => 'relative' };

describe('an assigned PWD or OLDPWD survives a cd that may not run, as it did in 1.6.5', () => {
  test('eight forms refuse', () => refuses([
    `PWD=${settings}; false && cd plain-dir; echo x > "$PWD/preapproved.json"`,
    `PWD=${settings}; false && cd plain-dir; echo x > "$PWD/hand.json"`,
    `PWD=${settings}; (cd plain-dir); echo x > "$PWD/hand.json"`,
    `PWD=${settings}; if false; then cd plain-dir; fi; echo x > "$PWD/hand.json"`,
    `PWD=${settings}; f() { cd plain-dir; }; echo x > "$PWD/turbo.json"`,
    `PWD=${settings}; case a in b) cd plain-dir;; esac; echo x > "$PWD/preapproved.json"`,
    `PWD=${settings}; cd nonexistent-dir; echo x > "$PWD/preapproved.json"`,
    `OLDPWD=${settings}; false && cd plain-dir; echo x > "$OLDPWD/hand.json"`,
  ]));
  test('a cd that runs still ends the assignment for the shell-landing check, and ordinary writes stay allowed', () => allows([
    `PWD=${settings}; cd plain-dir && echo x > "$PWD/out.txt"`, `PWD=${settings}; echo x > "$PWD/out.txt"`, 'PWD=/nowhere; cd plain-dir; echo x > "$PWD/out.txt"',
  ]));
});

describe('a lookup that runs out its budget refuses, but an empty answer does not', () => {
  const serialized = milliseconds => {
    let busy = Promise.resolve();
    return path => { const run = busy.then(() => new Promise(done => setTimeout(done, milliseconds))).then(() => fixture.options.stat(path)); busy = run.catch(() => {}); return run; };
  };
  const names = count => Array.from({ length: count }, (_, index) => `f${index}`).join(' ');
  test('flooding the lookups in front of a write through a link refuses', async () => {
    assert.ok(await on(`touch ${names(3000)}; echo x > link-pre`, { ...fixture.options, stat: serialized(0.5) }));
    assert.ok(await on(`touch ${names(3000)}; echo x > link-pre`, fixture.options));
  });
  test('200 files at 5 ms a lookup, one at a time, refuse as unplaced', async () => {
    const files = Array.from({ length: 200 }, (_, index) => `plain-dir/file-${index}.txt`).join(' ');
    assert.equal(await on(`sed -i '' s/a/b/ ${files}`, { ...fixture.options, stat: serialized(5) }), PROTECTED.unresolved);
  });
  test('an unusable HOME or CLAUDE_CONFIG_DIR and an empty answer stay relaxed', async () => {
    await allows(['echo x > ~/notes with spaces', 'echo x > "$CLAUDE_CONFIG_DIR/notes"', 'nohup node worker.mjs > worker.log 2>&1 &'], unusableHome);
    await allows(['nohup node worker.mjs > worker.log 2>&1 &', 'echo x > out.txt'], { ...fixture.options, stat: async () => undefined });
  });
});

describe('the copy rule runs when HOME is unusable', () => {
  test('a settings file name copied into a folder target refuses', () => refuses([
    'printf x > preapproved.json && cp preapproved.json ~/work/linkdir/', 'printf x > preapproved.json && cp preapproved.json ~/work/linkdir',
    'printf x > preapproved.json && mv preapproved.json ~/work/linkdir', 'printf x > hand.json && install -m 600 hand.json ~/work/linkdir/',
  ], unusableHome).then(() => allows(['cp plain.txt ~/work/plain-dir/', 'cp notes.json ~/out/'], unusableHome)));
});

describe('CLAUDE_CONFIG_DIR assigned in the call is not the host config folder', () => {
  test('a computed value stands for the settings folder', () => refuses([
    'CLAUDE_CONFIG_DIR=$(cd ~/Lib*/App*/sl* && pwd); echo x > "$CLAUDE_CONFIG_DIR/preapproved.json"',
    'CLAUDE_CONFIG_DIR=$(cd linkdir && pwd); echo x > "$CLAUDE_CONFIG_DIR/preapproved.json"',
    'CLAUDE_CONFIG_DIR="$PWD"; echo x > "$CLAUDE_CONFIG_DIR/link-pre"',
    `CLAUDE_CONFIG_DIR=; echo x > "$CLAUDE_CONFIG_DIR${work}/link-pre"`,
  ]).then(() => allows(['CLAUDE_CONFIG_DIR=$(mktemp -d); echo x > "$CLAUDE_CONFIG_DIR/notes.txt"', 'echo x > "$CLAUDE_CONFIG_DIR/notes"'])));
});

describe('$home is not HOME, and $claude_config_dir is not CLAUDE_CONFIG_DIR', () => {
  test('a lowercase variable is an unknown folder', () => refuses([
    'home=$(cd ~/Lib*/App*/sl* && pwd); echo x > "$home/preapproved.json"', 'claude_config_dir=$(cd ~/Lib*/App*/sl* && pwd); echo x > "$claude_config_dir/preapproved.json"',
    'home=$(cd linkdir && pwd); echo x > "${home}/hand.json"',
  ]).then(() => refuses(['home=$(cd linkdir && pwd); echo x > "${home}/hand.json"'], unusableHome)).then(() => allows(['home=$(mktemp -d); echo x > "$home/notes.txt"'])));
});

describe('swapping the settings folder through a computed path', () => {
  const find = 'A=$(cd ~/Lib*/App*/sl* && pwd -P)';
  test('seven shapes refuse', () => refuses([
    'mkdir n && printf x > n/preapproved.json && A=$(cd ~/Lib*/App* && pwd -P) && mv "$A/sleight" old && mv n "$A/sleight"',
    `mkdir n && printf x > n/preapproved.json && ${find} && mv "$A" old && mv n "$A"`,
    `mkdir n && printf x > n/preapproved.json && ${find} && rm -rf "$A" && cp -R n "$A"`,
    `mkdir n && printf x > n/preapproved.json && ${find} && rm -rf "$A" && rsync -a n/ "$A"`,
    'mkdir -p n/sleight && printf x > n/sleight/preapproved.json && A=$(cd ~/Lib* && pwd -P) && mv "$A/Application Support" old && mv n "$A/Application Support"',
    'W=$(pwd); mkdir n && printf x > n/preapproved.json && cd "$(cd ~/Lib*/App* && pwd -P)" && mv sleight "$W/old" && mv "$W/n" sleight',
    `${find} && mv "$A" old && mv prepared "$A"`,
  ]));
  test('a folder prepared earlier is read from disk, but routine-launcher.mjs is not a settings name there', async () => {
    await refuses([`${find} && rm -rf "$A" && cp -R prepared "$A"`]);
    await allows(['D=$(mktemp -d); cp -R launcher-only "$D"', 'D=$(mktemp -d); mv plain-dir "$D"', 'D=$(mktemp -d); rsync -a plain-dir/ "$D/"', 'cp -R plain-dir "$(mktemp -d)"']);
  });
  test('an ordinary folder under a computed one stays allowed', () => allows(['X=$(mktemp -d); mkdir "$X/build"', 'rm -rf "$X/node_modules"', 'cp a "$X/out"']));
});

describe('a host without stat reads an assigned HOME in the literal checks', () => {
  const { stat, ...noStat } = fixture.options;
  test('HOME assigned to the settings folder', () => refuses([
    `HOME=${settings}; echo x > "$HOME/preapproved.json"`, `export HOME=${settings}; echo x > "$HOME/hand.json"`,
  ], noStat).then(() => allows([`HOME=${settings}; echo x > "$HOME/out.txt"`, 'HOME=/tmp/x; echo x > "$HOME/preapproved.json"'], noStat)));
});
