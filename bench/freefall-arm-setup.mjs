#!/usr/bin/env node
// Sets up and checks the Freefall arm (bench/freefall-arm.mjs) in its own folder outside any git repo.
//
//   node bench/freefall-arm-setup.mjs --dry-run [--dir <arm folder>]
//       Checks everything short of launching Freefall: the pin, the folder, the install and its hashes, the owner's
//       spend cap and key, the brain's port, the model Glide runs, and the owner's steps. Writes nothing.
//   node bench/freefall-arm-setup.mjs --install [--dir <arm folder>]
//       sleight-arch only: downloads the pinned DMG, checks its SHA-256 and copies Freefall.app into the arm folder.
//   node bench/freefall-arm-setup.mjs --settings --spend-cap-usd <n> [--client headless|app] [--key-file <path>]
//       [--extra-env FREEFALL_<FIELD>=<value> ...] [--port <n> --serve-arg <flag> --serve-arg <n>]
//       Records the owner's decisions, and sleight-arch's findings from the installed build's help, in freefall-arm.json.
//
// One task then runs through the benchmark: node bench/run.mjs --suite world --arm freefall --tasks finder-rename
//   --runs 1 --owner-away
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readKey } from './api-auth.mjs';
import { assertOutsideRepo } from './lcu-arm-setup.mjs';
import { BRAIN_PORT, FREEFALL_PIN, GLIDE_MODEL, KEY_FILE, MAX_TURNS, armDir, checkSettings, installFreefall, paths, portOpen,
  readSettings, runPlan, spent, verifyInstall, writeSettings } from './freefall-arm.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function parseArgs(argv) {
  const options = { extraEnv: {}, serveArgs: [] };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i], value = argv[i + 1];
    if (['--dry-run', '--install', '--settings'].includes(key)) {
      if (options.mode) throw Error('choose one of --dry-run, --install, --settings');
      options.mode = key.slice(2);
    } else if (key === '--serve-arg') {
      // Takes the next word as is, so a flag such as --port can be passed through.
      if (value === undefined) throw Error('--serve-arg needs a value');
      i++; options.serveArgs.push(value);
    } else if (['--dir', '--client', '--key-file', '--spend-cap-usd', '--extra-env', '--port'].includes(key)) {
      if (value === undefined || value.startsWith('--')) throw Error(`${key} needs a value`);
      i++;
      if (key === '--dir') options.dir = resolve(value);
      else if (key === '--port') options.port = Number(value);
      else if (key === '--client') options.client = value;
      else if (key === '--key-file') options.keyFile = resolve(value);
      else if (key === '--spend-cap-usd') options.spendCapUsd = Number(value);
      else {
        const at = value.indexOf('=');
        if (at < 1) throw Error('--extra-env takes FREEFALL_<FIELD>=<value>');
        options.extraEnv[value.slice(0, at)] = value.slice(at + 1);
      }
    } else throw Error(`unknown option ${key}`);
  }
  options.mode ??= 'dry-run';
  options.dir ??= armDir();
  if (options.spendCapUsd !== undefined && !(Number.isFinite(options.spendCapUsd) && options.spendCapUsd > 0)) throw Error('--spend-cap-usd must be a positive number');
  if (options.client !== undefined && !['headless', 'app'].includes(options.client)) throw Error('--client is headless or app');
  checkSettings({ extraEnv: options.extraEnv, serveArgs: options.serveArgs, ...(options.port !== undefined && { port: options.port }) });
  return options;
}

// What the owner does by hand. sleight-arch never answers a permission prompt (LAWS).
export function ownerSteps({ dir, client = 'headless' }) {
  const app = join(dir, 'Freefall.app');
  const host = client === 'headless' ? 'the terminal app that runs the benchmark (Terminal.app), because the headless client is a command-line child of it'
    : `Freefall.app at ${app}`;
  return [
    `Decide the paid route (report question 1). For the recommended one: in the Claude Console make a workspace with a monthly spend limit (USD 5), make an API key in it, and save the key with: install -m 600 /dev/null ${KEY_FILE} && pbpaste > ${KEY_FILE}`,
    `Record the spend cap: node bench/freefall-arm-setup.mjs --settings --spend-cap-usd 5`,
    `After sleight-arch's --install: open ${app} once and accept the "what leaves your computer" screen; it is unsigned, so if macOS blocks it use System Settings > Privacy & Security > Open Anyway (the arm's download has no quarantine flag, so this may not appear)`,
    `Grant Screen Recording and Accessibility to ${host}. Input Monitoring only if Freefall's doctor asks for it. Microphone is not needed (typed tasks).`,
    'In Freefall Settings > Safety, turn confirmations off for the timed runs (report question 2), and back on after. Leave Drive mode off.',
    'In Freefall Settings, turn off "Start the brain automatically", so the app never starts a brain with the owner\'s own keys or model.',
  ];
}

