import { track, supervised } from './h2h/ownership.mjs';
// The Freefall arm of the 2.0 head-to-head (LAWS D164). Freefall's released macOS build runs as a black box through its
// documented interfaces: `freefall serve` (the brain), the headless client `freefall-client connect --mode background`,
// and `freefall mcp` (freefall_run_task, freefall_task_status). See the release's scripts/dmg_brain.py and pyproject.toml.
//
// Fairness (ffarm report): the planner and the decision model both run Glide's model (claude-haiku-5-5, the model of
// the native-haiku group in bench/release-ab/v200/runner.mjs) on Anthropic's API; only the Anthropic key reaches
// Freefall, so no second vendor's model can join; Background mode, never the CLI's --live (Drive); the turn cap goes
// from 6 to 100 so the harness's 300 s task timeout binds first, as it does for Glide; the target app is named only
// when the task prompt names it, which is the fact Glide's model gets.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createConnection } from 'node:net';
import { cpus, homedir, loadavg } from 'node:os';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { PRICES, readKey } from './api-auth.mjs';
import { assertOutsideRepo } from './lcu-arm-setup.mjs';

// GitHub release v0.3.0, asset digest from the releases API (2026-12-19). Literal so arms-freshness reads it.
export const FREEFALL_PIN = Object.freeze({
  version: '0.3.0', tag: 'v0.3.0', published: '2026-12-17T06:43:31Z', asset: 'Freefall-macOS.dmg',
  url: 'https://github.com/walidboulanouar/freefall/releases/download/v0.3.0/Freefall-macOS.dmg',
  sha256: '2a86c581c55e96d7a2e3fcbcff136808734fe26e5398c5364826ddaafe6a7a97', size: 146726615,
});
export const GLIDE_MODEL = 'claude-haiku-5-5';
export const BRAIN_PORT = 8765; // README: ws://127.0.0.1:8765/v1/session is the brain's default
export const MAX_TURNS = 100; // Freefall's default is 6 (.env.example FREEFALL_MAX_TURNS); Glide has no turn cap
export const POLL_MS = 100;
export const ARM_HOME = process.env.BENCH_ARM_HOME || join(homedir(), 'Library', 'Caches', 'sleight-bench');
export const armDir = (home = ARM_HOME) => join(home, 'freefall-arm-0.3.0');
// Its own key file, so its spend shows apart from the Claude arms' (owner's question 1 in the ffarm report).
export const KEY_FILE = join(homedir(), '.config', 'sleight-bench', 'freefall-anthropic-api-key');
const RECEIPT = 'freefall-receipt.json', SETTINGS = 'freefall-arm.json', SPEND = 'freefall-spend.json';
const TERMINAL = /^(done|complete|completed|succeeded|success|finished|failed|failure|error|stopped|cancell?ed|stuck|timeout|timed[_ -]?out|aborted|refused)$/i;
const SUCCESS = /^(done|complete|completed|succeeded|success|finished)$/i;

