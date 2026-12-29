import { performance } from 'node:perf_hooks';
import { isMainModule } from '../../../plugins/sleight/lib/main-module.mjs';
import { findRows, parseTree, webArea } from '../../../plugins/sleight/lib/repl/intent-verbs.mjs';

export const MAX_MS = 20 * 60_000;
// The bank admits a live trial under this one-minute load (runner.mjs preflight).
export const MAX_LOAD = 8;
export const pages = Object.freeze({
  mdn: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/418',
  checkout: 'http://127.0.0.1:5413/checkout',
  handoff: 'http://127.0.0.1:5420/t/handoff/shop/',
  survey: 'http://127.0.0.1:5413/survey',
  smokeRed: 'http://127.0.0.1:5420/t/smoke-red/shop/',
  shipping: 'http://127.0.0.1:5420/t/shipping-link/shop/',
});
export const plan = [
  { id: 'firefox-open-mdn', n: 3 },
  { id: 'firefox-open-checkout', n: 3 },
  // gsaf2 (D44): Glide's own open() leaving the prompted checkout page for the handoff shop.
  { id: 'firefox-checkout-exit', n: 3 },
  { id: 'firefox-read-mdn', n: 5 },
  { id: 'firefox-read-handoff', n: 5 },
  { id: 'firefox-read-checkout', n: 5 },
  { id: 'firefox-handoff-settle', n: 3 },
  { id: 'firefox-survey-reveal', n: 3 },
  { id: 'safari-open-smoke-red', n: 3 },
  { id: 'safari-open-shipping', n: 3 },
  { id: 'safari-read-shipping', n: 5 },
  { id: 'safari-checkout-write', n: 3 },
  { id: 'textedit-open-file', n: 3 },
  { id: 'textedit-save-close', n: 3 },
];
export const handoffDiagnosticPlan = [{ id: 'firefox-handoff-settle', n: 6 }];
// One fresh shop and profile per attempt. The paused run cannot price gaps.
export const cartPlan = mode => [{ id: 'firefox-handoff-' + mode, n: 1 }];
// gopen3: Safari opens timed by phase, alternating two fixtures so each open is a real navigation.
export const safariPhasePlan = [{ id: 'safari-open-phases', n: 20 }];
export const phasePages = [pages.shipping, pages.smokeRed];
// gwalk1b: full reads of the survey page, landed once. The first read is cold, the rest can use the walk's kept facts.
export const surveyReadPlan = [{ id: 'firefox-read-survey', n: 12 }];

const ACTIONS = new Set(['click', 'setValue', 'typeText', 'pressKey']);
const QUERIES = new Set(['appModals', 'verifyWindowIdentity', 'personState']);
const isReturn = row => row.method === 'pressKey' && row.params?.args?.[0] === 'Return';
const sum = values => values.reduce((total, value) => total + value, 0);
// One open's driver exchange (the kit's wire rows: method, params, answer, at, ms), split into phases. A getAXState
// right before personState is an input's admission read; the one with read "full" is the cell-end display read. Reads
// after Return are landing reads. The landing phase runs from Return's reply to the last landing read's reply, poll
// sleeps included. `sendMs` is the helper's own time before its mark (DriverProtocol.swift:708); `afterSendMs` is
// the rest of the action's wire time (post-mark checks, settle, transport).
export function openPhases(wire) {
  const rows = wire.filter(row => Number.isFinite(row.at) && Number.isFinite(row.ms));
  if (!rows.length) return null;
  const returnAt = rows.findIndex(isReturn);
  const reads = { start: [], admission: [], afterInput: [], landing: [], display: [] };
  const queries = { appModals: 0, verifyWindowIdentity: 0, personState: 0 };
  const actions = [];
  let sleepMs = 0, sawAction = false;
  rows.forEach((row, i) => {
    if (i && row.at - (rows[i - 1].at + rows[i - 1].ms) > 100) sleepMs += row.at - (rows[i - 1].at + rows[i - 1].ms);
    if (QUERIES.has(row.method)) queries[row.method] += row.ms;
    else if (ACTIONS.has(row.method)) {
      sawAction = true;
      const timing = row.answer?.timing ?? {};
      const native = ['sendMs', 'settleMs', 'postReadMs'].map(key => finite(timing[key]));
      actions.push({ method: isReturn(row) ? 'return' : row.method, wireMs: row.ms, sendMs: native[0],
        afterSendMs: native.every(value => value !== null) ? row.ms - sum(native) : null,
        delivery: typeof row.answer?.delivery === 'string' ? row.answer.delivery : row.error ? 'error' : null });
    } else if (row.method === 'getAXState') {
      const kind = row.params?.read === 'full' ? 'display' : rows[i + 1]?.method === 'personState' ? 'admission'
        : returnAt >= 0 && i > returnAt ? 'landing' : sawAction ? 'afterInput' : 'start';
      reads[kind].push(row.ms);
    }
  });
  const last = rows.at(-1);
  const landingReads = returnAt < 0 ? [] : rows.filter((row, i) => i > returnAt && row.method === 'getAXState' && row.params?.read !== 'full');
  const after = returnAt < 0 ? null : rows[returnAt].at + rows[returnAt].ms;
  const byMethod = method => actions.filter(row => row.method === method);
  const pick = (method, key) => { const list = byMethod(method).map(row => row[key]); return list.length && list.every(v => v !== null) ? sum(list) : null; };
  return {
    wireSpanMs: last.at + last.ms - rows[0].at,
    readMs: Object.fromEntries(Object.entries(reads).map(([kind, list]) => [kind, sum(list)])),
    reads: Object.fromEntries(Object.entries(reads).map(([kind, list]) => [kind, list.length])),
    queryMs: { ...queries, total: sum(Object.values(queries)) },
    clickMs: pick('click', 'wireMs'), clickSendMs: pick('click', 'sendMs'), clickAfterSendMs: pick('click', 'afterSendMs'),
    setValueMs: pick('setValue', 'wireMs'), setValueSendMs: pick('setValue', 'sendMs'), setValueAfterSendMs: pick('setValue', 'afterSendMs'),
    returnMs: pick('return', 'wireMs'), returnSendMs: pick('return', 'sendMs'),
    landingMs: after === null || !landingReads.length ? null : landingReads.at(-1).at + landingReads.at(-1).ms - after,
    landingReads: landingReads.length,
    sleepMs,
    rungs: actions.map(row => row.method),
  };
}

