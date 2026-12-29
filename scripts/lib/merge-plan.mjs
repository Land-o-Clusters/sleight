import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { REQUIRED_TESTS } from '../lane-gates.mjs';
import { gitPaths, testFile } from './lane-source.mjs';
import { refusals } from '../../tests/tiers/refusals.mjs';

const hand = /^(?:plugins\/sleight\/lib\/(?:hand\/|legacy-engine\/hand\/|direct-browser\/native\/(?:character-stage|consent-host)\.swift$)|(?:tests|bench)\/(?:fixtures\/)?hand[/-])/;
const keyboard = /(?:Driver(?:Gate|Keyboard|RowEditor|Operation)|ggconvA-|gbr3-|gkb2b-|gtf15-|gsel9-)/;
// Only reviewed V5 inputs use the smaller plan. New components and releases
// need full qualification until a review supplies their edges.
const reviewed = [
  /^plugins\/sleight\/lib\/(?:canonical-documentation|compact-reads|driver-client|mac-safety|runtime-select|tool-description)\.mjs$/,
  /^plugins\/sleight\/lib\/mac-driver\/(?:build|client|diff|protocol|refusal-diagnostics)\.mjs$/,
  /^plugins\/sleight\/lib\/mac-driver\/refusal-sites\.json$/,
  /^plugins\/sleight\/lib\/mac-driver\/native\/Driver(?:Binding|BrowserKeys|CompoundBackground|FocusBelief|Gate(?:Placement|Selection)?|Keyboard|Operation|Protocol|RefusalSites|RowEditor|Settle|Values)\.swift$/,
  /^plugins\/sleight\/lib\/repl\/(?:(?:action-ledger|cell-contract|client|cua|docs|intent-verbs|safari-tab-transition|target-steps|worker)\.mjs|docs-mac(?:-legacy)?\.md)$/,
  /^tests\/fixtures\/(?:(?:bg-firefox-protocol|engine-conformance\/driver|ggate-(?:core|placement|publish)|ggconvA-edge|gnat1-(?:finder-gate|finder-pointer|keyboard-witness)|gtf15b-row-editor|mac-driver-settle-person|safari-native-bg)\.swift|(?:gguard1-corpus|grf1-runtime|operation-runtime)\.mjs|prompt-default\.json)$/,
  /^bench\/(?:fowl\/forwarded-flags\.txt|real-fixture\.js|release-ab\/v200\/(?:driver-probe(?:-live)?|firefox-open-live|handoff-cart|runner|safari-tab-live)\.mjs)$/,
  /^(?:package\.json|docs\/known-problems\.md|tests\/(?:helpers\/installed-docs\.mjs|invariants\/core-files\.json|tiers\/(?:merge\.txt|refusals\.mjs))|scripts\/(?:engine-conformance|test-tiers|qualification|lib\/merge-(?:plan|report))\.mjs)$/,
];

export function mergeScope(root, base = process.env.SLEIGHT_MERGE_BASE || 'HEAD', pathsFromGit = gitPaths) {
  const [ref] = pathsFromGit(root, ['rev-parse', '--verify', '--end-of-options', base + '^{commit}']);
  const diff = ['diff', '--no-renames', '--name-only', '-z'];
  const untracked = pathsFromGit(root, ['ls-files', '-z', '--others', '--exclude-standard']);
  const paths = filter => [...new Set([...pathsFromGit(root, [...diff, ...filter, ref.trim(), '--']), ...untracked])];
  const changed = paths([]);
  if (!changed.length) throw Error('No integration diff. Set SLEIGHT_MERGE_BASE or run full qualification.');
  const named = JSON.parse(process.env.SLEIGHT_MERGE_TESTS ?? '[]');
  if (!Array.isArray(named) || !named.every(file => typeof file === 'string')) throw Error('expected a JSON test list');
  return { changed, named, added: paths(['--diff-filter=A']).filter(file => testFile.test(file)) };
}

export function mergeFiles(root, pins, safety, check, { changed, named = [] }) {
  const selected = new Set(pins);
  if (selected.size !== pins.length) throw Error('merge tier repeats a test file');
  for (const file of pins) if (!check.has(file)) throw Error('missing merge check file: ' + file);
  for (const file of [...safety, ...REQUIRED_TESTS, ...Object.keys(refusals).map(name => 'tests/' + name + '.test.mjs')])
    if (!selected.has(file)) throw Error('missing merge witness: ' + file);
  // A same-size substitution must also need review. Hash paths only, independent of order or comments.
  if (createHash('sha256').update([...pins].sort().join('\n') + '\n').digest('hex') !==
    '21b485139d388807a6461b516b687bb4d09e8cdb279437800e31cc015ba3b803')
    throw Error('review the changed merge inventory');
  const add = (...names) => names.forEach(name => selected.add('tests/' + name + '.test.mjs'));
  add('native-launch-guard');
  for (const file of check) if (/^tests\/(?:gnat1|operation)-/.test(file)) selected.add(file);
  for (const file of changed) {
    if (testFile.test(file)) selected.add(file);
    else if (!hand.test(file) && !reviewed.some(pattern => pattern.test(file)))
      throw Error('unknown merge scope, run full qualification: ' + file);
    if (/^plugins\/sleight\/lib\/mac-driver\/(?:native\/.*\.swift|(?:build|protocol)\.mjs)$/.test(file)) add('rest-cache');
    if (hand.test(file)) add('hand-area-protection', 'hand-sprite', 'hand-stage', 'hand-stage-stateful');
    // gbr3-keys left the route replay (clean2 deleted its gate-route job) but stays a keyboard merge witness.
    if (keyboard.test(file)) add(...refusals['ggconvA-route-replay'], 'gbr3-keys');
    if (/^(?:package\.json|scripts\/(?:test-tiers|qualification|lib\/merge-(?:plan|report))\.mjs|tests\/tiers\/)/.test(file))
      add('test-file-deadline', 'sim-savelock-config', 'ci-environment', 'consent-compile-latency');
    if (file.startsWith('bench/release-ab/')) selected.add('bench/release-ab/paths.test.mjs');
  }
  for (const file of named) selected.add(file);
  const base = realpathSync(root);
  for (const file of selected) {
    if (!testFile.test(file) || file.split('/').some(part => !part || part === '..' || part === '.') ||
        !lstatSync(join(root, file), { throwIfNoEntry: false })?.isFile() ||
        relative(base, realpathSync(join(root, file))).split(sep).join('/') !== file)
      throw Error('missing or invalid merge test: ' + file);
  }
  return [...selected];
}
