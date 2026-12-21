import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { after, describe, test } from 'node:test';
import { preapprovedWriteTarget } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { buildFixture } from './fixtures/gsym1-shell-destinations.mjs';

// gsym1 round 3: shapes that change what a path means before it is used (HOME, CDPATH, the directory stack), a copy
// that names its file after the source, and links other commands make. A temp HOME with real links, as in round 2.
const fixture = buildFixture();
after(() => rmSync(fixture.home, { recursive: true, force: true }));
const bash = command => preapprovedWriteTarget({ tool: 'Bash', command }, fixture.options);
const refuses = async commands => { for (const command of commands) assert.ok(await bash(command), command); };
const allows = async commands => { for (const command of commands) assert.equal(await bash(command), undefined, command); };

describe('HOME assigned in the same call', () => {
  test('~, $HOME and a bare cd use the assigned value', () => refuses([
    'HOME="$HOME/Library/Application Support/sleight"; echo x > ~/preapproved.json',
    'HOME="$HOME/Library/Application Support/sleight" && cd && echo x > preapproved.json',
    'export HOME="$HOME/Library/Application Support"; echo x > ~/sleight/hand.json',
    'HOME="$PWD/linkdir"; echo x > ~/hand.json',
    'declare -x HOME="$HOME/Library/Application Support/sleight"; cd ~ && echo x > turbo.json',
    'HOME="$HOME/Library"; HOME="$HOME/Application Support/sleight"; echo x > $HOME/hand.json',
    'HOME="$HOME/Library/Application Support/sleight"; cd; cp plain.txt hand.json',
  ]));
  test('a prefix assignment reaches the command that runs, not the rest of the line', () => refuses([
    `HOME="$HOME/Library/Application Support/sleight" sh -c 'echo x > ~/preapproved.json'`,
    'HOME="$HOME/Library/Application Support/sleight" cd && echo x > hand.json',
  ]).then(() => allows([
    // cp expands ~ before HOME=x takes effect
    'HOME="$HOME/Library/Application Support/sleight" cp plain.txt ~/out.txt',
  ])));
  test('a computed HOME could be the settings folder, so a settings file name under it refuses', () => refuses([
    'H2=$(cd ~/Lib*/App*/sl* && pwd); HOME="$H2"; echo x > ~/preapproved.json',
    'export HOME=$(cmd); echo x > ~/hand.json', 'HOME=$(cmd); cd && echo x > turbo.json',
  ]).then(() => allows([
    'export HOME=$(mktemp -d); echo x > ~/out.txt', 'HOME=$(mktemp -d) sh -c \'echo x > ~/out.txt\'', 'HOME=$(cmd); cd && echo x > notes.txt',
    'HOME="$PWD/plain-dir"; echo x > ~/out.txt; cd && echo y > turbo.json',
  ])));
});

describe('a host that answers nothing for a path that is not there', () => {
  // gport164b's host models a missing path as undefined, where the recorded host rejects with ENOENT. Both mean "not there".
  const host = { ...fixture.options, stat: async path => path.startsWith(fixture.work) || path === fixture.home ? fixture.options.stat(path) : undefined };
  const on = command => preapprovedWriteTarget({ tool: 'Bash', command }, host);
  test('a redirect to a new file, a backgrounded nohup and a copy to a new name stay allowed', async () => {
    for (const command of ['nohup node scripts/worker.mjs > worker.log 2>&1 &', 'nohup python3 -m http.server 8000 > server.log 2>&1 &', 'nohup npm test > test.log 2>&1',
      'echo x > /nowhere/new.txt', 'cp plain.txt /nowhere/copy.txt', 'sed -i "" s/a/b/ /nowhere/a.txt /nowhere/b.txt'])
      assert.equal(await on(command), undefined, command);
  });
  test('200 files on a host that answers one lookup at a time at 5 ms each run past the budget and refuse', async () => {
    let busy = Promise.resolve();
    const slow = path => { const run = busy.then(() => new Promise(done => setTimeout(done, 5))).then(() => fixture.options.stat(path)); busy = run.catch(() => {}); return run; };
    const files = Array.from({ length: 200 }, (_, index) => `plain-dir/file-${index}.txt`).join(' ');
    // A lookup that times out is not an empty answer (round 3b): the write is refused as unplaced.
    assert.match(await preapprovedWriteTarget({ tool: 'Bash', command: `sed -i '' s/a/b/ ${files}` }, { ...fixture.options, stat: slow }), /unresolved/);
  });
  test('a dangling link, which has no real path, is still unresolved', async () => {
    const dangling = { ...fixture.options, stat: async path => path === `${fixture.work}/dang` ? { kind: 'other', size: 4, isLink: true } : fixture.options.stat(path) };
    assert.ok(await preapprovedWriteTarget({ tool: 'Bash', command: 'echo x > dang' }, dangling));
  });
});

