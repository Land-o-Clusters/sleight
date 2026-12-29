// Independent implementation informed by FowlBrowser (MIT), pinned 8b68924:
// request-before-input watching and short Playwright actionability timeouts.
// No upstream source copied. All browser input stays on the owned Playwright page.
import { inspectTarget } from './target-info.mjs';
import { quitKeyBlocked, QUIT_KEY_REFUSAL } from '../quit-key.mjs';
export { inspectTarget } from './target-info.mjs';
import { stageUserUploads } from './files.mjs';
import { isV3Context } from './v3-context.mjs';
import { intent, deferRefund, refundableName, lineBreakRefusal } from './rules.mjs';
import { observeActivity } from './activity.mjs';
import { trustedLocatorRead } from './trusted-dom.mjs';
import { endpointURL, endpointBlock } from './endpoint-guard.mjs';
import { setViewport } from './viewport.mjs';
import { snapshotAcquisitionPending, observedPointName } from './snapshot.mjs';
import { originOf, pathOf, guardChooser } from './output-hygiene.mjs';
import { assertPageResponsive, ensurePageResponsive, probePage } from './page-health.mjs';
import { waitForPage, waitForThinPage } from './waits.mjs';
import { downloadLink } from './download-link.mjs';
import { prepareControlRecipe } from './control-recipes.mjs';
import { hasPoint, validatePointStep, resolvePoint, assertPointTarget, assertPointNotProtected, assertDragSurface, pointKind, pointDragSteps } from './points.mjs';
import { checkConsent, verifyConsent, releaseConsent } from './consent-wall.mjs';
import { setTimeout as delay } from 'node:timers/promises';
const OPS = new Set('click type paste press select check uncheck hover scroll drag upload download dialog wait back forward reload viewport navigate'.split(' '));
const REF_OPS = new Set('click type paste select check uncheck hover drag upload download'.split(' '));
const WAIT_CAP = 5000, SCROLL_CAP = 10000, navigateNeeds = 'the ref of an http(s) link (browser_open takes a url); to press other elements use click';
const TIMEOUT = 1000;
const clickModifiers = Object.freeze({ cmd: 'Meta', ctrl: 'Control' });
const pendingInputs = new WeakMap();
const pause = (ms, options) => delay(ms, undefined, options);
export const closedSubmitWarning = 'its submit is unconfirmed; check the opener or the account before paying again';
export const shortStepOutcomes = Object.freeze({ quiet: 'page quiet after <ms> ms', pending: 'page activity still pending after <ms> ms (cap); page below',
  batch: 'Batch observation: <count> lines changed.' });
const dialogOutcome = dialog => `dialog ${clean(dialog.type())} is waiting; message (untrusted page content): "${clean(dialog.message())}"`;
const lineBreak = /[\r\n]/;
const clean = value => String(value ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, 240);
const registryPopupOutcome = (row, tab) => row.blocked ? endpointBlock : row.closed
  ? 'opened background tab that closed itself; opener below'
  : `opened background tab ${row.tab} (opener ${tab.tab ?? 'this tab'}); the opener's page is below`;
