// This projection is also the trust boundary for native presentation receipts.
// No tool parameters, labels, speech, names, window titles or raw host objects.
const choices = {
  phase: ['aim', 'act', 'failed', 'skipped', 'declined', 'done', 'thinking', 'waiting', 'paused', 'error', 'handback', 'idle'],
  kind: ['click', 'double', 'right', 'type', 'key', 'select', 'scroll', 'drag', 'move', 'navigate'],
  detail: ['setValue'],
  outcome: ['missing', 'consumer-detached', 'sent-verified', 'sent-unverified', 'not-sent', 'unknown', 'cancelled'],
  disposition: ['admitted', 'queued', 'sent', 'dropped', 'silent', 'no-target', 'hidden', 'installed', 'reseated', 'parked', 'received', 'retained', 'hint'],
  rung: ['small', 'medium', 'three-quarter', 'stage'],
  seat: ['hang', 'lie', 'stand', 'edge-hang', 'floor-stand', 'edge-lie', 'edge-stand', 'window-hang', 'window-lie', 'window-stand', 'corner-hang', 'side-climb', 'desk-stand', 'edge-sit', 'front-sit'],
  hide: ['call', 'held', 'hide', 'paused-admission', 'target-capacity', 'pointer', 'no-seat', 'no-window', 'unknown-app',
    'window', 'display', 'sleep', 'locked', 'panel-moved', 'producer-presentation-unproved', 'other', 'stale-window', 'drag-destination-pending', 'paused-covered', 'gone',
    'asleep', 'sleeping', 'full-screen', 'stage-slot', 'pointer-covered', 'no-perch', 'no-pose', 'build-delay', 'backlog'],
};
const states = new Set('double-click right-click drag-grab drag-carry drag-drop scroll-up scroll-down waiting-approval success working move stand hang lie rest idle perch aim windup click paw double right drag carry scroll type key typing think thinking error wince waiting wait paused sleep wake cheer done handoff handback run hop jump leap land walk blink wave sit hang-peek hang-write hang-type climb point sit-notes lie-peek lie-reach startle perch-peek perch-hop perch-point-left perch-point-right high-five perch-wait jumping running-right running-left'.split(' '));
const art = value => typeof value === 'string' && states.has(value.replace(/^stage-/, ''));
export function characterDecision(input) {
  const row = {};
  for (const [field, values] of Object.entries(choices)) if (values.includes(input[field])) row[field] = input[field];
  if (typeof input.call === 'string' && /^[a-f0-9]{32}$/.test(input.call)) row.call = input.call;
  for (const field of ['index', 'seq', 'frame', 'targets', 'wide', 'turn']) {
    if (Number.isSafeInteger(input[field]) && input[field] >= 0) row[field] = input[field];
  }
  for (const field of ['window', 'rect', 'point', 'terminal', 'fallback', 'shown']) {
    if (typeof input[field] === 'boolean') row[field] = input[field];
  }
  if (art(input.art)) row.art = input.art;
  if (Number.isFinite(input.hostMs) && input.hostMs >= 0) row.hostMs = input.hostMs;
  if (Array.isArray(input.box) && input.box.length === 4 && input.box.every(n => Number.isFinite(n) && Math.abs(n) <= 100000))
    row.box = input.box.map(Math.round);
  return row;
}

export const CHARACTER_ROWS = 4096;
export function createDecisionRing() {
  const buffer = [];
  let next = 0;
  return {
    get length() { return buffer.length; },
    push(row) { buffer[next] = row; next = (next + 1) % CHARACTER_ROWS; },
    rows() { return buffer.slice(next).concat(buffer.slice(0, next)); },
  };
}

// Native receipts stream directly into the parent's rolling session bank.
// A lifetime counter here would permanently silence newer turns.
export function createCharacterDecisions(events, trace) {
  return input => {
    try {
      const row = characterDecision(input);
      if (!row.disposition) return;
      events?.decision?.(row);
      trace?.('character', row);
    } catch { /* Diagnostics cannot interrupt dispatch or the host reader. */ }
  };
}