const sha256File = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const plist = (app, key, run = execFileSync) =>
  run('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();

// The target app is a fact Freefall gets only if Glide's prompt carries it (D164).
export function targetAppFor(app, prompt) {
  if (typeof app !== 'string' || !app || typeof prompt !== 'string') return null;
  const escaped = app.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9])${escaped}([^A-Za-z0-9]|$)`).test(prompt) ? app : null;
}

const BRAIN = 'Contents/Resources/brain';
const MANIFEST = join(BRAIN, 'manifest.json');
const PYTHON = join(BRAIN, 'python/bin/python3');

// dmg_brain.py strips console scripts. Resolve only the signed-in-bundle interpreter
// (python3 itself is a relative symlink) and pin the module it will import.
function bundledCli(app) {
  try {
    const manifest = JSON.parse(readFileSync(join(app, MANIFEST), 'utf8'));
    if (manifest.python !== 'python/bin/python3' || manifest.freefall?.version !== FREEFALL_PIN.version) return null;
    const python = join(app, PYTHON);
    const lib = 'python' + manifest.runtime.python.split('.').slice(0, 2).join('.');
    const module = join(BRAIN, 'python/lib', lib, 'site-packages/freefall/cli.py');
    for (const path of [PYTHON, MANIFEST, module]) {
      const file = realpathSync(join(app, path));
      if (!file.startsWith(realpathSync(app) + '/') || !statSync(file).isFile()) return null;
    }
    if (!(statSync(python).mode & 0o111)) return null;
    return { module, hashes: [MANIFEST, module].map(path => [path, sha256File(join(app, path))]) };
  } catch { return null; }
}

// Extra FREEFALL_<FIELD> settings sleight-arch adds once the field names are known from the installed build's own help
// (the 120 s time cap, confirmations). The arm owns the model, the decider and the turn cap, and keys never go here.
export function checkExtraEnv(extra = {}) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw Error('FREEFALL_EXTRA_ENV: an object of FREEFALL_<FIELD> strings');
  for (const [key, value] of Object.entries(extra)) {
    if (!/^FREEFALL_[A-Z0-9_]+$/.test(key) || /KEY|TOKEN|SECRET|PASSWORD/.test(key)) throw Error(`FREEFALL_EXTRA_ENV: ${key} is not an allowed field`);
    if (['FREEFALL_PROVIDER', 'FREEFALL_DECIDER', 'FREEFALL_MAX_TURNS'].includes(key)) throw Error(`FREEFALL_EXTRA_ENV: the arm sets ${key} itself`);
    if (typeof value !== 'string' || value.length > 200) throw Error(`FREEFALL_EXTRA_ENV: ${key} must be a short string`);
  }
  return extra;
}

// A minimal environment: only the Anthropic key, so no OpenAI decider, voice or safety check can join (README "What
// leaves your computer": an OpenAI key, if present, gets the safety check). HOME is the arm's own, so the owner's
// ~/.config/freefall and ~/.freefall notes stay out.
export function armEnv({ dir, model = GLIDE_MODEL, key, extraEnv = {}, base = process.env, withKey = true }) {
  const env = { HOME: join(dir, 'home'), PATH: '/usr/bin:/bin:/usr/sbin:/sbin', DO_NOT_TRACK: '1',
    FREEFALL_PROVIDER: `anthropic:${model}`, FREEFALL_DECIDER: `structured:anthropic:${model}`, FREEFALL_MAX_TURNS: String(MAX_TURNS) };
  for (const name of ['LANG', 'TMPDIR', 'USER', 'LOGNAME']) if (base[name]) env[name] = base[name];
  Object.assign(env, checkExtraEnv(extraEnv));
  if (withKey) { if (!key) throw Error('FREEFALL_KEY_MISSING'); env.ANTHROPIC_API_KEY = key; }
  return env;
}

export function readSettings(dir) {
  const file = join(dir, SETTINGS);
  if (!existsSync(file)) return undefined;
  return checkSettings({ client: 'headless', extraEnv: {}, serveArgs: [], ...JSON.parse(readFileSync(file, 'utf8')) });
}
// Port 8765 is taken on the owner's Mac by another service, so the brain may need its own port: `port` is where the
// client connects, `serveArgs` the flag that moves the brain there (its name comes from the installed `freefall serve
// --help`; the README documents no port flag).
export function checkSettings(settings) {
  checkExtraEnv(settings.extraEnv ?? {});
  if (!['headless', 'app'].includes(settings.client ?? 'headless')) throw Error('FREEFALL_SETTINGS: client is headless or app');
  if (settings.port !== undefined && !(Number.isInteger(settings.port) && settings.port >= 1024 && settings.port <= 65535)) throw Error('FREEFALL_SETTINGS: port is 1024 to 65535');
  const args = settings.serveArgs ?? [];
  if (!Array.isArray(args) || args.length > 6 || args.some(arg => typeof arg !== 'string' || !/^[-\w.:=/]{1,80}$/.test(arg))
    || args.some(arg => /provider|decider|key/i.test(arg))) throw Error('FREEFALL_SETTINGS: serveArgs are up to 6 plain flags, never the model or a key');
  return settings;
}
export function writeSettings(dir, settings) {
  checkSettings(settings);
  writeFileSync(join(dir, SETTINGS), JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
}

// Executables named freefall and freefall-client inside the bundle. Where the DMG keeps them is not documented, so the
// install records what it finds; links are not followed.
export function findTools(app) {
  const found = { freefall: [], 'freefall-client': [] };
  const walk = (path, depth) => {
    if (depth > 10) return;
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile() && entry.name in found && (statSync(full).mode & 0o111)) found[entry.name].push(relative(app, full));
    }
  };
  walk(join(app, 'Contents'), 0);
  for (const list of Object.values(found)) list.sort((a, b) => a.length - b.length || a.localeCompare(b));
  const brain = bundledCli(app);
  return { brain, cli: brain ? PYTHON : found.freefall[0] ?? null, client: found['freefall-client'][0] ?? null, all: found };
}