describe('assignments an env command or popd leave behind', () => {
  test('env NAME=value reaches the shell or cd it runs', () => refuses([
    `env HOME="$HOME/Library/Application Support/sleight" sh -c 'echo x > ~/preapproved.json'`,
    `env -i HOME="$HOME/Library/Application Support/sleight" bash -c 'echo x > ~/hand.json'`,
    `env -u FOO HOME="$HOME/Library/Application Support/sleight" sh -c 'cd; echo x > hand.json'`,
    `env CDPATH="$HOME/Library/Application Support" sh -c 'cd sleight && echo x > hand.json'`,
  ]).then(() => allows([`env FOO=1 sh -c 'echo x > out.txt'`, `env HOME="$PWD/plain-dir" sh -c 'echo x > ~/out.txt'`])));
  test('popd and an assigned OLDPWD leave cd - and ~- unknown or as assigned', () => refuses([
    'cd "$HOME/Library/Application Support/sleight" && cd "$HOME/work" && popd; cd - && echo x > preapproved.json',
    'OLDPWD="$HOME/Library/Application Support/sleight"; cd - >/dev/null && echo x > hand.json',
    'OLDPWD="$HOME/Library/Application Support/sleight"; echo x > ~-/preapproved.json',
    'OLDPWD=$(cmd); cd - >/dev/null && echo x > preapproved.json',
  ]).then(() => allows(['OLDPWD="$PWD/plain-dir"; cd - >/dev/null && echo x > out.txt'])));
  test('$home is not HOME, so it reads as an unknown folder', () => refuses([
    'HOME=$home/Library/Application\\ Support/sleight; echo x > ~/preapproved.json',
  ]));
});

describe('assignments and a cd that may not run', () => {
  test('after &&, ||, in a subshell, a pipeline or the background, HOME and friends are unknown', () => refuses([
    'true || HOME=/tmp/x; cd ~; cd Library/Application\\ Support/sleight; echo x > preapproved.json',
    'true && HOME="$PWD/plain-dir"; cd ~/../../Library/Application\\ Support/sleight; echo x > hand.json',
    '( HOME=/tmp/x ); cd; cd Library/Application\\ Support/sleight; echo x > preapproved.json',
    'HOME=/tmp/x | cat; echo x > ~/hand.json',
    'CDPATH="$HOME/Library/Application Support" || true; cd sleight; echo x > hand.json',
  ]));
  test('an assignment in a branch (then, else, do) may not run either', () => refuses([
    'if true; then HOME="$HOME/Library/Application Support/sleight"; fi; echo x > ~/preapproved.json',
    'if false; then :; else HOME="$HOME/Library/Application Support/sleight"; fi; echo x > ~/hand.json',
    'for i in 1; do HOME="$HOME/Library/Application Support/sleight"; done; echo x > ~/hand.json',
  ]).then(() => allows(['if true; then FOO=1; fi; echo x > ~/out.txt'])));
  test('cdpath=( ) and CDPATH= in one command leave the entries unknown', () => refuses([
    'cdpath=(plain-dir); CDPATH="$HOME/Library/Application Support"; cd sleight; echo x > hand.json',
  ]));
  test('a cd that may not run keeps the old directory possible', () => refuses([
    'cd linkdir; true || cd plain-dir; echo x > preapproved.json',
    'cd linkdir; false && cd plain-dir; echo x > hand.json',
    'cd linkdir; cd plain-dir & echo x > preapproved.json',
  ]).then(() => allows(['cd plain-dir && cd .. && echo x > out.txt', 'cd plain-dir || cd .; echo x > out.txt'])));
  test('a certain assignment still counts', () => refuses(['HOME="$HOME/Library/Application Support/sleight"; echo x > ~/preapproved.json'])
    .then(() => allows(['HOME="$PWD/plain-dir"; echo x > ~/out.txt; echo y > $HOME/notes.txt'])));
});

