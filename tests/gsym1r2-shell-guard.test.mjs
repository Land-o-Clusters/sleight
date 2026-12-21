import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { preapprovedWriteTarget, PROTECTED } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { foldName } from '../plugins/sleight/hooks/preapproved-write-guard-base.mjs';
import { buildFixture } from './fixtures/gsym1-shell-destinations.mjs';
import { hostDiskStat, hostStatError, hostStatValue } from './fixtures/host-fs-stat.mjs';

// gsym1 round 2. Every case runs the real guard over a temp HOME with real links. Nothing outside it is read or written.
const fixture = buildFixture();
after(() => rmSync(fixture.home, { recursive: true, force: true }));
const { home, settings, work } = fixture;
const bash = (command, options = fixture.options) => preapprovedWriteTarget({ tool: 'Bash', command }, options);
const write = (file_path, options = fixture.options) => preapprovedWriteTarget({ tool: 'Write', file_path, content: 'x' }, options);

// A host whose realpath returns the name on disk (realpathSync.native) instead of the spelled one.
async function nativeStat(path) {
  let own;
  try { own = lstatSync(path); } catch (error) { throw hostStatError(path, error.code); }
  let target, realPath;
  try { target = statSync(path); realPath = realpathSync.native(path); } catch (error) { if (!own.isSymbolicLink()) throw hostStatError(path, error.code); }
  const info = target ?? own;
  return hostStatValue({ kind: target?.isFile() ? 'file' : target?.isDirectory() ? 'dir' : 'other', size: info.size, mtimeMs: info.mtimeMs, isLink: own.isSymbolicLink(), realPath });
}
const hosts = {
  'no stat': (({ stat, ...options }) => options)(fixture.options),
  'JS realpath': fixture.options,
  'native realpath': { ...fixture.options, stat: nativeStat },
};

describe('protected names compare the way the filesystem does', () => {
  // Measured on APFS (case-insensitive, normalization-insensitive) over every code point from U+0080: each of these names
  // the same file as the ASCII on the right. (U+0130 and the dotless forms name a different file, so they are not here.)
  const measured = [['\u017F', 's'], ['\u212A', 'k'], ['\u00DF', 'ss'], ['\u1E9E', 'ss'], ['\uFB00', 'ff'], ['\uFB01', 'fi'],
    ['\uFB02', 'fl'], ['\uFB03', 'ffi'], ['\uFB04', 'ffl'], ['\uFB05', 'st'], ['\uFB06', 'st'], ['\u00C9', '\u00E9'], ['\u0149', '\u02BCn']];
  for (const [spelling, ascii] of measured)
    test(`U+${spelling.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')} folds to ${ascii}`, () => assert.equal(foldName(spelling), foldName(ascii)));
  test('NFC and NFD spellings fold together', () => assert.equal(foldName('\u00E9'), foldName('e\u0301')));

  // A protected name written with each spelling, as a shell word and as a file tool path.
  const names = ['preapproved.json', 'grant-seal.key', 'permissions.json', 'electron-grants.json', 'settings-link.json', 'turbo-apps.json'];
  const pairs = [];
  for (const name of names) {
    pairs.push([name, name.toUpperCase()]);
    if (name.includes('s')) pairs.push([name, name.replace('s', '\u017F')]);
    if (name.includes('k')) pairs.push([name, name.replace('k', '\u212A')]);
    if (name.includes('ss')) pairs.push([name, name.replace('ss', '\u00DF')], [name, name.replace('ss', '\u1E9E')]);
  }
  const spellings = pairs.map(([, spelled]) => spelled);
  const folders = [`${home}/Library/Application Support/\u017Fleight`, `${home}/Library/Application \u017Fupport/sleight`,
    `${home}/LIBRARY/APPLICATION SUPPORT/SLEIGHT`, `${home}/Library/Application Support/SLEIGHT`];
  for (const [hostName, options] of Object.entries(hosts)) {
    test(`shell writes to a spelled settings file refuse (${hostName})`, async () => {
      for (const spelled of spellings) assert.ok(await bash(`echo x > '${settings}/${spelled}'`, options), spelled);
      for (const folder of folders) assert.ok(await bash(`echo x > '${folder}/preapproved.json'`, options), folder);
    });
    test(`the Write tool refuses a spelled settings file (${hostName})`, async () => {
      for (const spelled of spellings) assert.ok(await write(`${settings}/${spelled}`, options), spelled);
      for (const folder of folders) assert.ok(await write(`${folder}/hand.json`, options), folder);
    });
  }
  test('a lookalike in an ordinary folder stays allowed', async () => {
    for (const options of Object.values(hosts)) {
      assert.equal(await bash(`echo x > '${work}/plain-dir/\u017Fleight.txt'`, options), undefined);
      assert.equal(await bash(`echo x > '${work}/plain-dir/preapproved.json'`, options), undefined);
    }
  });

  // Where the volume folds names, the spellings above really are the same file: then the guard must refuse each of them.
  const probe = mkdtempSync(join(tmpdir(), 'gsym1-fold-'));
  after(() => rmSync(probe, { recursive: true, force: true }));
  writeFileSync(join(probe, 's'), '');
  const folds = existsSync(join(probe, 'S')) && existsSync(join(probe, '\u017F'));
  test('every spelling that resolves to the real settings file on this volume is refused', { skip: !folds && 'this volume does not fold names' }, async () => {
    let same = 0;
    for (const [name, spelled] of pairs) {
      const path = `${settings}/${spelled}`;
      if (!existsSync(path) || !existsSync(`${settings}/${name}`) || statSync(path).ino !== statSync(`${settings}/${name}`).ino) continue;
      same++;
      for (const options of Object.values(hosts)) assert.ok(await bash(`echo x > '${path}'`, options), path);
    }
    assert.ok(same > 0, 'no spelling resolved to a fixture file');
  });
});

