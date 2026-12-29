import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { basename, join, resolve } from 'node:path';
import { probeClient } from './double-keys-client.mjs';
import { acquireLiveLock } from './live-lock.mjs';
import { prepareGlide } from './glide-preflight.mjs';

export function closeProofPlan({ ownerAwayFile, rounds = 3, sampleReads = 10 } = {}) {
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10 || !Number.isInteger(sampleReads) || sampleReads < 0 || sampleReads > 30)
    throw Error('INVALID_PROOF_BOUNDS');
  return { ownerAwayFile, rounds, sampleReads, live: false,
    input: ['Cmd+W'], fixture: 'new empty saved file in a private temporary directory',
    measurements: ['skipped, kept and undecided closes', 'two keyboard target samples per full read'],
    checks: ['owner away', 'hold absent before the live lock', 'exact fixture header', 'saved fixture'],
    cleanup: 'close client, then release the live lock on success or failure' };
}

export async function runCloseProof(options, deps = {}) {
  const plan = closeProofPlan(options), exists = deps.exists ?? existsSync;
  const signal = options.signal ?? new AbortController().signal;
  const emit = deps.emit ?? (value => process.stdout.write(JSON.stringify(value) + '\n'));
  const check = () => {
    signal.throwIfAborted();
    if (!options.ownerAwayFile || !exists(options.ownerAwayFile)) throw Error('OWNER_AWAY_REQUIRED');
    if (exists('/tmp/sleight-hold')) throw Error('SLEIGHT_HOLD');
  };
  check();
  const preparation = await (deps.prepare ?? prepareGlide)({ signal });
  if (preparation.status !== 'ready') throw Error('GLIDE_PREPARATION_REFUSED');
  check();
  const directory = (deps.mktemp ?? mkdtempSync)('/private/tmp/sleight-gpmi2-close-');
  const file = join(directory, 'sleight-gpmi2-close.txt');
  (deps.write ?? writeFileSync)(file, '', { flag: 'wx', mode: 0o600 });
  check();
  const release = await (deps.acquire ?? acquireLiveLock)(undefined, { signal });
  let client, attempts = 0, skipped = 0, kept = 0, undecided = 0;
  const samples = [];
  try {
    client = await (deps.client ?? probeClient)({ command: process.execPath, args: ['plugins/sleight/lib/launch.mjs'],
      env: { SLEIGHT_RUNTIME: 'own', SLEIGHT_HAND: '0', SLEIGHT_APPROVAL_PROMPT: 'client' } }, { signal });
    const call = async (name, args) => {
      check(); const result = await client.call(name, args);
      if (result.isError) throw Error(JSON.stringify({ name, result }));
      return result;
    };
    for (let round = 1; round <= plan.rounds; round++) {
      await call('open_file', { app: 'TextEdit', path: file });
      await call('select_window', { app: 'TextEdit', url: pathToFileURL(file).href });
      const expected = 'Window: ' + JSON.stringify(basename(file)) + ', App: TextEdit.';
      await call('js', { code: 'var app=await cua.getApp("TextEdit"); var state=await app.getAXState({disableDiffing:true}); ' +
        'if(!state.startsWith(' + JSON.stringify(expected) + '))throw Error("FIXTURE_HEADER_MISMATCH"); ' +
        'if(/Modified: true/.test(state))throw Error("UNSAVED_FIXTURE");' });
      if (round === 1) for (let i = 0; i < plan.sampleReads; i++) {
        const result = await call('js', { code: 'await app.getAXState({disableDiffing:true});' });
        samples.push(...(result.timing?.reads ?? []).flatMap(row => row.keyboardTargetSamplesMs ?? []));
      }
      check();
      const result = await client.call('js', { code: 'await app.pressKey("super+w");' }); attempts++;
      const decisions = (result.timing?.actions ?? []).flatMap(row => row.closeRead ? [row.closeRead] : []);
      const didKeep = decisions.some(row => row.decision === 'kept-read');
      if (decisions.some(row => row.decision === 'skipped-read')) skipped++;
      else if (didKeep) kept++;
      else undecided++;
      emit({ round, isError: result.isError, decisions });
      if (result.isError && !didKeep) throw Error('CLOSE_PROOF_FAILED');
    }
  } finally {
    try {
      emit({ attempts, skipped, kept, undecided, skipRate: attempts ? skipped / attempts : null,
        targetSampleCount: samples.length, targetSampleMeanMs: samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : null,
        targetSampleMaxMs: samples.length ? Math.max(...samples) : null, fixture: file });
    } finally {
      try { await client?.close(); } finally { await release(); }
    }
  }
}

export async function main(args = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--plan') options.plan = true;
    else if (arg === '--owner-away-file') options.ownerAwayFile = args[++i];
    else if (arg === '--rounds') options.rounds = Number(args[++i]);
    else if (arg === '--sample-reads') options.sampleReads = Number(args[++i]);
    else throw Error('UNKNOWN_ARGUMENT');
  }
  if (options.plan) return process.stdout.write(JSON.stringify(closeProofPlan(options)) + '\n');
  const controller = new AbortController(), stop = () => controller.abort();
  process.once('SIGINT', stop);
  try { await runCloseProof({ ...options, signal: controller.signal }); }
  finally { process.off('SIGINT', stop); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
