import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { loadavg, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { compileSwiftHelper } from '../../swift-cache.mjs';
import { runOwned } from '../../preapproved-process.mjs';
import { addressField, blocking, boundWebArea, loading, parseTree, valueOf, webArea } from '../../../plugins/sleight/lib/repl/intent-verbs.mjs';
import { acquireLiveLock } from '../../live-lock.mjs';
import { benchmarkApprovalStorage } from '../../arm-approvals.mjs';
import { checkBrowserOwner, launchRealBrowser, realBrowserPlan } from '../../fowl/real-browser.mjs';
import { browserCoverSample } from '../../fowl/group-cover.mjs';
import { beginWindowControl } from '../../pass-hygiene.mjs';
import { MAX_LOAD } from './driver-probe.mjs';
import { connect, faultCode, notDoneCode, openFromVerbLine, verbLines } from './driver-probe-live.mjs';
import { decodeRefusalSite } from '../../../plugins/sleight/lib/mac-driver/refusal-site-ids.mjs';

const bundle = 'org.mozilla.firefox';
const target = 'about:blank';
const expected = [['pressKey', 'super+t'], ['typeText', target], ['pressKey', 'Return']];

// Operation-capable drivers replace the successful verb line with a parent decision.
// Only inspect whole result items, never JSON embedded in page or console text.
function openDecisions(result) {
  return (result.content ?? []).flatMap(item => {
    if (item.type !== 'text' || !item.text.startsWith('{')) return [];
    try {
      const row = JSON.parse(item.text);
      return row.v === 1 && row.op === 'open' ? [row] : [];
    } catch { return []; }
  });
}

// A successful key delivery alone cannot distinguish the requested page from a search landing.
export function firefoxOpenOutcome(result, wire = []) {
  // Grade the verb's last full read before publish, under the renderer hold.
  const { submit, reads } = openRequests(wire);
  const last = reads?.at(-1), bound = wire[submit]?.params, observed = last?.answer?.window;
  const matched = last?.params?.read === 'full' && !last.error && typeof last.answer?.text === 'string' &&
    last.answer.truncated === false && observed?.bundleId === bundle && typeof bound.windowId === 'string' &&
    typeof bound.processStart === 'string' && observed.windowId === bound.windowId && observed.processStart === bound.processStart;
  const pages = text => text?.match(/^\t*\d+ web area\b/gm)?.length ?? 0;
  const decisions = openDecisions(result), [decision] = decisions, state = decision?.state;
  const verified = matched && !result.isError && decisions.length === 1 &&
    !verbLines(result).some(line => line.startsWith('open -> ')) &&
    decision.status === 'done' && decision.code === null && decision.needRead === false &&
    decision.steps?.length === 1 && decision.steps[0]?.[2] === 'verified' &&
    state?.window === observed.windowId && Number.isSafeInteger(state.read) && state.read === last.answer.readId &&
    state.url === target && pages(last.answer.text) === 1 && boundWebArea(parseTree(last.answer.text))?.attrs.URL === target;
  const landing = decisions.length ? (verified ? { done: true, url: target, fromDecision: true } : {}) :
    !wire.length ? openFromVerbLine(result) : matched ? openFromVerbLine(result, last.answer.text) : {};
  const code = result.isError ? faultCode(result) :
    landing.done === true && landing.url === target ? null : notDoneCode(result);
  // A parent refusal can precede the first native request. PERSON_PAUSED
  // is also a relay condition, so the native code table alone cannot tell.
  const lines = result.isError ? (result.content ?? []).filter(item => item.type === 'text').map(item => item.text)
    : verbLines(result).filter(line => line.startsWith('open -> not done'));
  const stop = /\b(?:USER_STOPPED|PERSON_TOOK_OVER|PERSON_PAUSED)\b/;
  const personStopped = stop.test(code) || lines.some(line => stop.test(line)) || wire.some(({ answer, error }) =>
    answer?.personTookOver || answer?.personPaused || error?.personTookOver || error?.personPaused || stop.test(error?.code));
  // Keep enough to distinguish a failed wait from a missing display without saving either tree.
  const landingEvidence = { loaded: verified || verbLines(result).some(line => /^open -> ".*" loaded \(/.test(line)),
    boundRead: matched, readPages: matched ? pages(last.answer.text) : null,
    displayPages: (result.content ?? []).reduce((n, item) => n + pages(item.text), 0) };
  return { landing, code, personStopped, landingEvidence };
}

export function firefoxOpenLanded(row) {
  return row.code === null && row.landing?.done === true && row.landing.url === target &&
    row.personStopped === false && row.before?.occlusion === 'uncovered' && row.after?.occlusion === 'uncovered' &&
    row.tab === 'ready' && row.sent === expected.length && row.between === 0 &&
    Number.isSafeInteger(row.settleReads) && row.settleReads > 0 &&
    Number.isSafeInteger(row.landingReads) && row.landingReads >= row.settleReads &&
    Array.isArray(row.deliveries) && row.deliveries.length === expected.length &&
    expected.every((_, i) => ['sent-verified', 'sent-unverified'].includes(row.deliveries[i]));
}

// A delayed landing is useful evidence, but cannot qualify the one-read probe.
export function firefoxOpenPassed(row) {
  return row.settleReads === 1 && row.landingReads === 1 && firefoxOpenLanded(row);
}

function openRequests(wire) {
  const single = predicate => {
    const matches = wire.filter(predicate);
    return matches.length === 1 ? wire.indexOf(matches[0]) : -1;
  };
  const chord = single(row => row.method === 'pressKey' && row.params?.args?.[0] === 'super+t');
  const write = single(row => row.method === 'typeText' && row.params?.openStep?.stage === 'write');
  const submit = single(row => row.method === 'pressKey' && row.params?.openStep?.stage === 'submit');
  const publish = single(row => row.params?.openEnvelope?.phase === 'publish');
  const between = chord >= 0 && chord < write && write < submit
    ? wire.slice(chord + 1, submit).filter(row => row.method === 'getAXState').length : null;
  const reads = submit >= 0 && publish > submit
    ? wire.slice(submit + 1, publish).filter(row => row.method === 'getAXState') : null;
  return { chord, write, submit, between, reads };
}

// Timings cover the relay call and each native request, including refusals.
// Missing stages stay null. Never copy the key arguments or page text.
export function firefoxOpenSteps(wire, elapsedMs) {
  const duration = ms => Number.isFinite(ms) && ms >= 0 ? ms : null;
  const { chord, write, submit, between, reads } = openRequests(wire);
  const timing = { elapsedMs: duration(elapsedMs), chordMs: duration(wire[chord]?.ms), writeMs: duration(wire[write]?.ms),
    submitMs: duration(wire[submit]?.ms), landingReadMs: reads?.length && reads.every(row => duration(row.ms) !== null)
      ? duration(reads.reduce((sum, row) => sum + row.ms, 0)) : null };
  return { chord, between, landingReads: reads?.length ?? null,
    settleReads: reads?.filter(row => row.params?.read === 'full').length ?? null, timing };
}

export function firefoxOpenCell(windowId) {
  return `let app = await cua.getApp(${JSON.stringify({ windowId })}, { launch: false });\nawait app.open(${JSON.stringify(target)});`;
}

// Keep opaque page and search text, titles, arbitrary URLs and all input
// arguments out of the trace. An unrelated value can never qualify as blank.
const safeURL = text => typeof text !== 'string' ? 'absent' :
  target.startsWith(text) || ['about:newtab', 'about:home'].includes(text) ? text :
    text.startsWith('data:text/html,') ? 'data:' : 'other';

export function firefoxTrace(result, wire, timeline) {
  const { chord, write, submit, reads } = openRequests(wire);
  const publish = wire.find(row => row.params?.openEnvelope?.phase === 'publish');
  const zero = timeline.submittedAt ?? wire[submit]?.requestedAt ?? wire[0]?.requestedAt;
  const when = at => Number.isFinite(at - zero) ? Math.round(at - zero) : null;
  const lines = result.content.flatMap(item => item.type === 'text' ? item.text.split('\n') : []);
  const wait = lines.map(line => /^gff8-wait (\d+) (blocker|closed|bundle|incomplete|root|unbound|url|deadline) (requested|none|redirected)$/.exec(line)).find(Boolean);
  const outcome = verbLines(result).find(line => line.startsWith('open -> '));
  const why = !outcome ? (openDecisions(result).length ? 'open-decision' : 'no-verb-line') : [
    ['open -> not done: a dialog or sheet showed', 'landing-dialog'],
    ['open -> not done: the window check was unavailable', 'publish-unknown'],
    ['open -> not done: a dialog, sheet or modal window', 'publish-modal'],
    ['open -> not done: ACTION_UNCONFIRMED', 'unsettled'],
    ['open -> not done: Return was refused', 'return-refused'],
    ['open -> "', 'loaded'],
  ].find(([prefix]) => outcome.startsWith(prefix))?.[1] ?? 'other';
  const modal = publish?.answer?.modal;
  return {
    wait: wait ? { samples: Number(wait[1]), exit: wait[2], proof: wait[3] } : null, why,
    publish: publish ? { veto: publish.params.openEnvelope.landingVeto === true,
      modal: modal === null || ['unknown', 'landing-dialog', 'dialog', 'sheet', 'alert'].includes(modal) ? modal : 'other',
      windows: publish.answer?.windows ?? null } : null,
    // Times are relative to the submit receipt. The detector starts before getApp.
    stages: wire.flatMap((row, i) => {
      const name = i === chord ? 'chord' : i === write ? 'write' : i === submit ? 'submit' :
        row === publish ? 'publish' : row.method === 'rendererHold' ? row.params.args[0].hold :
          row.method === 'getAXState' || row.method === 'getApp' ? row.method : null;
      if (!name) return [];
      const a = row.answer;
      return [{ name, at: when(row.requestedAt), ms: Math.round(row.ms), requiresRead: a?.requiresRead,
        keys: a?.keysDelivered, characters: a?.charactersDelivered, posted: a?.charactersPosted,
        focusChanged: a?.focusChanged, focusRestored: a?.focusRestored, targetFrontmost: a?.targetFrontmost }];
    }),
    reads: (reads ?? []).map(({ answer: a }) => {
      const tree = parseTree(a?.text), page = webArea(tree), field = addressField(tree);
      return { field: safeURL(field?.attrs.Value === undefined ? undefined : valueOf(field)), web: safeURL(page?.attrs.URL),
        bound: !!boundWebArea(tree), loading: loading(tree), blocking: blocking(tree),
        incomplete: a?.incompleteSubtrees?.length, reused: a?.reused, truncated: a?.truncated,
        verified: a?.window?.identityVerified, newWindows: a?.newWindows?.length, stillChanging: a?.stillChanging };
    }),
    observer: timeline.rows.map(({ at, ...row }) => ({ at: when(at), ...row })),
  };
}

// The independent observer cannot replace the product's map, extend its hold
// or make a read count toward the grade. Never leave it running past cleanup.
export function startObserver(binary, window, check, run = runOwned) {
  const input = new PassThrough();
  let submittedAt, lost;
  const collected = run(binary, [String(window.pid), window.processStart, String(window.windowId)],
    { input, timeoutMs: 42000 }).catch(() => null);
  const watch = setInterval(() => {
    try { check(); } catch (error) { lost = error; input.end(); }
  }, 50);
  return {
    submit() {
      if (!input.writable || submittedAt !== undefined) return;
      submittedAt = Date.now();
      input.write('return\n');
    },
    async finish(cancel) {
      if (cancel || submittedAt === undefined) input.end();
      const receipt = await collected;
      clearInterval(watch);
      input.end();
      if (!receipt?.groupClean || receipt.exit?.code !== 0 || receipt.timedOut) throw Error('FIREFOX_TRACE_UNCONFIRMED');
      if (lost) throw lost;
      const rows = receipt.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
      return { submittedAt, rows };
    },
  };
}

async function attempt(pid, snapshot, check, storage, binary) {
  let window, sent = 0;
  let observer;
  const relay = await connect({ check, storage, onSubmit: binary ? () => observer?.submit() : undefined, admitInput(params, method) {
    if (!window || params.windowId !== window.windowId || params.processStart !== window.processStart ||
        params.args?.length !== 1 || expected[sent]?.[0] !== method || expected[sent][1] !== params.args[0] ||
        (sent === 0 ? typeof params.openLocation !== 'string' : params.openStep?.stage !== (sent === 1 ? 'write' : 'submit')))
      throw Error('FIREFOX_OPEN_PROBE_INPUT_LIMIT');
    sent += 1;
  } });
  try {
    const { windows } = await relay.state();
    const owned = windows.filter(row => row.pid === pid && row.bundleId === bundle && row.onScreen === true && row.minimized !== true);
    if (owned.length !== 1) throw Error('FIREFOX_OPEN_PROBE_WINDOW_UNPROVED');
    [window] = owned;
    const cover = async () => browserCoverSample(await snapshot(), pid, window.windowId);
    const before = await cover();
    if (before.occlusion !== 'uncovered') throw Error('FIREFOX_OPEN_PROBE_SCREEN_NOT_CLEAR');
    await relay.prompt('Open about:blank in the owned Firefox window.');
    if (binary) observer = startObserver(binary, window, check);
    const { result, wire, ms } = await relay.tool('js', { code: firefoxOpenCell(window.windowId), timeout_ms: 30_000 });
    const after = await cover();
    const outcome = firefoxOpenOutcome(result, wire);
    const timeline = await observer?.finish(outcome.personStopped || result.isError);
    observer = undefined;
    const { chord, between, landingReads, settleReads, timing } = firefoxOpenSteps(wire, ms);
    const shortcut = wire[chord]?.answer;
    // gopen5 r3: the parent's admission read for the chord (the last read before it), as counts only. It says whether
    // the gate's map could hold Firefox's toolbar and address field.
    const admission = chord > 0 ? wire.slice(0, chord).findLast(row => row.method === 'getAXState' && row.answer) : undefined;
    const lines = String(admission?.answer?.text ?? '').split('\n');
    const chordRead = admission && { lines: lines.length, reused: admission.answer.reused ?? null, truncated: admission.answer.truncated ?? null,
      incomplete: admission.answer.incompleteSubtrees?.length ?? 0, toolbars: lines.filter(line => /\btoolbar\b/.test(line)).length,
      fields: lines.filter(line => /\b(text field|combo box)\b/.test(line)).length, tabGroups: lines.filter(line => /\btab group\b/.test(line)).length };
    return { before, after, sent, between, landingReads, settleReads, timing, chordRead: chordRead ?? null, tab: shortcut?.firefoxOpenTab,
      baselineMissing: shortcut?.firefoxOpenBaselineMissing, stripExit: shortcut?.firefoxOpenStripExit, tabSamples: shortcut?.firefoxOpenTabSamples,
      tabMs: shortcut?.firefoxOpenTabMs, keysDelivered: shortcut?.keysDelivered, requiresRead: shortcut?.requiresRead,
      focusChanged: shortcut?.focusChanged, keySendPhases: shortcut?.keySendPhases,
      ...outcome, ...(timeline ? { trace: firefoxTrace(result, wire, timeline) } : {}),
      deliveries: wire.filter(row => expected.some(([method]) => method === row.method)).map(row => row.answer?.delivery ?? row.error?.code),
      // gopen5: the refusing step of each sent row (fixed-vocabulary message and site only).
      // gopen5 (ruling 1): the enhanced-UI hold's begin and end receipts, with the hold time per open.
      holds: wire.filter(row => row.method === 'rendererHold').map(row => ({ hold: row.params?.args?.[0]?.hold ?? null,
        held: row.answer?.held ?? null, restored: row.answer?.restored ?? null, reason: row.answer?.reason ?? row.error?.code ?? null,
        enableMs: row.answer?.enableMs ?? null, holdMs: row.answer?.holdMs ?? null })),
      refusals: wire.filter(row => row.error).map(row => ({ method: row.method, code: row.error.code,
        message: String(row.error.message ?? '').slice(0, 160), site: row.error.site ?? row.error.refusalSite ?? null,
        // gopen5 r4: the native site's registry name, and the gate's source line for its shared site.
        siteName: Number.isSafeInteger(row.error.refusalSite) ? decodeRefusalSite(row.error.refusalSite)?.name ?? null : null,
        gateLine: row.error.gateLine ?? null,
        charactersDelivered: Number.isSafeInteger(row.error.charactersDelivered) ? row.error.charactersDelivered : null,
        charactersPosted: Number.isSafeInteger(row.error.charactersPosted) ? row.error.charactersPosted : null,
        // gopen5: the gate's fixed step name says which check refused (each step has its own refusal site).
        step: row.error.step ?? /\bstep=([a-z-]+)/.exec(String(row.error.message ?? ''))?.[1] ?? null,
        phases: row.error.keySendPhases ?? null, fakeActiveMs: row.error.fakeActiveMs ?? null, menuWalk: row.error.menuWalk ?? null, delivery: row.error.delivery ?? null })) };
  } finally {
    try { await observer?.finish(true); } finally { await relay.close(); }
  }
}

async function run(marker, trace) {
  const stat = path => lstatSync(path, { throwIfNoEntry: false });
  const check = () => {
    if (process.platform !== 'darwin' || !isAbsolute(marker) || basename(marker) !== 'owner-away' || !stat(marker)?.isFile())
      throw Error('CANARY_OWNER_AWAY_REQUIRED');
    if (stat('/private/tmp/sleight-hold') || stat(join(dirname(marker), 'live-queue.running'))) throw Error('LIVE_QUEUE_OR_HOLD_ACTIVE');
  };
  check();
  if (!(loadavg()[0] < MAX_LOAD)) throw Error('LOAD_NOT_QUIET');
  const root = await mkdtemp(join(await realpath(tmpdir()), 'sleight-firefox-open-'));
  let release;
  try {
    release = await acquireLiveLock();
    const { snapshot } = await beginWindowControl({ includeFloating: true, geometryOnly: true });
    const approvals = join(root, 'preapproved.json');
    await writeFile(approvals, JSON.stringify({ version: 1, apps: [{ app: bundle, riskLevel: 'low' }] }), { flag: 'wx', mode: 0o600 });
    const storage = benchmarkApprovalStorage(approvals);
    const binary = trace && await compileSwiftHelper(fileURLToPath(new URL('./firefox-open-trace.swift', import.meta.url)));
    let proved = 0;
    for (let index = 1; index <= 5; index += 1) {
      check();
      const plan = realBrowserPlan({ browser: 'firefox', round: 'gopen4-d136-' + randomUUID() });
      let owned;
      try {
        owned = await launchRealBrowser(plan);
        await checkBrowserOwner(plan, { ownedPid: owned.pid });
        const row = await attempt(owned.pid, snapshot, check, storage, binary);
        process.stdout.write(JSON.stringify({ attempt: index, ...row,
          landed: firefoxOpenLanded(row), oneReadPass: firefoxOpenPassed(row) }) + '\n');
        if (row.personStopped) throw Error('FIREFOX_OPEN_PROBE_PERSON_STOPPED');
        if (firefoxOpenPassed(row)) proved += 1;
      } catch (error) {
        if (!owned && error.browserReceipt && error.cleanupConfirmed !== true) {
          await release.keep('browser setup did not confirm cleanup');
          release = undefined;
        }
        throw error;
      } finally {
        if (owned) {
          try { await owned.stop(); }
          catch (error) {
            await release.keep('browser probe did not confirm cleanup');
            release = undefined;
            throw error;
          }
        }
      }
    }
    return proved === 5 ? 0 : 3;
  } finally {
    await release?.();
    await rm(root, { recursive: true, force: true });
  }
}

if (import.meta.main) process.exitCode = await run(process.argv[2] ?? '', process.argv[3] === '--trace-open').catch(error => {
  process.stderr.write(String(error.code ?? error.message) + '\n');
  return 1;
});
