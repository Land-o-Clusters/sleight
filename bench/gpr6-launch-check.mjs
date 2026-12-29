// One acquisition and turn-end report. Only sleight-arch runs the live mode.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openClient, textOf } from './compat/client.mjs';
import { acquireAdmission } from './shell-card-probe.mjs';

const apps = ['com.apple.TextEdit', 'com.apple.calculator'];
export function launchCheckOptions(argv) {
  const options = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run' && !options.dryRun) options.dryRun = true;
    else if (argv[i] === '--app' && !options.app) options.app = argv[++i];
    else if (argv[i] === '--owner-away-file' && !options.ownerAwayFile) options.ownerAwayFile = argv[++i];
    else throw Error('LAUNCH_CHECK_ARGUMENT');
  }
  if (!apps.includes(options.app) || !options.ownerAwayFile?.startsWith('/')) throw Error('LAUNCH_CHECK_ARGUMENT');
  return options;
}
export async function launchCheck(options, { open = openClient, away = existsSync, admit = acquireAdmission } = {}) {
  const code = `var launchCheckApp = await cua.getApp(${JSON.stringify(options.app)});`;
  const plan = { app: options.app, launches: 1, code, capture: false, leavesLaunchedAppOpen: true };
  if (options.dryRun) return { ...plan, dryRun: true };
  if (!process.env.CLAUDE_CONFIG_DIR) throw Error('THROWAWAY_CLAUDE_CONFIG_REQUIRED');
  const check = () => { if (!away(options.ownerAwayFile)) throw Error('OWNER_PRESENT'); };
  check(); const admission = await admit(); let client, opening = false, startupCollected = false;
  try {
    await admission.check(); check();
    opening = true;
    client = await open({ command: process.execPath, requireGroupCollection: true,
      args: [fileURLToPath(new URL('../plugins/sleight/lib/launch.mjs', import.meta.url))],
      env: { ...process.env, SLEIGHT_RUNTIME: 'own', SLEIGHT_HAND: '0', SLEIGHT_TURBO: '0', SLEIGHT_APPROVAL_PROMPT: 'client' },
      approve: async params => {
        const name = options.app === 'com.apple.TextEdit' ? 'TextEdit' : 'Calculator';
        const message = `Allow Computer Use to use "${name}" at "/System/Applications/${name}.app"?`;
        const choices = params?.requestedSchema?.properties?.choice?.enum ?? [];
        const required = params?.requestedSchema?.required ?? [];
        if (params.message !== message || params.mode === 'url' || required.some(key => key !== 'choice') ||
            choices.length && !choices.includes('session') && !choices.includes('once')) return { action: 'decline' };
        return { action: 'accept', content: choices.length ? { choice: choices.includes('session') ? 'session' : 'once' } : {} };
      } });
    const inventory = await client.call('js', { code: `var launchState = await cua.getState({emit:false});
      if (!Array.isArray(launchState.apps) || launchState.apps.some(a => a.id === ${JSON.stringify(options.app)} && (a.running ?? a.isRunning) !== false)) throw Error("APP_ALREADY_RUNNING_OR_INVENTORY_UNPROVED");` });
    if (inventory.isError) throw Error('APP_ALREADY_RUNNING_OR_INVENTORY_UNPROVED');
    await admission.check(); check();
    const launch = await client.call('js', { code });
    const ended = await client.call('turn_ended', {});
    const report = textOf(ended);
    return { ...plan, launchError: launch.isError === true, report, clientCleanupConfirmed: true,
      status: /gave the front back/.test(report) ? 'restored-and-continued' : /restoration was unproved/.test(report) ? 'restore-refused' : 'inconclusive-no-self-activation' };
  } catch (error) {
    startupCollected = error.cleanupReceipt?.groupCollected === true || error.cleanupReceipt?.started === false;
    throw error;
  } finally {
    const collected = client ? await client.close() : !opening || startupCollected;
    if (collected !== true) throw Error('LAUNCH_CHECK_CHILD_UNCOLLECTED_LOCK_RETAINED');
    await admission.release();
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await launchCheck(launchCheckOptions(process.argv.slice(2))), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
