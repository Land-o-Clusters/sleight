import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Scratch directories, run evidence, host state and non-filesystem walk()
// calls. Only the exact reviewed file may use this classification. Resolved
// repository edges in the same file are still followed.
const external = new Set(readFileSync(new URL('./lane-external-walks.txt', import.meta.url), 'utf8').split('\n'));
export function reviewedExternalWalk(file, source) {
  return external.has(file + ' ' + createHash('sha256').update(source).digest('hex'));
}

const suites = ['tests', 'bench/native-path/test', 'bench/direct-native/test'];
const driver = 'plugins/sleight/lib/mac-driver/native';

// Reviewed repository scans whose roots or consumers need more detail than the
// local path resolver can infer. A source edit still follows ordinary imports.
export const walkScopes = new Map([
  // The scan decides cache eligibility for copied Swift inputs. Other cache
  // callers compile the sources they supply and have their own source edges.
  ['bench/swift-cache.mjs', { directories: ['plugins', 'bench', 'tests/fixtures'], extensions: ['.swift'],
    tests: ['tests/swift-cache.test.mjs'] }],
  // This scan hashes the own runtime; runner and receipt tests inject their identities.
  ['bench/runtime-arm.mjs', { directories: ['plugins/sleight/lib/mac-driver'], extensions: ['.swift', '.mjs'],
    tests: ['tests/runtime-arm.test.mjs'] }],
  ['bench/windows/run-checks.mjs', { directories: ['tests'] }],
  ['bench/results-hub.mjs', { directories: ['docs/benchmarks', 'bench/results'] }],
  ['bench/run-archive.mjs', { directories: ['bench/results', 'docs', 'CHANGELOG.md', 'README.md'], walks: 8 }],
  ['bench/ab-score.mjs', { directories: ['bench/results'] }],
  ['bench/claim-score.mjs', { directories: ['bench/results'] }],
  ['scripts/page-site-differential.mjs', { directories: ['tests/fixtures', 'bench/replay'], extensions: ['.json', '.jsonl', '.txt'] }],
  ['scripts/page-site-reply-audit.mjs', { directories: ['tests/fixtures', 'bench/replay'] }],
  ['tests/fixtures/child-bounds.mjs', { directories: ['plugins/sleight', ...suites] }],
  ['scripts/dt1d-measure.mjs', { directories: ['bench', 'tests/fixtures', 'docs/benchmarks'] }],
  ['tests/chromium-isolated.test.mjs', { directories: ['bench', 'tests'] }],
  ['tests/character-builtins.test.mjs', { directories: ['plugins/sleight/characters'] }],
  ['tests/results-charts.test.mjs', { directories: ['docs/results'] }],
  ['tests/gt1-enrollment.test.mjs', { directories: ['plugins/sleight/lib'] }],
  ['tests/sealed-settings.test.mjs', { directories: ['plugins/sleight/lib'] }],
  ['tests/startup-cache-switches.test.mjs', { directories: ['plugins/sleight/lib'] }],
  ['bench/release-ab/v150/offline.test.mjs', { directories: ['bench/release-ab'] }],
  ['tests/test-path-portability.test.mjs', { directories: ['tests'] }],
  ['tests/temp-leftovers.test.mjs', { directories: ['tests'] }],
  // Git-backed sources() scans have no readdir call at the consumer.
  ['tests/mac-driver-request-coverage.test.mjs', { directories: ['plugins/sleight/lib'], extensions: ['.mjs'] }],
  ['tests/legacy-engine-imports.test.mjs', { directories: ['plugins/sleight/lib', 'plugins/sleight/hooks'] }],
  ['tests/lane-gates.test.mjs', { directories: ['plugins', 'tests', 'scripts', 'bench'] }],
  ['scripts/lib/lane-hygiene.mjs', { directories: ['scripts', 'bench', 'tests'] }],
  ['scripts/test-tiers.mjs', { directories: suites, dynamicRoot: true }],
  ['tests/fixtures/ci-suite.mjs', { directories: suites, dynamicRoot: true }],
  ['tests/sa2m-fixtures.mjs', { directories: ['tests/fixtures'] }],
  ['scripts/release-version.mjs', { directories: ['.'], extensions: ['.json'] }],
  ['scripts/refusal-sites.mjs', { directories: [driver], extensions: ['.swift'] }],
  ['tests/cursor-plugin.test.mjs', { directories: ['plugins/sleight'], walks: 3 }],
  ['tests/privacy-doc.test.mjs', { directories: ['plugins/sleight'] }],
  ['tests/windows-driver-clipboard.test.mjs', { directories: ['plugins/sleight/lib'] }],
  ['tests/fixtures/guest-stdin-audit.mjs', { directories: ['bench', 'plugins'] }],
  ['tests/invariants/boundary-inventory.mjs', { directories: ['plugins/sleight/lib'] }],
  // Only these callers use writableTreeSkip on the installed plugin tree.
  ['tests/requirements.mjs', { directories: ['plugins/sleight'], tests: [
    'tests/direct-browser-electron-broker.test.mjs', 'tests/direct-browser-installed-config.test.mjs',
    'tests/direct-browser-turbo-setup.test.mjs',
  ] }],
  // The walk is over tests and bench. Native driver changes also qualify the
  // launch guard as required by the native change review.
  ['tests/native-launch-guard.test.mjs', { directories: ['tests', 'bench', driver], dynamicRoot: true }],
]);

// These runners take the child list from a request, manifest or tier. The
// scope covers every permitted entry, including a newly added test file.
export const childScopes = new Map([
  ['scripts/runtime-parity-results.mjs', ['tests']],
  ['tests/fixtures/ci-environment.mjs', suites],
  ['scripts/live-dom-runner.mjs', ['tests', 'bench']],
]);

// Extra obligations from lane briefs. Apply to the changed inputs only, not to
// every transitive importer. These are additions to the dependency closure.
export const componentTests = [
  // The headless decoder compiles a subset of the character host, including the rig.
  [/^plugins\/sleight\/(?:lib\/direct-browser\/native\/(?:character-stage|consent-host)\.swift|characters\/rigs\/[^/]+\.json)$/, [
    'character-petdex',
  ]],
  [/^plugins\/sleight\/lib\/repl\/(?:worker|cua)\.mjs$/, [
    'gsr1-read-batch', 'operation-interrupt', 'driver-client', 'repl-darwin',
    'runtime-parity-rt19b', 'gcc1d-cell-contract', 'operation-fill-batch',
  ]],
  [/^plugins\/sleight\/lib\/mac-driver\/native\/DriverGate\w*\.swift$/, [
    'ggate-core', 'ggate-placement', 'safari-native-bg', 'gts1-target-steps', 'prompt-budget',
    'gffx2-firefox-open', 'gdec-tab-literal', 'ggconvA-keyboard-gate', 'invariants/boundaries',
  ]],
  [/^(?:plugins\/sleight\/lib\/(?:hand\/|legacy-engine\/hand\/|direct-browser\/native\/(?:character-stage|consent-host)\.swift$)|(?:tests|bench)\/(?:fixtures\/)?hand[/-])/, [
    'hand-area-protection', 'hand-sprite', 'hand-stage', 'hand-stage-stateful',
  ]],
];
