import { glideHoverInvocation } from './hover.mjs';
import { callLocalTool, runScript } from '../launch.mjs';
import { createDragViaDriver } from '../drag-via-driver.mjs';
import { createCrossWindowTextMove, crossWindowMoveReceipt } from './cross-window-text-move.mjs';
import { glideTextDrag, glideCrossWindowTextDrag } from './number-drag.mjs';
import { createMacDriverTools, createMacDriverToolScheduler, macDriverStuckEscapeNote } from './tools.mjs';
import { hasMacInputRegistrar, ownsMacInputRegistrar, waitForMacInputRegistrar } from './input-registrar.mjs';
import { createMenuBarViaDriver } from './menubar-via-driver.mjs';

import { glideLocalTools } from '../tool-definitions.mjs';

// Only the parent's capability can register local input tools. A deferred
// capability advertises them, but grants input only after helper validation.
export function createMacRuntimeTools({ driver, schedule = createMacDriverToolScheduler(), bindings, acquireWindow, current = () => {},
  fallback = null, runLocal = runScript, dragExecutor, blocked, allowForbidden, inputRegistrar, beginStop,
  inputForWindows = (_windows, perform) => perform(),
  dispatchTextDrag = (window, move) => inputForWindows([window], ticket =>
    driver.request('localTool', { args: ['gxw1-text-move', move] }, { ticket })) } = {}) {
  const tools = createMacDriverTools({ driver, schedule, fallback });
  const inputEnabled = ownsMacInputRegistrar(inputRegistrar, driver);
  const notices = [];
  const checked = options => () => { current(); options?.current?.(); };
  const localTools = Object.freeze({
    // Menu/status operations reuse the engine path's tool schemas and the
    // existing driver adapter. The relay advertises handoff with its shared
    // lease. Semantic hover uses the app method and its native qualification gate.
    tools: Object.freeze(inputEnabled ? glideLocalTools() : []),
    reopen: (bundleId, path, options) => tools.reopenDocument(bundleId, path,
      { ...options, current: checked(options) }),
    async call(name, args, approve, _runLocal, resolved, prepared, options = {}) {
      await waitForMacInputRegistrar(inputRegistrar, driver, options.timeoutMs);
      if (!hasMacInputRegistrar(inputRegistrar, driver)) throw Object.assign(Error('METHOD_NOT_FOUND'),
        { code: 'METHOD_NOT_FOUND', delivery: 'not-sent', retry: 'safe' });
      const check = checked(options); check();
      options = { ...options, glide: true, allowForbidden: await allowForbidden?.() === true };
      if (name === 'menu_bar' && args.op !== 'apps') {
        const run = createMenuBarViaDriver({ driver: { request: (...args) => schedule(() => driver.request(...args)) }, current: check,
          // The helper works a menu bar item through a window sleight holds. Claude may not have read one, and the person has
          // just approved the app, so read it now.
          bindings: async wanted => { check(); await acquireWindow?.(wanted.app); check(); return bindings(wanted); },
          run: tools.run });
        return run(args, approve, resolved, prepared, { ...options, blocked, current: check });
      }
      if (name === 'drag') {
        // Coordinate/numbered shapes must pass the relay's app.drag rewrite.
        // The only local shape is a pointer-free selection-to-line text move.
        const publicArgs = Object.fromEntries(Object.entries(args).filter(([key]) => !['screenshot', 'screenshots', 'screenshotFrame', 'screenshotFrames', 'screenshotsByWindow', 'elementLines', 'elementWindow', 'toElementLines', 'toElementWindow'].includes(key)));
        if (!(args.toWindowId !== undefined ? glideCrossWindowTextDrag(publicArgs) : glideTextDrag(args))) throw Object.assign(Error('ACTION_UNSUPPORTED'),
          { code: 'ACTION_UNSUPPORTED', delivery: 'not-sent', retry: 'safe' });
        const run = args.toWindowId !== undefined ? createCrossWindowTextMove({ driver, schedule, bindings,
          current: check, inputForWindows }) : createDragViaDriver({
          driver: {
            resolveApp: selector => schedule(() => driver.request('resolveApp', { selector, launch: false })),
            verifyWindowIdentity: (windowId, params) => schedule(() => driver.request('verifyWindowIdentity', { windowId, ...params })),
          },
          bindings, runLocal: async (script, request) => {
            // E1 (ggate1 N21): Glide's same-window move is the native helper's,
            // behind the input gate. No osascript child posts Glide input.
            if (script === 'drag.js') throw Object.assign(Error('ACTION_UNSUPPORTED'), { code: 'ACTION_UNSUPPORTED', delivery: 'not-sent', retry: 'safe' });
            return runLocal(script, request);
          },
          // The exact binding the runner verified (window, process, lease) is the one dispatched.
          nativeTextMove: (bound, request) => {
            if (!glideTextDrag(request) || request.toWindowId !== undefined || !bound?.source) throw Object.assign(Error('ACTION_UNSUPPORTED'),
              { code: 'ACTION_UNSUPPORTED', delivery: 'not-sent', retry: 'safe' });
            check();
            return dispatchTextDrag(bound.source, { mode: 'same', source: bound.source, sourceLease: bound.sourceLease,
              line: Number(request.to.slice(12)), implicitWindow: request.windowId === undefined });
          }, current: check, beginStop, accessibilityOnly: true, execute: dragExecutor,
        });
        let failure;
        const observedRun = async (...parts) => {
          try { const value = await run(...parts); if (parts[0] === 'drag.js' && value?.ok === false) failure = value; return value; }
          catch (error) { if (parts[0] === 'drag.js') failure = error; throw error; }
        };
        const observedApproval = async (...parts) => {
          const allowed = await approve(...parts);
          if (!allowed) failure = { code: 'APP_DECLINED', delivery: 'not-sent' };
          return allowed;
        };
        const result = await callLocalTool(name, args, observedApproval, observedRun, resolved, prepared, { ...options, ...args.toWindowId !== undefined ? { afterDrag: undefined, onDrag: undefined, placeHand: undefined } : {}, current: check,
          resolve: async selector => (await schedule(() => driver.request('resolveApp', { selector, launch: false }))).app?.id ?? '' });
        // The relay uses this fact before serialization. It cannot become
        // model-visible text or be forged by the helper's result content.
        if (result.isError && failure) Object.defineProperty(result, '_sleightDragFailure', { value: Object.freeze({
          delivery: failure.delivery, code: failure.code, unhealthy: failure.unhealthy === true,
          ...failure.reason === 'desktop-changed' ? { reason: failure.reason } : {},
        }) });
        if (args.toWindowId !== undefined && result.isError && /didn't allow dragging/.test(result.content?.[0]?.text ?? '')) {
          const receipt = crossWindowMoveReceipt({ ok: false, path: 'accessibility', windowId: String(args.windowId), toWindowId: String(args.toWindowId),
            code: 'APP_DECLINED', outcome: 'nothing changed' }, String(args.windowId), String(args.toWindowId));
          return { ...result, content: [{ type: 'text', text: JSON.stringify(receipt) }] };
        }
        return result;
      }
      return tools.call(name, args, approve, resolved, prepared,
        { ...options, blocked, current: check });
    },
  });
  const escape = tools.stuckEscape({ current, binding: async target => {
    current();
    // bindings renews the existing identity-keyed lease. It refuses ambiguity
    // instead of picking another window with the same title.
    const bound = await bindings({ app: target.appId,
      ...target.windowNumber !== undefined ? { windowId: target.windowNumber } : {} });
    current(); return { window: bound?.source, lease: bound?.sourceLease };
  } });
  return Object.freeze({ localTools,
    spaceProbe: (...args) => tools.probe(...args),
    keyboardTaps: () => tools.keyboardTaps(),
    keyboardTapState: () => tools.keyboardTapState(),
    stuckEscape: escape && {
      check: target => escape.check(target),
      async send(...args) {
        const result = await escape.send(...args);
        const note = macDriverStuckEscapeNote(result);
        if (note && !notices.includes(note)) notices.push(note);
        return result;
      },
    },
    hoverInvocation: (args, windows) => glideHoverInvocation(args, windows),
    takeNotices: () => notices.splice(0),
    cancelPending() { tools.cancelPending(); },
  });
}