describe('a link to a folder above the settings', () => {
  test('ln refuses a source that holds the settings', async () => {
    for (const command of ["ln -s ~/Library L && echo x > 'L/Application Support/sleight/preapproved.json'", 'ln -s ~/Library L',
      "ln -s '../Library/Application Support' L && echo x > L/sleight/preapproved.json", "ln -s ../Library/Application\\ Support L",
      'mkdir a && ln -s "../../Library/Application Support" a/x && echo x > a/x/sleight/hand.json', 'ln -s ~/.claude/plugins L', `ln -s '${home}/Library' L`,
      'ln -sf ~/.local L'])
      assert.ok(await bash(command), command);
  });
  test('ln of ordinary folders and dotfiles stays allowed', async () => {
    for (const command of ['ln -s ~/Library/Application\\ Support/Code vscode', 'ln -s ~/dotfiles/zshrc ~/.zshrc', 'ln -s plain.txt copy',
      'ln -sf plain.txt dangling', 'ln -s ~/Library/Preferences prefs-link', 'ln -s ../plain-dir new-dir-link', 'ln -s ~/Projects work-link'])
      assert.equal(await bash(command), undefined, command);
  });
});

describe('$PWD, ${PWD} and ~+ are the working directory', () => {
  test('they reach the link the same way $(pwd) does', async () => {
    for (const command of ['echo x > "$PWD/link-pre"', 'echo x > "${PWD}/linkdir/preapproved.json"', 'echo x > ~+/link-pre',
      'cd linkdir && echo x > "$PWD/preapproved.json"', 'cp plain.txt "$PWD/linkdir/hand.json"'])
      assert.ok(await bash(command), command);
  });
  test('and an ordinary write through them stays allowed', async () => {
    for (const command of ['echo x > "$PWD/out.txt"', 'cd plain-dir && echo x > "${PWD}/turbo.json"', 'echo x > ~+/plain.txt', 'cp plain.txt "$PWD/plain-dir/copy.txt"'])
      assert.equal(await bash(command), undefined, command);
  });
  test('an unknown working directory makes them an unknown folder', async () => {
    assert.ok(await bash('cd "$X" && echo x > "$PWD/preapproved.json"'));
    assert.equal(await bash('cd "$X" && echo x > "$PWD/out.txt"'), undefined);
  });
});

