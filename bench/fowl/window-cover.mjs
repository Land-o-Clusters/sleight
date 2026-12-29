// Which windows cover the benchmark browser's window when a task starts (window-cover.swift). The engine's background drags
// miss in a covered window, so before each task the round moves its own browser window to the place on any display that the
// fewest other windows overlap (`place`), and records what still covers it beside the task's outcome. The race's own
// Terminal windows and the owner's windows covered Safari on 2026-10-18. Neither step ever fails a round: an error is recorded.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { swiftModuleCache } from '../swift-cache.mjs';
import { countedCover } from './real-gate-grade.mjs';

const execFileAsync = promisify(execFile);
let built = null;

export async function compileWindowCover({ home = homedir(), cacheDir = join(home, 'Library', 'Caches', 'sleight-bench', 'window-cover'),
  run = execFileAsync } = {}) {
  const source = fileURLToPath(new URL('./window-cover.swift', import.meta.url));
  const { stdout: version } = await run('/usr/bin/xcrun', ['swiftc', '--version'], { timeout: 10000, encoding: 'utf8' });
  const hash = createHash('sha256').update(readFileSync(source)).update('\0').update(version).digest('hex').slice(0, 16);
  mkdirSync(cacheDir, { recursive: true });
  const binary = join(cacheDir, `window-cover-${hash}`);
  if (!existsSync(binary)) {
    const bank = mkdtempSync(join(cacheDir, 'window-cover-build-')), output = join(bank, 'helper');
    try {
      await run('/usr/bin/xcrun', ['swiftc', '-module-cache-path', swiftModuleCache(home), source, '-o', output], { timeout: 120000 });
      renameSync(output, binary);
    } finally { rmSync(bank, { recursive: true, force: true }); }
  }
  return binary;
}

const helper = () => (built ??= compileWindowCover());
// Both the selected build and the sweep preload can import this module.
const privateTitle = Symbol.for('sleight.bench.cover-title');
export const coverTitle = window => window?.[privateTitle];
function retainTitle(window, title) {
  if (typeof title === 'string' && title.trim()) Object.defineProperty(window, privateTitle, { value: title });
  return window;
}

// { frame, covering: [{ owner, bundle?, layer, fraction, processStartedAtMs? }] }, front to back, plus placement evidence with place.
// or { error }. bestOverlap is the other windows' area over the best spot found, as a share of the window (stacked windows add).
export async function windowCover(pid, { place = false, audit = false, privateTitles = false, windowId, binary = helper,
  run = async (binary, args) => (await execFileAsync(binary, args, { timeout: 5000, encoding: 'utf8' })).stdout } = {}) {
  try {
    if (!Number.isSafeInteger(pid) || pid <= 0) return { error: 'no-pid' };
    if (windowId !== undefined && (!Number.isSafeInteger(windowId) || windowId <= 0 || windowId > 0xffffffff || place))
      return { error: 'invalid-window' };
    const args = [String(pid), ...(place ? ['place'] : audit ? ['audit'] : []), ...(privateTitles ? ['titles'] : []),
      ...(windowId === undefined ? [] : [`window=${windowId}`])];
    const reply = JSON.parse(await run(await binary(), args));
    if (!reply.ok) return { error: reply.error };
    const reading = ({ frame, covering }) => ({ frame, covering: covering.map(({ title, ...window }) =>
      retainTitle(window, privateTitles ? title : undefined)) });
    return { ...reading(reply), ...(reply.window && { window: reply.window }), ...(place ? { moved: reply.moved === true, ...(reply.from ? { from: reading(reply.from) } : {}),
      ...(Number.isFinite(reply.screens) ? { screens: reply.screens, bestOverlap: reply.bestOverlap } : {}) } : {}) };
  } catch (error) { return { error: error.code === 'ETIMEDOUT' || error.killed ? 'timeout' : String(error.message).slice(0, 200) }; }
}

// The windows that covered the browser's window at any reading: each app once, with the largest share it covered. `covering`
// counts normal windows of other apps only (real-gate-grade.mjs countedCover); `seen` keeps every owner and layer read, with
// `counted: false` for the engine's and agents' overlays and system UI, so new overlay owners show up in the first watched runs.
export function summarizeCover(readings) {
  const share = new Map(), seen = new Map();
  let errors = 0;
  for (const reading of readings) {
    if (!reading || reading.error) { errors++; continue; }
    const counted = new Set(countedCover(reading.covering));
    for (const window of reading.covering ?? []) {
      const { owner, bundle, layer = null, fraction, processStartedAtMs } = window;
      const key = JSON.stringify([owner, bundle, layer]), was = seen.get(key);
      if (!was || fraction > was.fraction) seen.set(key, retainTitle({ owner, ...(bundle ? { bundle } : {}), layer, fraction,
        counted: counted.has(window), ...(Number.isFinite(processStartedAtMs) ? { processStartedAtMs } : {}) }, coverTitle(window)));
      if (counted.has(window)) share.set(window.owner, Math.max(share.get(window.owner) ?? 0, window.fraction));
    }
  }
  return { ...(readings.at(-1)?.window && { lastWindow: readings.at(-1).window }),
    readings: readings.length, errors, covering: [...share].map(([owner, fraction]) => ({ owner, fraction })), seen: [...seen.values()] };
}

// Reads the cover every `every` ms while the agent runs and once more at stop, one read at a time. A window can come over the
// browser's after the task starts: the Claude app's did in Firefox codex-sleight-sol b16-r2 (form-settings-helium, 2026-10-19),
// where the start reading was clean. It only reads the window list: nothing is moved, raised or activated.
export function watchCover(pid, { every = 5000, read = windowCover, auditAtStop = read === windowCover } = {}) {
  const readings = [];
  let chain = Promise.resolve(), busy = false;
  const take = (audit = false) => {
    if (busy) return chain;
    busy = true;
    chain = chain.then(async () => { readings.push(await (audit && auditAtStop ? read(pid, { audit }) : read(pid))); })
      .catch(error => { readings.push({ error: String(error.message) }); })
      .finally(() => { busy = false; });
    return chain;
  };
  const timer = setInterval(take, every);
  timer.unref?.();
  return { async stop() { clearInterval(timer); await chain; await take(true); return summarizeCover(readings); } };
}