// Install (sleight-arch only, never a lane): the pinned DMG, checked against its digest, copied into the arm folder.
export async function installFreefall({ dir = armDir(), download, run = execFileSync, pin = FREEFALL_PIN, platform = process.platform } = {}) {
  if (platform !== 'darwin') throw Error('Freefall setup needs macOS');
  if (existsSync(join(dir, 'Freefall.app'))) throw Error(`${dir} already has Freefall.app; pick a fresh folder`);
  assertOutsideRepo(dir);
  const bytes = await (download ?? (async url => {
    const response = await fetch(url);
    if (!response.ok) throw Error(`download failed: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }))(pin.url);
  if (bytes.length !== pin.size || createHash('sha256').update(bytes).digest('hex') !== pin.sha256) throw Error('FREEFALL_CHECKSUM_MISMATCH');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dmg = join(dir, pin.asset), mount = join(dir, 'mnt');
  writeFileSync(dmg, bytes, { mode: 0o600 });
  mkdirSync(mount, { mode: 0o700 });
  let attached = false;
  try {
    run('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount, dmg], { stdio: 'pipe' });
    attached = true;
    const apps = readdirSync(mount).filter(name => name.endsWith('.app') && !lstatSync(join(mount, name)).isSymbolicLink());
    if (apps.length !== 1) throw Error(`the DMG must hold exactly one app, found ${apps.length}`);
    run('/usr/bin/ditto', [join(mount, apps[0]), join(dir, 'Freefall.app.partial')], { stdio: 'pipe' });
  } finally {
    if (attached) run('/usr/bin/hdiutil', ['detach', mount], { stdio: 'pipe' });
    rmSync(mount, { recursive: true, force: true });
    rmSync(dmg, { force: true });
  }
  const staged = join(dir, 'Freefall.app.partial'), app = join(dir, 'Freefall.app');
  try {
    if (plist(staged, 'CFBundleShortVersionString', run) !== pin.version) throw Error('FREEFALL_VERSION_MISMATCH');
    renameSync(staged, app);
  } catch (error) { rmSync(staged, { recursive: true, force: true }); throw error; }
  return writeReceipt(dir, { run, pin });
}

export function writeReceipt(dir, { run = execFileSync, pin = FREEFALL_PIN } = {}) {
  const app = join(dir, 'Freefall.app');
  const executable = join(app, 'Contents/MacOS', plist(app, 'CFBundleExecutable', run));
  const tools = findTools(app);
  if (!tools.cli) throw Error('FREEFALL_NO_CLI: missing freefall executable and bundled Python CLI');
  let codesign;
  try { run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'pipe' }); codesign = 'verified'; }
  catch (error) { codesign = `not verified: ${String(error.stderr ?? error.message).trim().slice(0, 200)}`; }
  const receipt = { version: pin.version, dmgSha256: pin.sha256, bundleId: plist(app, 'CFBundleIdentifier', run),
    executable: relative(app, executable), executableSha256: sha256File(executable),
    brain: tools.brain, cli: tools.cli, cliSha256: sha256File(join(app, tools.cli)),
    client: tools.client, clientSha256: tools.client ? sha256File(join(app, tools.client)) : null,
    tools: tools.all, codesign, installedAt: new Date().toISOString() };
  writeFileSync(join(dir, RECEIPT), JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });
  return receipt;
}

// What a run needs, re-checked each time: same version and bytes as installed, so a rebuild or an update can't slip
// in (and macOS would have dropped the grants anyway, README "The macOS app").
export function verifyInstall(dir, { run = execFileSync, pin = FREEFALL_PIN } = {}) {
  const file = join(dir, RECEIPT), app = join(dir, 'Freefall.app');
  if (!existsSync(file)) return { ok: false, problems: [`not installed: no ${RECEIPT} in ${dir}`] };
  const receipt = JSON.parse(readFileSync(file, 'utf8')), problems = [];
  if (receipt.version !== pin.version || receipt.dmgSha256 !== pin.sha256) problems.push('receipt is for another release than the pin');
  try { if (plist(app, 'CFBundleShortVersionString', run) !== pin.version) problems.push('installed app version differs from the pin'); }
  catch { problems.push('installed app unreadable'); }
  if (!receipt.cli || (receipt.cli === PYTHON && (!receipt.brain ||
    JSON.stringify(bundledCli(app)) !== JSON.stringify(receipt.brain)))) problems.push('Freefall CLI missing or changed since install');
  for (const [path, hash] of [[receipt.executable, receipt.executableSha256], [receipt.cli, receipt.cliSha256], [receipt.client, receipt.clientSha256]]) {
    if (!path) continue;
    try { if (sha256File(join(app, path)) !== hash) problems.push(`${path} changed since install`); }
    catch { problems.push(`${path} missing`); }
  }
  return { ok: !problems.length, problems, receipt, app };
}

// Cost: Anthropic API rates (api-auth PRICES, from the claude-api skill). Freefall reports no usage in its documented
// interfaces, so a run is priced from its turns by the estimate below unless its run log carries token counts.
// Planner turn: about 6,000 input tokens (prompt, a 150-row element table, one 1280 px frame at about w*h/750) and 200
// output (cap 600). Decision call: about 2,000 input (frame and question), 80 output, about two per acting turn.
export const UNREPORTED_TURNS = 15;
export const ESTIMATE = Object.freeze({ planner: { input: 6000, output: 200 }, decision: { input: 2000, output: 80 }, decisionsPerTurn: 2 });
export function estimateCost({ turns, model = GLIDE_MODEL }) {
  const price = PRICES[model];
  if (!price || !Number.isFinite(turns) || turns < 0) return null;
  const input = turns * (ESTIMATE.planner.input + ESTIMATE.decisionsPerTurn * ESTIMATE.decision.input);
  const output = turns * (ESTIMATE.planner.output + ESTIMATE.decisionsPerTurn * ESTIMATE.decision.output);
  return { input, output, usd: Math.round((input * price.input + output * price.output) / 1e6 * 1e6) / 1e6 };
}
export const measuredCost = ({ input, output }, model = GLIDE_MODEL) =>
  PRICES[model] ? Math.round((input * PRICES[model].input + output * PRICES[model].output) / 1e6 * 1e6) / 1e6 : null;

export function spent(dir) {
  try {
    const { usd } = JSON.parse(readFileSync(join(dir, SPEND), 'utf8'));
    if (!Number.isFinite(usd) || usd < 0) throw Error('FREEFALL_SPEND_INVALID');
    return usd;
  } catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
}
export function addArmSpend(dir, usd) {
  if (!Number.isFinite(usd) || usd <= 0) return spent(dir);
  const total = Math.round((spent(dir) + usd) * 1e6) / 1e6;
  writeFileSync(join(dir, SPEND + '.tmp'), JSON.stringify({ usd: total, updatedAt: new Date().toISOString() }) + '\n', { mode: 0o600 });
  renameSync(join(dir, SPEND + '.tmp'), join(dir, SPEND));
  return total;
}

// Ready to run: installed as pinned, the owner's spend cap recorded and not reached, a valid key.
export function freefallReady({ dir = armDir(), keyFile = KEY_FILE, run = execFileSync } = {}) {
  const install = verifyInstall(dir, { run });
  if (!install.ok) return `Freefall arm: ${install.problems.join('; ')}`;
  const settings = readSettings(dir);
  if (!Number.isFinite(settings?.spendCapUsd) || settings.spendCapUsd <= 0) return `Freefall arm: the owner's spend cap is not recorded in ${join(dir, SETTINGS)}`;
  if (spent(dir) >= settings.spendCapUsd) return `Freefall arm: spend $${spent(dir)} reached the $${settings.spendCapUsd} cap`;
  if (settings.client === 'headless' && !install.receipt.client) return 'Freefall arm: the bundle has no freefall-client; set client to "app"';
  try { if (!readKey(settings.keyFile ?? keyFile)) return `Freefall arm: no Anthropic key in ${settings.keyFile ?? keyFile}`; }
  catch (error) { return `Freefall arm: ${error.message}`; }
  return true;
}

export const portOpen = (port, host = '127.0.0.1') => new Promise(done => {
  const socket = createConnection({ port, host });
  socket.once('connect', () => { socket.destroy(); done(true); });
  socket.once('error', () => done(false));
});

// The commands a run starts, for the dry run and the runner alike.
export function runPlan({ dir, app = join(dir, 'Freefall.app'), receipt, settings = {}, model = GLIDE_MODEL, taskApp, prompt, port }) {
  const headless = (settings?.client ?? 'headless') === 'headless';
  const named = targetAppFor(taskApp, prompt), target = headless ? named : null;
  const cli = [join(app, receipt.cli)];
  if (receipt.cli === PYTHON) cli.push('-I', '-B', '-c', 'from freefall.cli import main; raise SystemExit(main())');
  const client = receipt.client && join(app, receipt.client);
  port ??= settings?.port ?? BRAIN_PORT;
  const args = settings?.serveArgs ?? [];
  return { target, port, targetReason: !headless ? 'the app client takes no target app from a script' : target ? 'the task prompt names the app'
    : taskApp ? 'the task prompt does not name the app' : 'the task has no app',
    serve: [...cli, 'serve', '--provider', `anthropic:${model}`, '--decider', `structured:anthropic:${model}`, ...args,
      ...(!args.includes('--port') && port !== BRAIN_PORT ? ['--port', String(port)] : [])],
    client: headless ? [client, 'connect', '--brain', `ws://127.0.0.1:${port}`, '--mode', 'background', ...(target ? ['--target-app', target] : [])]
      : [join(app, receipt.executable ?? 'Contents/MacOS/Freefall'), '-autoStartBrain', 'NO', '-brainURL', `ws://127.0.0.1:${port}`],
    mcp: [...cli, 'mcp'],
    runTask: { text: prompt, mode: 'background', provider: `anthropic:${model}`, decider: `structured:anthropic:${model}` },
    caps: { maxTurns: MAX_TURNS, timeCap: 'harness task timeout',
      riskTimeout: 'Freefall default 2.5 s (its design)' } };
}

// Minimal MCP over stdio: newline-delimited JSON-RPC.
export function mcpClient(child, { timeoutMs = 15000 } = {}) {
  let buffer = '', nextId = 1;
  const pending = new Map();
  const failAll = error => { for (const [id, entry] of pending) { clearTimeout(entry.timer); entry.reject(error); pending.delete(id); } };
  child.stdout.setEncoding?.('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1);
      let message; try { message = JSON.parse(line); } catch { continue; }
      const entry = message.id !== undefined && pending.get(message.id);
      if (!entry) continue;
      pending.delete(message.id); clearTimeout(entry.timer);
      if (message.error) entry.reject(Error(`MCP error ${message.error.code}: ${message.error.message}`));
      else entry.resolve(message.result);
    }
  });
  child.once?.('exit', () => failAll(Error('freefall mcp exited')));
  const send = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const request = (method, params) => new Promise((done, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`MCP ${method} timed out`)); }, timeoutMs);
    pending.set(id, { resolve: done, reject, timer });
    send({ id, method, params });
  });
  return {
    request,
    async initialize() {
      const result = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'sleight-bench', version: '1' } });
      send({ method: 'notifications/initialized' });
      return result;
    },
    call: (name, args) => request('tools/call', { name, arguments: args }),
    close: () => failAll(Error('closed')),
  };
}

