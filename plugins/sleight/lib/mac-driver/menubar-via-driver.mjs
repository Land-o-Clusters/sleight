import { callLocalTool, validateLocalToolArguments } from '../launch.mjs';
import { verifyWindowIdentity } from '../repl/identity.mjs';
import { unpricedControl } from '../glide-purchase-refusal.mjs';
import { GLIDE_MANUAL_PURCHASE_NOTICE } from './errors.mjs';

// Keep the engine path's schemas, approval ordering and status helper. Only
// the identity/lease transport changes, using the parent's acquired window.
export function createMenuBarViaDriver({ driver, run, bindings, current }) {
  return async (args, approve, resolved, prepared, options) => {
    const failure = text => ({ isError: true, content: [{ type: 'text', text }] });
    try { validateLocalToolArguments('menu_bar', args, options); }
    catch (error) { return failure(error.message); }
    if (args.op === 'press') return failure("Glide can't press a menu bar popover by number yet. Nothing was sent. " +
      "Use js in the app's own window if it has one, or ask the person to click the icon.");
    if (args.op === 'choose' && args.path?.length) {
      // Bind the label we judge to the path the gate rechecks before AXPress.
      args = { ...args, path: [...args.path] };
      if (unpricedControl('menu item', [args.path.at(-1)]))
        return failure('PAYMENT_REQUIRED: ' + GLIDE_MANUAL_PURCHASE_NOTICE);
    }
    let windowless;
    if (args.op !== 'apps') {
      current();
      if (!resolved) {
        const result = await driver.request('resolveApp', { selector: args.app, launch: false });
        resolved = { app: args.app, appId: result?.app?.id ?? '' };
        const app = result?.app;
        if (app?.running === true && Array.isArray(result.windows) && !result.windows.length &&
            app.id && Number.isSafeInteger(app.pid) && app.pid > 1 && typeof app.processStart === 'string' && app.processStart)
          windowless = { bundleId: app.id, pid: app.pid, processStart: app.processStart };
      }
      current();
    }
    return callLocalTool('menu_bar', args, approve,
    async (script, request, runOptions) => {
      if (request.op === 'apps') return run(script, request, { ...runOptions, beforeDispatch: current });
      current();
      // Never turn a failed window proof into process-only input.
      const bound = windowless ? null : structuredClone(await bindings({ app: args.app }));
      current();
      const window = windowless ?? bound?.source;
      if (!windowless) verifyWindowIdentity(window, window, 'darwin');
      if (request.expectedAppId && request.expectedAppId !== window.bundleId)
        throw Object.assign(Error('IDENTITY_CHANGED'), { code: 'IDENTITY_CHANGED', delivery: 'not-sent', retry: 'safe' });
      const checkCurrent = () => {
        current();
        const refusal = options.blocked?.(window.bundleId, args.app);
        if (refusal) throw Object.assign(Error(refusal), { code: 'APP_BLOCKED', delivery: 'not-sent', retry: 'safe' });
      };
      checkCurrent();
      if (windowless) {
        const { bundleId: appId, pid, processStart } = windowless;
        return run(script, { ...request, appId, boundProcess: { pid, processStart } }, { ...runOptions, beforeDispatch: checkCurrent });
      }
      if (typeof bound.sourceLease?.path !== 'string' || !bound.sourceLease.path ||
          typeof bound.sourceLease?.token !== 'string' || !bound.sourceLease.token)
        throw Object.assign(Error('LEASE_REFUSED'), { code: 'LEASE_REFUSED', delivery: 'not-sent', retry: 'safe' });
      const verified = await driver.request('verifyWindowIdentity', { windowId: window.windowId, processStart: window.processStart });
      checkCurrent(); verifyWindowIdentity(window, verified?.window, 'darwin');
      // The helper verifies both fields itself before its real click or AX
      // press. Never fall back to an unbound script after a failed identity.
      const payload = { ...request, driverIdentity: window, lease: bound.sourceLease };
      // runtime-select's local driver owns the outcome latch for localTool.
      return run(script, payload, { ...runOptions, beforeDispatch: checkCurrent });
    }, resolved, prepared, { ...options, resolve: async selector => {
      current();
      const result = await driver.request('resolveApp', { selector, launch: false });
      current(); return result?.app?.id ?? '';
    } }).catch(error => {
      if (['open', 'choose', 'close'].includes(args.op) && error.code === 'TARGET_CHANGED' &&
          error.delivery === 'not-sent' && error.retry === 'safe' && error.clipboard !== 'untouched') {
        const message = 'TARGET_CHANGED Nothing was sent. Wait for any open menu to close, then try again.';
        throw Object.assign(new Error(message), error, { message });
      }
      const uncertain = ['sent-unverified', 'unknown'].includes(error.delivery);
      if (args.op === 'choose' && uncertain && error.clipboard !== 'untouched' &&
          ['TARGET_CHANGED', 'ACTION_UNSUPPORTED', 'ACTION_UNCONFIRMED'].includes(error.code)) {
        const message = error.code + ' The choice may have been sent. Its result is unconfirmed. Do not repeat it. Check the app. The menu may still be open.';
        throw Object.assign(new Error(message), error, { message });
      }
      if (error.clipboard !== 'untouched' && ['open', 'choose'].includes(args.op) &&
          ['NO_WINDOWS_AVAILABLE', 'TARGET_CHANGED', 'ACTION_UNSUPPORTED', 'ACTION_UNCONFIRMED'].includes(error.code)) {
        const effect = error.code === 'NO_WINDOWS_AVAILABLE' || error.delivery === 'not-sent'
          ? 'Nothing was sent.' : 'The menu may have opened and may still be open.';
        const message = error.code + ": Glide can't open the menu for this app's menu bar icon yet. " + effect +
          " Use js in the app's own window if it has one, or ask the person to click the icon.";
        throw Object.assign(new Error(message), error, { message });
      }
      if (['open', 'choose'].includes(args.op) && uncertain) {
        const message = error.message + ' The menu may still be open.';
        throw Object.assign(new Error(message), error, { message });
      }
      throw error;
    });
  };
}
