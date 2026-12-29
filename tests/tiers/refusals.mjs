// Each entry names the route, check point, denied effect and control. These are
// exact Node test names within a file, never filters. Run the whole file.
// Host-only shadow-root/password coverage still needs separate host evidence.
export const refusals = {
  // AX read / before value access or write. Deep ordinary fields remain writable.
  // strip2 F5: field names no longer refuse, so the PIN-name cases left this tier.
  'gint12b-value-guards': [
    'the field can be exactly 64 edges from the root',
    'a different process start cannot receive that write',
  ],
  'ggate-core': ['Stop releases a held button exactly once and a real touch pauses further effects until quiet'],
  'ggconvA-keyboard-gate': ['each key pair owns a distinct stroke and the native planner blocks Command+C, X and V'],
  'gkw2': ['a secure ancestor protects a plain Word text descendant'],
  'ggate-placement': [
    'placement asks a secure old-page field for structural facts only',
    'placement refuses a secure role or subrole returned with identity labels',
    'placement protects secure fields before reading names',
  ],
  'safari-native-bg': [
    'Safari refuses a newly secure prior tab without requesting its title or value',
    'Safari refuses a prior tab that turns secure in the title and value batch', 'tab-quiet',
  ],
  'gds1-label-fault': [
    'GDS1 core rules with semantic opt-in false', 'GDS1 core rules with semantic opt-in true',
    'GINT17 c mutant restores permissive numbered-button labels',
    'GINT17 b mutant restores strict role-free coordinate menu labels',
    'GINT17 b mutant restores strict role-free coordinate lineage labels',
    'case 1 mutant reverts rule 1', 'case 2 mutant drops role condition', 'case 3 mutant permits any code',
    'case 4 mutant returns early at a keyboard label fault', 'case 6 mutant borrows retained role after AXRole fault',
    'case 7 mutant accepts caller role without batch role',
  ],

  // Payment / before submit and on resume. Only a priced action or physical confirmation can proceed.
  'payment-gate': [
    'the Sol action is stopped: Pay now on the unpriced checkout, with no copy of the message or one that names no amount',
    'the guard stops the click before the engine gets it, and lets the named payment through',
  ],
  'operation-card': [
    'reusing the first card-free verdict would post Return', 'two card-free verdicts admit the two ordinary posts',
    'a resumed Return rechecks the new price, changed=false', 'a resumed Return rechecks the new price, changed=true',
  ],
  'consent-person-input': ['Swift consent input fixture refuses AX and posted input but admits a HID event seam'],

  // Target / after admission, before content or posts. Ordinary bound open below.
  'forbidden-targets': [
    'operation rechecks signed identity before content or post', 'operation rechecks site permission before content or post',
    'operation rechecks system permission pane before content or post',
    'a stale operation site verdict would admit a request after revocation',
  ],
  // Person input / between posts and at settle. Only a new cell may act after quiet.
  'repl-darwin': ['person pause ends the cell as a plain status and caught retries cannot post again'],
  'runtime-parity-rt19b': [
    ...['key', 'pointer'].flatMap(input => ['before', 'after-down', 'after-up'].map(phase =>
      'row 32: ' + input + ' held input ' + phase + ' admission returns a plain pause and permits a fresh call after quiet')),
    'row 37: four sessions survive one helper crash with exclusive leases',
    'row 44: locked input and content reads refuse, metadata reads continue, unlock resumes',
  ],
  'gls4a-native': ['cell-end settle cannot hide a person takeover result'],
  'glide-stop-native': ['real helper reader stops mid-text and held drag, releases modifiers, and latches input'],
  'operation-interrupt': [
    'revocation, lease expiry, Stop and helper loss never admit the suffix',
    'exactly one permit per progress event, reply precedes the next permit', 'each single-anchor mutant loses its refusal',
  ],
  'mac-driver-tools': ['local Escape and real click share the fail-closed Space gate before any input'],

  // Bound window / before focus, keys, click or drag. Ordinary current Space admits the identical title.
  'operation-window': [
    'bound Safari open goes through one operation and two ordinary admissions',
    'checking the lease only at entry lets the first post through',
    'takeover before readiness requires a later read, mutant=false', 'takeover before readiness requires a later read, mutant=true',
  ],
  'runtime-parity-native': [
    ...['pid', 'processStart', 'bundleId', 'windowId', 'root'].map(key =>
      'row 33: ' + key + ' changes during the wait refuse instead of rebinding'),
    // D157 (strip1a) deleted the off-Space and Split View refusals. The ordinary current-Space controls stay.
    ...[7, 8].flatMap(id => ['click', 'typeText', 'drag'].map(action =>
      'row 35: ordinary current-Space ' + action + ' binds window ' + id + ' with identical titles')),
  ],
  'ggconvA-route-replay': ['gsel9-closed-select'],

  // Menu and clipboard / before chord and before Return. Clear watch permits the full sequence.
  'mac-driver-pointer-core': [
    'CB1J every pointer method checks retained menu titles and descriptions without equivalents',
    'CB1J coordinate menu hits and their children check labels for every pointer method',
    'GBR2B recorded Firefox SecurityAgent cover refuses and kills the PID mutant',
  ],
  'operation-clipboard': ['super+t respects the live menu refusal and clipboard watch',
    'super+l respects the live menu refusal and clipboard watch'],
  // Profile / before dispatch. Only the owned round profile matches, including in the two mutant controls.
  'operation-profile': ['no operation on another Firefox or conflicting Safari profile even with the same title'],
  // Permission or password sheet / before engine, approval and subsequent input. Ordinary apps still pass.
  'relay-own-host': [
    'auth dialogs: getApp, local tools and approval cards for them never reach the engine or run',
    'auth dialogs: a read that turns out to be the sheet shows Claude only the line, and the next action on it stops',
    'ordinary apps are unaffected: getApp, a read, an action, an approval and the local tools go through',
  ],
  'sitting-guard': ['Swift detectors evaluate idle and fixture recordings without a desktop'],
  'safety-tier-mutants': ['payment', 'host', 'cookie', 'end-label-bypass'].map(name =>
    'the safety witness rejects the ' + name + ' fixture variant'),
};
