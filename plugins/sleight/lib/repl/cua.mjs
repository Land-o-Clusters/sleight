// Sleight's native app API. Importing this module does not inspect the desktop.
import { inspect } from 'node:util';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createMacClipboardPreserver, isClipboardChord, strictTextRefusal } from '../mac-driver/preserve.mjs';
import { createIntentVerbs, parseTree, TEXT_ROLES, valueOf, VERB_NAMES } from './intent-verbs.mjs';
import { createPlanRunner } from './plan-runner.mjs';
import { verifyWindowIdentity } from './identity.mjs';
import { MAC_API_ALIASES, normalizeMacAction, apiMisuse, validateMacRead, validateMacAcquisition } from './arguments.mjs';
import { documentReadText } from './document-read.mjs';
import { nativeListPicker } from './helper-runtime.mjs';
import { completeTabRead, safariTabAppeared, safariTabDeparture } from './safari-tab-transition.mjs';

export const TRUNCATED_READ_NOTICE = 'sleight: this read is truncated. See the window with await app.getScreenshot().';
export const MAC_HANDLE_LINE = 'Handle: keep the app variable returned by cua.getApp for later calls.';
export const MAC_WINDOW_CLOSED_NOTICE = 'sleight: window closed.';
export const MAC_APP_QUIT_NOTICE = 'sleight: app quit.';
export const MAC_LATE_WINDOW_NOTICE = 'New window since the last action: <title> (id <id>)';
export const MAC_NEW_WINDOW_NOTICE = 'New app window: <title>, windowId=<id>.';
export const MAC_WINDOW_APPEARED_NOTICE = 'Window <title> (id <id>) appeared <ms> ms after the input.';
export const MAC_KEYS_FOLLOWED_NOTICE = 'The keys went to the window that the last input opened, not to this one.';
export const MAC_DIALOG_NOTICE = 'This app showed a dialog (id <id>) with <title>. Its parent is unknown. It may block input to window <source>. To read its message and numbered buttons without answering, run await cua.getApp({ windowId: "<id>" }).';
export const MAC_WINDOW_SHOWN_AGAIN_NOTICE = 'Window <title> (id <id>) was shown again.';
export const MAC_TAB_COUNT_NOTICE = 'Browser tab count <before> to <after>.';
export const MAC_MENU_PRESS_NOTICE = 'Menu pressed via AX.';
export const MAC_IGNORED_WRITE_NOTICE = 'sleight: field <n> still shows what it did before setValue. If nothing submitted it, click it, then typeText.';
export const MAC_SLIDER_WRITE_NOTICE = 'sleight: slider <n> reads <now>, not <wanted>. Use its increment or decrement action.';
// The line for a setValue the next read shows the app didn't take. It costs no read of its own.
function ignoredWrite(number, was, now, value) {
  if (!was || !now || was.role !== now.role || was.label !== now.label) return undefined;
  const plain = text => String(text).replace(/\s+/g, ' ').trim(), shown = valueOf(now);
  // The page supplies the value, so only a number is printed.
  if (now.role === 'slider') return shown === '' || !Number.isFinite(Number(shown)) || Number(shown) === Number(value) ? undefined :
    MAC_SLIDER_WRITE_NOTICE.replace('<n>', number).replace('<now>', Number(shown)).replace('<wanted>', Number(value));
  return TEXT_ROLES.has(now.role) && plain(shown) !== plain(value) && shown.length < 200 && shown === valueOf(was) ? MAC_IGNORED_WRITE_NOTICE.replace('<n>', number) : undefined;
}

const invalid = () => { throw Object.assign(Error('INVALID_PARAMS'), { code: 'INVALID_PARAMS' }); };
// wt1: one level below Safari's web area (6), two below Firefox's (5).
export const OPEN_PROBE_DEPTH = 7;
const optionsOf = value => {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value;
};
const targetOf = (value, focused = false) => {
  if (Number.isSafeInteger(value) && value >= 0) return value;
  if (Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)) return value;
  if (focused && value && typeof value === 'object' && Object.keys(value).length === 1 && value.focused === true) return { focused: true };
  if (value && typeof value === 'object' && Object.keys(value).length === 1 &&
      ['id', 'label', 'line'].some(key => typeof value[key] === 'string' && value[key].length)) return value;
  return invalid();
};

