// Whether a read shows a page that is still loading or changing. The REPL worker may read only lib/repl/, so this
// module imports nothing.

// The loading rows loading-settle.mjs waits on: a busy or progress indicator, or a disabled "loading" control.
// Linear per line: tree rows are page text, so no backtracking pattern runs over them.
function loadingRow(line) {
  const body = /^\t*\d+ /.exec(line) && line.replace(/^\t*\d+ /, '');
  if (!body) return false;
  if (/^(?:busy(?: indicator)?|progress(?: indicator| bar)?)(?: |$)/i.test(body)) return true;
  const open = body.indexOf('('), close = open < 0 ? -1 : body.indexOf(')', open);
  return close > open && /\bdisabled\b/i.test(body.slice(open, close)) && /\bloading\b/i.test(body.slice(close));
}
// What the cell-end read's native wait found: settled, still loading, or how long it waited.
export function settleStatus(nativeSettle, tree) {
  if (nativeSettle?.pageLoading === true || typeof tree === 'string' && tree.split('\n').some(loadingRow)) return 'still loading';
  if (!nativeSettle || typeof nativeSettle !== 'object') return undefined;
  if (nativeSettle.stillChanging === true) return 'page may be incomplete, still changing';
  if (nativeSettle.settled === true) return 'settled';
  const ms = nativeSettle.elapsedMs;
  return Number.isFinite(ms) && ms >= 100 ? `waited ${(ms / 1000).toFixed(1)} s` : undefined;
}
