// Observation and runtime routing inside the benchmark harness only. Product sources stay unchanged.
import { registerHooks } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { transform as observeTransform } from '../v150/instrument.mjs';

export { coverFacts } from './cover.mjs';
const self = import.meta.url;
export function routePlan(plan, config) {
  const install = env => {
    delete env.SLEIGHT_RUNTIME;
    if (config.runtimeEnv !== null) env.SLEIGHT_RUNTIME = config.runtimeEnv;
    Object.assign(env, { SLEIGHT_TRACE: config.trace, SLEIGHT_HAND: '0', SLEIGHT_REMOTE_APPROVALS: '0' });
  };
  plan.env ??= {}; install(plan.env);
  for (const [name, server] of Object.entries(plan.mcpServers ?? plan.mcpConfig?.mcpServers ?? {})) {
    if (!name.includes('sleight')) continue;
    server.env ??= {}; install(server.env);
  }
  return plan;
}
export function transform(file, source, configFile) {
  const slotURL = new URL('./slot.mjs', import.meta.url).href;
  const slotHeader = `import { fromConfig as __slotConfig, wrapNative as __wrapSlot, browserStopFields as __browserStops } from ${JSON.stringify(slotURL)};\nconst __slot = __slotConfig(${JSON.stringify(configFile)});\n`;
  const change = (before, after) => {
    if (source.split(before).length !== 2) throw Error('Slot phase boundary changed: ' + before);
    source = source.replace(before, after);
  };
  if (file === 'bench/real-permission.mjs') {
    change('export async function observePermission(', 'async function __originalObservePermission(');
    return `import { readFileSync as __readSlotConfig } from 'node:fs';\n` + source +
      `\nconst __engineSlot = JSON.parse(__readSlotConfig(${JSON.stringify(configFile)}, 'utf8')).engineSlot;\n` +
      `export const observePermission = options => __originalObservePermission({ ...options, engineSlot: __engineSlot });\n`;
  }
  if (file === 'bench/live-lock.mjs') {
    if (source.includes('export function inspectLiveLock(')) return source;
    change('export async function acquireLiveLock(', 'async function __originalLock(');
    return `import { receiptLock } from ${JSON.stringify(new URL('./locks.mjs', import.meta.url).href)};\n` + source +
      `\nexport async function acquireLiveLock(path = '/tmp/sleight-live.lock', options) {\n const release = await __originalLock(path, options); return receiptLock(path, release);\n}\n`;
  }
  if (file === 'bench/run.mjs') {
    source = observeTransform(file, source, configFile);
    change('if (evidenceDir) mkdirSync(evidenceDir, { recursive: true, mode: 0o700 });',
      "if (evidenceDir) { mkdirSync(evidenceDir, { recursive: true, mode: 0o700 }); ctx.slotTranscript = join(evidenceDir, 'transcript.jsonl'); }");
    return source;
  }
  if (file === 'bench/real-run.mjs') {
    change('export async function executeRealTask(', 'async function __originalRealTask(');
    change('} finally {\n    try {', "} finally {\n    if (typeof result.taskPassed === 'boolean') __slot?.graded(result, ctx.slotTranscript);\n    __slot?.start('cleanup');\n    try {");
    return slotHeader + source + `\nexport async function executeRealTask(task, ctx, options = {}) {\n  const wrapped = __wrapSlot(task, ctx, options, __slot);\n  const result = await __originalRealTask(wrapped.task, ctx, wrapped.options);\n  __slot?.launched(result.fixtureDiagnostics); __slot?.finish(result); return result;\n}\n`;
  }
  if (file === 'bench/fowl/real-gate.mjs') {
    source = observeTransform(file, source, configFile);
    change('const rows = [];', "const rows = []; __slot?.start('setup');");
    change('browser = await (runtime.launchBrowser || launchRealBrowser)', 'const __browserLaunchAt = Date.now();\n    browser = await (runtime.launchBrowser || launchRealBrowser)');
    change('const identity = () =>', '__slot?.browser(browser, __browserLaunchAt);\n    const identity = () =>');
    change('const start = await (runtime.resetBrowser || resetRealBrowser)', 'const __browserResetAt = Date.now();\n        const start = await (runtime.resetBrowser || resetRealBrowser)');
    change('          coverWaits,\n          log:', '          coverWaits,\n          onWait: ms => __slot?.coverWait(ms),\n          log:');
    change('const startKeys = new Set(Object.keys(start));', '__slot?.browser(browser, ["chrome", "helium"].includes(browser.browser) || browser.browser === "safari" && browser.launches?.length === 1 ? __browserLaunchAt : __browserResetAt);\n        const startKeys = new Set(Object.keys(start));');
    const legacyLock = !source.includes('await acquireLiveLock(lockPath,');
    if (legacyLock) {
      change('mkdirSync(lockPath); locked = true;', "mkdirSync(lockPath); locked = true; const releaseSlotLock = __receiptLock(lockPath, () => {}); __slotLockRelease = releaseSlotLock;");
      change('let locked = false, stopCode;', 'let locked = false, stopCode, __slotLockRelease;');
      change('if (locked && cleanupProven) rmdirSync(lockPath);', 'if (locked && cleanupProven) { await __slotLockRelease?.(); rmdirSync(lockPath); }');
    }
    change('await readCover(browser.pid, { place: true });', 'await __checkSlotAlert(controller.signal);\n        await readCover(browser.pid, { place: true });');
    change('const run = await (runtime.runAgent || runGateAgent)', "__slot?.start('agent');\n        const run = await (runtime.runAgent || runGateAgent)");
    change('const cover = await readCover(browser.pid, {});',
      'const cover = await readCover(browser.pid, { privateTitles: !!__slot });\n        __slot?.sampleCover(cover);');
    change('?.(browser.pid) ?? null;', `?.(browser.pid, __slot ? { auditAtStop: true, read: async (pid, options) => {
          if (__engineSlot?.side === 'E') {
            try { await __checkSlotAlert(controller.signal); }
            catch (error) { controller.abort(error); throw error; }
          }
          return readCover(pid, { audit: !!options?.audit, privateTitles: true });
        } } : undefined) ?? null;`);
    // Older gates take inventory first or have no checkout probe. Neither read is agent time.
    const draft = 'const checkoutState = readCheckout', inventory = 'const snapshot = await';
    const firstRead = source.includes(draft) && source.indexOf(draft) < source.indexOf(inventory) ? draft : inventory;
    change(firstRead, "if (__engineSlot?.side === 'E') controller.signal.throwIfAborted();\n        __slot?.start('grade');\n        " + firstRead);
    change('rows.push(savedRow);', `rows.push(savedRow);
        __slot?.sampleCover(cover, coverRun);
        __slot?.graded({ passed: savedRow.outcome.ok, seconds: savedRow.wallMs / 1000, groupClean: savedRow.run.groupClean,
          timedRange: { started: run.started, finished: run.finished }, postRun: savedRow.postRun,
          legacyPassed: savedRow.outcome.legacyPassed, missingFields: savedRow.outcome.missingFields,
          ...__browserStops(savedRow), turns: run.turns ?? run.result?.num_turns, toolCalls: run.toolCalls }, join(arm.dir, 'events.jsonl'));`);
    change('try { await allow?.stop(); }', "__slot?.start('cleanup');\n    try { await allow?.stop(); }");
    const header = slotHeader +
      `import { readFileSync as __readSlotConfig } from 'node:fs';\n` +
      `const __engineSlot = JSON.parse(__readSlotConfig(${JSON.stringify(configFile)}, 'utf8')).engineSlot;\n` +
      `async function __checkSlotAlert(signal) {\n` +
      `  if (__engineSlot?.side !== 'E') return;\n` +
      `  const { observePermission } = await import('../real-permission.mjs');\n` +
      `  const check = () => signal.throwIfAborted();\n` +
      `  if (await observePermission({ engineSlot: __engineSlot, check, stopOnLiveHold: true })) throw Error('PERMISSION_PROMPT');\n}\n` +
      (legacyLock ? `import { receiptLock as __receiptLock } from ${JSON.stringify(new URL('./locks.mjs', import.meta.url).href)};\n` : '');
    return source.startsWith('#!') ? source.replace('\n', '\n' + header) : header + source;
  }
  if (file !== 'bench/fowl/real-gate-setup.mjs') return observeTransform(file, source, configFile);
  const boundary = 'export function realAgentSetup({';
  if (source.split(boundary).length !== 2) throw Error('Runtime routing boundary changed');
  const header = `import { routePlan as __releaseRoute } from ${JSON.stringify(self)};\n` +
    `import { readFileSync as __releaseRead } from 'node:fs';\n` +
    `const __releaseConfig = JSON.parse(__releaseRead(${JSON.stringify(configFile)}, 'utf8'));\n`;
  return header + source.replace(boundary, 'function releaseOriginalSetup({') +
    '\nexport function realAgentSetup(options) { return __releaseRoute(releaseOriginalSetup(options), __releaseConfig); }\n';
}
const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
export function browserWrapper(source, root, config) {
  for (const [before, after] of [
    ['REPO=$(cd "$(dirname "$0")/../.." && pwd)', `REPO=${quote(root)}`],
    ['node tools/rounds.mjs "$@" --model "$MODEL" &',
      `SLEIGHT_RELEASE_CONFIG=${quote(config)} node --import ${quote(fileURLToPath(import.meta.url))} tools/rounds.mjs "$@" --model "$MODEL" &`],
  ]) {
    if (source.split(before).length !== 2) throw Error('Browser wrapper boundary changed');
    source = source.replace(before, after);
  }
  return source;
}
if (process.env.SLEIGHT_RELEASE_CONFIG) {
  const configFile = process.env.SLEIGHT_RELEASE_CONFIG;
  delete process.env.SLEIGHT_RELEASE_CONFIG;
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  const root = resolve(config.root), prefix = new URL('file://' + root + '/').href;
  registerHooks({ load(url, context, next) {
    const file = url.startsWith(prefix) ? fileURLToPath(url).slice(root.length + 1) : '';
    if (!Object.hasOwn(config.harnessHashes, file)) return next(url, context);
    const loaded = next(url, context), source = String(loaded.source);
    if (createHash('sha256').update(source).digest('hex') !== config.harnessHashes[file]) throw Error(`Harness changed: ${file}`);
    return { ...loaded, source: transform(file, source, configFile) };
  } });
}
