// Terminal only, under the timing slot. Replay gint25-run2 cells 6, 15 and 22.
// Only the local fixture URL and the displayed Confirm arrival number vary.
import { randomBytes } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { loadavg, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { benchmarkApprovalStorage } from '../../arm-approvals.mjs';
import { acquireLiveLock } from '../../live-lock.mjs';
import { ccHeldOutTasks } from '../../world/cc-held-out.mjs';
import { browserCoverSample } from '../../fowl/group-cover.mjs';
import { beginWindowControl } from '../../pass-hygiene.mjs';
import { MAX_LOAD, ownsWindow } from './driver-probe.mjs';
import { connect, faultCode } from './driver-probe-live.mjs';
import { safariStartPage } from '../../../plugins/sleight/lib/repl/safari-tab-transition.mjs';

const bundle = 'com.apple.Safari';
const task = ccHeldOutTasks().find(row => row.id === 'cc-new-tab-safari');
const stopped = row => row.answer?.personTookOver || row.answer?.personPaused || row.error?.personTookOver ||
  ['PERSON_TOOK_OVER', 'PERSON_PAUSED', 'USER_STOPPED'].includes(row.error?.code);

export async function tabEvidence(ctx, observed) {
  // Use one independent AX inventory both for the bank's title/URL grader
  // and the stricter exact count. Safari normalizes its scheme-less URLs.
  const endEvidence = await task.observeEnd({ ...ctx, browser: { observe: () => observed } });
  const retained = endEvidence.departure === true && endEvidence.arrival === true &&
    Object.keys(observed.tabs).length === 2;
  const grade = task.check({ ...ctx, endEvidence });
  return { retained, grade, arrivalView: ctx.cc.views.includes('arrival'),
    startMarker: ctx.cc.tabs.some(t => t.page === 'start'),
    arrivalMarker: ctx.cc.tabs.some(t => t.page === 'arrival'),
    confirmed: ctx.cc.posted !== undefined };
}

// The fixture grade establishes arrival. Separately prove which input path produced it.
export function taggedTabInputs(inputs, chordToTypeMs) {
  if (inputs.length !== 4 || !Number.isFinite(chordToTypeMs) || chordToTypeMs < 0 || chordToTypeMs >= 1000) return false;
  const [chord, write, submit, confirm] = inputs;
  return chord.method === 'pressKey' && chord.tagged === true && chord.currentMap === true && chord.keys === 1 &&
    write.method === 'typeText' && submit.method === 'pressKey' && confirm.method === 'click' &&
    [write, submit].every(row => row.tagged === false && row.currentMap === false) &&
    inputs.every(row => !row.focusChanged && !row.error && ['sent-verified', 'sent-unverified'].includes(row.delivery));
}

// getState lists CG windows. It never reports AXMinimized, and the CG title may be empty.
// Verify the one visible candidate with AX before admitting any input. Keep page text out of stderr.
export async function waitForTabWindow(ctx, relay, check, { now = () => performance.now(), wait = sleep } = {}) {
  const samples = [];
  let deadline;
  const flag = value => typeof value === 'boolean' ? value : null;
  const flags = w => ({ bundleMatches: w.bundleId === bundle, onScreen: flag(w.onScreen), minimized: flag(w.minimized),
    titleMatches: typeof w.title === 'string' && w.title.endsWith('Held-out new-tab ' + ctx.nonce) });
  while (deadline === undefined || now() < deadline) {
    check();
    const owned = (await relay.state()).windows.filter(w => w.pid === ctx.browser.pid);
    // The first inventory also starts the lazy helper. Budget the wait from that inventory.
    deadline ??= now() + 3000;
    const sample = { windows: owned.map(flags) };
    samples.push(sample);
    const candidates = owned.filter(w => w.bundleId === bundle && w.onScreen === true && w.minimized !== true);
    if (candidates.length === 1 && now() < deadline) {
      const [candidate] = candidates;
      try {
        const window = await relay.identity(candidate);
        sample.identity = { ...flags(window), matches: ownsWindow(candidate, window) };
        if (sample.identity.matches && window.onScreen === true && window.minimized === false &&
            sample.identity.titleMatches && now() < deadline) {
          check();
          return window;
        }
      } catch (error) {
        if (stopped({ error }) || !['IDENTITY_CHANGED', 'IDENTITY_UNVERIFIED'].includes(error.code)) throw error;
        sample.identityError = error.code;
      }
    }
    if (now() + 100 >= deadline) break;
    await wait(100);
  }
  const code = 'TAB_PROBE_WINDOW_UNPROVED';
  throw Object.assign(Error(code), { refusal: { code, samples } });
}

export async function attempt(ctx, snapshot, check, storage, connectRelay = connect, tabTrace = false) {
  const { browser, url } = ctx;
  const destination = url + 'arrival';
  let bound, sent = 0, code, cell = 0;
  const expected = [['pressKey', ['cmd+t', 'super+t']], ['typeText', [destination]], ['pressKey', ['Return']]];
  const relay = await connectRelay({ check, storage, tabTrace, admitInput(params, method) {
    const next = expected[sent];
    if (!bound || params.windowId !== bound.windowId || params.processStart !== bound.processStart ||
        cell !== (sent === 3 ? 3 : 2) || params.args?.length !== 1 || next?.[0] !== method ||
        !next[1].includes(params.args[0])) throw Error('TAB_PROBE_INPUT_LIMIT');
    sent++;
  } });
  const samples = [], inputs = [];
  let chordToTypeMs, chordEnd;
  const js = async source => {
    cell++;
    const { result, wire, ms, diagnostics = [] } = await relay.tool('js', { code: source, timeout_ms: 30000 }, tabTrace);
    samples.push(ms);
    for (const { method, params, answer, error, at, ms } of wire) {
      if (!['pressKey', 'typeText', 'click'].includes(method)) continue;
      if (!inputs.length && method === 'pressKey') chordEnd = at + ms;
      if (method === 'typeText' && chordEnd !== undefined) chordToTypeMs = at - chordEnd;
      const currentMap = Number.isSafeInteger(params.keyboardReadId) && params.keyboardReadId > 0 &&
        Number.isSafeInteger(params.readId) && params.readId >= params.keyboardReadId
        ? params.readId === params.keyboardReadId : null;
      inputs.push({ method, ms, currentMap, tagged: !!params.openLocation,
        ...(tabTrace ? { startPage: answer?.text === undefined ? null : safariStartPage(answer),
          characters: answer?.charactersDelivered ?? error?.charactersDelivered ?? null,
          posted: answer?.charactersPosted ?? error?.charactersPosted ?? null,
          expected: method === 'typeText' ? destination.length : undefined,
          focusChangedOnError: error?.focusChanged, focusRestored: error?.focusRestored } : {}),
        delivery: answer?.delivery ?? error?.delivery, keys: answer?.keysDelivered, focusChanged: answer?.focusChanged,
        error: error?.code, site: error?.site ?? error?.refusalSite, step: error?.internalStep ?? error?.step,
        phases: answer?.keySendPhases ?? error?.keySendPhases });
    }
    if (wire.some(stopped)) throw Error('TAB_PROBE_PERSON_STOPPED');
    if (result.isError) {
      // A parent Stop may have no driver wire. Preserve only the bounded
      // diagnostics and end the entire run, including later fixture launches.
      const census = wire.find(row => row.params?.openEnvelope?.phase === 'publish')?.answer;
      const read = wire.findLast(row => row.method === 'getAXState')?.answer;
      throw Object.assign(Error('TAB_PROBE_REFUSED'), { refusal: { code: faultCode(result), samples, inputs,
        ...(tabTrace ? { chordToTypeMs, admissionStartPage: read ? safariStartPage(read) : null,
          censusClear: census?.modal === null && census?.windows === 1, diagnostics } : {}) } });
    }
    return result.content.map(item => item.text ?? '').join('\n');
  };
  try {
    bound = await waitForTabWindow(ctx, relay, check);
    const clear = async () => browserCoverSample(await snapshot(), browser.pid, bound.windowId).occlusion === 'uncovered';
    if (!await clear()) throw Error('TAB_PROBE_SCREEN_NOT_CLEAR');
    await relay.prompt(task.prompt(ctx));
    const first = await js('let app = await cua.getApp(' + JSON.stringify({ windowId: bound.windowId }) +
      ', {launch: false});\napp');
    if (!first.includes(destination)) code ??= 'DEPARTURE_NOT_VISIBLE';
    if (!code) {
      const second = await js('await app.pressKey("cmd+t");\nawait app.typeText("' + destination +
        '");\nawait app.pressKey("Return");\nawait app.getAXState();');
      const rows = [...second.matchAll(/(?:^|\s)(\d+) button [^\r\n]*?Confirm arrival/gm)];
      if (rows.length !== 1 || !ctx.cc.tabs.some(t => t.page === 'arrival')) code ??= 'ARRIVAL_NOT_VISIBLE';
      if (!code) {
        const number = Number(rows[0][1]);
        expected.push(['click', [number]]);
        await js('await app.click(' + number + ');\nawait app.getAXState();');
      }
    }
    const evidence = await tabEvidence(ctx, await browser.observe());
    const busyMs = samples.reduce((total, value) => total + value, 0);
    const tagged = taggedTabInputs(inputs, chordToTypeMs);
    const valid = !code && sent === 4 && tagged && evidence.grade === true && evidence.retained && await clear();
    return { valid, tagged, code, samples, busyMs, chordToTypeMs, inputs, ...evidence };
  } finally { await relay.close(); }
}

async function run(marker, trace) {
  const stat = path => lstatSync(path, { throwIfNoEntry: false });
  const check = () => {
    if (process.platform !== 'darwin' || !isAbsolute(marker) || basename(marker) !== 'owner-away' || !stat(marker)?.isFile())
      throw Error('CANARY_OWNER_AWAY_REQUIRED');
    if (stat('/private/tmp/sleight-hold') || stat(join(dirname(marker), 'live-queue.running'))) throw Error('LIVE_QUEUE_OR_HOLD_ACTIVE');
  };
  check();
  const root = await mkdtemp(join(await realpath(tmpdir()), 'sleight-tab-'));
  let release;
  try {
    release = await acquireLiveLock();
    const { snapshot } = await beginWindowControl({ includeFloating: true, geometryOnly: true });
    const approvals = join(root, 'preapproved.json');
    await writeFile(approvals, JSON.stringify({ version: 1, apps: [{ app: bundle, riskLevel: 'low' }] }), { flag: 'wx', mode: 0o600 });
    const storage = benchmarkApprovalStorage(approvals);
    let proved = 0;
    for (let round = 1; round <= 5; round++) {
      check();
      const load = loadavg()[0];
      if (!(load < MAX_LOAD)) throw Error('LOAD_NOT_QUIET');
      const ctx = { ownerAway: true, glide: true, realProfile: 'fresh', nonce: randomBytes(4).toString('hex') };
      try {
        await task.setup(ctx);
        const row = await attempt(ctx, snapshot, check, storage, connect, trace);
        console.log(JSON.stringify({ round, load, ...row }));
        if (row.valid && row.busyMs <= 2650) proved++;
      } finally {
        try {
          if (ctx.pendingAcquisitions?.size) throw Error('TAB_PROBE_ACQUISITION_UNPROVED');
          await task.cleanup(ctx);
        } catch (error) {
          await release.keep('Safari tab probe cleanup unproved');
          release = undefined;
          throw error;
        } finally {
          try { await ctx.disposeResources?.(); } finally { await ctx.closeServer?.(); }
        }
      }
    }
    return proved === 5 ? 0 : 3;
  } finally {
    try { await release?.(); } finally { await rm(root, { recursive: true, force: true }); }
  }
}

if (import.meta.main) process.exitCode = await run(process.argv[2] ?? '', process.argv[3] === '--trace-open').catch(error => {
  console.error(error.refusal ? JSON.stringify(error.refusal) : error.code ?? error.message);
  return 1;
});
