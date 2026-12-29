// General pointer hover stays refused. Semantic support is per control and must
// pass the native qualification, identity, person, Stop and cleanup gates.
export const GLIDE_HOVER_UNAVAILABLE_NOTICE = "Glide can't hover over an element, so nothing was sent. Read its Help text and secondary actions, or use right-click or keys.";
export const glideHoverUnavailable = () => Object.assign(Error(GLIDE_HOVER_UNAVAILABLE_NOTICE),
  { code: 'ACTION_UNSUPPORTED', parentSafety: true, delivery: 'not-sent', retry: 'safe' });

// The tool is a facade over the same app method, never a second input path.
// Only an already acquired window may be selected. This code still goes through
// delivered-context validation, GLR1, policy, approval, leases and Stop.
export function glideHoverInvocation(args, windows) {
  const fail = () => { throw Object.assign(Error('INVALID_PARAMS'), { code: 'INVALID_PARAMS', delivery: 'not-sent', retry: 'safe' }); };
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).some(key => !['app', 'windowTitle', 'element', 'at', 'waitMs'].includes(key)) ||
      typeof args.app !== 'string' || !args.app ||
      args.windowTitle !== undefined && (typeof args.windowTitle !== 'string' || !args.windowTitle) ||
      Object.hasOwn(args, 'element') === Object.hasOwn(args, 'at') ||
      args.waitMs !== undefined && (!Number.isInteger(args.waitMs) || args.waitMs < 100 || args.waitMs > 4000)) fail();
  const target = args.element ?? args.at;
  if (Object.hasOwn(args, 'element') && (!Number.isSafeInteger(target) || target < 0) ||
      Object.hasOwn(args, 'at') && (!Array.isArray(target) || target.length !== 2 || target.some(n => !Number.isFinite(n) || n < 0))) fail();
  const matches = [...windows].filter(window => [window.bundleId, window.app].includes(args.app) &&
    (args.windowTitle === undefined || window.title === args.windowTitle));
  if (matches.length !== 1) throw Object.assign(Error('IDENTITY_UNVERIFIED'),
    { code: 'IDENTITY_UNVERIFIED', delivery: 'not-sent', retry: 'safe' });
  return `await (await cua.getApp(${JSON.stringify({ windowId: matches[0].windowId })}, {emit:false,launch:false})).hover(${JSON.stringify(target)}${args.waitMs === undefined ? '' : ', ' + JSON.stringify({ waitMs: args.waitMs })});`;
}

export const GLIDE_HOVER_REFUSALS = Object.freeze({
  actions: 'The control needs advertised alternate/default UI actions and a Boolean default state.',
  qualification: 'The control\'s alternate UI is pending live qualification.',
  stop: 'The independent Stop control is not ready.',
});
export const GLIDE_HOVER_CONTROL_NOTICE = 'Hover unsupported for <control>: <reason> <limits>';