const refOf = value => typeof value === 'string' && /^(?:(?:f\d+)?e\d+|[sx]\d+)$/.test(value) ? value : null;
async function bounded(task, ms) {
  let timer;
  try {
    return await Promise.race([task, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('action still pending after its deadline')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

// A key that activates the focused element, by what the page sees: every spelling of Enter (the numpad one and
// the \r and \n characters included) is Enter, and Space is Space. A chord such as Shift+Enter ends in its key.
const ENTER_KEYS = new Set(['enter', 'numpadenter', 'return', '\r', '\n']), SPACE_KEYS = new Set(['space', ' ', 'spacebar']);
export function activationKey(key) {
  const last = String(key).split('+').pop().toLowerCase();
  return ENTER_KEYS.has(last) ? 'enter' : SPACE_KEYS.has(last) ? 'space' : null;
}

function validate(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 12) throw Error('steps needs 1 to 12 operations');
  for (const s of steps) {
    if (!s || !OPS.has(s.do)) throw Error('unsupported do operation');
    if (/^x\d+$/.test(s.to) || /^x\d+$/.test(s.ref) && !['type', 'paste', 'press'].includes(s.do))
      throw Error('keyboard-only refs support only type, paste and press');
    if (s.modifier !== undefined && (s.do !== 'click' || typeof s.modifier !== 'string' || !Object.hasOwn(clickModifiers, s.modifier)))
      throw Error('click modifier must be cmd or ctrl');
    if (s.touch !== undefined && (s.do !== 'viewport' || typeof s.touch !== 'boolean')) throw Error('touch must be boolean on viewport');
    const needs = name => { throw Error(s.do + ' needs ' + name); };
    const point = validatePointStep(s);
    if (REF_OPS.has(s.do) && !point && !refOf(s.ref)) needs('ref');
    if (s.do === 'navigate' && !refOf(s.ref)) needs(navigateNeeds);
    if (s.ref !== undefined && !refOf(s.ref)) needs('a valid ref');
    if (['type', 'paste'].includes(s.do) && (typeof s.text !== 'string' || s.text.length > 65536)) needs('text');
    if (s.do === 'paste' && !s.text.length) needs('nonempty text');
    if (s.do === 'press' && (typeof s.key !== 'string' || !s.key || s.key.length > 100)) needs('key');
    if (s.do === 'select' && (!Array.isArray(s.values) || !s.values.length || s.values.some(v => typeof v !== 'string'))) needs('values');
    if (s.do === 'drag' && !point && !refOf(s.to)) needs('to');
    if (s.do === 'upload' && (!Array.isArray(s.paths) || !s.paths.length || s.paths.some(p => typeof p !== 'string' || !p))) needs('paths');
    if (s.do === 'dialog' && typeof s.accept !== 'boolean') needs('accept');
    if (s.do === 'viewport' && ([s.width, s.height].filter(n => n === undefined).length === 1 ||
      [s.width, s.height].some(n => n !== undefined && !(Number.isInteger(n) && n >= 100 && n <= 10000)))) needs('width and height between 100 and 10000, or neither to restore');
    if (s.color_scheme !== undefined && (s.do !== 'viewport' || !['light', 'dark'].includes(s.color_scheme))) needs('viewport color_scheme light or dark');
    if (s.reduced_motion !== undefined && (s.do !== 'viewport' || typeof s.reduced_motion !== 'boolean')) needs('viewport reduced_motion boolean');
    if (s.do === 'wait' && s.ms !== undefined && !(Number.isFinite(s.ms) && s.ms >= 0)) needs('ms of 0 or more');
    if (s.do === 'wait') {
      const conditions = [s.until, s.gone, s.url].filter(value => value !== undefined);
      if (conditions.length > 1 || conditions.some(value => typeof value !== 'string' || !value.trim() || value.length > 500) || conditions.length && s.ref !== undefined)
        needs('one nonempty until, gone or url condition, without ref');
    }
    if (s.do === 'scroll') {
      if (s.until !== undefined && (typeof s.until !== 'string' || !s.until.trim() || s.until.length > 500)) needs('until text');
      if ([s.dx, s.dy].some(n => n !== undefined && !Number.isFinite(n))) needs('finite dx and dy (beyond 10000 is clamped to it); give until the row text to find a row in a long list');
    }
  }
}

// Visible dialogs, alerts and status panels, as a count and a text fingerprint. A submit that opens one of
// these has had a visible effect even though the form itself did not change and no request has started.
export function overlaySignature(el, unused, read = (node, key) => { const value = node?.[key]; return typeof value === 'function' ? value.bind(node) : value; }) {
  try {
    const doc = read(el, 'ownerDocument'), style = read(read(doc, 'defaultView'), 'getComputedStyle');
    if (!doc || typeof style !== 'function') return null;
    let count = 0, hash = 2166136261;
    for (const node of read(doc, 'querySelectorAll')('dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"],[role="alert"],[role="status"]')) {
      const rect = read(node, 'getBoundingClientRect')(), look = style(node), text = String(read(node, 'textContent') ?? '').trim();
      if (!text || !rect.width || !rect.height || look.visibility === 'hidden' || look.display === 'none') continue;
      count++;
      for (let i = 0; i < text.length && i < 2000; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    }
    return { count, hash };
  } catch { return null; }
}

function scrollPoint(el, axes) {
  // A ref supplies its node; a ref-free wheel supplies Playwright's virtual
  // pointer, via the pinned runtime's mouse._currentPoint(). Headless Chromium
  // does not necessarily expose that as :hover.
  const pointer = el && !el.getBoundingClientRect ? el : null;
  axes = pointer ?? axes;
  if (!el?.getBoundingClientRect) el = el ? document.elementFromPoint(el.x, el.y) : null;
  const r = el?.getBoundingClientRect();
  let height = innerHeight, width = innerWidth, scroller = document.scrollingElement;
  for (let node = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (node.clientHeight > 0 && node.clientWidth > 0
      && (axes?.dy && node.scrollHeight > node.clientHeight && /auto|scroll|overlay/.test(style.overflowY)
        || axes?.dx && node.scrollWidth > node.clientWidth && /auto|scroll|overlay/.test(style.overflowX))) {
      height = node.clientHeight; width = node.clientWidth; scroller = node; break;
    }
  }
  return { x: pointer?.x ?? (r ? Math.max(1, Math.min(innerWidth - 1, r.x + r.width / 2)) : 1),
    y: pointer?.y ?? (r ? Math.max(1, Math.min(innerHeight - 1, r.y + r.height / 2)) : 1), height, width, windowX: scrollX, windowY: scrollY,
    scrollTop: scroller?.scrollTop ?? 0, scrollLeft: scroller?.scrollLeft ?? 0,
    scrollHeight: scroller?.scrollHeight ?? 0, scrollWidth: scroller?.scrollWidth ?? 0 };
}

// Runs in the trusted utility world (closure-free, like inspectTarget). Puts the element clear of fixed and sticky bars, then says
// what sits on its centre: 'clear', 'label' (its own label, whose click activates it), 'fixed' (a fixed or sticky cover that no
// alignment moved), 'other', or 'off' (still out of view). Blocks are tried centre, end, start; a bar covers one edge, not the middle.
export function placeClear(el, unused, read) {
  const doc = read(el, 'ownerDocument'), label = read(el, 'closest')('label');
  const box = () => read(el, 'getBoundingClientRect')();
  const inView = () => { const r = box(); return r.width + r.height > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth; };
  const fixedOver = hit => { for (let n = hit; n; n = read(n, 'parentElement')) { const p = getComputedStyle(n).position; if (p === 'fixed' || p === 'sticky') return true; } return false; };
  const own = hit => { if (!label || read(label, 'control') !== el || !read(label, 'contains')(hit)) return false;
    const inner = read(hit, 'closest')('a,button,select,textarea,input,summary,[role=button],[role=link]'); return !inner || inner === el || !read(label, 'contains')(inner); };
  const state = () => { if (!inView()) return 'off'; const r = box(), hit = read(doc, 'elementFromPoint')(r.x + r.width / 2, r.y + r.height / 2);
    return !hit || hit === el || read(el, 'contains')(hit) ? 'clear' : own(hit) ? 'label' : fixedOver(hit) ? 'fixed' : 'other'; };
  let seen = state();
  for (const block of ['center', 'end', 'start']) {
    if (seen !== 'off' && seen !== 'fixed') break;
    read(el, 'scrollIntoView')({ block, inline: 'nearest', behavior: 'instant' }); seen = state();
  }
  return seen;
}
// check and uncheck on a control whose own label sits over it (a visually hidden radio or checkbox) click the control's own centre
// without Playwright's hit-target wait: placeClear just proved that point is the label itself, never a link or button nested in it,
// so the click is the one a person makes there. The label's own centre is not used: it may hold a nested link ("I agree to the terms").
// Anything else keeps the plain path. Never throws: a read that fails leaves the plain path.
async function aimedAt(locator) {
  try { return await trustedLocatorRead(locator, placeClear) === 'label' ? { force: true } : {}; }
  catch { return {}; }
}

function coverDetails(el) {
  const r = el.getBoundingClientRect(); let hit = el.ownerDocument.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  while (hit?.shadowRoot?.elementFromPoint) { const next = hit.shadowRoot.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); if (!next || next === hit) break; hit = next; }
  if (!hit || hit === el || el.contains(hit)) return null;
  const mine = el.closest('label');
  if (mine && mine.control === el && mine.contains(hit)) return { own: true };
  const root = hit.closest('[role="dialog"],dialog,[aria-modal="true"]') ?? hit;
  return { name: (root.getAttribute('aria-label') || root.innerText || root.localName).slice(0, 100),
    buttons: [...root.querySelectorAll('button,[role="button"],input[type="button"]')].slice(0, 6)
      .map(n => (n.getAttribute('aria-label') || n.innerText || n.value || '').slice(0, 80)) };
}

function watch(page, state, now) {
  const pending = new Set(), active = new Set(), completed = new Set(), listeners = []; let boundary, dialogResolve, stopped = false;
  let lastActivity = now();
  const dialogReady = new Promise(resolve => { dialogResolve = resolve; });
  // Settles when any boundary registers (navigation, new document, dialog, popup, close), so a caller can wait for one event, not a fixed time.
  let boundaryResolve; const boundaryReady = new Promise(resolve => { boundaryResolve = resolve; });
  const mark = value => { lastActivity = now(); boundary = value; boundaryResolve(); };
  const stop = () => { stopped = true; for (const [event, fn] of listeners) page.off(event, fn); };
  const on = (event, fn) => {
    const listener = (...args) => { if (!stopped) fn(...args); };
    page.on(event, listener); listeners.push([event, listener]);
  };
  on('request', r => {
    if (!['document', 'xhr', 'fetch', 'script', 'stylesheet', 'image'].includes(r.resourceType())) return;
    lastActivity = now(); active.add(r);
    if (['document', 'xhr', 'fetch', 'script', 'stylesheet'].includes(r.resourceType())) pending.add(r);
  });
  on('requestfinished', r => { if (active.delete(r)) lastActivity = now(); if (pending.delete(r)) completed.add(r); });
  on('requestfailed', r => { if (active.delete(r)) lastActivity = now(); pending.delete(r); });
  on('framenavigated', frame => { if (frame === page.mainFrame()) mark({ kind: 'navigation' }); });
  on('load', () => { if (!boundary) mark({ kind: 'document' }); });
  on('dialog', dialog => { state.dialog = dialog; mark({ kind: 'dialog', dialog }); dialogResolve(boundary); });
  on('popup', popup => { mark({ kind: 'popup', popup }); });
  on('close', () => { mark({ kind: 'close' }); state.dialog = null; stop(); });
  return { pending, active, completed, dialogReady, boundaryReady, get boundary() { return boundary; }, get lastActivity() { return lastActivity; },
    stop };
}

function pendingGate(state, step) {
  if (state.actionPending && step.do !== 'dialog') throw Error('an earlier input is still pending; wait for it before more input');
  if (step.do === 'dialog' && [...pendingInputs.get(state)?.tokens ?? []].some(token => token.dialog === state.dialog))
    throw Error('the dialog answer is still pending; wait for it before another answer');
}

function ownInput(state, dialog) {
  let bank = pendingInputs.get(state);
  if (!bank) { bank = { tokens: new Set(), external: !!state.actionPending }; pendingInputs.set(state, bank); }
  const token = { dialog }; bank.tokens.add(token); state.actionPending = true;
  return () => {
    bank.tokens.delete(token);
    state.actionPending = bank.external || bank.tokens.size > 0;
    if (!bank.tokens.size) pendingInputs.delete(state);
  };
}

function ruleMessage(result) {
  if (result === 'allow' || result?.verdict === 'allow' || result?.kind === 'allow') return null;
  if (result?.verdict === 'confirm' || result?.kind === 'confirm') return 'confirmation required through the trusted consent UI' + (process.env.SLEIGHT_MT === '0' ? '; use the engine browser path if needed' : '');
  return clean(result?.message ?? result?.msg ?? 'rule check refused; read the page' + (process.env.SLEIGHT_MT === '0' ? ' or use the engine browser path' : ''));
}

// Dependencies are the other v3 lanes' fixed interfaces. Injecting them keeps unit
// and host-runner tests independent while those modules are built in parallel.
// hand (hand/browser-hand.mjs) hears of each step whose input starts, after its rules allowed it. Its step() only
// queues work and returns nothing, and a hand that throws changes nothing here.
export function createActionRunner({ check, snapshot, backgroundClick = (tab, locator, click) => click({}), actionTimeoutMs = 7000, now = Date.now, sleep = pause, hand } = {}) {
  if (typeof check !== 'function' || typeof snapshot !== 'function') throw Error('action runner needs check and snapshot');
  // siteCheck() gives the user's line when the page now shows a site sleight may not act on (permissions.mjs). It runs in the
  // gate, right before each step's input, so a step that moved the page to such a site stops every step after it.
  return async function runSteps(tab, steps, ctx = {}, { pauseCheck, nextStep, siteCheck, observe, beforeObserve, download, downloadAllowed, onControl, onStep, onAction, controlObservation = {} } = {}) {
    // A bad step list is refused before any input, so the caller must not report it as an unconfirmed outcome.
    try { validate(steps); } catch (error) { error.notRun = true; throw error; }
    const { page, state } = tab, since = state.snapshotNo > 0 ? state.snapshotNo : undefined, lines = []; let stoppedAt = null;
    const input = {};
    let observed, observeError, confirmation, blocker, carry, carryPopupFrom, closed = false, observeWaitMs = 600, recordingStopped = false, paused = false;
    const read = async options => { const capturedAt = now(), result = await snapshot(page, options); observed = { ...result, capturedAt }; return observed; };
    // Keep requests across step watchers: a wait after a click must see work that click left in flight.
    const batchWatch = watch(page, state, now);
    try {
    for (let index = 0; index < steps.length; index++) {
      if (recordingStopped) { stoppedAt = index; break; }
      // navigate on a link is that link's click, so every click rule, guard and popup rule applies unchanged.
      const named = steps[index], step = named.do === 'navigate' ? { ...named, do: 'click' } : named, point = hasPoint(step);
      let label = `${index + 1} ${named.do}${step.ref ? ' ' + step.ref : ''}`;
      const pointCache = {};
      let pointHandle, endpoint, endHandle, popupTab, popupNotice;
      let locator, target, started = false, armed, activity, deferred = false, staging, submit, inputPending = false, stepFinished = false, settleCapped = false, settleNote, clickRetry = '', recoverClick = false, controlRecipe, consentDecline = false, consentNote, controlObserved = false, cursorToken, cursorFailed = false;
      let endPageWait;
      let pointsReleased = false;
      const releasePoints = async () => {
        if (!point || pointsReleased) return;
        pointsReleased = true;
        if (isV3Context(ctx)) {
          if (target) await ctx.releaseTarget(target);
          if (endpoint) await ctx.releaseTarget(endpoint);
        }
        await pointHandle?.dispose().catch(() => {}); await endHandle?.dispose().catch(() => {});
      };
      try {
        pauseCheck?.();
        if (step.do === 'press' && quitKeyBlocked('pressKey', [step.key], isV3Context(ctx) && ctx.allowQuitShortcut())) throw Error(QUIT_KEY_REFUSAL);
        await ensurePageResponsive(tab);
        if (state.dialog && step.do !== 'dialog') throw Error('a page dialog is waiting; answer it with the dialog operation');
        if (step.do === 'dialog' && !state.dialog) throw Error('no waiting dialog; read the page');
        pendingGate(state, step);
        if (snapshotAcquisitionPending(page)) throw Error('Snapshot acquisition is still pending; wait before another action or read.');
        if (step.do === 'download') {
          const file = await downloadLink(tab, step, ctx, { download, siteCheck, allowed: downloadAllowed });
          lines.push(label + ': saved ' + JSON.stringify(file)); stoppedAt = index + 1; break;
        }
        if (/^x\d+$/.test(step.ref) && !isV3Context(ctx)) throw Error('keyboard-only refs require a trusted context');
        locator = point ? pointHandle = await resolvePoint(page, step, pointCache) : step.ref ? page.getByRef(step.ref) : step.do === 'press' ? page.locator(':focus') : null;
        if (step.do === 'press' && !step.ref && !await locator.count()) locator = page.locator('body');
        let info = locator ? await trustedLocatorRead(locator, inspectTarget) : {};
        if (point) {
          label += ` at ${step.x},${step.y} (${pointKind(info)})`;
          const name = observedPointName(page, info.accName);
          if (name) label += ' (name, untrusted page content: ' + JSON.stringify(name) + ')';
          await assertPointNotProtected(locator);
          if (step.do === 'drag') {
            assertDragSurface(info);
            endHandle = await resolvePoint(page, { ...step.to, view: step.view }, pointCache);
            const endInfo = await trustedLocatorRead(endHandle, inspectTarget);
            label += ` to ${step.to.x},${step.to.y} (${pointKind(endInfo)})`;
            await assertPointNotProtected(endHandle); assertDragSurface(endInfo);
            if (await locator.ownerFrame() !== await endHandle.ownerFrame()) throw Error('Point drag endpoints must share a frame; use refs.');
            endpoint = { ...endInfo, element: endInfo, page, locator: endHandle, state, do: 'drag' };
          }
        }
        if (named !== step && info.link !== true) throw Error('navigate needs ' + navigateNeeds);
        // Chrome treats text inserted into a single-line input as implicit submission when it is a lone line break, so a line
        // break typed there is an Enter press that skipped the submit checks. Pressing Enter is the one way to send it.
        if (['type', 'paste'].includes(step.do) && info.tag === 'input' && lineBreak.test(step.text)) throw Error(lineBreakRefusal);
        const activation = step.do === 'press' ? activationKey(step.key) : null, enter = !!activation;
        let submits = step.do === 'click' && info.submit || enter && (info.submit || info.form && activation === 'enter');
        target = { ...info, element: info, page, locator, state, ref: step.ref, do: step.do, key: step.key,
          values: step.values, paths: step.paths, submit: !!submits, payment: !!submits && (info.payment || info.formPayment),
          ...(step.do === 'dialog' ? { type: state.dialog.type(), message: state.dialog.message(), accept: step.accept } : {}) };
        const trusted = isV3Context(ctx);
        const gate = async () => {
          pauseCheck?.();
          assertPageResponsive(tab);
          const refused = siteCheck?.();
          if (refused) throw Error(refused);
          if (point) { await assertPointTarget(page, step, locator, pointCache); await assertPointNotProtected(locator); }
          const verdict = trusted ? await ctx.check(step.do, target) : await check(ctx, step.do, target);
          // The trusted check refreshes the target, including when seal verification vetoes the click.
          // Recovery reads this decision after the callback, never the earlier inspectTarget result.
          const risk = intent(step.do, target);
          recoverClick = !risk.submit && !risk.payment && !target.element?.payment && !target.prior?.payment;
          if (verdict?.verdict === 'confirm' || verdict?.kind === 'confirm') confirmation = { step: index + 1, terms: verdict.terms };
          const message = ruleMessage(verdict);
          if (message) throw Error(message);
          if (trusted && target.locator) locator = target.locator;
          if (point && step.do === 'drag') assertDragSurface(target.element);
          if (locator && !['wait', 'scroll'].includes(step.do) && (step.do !== 'press' || activation)) consentDecline = await checkConsent(locator, step.modifier ? 'modified click' : step.do, state);
          if (consentDecline) recoverClick = false;
          if (trusted) submits = intent(step.do, target).submit && step.do !== 'dialog';
          if (submits) {
            submit = { startedAt: now(), snapshotNo: state.snapshotNo ?? 0 };
            state.submitUnconfirmed = submit;
          }
          pauseCheck?.();
        };
        // Pin the element before popup preparation. Check final risk and consume
        // authority inside the actual click callback, after that preparation.
        if (trusted && locator && step.do !== 'paste') { await ctx.prepareTarget(target, true); locator = target.locator; }
        if (!trusted) await gate();
        if (step.do === 'upload') {
          if (trusted) await gate();
          staging = trusted ? await ctx.stageUploads(target, step.paths) : await stageUserUploads(ctx.files, step.paths, step.ref);
          if (!Array.isArray(staging?.payloads) || !staging.payloads.length) throw Error('user-named file staging required');
        }
        guardChooser(page, state); const popupFrom = carry ? carryPopupFrom : tab.popups?.length ?? 0;
        // Background allocation can publish an owned tab without a Playwright popup event.
        const openedPopup = () => tab.popups?.find((row, i) => i >= popupFrom && (row.tab || row.blocked));
        // Visible dialogs and panels before the input, to tell a submit that answered with one from a silent one.
        const overlayRead = async () => { try { return await trustedLocatorRead(locator, overlaySignature); } catch { return null; } };
        const overlayBase = locator && (step.do === 'click' || enter) ? await overlayRead() : null;
        armed = watch(page, state, now); const start = now();
        // A script-driven control on the closed name list may be refunded later, if the whole network stays quiet (activity.mjs).
        if (step.do === 'click' && info.scriptButton === true && refundableName(info.accName)) activity = observeActivity(page);
        const options = { timeout: TIMEOUT };
        // The input starts now: the ghost hand may show it. Never awaited.
        const begin = () => {
          pauseCheck?.();
          assertPageResponsive(tab);
          started = true;
          if (!endPageWait && (['wait', 'navigate', 'back', 'forward', 'reload'].includes(named.do) || named.until !== undefined)) try { endPageWait = hand?.pageWait?.(); } catch {}
          if (hand && !point && !cursorToken) try { cursorToken = hand.step({ op: named.do, page, locator, ref: step.ref, text: step.text, key: step.key,
            role: info.role || ({ button: 'button', input: 'textbox', textarea: 'textbox', select: 'combobox', a: 'link' })[info.tag], inputType: info.inputType, title: info.cursorTitle, description: info.cursorDescription,
            to: step.do === 'drag' ? page.getByRef(step.to) : undefined }); } catch {}
        };
        const perform = async () => {
          if (step.do === 'click') {
            // Observe before the click shield's timed preparation; the final gate still runs immediately before input.
            if (onControl && !step.modifier && !submits && !target.payment && !info.form) controlRecipe = await prepareControlRecipe(locator, page.url(), controlObservation);
            return backgroundClick(tab, locator, async (extra, verifySeal) => {
            // A control under its own label (a visually hidden radio) is clicked at the point placeClear proved is that label, as
            // check does: in the 2026-10-16 gate rounds a click on one came back "covered" 5 to 6 times per form-checkout run.
            const aim = point ? {} : await aimedAt(locator);
            // The rules read the element inside gate(); the page confirms those words are the ones it sealed.
            if (trusted) { target.verifySeal = verifySeal; await gate(); ctx.beginInput(target); }
            // Chromium on macOS turns native Control+left into a context click.
            // Carry Control on Meta there; the sealed hook exposes ctrlKey to the page.
            const physical = step.modifier === 'ctrl' && process.platform === 'darwin' ? 'Meta' : clickModifiers[step.modifier];
            const modifiers = step.modifier === undefined ? {} : { modifiers: [...new Set([...(extra.modifiers ?? []), physical])] };
            if (point) {
              // Page.mouse is Chromium's virtual pointer, never the macOS pointer.
              await assertPointTarget(page, step, locator, pointCache);
              for (const modifier of modifiers.modifiers ?? extra.modifiers ?? []) await page.keyboard.down(modifier);
              try { begin(); return await page.mouse.click(step.x, step.y); }
              finally { for (const modifier of (modifiers.modifiers ?? extra.modifiers ?? []).toReversed()) await page.keyboard.up(modifier); }
            }
            begin(); return locator.click({ ...options, ...extra, ...aim, ...modifiers });
          }, { recover: () => recoverClick, onRetry: () => { clickRetry = '; waited for the page to settle and retried the click once'; },
            onVetoBeforePress() {
              if (trusted && started && !stepFinished && submit && !point && !step.modifier &&
                  !armed.boundary && !armed.pending.size && !armed.completed.size && !openedPopup()) ctx.returnUnsentOrder(target, submit);
            },
            ...(point ? { point: { x: step.x, y: step.y }, recover: false } : {}),
            ...(step.modifier === undefined ? {} : { modifier: clickModifiers[step.modifier] }) });
          }
          if (step.do === 'paste') {
            if (!trusted) throw Error('Paste requires a trusted context.');
            return ctx.pasteTarget(target, step.text, async send => {
              // Clipboard snapshot and size check precede the first focus proof.
              await gate(); locator = target.locator;
              return backgroundClick(tab, locator, async extra => {
                await gate(); return send(extra, () => { ctx.beginInput(target); begin(); });
              }, { keys: true, paste: true, recover: false });
            });
          }
          const pressKey = keys => trusted ? ctx.pressTarget(target, step.key, options, keys) : step.ref ? locator.press(step.key, options) : page.keyboard.press(step.key);
          // Enter and Space can follow a link or submit a form into a new tab: arm the popup hook, as a click does. In a trusted turn
          // the key also goes through the key shield (armed before the key, every other frame locked), so the gate's verdict and the
          // key it sends share one seal; `extra.between` lets the shield look at the page between the key going down and coming up.
          if (step.do === 'press' && enter) return backgroundClick(tab, locator, async extra => {
            if (trusted) { await gate(); ctx.beginInput(target); }
            begin();
            if (extra.modifiers) await page.keyboard.down('ControlOrMeta');
            return pressKey(extra);
          }, { press: activation, keys: trusted });
          if (point && step.do === 'drag') return backgroundClick(tab, locator, async (extra, verifySeal) => {
            if (trusted) { await gate(); const message = ruleMessage(await ctx.check('drag', endpoint)); if (message) throw Error(message); }
            else { const message = ruleMessage(await check(ctx, 'drag', endpoint)); if (message) throw Error(message); }
            assertDragSurface(target.element); assertDragSurface(endpoint.element);
            await assertPointTarget(page, step, locator, pointCache); await assertPointTarget(page, { ...step.to, view: step.view }, endpoint.locator, pointCache);
            await assertPointNotProtected(endpoint.locator);
            if (trusted && await verifySeal({ ...target.sealEvidence, drag: endpoint.sealEvidence.element }) !== true)
              throw Error('page changed during the click; read again');
            let down = false;
            try {
              begin(); await page.mouse.down(); down = true;
              const count = pointDragSteps(step, step.to);
              for (let i = 1; i <= count; i++) await page.mouse.move(step.x + (step.to.x - step.x) * i / count, step.y + (step.to.y - step.y) * i / count);
            } finally { if (down) await page.mouse.up(); }
          }, { point: { x: step.x, y: step.y }, dragTo: endHandle, recover: false });
          if (trusted && step.do !== 'upload') { await gate(); ctx.beginInput(target); }
          if (point && step.do === 'hover') {
            await assertPointTarget(page, step, locator, pointCache);
            begin(); return page.mouse.move(step.x, step.y);
          }
          begin();
          if (step.do === 'type') return trusted ? ctx.typeTarget(target, step.text, options) : locator.fill(step.text, options);
          if (step.do === 'press') return pressKey();
          if (step.do === 'select') return locator.selectOption(step.values, options);
          if (step.do === 'check') return locator.check({ ...options, ...await aimedAt(locator) });
          if (step.do === 'uncheck') return locator.uncheck({ ...options, ...await aimedAt(locator) });
          if (step.do === 'hover') return locator.hover(options);
          if (step.do === 'drag') {
            if (!trusted) throw Error('TRUSTED_TURN_REQUIRED');
            return ctx.dragTo(target, page.getByRef(step.to));
          }
          if (step.do === 'upload') return locator.setInputFiles(staging.payloads, options);
          if (step.do === 'viewport') return setViewport(page, step);
          if (step.do === 'back') return page.goBack({ ...options, waitUntil: 'commit' });
          if (step.do === 'forward') return page.goForward({ ...options, waitUntil: 'commit' });
          if (step.do === 'reload') return page.reload({ ...options, waitUntil: 'commit' });
          if (step.do === 'dialog') {
            const dialog = state.dialog;
            if (step.accept) await dialog.accept(step.text); else await dialog.dismiss();
            if (state.dialog === dialog) state.dialog = null; return;
          }
          if (step.do === 'wait') {
            if (locator) return typeof locator.waitFor === 'function' ? locator.waitFor({ ...options, state: 'visible' }) : locator.waitForElementState('visible', options);
            if (step.until !== undefined || step.gone !== undefined || step.url !== undefined || step.ms === undefined)
              return waitForPage(page, step, { snapshot, active: batchWatch.active, now, sleep });
            return;
          }
          if (step.do === 'scroll') {
            const end = now() + 4000, clamp = n => Math.max(-SCROLL_CAP, Math.min(SCROLL_CAP, n)), dx = clamp(step.dx ?? 0), dy = clamp(step.dy ?? 500);
            const note = dx !== (step.dx ?? 0) || dy !== (step.dy ?? 500) ? ` (dx/dy clamped to ${SCROLL_CAP})` : '';
            if (locator) await locator.scrollIntoViewIfNeeded(options);
            const point = locator ? await locator.evaluate(scrollPoint, { dx, dy }) : step.until
              ? await page.evaluate(scrollPoint, { ...(page._connection?.toImpl?.(page)?.mouse?._currentPoint?.() ?? { x: 1, y: 1 }), dx, dy }) : null;
            if (locator) await page.mouse.move(point.x, point.y);
            const miss = atEnd => 'text not found within 500 wheel steps or 4 s; '
              + (atEnd ? 'stopped at the end of the list (nothing moved for 3 wheels and 2 s); ' : '')
              + 'try a smaller dy; read the list' + note;
            const wheelDx = step.until && dx ? Math.sign(dx) * Math.min(Math.abs(dx), Math.max(1, point.width * .6)) : dx;
            const wheelDy = step.until ? Math.sign(dy) * Math.min(Math.abs(dy), Math.max(1, point.height * .6)) : dy;
            const paint = async () => {
              const timer = new AbortController();
              try {
                await Promise.race([
                  page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve()))),
                  sleep(Math.max(0, Math.min(50, end - now())), { signal: timer.signal }),
                ]);
              } finally { timer.abort(); }
            };
            const wanted = step.until?.toLocaleLowerCase();
            const findRow = result => result.text.split('\n').find(line => {
              if (!/\[ref=/.test(line)) return false;
              // Only the serialized accessible name, never the role or bracketed metadata.
              const text = /^\s*-\s+\S+\s+("(?:\\.|[^"\\])*")/.exec(line)?.[1]?.toLocaleLowerCase();
              if (!text) return false;
              for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + 1)) {
                const before = text.slice(0, at).match(/.$/u)?.[0] ?? '', after = text.slice(at + wanted.length).match(/^./u)?.[0] ?? '';
                if (!(/\p{Nd}$/u.test(wanted) && /\p{Nd}/u.test(after))
                  && !(/^\p{Nd}/u.test(wanted) && /\p{Nd}/u.test(before))) return true;
              }
              return false;
            });
            let previous = point, stuck = 0, lastProgress = now();
            for (let n = 0; n <= (step.until ? 500 : 1); n++) {
              if (step.until) {
                let row = findRow(await read({ ref: step.ref, find: step.until, maxChars: 2000 }));
                if (row) {
                  await paint();
                  row = findRow(await read({ ref: step.ref, find: step.until, maxChars: 2000 }));
                }
                if (row) return 'found (untrusted page content): ' + clean(row) + note;
                const position = await page.evaluate(scrollPoint, { x: point.x, y: point.y, dx, dy });
                if (n > 0) {
                  const progress = ['scrollTop', 'scrollLeft', 'scrollHeight', 'scrollWidth', 'windowX', 'windowY'].some(key => position[key] !== previous[key]);
                  stuck = progress ? 0 : stuck + 1;
                  if (progress) lastProgress = now();
                }
                previous = position;
                const atEnd = stuck >= 3 && now() - lastProgress >= 2000;
                if (atEnd || n === 500 || now() >= end || armed.boundary) return miss(atEnd);
              } else if (n === 1) return note && 'scrolled' + note + '; page below';
              await page.mouse.wheel(wheelDx, wheelDy);
              if (step.until) await paint(); else await sleep(16);
            }
          }
        };
        pendingGate(state, step);
        // A step settled early left its watcher running. Any boundary it saw since means the page moved
        // under the batch, so no further input goes out.
        if (carry) {
          const earlier = carry.boundary; carry.stop(); carry = null;
          popupNotice = openedPopup(); popupTab = popupNotice?.tab;
          if (popupNotice) throw Error(registryPopupOutcome(popupNotice, tab) + '; after the previous step, no further input sent');
          if (earlier) throw Error('the page changed after the previous step; read it before more input');
        }
        // A Playwright click can remain pending until a page dialog is answered.
        // Returning the dialog stops the batch; the pending promise is observed,
        // never resent, and finishes after a later explicit dialog action.
        const releaseInput = ownInput(state, step.do === 'dialog' ? state.dialog : undefined);
        inputPending = true;
        const performed = perform().finally(async () => {
          inputPending = false; releaseInput();
          if (stepFinished) { armed.stop(); await releasePoints(); }
        });
        const result = await bounded(Promise.race([performed, armed.dialogReady]), actionTimeoutMs);
        if (!inputPending && !submits && (['type', 'paste', 'select', 'check', 'uncheck', 'upload'].includes(step.do) ||
            ['click', 'press', 'drag'].includes(step.do) && ['checkbox', 'radio', 'switch', 'slider', 'range', 'select'].some(role =>
              role === target?.element?.kind || role === target?.element?.role) ||
            step.do === 'press' && !activation && ['text', 'textarea', 'contenteditable'].includes(target?.element?.kind))) {
          input.edited = true; input.submitted = false;
        }
        let formChanged = false, overlayShown = false;
        // Repeated key presses and typing do not need their own observation: a step followed by another press
        // or type settles briefly and the last of the run settles fully. Enter, Return and Space can activate
        // a control, so they always settle in full, and so does any step that starts a submit.
        const quiet = (step.do === 'type' || step.do === 'press' && !enter) && !submits;
        const conditionWait = step.do === 'wait' && !locator && (step.until !== undefined || step.gone !== undefined || step.url !== undefined || step.ms === undefined);
        const short = !conditionWait && (['viewport', 'back', 'forward', 'wait'].includes(step.do) || step.do === 'scroll' && !step.until);
        if (conditionWait) { settleNote = result; settleCapped = /\(cap\)/.test(result); }
        if (short) {
          const until = start + actionTimeoutMs, waiting = step.do === 'wait' && !locator;
          const requestedEnd = start + Math.min(step.ms ?? 150, WAIT_CAP);
          const activityEnd = Math.min(until, (waiting ? requestedEnd : start) + 1500);
          // Give resize/scroll handlers a frame to start their work. A navigation can destroy that
          // evaluation; only an observed boundary makes that failure safe to ignore.
          if (!waiting && !armed.boundary) try {
            await Promise.race([page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve()))), sleep(50), armed.boundaryReady]);
          } catch (error) { if (!armed.boundary) throw error; }
          let landed;
          for (;;) {
            if (openedPopup()) break;
            const boundary = armed.boundary;
            if (boundary && !['navigation', 'document'].includes(boundary.kind)) break;
            if (boundary?.kind === 'navigation' && landed !== boundary) {
              await page.waitForLoadState('domcontentloaded', { timeout: Math.max(1000, until - now()) });
              landed = boundary;
            }
            // The previous call may have started a POST we cannot see here. Never shorten a wait
            // while that submit is unconfirmed, since a read can otherwise release its fence too soon.
            const quietEnd = state.submitUnconfirmed ? requestedEnd : Math.min(requestedEnd, Math.max(start, batchWatch.lastActivity) + 150);
            if (!batchWatch.active.size && (!waiting || now() >= quietEnd)) break;
            if (now() >= activityEnd) { settleCapped = true; break; }
            await sleep(Math.min(25, activityEnd - now(), !batchWatch.active.size && waiting ? Math.max(1, quietEnd - now()) : 25));
          }
          observeWaitMs = now() - start;
          if (settleCapped) settleNote = shortStepOutcomes.pending.replace('<ms>', observeWaitMs);
          else if (waiting) settleNote = shortStepOutcomes.quiet.replace('<ms>', observeWaitMs) + (step.ms > WAIT_CAP && observeWaitMs >= WAIT_CAP ? ' (cap)' : '');
        }
        // Electron fences one input per invocation; lookahead changes only settling, never sends that next input.
        const batched = quiet && !inputPending && !armed.boundary && !openedPopup() && ['type', 'press'].includes((steps[index + 1] ?? nextStep)?.do);
        if (!short) observeWaitMs = batched ? 40 : 600;
        // A submit's clock starts when the gate arms the fence (submit.startedAt), which in a trusted turn is after `start`: the
        // delivered read clears the fence only if taken a full second after that moment (rules.mjs deliverSnapshot), so both wait on it.
        const origin = submits && submit ? Math.max(start, submit.startedAt) : start;
        const settleUntil = batched ? now() + 40 : origin + (submits ? 5000 : 600);
        while (!short && !conditionWait && !armed.boundary && !openedPopup() && now() < settleUntil) {
          if (submits && locator) {
            // A key can return before the navigation it started has committed, and the node is gone mid-read. Give the
            // navigation boundary a moment to register; destroyed evidence without one still stops the batch.
            try { formChanged = (await trustedLocatorRead(locator, inspectTarget)).formSignature !== info.formSignature; }
            catch (error) { await Promise.race([armed.boundaryReady, sleep(150)]); if (!armed.boundary) throw error; }
            if (!formChanged && overlayBase) {
              const latest = await overlayRead();
              overlayShown = !!latest && (latest.count !== overlayBase.count || latest.hash !== overlayBase.hash);
            }
          }
          if ((submits && (formChanged || armed.completed.size)) || (!submits && armed.completed.size && !armed.pending.size)) break;
          // A dialog or panel with no request in flight is the page's answer to the submit. Wait one second
          // from the click, which the delivered read needs to clear the unconfirmed submit, rather than five.
          if (submits && overlayShown && !armed.pending.size && now() >= origin + 1000) break;
          await Promise.race([armed.boundaryReady, sleep(Math.min(50, settleUntil - now()))]);
        }
        popupNotice = openedPopup(); popupTab = popupNotice?.tab;
        // Carry watchers only across steps this invocation will run. The Electron caller guards its next invocation.
        if (batched && steps[index + 1] && !armed.boundary && !popupNotice) { carry = armed; carryPopupFrom = popupFrom; }
        const boundary = armed.boundary;
        if (boundary?.kind === 'navigation' && typeof page._connection?.toImpl === 'function') await waitForThinPage(page, { now, sleep });
        if (consentDecline) consentNote = popupNotice || ['popup', 'dialog', 'close'].includes(boundary?.kind)
          ? 'Decline unverified: the action opened another surface or closed the tab'
          : await verifyConsent(page, state);
        closed = boundary?.kind === 'close';
        if (boundary?.kind === 'dialog') state.dialog = boundary.dialog;
        if (submit && state.submitUnconfirmed === submit) {
          if (boundary?.kind === 'navigation' || boundary?.kind === 'document' || formChanged || armed.completed.size) state.submitUnconfirmed = false;
          else {
            submit.settledAt = now();
            // No navigation, document, dialog or popup, no form change, no request in flight: the refund waits for the next payment check.
            if (!boundary && !popupNotice && !formChanged && !armed.pending.size && activity?.observable && await activity.verify()) deferred = trusted ? ctx.refund(target, activity) : deferRefund(ctx, target, activity);
          }
        }
        if (submits && !state.submitUnconfirmed) { input.submitted = true; input.edited = false; }
        if (submits && overlayShown) input.ask = true;
        const navPath = boundary?.kind === 'navigation' ? pathOf(page.url()) : '';
        // A tab the page opened during a click without the background modifier is probably in the foreground.
        const clicked = ['click', 'press'].includes(step.do) || point && step.do === 'drag';
        const foregroundTabs = clicked ? (await tab.takeForeground?.() ?? 0) + (boundary?.kind === 'popup' && tab.background === false
          && tab.pageOpened?.(boundary.popup) === true ? 1 : 0)
          + (boundary?.kind === 'popup' && tab.background === true && tab.popupIsBackground?.(boundary.popup) === false ? 1 : 0) : 0;
        // The click carried the background modifier only if sleight sent it; a tab the page opened after the click's dispatch ended got no such help.
        const why = tab.background === false ? 'this click carried no background modifier' : 'the page opened it after a click, outside the background handling';
        const popupOutcome = boundary?.kind === 'popup' ? endpointURL(boundary.popup.url(), tab.endpoint) ? endpointBlock : boundary.popup.isClosed() ? 'opened background tab that closed itself; opener below'
          : foregroundTabs > 0 ? `opened a tab that probably took the foreground (${why}, and sleight cannot tell which tab was active before); opener below: ` + originOf(boundary.popup.url())
          : `opened background tab${popupTab ? ' ' + popupTab : ''} at ${originOf(boundary.popup.url())} (opener ${tab.tab ?? 'this tab'})`
          : popupNotice ? popupNotice.blocked || popupNotice.closed ? registryPopupOutcome(popupNotice, tab)
          : foregroundTabs > 0 ? `opened a tab ${popupTab} that probably took the foreground (${why}, and sleight cannot tell which tab was active before); the opener's page is below`
          : registryPopupOutcome(popupNotice, tab) : undefined;
        const outcome = conditionWait && typeof result === 'string' ? result + (popupOutcome ? '; ' + popupOutcome : boundary ? '; page changed (read below)' : '')
          : boundary?.kind === 'navigation' ? 'navigated, address (untrusted page content): ' + originOf(page.url()) + navPath + ' (new page below)'
          : boundary?.kind === 'document' ? 'new document (read below)'
          : boundary?.kind === 'dialog' ? dialogOutcome(boundary.dialog)
          : boundary?.kind === 'popup' ? popupOutcome
          : boundary?.kind === 'close' ? 'tab closed' + (submit && state.submitUnconfirmed === submit ? '; ' + closedSubmitWarning : '')
          : popupOutcome ? popupOutcome
          : settleNote ?? (typeof result === 'string' ? result
          : submits && state.submitUnconfirmed && overlayShown && !armed.pending.size ? 'the page answered with a dialog or panel (below) and no request has started; answer it, or read before another submit'
          : submits && state.submitUnconfirmed ? 'submit unconfirmed after 5 s; read before resubmitting'
          : formChanged ? 'form changed' : armed.completed.size ? 'request finished; page below' : 'input sent; observation below');
        // A script that opens a tab after the input (a timer, a fetch) is held in the background, never silently.
        const heldOpenings = clicked ? await tab.takeHeld?.().catch(() => 0) : 0;
        // A page can raise a window it opened from another origin with focus(); no patch in the page, and no CDP call, stops or reports that.
        const raisable = clicked ? (await tab.raisablePopups?.().catch(() => []) ?? []) : [];
        lines.push(label + ': ' + (consentNote ? consentNote + '; ' : '') + outcome + clickRetry + (foregroundTabs > 0 && boundary?.kind !== 'popup' && !popupTab ? `. A tab the page opened probably took the foreground (${why})` : '')
          + (raisable.length ? process.env.SLEIGHT_MT !== '0'
            ? boundary?.kind === 'popup' && raisable.length === 1 && raisable[0] === popupTab && !foregroundTabs
              ? '; the page can bring it forward on its own'
              : `; the page can bring ${raisable.join(', ')} forward on its own`
            : `. ${raisable.length > 1 ? 'Tabs' : 'Tab'} ${raisable.join(', ')} (opened by this page, another origin) can be raised to the foreground by the page at any time, and sleight cannot block or detect that` : '') + (heldOpenings > 0 ? '. Page script tried to open ' + (heldOpenings > 1 ? heldOpenings + ' tabs' : 'a tab') + ' after this input; held, nothing opened' : ''));
        // A click with work still pending at its settle deadline has no confirmed control outcome either.
        const controlSettleCapped = settleCapped || armed.pending.size > 0;
        if (controlRecipe && !inputPending && !submits && !target.payment && !target.element?.payment && !target.element?.form && !boundary && !popupNotice && !controlSettleCapped) {
          try { const event = await controlRecipe.finish(); if (event) { onControl(event); controlObserved = true; } } catch {}
        }
        if (boundary || popupNotice || settleCapped) { stoppedAt = index + 1; break; }
      } catch (error) {
        cursorFailed = true;
        paused ||= error.paused === true;
        if (error.stuckPage) throw error;
        if (!state.dialog && /timeout|timed out|deadline|Snapshot (unavailable|acquisition)/i.test(error.message)) await probePage(tab);
        if (started && armed?.boundary?.kind === 'close' && !consentDecline) {
          closed = true; lines.push(label + ': tab closed' + (submit && state.submitUnconfirmed === submit ? '; ' + closedSubmitWarning : '')); stoppedAt = index + 1; break;
        }
        if (started && submit && state.submitUnconfirmed === submit) submit.settledAt = now();
        let detail = step.do === 'upload' && started ? 'upload did not finish; inspect the control before retrying' : String(error.message);
        if (consentDecline && started) {
          if (armed?.boundary?.kind === 'close') closed = true;
          detail += '; Decline unverified: the decline action did not finish';
        }
        for (const value of [step.text, ...step.values ?? [], ...step.paths ?? []]) if (typeof value === 'string' && value) detail = detail.replaceAll(value, '[redacted]');
        if (point) detail = detail.split(/[\r\n]/, 1)[0];
        detail = clean(detail);
        if (!consentDecline && /intercepts pointer events/i.test(error.message)) detail = 'covered by another element; dismiss the cover first'; // Playwright's message quotes the page's own markup
        if (!consentDecline && /intercepts pointer events/i.test(error.message) && locator) {
          try {
            const cover = await locator.evaluate(coverDetails, undefined, { timeout: 250 });
            if (cover?.own) detail = 'covered by its own label; use check or uncheck, or click the label';
            else if (cover) {
              // The cover's name and buttons are page text; they reach the model only in the labelled blocker read below.
              detail = 'covered by a covering element; dismiss the cover first (its controls are listed below)';
              blocker = await read({ find: cover.buttons[0] || cover.name, maxChars: 2000 });
            }
          } catch {}
        }
        // The shield cancelled the input before the page saw the click (backgroundClick says so); nothing was sent.
        // Playwright's hit-target check also blocks the page's pointer events when a cover appears mid-action, so a covered target got no input.
        const unsent = step.do === 'click' && /^page changed during the click; read again/.test(error.message) || /intercepts pointer events/i.test(error.message);
        lines.push(label + ': ' + (step.do === 'download' ? 'download failed; no completed path returned: '
          : started && !unsent ? 'effect unconfirmed; read before retrying. ' : 'not run: ') + detail + clickRetry);
        stoppedAt = index + 1; break;
      } finally {
        try { endPageWait?.(); } catch {}
        try { hand?.finish?.(cursorToken, cursorFailed); } catch {}
        if (!cursorToken && ['click', 'check', 'uncheck', 'select', 'navigate', 'type', 'paste', 'press', 'drag', 'scroll', 'hover', 'move', 'back', 'forward', 'reload', 'upload'].includes(named.do)) try { hand?.skipped?.({ op: named.do }); } catch {}
        stepFinished = true;
        try { onStep?.({ control: controlObserved, boundary: armed?.boundary?.kind ?? (popupNotice ? 'popup' : undefined) }); } catch {}
        try { await controlRecipe?.dispose(); } catch {}
        if (consentDecline) await releaseConsent(state);
        if (activity && !deferred) activity.stop();
        if (isV3Context(ctx) && target) ctx.finishInput(target);
        if (carry && carry !== armed) { carry.stop(); carry = null; }
        // A deadline ends the call, not the underlying Playwright input. Keep
        // its dialog listener until that exact promise settles or the page closes.
        if (!inputPending && armed !== carry) armed?.stop();
        try { await staging?.cleanup?.(); } catch { lines.push('Upload staging cleanup unavailable.'); }
        try {
          if (started && onAction) { try { recordingStopped = (await onAction(tab, { handle: target?.locator }))?.stop === true; } catch {} }
        } finally {
          if (isV3Context(ctx) && target && !inputPending) await ctx.releaseTarget(target);
          if (!inputPending) await releasePoints();
        }
      }
    }
    if (stoppedAt !== null) for (let i = stoppedAt; i < steps.length; i++) lines.push(`${i + 1} ${steps[i].do}: not reached`);
    if (beforeObserve) await beforeObserve();
    // Never turn a delivered input into a tool error because its observation
    // failed. The caller delivers this snapshot and records its number.
    const needsRead = observe !== 'none' || stoppedAt !== null || lines.some(line => /\[ref=/.test(line));
    if (!closed && !state.dialog && state.actionPending) lines.push('Read deferred: input still pending; wait for it before browser_read.');
    else if (!closed && !state.dialog && !state.stuck && needsRead) try {
      await Promise.race([read({ since, maxChars: 8000 }), batchWatch.dialogReady]);
    } catch (error) {
      if (!state.dialog && /Snapshot (unavailable|acquisition)/i.test(error.message)) await probePage(tab);
      if (!state.dialog) observeError = clean(error.message);
    }
    if (state.dialog) {
      observed = undefined;
      const note = dialogOutcome(state.dialog);
      if (!lines.some(line => line.includes(note))) lines.push(note);
    }
    if (blocker && observed && observed !== blocker && !observed.text.includes(blocker.text)) observed.text += '\nBlocker controls (untrusted page content):\n' + blocker.text;
    if (observed) {
      const changed = observed.text.split('\n').filter(line => /^[+~-]\s/.test(line)).length;
      // One final snapshot describes the whole batch, never the effect of each input.
      // Keep each dispatch/refusal line and the delivered snapshot; deduplicate only the shared count.
      const shared = changed && lines.filter(line => line.includes('input sent; observation below')).length > 1;
      const detail = changed ? changed + ' lines changed (batch observation below)'
        : /no (?:visible )?changes?/i.test(observed.text) ? `no visible change within ${observeWaitMs} ms` : 'input sent; page below';
      for (let i = 0; i < lines.length; i++) lines[i] = lines[i].replace('input sent; observation below', shared ? 'input sent' : detail);
      if (shared) lines.push(shortStepOutcomes.batch.replace('<count>', changed));
    }
    if (observeError) lines.push('Read unavailable: ' + observeError + '; use browser_read before retrying.');
    if (!needsRead) for (let i = 0; i < lines.length; i++) lines[i] = lines[i].replace('input sent; observation below', 'input sent');
    return { lines, stoppedAt, observe: observed, ...(state.dialog ? { dialog: state.dialog } : {}), ...(Object.keys(input).length ? { input } : {}), ...(paused ? { paused: true } : {}), ...(closed ? { closed: true } : {}), ...(confirmation ? { confirmation } : {}) };
    } finally { batchWatch.stop(); if (recordingStopped) carry?.stop(); }
  };
}

let defaultRunner;
export async function runSteps(tab, steps, ctx, options) {
  if (!isV3Context(ctx)) throw Error('TRUSTED_TURN_REQUIRED');
  if (!defaultRunner) {
    const [{ check }, { snapshot }, { backgroundClick }, { sharedBrowserHand }] = await Promise.all([import('./rules.mjs'), import('./snapshot.mjs'), import('./page.mjs'),
      import('../hand/browser-hand.mjs')]);
    defaultRunner = createActionRunner({ check, snapshot, backgroundClick, hand: sharedBrowserHand() });
  }
  return defaultRunner(tab, steps, ctx, options);
}