export function createCua({ request: driverRequest, write, emitImage, observe = () => {}, platform = 'win32', helpers,
  writeRead = write, writeVerbEffect = (_, line) => write(line), stopVerb = () => {}, cellDialogs = () => {},
  // gopen3 design 3.1: open on the gate's open step. False until the conversion adapters carry the step.
  gatedOpen = false }) {
  const personPauses = new WeakSet();
  function personPause(note) {
    const pause = Object.assign(Error(note), { code: 'PERSON_PAUSED' });
    personPauses.add(pause);
    return pause;
  }
  if (!['darwin', 'win32'].includes(platform)) throw Error('PLATFORM');
  // A scroll can replace every visible row without editing the list. This only
  // suppresses display comparisons. The driver's cut flag still governs actions.
  const sliced = reply => reply.truncated === true && /^sleight: list \d+, \d+\/\d+ rows\. Scroll for more\.$/m.test(reply.text);
  const verify = (expected, observed) => verifyWindowIdentity(expected, observed, platform);
  const readOptions = options => {
    if (platform !== 'darwin') return {};
    const params = {};
    for (const [key, min, max] of [['depth', 0, 64], ['budgetMs', 1, 30000]]) {
      if (options[key] !== undefined) {
        if (!Number.isInteger(options[key]) || options[key] < min || options[key] > max) return invalid();
        params[key] = options[key];
      }
    }
    // Parent-only display preference; the runtime strips it before native IPC.
    if (options.disableDiffing === true) params.disableDiffing = true;
    return params;
  };
  const handles = new WeakSet(), actionResults = new WeakSet();
  // A receipt can witness the latest input even when the cell holds another app handle.
  const inputMarks = new WeakMap();
  let lastInput, inputsInFlight = 0, rowCommit;
  const pendingReads = new Map();
  const windowsAcquisitions = new Map();
  // An intent verb's own reads and inputs carry its name to the parent ledger. Its action replies stay quiet: the
  // verb prints one effect line and the cell ends with the ordinary displayed read.
  const verbScope = new AsyncLocalStorage();
  const planScope = new AsyncLocalStorage();
  const verbReleases = new Set();
  let verbIds = 0;
  const strictText = platform === 'darwin' ? createMacClipboardPreserver({
    dispatchPaste: (target, ...args) => target.paste(...args),
    dispatchPressKey: (target, ...args) => target.pressKey(...args),
  }) : undefined;
  const captureOptions = options => {
    if (platform !== 'darwin') return {};
    const params = {};
    for (const [key, values] of [['format', ['png', 'jpeg']], ['scale', ['pixel', 'point']]]) {
      if (options[key] !== undefined) {
        if (!values.includes(options[key])) return invalid();
        params[key] = options[key];
      }
    }
    return params;
  };
  let incarnation = 0;
  // A quiet read of a dialog leaves its entry false until we show it or print its notice.
  const told = new Map(), dialogKey = ({ window }) => JSON.stringify([window?.pid, window?.processStart]);
  function shown(reply) {
    const list = told.get(dialogKey(reply)), id = reply.window?.windowId;
    if (list?.has(id)) {
      list.set(id, true);
      cellDialogs()?.notes.delete(dialogKey(reply) + id);
    }
  }
  function tellDialogs(reply) {
    const { openDialogs } = reply;
    delete reply.openDialogs;
    const key = dialogKey(reply), before = told.get(key), now = new Map(), cell = cellDialogs();
    if (cell && /^sent-/.test(reply.delivery)) for (const notice of before?.values() ?? []) cell.inputs.add(notice);
    if (!Array.isArray(openDialogs)) return;
    for (const { windowId, title } of openDialogs) {
      if (typeof title !== 'string' || !/^[1-9][0-9]*$/.test(windowId)) continue;
      const self = windowId === reply.window?.windowId;
      let notice = before?.get(windowId);
      if (!self && !notice) {
        const clean = title.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 256);
        notice = { label: clean.trim() ? 'title ' + JSON.stringify(clean) : 'no title' };
        const line = MAC_DIALOG_NOTICE.replaceAll('<id>', windowId).replace('<source>', reply.window?.windowId ?? '?')
          .replace('<title>', () => notice.label);
        if (cell) cell.notes.set(key + windowId, line);
        else write(line);
      }
      now.set(windowId, notice);
    }
    if (cell && before) for (const [id, notice] of before) {
      if (!notice?.label || now.has(id)) continue;
      const sent = cell.inputs.has(notice);
      cell.notes.set(key + id, `Dialog (id ${id}) with ${notice.label} is no longer in the on-screen list. ` +
        (sent ? "An input in this call may have answered it. Don't open that id. Check the app's window and go on." : "Don't open that id."));
    }
    told.set(key, now);
  }
  async function request(method, params, metadata) {
    let reply;
    try {
      reply = await driverRequest(method, params, metadata);
      if (platform === 'darwin' && reply?.unhealthy === true)
        throw Object.assign(Error('DRIVER_UNHEALTHY'), { code: 'DRIVER_UNHEALTHY', unhealthy: true });
    } catch (error) {
      if (platform === 'darwin' && error.unhealthy === true) incarnation++;
      throw error;
    }
    if (platform === 'darwin' && reply?.window && (reply.openDialogs || reply.delivery)) tellDialogs(reply);
    if (!Array.isArray(reply?.notices)) return reply;
    // A guard may suppress its read's tree. Automatic input still needs a receipt.
    const { notices, ...result } = reply;
    for (const notice of notices) if (typeof notice === 'string') write(notice);
    return result;
  }
  function readResult(result, options = {}, openProbe = false) {
    if (typeof result?.text !== 'string' || typeof result.window?.windowId !== 'string' ||
        typeof result.window?.processStart !== 'string' ||
        platform === 'darwin' && (!Number.isSafeInteger(result.readId) || result.readId < 1)) throw Error('DRIVER_PROTOCOL');
    observe(result.window);
    const text = result.text, supplement = platform === 'darwin' ? documentReadText(result) : '';
    if (options.emit !== false) {
      writeRead(text, result.window.windowId);
      shown(result);
      if (supplement) write(supplement);
    }
    // A read cut only because it has no web page says so in its own text (DriverTree.swift).
    if (!openProbe && platform === 'darwin' && result.truncated === true && !/^sleight: no web page in this read/m.test(text)) write(TRUNCATED_READ_NOTICE);
    return text;
  }
  // A screenshot reaches the model only as an image item. Its object prints as a
  // short marker in JSON and inspect, so a cell that names it never prints its bytes.
  const screenshots = new WeakSet(), captures = new WeakSet();
  const markScreenshot = value => {
    if (value && typeof value === 'object' && !screenshots.has(value)) {
      screenshots.add(value);
      for (const key of ['toJSON', inspect.custom]) Object.defineProperty(value, key, { value: () => '[screenshot]', configurable: true });
    }
    return value;
  };
  async function captureResult(result, options) {
    if (result.screenshot) {
      markScreenshot(result.screenshot);
      if (options.emit !== false) {
        if (platform === 'darwin' && typeof result.capture?.note === 'string') write(result.capture.note);
        await emitImage(result.screenshot);
        shown(result);
      }
      return result.screenshot;
    }
    if (!result.capture || typeof result.capture.note !== 'string') throw Error('DRIVER_PROTOCOL');
    if (options.emit !== false) write(result.capture.note);
    return null;
  }
  function appFor(result, options) {
    const observed = { ...result.window };
    verify(observed, observed);
    if (!Number.isSafeInteger(result.readId) || result.readId < 1) throw Error('DRIVER_PROTOCOL');
    readResult(result, options);
    if (platform === 'darwin' && options.emit !== false) write(MAC_HANDLE_LINE);
    const identity = { windowId: observed.windowId, processStart: observed.processStart };
    const readKey = JSON.stringify([identity.windowId, identity.processStart]);
    const acquiredIn = incarnation;
    // A second getApp owns the new map, even if Windows reused the same HWND.
    if (platform === 'win32') windowsAcquisitions.set(readKey, identity);
    let latestRead = result.readId;
    let cut = sliced(result);
    let latestText = result.text, textReadId = result.readId, latestComplete = completeTabRead(result), helperLock, previousClick, verbLock;
    const writes = new Map();
    const noteWrites = text => {
      const trees = new Map(), rows = tree => trees.get(tree) ?? trees.set(tree, parseTree(tree).byNumber).get(tree);
      for (const [number, { before, value }] of writes) {
        const line = ignoredWrite(number, rows(before).get(number), rows(text).get(number), value);
        if (line) write(line);
      }
      writes.clear();
    };
    const failHelper = error => {
      const helper = helpers?.current();
      if (helper) helper.error ??= error;
      throw error;
    };
    const call = async (method, params = {}, metadata) => {
      if (helperLock && helpers.current() !== helperLock) throw Error('REPL_BUSY');
      if (acquiredIn !== incarnation || platform === 'win32' && windowsAcquisitions.get(readKey) !== identity)
        throw Object.assign(Error('APP_HANDLE_EXPIRED'), { code: 'APP_HANDLE_EXPIRED' });
      // A verb's reads must describe its own inputs: other calls on this handle wait for it to finish.
      const verb = verbScope.getStore();
      if (verb?.owner.name === 'open' && method === 'pressKey' && ['super+t', 'super+l'].includes(params.args?.[0]))
        verb.owner.command = true;
      if (verb?.owner.name === 'open' && method === 'verbQuery' &&
          (params.rung === 'open-publish' || params.kind === 'rendererHold' && params.phase === 'end'))
        verb.owner.closed = true;
      if (verbLock && verb?.owner !== verbLock) throw Error('REPL_BUSY');
      const plan = planScope.getStore();
      // A receipt without a tree must not inherit the preceding rung's screen.
      if (plan && method !== 'verbQuery') {
        plan.read = undefined;
        if (params.depth === undefined) metadata = { ...metadata, planRead: true };
      }
      // The inline display still owns the handle lock. It is an ordinary visible post-read
      // so the parent can serve the published landing just as it does outside the verb.
      if (verb && !(verb.display && method === 'getAXState'))
        metadata = { ...metadata, verb: verb.owner.name, verbId: verb.owner.id, verbArgs: verb.owner.args, basis: verb.owner.basis };
      let reply;
      try { reply = await request(method, { ...identity, ...params }, metadata); }
      catch (error) {
        if (platform === 'darwin' && error.delivery === 'not-sent' && Number.isSafeInteger(error.readId) && error.readId > 0)
          latestRead = error.readId;
        throw error;
      }
      if (metadata?.refusalRead && reply?.refusalReadUnavailable === true) return reply;
      if (reply?.closedLastWindow) {
        const key = dialogKey({ window: observed });
        told.get(key)?.delete(observed.windowId);
        cellDialogs()?.notes.delete(key + observed.windowId);
      }
      if (reply?.closedLastWindow && reply.remainingWindows)
        write('Remaining window IDs: ' + (reply.remainingWindows.join(', ') || 'none'));
      if (['getAXState', 'getScreenshot', 'getAXStateAndScreenshot'].includes(method) && !reply?.window && reply?.closedLastWindow !== true) throw Error('DRIVER_PROTOCOL');
      if (reply?.window) { verify(observed, reply.window); observe(reply.window); }
      if (platform === 'darwin' && Array.isArray(reply?.newWindows)) {
        for (const window of reply.newWindows) {
          if (typeof window?.title !== 'string' || typeof window?.windowId !== 'string' || !/^[1-9][0-9]*$/.test(window.windowId)) continue;
          if (told.get(dialogKey(reply))?.has(window.windowId)) continue;
          const after = Number.isSafeInteger(window.afterMs) && window.afterMs >= 0 && window.afterMs <= 5000;
          const template = window.shownAgain === true ? MAC_WINDOW_SHOWN_AGAIN_NOTICE :
            window.attributed === true && after ? MAC_WINDOW_APPEARED_NOTICE :
              window.attributed === undefined && reply.newWindowsSinceLastAction ? MAC_LATE_WINDOW_NOTICE : MAC_NEW_WINDOW_NOTICE;
          write(template.replace('<id>', window.windowId).replace('<ms>', after ? String(window.afterMs) : '')
            .replace('<title>', JSON.stringify(window.title.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 256))));
        }
      }
      if (platform === 'darwin' && Array.isArray(reply?.tabCount) && reply.tabCount.length === 2 &&
          reply.tabCount.every(count => Number.isSafeInteger(count) && count > 0) && reply.tabCount[1] === reply.tabCount[0] + 1)
        write(MAC_TAB_COUNT_NOTICE.replace('<before>', String(reply.tabCount[0])).replace('<after>', String(reply.tabCount[1])));
      if (typeof reply?.text === 'string') {
        latestText = reply.text; textReadId = reply.readId; latestComplete = completeTabRead(reply);
        cut = sliced(reply);
        if (cut) writes.clear(); else noteWrites(latestText);
      }
      // Only the parent has the receipt needed to certify a current, settled observation.
      if (metadata?.planRead && (reply?.closedLastWindow || reply?.planRead === true &&
          (method === 'getAXState' || reply.readId > params.readId))) plan.read = reply;
      return reply;
    };
    const app = {
      async getAXState(options) {
        options = optionsOf(options);
        const params = readOptions(options);
        if (pendingReads.get(readKey)?.refusalRead) pendingReads.delete(readKey);
        latestRead = undefined;
        const result = await call('getAXState', params, platform === 'darwin'
          ? { postRead: pendingReads.has(readKey), emitsText: options.emit !== false } : undefined);
        if (result?.closedLastWindow === true) {
          pendingReads.delete(readKey);
          if (!result.alreadyReported) write(result.appQuit === true ? MAC_APP_QUIT_NOTICE : MAC_WINDOW_CLOSED_NOTICE);
          return '';
        }
        const state = readResult(result, options); latestRead = result.readId;
        pendingReads.delete(readKey);
        if (platform === 'darwin' && result.automaticScreenshot === true) await captureResult(result, options);
        return state;
      },
      async getScreenshot(options) {
        options = optionsOf(options);
        const result = await call('getScreenshot', captureOptions(options));
        return captureResult(result, options);
      },
      async getAXStateAndScreenshot(options) {
        options = optionsOf(options);
        const params = { ...readOptions(options), ...captureOptions(options) };
        if (pendingReads.get(readKey)?.refusalRead) pendingReads.delete(readKey);
        latestRead = undefined;
        const result = await call('getAXStateAndScreenshot', params, platform === 'darwin'
          ? { emitsText: options.emit !== false } : undefined);
        const state = readResult(result, options);
        const screenshot = await captureResult(result, options); latestRead = result.readId;
        pendingReads.delete(readKey);
        const capture = { state, screenshot }; captures.add(capture);
        return capture;
      },
    };
    const refresh = app.getAXState;
    const action = async (method, args, selectOption, openCleanup = false) => {
      // A second Return reopens the editor. Share the actual commit receipt only with the next
      // plain Return on this handle in this cell. A verb's own keys always go through.
      const commit = rowCommit;
      rowCommit = undefined;
      if (commit?.app === app && method === 'pressKey' && args.length === 1 && /^return$/i.test(args[0]) &&
          !verbScope.getStore() && !helpers?.current() && acquiredIn === incarnation) return commit.result;
      // The parent checks registration before the retained read, including when
      // an earlier read failed and this handle has no current read ID.
      const clickLine = method === 'click' && typeof args[0] === 'number' && helpers
        ? helpers.kit.elements(latestText).get(args[0]) : undefined;
      previousClick = undefined;
      const before = latestText;
      const cutBefore = cut;
      const tabWindow = observed.bundleId === 'com.apple.Safari' && observed.windowIdentifier;
      const departure = tabWindow && latestComplete && !verbScope.getStore() && method === 'pressKey' && args.length === 1 &&
        /^(?:super|cmd|command|meta)\+t$/i.test(args[0]) && safariTabDeparture(before, tabWindow);
      const prior = lastInput, mark = {};
      if (platform === 'darwin') { lastInput = mark; inputsInFlight++; }
      let result;
      try {
        result = await call(method, { args, readId: latestRead, ...selectOption === undefined ? {} : { selectOption },
          ...openCleanup ? { openCleanup: true } : {} });
        if (platform === 'darwin' && result?.delivery !== 'not-sent' && result && typeof result === 'object') inputMarks.set(result, mark);
        if (result?.delivery === 'not-sent' && lastInput === mark) lastInput = prior;
      } catch (error) {
        if (error.delivery === 'not-sent' && lastInput === mark) lastInput = prior;
        const queuedRead = pendingReads.get(readKey);
        const unresolvedFill = method === 'setValue' && verbScope.getStore()?.owner.name === 'fill' &&
          error.code === 'ACTION_UNCONFIRMED' && error.delivery !== 'not-sent' &&
          error.unhealthy !== true && error.personTookOver !== true;
        if (unresolvedFill) pendingReads.set(readKey, { refresh });
        if (error.boundFirefoxClick === true)
          pendingReads.set(readKey, { refresh: () => refresh({ disableDiffing: true }) });
        if (error.boundOutcomeRead === true && !pendingReads.has(readKey))
          pendingReads.set(readKey, { refresh: () => refresh({ disableDiffing: true }) });
        // Preserve the observation an earlier input already queued for this window.
        if (error.refusalRead === true && (!queuedRead || queuedRead.refusalRead)) pendingReads.set(readKey, { refusalRead: true, refresh: async () => {
          const result = await call('getAXState', {}, { emitsText: true, refusalRead: true });
          if (result.refusalReadUnavailable === true) return;
          readResult(result, { disableDiffing: true });
          latestRead = result.readId;
        } });
        if (departure && error.tabCleanupRead === true && error.unhealthy === true &&
            error.delivery === 'sent-unverified' && error.personTookOver === false) {
          // Keep the failed action and expired handle. At cell end the ordinary read path
          // can retire/recover the helper and inspect only the original window.
          pendingReads.set(readKey, { refresh: async () => {
            if (inputsInFlight !== 0 || lastInput !== mark) return;
            const reply = await request('getAXState', identity, { emitsText: true });
            verify(observed, reply.window);
            if (inputsInFlight !== 0 || lastInput !== mark ||
                reply.reused === true || reply.requiresRead === true || reply.personTookOver === true ||
                reply.tabRecoveryUnconfirmed === true ||
                !Number.isSafeInteger(reply.readId) || reply.readId <= latestRead ||
                !safariTabAppeared(reply, tabWindow, departure)) return;
            write(MAC_TAB_COUNT_NOTICE.replace('<before>', '1').replace('<after>', '2'));
            readResult(reply);
            write(`Read window: await cua.getApp({windowId: ${JSON.stringify(identity.windowId)}}).`);
          } });
        }
        throw error;
      } finally { if (platform === 'darwin') inputsInFlight--; }
      // Later keys can submit or replace the value, so the next read no longer speaks for the write.
      if (['pressKey', 'typeText', 'paste'].includes(method)) writes.clear();
      else if (platform === 'darwin' && method === 'setValue' && result) {
        // The parent says which row the write went to, in the worker’s numbering.
        const number = result.writeRow;
        delete result.writeRow;
        if (!cutBefore && !cut && Number.isSafeInteger(number) && /^sent-/.test(result.delivery) && verbScope.getStore()?.owner.name !== 'open') {
          writes.set(number, { before, value: args[1] });
          if (typeof result.text === 'string') noteWrites(result.text);
        }
      }
      if (platform === 'darwin' && result?.delivery !== 'not-sent') pendingReads.set(readKey, { refresh });
      if (platform === 'darwin' && result?.semantics === 'menu-accessibility') write(MAC_MENU_PRESS_NOTICE);
      if (platform === 'darwin' && ['click', 'doubleClick', 'rightClick'].includes(method) &&
          result?.delivery === 'sent-unverified' && result.note === 'The picker closed before the next click.') write(result.note);
      if (result?.keysFollowed === true) write(MAC_KEYS_FOLLOWED_NOTICE);
      if (platform === 'darwin' && method === 'setValue' && result?.delivery === 'sent-unverified' &&
          result.valueReadback === 'uncommitted' && typeof result.note === 'string') write(result.note);
      if (typeof clickLine === 'string' && result?.delivery !== 'not-sent') previousClick = { number: args[0], line: clickLine };
      if (typeof result?.text === 'string') {
        if (!result.tabCount && departure && inputsInFlight === 0 && lastInput === mark &&
            Number.isSafeInteger(result.readId) && result.readId > latestRead &&
            result.personTookOver !== true && result.focusChanged !== true &&
            ['sent-verified', 'sent-unverified'].includes(result.delivery) && safariTabAppeared(result, tabWindow, departure))
          write(MAC_TAB_COUNT_NOTICE.replace('<before>', '1').replace('<after>', '2'));
        latestRead = undefined; readResult(result, { emit: !verbScope.getStore() }); latestRead = result.readId; pendingReads.delete(readKey);
      }
      else if (platform === 'darwin' && Number.isSafeInteger(result?.readId) && result.readId > 0) latestRead = result.readId;
      if (Array.isArray(result?.limits) && result.limits.length)
        write(JSON.stringify({ action: method, route: result.route, confirmation: result.confirmation, limits: result.limits }));
      if (platform === 'darwin' && method === 'typeText' && result?.textAlreadyPresent === true)
        write('sleight: The full text is already present.');
      if (platform === 'darwin' && result && typeof result === 'object') actionResults.add(result);
      if (platform === 'darwin' && result?.personPaused === true) throw personPause(result.note);
      if (method === 'pressKey' && verbLock?.name === 'fill' && verbScope.getStore()?.owner === verbLock &&
          lastInput === mark && /^sent-/.test(result?.delivery)) rowCommit = { app, result };
      return result;
    };
    for (const method of ['click', 'doubleClick', 'rightClick', 'scroll', 'selectText', 'setValue', 'performSecondaryAction']) {
      app[method] = async (target, ...args) => action(method, [targetOf(target, platform === 'darwin' && ['click', 'setValue', 'selectText'].includes(method)), ...args]);
    }
    for (const method of ['typeText', 'paste', 'pressKey']) {
      app[method] = async (text, ...args) => {
        if (typeof text !== 'string') return invalid();
        return action(method, [text, ...args]);
      };
    }
    app.drag = async (from, to, ...args) => action('drag', [targetOf(from), targetOf(to), ...args]);
    if (platform === 'darwin') {
      for (const method of ['getAXState', 'getScreenshot', 'getAXStateAndScreenshot']) {
        const original = app[method];
        app[method] = (...args) => {
          try { validateMacRead(method, args); return original(...args).catch(failHelper); }
          catch (error) { return failHelper(error); }
        };
      }
      for (const method of ['click', 'doubleClick', 'rightClick', 'scroll', 'selectText', 'setValue',
        'performSecondaryAction', 'typeText', 'paste', 'pressKey', 'drag', 'hover']) {
        app[method] = async (...input) => {
          try {
            const normalized = normalizeMacAction(method, input);
            return await action(normalized.method, normalized.args);
          } catch (error) { return failHelper(error); }
        };
      }
      // Aliases exist only in source preflight, before relay policy inspection.
      const pickFromList = helpers && nativeListPicker({ app, ...helpers, text: () => latestText, clicked: () => previousClick,
        lock(owner) {
          if (helperLock) throw Error('REPL_BUSY');
          helperLock = owner; return () => { helperLock = undefined; };
        } });
      if (pickFromList) app.pickFromList = pickFromList;
      // Intent verbs call the primitives captured here, so a reassigned handle method can't stand in for one.
      // Each input takes the primitive's own path (argument checks, clipboard chords, relay and driver policy).
      const primitive = Object.fromEntries(['click', 'setValue', 'selectText', 'typeText', 'pressKey', 'performSecondaryAction']
        .map(name => [name, app[name]]));
      // The verb can compute targets from its own quiet read. Only the
      // ordinary display at the end of the cell changes the printed numbers.
      const verbRead = async (waitMs = 0, depth) => {
        const previous = latestRead; latestRead = undefined;
        const params = verbScope.getStore()?.owner.name === 'waitFor' ? { liveWaitMs: waitMs } : {};
        if (depth !== undefined) params.depth = depth;
        const result = await call('getAXState', params, { postRead: false, emitsText: false });
        if (result?.closedLastWindow === true) {
          pendingReads.delete(readKey);
          if (!result.alreadyReported) write(result.appQuit === true ? MAC_APP_QUIT_NOTICE : MAC_WINDOW_CLOSED_NOTICE);
          return { text: '', closedLastWindow: true };
        }
        const state = readResult(result, { emit: false }, depth === OPEN_PROBE_DEPTH); latestRead = result.readId;
        return { text: state, bundleId: observed.bundleId, truncated: result.truncated,
          incompleteSubtrees: result.incompleteSubtrees, fresh: freshVerbRead(result, previous) };
      };
      // The parent's C1 queries about this window's newest read (runtime-select.mjs verbQuery).
      const query = params => call('verbQuery', { ...params, readId: latestRead });
      const displayed = new WeakSet();
      const displayOpen = async result => {
        if (displayed.has(result)) return;
        displayed.add(result);
        if (gatedOpen) pendingReads.set(readKey, { refresh });
        try { await refresh(); }
        catch (error) {
          pendingReads.delete(readKey);
          write(`sleight: open display refresh failed (${error?.code ?? 'read error'}).`);
        }
      };
      const verbs = createIntentVerbs({
        current: () => ({ text: latestText, bundleId: observed.bundleId }),
        read: verbRead,
        readAfterChange: verbRead,
        // wt1: open's readiness probe. Firefox's web area sits at depth 5 and Safari's at 6, and the Stop button and
        // Safari's page-loaded marker sit above them; the page's own rows, which make a full read slow, sit below.
        probe: () => verbRead(0, OPEN_PROBE_DEPTH),
        openFor: (target, option) => action('click', [target], option),
        selectPayment: number => query({ kind: 'selectPayment', number }),
        act: async (name, ...input) => {
          if (name === 'pressKey' && isClipboardChord(input[0], 'darwin')) throw strictTextRefusal();
          return primitive[name](...input);
        },
        resolve: async (method, target, text) => {
          const resolve = () => query({ kind: 'resolve', textReadId, method, args: [target], ...(text === undefined ? {} : { text }) });
          let row = await resolve();
          for (const mode of ['ordinary', 'visible']) if (row.readRows === mode) {
            if (mode === 'ordinary') await verbRead();
            else await verbScope.run({ ...verbScope.getStore(), display: true }, () => verbRead());
            row = await resolve();
          }
          if (row.readRows) throw Object.assign(Error('STALE_ELEMENT'), { code: 'STALE_ELEMENT' });
          return row;
        },
        handles: async rows => (await query({ kind: 'handles', rows }))?.rows ?? [],
        write,
        writeEffect: line => writeVerbEffect(verbScope.getStore().owner.id, line),
        rearm: () => { pendingReads.set(readKey, { refresh }); },
        scope: (name, args, operation) => verbScopeRun(name, args, operation),
        sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      });
      async function verbScopeRun(name, args, operation) {
        if (verbLock || helperLock) throw Error('REPL_BUSY');
        const owner = verbLock = { name, id: ++verbIds, basis: latestRead, args: JSON.parse(JSON.stringify(args)) };
        // A cancelled or ended cell releases the handle even when the verb's timer never fires again.
        const release = () => { if (verbLock === owner) verbLock = undefined; verbReleases.delete(release); };
        verbReleases.add(release);
        try {
          const value = await verbScope.run({ owner }, operation);
          if (value && typeof value === 'object' && !Array.isArray(value)) actionResults.add(value);
          return value;
        } catch (error) {
          stopVerb({ verb: name, verbId: owner.id });
          throw error;
        } finally {
          release();
        }
      }
      for (const name of VERB_NAMES.filter(name => name !== 'run')) app[name] = async (...input) => {
        try {
          const result = await verbs[name](...input);
          // giv2 (GTF1-2): a loaded page prints its rows right after the open line, so the next statement needs no read.
          if (name === 'open' && result?.done === true) await displayOpen(result);
          return result;
        } catch (error) { return failHelper(error); }
      };
      // A plan's steps call the verbs above and the primitives the verbs use, captured here like theirs, so each
      // step takes a single call's path through the parent and driver. Its reads print nothing.
      const stepVerbs = Object.fromEntries(['open', 'fill', 'choose', 'fillBatch', 'waitFor'].map(name => [name, app[name]]));
      const postRead = () => {
        const read = planScope.getStore().read;
        if (read?.closedLastWindow || read?.readId === latestRead) return read;
      };
      const plans = createPlanRunner({
        // The plan's reads and handle queries run as a quiet find, as find's own do.
        look: operation => verbScopeRun('find', [], operation),
        read: verbRead,
        postRead,
        async finishRead() {
          if (pendingReads.get(readKey)?.refresh === refresh) await verbScopeRun('find', [], refresh);
          return postRead();
        },
        async project(text) {
          if (postRead()?.text !== text) return;
          const result = await query({ kind: 'planState' });
          return result?.unchanged ? text : result?.projected;
        },
        handles: async rows => (await query({ kind: 'handles', rows }))?.rows ?? [],
        act: { ...stepVerbs, click: target => primitive.click(target), typeText: text => primitive.typeText(text),
          pressKey: key => { if (isClipboardChord(key, 'darwin')) throw strictTextRefusal(); return primitive.pressKey(key); } },
        write, done: value => actionResults.add(value),
        sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      });
      app.run = async (...input) => {
        try {
          if (verbLock || helperLock) throw Error('REPL_BUSY');
          return await planScope.run({}, plans, ...input);
        } catch (error) { return failHelper(error); }
      };
      app.setValue = async (...input) => {
        try {
          const { args } = normalizeMacAction('setValue', input);
          if (observed.bundleId === 'com.apple.finder' && typeof args[1] === 'string' &&
              latestText?.includes('file name') && !verbScope.getStore() && !helpers?.current()) {
            const renamed = await verbs.renameFileName(...args);
            if (renamed) return renamed;
          }
          return await action('setValue', args);
        } catch (error) { return failHelper(error); }
      };
    }
    // Handles are writable because the relay's advisory guard wraps their methods.
    Object.defineProperty(app, inspect.custom, { value: () => platform === 'darwin' ? '[Mac app handle]' : '[Windows app handle]' });
    handles.add(app);
    if (platform !== 'darwin') return app;
    const proxy = new Proxy(strictText.wrap(app), { get(target, key, receiver) {
      if (typeof key !== 'string' || key in target || key === 'then') return Reflect.get(target, key, receiver);
      if (Object.hasOwn(MAC_API_ALIASES, key)) return () => failHelper(apiMisuse(key));
      return undefined;
    } });
    handles.add(proxy);
    return proxy;
  }
  return {
    isActionResult: value => actionResults.has(value),
    // The worker's display of a cell's last value: a read's own result prints only
    // what its call did not already show, and screenshot bytes never print as text.
    lastValue(value, shown) {
      if (screenshots.has(value)) return shown(value) ? [] : [{ image: value }];
      if (!captures.has(value)) return shown(value) ? [] : [{ text: value }];
      return typeof value.state !== 'string' || shown(value.state) ? [] : [{ text: value.state }];
    },
    personPause, isPersonPause: error => personPauses.has(error),
    cancelCell(discarded) {
      // A timeout or output limit can discard notices. Announce surviving dialogs on the next read.
      if (discarded?.notes.size) for (const [key, list] of told)
        for (const id of list.keys()) if (discarded.notes.has(key + id)) list.delete(id);
      rowCommit = undefined; pendingReads.clear(); for (const release of [...verbReleases]) release();
    },
    // A person's stop ends the cell without its end reads. Input that returned
    // after the stop may have queued one, and it must not run in the next cell.
    dropCellReads() { rowCommit = undefined; pendingReads.clear(); for (const release of [...verbReleases]) release(); },
    async finishCell() {
      rowCommit = undefined;
      for (const release of [...verbReleases]) release();
      const reads = [...pendingReads.values()]; pendingReads.clear();
      for (const { refresh } of reads) await refresh();
    },
    async getApp(selector, options) {
      let expectedApp, window;
      if (platform === 'darwin') {
        selector = validateMacAcquisition([selector, options]);
        if (selector?.window !== undefined) {
          window = selector.window;
          selector = selector.app;
        } else if (selector?.app !== undefined && typeof selector === 'object') {
          expectedApp = selector.app; selector = { windowId: selector.windowId };
        }
      }
      options = optionsOf(options);
      if (!(typeof selector === 'string' && selector.trim()) &&
          !(selector && typeof selector === 'object' && Object.keys(selector).length === 1 &&
            typeof selector.windowId === 'string' && /^[1-9]\d*$/.test(selector.windowId))) return invalid();
      if (options.launch !== undefined && typeof options.launch !== 'boolean') return invalid();
      const result = await request('getApp', { selector,
        ...expectedApp !== undefined ? { expectedApp } : {},
        ...window !== undefined ? { window } : {},
        ...(platform === 'darwin' && options.launch !== undefined ? { launch: options.launch } : {}) },
        platform === 'darwin' ? { emitsText: options.emit !== false } : undefined);
      const app = appFor(result, options);
      if (platform === 'darwin' && result.automaticScreenshot === true) await captureResult(result, options);
      return app;
    },
    async getState(options) {
      options = optionsOf(options);
      const state = await request('getState', {});
      if (options.emit !== false) write(state);
      return state;
    },
    async listApps(options) {
      options = optionsOf(options);
      const state = await request('listApps', {});
      if (!Array.isArray(state?.apps)) throw Error('DRIVER_PROTOCOL');
      if (options.emit !== false) write(state.apps);
      return state.apps;
    },
    isHandle: value => handles.has(value),
  };
}

function freshVerbRead(result, previous) {
  return Number.isSafeInteger(previous) && result.readId > previous && result.reused !== true &&
    result.requiresRead !== true && result.personTookOver !== true && result.focusChanged !== true &&
    result.reason !== 'window-changed' && result.window?.identityVerified === true;
}

export function boundAXRecoveryRead(windowId) {
  return `var recoveryApp = await cua.getApp({windowId: ${JSON.stringify(windowId)}}, {launch: false, emit: false}); await recoveryApp.getAXState();`;
}

export const createWindowsCua = options => createCua({ ...options, platform: 'win32' });
