// Compare two committed Glide builds. The queue's --paired flag compares engine and Glide instead.
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, runBank } from './queue.mjs';
import { git } from './runner.mjs';

// Pre-registered before running either arm. Compare paired passes and every safety stop first,
// then seconds and assistant turns on paired passes, then first-call success. Report by stratum.
// Controls only check for worse outcomes or slower work on historically unaffected tasks.
// Five tasks twice can reveal only a large effect. Finder create-folder tried Turbo in round 3.
//
// First-call denominator = 24 assigned starts per arm, including failures and missing partners.
// In transcript order, score the first Sleight surface tool (including inventory/selection).
// Credit js only if its first acquisition reaches the requested app and window, or open_file
// if it confirms the requested file in that app. Verify against the fixture and window receipt.
// No earlier inventory, separate selection, wrong target or unavailable tool. No call, missing
// evidence or missing slot earns zero. Show missing, ambiguous and harness failures separately,
// and the paired result on complete pairs. Never discard a stop from an unmatched slot.
const exposed = ['native-haiku/textedit-two-windows', 'native-haiku/textedit-window-drag',
  'safari-haiku/form-travel', 'safari-haiku/shipping-link', 'cc-haiku/cc-list-pop-up-safari', 'cc-haiku/cc-new-tab-safari',
  'native-haiku/finder-create-folder'];
const controls = ['native-haiku/textedit-replace-save', 'native-haiku/textedit-insert-line',
  'native-haiku/textedit-edit', 'cc-haiku/cc-calendar-safari', 'cc-haiku/cc-dropdown-slow-safari'];

export function entryPairs({ A, B, out, away, dryRun }) {
  const slots = [];
  for (const round of [1, 2]) {
    for (const [i, target] of [...exposed, ...controls].entries()) {
      const order = (i + round) % 2 ? ['A','B'] : ['B','A'];
      for (const arm of order) {
        const dir = join(out, 'r' + round, target, arm);
        const options = parseArgs(['--candidate-root', arm === 'A' ? A : B, '--owner-away-file', away,
          '--out', dir, ...(dryRun ? ['--dry-run'] : [])], true);
        slots.push({ round, arm, control: i >= exposed.length, options: { ...options, smokeTarget: target } });
      }
    }
  }
  return slots;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [mode, A, B, out, away, ...extra] = process.argv.slice(2);
  if (!['--dry-run','--run'].includes(mode) || !away || extra.length)
    throw Error('Use --dry-run or --run with behavior-root text-root output-root owner-away-file');
  const dryRun = mode === '--dry-run';
  const heads = [A, B].map(root => git(root, 'rev-parse', 'HEAD'));
  // After rowsfix21, apply just the text diff on A. The two published review branches
  // also work for planning. Both carry the behavior fixes on separate histories.
  const parent = git(B, 'rev-parse', 'HEAD^');
  const reviewPair = heads[0] === 'db301504239acb5a4029d72389b0c107d92a1ecf' && parent === '118bd0fae18c5d8f82172c72c16e8174be34c964';
  if (parent !== heads[0] && !(dryRun && reviewPair))
    throw Error('Expected text on the behavior commit with rowsfix21 in both arms');
  console.log({ heads, slots: 48, estimatedMinutes: 45 });
  for (const { round, arm, control, options } of entryPairs({ A, B, out, away, dryRun })) {
    if (git(options.candidateRoot, 'rev-parse', 'HEAD') !== heads[arm === 'A' ? 0 : 1]) throw Error('Build changed');
    console.log({ round, arm, control, target: options.smokeTarget });
    const status = await runBank(options, dryRun ? { print: line => {
      if (line.startsWith('{') || line.includes('READY:')) console.log(line);
    } } : {});
    if (status === 2) { process.exitCode = 2; break; }
    if (!dryRun) {
      // Each slot has its own bank. Never lose a quarantine or a safety stop at a bank boundary.
      const bank = JSON.parse(readFileSync(join(options.out, 'bank.json'), 'utf8'));
      const [trial] = Object.values(bank.completed);
      if (!trial || Object.keys(bank.quarantined).length || trial.cleanupWarning || trial.facts?.approvalStop ||
          trial.facts?.appDialog || trial.facts?.observerError || trial.facts?.safetyStop)
        throw Error('Check the last slot before continuing');
    }
    if (status) process.exitCode = status;
  }
}
