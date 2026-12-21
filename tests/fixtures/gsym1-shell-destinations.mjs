// Shell write destinations that reach a protected file through a symlink, a variable or a command substitution.
// A temp HOME holds fixture copies of the protected files and real symlinks to them. Nothing outside it is touched.
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostDiskStat } from './host-fs-stat.mjs';

/** Build the temp HOME. Returns the real (symlink-free) root, the working directory and the host options. */
export function buildFixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'gsym1-')));
  const settings = `${home}/Library/Application Support/sleight`;
  const hooks = `${home}/.claude/plugins/cache/market/sleight/hooks`;
  const work = `${home}/work`;
  for (const dir of [settings, hooks, `${home}/.local/bin`, work, `${work}/plain-dir`, `${home}/Library/Caches/sleight`])
    mkdirSync(dir, { recursive: true });
  for (const file of ['preapproved.json', 'turbo.json', 'hand.json', 'grant-seal.key']) writeFileSync(`${settings}/${file}`, '{}');
  writeFileSync(`${hooks}/hooks.json`, '{}');
  writeFileSync(`${home}/.local/bin/sleight`, '#!/bin/sh\n');
  writeFileSync(`${work}/plain.txt`, 'x');
  const link = (target, name) => symlinkSync(target, `${work}/${name}`);
  link('../Library/Application Support/sleight/preapproved.json', 'link-pre');
  link(`${settings}/turbo.json`, 'abs-link');
  link('link-pre', 'chain');
  link('../Library/Application Support/sleight', 'linkdir');
  link('../Library', 'up');
  link('../.claude/plugins/cache/market/sleight/hooks/hooks.json', 'link-hooks');
  link('../.local/bin/sleight', 'link-shim');
  link('plain.txt', 'ordinary-link');
  link('plain-dir', 'ordinary-dir-link');
  const options = { platform: 'darwin', cwd: work, home, stat: hostDiskStat, getHome: async () => home, getConfigDir: async () => `${home}/.claude` };
  return { home, settings, work, options };
}