// A tool result's data: structured content, else its first text block as JSON, else the text.
export function toolData(result) {
  if (result?.isError) throw Error(`FREEFALL_TOOL_ERROR: ${(result.content ?? []).map(part => part.text).filter(Boolean).join(' ').slice(0, 300)}`);
  if (result?.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent;
  const text = (result?.content ?? []).find(part => part.type === 'text')?.text;
  if (text === undefined) return {};
  try { return JSON.parse(text); } catch { return { text }; }
}
// The first value under any of these keys, breadth first.
export function findValue(value, keys, accept = v => typeof v === 'string' || typeof v === 'number') {
  const queue = [value];
  while (queue.length) {
    const node = queue.shift();
    if (!node || typeof node !== 'object') continue;
    for (const key of keys) if (accept(node[key])) return node[key];
    queue.push(...Object.values(node));
  }
  return undefined;
}
// Arguments the tool advertises, and a refusal if it requires one the arm doesn't have.
export function argsFor(tool, wanted, { require = [] } = {}) {
  if (!tool) throw Error('FREEFALL_TOOL_MISSING');
  const properties = tool.inputSchema?.properties ?? {};
  const args = Object.fromEntries(Object.entries(wanted).filter(([key]) => key in properties));
  const missing = [...new Set([...(tool.inputSchema?.required ?? []), ...require])].filter(key => !(key in args));
  if (missing.length) throw Error(`FREEFALL_TOOL_SCHEMA: ${tool.name} needs ${missing.join(', ')}`);
  return args;
}
export function taskIdArgs(tool, id) {
  const key = ['task_id', 'taskId', 'id'].find(name => name in (tool?.inputSchema?.properties ?? {}));
  if (!key) throw Error(`FREEFALL_TOOL_SCHEMA: ${tool?.name} takes no task id`);
  return { [key]: id };
}
export const terminalStatus = status => typeof status === 'string' && TERMINAL.test(status.trim());
// Freefall's own report of how long the task took, if its status carries one.
export function ownInterval(data) {
  const ms = findValue(data, ['duration_ms', 'elapsed_ms', 'durationMs', 'elapsedMs'], Number.isFinite);
  if (ms !== undefined) return { seconds: Math.round(ms / 100) / 10, source: 'task status (ms)' };
  const s = findValue(data, ['duration_s', 'elapsed_s', 'elapsed', 'duration', 'seconds'], Number.isFinite);
  if (s !== undefined) return { seconds: Math.round(s * 10) / 10, source: 'task status (s)' };
  const start = Date.parse(findValue(data, ['started_at', 'startedAt', 'created_at'])), end = Date.parse(findValue(data, ['ended_at', 'finished_at', 'endedAt', 'finishedAt', 'completed_at']));
  if (Number.isFinite(start) && Number.isFinite(end)) return { seconds: Math.round((end - start) / 100) / 10, source: 'task status timestamps' };
  return { seconds: null, source: 'not reported by the task status' };
}
// Token counts from the run's own logs under <dir>/runs, if any line carries them (Anthropic's field names).
export function usageFromRuns(dir, since) {
  const root = join(dir, 'runs');
  let input = 0, output = 0, files = 0;
  const walk = (path, depth) => {
    if (depth > 3 || !existsSync(path)) return;
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile() && /\.jsonl?$/.test(entry.name) && statSync(full).mtimeMs >= since) {
        files++;
        for (const line of readFileSync(full, 'utf8').split('\n')) {
          let event; try { event = JSON.parse(line); } catch { continue; }
          const add = node => { if (!node || typeof node !== 'object') return;
            if (Number.isFinite(node.input_tokens)) input += node.input_tokens;
            if (Number.isFinite(node.output_tokens)) output += node.output_tokens;
            for (const child of Object.values(node)) add(child); };
          add(event);
        }
      }
    }
  };
  walk(root, 0);
  return { files, ...(input || output ? { input, output } : {}) };
}