describe('a settings file name written behind a folder the guard cannot name', () => {
  test('refuses for writes', async () => {
    for (const command of ['D=$(printf %s ~/Library); echo x > "$D/Application Support/sleight/preapproved.json"',
      'echo x > "$(cd ~/Lib*/App*/sl* && pwd)/preapproved.json"', 'D=$(cd linkdir && pwd); echo x > "$D/preapproved.json"',
      'cp plain.txt "$X/grant-seal.key"', 'mv plain.txt "$X/electron-grants.json"', 'tee "$X/turbo-apps.json" < plain.txt', "sed -i '' s/a/b/ \"$X/preapproved.json.lock\"",
      'D=$(cd linkdir && pwd -P); ln -s "$D" L && echo x > L/preapproved.json', 'T=$(cmd); ln -s "$T" L && echo x > L/settings-link.json',
      'echo x > "$X/sleight/hand.json"', 'echo x > "$X/Application Support/sleight/turbo.json"'])
      assert.ok(await bash(command), command);
  });
  test('allows removing and moving away, and the names other projects use', async () => {
    for (const command of ['D=$(mktemp -d); rm -f "$D/preapproved.json"', 'unlink "$D/preapproved.json"', 'mv "$D/preapproved.json" gone',
      'D=$(mktemp -d); echo x > "$D/turbo.json"', 'cp a "$D/hand.json"', 'echo x > "$D/permissions.json"', 'T=$(mktemp -d); ln -s "$T" L && echo x > L/out.txt',
      'echo x > "$OUT"', 'cat "$D/preapproved.json"', 'echo x > "$D/notes.txt"'])
      assert.equal(await bash(command), undefined, command);
  });
});

