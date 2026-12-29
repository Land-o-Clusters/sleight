// Native callbacks are evidence. Fixture reset and tooltip requests prove no visibility.
export function hoverReceipt(records, { id, windowNumber, siblingWindow, postTime, endTime }) {
  const callbacks = records.filter(r => r.record === 'callback' && r.details?.trialId === id &&
    Number.isFinite(r.timestamp) && r.timestamp >= postTime && r.timestamp <= endTime);
  const owned = callbacks.filter(r => r.target === 'W1' && r.details.windowNumber === windowNumber);
  const wrong = records.filter(r => r.timestamp >= postTime && r.timestamp <= endTime &&
    (r.record === 'callback' && r.target === 'W2' || r.record === 'event' && siblingWindow &&
      [r.windowNumber, r.field91, r.field92].includes(siblingWindow)));
  const arrival = owned.some(r => r.name === 'mouseMoved');
  const tooltipRequested = owned.some(r => r.name === 'tooltip-request');
  // The witness has no public AppKit shown callback. Do not infer it from a request,
  // window creation, or a fixture-painted substitute. It remains unknown.
  return { arrival, tooltipRequested, tooltipShown: null, shownEvidence: 'APPKIT_SHOWN_UNOBSERVABLE',
    siblingArrivals: wrong.length, callbacks, exact: wrong.length ? false : null };
}