export async function dryRun({ dir, run = execFileSync, open = portOpen } = {}) {
  const checks = [];
  const add = (name, status, detail) => checks.push({ name, status, detail });
  const pinOk = FREEFALL_PIN.url.endsWith(`/download/${FREEFALL_PIN.tag}/${FREEFALL_PIN.asset}`) && /^[a-f0-9]{64}$/.test(FREEFALL_PIN.sha256) && FREEFALL_PIN.tag === `v${FREEFALL_PIN.version}`;
  add('pin', pinOk ? 'ok' : 'fail', `${FREEFALL_PIN.tag} ${FREEFALL_PIN.asset} sha256 ${FREEFALL_PIN.sha256} (${FREEFALL_PIN.size} bytes)`);
  try { assertOutsideRepo(dir); add('arm folder', 'ok', `${dir} is outside any git repo`); }
  catch (error) { add('arm folder', 'fail', error.message); }
  const install = verifyInstall(dir, { run });
  const notInstalled = install.problems.length === 1 && install.problems[0].startsWith('not installed');
  add('install', install.ok ? 'ok' : notInstalled ? 'pending' : 'fail', install.ok
    ? `Freefall ${install.receipt.version}, ${install.receipt.bundleId}, cli ${install.receipt.cli}, client ${install.receipt.client ?? 'none'}, codesign ${install.receipt.codesign}`
    : `${install.problems.join('; ')}${notInstalled ? ' (sleight-arch: --install)' : ''}`);
  let settings;
  try { settings = readSettings(dir); } catch (error) { add('settings', 'fail', error.message); }
  if (settings !== undefined || !checks.some(check => check.name === 'settings')) {
    const cap = settings?.spendCapUsd;
    add('spend cap', Number.isFinite(cap) && cap > 0 ? spent(dir) < cap ? 'ok' : 'fail' : 'pending',
      Number.isFinite(cap) ? `$${spent(dir)} spent of the owner's $${cap}` : 'the owner has not recorded a cap (owner step 2)');
    add('client', settings?.client === 'app' || !install.ok || install.receipt.client ? 'ok' : 'fail',
      `${settings?.client ?? 'headless'}${install.ok && !install.receipt.client ? ': the bundle has no freefall-client' : ''}`);
  }
  const keyFile = settings?.keyFile ?? KEY_FILE;
  if (!existsSync(keyFile)) add('API key', 'pending', `no key file at ${keyFile} (owner step 1)`);
  else try { readKey(keyFile); add('API key', 'ok', `${keyFile} holds one Anthropic key, mode 600 (value not shown)`); }
  catch (error) { add('API key', 'fail', error.message); }
  const port = settings?.port ?? BRAIN_PORT, busy = await open(port);
  add('brain port', busy ? 'fail' : 'ok',
    busy ? `127.0.0.1:${port} is busy (another service holds it): record a free port and the serve flag that moves the brain there (--settings --port <n> --serve-arg <flag> --serve-arg <n>)`
      : `127.0.0.1:${port} is free${port !== BRAIN_PORT ? `; serve args ${JSON.stringify(settings?.serveArgs ?? [])}` : ''}`);
  let others = '';
  try { others = run('/usr/bin/pgrep', ['-fil', 'freefall'], { encoding: 'utf8' }).trim(); } catch {}
  add('other Freefall processes', others ? 'warn' : 'ok', others ? `running now (quit them before a run): ${others.split('\n').length}` : 'none');
  const runner = readFileSync(join(ROOT, 'bench/release-ab/v200/runner.mjs'), 'utf8');
  add('same model as Glide', runner.includes(`'--model', '${GLIDE_MODEL}'`) ? 'ok' : 'fail', `planner anthropic:${GLIDE_MODEL}, decider structured:anthropic:${GLIDE_MODEL}; Glide's native-haiku runs use ${GLIDE_MODEL}`);
  add('turn cap', 'ok', `FREEFALL_MAX_TURNS=${MAX_TURNS} (Freefall default 6; Glide has no turn cap and both stop at the 300 s task timeout)`);
  add('time cap', 'ok', 'FREEFALL_MAX_SECONDS follows the harness task timeout');
  add('MCP tools', 'pending', 'freefall_run_task, freefall_task_status, freefall_stop, freefall_set_mode and freefall_observe are checked against their schemas at the first run');
  const plan = runPlan({ dir, receipt: install.receipt ?? { cli: '<freefall>', client: '<freefall-client>' }, settings, model: GLIDE_MODEL,
    taskApp: 'Finder', prompt: 'In Finder, work only in <folder>. Rename alpha.txt to renamed.txt. Leave the fixture window open.' });
  return { ok: !checks.some(check => check.status === 'fail'), dir, checks,
    plan: { serve: plan.serve, client: plan.client, mcp: plan.mcp, runTask: plan.runTask, target: plan.target, targetReason: plan.targetReason, caps: plan.caps },
    ownerSteps: ownerSteps({ dir, client: settings?.client }),
    files: Object.values(paths).map(name => join(dir, name)) };
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.mode === 'dry-run') {
    const result = await dryRun({ dir: options.dir });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return result;
  }
  assertOutsideRepo(options.dir);
  if (options.mode === 'install') {
    const receipt = await installFreefall({ dir: options.dir });
    console.log(JSON.stringify({ installed: join(options.dir, 'Freefall.app'), receipt, next: ownerSteps({ dir: options.dir }) }, null, 2));
    return receipt;
  }
  mkdirSync(options.dir, { recursive: true, mode: 0o700 });
  const current = readSettings(options.dir) ?? { client: 'headless', extraEnv: {} };
  const next = { ...current, ...(options.spendCapUsd !== undefined && { spendCapUsd: options.spendCapUsd }),
    ...(options.client && { client: options.client }), ...(options.keyFile && { keyFile: options.keyFile }),
    ...(options.port !== undefined && { port: options.port }), ...(options.serveArgs.length && { serveArgs: options.serveArgs }),
    extraEnv: { ...current.extraEnv, ...options.extraEnv }, updatedAt: new Date().toISOString() };
  writeSettings(options.dir, next);
  console.log(JSON.stringify(next, null, 2));
  return next;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
