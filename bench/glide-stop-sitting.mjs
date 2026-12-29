// GVP1 V6. Import and --dry-run never prepare native helpers or touch the desktop.
import { resolve, dirname, basename, join, relative, isAbsolute } from 'node:path';
import { realpath, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { measureGlideStop, glideStopProbePlan } from './glide-stop-live.mjs';

export const stopSittingPlan = Object.freeze({
  schema: 'sleight.glide-stop-sitting/1', trials: 10, limitMs: 500,
  action: 'typeText', characters: 16384, observationMs: 600,
  ownerPresentRequired: true, fixtureOnly: true, capture: 'owned-window-only',
  stop: 'physical click on the authenticated Glide Stop control',
  escape: { status: 'unavailable', trials: 0,
    reason: 'This Mac driver has no physical double-Escape Stop path. Escape parity remains open.' },
  checks: glideStopProbePlan.checks,
});

export function parseStopSittingOptions(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (Object.hasOwn(options, key)) throw Error('DUPLICATE_ARGUMENT');
    if (['--dry-run', '--owner-present'].includes(key)) options[key] = true;
    else if (key === '--out' && argv[i + 1] && !argv[i + 1].startsWith('--')) options[key] = resolve(argv[++i]);
    else throw Error('INVALID_ARGUMENTS');
  }
  if (!options['--dry-run'] && (!options['--owner-present'] || !options['--out']))
    throw Error('OWNER_PRESENT_AND_OUTPUT_REQUIRED');
  return options;
}

export async function validateStopOutput(path) {
  const output = resolve(path), parent = await realpath(dirname(output));
  const canonical = join(parent, basename(output));
  const roots = await Promise.all([realpath('/tmp'), realpath(tmpdir())]);
  if (!roots.some(root => {
    const rel = relative(root, canonical);
    return rel && !rel.startsWith('..') && !isAbsolute(rel);
  })) throw Error('PRIVATE_TEMP_OUTPUT_REQUIRED');
  try { await lstat(canonical); throw Error('OUTPUT_EXISTS'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return canonical;
}

export async function runStopSitting(backend) {
  let measurement, failure, cleanupConfirmed = false;
  try {
    await backend.start();
    // All ten rows use long typing, not the original probe's mixed-action labels.
    measurement = await measureGlideStop({
      check: () => backend.check(), resetPrompt: () => backend.resetPrompt(),
      begin: () => backend.begin(stopSittingPlan), personStop: () => backend.personStop(),
      held: () => backend.held(), now: () => backend.now(),
    });
  } catch (error) {
    failure = error.message;
    measurement = { cell: 'STOP1', requested: 10, trials: error.trials ?? backend.trials ?? [] };
  } finally {
    try { cleanupConfirmed = await backend.close() === true; }
    catch (error) { failure ??= error.message; }
  }
  const trials = measurement.trials;
  return { ...stopSittingPlan, measurement, failure, cleanupConfirmed,
    passed: !failure && cleanupConfirmed && measurement.passed === 10 && trials.length === 10,
    liveQualification: 'Only a completed attended run can qualify Stop; Escape is unmeasured.' };
}

export async function main(argv = process.argv.slice(2), {
  print = line => process.stdout.write(line + '\n'),
  loadBackend = () => import('./glide-stop-sitting-backend.mjs'),
} = {}) {
  const options = parseStopSittingOptions(argv);
  if (options['--out']) options['--out'] = await validateStopOutput(options['--out']);
  if (options['--dry-run']) {
    print(JSON.stringify({ dryRun: true, plan: stopSittingPlan, apps: 0, captures: 0, inputCalls: 0, locks: 0,
      ownerPrompt: 'When typing starts, click Stop in sleight. Repeat for 10 trials.',
      qualification: 'pending architect attended run' }));
    return 0;
  }
  const { createStopSittingBackend } = await loadBackend();
  const backend = await createStopSittingBackend(options);
  const report = await runStopSitting(backend);
  await backend.publish(report);
  print(JSON.stringify(report));
  return report.passed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().then(code => { process.exitCode = code; }).catch(error => { console.error(error.message); process.exitCode = 1; });