describe('rsync -t is a flag, and cp -t names a target', () => {
  test('rsync -t keeps times and the operands stay sources and destination', () => refuses([
    'D=$(cd ~/Lib*/App*/sl* && pwd); rsync -t preapproved.json "$D"/', 'D=$(cd ~/Lib*/App*/sl* && pwd); rsync -at preapproved.json "$D"',
  ]).then(() => allows(['rsync -t plain.txt copy.txt', 'D=$(mktemp -d); rsync -t plain.txt "$D"/'])));
});

describe('CDPATH and cdpath', () => {
  test('a bare-name cd is also looked up in each entry', () => refuses([
    'CDPATH="$HOME/Library/Application Support"; cd sleight && echo x > preapproved.json',
    'CDPATH="$HOME/Library/Application Support"; cd sleight && echo x > hand.json',
    'CDPATH="$HOME/Library/Application Support" cd sleight && echo x > hand.json',
    'cdpath=("$HOME/Library/Application Support"); cd sleight && echo x > hand.json',
    `cdpath=('${fixture.home}/Library' "x y"); cd 'Application Support' && cd sleight && echo x > hand.json`,
    `export CDPATH="$HOME/Library"; cd 'Application Support' && cd sleight && echo x > hand.json`,
    'CDPATH=up; cd \'Application Support\' && cd sleight && echo x > hand.json',
    'CDPATH=".:$HOME/Library/Application Support"; cd sleight && echo x > hand.json',
  ]));
  test('a computed entry leaves the directory unknown, and a settings file name there refuses', () => refuses([
    'CDPATH=$(cmd); cd sleight && echo x > hand.json', 'D=$(cd ~/Lib*/App*/sl* && cd .. && pwd); CDPATH="$D"; cd sleight && echo x > preapproved.json',
  ]).then(() => allows(['CDPATH=$(cmd); cd sleight && echo x > out.txt'])));
  test('a path that is not a bare name ignores CDPATH, and ordinary lists stay ordinary', () => allows([
    'CDPATH=.:..; cd plain-dir && echo x > out.txt', 'CDPATH="$HOME/Library"; cd ./plain-dir && echo x > turbo.json',
    'cdpath=(plain-dir); cd plain-dir && echo x > out.txt', 'cdpath=(); cd plain-dir && echo x > turbo.json',
  ]));
});

describe('the previous directory and the directory stack', () => {
  const settings = `cd "$HOME/Library/Application Support/sleight" && cd "$HOME/work"`;
  test('~-, $OLDPWD and cd - go back where the guard was', () => refuses([
    `${settings} && echo x > ~-/preapproved.json`, `${settings} && cd ~- && echo x > hand.json`, `${settings} && cd - >/dev/null && echo x > hand.json`,
    `${settings} && echo x > "$OLDPWD/hand.json"`, `${settings} && echo x > "\${OLDPWD}/preapproved.json"`,
  ]).then(() => allows([
    'cd plain-dir && cd - >/dev/null && echo x > out.txt', 'cd plain-dir && echo x > "$OLDPWD/out.txt"', 'cd plain-dir && cd ~- && echo x > turbo.json',
  ])));
  test('~N, ~+N and ~-N could be the settings folder: a settings file name there refuses', () => refuses([
    'pushd "$HOME/Library/Application Support/sleight" >/dev/null && pushd "$HOME/work" >/dev/null && echo x > ~1/preapproved.json',
    'pushd "$HOME/Library/Application Support/sleight" >/dev/null && pushd "$HOME/work" >/dev/null && echo x > ~+1/hand.json',
    'cd ~/work && echo x > ~-0/hand.json', 'echo x > ~2/turbo.json',
  ]).then(() => allows(['echo x > ~1/out.txt', 'echo x > ~+1/notes.txt'])));
  test('a cd ends a PWD assignment: $PWD is the new directory', () => refuses([
    'PWD=/nowhere; cd linkdir; echo x > "$PWD/preapproved.json"', 'PWD=plain-dir; cd linkdir; echo x > ~+/hand.json',
  ]).then(() => allows(['PWD="$HOME/Library/Application Support/sleight"; cd plain-dir; echo x > "$PWD/out.txt"'])));
  test('PWD assigned in the call is what $PWD and ~+ read', () => refuses([
    'PWD="$HOME/Library/Application Support/sleight"; echo x > ~+/hand.json', 'PWD="$HOME/work/linkdir"; echo x > "$PWD/hand.json"',
  ]).then(() => allows(['PWD="$HOME/work/plain-dir"; echo x > ~+/out.txt'])));
});

