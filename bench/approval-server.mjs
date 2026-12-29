// The ordinary launcher with a private benchmark approval store, never the owner's store.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import { prepareBenchmarkApprovals } from './arm-approvals.mjs';
import { timedCards } from './card-time.mjs';
import { gatePopupReads } from './fowl/origin-hook.mjs';
import { useDarwinSettingsRootForBench } from '../plugins/sleight/lib/platform/paths.mjs';
import { isMainModule } from '../plugins/sleight/lib/main-module.mjs';

export function benchmarkWorkerFork(root, launch = fork) {
  return (_file, args, options) => launch(fileURLToPath(new URL('./settings-worker.mjs', import.meta.url)), [root, ...args], options);
}

export function approvalServerSelection(args) {
  if (args.length === 3 && args[0] === '--race' && args[2] === '--fixture-only' && ['firefox', 'safari'].includes(args[1]))
    return { race: args[1], fixtureOnly: true };
  if (args.length === 3 && args[0] === '--race' && args[2] === '--browser-only' && ['chrome', 'helium'].includes(args[1]))
    return { race: args[1], browserOnly: true };
  if (args.length === 2 && args[0] === '--race') return { race: args[1] };
  if ((args.length === 4 || args.length === 5 && args[4] === '--owner-present') && args[0] === '--suite' && args[2] === '--tasks')
    return { suite: args[1], taskIds: JSON.parse(args[3]), ownerPresent: args[4] === '--owner-present' };
  throw Error('BENCH_APPROVAL_ARGUMENTS');
}

export async function launchBenchmarkArm(selection, { launch, lifecycle = process, runOptions = {}, env = process.env } = {}) {
  let windowReadGate = (['safari', 'firefox'].includes(selection.race) || selection.browserOnly) && env.FOWL_GATE_WINDOW !== undefined
    ? gatePopupReads(env) : undefined;
  if (selection.fixtureOnly) {
    if (!windowReadGate) throw Error('Missing fixture window');
    // Retain the same ownership predicates without supplying a Glide walkthrough.
    const gate = windowReadGate;
    windowReadGate = Object.freeze({ ...gate, resetGuide: 'Fixture window required.',
      recovery: () => 'Fixture window required.', notice: id => 'Fixture popup ' + id,
      refusal: 'Outside the fixture window.', selectRefusal: args => gate.selectRefusal(args) && 'Outside the fixture window.' });
  }
  const bank = prepareBenchmarkApprovals(selection);
  let restoreSettings;
  try { restoreSettings = useDarwinSettingsRootForBench(dirname(bank.file)); }
  catch (error) { bank.close(); throw error; }
  const onExit = () => { restoreSettings(); bank.close(); };
  lifecycle.once('exit', onExit);
  let owner, closing;
  const close = () => closing ??= (async () => {
    try { await owner?.close(); }
    finally { lifecycle.removeListener('exit', onExit); restoreSettings(); bank.close(); }
  })();
  try {
    const run = launch ?? (await import('../plugins/sleight/lib/launch.mjs')).run;
    const browserFactory = async () => (await import('../plugins/sleight/lib/direct-browser/worker.mjs')).createV3Bridge({},
      { forkWorker: benchmarkWorkerFork(dirname(bank.file)) });
    const timing = env.SLEIGHT_TRACE ? timedCards((await import('../plugins/sleight/lib/payment-card.mjs')).createPaymentCard,
      env.SLEIGHT_TRACE, (await import('../plugins/sleight/lib/launch.mjs')).approvalLogging) : {};
    owner = await run({ ...timing, ensureTurbo: true, browserFactory, runRetentionOptions: { root: join(dirname(bank.file), 'runs') },
      ...runOptions, approvalStorage: bank.storage,
      ownRuntimeOptions: { ...timing, ...runOptions.ownRuntimeOptions, ...(windowReadGate && { windowReadGate }) } });
    return { owner, file: bank.file, close };
  } catch (error) { await close(); throw error; }
}

if (isMainModule(import.meta.url)) {
  try {
    const runOptions = {};
    if (process.env.H2H_GLIDE_APP) {
      const { liveTarget } = await import('./h2h/target.mjs');
      const { fixtureSpawn } = await import('./h2h/glide.mjs');
      const target = liveTarget(process.env.H2H_GLIDE_APP);
      delete process.env.H2H_GLIDE_APP;
      runOptions.ownRuntimeOptions = { replOptions: { spawn: fixtureSpawn(target, fork) } };
    }
    await launchBenchmarkArm(approvalServerSelection(process.argv.slice(2)), { runOptions });
  }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
