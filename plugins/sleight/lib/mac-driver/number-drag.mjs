// Pointer shapes share app.drag admission, source policy and the native planner.
// Only a previously acquired window can supply its read and capture geometry.
export const glideTextDrag = args => args?.from === 'the current text selection' &&
  typeof args?.to === 'string' && /^end of line [1-9]\d*$/.test(args.to) && Number.isSafeInteger(Number(args.to.slice(12))) &&
  (args.toWindowId === undefined || Number.isSafeInteger(args.windowId) && args.windowId > 0 &&
    Number.isSafeInteger(args.toWindowId) && args.toWindowId > 0 && args.toWindowId !== args.windowId);

export const glideCrossWindowTextDrag = args => args?.toWindowId !== undefined && glideTextDrag(args) &&
  Object.keys(args).every(key => ['app', 'windowId', 'toWindowId', 'from', 'to'].includes(key));

export function glideNumberDragInvocation(args, windows, reads) {
  windows = [...windows];
  const refuse = (code, shape, retry) => {
    const hint = retry ? `\ndrag ${JSON.stringify(retry)}` :
      args?.toWindowId !== undefined && code !== 'IDENTITY_UNVERIFIED' ? ' Use from:"the current text selection",to:"end of line N"; N=visual line in B.' : '';
    throw Object.assign(Error(shape ? /* notice */ `${code}: ${shape}.${hint}` : code),
    { code, delivery: 'not-sent', retry: 'safe' }); };
  const acquire = () => {
    const read = windowId => `await cua.getApp(${JSON.stringify({ app: args.app, windowId })});`;
    return `js: ${read(args.toWindowId)} ${read(args.windowId)}\nSelect the text in source window ${args.windowId} last`;
  };
  const missing = () => refuse('IDENTITY_UNVERIFIED', acquire());
  if (args?.toWindowId !== undefined) {
    if (args.windowId === undefined || args.windowId === args.toWindowId) refuse('INVALID_PARAMS');
    if (!glideCrossWindowTextDrag(args)) {
      const extra = Object.keys(args).find(key => !['app', 'windowId', 'toWindowId', 'from', 'to'].includes(key));
      const unquote = s => typeof s === 'string' ? s.replace(/^(["'])(.*)\1$/, '$2') : s;
      const retry = { ...args, from: unquote(args.from), to: unquote(args.to) };
      if (typeof args.app === 'string' && args.app.trim() && glideCrossWindowTextDrag(retry))
        refuse('ACTION_UNSUPPORTED', 'remove extra quotes.\n' + acquire(), retry);
      refuse('ACTION_UNSUPPORTED', extra ? /* notice */ `option ${extra}` : /* notice */ 'cross-window endpoints');
    }
  }
  if ((typeof args?.from === 'string') !== (typeof args?.to === 'string'))
    refuse('ACTION_UNSUPPORTED', /* notice */ 'mixed text/points');
  const line = target => reads && typeof target?.line === 'string' && target.line && Object.keys(target).length === 1;
  for (const target of [args?.from, args?.to]) {
    if (target && typeof target === 'object' && !Array.isArray(target) && !line(target)) refuse('ACTION_UNSUPPORTED', /* notice */ 'selectors; use numbers');
  }
  const text = typeof args?.from === 'string';
  if (text && !glideTextDrag(args)) refuse('ACTION_UNSUPPORTED', /* notice */ 'text/file endpoints');
  // The native planner already implements these values. Nondefault timing
  // needs a native planner parameter and must never be silently discarded.
  const reread = Number.isSafeInteger(args?.from) && Number.isSafeInteger(args?.to) ? '. Read again and choose both numbers' : '';
  let timing;
  for (const [key, standard, min, max] of [['holdMs', 500, 0, 5000], ['steps', 25, 1, 100]]) {
    const value = args?.[key];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || value < min || value > max) refuse('INVALID_PARAMS', /* notice */ `option ${key}` + reread);
    if (text || value !== standard) timing ??= key;
  }
  const endpoint = target => Number.isSafeInteger(target) && target >= 0 ||
    line(target) ||
    Array.isArray(target) && target.length === 2 && target.every(n => typeof n === 'number' && Number.isFinite(n));
  if (!args || typeof args !== 'object' || Array.isArray(args) || args.reorder !== undefined && typeof args.reorder !== 'boolean' ||
      Object.keys(args).some(key => !['app', 'windowId', 'toWindowId', 'from', 'to', 'holdMs', 'steps', 'reorder'].includes(key))) refuse('INVALID_PARAMS', /* notice */ 'unknown option');
  if (typeof args.app !== 'string' || !args.app.trim()) refuse('INVALID_PARAMS', /* notice */ 'missing app name');
  if (!text && ![args.from, args.to].every(endpoint)) refuse('INVALID_PARAMS', /* notice */ 'use two numbers or points');
  if (args.windowId !== undefined && (!Number.isSafeInteger(args.windowId) || args.windowId < 1))
    refuse('INVALID_PARAMS', /* notice */ 'windowId: positive safe integer');
  if (args.from === args.to) refuse('INVALID_PARAMS', /* notice */ 'identical endpoints');
  if (!args.reorder && Array.isArray(args.from) !== Array.isArray(args.to)) refuse('ACTION_UNSUPPORTED', /* notice */ 'mixed numbers/points');
  const matches = [...windows].filter(window => [window.bundleId, window.app].includes(args.app) &&
    (args.windowId === undefined || String(args.windowId) === window.windowId));
  if (timing) {
    const { app, windowId, from, to } = args;
    const retry = Array.isArray(from) && matches.length === 1 && windowId !== undefined;
    refuse('ACTION_UNSUPPORTED', /* notice */ `option ${timing}` + (retry ? '. Default timing is 500 ms and 25 steps' : reread),
      retry && { app, windowId, from, to, reorder:args.reorder });
  }
  if (matches.length !== 1) {
    if (args.toWindowId === undefined) refuse('IDENTITY_UNVERIFIED');
    missing();
  }
  if (line(args.from) || line(args.to)) {
    const params = { ...matches[0], args: [args.from, args.to] };
    const { nativeArgs, targets } = reads.resolveAction('drag', params);
    const parent = slot => targets.find(t => t.slot === slot)?.parentBody;
    // The generated getApp can refresh the map. Keep the lines for admission on that read too.
    if (nativeArgs[0] === nativeArgs[1]) refuse('INVALID_PARAMS', 'identical endpoints');
    const bound = (target, parent) => line(target) && parent ? { ...target, parent } : target;
    args = { ...args, from: bound(args.from, parent('first')), to: bound(args.to, parent('second')) };
  }
  // Null keeps the text tool on its AX-only adapter. It never becomes app.drag.
  if (args.toWindowId !== undefined) {
    const destination = [...windows].filter(window => String(args.toWindowId) === window.windowId);
    if (destination.length !== 1) missing();
    if (['pid', 'processStart', 'bundleId'].some(key => destination[0][key] !== matches[0][key])) refuse('IDENTITY_CHANGED');
  }
  if (text) return null;
  return `await (await cua.getApp(${JSON.stringify({ windowId: matches[0].windowId })}, {emit:false,launch:false})).drag(${JSON.stringify(args.from)}, ${JSON.stringify(args.to)}${args.reorder ? ', {reorder:true}' : ''});`;
}
