import { coverTitle } from '../../fowl/window-cover.mjs';
import { COVER_MIN, countedCover } from '../../fowl/real-gate-grade.mjs';

export function coverFacts(cover, coverRun, { sweepStartedAtMs, onTitle } = {}) {
  const strongest = windows => windows?.filter(w => w.fraction >= COVER_MIN)
    .sort((a, b) => b.fraction - a.fraction)[0];
  const startCover = strongest(countedCover(cover?.covering));
  const alertCover = strongest(coverRun?.seen?.filter(w =>
    ['UserNotificationCenter', 'SecurityAgent', 'CoreServicesUIAgent'].includes(w.owner)));
  const facts = { coverAtStart: !!startCover, systemAlertCover: !!alertCover };
  for (const [key, window] of Object.entries({ startCover, alertCover })) {
    if (!window) continue;
    const { owner, bundle, fraction, processStartedAtMs } = window;
    facts[key] = { owner, ...(bundle ? { bundle } : {}), fraction };
    if (Number.isFinite(processStartedAtMs)) {
      facts[key].processStartedAtMs = processStartedAtMs;
      if (Number.isFinite(sweepStartedAtMs)) facts[key].launchedBeforeSweep = processStartedAtMs < sweepStartedAtMs;
    }
    const title = coverTitle(window);
    if (title) onTitle?.(key, title);
  }
  return facts;
}

export function privateCoverReason(cover, title) {
  const { owner, bundle, fraction, launchedBeforeSweep } = cover;
  const safeTitle = title?.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 240)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/[\\`*_[\]~]/g, '\\$&');
  const when = typeof launchedBeforeSweep === 'boolean'
    ? `launched ${launchedBeforeSweep ? 'before' : 'during'} the sweep, ` : '';
  return `covered by ${owner || 'unknown app'}${safeTitle ? ` '${safeTitle}'` : ''} (${when}${Math.round(fraction * 100)}%)${bundle ? ` [${bundle}]` : ''}`;
}