describe('what a command spells out', () => {
  test('known variables count wherever they appear in a word', async () => {
    for (const command of ['a=link; b=-pre; echo x > "$a$b"', 'D=link; echo x > "${D}-pre"', 'D=linkdir; echo x > "$D"/preapproved.json',
      'cd $(echo linkdir) && echo x > preapproved.json', 'set -- link-pre; echo x > "$1"', 'cp plain.txt "$(dirname link-pre)/link-pre"',
      'cp plain.txt "$(dirname linkdir/preapproved.json)/preapproved.json"'])
      assert.ok(await bash(command), command);
    assert.equal(await bash('a=plain; b=.txt; echo x > "$a$b"'), undefined);
  });
  test('env -C and cd -P change where the write lands', async () => {
    assert.ok(await bash("env -C linkdir sh -c 'echo x > preapproved.json'"));
    assert.ok(await bash('env -C linkdir cp ../plain.txt preapproved.json'));
    assert.ok(await bash('cd -P linkdir && cd .. && echo x > sleight/turbo.json'));
    assert.ok(await bash('cd -P linkdir/.. && echo x > sleight/turbo.json'));
    assert.ok(await bash('cd ~/work/linkdir && echo x > ../sleight/turbo.json'));
    assert.equal(await bash('env -C plain-dir sh -c "echo x > turbo.json"'), undefined);
    // A plain cd follows the spelled path, so `..` leaves the link. A shell set to follow links (set -P) leaves through
    // its target, so the guard checks both and refuses when either lands on a protected file.
    assert.ok(await bash('cd linkdir && cd .. && echo x > sleight/turbo.json'));
    assert.ok(await bash('set -P; cd linkdir && cd .. && echo x > sleight/turbo.json'));
    assert.equal(await bash('cd -L linkdir/.. && echo x > plain.txt'), undefined);
    assert.equal(await bash('cd plain-dir && cd .. && echo x > plain.txt'), undefined);
  });
  test('env reads its options the way getopt does', async () => {
    // The signal options take a value only after '=', so the next word is the directory option, not their value.
    for (const command of ["env --default-signal -C linkdir sh -c 'echo x > preapproved.json'", "env --block-signal --chdir=linkdir cp ../plain.txt preapproved.json",
      "env --ignore-signal=INT -C linkdir cp ../plain.txt preapproved.json", "env --list-signal-handling -C linkdir cp ../plain.txt preapproved.json",
      "env --default-signal -iC linkdir sh -c 'echo x > preapproved.json'"])
      assert.ok(await bash(command), command);
    for (const command of ["env -iC linkdir sh -c 'echo x > preapproved.json'", "env --chdir=linkdir sh -c 'echo x > preapproved.json'",
      "env --chdir linkdir sh -c 'echo x > preapproved.json'", "env --chd linkdir sh -c 'echo x > preapproved.json'",
      "env -u HOME -C linkdir sh -c 'echo x > preapproved.json'", "env -Clinkdir sh -c 'echo x > preapproved.json'",
      "env A=b -C linkdir cp ../plain.txt preapproved.json", "env -C linkdir env -i cp ../plain.txt preapproved.json"])
      assert.ok(await bash(command), command);
    for (const command of ["env -C plain-dir sh -c 'echo x > turbo.json'", 'env -u HOME sh -c "echo x > plain.txt"', 'env FOO=bar cp plain.txt plain-dir/copy.txt'])
      assert.equal(await bash(command), undefined, command);
  });
  test('a redirect belongs to the outer shell, and env is read only where the command is', async () => {
    assert.ok(await bash('env -C plain-dir sh -c true > link-pre'));
    assert.ok(await bash('env -C plain-dir true >> linkdir/preapproved.json'));
    for (const command of ['echo env -C linkdir > plain.txt', 'echo env -C linkdir preapproved.json > plain-dir/out.txt', 'ls env -C linkdir',
      'env -C plain-dir sh -c "echo x > plain.txt"'])
      assert.equal(await bash(command), undefined, command);
  });
  test('/dev is exempt only as a device path', async () => {
    for (const command of ['echo x > /dev/null', 'echo x > /dev/stdout 2> /dev/stderr', 'cmd < /dev/null > /dev/tty', 'echo x > /dev/fd/3'])
      assert.equal(await bash(command), undefined, command);
    for (const command of [`echo x > /dev/../${work.slice(1)}/link-pre`, `cp plain.txt /dev/../${work.slice(1)}/linkdir/hand.json`, `echo x > /dev/./../${work.slice(1)}/link-pre`])
      assert.ok(await bash(command), command);
  });
  test('bracket expressions stand for the protected names they match', async () => {
    for (const command of ['cp plain.txt ~/[L]ibrary/Application\\ Support/sleight/hand.json', 'cp plain.txt ~/Library/[A-Z]pplication\\ Support/sleight/hand.json',
      'cp plain.txt ~/Library/Application\\ Support/s[a-m]eight/hand.json', 'cp plain.txt ~/Library/Application\\ Support/[!x]leight/hand.json',
      'cp plain.txt "$X/[s]leight/hand.json"', 'cp plain.txt "$X/Application Support/s[l]eight/turbo.json"', 'rm -rf ~/[L]ib*/App*/sle[a-z]ght',
      'cp plain.txt linkdir/preapproved.jso[n]'])
      assert.ok(await bash(command), command);
    for (const command of ['cp plain.txt plain-dir/[ab].txt', 'cp plain.txt ~/Library/Fonts/[A-Z]*.ttf', 'echo x > "$X/[s]/hand.json"'])
      assert.equal(await bash(command), undefined, command);
  });
  test('env is found behind wrappers that take option arguments', async () => {
    for (const command of ["sudo -u root env -C linkdir sh -c 'echo x > preapproved.json'", "nice -n 5 env -C linkdir cp ../plain.txt preapproved.json",
      "timeout 5 env -C linkdir cp ../plain.txt preapproved.json", "command env -C linkdir cp ../plain.txt preapproved.json",
      "FOO=1 nohup env -C linkdir cp ../plain.txt preapproved.json"])
      assert.ok(await bash(command), command);
    assert.equal(await bash('timeout 5 env -C plain-dir cp ../plain.txt turbo.json'), undefined);
    for (const command of ["taskpolicy -c clamped env -C linkdir cp ../plain.txt preapproved.json", "env -i sudo -n env -C linkdir cp ../plain.txt preapproved.json",
      "time -p env -C linkdir cp ../plain.txt preapproved.json", "exec env -C linkdir sh -c 'echo x > preapproved.json'"])
      assert.ok(await bash(command), command);
    assert.equal(await bash('echo env -C linkdir preapproved.json'), undefined);
    // xargs and the other wrappers only the older unwrapper reads
    for (const command of ["echo x | xargs env -C linkdir cp ../plain.txt preapproved.json", "xargs -n1 env -C linkdir cp ../plain.txt preapproved.json < /dev/null",
      "echo x | xargs -I{} env -u HOME -C linkdir cp ../plain.txt preapproved.json"])
      assert.ok(await bash(command), command);
  });
  test('a class is read against the name as it is on disk, in either case', async () => {
    for (const command of ['cp plain.txt ~/[!l]ibrary/Application\\ Support/sleight/hand.json', 'cp plain.txt ~/[!L]ibrary/Application\\ Support/sleight/hand.json',
      'cp plain.txt ~/[!x]ibrary/Application\\ Support/sleight/hand.json', 'cp plain.txt ~/[A-Z]ibrary/Application\\ Support/sleight/hand.json',
      'cp plain.txt ~/Library/Application\\ Support/[!S]leight/hand.json', 'cp plain.txt "$X/[!x]leight/hand.json"'])
      assert.ok(await bash(command), command);
    for (const command of ['cp plain.txt plain-dir/[!a].txt', 'cp plain.txt ~/Library/Fonts/[!x]*.ttf'])
      assert.equal(await bash(command), undefined, command);
  });
  test('an unterminated class and the .seal names read like the others', async () => {
    assert.ok(await bash('cp plain.txt ~/Library/Application\\ Support/sle[[:ight/hand.json'));
    assert.ok(await bash('cd "$X" && cp plain.txt preapproved.json.s?al'));
    assert.ok(await bash('cd "$X" && cp plain.txt grant-seal.k[e]y'));
    assert.ok(await bash('cp plain.txt "$X/sleight/hand.json.s?al"'));
  });
  test('character classes in a bracket stand for any character', async () => {
    for (const command of ['cp plain.txt ~/[[:upper:]]ibrary/Application\\ Support/sleight/hand.json', 'cp plain.txt ~/Library/Application\\ Support/sle[[:alpha:]]ght/hand.json',
      'cp plain.txt ~/Library/App[[:alpha:]]ication\\ Support/sleight/hand.json'])
      assert.ok(await bash(command), command);
    assert.equal(await bash('cp plain.txt plain-dir/[[:digit:]].txt'), undefined);
  });
  test('a wildcard name that could be a settings file name refuses behind an unknown folder', async () => {
    for (const command of ['cd "$X" && echo x > preapproved.js[o]n', 'cd "$X" && cp plain.txt preapproved.jso?', 'cp plain.txt "$X/preapprove?.json"',
      'cp plain.txt "$X/sleight/h?nd.json"', 'cd "$X" && tee grant-seal.k?y < plain.txt', 'cp plain.txt "$X/[p]reapproved.json"'])
      assert.ok(await bash(command), command);
    // A * names a whole set (sed -i ... *.json), so it stays allowed: a wildcard that expands to a settings file is a known limit.
    for (const command of ['cd "$X" && sed -i "" s/a/b/ *.json', 'cp plain.txt "$X/*.log"', 'cd "$X" && echo x > *', 'echo x > "$X/h*.json"',
      'cd "$X" && cp plain.txt preapproved.*', 'cd "$X" && echo x > ?', 'cd "$X" && echo x > out.?'])
      assert.equal(await bash(command), undefined, command);
  });
  test('a settings file name written after a cd the guard cannot follow refuses', async () => {
    for (const command of ['cd "$X" && echo x > preapproved.json', 'cd "$(cmd)" && cp plain.txt grant-seal.key', 'popd && echo x > preapproved.json'])
      assert.ok(await bash(command), command);
    for (const command of ['cd "$X" && echo x > out.txt', 'cd "$X" && echo x > turbo.json', 'cd "$(mktemp -d)" && rm -f preapproved.json', 'cd "$X" && cat preapproved.json',
      'cd "$X" && echo x > "$OUT"'])
      assert.equal(await bash(command), undefined, command);
  });
  test('cd flag clusters that include P follow the links', async () => {
    for (const command of ['cd -LP linkdir && cd .. && echo x > sleight/turbo.json', 'cd -eP linkdir/.. && echo x > sleight/turbo.json'])
      assert.ok(await bash(command), command);
  });
  test('in-place sed is read from every spelling of its flag', async () => {
    for (const command of ['sed --in-place=.bak s/a/b/ link-pre', 'sed --in-place s/a/b/ link-pre', 'sed --i=.bak s/a/b/ link-pre',
      'sed --in-pl s/a/b/ link-pre', "sed -i.bak s/a/b/ link-pre", 'sed -ni s/a/b/p link-pre', 'gsed -i s/a/b/ link-pre'])
      assert.ok(await bash(command), command);
    assert.equal(await bash('sed s/a/b/ link-pre'), undefined);
  });
  test('a list too long to expand refuses, and ordinary wildcards do not', async () => {
    const options = Array.from({ length: 70 }, (_, index) => `x${index}`).join(',');
    assert.equal(await bash(`cp plain.txt plain-dir/{${options}}.txt`), PROTECTED.unresolved);
    assert.equal(await bash(`cp plain.txt plain-dir/{${options.split(',').slice(0, 60).join(',')}}.txt`), undefined);
    for (const command of ['rm -rf ~/*/*/*/build', 'cp plain.txt ~/*/*/*/*/out.txt', 'rm -rf ./*/*/*/dist', 'echo x > /*/*/*/*/*/x'])
      assert.equal(await bash(command), undefined, command);
    assert.ok(await bash('cp plain.txt ~/*/*/*/Lib*/App*/sl*/preapproved.json'));
    // A name with a literal character in it anchors the fill, so these stay refused without a spelled file name.
    for (const command of ['rm -rf ~/Lib*/App*/sl*', 'echo x > ~/.cl*/plu*/sl*/hooks/hooks.json', 'rm -rf ~/Lib*/Caches/sl*', 'cp -r plain-dir ~/.l*/b*/sl*'])
      assert.ok(await bash(command), command);
    assert.ok(await bash('cp plain.txt ~/*/*/Library/*/sleight/hand.json'));
  });
  test('brace lists and wildcard folders can stand for the protected names', async () => {
    for (const command of ['tee link-{pre,zz} < plain.txt', 'cp plain.txt {linkdir,plain-dir}/preapproved.json',
      'cp plain.txt ~/Lib*/Application\\ Support/sleight/preapproved.json', 'cp plain.txt ~/Library/App*/sleight/hand.json',
      'cp plain.txt ~/Library/Application\\ Support/sl*t/hand.json', 'cp plain.txt ~/Library/Application\\ Support/{sleight,x}/hand.json',
      'cp plain.txt ~/*/Application\\ Support/sleight/hand.json'])
      assert.ok(await bash(command), command);
    for (const command of ['cp plain.txt plain-dir/*.log', 'cp plain.txt ~/Library/Fonts/*.ttf', 'echo x > plain-dir/{a,b}.txt'])
      assert.equal(await bash(command), undefined, command);
  });
  test('the engine preferences plist and defaults domains are followed through a link', async () => {
    mkdirSync(`${home}/Library/Preferences`, { recursive: true });
    for (const command of ['cp plain.txt up/Preferences/com.openai.sky.CUAService.plist', 'echo x > up/Preferences/com.openai.sky.CUAService.plist',
      `defaults write '${work}/up/Preferences/com.openai.sky.CUAService' ComputerUseAllowForbiddenTargets -bool true`,
      `defaults write '${work}/linkdir/preapproved' k v`])
      assert.ok(await bash(command), command);
    assert.equal(await bash('cp plain.txt up/Preferences/com.example.other.plist'), undefined);
    assert.equal(await bash('defaults write com.apple.dock autohide -bool true'), undefined);
    assert.ok(await write(`${work}/linkdir/hand.json`));
  });
  test('a link made earlier in the command stands for its target, or for an unknown folder', async () => {
    assert.ok(await bash('ln -s linkdir M && echo x > M/preapproved.json'));
    assert.equal(await bash('ln -s plain-dir M && echo x > M/out.txt'), undefined);
  });
  test('re-pointing a broken link is an ordinary command', async () => {
    assert.equal(await bash('ln -sf plain.txt dangling'), undefined);
    assert.equal(await bash('ln -sfn plain-dir dangling'), undefined);
  });
  test('a sed program is not a destination, however long', async () => {
    assert.equal(await bash(`sed -i '' 's|${'a'.repeat(5000)}|b|' plain.txt`), undefined);
    assert.equal(await bash(`sed -i '' -e 's|${'a'.repeat(5000)}|b|' plain.txt`), undefined);
    assert.ok(await bash(`sed -i '' 's|a|b|' link-pre`));
  });
});