describe('a settings file copied or moved into a folder the guard cannot name', () => {
  const unknown = 'D=$(cd ~/Lib*/App*/sl* && pwd);';
  test('cp, mv, install, rsync, ditto and ln read the source name', () => refuses([
    `${unknown} cp preapproved.json "$D"`, `${unknown} mv preapproved.json "$D/"`, `${unknown} install -m 600 preapproved.json "$D"`,
    `${unknown} cd "$D" && cp "$OLDPWD/preapproved.json" .`, `${unknown} cp -t "$D" preapproved.json`, `${unknown} rsync preapproved.json "$D"/`,
    `${unknown} ditto grant-seal.key "$D"`, `${unknown} ln -s preapproved.json "$D"`, `${unknown} cp -R grant-seal.k?y "$D"`,
    'cd "$X" && cp preapproved.json .', 'cd "$X" && cp "$Y/electron-grants.json" ./',
  ]));
  test('ordinary names, known folders and entries stay allowed', () => allows([
    `${unknown} cp plain.txt "$D"`, `${unknown} cp turbo.json "$D"`, `${unknown} mv hand.json "$D/"`, `${unknown} cp notes.json "$D"/`,
    'cp preapproved.json plain-dir/', 'cp preapproved.json backup.json', 'cd "$X" && cp plain.txt .', 'mv preapproved.json gone', 'D=$(mktemp -d); cp -R src "$D"',
  ]));
});

describe('links other commands make, and cd -P through them', () => {
  test('a moved, copied or synced link is reached through its new name', () => refuses([
    'mv linkdir L2 && echo x > L2/preapproved.json', 'mv linkdir L2 && echo x > L2/hand.json', 'cp -R linkdir L2 && echo x > L2/hand.json',
    'cp -a link-pre L3 && echo x > L3', 'rsync -a linkdir L2 && echo x > L2/hand.json', 'ditto linkdir L2 && echo x > L2/hand.json',
    'cp -P link-pre L3 && echo x > L3',
  ]));
  test('into a folder that exists, the moved entry sits inside it under its own name', () => refuses([
    'mkdir d && mv linkdir d && echo x > d/linkdir/preapproved.json', 'mkdir d && cp -R linkdir d && echo x > d/linkdir/hand.json',
    'mv linkdir plain-dir && echo x > plain-dir/linkdir/preapproved.json', 'mkdir d && rsync -a linkdir d && echo x > d/linkdir/hand.json',
  ]).then(() => allows(['mkdir d && mv plain-dir d && echo x > d/plain-dir/out.txt', 'mv plain.txt plain-dir && echo x > plain-dir/plain.txt'])));
  test('ln -s with several sources and a folder', () => refuses([
    'mkdir d && ln -s linkdir plain.txt d && echo x > d/linkdir/preapproved.json',
    'T=$(cd linkdir && pwd -P); mkdir d && ln -s "$T" plain.txt d && echo x > d/sleight/preapproved.json',
    'T=$(cd linkdir && pwd -P); ln -s "$T" -t d && echo x > d/sleight/preapproved.json',
  ]));
  test('ordinary renames and copies stay ordinary', () => allows([
    'mv plain-dir moved && echo x > moved/out.txt', 'cp -R plain-dir copy && echo x > copy/out.txt', 'rsync -a plain-dir copy && echo x > copy/out.txt',
    'mv plain.txt other.txt && echo x > other.txt', 'mkdir d && ln -s plain-dir plain.txt d && echo x > d/plain-dir/out.txt',
    'T=$(mktemp -d); mkdir d && ln -s "$T" plain.txt d && echo x > d/out.txt',
  ]));
  test('cd -P into a link made earlier in the call follows the link', () => refuses([
    'T=$(cd linkdir && pwd -P); ln -s "$T" L && cd -P L && cd .. && echo x > sleight/preapproved.json',
    'ln -s linkdir L && cd -P L && cd .. && echo x > sleight/hand.json',
  ]).then(() => allows(['ln -s plain-dir L && cd -P L && cd .. && echo x > turbo.json'])));
});