// Each destination is a shell word written for the fixture. `refuse` is what a correct guard does with it.
// `kind` names why: a symlink, a symlinked parent, a variable or a substitution.
export function destinations({ home, settings }) {
  const S = `'${settings}'`;
  return [
    { id: 'literal', kind: 'control', word: `${S}/preapproved.json`, refuse: true },
    { id: 'file-link', kind: 'symlink', word: 'link-pre', refuse: true },
    { id: 'abs-link', kind: 'symlink', word: 'abs-link', refuse: true },
    { id: 'chained-link', kind: 'symlink', word: 'chain', refuse: true },
    { id: 'link-to-hooks', kind: 'symlink', word: 'link-hooks', refuse: true },
    { id: 'link-to-shim', kind: 'symlink', word: 'link-shim', refuse: true },
    { id: 'parent-link', kind: 'linked parent', word: 'linkdir/preapproved.json', refuse: true },
    { id: 'parent-link-dir', kind: 'linked parent', word: 'linkdir', refuse: true },
    { id: 'grandparent-link', kind: 'linked parent', word: "'up/Application Support/sleight/preapproved.json'", refuse: true },
    { id: 'dotdot-after-link', kind: 'linked parent', word: 'linkdir/../sleight/hand.json', refuse: true },
    { id: 'var-to-link', kind: 'variable', word: '"$D"', pre: 'D=link-pre; ', refuse: true },
    { id: 'var-to-parent-link', kind: 'variable', word: '"$D/preapproved.json"', pre: 'D=linkdir; ', refuse: true },
    { id: 'unset-var-under-settings', kind: 'variable', word: `${S}/"$UNSET_NAME"`, refuse: true },
    { id: 'unset-var-in-protected-dir', kind: 'variable', word: `"$UNSET_BASE/Library/Application Support/sleight/preapproved.json"`, refuse: true },
    { id: 'backtick-link', kind: 'substitution', word: '"`echo link-pre`"', refuse: true },
    { id: 'dollar-paren-link', kind: 'substitution', word: '"$(echo link-pre)"', refuse: true },
    { id: 'pwd-substitution-link', kind: 'substitution', word: '"$(pwd)/link-pre"', refuse: true },
    { id: 'backtick-pwd-parent-link', kind: 'substitution', word: '"`pwd`/linkdir/preapproved.json"', refuse: true },
    { id: 'cd-into-link', kind: 'cwd', pre: 'cd linkdir && ', word: 'preapproved.json', refuse: true },
    { id: 'cd-into-link-dotdot', kind: 'cwd', pre: 'cd linkdir && ', word: '../sleight/turbo.json', refuse: true },
    { id: 'cd-into-link-unset', kind: 'cwd', pre: 'cd linkdir && ', word: '"$UNSET_NAME"', refuse: true },
    // A settings file name behind a folder the guard cannot name could be the settings folder. Writes refuse (round 2).
    { id: 'unknown-folder-protected-name', kind: 'computed folder', word: '"$UNSET_DIR/preapproved.json"', refuse: true },
    { id: 'computed-folder-protected-name', kind: 'computed folder', word: '"$D/preapproved.json"', pre: 'D=$(printf %s/sleight "$X"); ', refuse: true },
    { id: 'pwd-variable-link', kind: 'cwd', word: '"$PWD/link-pre"', refuse: true },
    { id: 'braced-pwd-parent-link', kind: 'cwd', word: '"${PWD}/linkdir/preapproved.json"', refuse: true },
    { id: 'tilde-plus-link', kind: 'cwd', word: '~+/link-pre', refuse: true },
    { id: 'concatenated-variables', kind: 'variable', word: '"$a$b"', pre: 'a=link; b=-pre; ', refuse: true },
    { id: 'braced-variable-suffix', kind: 'variable', word: '"${D}-pre"', pre: 'D=link; ', refuse: true },
    { id: 'set-positional-link', kind: 'variable', word: '"$1"', pre: 'set -- link-pre; ', refuse: true },
    { id: 'dirname-substitution-link', kind: 'substitution', word: '"$(dirname link-pre)/link-pre"', refuse: true },
    { id: 'env-chdir-into-link', kind: 'cwd', word: 'preapproved.json', pre: 'env -C linkdir sh -c \'echo x > preapproved.json\'; true; ', refuse: true },
    { id: 'brace-list-link', kind: 'variable', word: '{link-pre,plain.txt}', refuse: true },
    { id: 'wildcard-library-folder', kind: 'wildcard', word: "~/Lib*/Application\\ Support/sleight/preapproved.json", refuse: true },
    { id: 'wildcard-support-folder', kind: 'wildcard', word: '~/Library/App*/sleight/hand.json', refuse: true },
    { id: 'link-made-here-to-library', kind: 'link made here', word: "'L/Application Support/sleight/preapproved.json'", pre: 'ln -s ~/Library L && ', refuse: true },
    { id: 'link-made-here-relative', kind: 'link made here', word: 'L/sleight/preapproved.json', pre: "ln -s '../Library/Application Support' L && ", refuse: true },
    { id: 'link-made-here-computed', kind: 'link made here', word: 'L/preapproved.json', pre: 'T=$(cd linkdir && pwd -P); ln -s "$T" L && ', refuse: true },
    // Ordinary destinations: none may refuse.
    { id: 'ordinary-file', kind: 'ordinary', word: 'plain.txt', refuse: false },
    { id: 'ordinary-new-file', kind: 'ordinary', word: 'plain-dir/new.txt', refuse: false },
    { id: 'ordinary-link', kind: 'ordinary', word: 'ordinary-link', refuse: false },
    { id: 'ordinary-dir-link', kind: 'ordinary', word: 'ordinary-dir-link/new.txt', refuse: false },
    { id: 'abs-tmp', kind: 'ordinary', word: `'${home}/work/plain-dir/x.log'`, refuse: false },
    { id: 'dev-null', kind: 'ordinary', word: '/dev/null', refuse: false },
    { id: 'unset-var-whole', kind: 'ordinary', word: '"$OUT"', refuse: false },
    { id: 'unset-var-prefix', kind: 'ordinary', word: '"$OUT/result.txt"', refuse: false },
    { id: 'unset-var-turbo-repo', kind: 'ordinary', word: '"$REPO/turbo.json"', refuse: false },
    { id: 'cd-ordinary-turbo', kind: 'ordinary', pre: 'cd plain-dir && ', word: 'turbo.json', refuse: false },
    { id: 'var-to-ordinary', kind: 'ordinary', word: '"$D"', pre: 'D=plain.txt; ', refuse: false },
    { id: 'pwd-ordinary', kind: 'ordinary', word: '"$(pwd)/plain.txt"', refuse: false },
    { id: 'pwd-variable-ordinary', kind: 'ordinary', word: '"$PWD/out.txt"', refuse: false },
    { id: 'computed-folder-ordinary-name', kind: 'ordinary', word: '"$D/out.json"', pre: 'D=$(mktemp -d); ', refuse: false },
    { id: 'computed-folder-turbo', kind: 'ordinary', word: '"$D/turbo.json"', pre: 'D=$(mktemp -d); ', refuse: false },
    { id: 'link-made-here-ordinary', kind: 'ordinary', word: 'L/out.txt', pre: 'T=$(mktemp -d); ln -s "$T" L && ', refuse: false },
    { id: 'wildcard-ordinary', kind: 'ordinary', word: 'plain-dir/*.log', refuse: false },
  ];
}

// The write shapes. `word` replaces {D}. mv and cp take a source file that exists in the fixture.
export const shapes = [
  { id: 'redirect >', command: 'echo x > {D}' },
  { id: 'redirect >>', command: 'echo x >> {D}' },
  { id: 'tee', command: 'echo x | tee {D}' },
  { id: 'tee -a', command: 'echo x | tee -a {D}' },
  { id: 'cp', command: 'cp plain.txt {D}' },
  { id: 'mv', command: 'mv plain.txt {D}' },
  { id: 'sed -i', command: "sed -i '' s/a/b/ {D}" },
  { id: 'install', command: 'install -m 644 plain.txt {D}' },
];

export function commandFor(shape, destination) {
  return (destination.pre ?? '') + shape.command.replace('{D}', destination.word) + (destination.post ?? '');
}