function startOwned(command, args, { cwd, env, onSpawn }) {
  const child = spawn(command, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-4000); });
  child.on('error', error => { stderr += `\nspawn: ${error.message}`; });
  if (child.pid) { track({ start: child.pid }); onSpawn?.(child.pid); }
  const alive = () => { try { process.kill(-child.pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
  return { child, stderr: () => stderr, async stop(graceMs = 5000) {
    if (!child.pid) return true;
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      try { process.kill(-child.pid, signal); } catch {}
      for (const end = Date.now() + graceMs; alive() && Date.now() < end;) await new Promise(r => setTimeout(r, 50));
      if (!alive()) { track({ end: child.pid }); return true; }
    }
    return !alive();
  } };
}

// The abort listener goes away with each sleep: a 300 s task polls about 3,000 times.
const sleep = (ms, signal) => new Promise(done => {
  const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); done(); };
  const timer = setTimeout(finish, ms);
  signal?.addEventListener('abort', finish, { once: true });
});

// One bench task. The like-for-like interval runs from sending freefall_run_task to the first status poll that reads
// a terminal state (poll every 100 ms); brain start, client connection and teardown are outside it, as Cursor's arm
// keeps its setup outside. The arm's own interval is Freefall's own figure when its status reports one.
export async function runFreefall(prompt, { dir = armDir(), model = GLIDE_MODEL, taskApp, timeoutMs = 300000, signal, onSpawn,
  keyFile = KEY_FILE, emit, endpoint, refocus, connectMs = 30000, start = startOwned, now = Date.now, port, run = execFileSync } = {}) {
  const ready = freefallReady({ dir, keyFile, run });
  if (ready !== true) return { code: 1, reason: ready, out: undefined, groupClean: true, agentSeconds: null };
  const settings = readSettings(dir), { receipt, app } = verifyInstall(dir, { run });
  const plan = runPlan({ dir, app, receipt, settings, model, taskApp, prompt, port });
  const key = endpoint?.token ?? readKey(settings.keyFile ?? keyFile);
  const env = armEnv({ dir, model, key, extraEnv: settings.extraEnv });
  mkdirSync(env.HOME, { recursive: true, mode: 0o700 });
  const stamps = { spawnAt: now(), loadStart: loadavg(), loadCores: cpus().length };
  const owned = [], work = mkdtempSync(join(dir, 'work-'));
  const empty = name => { const cwd = join(work, name); mkdirSync(cwd, { mode: 0o700 }); return cwd; };
  // The MCP bridge chooses ~/.freefall/control-<port>.sock from FREEFALL_PORT.
  // Without it a nondefault serve port silently falls back to a local session.
  if (endpoint) env.FREEFALL_ANTHROPIC_BASE_URL = endpoint.url + '/v1';
  env.FREEFALL_PORT = String(plan.port);
  env.FREEFALL_RUNS_DIR = join(dir, 'runs');
  env.FREEFALL_MAX_SECONDS = String(timeoutMs / 1000);
  let mcp, submittedAt, endedAt, finalData, taskId, reason, timedOut = false, cancelled = false, stoppedTask = false;
  let capReached = false, observedTurns = 0;
  const cap = endpoint ? Math.min(5, settings.spendCapUsd) : settings.spendCapUsd;
  const checkCap = data => {
    const turns = findValue(data, ['turns', 'num_turns', 'turn_count'], Number.isFinite);
    if (Number.isFinite(turns)) observedTurns = Math.max(observedTurns, turns);
    const current = endpoint?.costUsd || estimateCost({ turns: observedTurns || UNREPORTED_TURNS, model }).usd;
    if (endpoint?.capped || spent(dir) + current >= cap) {
      capReached = true;
      throw Error('FREEFALL_CAP');
    }
  };
  const tools = {};
  try {
    port = plan.port;
    if (await portOpen(port)) throw Error(`FREEFALL_PORT_BUSY: something already listens on ${port}; record another port and its serve flag (setup --port, --serve-arg)`);
    // In the pinned DMG --no-confirm belongs to "run" only. The serve
    // interface accepts the equivalent setting through an explicit TOML.
    if (endpoint && refocus && plan.serve.includes('--no-confirm')) {
      const config = join(work, 'fixture.toml');
      writeFileSync(config, 'confirmations = false\n', { flag: 'wx', mode: 0o600 });
      plan.serve.splice(plan.serve.indexOf('--no-confirm'), 1, '--config', config);
    }
    const brain = start(plan.serve[0], plan.serve.slice(1), { cwd: empty('serve'), env, onSpawn }); owned.push(brain);
    for (const end = now() + connectMs; !(await portOpen(port));) {
      signal?.throwIfAborted();
      if (now() > end || brain.child.exitCode !== null) throw Error(`FREEFALL_BRAIN_START: ${brain.stderr().slice(-300)}`);
      await sleep(200, signal);
    }
    const client = start(plan.client[0], plan.client.slice(1), { cwd: empty('client'), env: armEnv({ dir, model, extraEnv: settings.extraEnv, withKey: false }) });
    owned.push(client);
    const bridgeEnv = { ...env };
    delete bridgeEnv.ANTHROPIC_API_KEY;
    const server = start(plan.mcp[0], plan.mcp.slice(1), { cwd: empty('mcp'), env: bridgeEnv }); owned.push(server);
    mcp = mcpClient(server.child);
    await mcp.initialize();
    for (const tool of (await mcp.request('tools/list', {})).tools ?? []) tools[tool.name] = tool;
    for (const name of ['freefall_run_task', 'freefall_task_status', 'freefall_stop', 'freefall_set_mode', 'freefall_observe'])
      if (!tools[name]) throw Error(`FREEFALL_TOOL_MISSING: ${name}`);
    // Connected when observe returns a frame (an image block or a frame field).
    for (const end = now() + connectMs;;) {
      signal?.throwIfAborted();
      const result = await mcp.call('freefall_observe', {});
      let data; try { data = toolData(result); } catch { data = {}; } // not connected yet
      if (!result.isError && ((result.content ?? []).some(part => part.type === 'image') ||
          findValue(data, ['frame', 'image', 'jpeg'], v => v !== undefined && v !== null && v !== ''))) break;
      if (now() > end) throw Error('FREEFALL_CLIENT_NOT_CONNECTED: no frame within 30 s (Screen Recording granted?)');
      await sleep(250, signal);
    }
    toolData(await mcp.call('freefall_set_mode', argsFor(tools.freefall_set_mode, { mode: 'background' }, { require: ['mode'] })));
    signal?.throwIfAborted();
    checkCap();
    const input = argsFor(tools.freefall_run_task, plan.runTask, { require: ['text', 'mode'] });
    await refocus?.();
    signal?.throwIfAborted();
    submittedAt = now();
    const started = toolData(await mcp.call('freefall_run_task', input));
    taskId = findValue(started, ['task_id', 'taskId', 'id']);
    if (taskId === undefined) throw Error('FREEFALL_NO_TASK_ID');
    // Record the real MCP acknowledgement, without echoing prompt URLs as evidence of navigation.
    emit?.({ type: 'item.completed', item: { type: 'mcp_tool_call', tool: 'freefall_run_task',
      status: 'completed', result: { task_id: taskId } } });
    while (!endedAt) {
      if (signal?.aborted) { cancelled = true; break; }
      if (now() - submittedAt >= timeoutMs) { timedOut = true; break; }
      const data = toolData(await mcp.call('freefall_task_status', taskIdArgs(tools.freefall_task_status, taskId)));
      checkCap(data);
      if (terminalStatus(findValue(data, ['status', 'state']))) { endedAt = now(); finalData = data; break; }
      await sleep(POLL_MS, signal);
    }
  } catch (error) { reason = error.message; if (signal?.aborted) cancelled = true; }
  finally {
    if (mcp && taskId !== undefined && !endedAt) {
      try { toolData(await mcp.call('freefall_stop', {})); stoppedTask = true; } catch {}
    }
    mcp?.close();
  }
  stamps.exitAt = now(); stamps.loadEnd = loadavg();
  let groupClean = true;
  for (const proc of owned.reverse()) groupClean = await proc.stop() && groupClean;
  if (groupClean) rmSync(work, { recursive: true, force: true });
  stamps.groupGoneAt = now();
  const status = finalData ? String(finalData.outcome ?? findValue(finalData, ['status', 'state'])) : null;
  const turns = finalData ? findValue(finalData, ['turns', 'num_turns', 'turn_count'], Number.isFinite) : undefined;
  const runs = usageFromRuns(dir, stamps.spawnAt);
  const measured = runs.input !== undefined ? { input: runs.input, output: runs.output } : undefined;
  // A run whose status gives no turn count is priced as a long one (15 turns), so the cap errs on the safe side.
  const pricedTurns = submittedAt === undefined ? 0 : turns ?? Math.max(observedTurns, UNREPORTED_TURNS);
  const providerFault = endpoint?.providerFault;
  const usd = endpoint?.costUsd || (measured ? measuredCost(measured, model)
    : providerFault ? 0 : estimateCost({ turns: pricedTurns, model })?.usd ?? null);
  const spentUsd = supervised && endpoint ? spent(dir) + usd : addArmSpend(dir, usd);
  if (!reason && timedOut) reason = `Freefall run timeout: no terminal status in ${timeoutMs / 1000} s`;
  if (!reason && cancelled) reason = 'run interrupted';
  if (!reason && status && !SUCCESS.test(status)) reason = `Freefall task ended ${status}: ${String(findValue(finalData, ['summary', 'reason', 'error', 'message']) ?? '').slice(0, 200)}`;
  return {
    code: !providerFault && endedAt && status && SUCCESS.test(status) ? 0 : 1, harnessFault: providerFault, reason: providerFault ?? reason, groupClean, timedOut, cancelled, stamps,
    stderr: owned.map(proc => proc.stderr()).join('\n').slice(-2000),
    out: { result: String(findValue(finalData, ['summary', 'result', 'answer', 'message']) ?? finalData?.notes?.at(-1) ?? ''), num_turns: turns,
      ...(measured && { usage: { input_tokens: measured.input, output_tokens: measured.output } }),
      modelUsage: measured ? { [model]: { inputTokens: measured.input, outputTokens: measured.output } } : {} },
    agentSeconds: endedAt ? Math.round((endedAt - submittedAt) / 100) / 10 : null,
    agentTiming: { start: 'freefall_run_task sent', end: 'first terminal task status', pollMs: POLL_MS, startupIncluded: false },
    ownInterval: finalData ? ownInterval(finalData) : { seconds: null, source: 'no terminal status' },
    armSeconds: Math.round((stamps.groupGoneAt - stamps.spawnAt) / 100) / 10,
    freefall: { version: receipt.version, client: settings.client, mode: 'background', provider: plan.runTask.provider, decider: plan.runTask.decider,
      targetApp: plan.target, targetReason: plan.targetReason, caps: plan.caps, extraEnv: Object.keys(settings.extraEnv ?? {}),
      status, stoppedTask, submitted: submittedAt !== undefined, capReached: capReached || endpoint?.capped || spentUsd >= cap,
      costUsd: usd, costSource: endpoint?.costUsd ? 'stream' : measured ? 'tokens in its run log' : providerFault ? 'no-reported-usage' : turns === undefined && submittedAt !== undefined ? `estimate, turns not reported (priced as ${pricedTurns})` : 'estimate from turns', runLogs: runs.files,
      spentUsd, spendCapUsd: settings.spendCapUsd },
  };
}

// The run row a dry pass shows for this arm.
export function freefallDryPlan({ dir = armDir(), model = GLIDE_MODEL } = {}) {
  const install = verifyInstall(dir);
  const settings = (() => { try { return readSettings(dir); } catch { return undefined; } })();
  const receipt = install.receipt ?? { cli: '<freefall>', client: '<freefall-client>' };
  const plan = runPlan({ dir, receipt, settings, model, taskApp: '<task app>', prompt: '<fixture task prompt naming <task app>>' });
  return { runner: 'runFreefall', model, installed: install.ok, problems: install.problems, serve: plan.serve, client: plan.client, mcp: plan.mcp,
    runTask: { ...plan.runTask, text: '<fixture task prompt>' }, caps: plan.caps, env: Object.keys(armEnv({ dir, model, extraEnv: settings?.extraEnv, withKey: false })).concat('ANTHROPIC_API_KEY') };
}

export const paths = { RECEIPT, SETTINGS, SPEND };
export const resolveDir = value => resolve(value ?? armDir());
