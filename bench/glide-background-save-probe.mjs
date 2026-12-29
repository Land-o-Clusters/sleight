#!/usr/bin/env node
// The dry plan is inert. The live backend is loaded only by sleight-arch.
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function saveProbeOptions(args) {
  const options = { dryRun: false };
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === '--dry-run') options.dryRun = true;
    else if (['--owner-away-file', '--out'].includes(key) && args[i + 1] && !args[i + 1].startsWith('--')) options[key.slice(2)] = args[++i];
    else throw Error('INVALID_ARGUMENT: ' + key);
  }
  if (!isAbsolute(options['owner-away-file'] ?? '')) throw Error('ABSOLUTE_OWNER_AWAY_FILE_REQUIRED');
  if (!isAbsolute(options.out ?? '')) throw Error('ABSOLUTE_OUTPUT_FILE_REQUIRED');
  return options;
}
export function saveProbePlan(options) {
  return { schema: 'sleight.glide-background-save/1', dryRun: true,
    trials: 10, saveDeadlineMs: 2000, frontmostSampleMs: 20, screenCapture: false,
    fixture: 'one new private temporary TextEdit document, TextEdit must be absent',
    frontmost: 'Finder must already be frontmost; no activation or raise',
    input: 'AX fixture edit, Glide Shift down/up, fresh read, Glide Cmd+S',
    guards: ['owner-away file throughout', 'native person, modifier, secure-input and identity checks', 'unchanged Finder process and focused window'],
    cleanup: 'close only the retained fixture window, discard its own unsaved sheet, terminate only the owned TextEdit process',
    ownerAwayFile: options['owner-away-file'], output: options.out };
}
export function scoreSaveTrial(row) {
  return row.saved === true && Number.isFinite(row.saveMs) && row.saveMs <= 2000 &&
    row.witness?.samples >= 2 && row.witness.changes === 0 && row.witness.maxGapMs <= 100 &&
    ['sent-verified', 'sent-unverified'].includes(row.delivery) && row.focusChanged === false && row.menuFallbackCount === 0;
}
export async function runSaveProbe(options, backend) {
  if (options.dryRun) return saveProbePlan(options);
  const report = { ...saveProbePlan(options), dryRun: false, trials: [], cleanupConfirmed: false };
  try {
    await backend.start();
    for (let n = 1; n <= 10; n++) {
      await backend.check();
      const row = { n, ...await backend.trial(n) };
      row.passed = scoreSaveTrial(row); report.trials.push(row);
      if (row.witness.changes || row.focusChanged || row.stop) throw Error(row.stop ?? 'FOCUS_CHANGED');
    }
  } catch (error) { report.stop = error.code ?? error.message; }
  finally {
    try { report.cleanupConfirmed = await backend.close(); }
    catch (error) { report.cleanupError = error.code ?? error.message; }
  }
  report.passes = report.trials.filter(row => row.passed).length;
  report.passed = !report.stop && report.passes === 10 && report.cleanupConfirmed;
  await backend.publish(report);
  return report;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = saveProbeOptions(process.argv.slice(2));
    if (options.dryRun) console.log(JSON.stringify(saveProbePlan(options)));
    else {
      const { createSaveProbeBackend } = await import('./glide-background-save-live.mjs');
      const report = await runSaveProbe(options, await createSaveProbeBackend(options));
      console.log(JSON.stringify(report)); process.exitCode = report.passed ? 0 : 1;
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