// gopen3 (2026-12-10 04:16Z run): a refused open is a sample, not the end of the run. Each timed open is recorded,
// done or refused with its code; after a refusal the next sample starts with an untimed read (Glide asks for one).
// The run stops early only after `maxRefusedInARow` refusals in a row, keeping what it has.
export async function runPhaseOpens({ n, pages: urls, open, readAfterRefusal, check = () => {}, add, maxRefusedInARow = 3 }) {
  let refusedInARow = 0;
  for (let i = 0; i < n; i++) {
    check();
    if (refusedInARow) await readAfterRefusal();
    const sample = await open(urls[i % urls.length]);
    add(sample);
    refusedInARow = sample.done === true ? 0 : refusedInARow + 1;
    if (refusedInARow >= maxRefusedInARow) return { stopped: 'OPEN_REFUSED_IN_A_ROW', tried: i + 1 };
  }
  return { stopped: null, tried: n };
}
export function refusalCounts(samples) {
  const counts = {};
  for (const sample of samples) if (sample.done !== true) counts[sample.refusal ?? 'NOT_DONE'] = (counts[sample.refusal ?? 'NOT_DONE'] ?? 0) + 1;
  return counts;
}

// Medians by phase, over done samples only (a refused open stops early and would pull every phase down).
export const PHASE_FIELDS = ['ms', 'wireSpanMs', 'readMs.start', 'readMs.admission', 'readMs.afterInput', 'readMs.landing',
  'readMs.display', 'queryMs.appModals', 'queryMs.verifyWindowIdentity', 'queryMs.personState', 'queryMs.total',
  'clickMs', 'clickSendMs', 'clickAfterSendMs', 'setValueMs', 'setValueSendMs', 'setValueAfterSendMs', 'returnMs',
  'returnSendMs', 'landingMs', 'landingReads', 'sleepMs'];
export function phaseMedians(samples) {
  const done = samples.filter(sample => sample.done === true && sample.phases);
  const get = (sample, field) => field === 'ms' ? sample.ms : field.split('.').reduce((at, key) => at?.[key], sample.phases);
  return { n: done.length, ...Object.fromEntries(PHASE_FIELDS.map(field => {
    const values = done.map(sample => get(sample, field)).filter(value => finite(value) !== null);
    return [field, values.length ? { median: median(values), count: values.length } : null];
  })) };
}
export function phaseScreen(medians) {
  return [`safari-open-phases medians over ${medians.n} done opens (ms, count of opens with that phase)`,
    ...PHASE_FIELDS.map(field => `  ${field.padEnd(29)} ${medians[field] ? medians[field].median.toFixed(1).padStart(8) + '  n=' + medians[field].count : '       —'}`)]
    .join('\n');
}