describe('cost', () => {
  test('a batch of files in one folder looks each path up once', async () => {
    const seen = [];
    const counting = async path => { seen.push(path); return hostDiskStat(path); };
    const files = Array.from({ length: 50 }, (_, index) => `plain-dir/file-${index}.txt`);
    assert.equal(await bash(`sed -i '' s/a/b/ ${files.join(' ')}`, { ...fixture.options, stat: counting }), undefined);
    assert.equal(new Set(seen).size, seen.length, 'a path was looked up twice');
    // The folder's depth once, then one lookup per file.
    const depth = work.split('/').length + 1;
    assert.ok(seen.length <= depth + files.length + 2, `${seen.length} lookups for ${files.length} files at depth ${depth}`);
    seen.length = 0;
    const redirects = files.map(file => `echo x > ${file}`).join('; ');
    assert.equal(await bash(redirects, { ...fixture.options, stat: counting }), undefined);
    assert.equal(new Set(seen).size, seen.length);
    assert.ok(seen.length <= depth + files.length + 2, `${seen.length} lookups for ${files.length} redirects`);
  });
  test('a host that answers slowly and one at a time still places 50 files', async () => {
    let busy = Promise.resolve();
    const slow = path => { const run = busy.then(() => new Promise(done => setTimeout(done, 5))).then(() => hostDiskStat(path)); busy = run.catch(() => {}); return run; };
    const files = Array.from({ length: 50 }, (_, index) => `plain-dir/file-${index}.txt`);
    assert.equal(await bash(`sed -i '' s/a/b/ ${files.join(' ')}`, { ...fixture.options, stat: slow }), undefined);
  });
});

test('the fixture links lead where the tests assume', () => {
  assert.equal(realpathSync(`${work}/link-pre`), `${settings}/preapproved.json`);
  assert.equal(realpathSync(`${work}/up`), `${home}/Library`);
  assert.ok(PROTECTED.settings);
});
