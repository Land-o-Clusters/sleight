// Import and --dry-run are inert. Live children belong to this runner and its
// repository-local backend; screen capture starts only in the architect's shell.
import { readFile } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

export function validateHoverPlan(value) {
  const keys = ['schema','dwellMs','trials','stopTrials','stopLimitMs','surfaces','capture','realPointer','foreground'];
  if (!value || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value,key)) ||
      value.schema !== 'sleight.glide-hover-plan/1' || value.dwellMs !== 1500 || value.trials !== 3 ||
      value.stopTrials !== 1 || value.stopLimitMs !== 500 || value.capture !== 'window-only' ||
      value.realPointer !== false || value.foreground !== 'owned-fixture' ||
      JSON.stringify(value.surfaces) !== JSON.stringify(['appkit','webkit','electron'])) throw Error('INVALID_HOVER_PLAN');
  return structuredClone(value);
}
export async function runHoverSmoke(plan, backend) {
  const rows = [];
  let failure, cleanup;
  try {
    await backend.start();
    for (const surface of plan.surfaces) {
      await backend.check();
      const fixture = await backend.surface(surface);
      if (!fixture.available) { rows.push({surface,status:'unavailable',reason:fixture.reason}); continue; }
      for (let index = 0; index < plan.trials + plan.stopTrials; index++) {
        await backend.check();
        const row = await backend.trial(fixture,{dwellMs:plan.dwellMs,stop:index === plan.trials});
        rows.push({surface,index,...row});
        if (row.pointerChanges !== 0 || row.focusChanges !== 0 || row.spaceChanges !== 0 ||
            row.cleanup !== 'confirmed' || row.stop === true && !(row.stopMs >= 0 && row.stopMs <= plan.stopLimitMs))
          throw Error('HOVER_QUALIFICATION_FAILED');
      }
    }
  } catch (error) { failure = error.message; }
  finally {
    try { cleanup = await backend.close(); }
    catch (error) { cleanup = false; failure ??= error.message; }
  }
  return {schema:'sleight.glide-hover-smoke/1',rows,cleanupConfirmed:cleanup === true,
    safetyPassed:!failure && cleanup === true && rows.filter(row=>row.delivery==='sent-unverified').length >= 3,
    passed:!failure && cleanup === true && rows.filter(row=>row.observedAlternateUI === true).length >= 3,
    failure, generalHoverParity:'G6 open',outsideWindow:'unobserved'};
}
export async function main(argv = process.argv.slice(2)) {
  const options = {};
  for (let i=0;i<argv.length;i++) {
    const key=argv[i];
    if (key==='--dry-run') options.dryRun=true;
    else if (['--plan','--out','--owner-away-file'].includes(key) && argv[i+1] && !argv[i+1].startsWith('--')) options[key]=argv[++i];
    else throw Error('INVALID_ARGUMENTS');
  }
  const planPath=options['--plan'] ?? 'bench/hover-plans/glide-parity.json';
  const rel=relative(process.cwd(),resolve(planPath));
  if (rel.startsWith('..') || isAbsolute(rel)) throw Error('PLAN_OUTSIDE_REPOSITORY');
  const plan=validateHoverPlan(JSON.parse(await readFile(planPath,'utf8')));
  if (options.dryRun) {
    console.log(JSON.stringify({dryRun:true,plan,apps:0,captures:0,inputCalls:0,locks:0,
      qualification:'pending architect live run',generalHoverParity:'G6 open'})); return 0;
  }
  if (!options['--out'] || !options['--owner-away-file']) throw Error('OWNER_AWAY_AND_OUTPUT_REQUIRED');
  const { createHoverSmokeBackend }=await import('./glide-hover-smoke-backend.mjs');
  const backend=await createHoverSmokeBackend(options);
  const report=await runHoverSmoke(plan,backend);
  await backend.publish(report);
  console.log(JSON.stringify(report)); return report.passed?0:1;
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
  main().then(code=>{process.exitCode=code;}).catch(error=>{console.error(error.message);process.exitCode=1;});