const finite = value => Number.isFinite(value) && value >= 0 ? value : null;
function median(values) {
  const sorted = values.filter(value => finite(value) !== null).sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (!sorted.length) return null;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export async function measure(call, now = () => performance.now()) {
  const start = now(), result = await call();
  return { ...result, ms: now() - start };
}

export function describeRun(rows, byId) {
  return rows.map(({ id, n }) => {
    const samples = byId[id] ?? [];
    return {
      id, n, done: samples.filter(sample => sample.done === true).length,
      medianMs: median(samples.map(sample => sample.ms)),
      // A refused sample can be fast, so a mechanism's own time is the median over done samples.
      medianDoneMs: median(samples.filter(sample => sample.done === true).map(sample => sample.ms)),
      medianSettleMs: median(samples.map(sample => sample.settleMs)),
      medianAxCalls: median(samples.map(sample => sample.axCalls)),
      samples,
    };
  });
}

export function oneScreen(report) {
  const show = value => value === null ? '—' : value.toFixed(1);
  return [
    `Glide probe ${report.sha.slice(0, 12)} · ${report.status} · ${show(report.elapsedMs / 1000)} s · medians` +
      (report.load ? ` · load ${show(report.load.start)} to ${show(report.load.end)}` : ''),
    ...report.mechanisms.map(row =>
      `${row.id.padEnd(24)} ${row.done}/${row.n} done, ${row.samples.length} tried · ${show(row.medianMs)} ms` +
      (row.done < row.samples.length ? ` (done only ${show(row.medianDoneMs ?? null)} ms)` : '') +
      (row.medianSettleMs === null ? '' : ` · settle ${show(row.medianSettleMs)} ms`) +
      (row.medianAxCalls === null ? '' : ` · ${show(row.medianAxCalls)} AX calls`)),
  ].join('\n');
}

// gwalk1b: where a read's helper time went. Numbers only, from the read's receipt.
export function walkSample(reply) {
  const receipt = reply?.receipt ?? {};
  const pick = key => finite(receipt[key]);
  return { elapsedMs: finite(reply?.elapsedMs), windowMs: pick('windowMs'), windowCalls: pick('windowCalls'),
    digestMs: pick('digestMs'), digestCalls: pick('digestCalls'), walkCacheHits: pick('walkCacheHits'),
    walkCacheMisses: pick('walkCacheMisses'), walkCacheNotified: pick('walkCacheNotified'),
    reuseProofSkipped: receipt.reuseProofSkipped === true, settleFromRead: receipt.settleFromRead === true,
    aliasCount: pick('aliasCount') };
}

export function readSample(reply, ms = reply?.elapsedMs) {
  return {
    done: reply?.truncated === false && reply.reused !== true && !reply.incompleteSubtrees?.length,
    ms: finite(ms),
    axCalls: finite(reply?.receipt?.axCalls),
  };
}

export function settleSample(timing) {
  const action = timing?.actions?.find(row => row.method === 'click');
  const native = [action?.nativeSettle, ...action?.postReads?.map(row => row.nativeSettle) ?? []].filter(Boolean);
  return {
    settleMs: finite(action?.settleMs),
    busyCap: native.length ? native.some(sample => sample.reason === 'busy-cap') : null,
  };
}

// gsettle1: each native settle exit in the click cell, by reason, with the still-changing flag.
export function settleExits(timing) {
  const action = timing?.actions?.find(row => row.method === 'click');
  return [action?.nativeSettle, ...action?.postReads?.map(row => row.nativeSettle) ?? []].filter(Boolean)
    .map(row => ({ reason: typeof row.reason === 'string' ? row.reason : null, elapsedMs: finite(row.elapsedMs),
      stillChanging: row.stillChanging === true }));
}

// gsettle1: the landing facts in the click's outcome tree (the fixture's own heading and button, by exact label),
// and what a later read shows that the outcome tree lacked. Rows compare without their numbers. Only roles, counts
// and where the row sits (web page or browser chrome) leave the kit, as faultCode keeps AX text out of the JSON.
export function landingSample(text, { heading, button }) {
  const tree = parseTree(text);
  const buttons = findRows(tree, { role: 'button', label: button });
  return { headingPresent: findRows(tree, { role: 'heading', label: heading }).length === 1,
    buttonEnabled: buttons.length === 1 && !/\(([^)]*\b)?disabled\b/.test(buttons[0].body) };
}
export function laterChange(outcome, later) {
  const rows = text => {
    const tree = parseTree(text), page = webArea(tree);
    const inPage = row => { for (let at = row; at; at = at.parent) if (at === page) return true; return false; };
    return tree.rows.map(row => ({ key: row.depth + ' ' + row.body, role: row.role, page: inPage(row) }));
  };
  const before = rows(outcome), after = rows(later);
  const diff = (a, b) => {
    const left = new Map();
    for (const row of b) left.set(row.key, (left.get(row.key) ?? 0) + 1);
    const out = [];
    for (const row of a) { const n = left.get(row.key); if (n) left.set(row.key, n - 1); else out.push(row); }
    return out;
  };
  const summary = list => {
    const roles = {};
    for (const row of list) roles[(row.page ? 'page ' : 'chrome ') + row.role] = (roles[(row.page ? 'page ' : 'chrome ') + row.role] ?? 0) + 1;
    return { count: list.length, roles };
  };
  return { rowsBefore: before.length, rowsAfter: after.length, added: summary(diff(after, before)), removed: summary(diff(before, after)) };
}

export function revealSample(rows) {
  const hit = rows.find(row => row.event === 'web-reveal' && row.phase === 4);
  const retry = rows.some(row => row.event === 'web-reveal-retry' && (!hit || row.call === hit.call));
  return {
    firstHitExact: hit ? hit.verdict === 2 || hit.verdict === 3 : null,
    retryUsed: hit || retry ? retry : null,
    ...rows.some(row => row.event === 'web-reveal' && row.phase === 4 && row.verdict === 4) ? { imageGroupHit: true } : {},
  };
}

export function completionSample(censuses) {
  const results = censuses.map(row => row?.safariCompletionList);
  if (results.includes(true)) return true;
  return results.length && results.every(value => value === false) ? false : null;
}

export function focusSample(rows) {
  const readbacks = rows.filter(row => row.event === 'fill-readback');
  if (!readbacks.length) return null;
  const absent = rows.filter(row => row.event === 'safari-value-focus' && row.original === 1);
  if (absent.some(row => row.phase === 2 && readbacks.some(reply => reply.call === row.call))) return true;
  return absent.length ? null : false;
}

export function ownsWindow(owned, observed) {
  return Boolean(owned && observed?.identityVerified === true &&
    typeof owned.windowId === 'string' && /^[1-9]\d*$/.test(owned.windowId) &&
    Number.isSafeInteger(owned.pid) && owned.pid > 1 &&
    typeof owned.processStart === 'string' && owned.processStart &&
    typeof owned.bundleId === 'string' && owned.bundleId &&
    ['windowId', 'pid', 'processStart', 'bundleId'].every(key => owned[key] === observed[key]));
}

export async function main(args, print = console.log, loadLive = () => import('./driver-probe-live.mjs')) {
  // gopen3: --setup-check runs the live entry through setup (marker, load, lock, clean tree, fixture sites, the Glide
  // runtime, the prompt, one read-only getState that starts the helper) and stops before the first browser launch.
  const setupOnly = args.at(-1) === '--setup-check';
  if (setupOnly) args = args.slice(0, -1);
  const handoffDiagnostics = args.at(-1) === '--handoff-diagnostics';
  const safariPhases = args.at(-1) === '--safari-open-phases';
  const surveyReads = args.at(-1) === '--survey-reads';
  const cart = ['--cart-replay', '--cart-delayed'].includes(args.at(-1)) ? args.at(-1).slice(2) : undefined;
  if (handoffDiagnostics || safariPhases || surveyReads || cart) args = args.slice(0, -1);
  if (setupOnly && args[0] !== '--live') throw Error('Use --setup-check after --live --owner-away-file <path> [mode]');
  if (args.length === 1 && args[0] === '--dry-run') {
    const rows = cart ? cartPlan(cart) : handoffDiagnostics ? handoffDiagnosticPlan : safariPhases ? safariPhasePlan : surveyReads ? surveyReadPlan : plan;
    print(`Glide driver probe · ${rows.reduce((sum, row) => sum + row.n, 0)} samples · at most ${MAX_MS / 60_000} minutes\n` +
      rows.map(row => `  ${row.id} × ${row.n}`).join('\n') + '\n' +
      'Pages: ' + (handoffDiagnostics || cart ? pages.handoff : safariPhases ? phasePages.join(' and ') + ', alternating' :
        surveyReads ? pages.survey : Object.values(pages).join(', ')) + '\n' +
      'Live requires the canary owner-away marker and a free live lock. Output is one JSON file and a summary.');
    return;
  }
  if (args.length !== 3 || args[0] !== '--live' || args[1] !== '--owner-away-file' || !args[2]?.startsWith('/'))
    throw Error('Use --dry-run or --live --owner-away-file /absolute/path/to/the/canary/owner-away');
  return (await loadLive()).runLive(args[2], print, { handoffDiagnostics, safariPhases, ...cart && { cart }, ...surveyReads && { surveyReads },
    ...setupOnly && { setupOnly } });
}

// No top-level await here: the live module imports this one, so awaiting main() while it loads that module would
// leave both waiting on each other and Node would exit 13 with nothing run (the first live launch, 2026-12-08).
if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
