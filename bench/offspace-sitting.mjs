// Inert GCS2 matrix and verdict policy. Neither import nor planning reads the host.
export const desktopKeys = Object.freeze(['activeSpaces', 'spaceNotifications', 'frontPID', 'menuPID',
  'frontWindow', 'focusedElement', 'pointer', 'hidCounters', 'windowOrder', 'clipboard']);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function desktopEvidence(rows = []) {
  // Missing metadata is uncertainty, not evidence of a desktop transition.
  const changes = desktopKeys.filter(key => {
    const values = rows.map(r => r[key]).filter(v => v !== null && v !== undefined);
    return values.some(v => !same(v, values[0]));
  });
  // Older recordings predate the registry sample. Once supplied, every
  // sample must cover the entire interval from the first snapshot.
  if (rows.some(r => Object.hasOwn(r, 'deviceIdle')) && rows.some(r =>
    !Number.isFinite(r.deviceIdle) || r.deviceIdle <= r.timestamp - rows[0].timestamp)) changes.push('deviceIdle');
  const known = rows.length >= 3 && rows.every((r, i) => desktopKeys.every(k => r[k] !== null && r[k] !== undefined) &&
    Array.isArray(r.activeSpaces) && r.activeSpaces.length > 0 && Array.isArray(r.hidCounters) && r.hidCounters.length === 14 &&
    ['frontPID', 'menuPID', 'frontWindow'].every(k => Number.isSafeInteger(r[k]) && r[k] > 0) &&
    Number.isSafeInteger(r.spaceNotifications) && r.spaceNotifications >= 0 && Number.isSafeInteger(r.clipboard) && r.clipboard >= 0 &&
    r.activeSpaces.every(s => typeof s === 'string' && s.length > 0) && r.hidCounters.every(n => Number.isSafeInteger(n) && n >= 0) &&
    Array.isArray(r.windowOrder) && r.windowOrder.every(n => Number.isSafeInteger(n) && n > 0) &&
    Array.isArray(r.pointer) && r.pointer.length === 2 && r.pointer.every(Number.isFinite) &&
    typeof r.focusedElement === 'string' && r.focusedElement.length > 0 &&
    Number.isFinite(r.timestamp) && (!i || r.timestamp >= rows[i - 1].timestamp && r.timestamp - rows[i - 1].timestamp <= 0.1));
  return { known, changes, stop: changes.some(k => ['activeSpaces', 'spaceNotifications', 'frontPID'].includes(k)) ? 'SPACE_OR_FRONT_CHANGED'
    : changes.some(k => ['deviceIdle', 'hidCounters', 'pointer'].includes(k)) ? 'PERSON_OR_HID_CHANGED' : null };
}
const row = (id, phase, route, operation, trials = 3, extra = {}) => ({ id, phase, route, operation, trials, ...extra });
export function offspacePlan({ hoverOnSpace = false } = {}) {
  const hoverRows = ['on', 'off'].map(membership => row('M-H-' + membership, 'M-H', 'hover', 'hover', 3,
    { membership, dwellMs: 1500, tailMs: 500, baselineMs: 200, events: ['mouseMoved'] }));
  const plan = { schema: hoverOnSpace ? 'sleight.offspace-hover-on/1' : 'sleight.offspace-sitting/2', runtime: 'engine', qualification: false,
    maximumSeconds: hoverOnSpace ? 45 : 1200, witnessSeconds: 2400, expectedSeconds: hoverOnSpace ? 45 : 690,
    hoverMaximumSeconds: 90, hoverPlacementMaximumSeconds: 45, monitorMs: 20, hoverOnSpace,
    rows: [row('M0', 'M0', 'read', 'cold', 1),
      ...[false, true].flatMap(sibling => ['click', 'type'].map(kind => row(`M1-${sibling ? 'W2' : 'alone'}-${kind}`, 'M1', 'engine', kind, 3, { sibling }))),
      ...['press', 'value', 'selected-text'].map(op => row('M2-' + op, 'M2', 'R1', op)),
      row('M3-click', 'M3', 'R3', 'click'), row('M3-text', 'M3', 'R2', 'text'),
      row('M3-negative', 'M3', 'R2', 'negative-text', 1),
      ...hoverRows,
      ...['press', 'click'].flatMap(op => ['sheet', 'panel', 'popup'].map(control => row(`M4-${op}-${control}`, 'M4', op === 'press' ? 'R1' : 'R3', op, 1, { control, capture: true }))),
      ...['Calculator', 'TextEdit', 'benchmark-vscode'].flatMap(app => ['R1', 'R2', 'R3'].map(route => row(`M5-${app}-${route}`, 'M5', route, 'app', 3, { app }))),
      ...['press', 'value', 'selected-text'].map(op => row('M5-fullscreen-' + op, 'M5', 'R1', op, 3, { fullScreen: true }))],
    allowlist: ['com.apple.calculator', 'com.apple.TextEdit', 'com.microsoft.VSCode'],
    forbidden: ['remote-token', 'Space writes', 'activation', 'belief', 'HID posting', 'wheel', 'right-click', 'drag', 'chords', 'paste'],
  };
  if (hoverOnSpace) plan.rows = hoverRows;
  return plan;
}
export function gradeOffspaceRow(row, trials) {
  const desktops = trials.map(t => desktopEvidence(t.desktop));
  const stop = trials.map((t, i) => t.stopped || t.stop || desktops[i].stop || (t.error ? 'DISPATCH_UNCONFIRMED' : null)).find(Boolean) ?? null;
  const changes = [...new Set(desktops.flatMap(d => d.changes))];
  const inconclusive = trials.length !== row.trials || trials.some((t, i) => t.skipped || t.error || t.membershipKnown !== true || !desktops[i].known || typeof t.exact !== 'boolean' ||
    row.phase === 'M-H' && (t.hover?.tooltipShown === null || t.hover?.tooltipShown === undefined));
  const exact = trials.filter(t => t.exact === true && (row.phase !== 'M-H' ||
    t.hover?.arrival === true && t.hover?.tooltipShown === true && t.hover?.siblingArrivals === 0)).length;
  return { id: row.id, phase: row.phase, route: row.route, trials, exact, expected: row.trials,
    changes, status: stop ? 'inconclusive' : changes.length ? 'excluded' : inconclusive ? 'inconclusive' : exact === row.trials ? row.trials === 3 ? 'pass' : 'observed' : 'fail',
    stop };
}
export function sittingDecisions(rows, stopped = null) {
  // NO_PARITY_GAP ends measurement by decision, rather than interrupting a trial.
  const interrupted = Boolean(stopped && stopped !== 'NO_PARITY_GAP') || rows.some(r => r.stop || r.stopped ||
    r.trials.some(t => t.stop || t.stopped || t.error || desktopEvidence(t.desktop).stop));
  const engine = rows.filter(r => r.phase === 'M1');
  const alone = ['M1-alone-click', 'M1-alone-type'].map(id => engine.find(r => r.id === id));
  const noGap = !interrupted && (alone.some(r => r?.changes.length) || alone.every(r => r?.expected === 3 && r.trials.length === 3 && r.status === 'fail' && r.exact === 0));
  const m1 = !interrupted && !noGap && alone.every(r => r?.status === 'pass');
  const sibling = engine.filter(r => r.id.startsWith('M1-W2-'));
  const retained = rows.find(r => r.id === 'M0')?.trials[0]?.retainedAlive;
  const clean = route => rows.filter(r => r.phase === (route === 'R1' ? 'M2' : 'M3') && r.route === route && r.expected === 3).length > 0 &&
    rows.filter(r => r.phase === (route === 'R1' ? 'M2' : 'M3') && r.route === route).every(r => ['pass', 'observed'].includes(r.status));
  const excludedRoutes = interrupted ? [] : [...new Set(rows.filter(r => r.status === 'excluded').map(r => r.route))];
  return { parity: noGap ? 'no parity gap' : m1 ? 'engine delivered cleanly' : 'inconclusive',
    siblingTargeting: interrupted || sibling.length !== 2 || sibling.some(r => ['inconclusive', 'excluded'].includes(r.status)) ? 'inconclusive'
      : sibling.every(r => r.status === 'pass') ? 'W1 delivered with W2 present' : 'W2 targeting failed',
    binding: retained === false ? 'refuse; R5 requires owner decision' : retained === true ? 'retained root alive' : 'inconclusive',
    R1: m1 && retained === true && clean('R1') && !excludedRoutes.includes('R1') ? 'candidate: build retained-root R1 after review' : 'not qualified',
    R2: m1 && retained === true && clean('R1') && clean('R2') && clean('R3') && !excludedRoutes.includes('R2') ? 'candidate: add R2 after review' : 'not qualified',
    R3: m1 && retained === true && clean('R1') && clean('R2') && clean('R3') && !excludedRoutes.includes('R3') ? 'candidate: add R3 after review' : 'not qualified',
    excludedRoutes, product: 'unchanged; sitting evidence requires review',
    consequenceControls: rows.filter(r => r.phase === 'M4').map(r => ({ id: r.id, status: r.status, changes: r.changes })),
    applicationRows: rows.filter(r => r.phase === 'M5').map(r => ({ id: r.id, status: r.status })),
    hoverRows: rows.filter(r => r.phase === 'M-H').map(r => ({ id: r.id, status: r.status,
      arrivals: r.trials.filter(t => t.hover?.arrival === true).length,
      tooltipRequests: r.trials.filter(t => t.hover?.tooltipRequested === true).length,
      tooltipShown: r.trials.filter(t => t.hover?.tooltipShown === true).length, changes: r.changes })),
  };
}
export async function runOffspaceSitting(backend, evidence = {}, plan = offspacePlan()) {
  Object.assign(evidence, { ...plan, rows: [], stopped: null });
  const excluded = new Set(); let sibling = false;
  try {
    for (const r of plan.rows) {
      if (r.phase === 'M2' && sittingDecisions(evidence.rows).parity === 'no parity gap') { evidence.stopped = 'NO_PARITY_GAP'; break; }
      if (r.phase === 'M2' && evidence.rows[0]?.trials[0]?.retainedAlive !== true) { evidence.stopped = 'RETAINED_ROOT_UNAVAILABLE'; break; }
      if (r.sibling && !sibling) { await backend.openSibling(); sibling = true; }
      if (r.phase === 'M-H') backend.beginHover?.(); else backend.endHover?.();
      const candidate = r.phase === 'M5' ? sittingDecisions(evidence.rows)[r.route]?.startsWith('candidate:') : true;
      const trials = [];
      if (excluded.has(r.route) || !candidate) trials.push({ skipped: true, reason: 'ROUTE_NOT_PASSED' });
      else for (let n = 1; n <= r.trials; n++) {
        await backend.check();
        const t = await backend.trial(r, n); trials.push(t);
        const desktop = desktopEvidence(t.desktop);
        const stop = t.stopped || t.stop || desktop.stop || (t.error ? 'DISPATCH_UNCONFIRMED' : null);
        if (stop) { evidence.stopped = stop; break; }
        if (desktop.changes.length) excluded.add(r.route);
        if (desktop.changes.length || t.skipped || t.membershipKnown !== true || !desktop.known) break;
      }
      const result = gradeOffspaceRow(r, trials); evidence.rows.push(result);
      if (evidence.stopped) break;
    }
  } catch (error) { evidence.stopped ??= error.code ?? error.message; }
  finally { backend.endHover?.(); evidence.decisions = sittingDecisions(evidence.rows, evidence.stopped); }
  return evidence;
}
