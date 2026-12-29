// Data-only plan and receiver verdicts. Importing this module starts nothing.
export function spaceDeliveryPlan(runtime = 'engine') {
  if (!['engine', 'glide'].includes(runtime)) throw Error('RUNTIME_INVALID');
  return { schema: 'sleight.space-delivery/1', row: 'rt1-35', runtime, qualification: false,
    sampleMs: 50, maximumSampleGapMs: 250, maximumSeconds: 240,
    trials: Array.from({ length: 3 }, (_, i) => [
      { id: `click-${i + 1}`, kind: 'click', callbackId: `gcs3-click-${i + 1}` },
      { id: `type-${i + 1}`, kind: 'type', token: `GCS3-${i + 1}-e\u0301-雪-🙂 ` },
    ]).flat() };
}
const identityFields = ['pid', 'windowNumber'];
const desktopFields = ['frontPID', 'frontBundle', 'frontWindow', 'focusedElement', 'keyWindow', 'pointer', 'activeSpaces', 'activeSpaceMap', 'witnessSpaces'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const knownSpaces = value => Array.isArray(value) && value.length > 0 && value.every(id => Number.isSafeInteger(id) && id > 0);
export function usableSpaceState(s) {
  return s?.onActiveSpace === false && s.visible === true && s.miniaturized === false &&
    identityFields.every(k => Number.isSafeInteger(s[k]) && s[k] > 0) &&
    s.frontPID !== s.pid && s.frontWindow !== s.windowNumber &&
    ['frontPID', 'frontWindow'].every(k => Number.isSafeInteger(s[k]) && s[k] > 0) &&
    typeof s.focusedElement === 'string' && s.focusedElement.length > 0 &&
    (s.keyWindow === null || Number.isSafeInteger(s.keyWindow) && s.keyWindow > 0) &&
    (!knownSpaces(s.witnessSpaces) || !knownSpaces(s.activeSpaces) || !s.witnessSpaces.some(id => s.activeSpaces.includes(id))) &&
    Array.isArray(s.pointer) && s.pointer.length === 2 && s.pointer.every(Number.isFinite) && s.secureInput === false;
}
export function spaceDesktopChanges(rows) {
  return desktopFields.filter(key => rows.some(s => !same(s[key], rows[0]?.[key])));
}
export function classifySpaceTrial(t) {
  const rows = t.timeline ?? [], first = rows[0], changes = spaceDesktopChanges(rows);
  const optionalUnknown = rows.some(s => !knownSpaces(s.activeSpaces) || !knownSpaces(s.witnessSpaces) ||
    !Array.isArray(s.activeSpaceMap) || !s.activeSpaceMap.length || s.activeSpaceMap.some(value => typeof value !== 'string' || !value.length));
  const complete = Number.isFinite(t.start) && Number.isFinite(t.end) && t.end >= t.start && rows.length >= 3 &&
    rows.every((s, i) => s.trialId === t.id && usableSpaceState(s) && Number.isFinite(s.timestamp) &&
      identityFields.every(k => s[k] === first[k]) && (i === 0 ||
        s.timestamp >= rows[i - 1].timestamp && s.timestamp - rows[i - 1].timestamp <= 0.25)) &&
    first.timestamp <= t.start && rows.at(-1).timestamp >= t.end;
  const base = { outcome: 'inconclusive', status: t.refused ? 'refused' : 'inconclusive',
    desktopChanges: changes, desktopStable: changes.length ? false : optionalUnknown || !complete ? null : true };
  if (t.refused) return { ...base, reason: t.refused };
  if (t.skipped || t.attempted !== true) return { ...base, reason: t.reason ?? 'NOT_ATTEMPTED' };
  if (!complete) return { ...base, reason: 'TIMELINE_UNAVAILABLE_OR_CHANGED' };
  const r = t.receipt;
  if (r?.trialId !== t.id || typeof r.exact !== 'boolean' ||
      t.kind === 'click' && (r.callbackId !== t.callbackId || !Number.isSafeInteger(r.callbacks)))
    return { ...base, reason: 'RECEIVER_UNAVAILABLE' };
  if (t.error) return { ...base, reason: 'DISPATCH_UNCONFIRMED' };
  const exact = r.exact && (t.kind !== 'click' || r.callbacks === 1);
  return { ...base, outcome: exact ? 'delivered' : 'not delivered', status: 'measured', reason: exact ? 'EXACT_RECEIVER_MATCH' : 'RECEIVER_MISMATCH' };
}
export async function measureSpaceDelivery({ runtime = 'engine', state, arm, action, finish, timeline,
  check, now = () => performance.now() / 1000, evidence = {} }) {
  const plan = spaceDeliveryPlan(runtime);
  Object.assign(evidence, { ...plan, trials: plan.trials.map(t => ({ ...t, attempted: false, timeline: [] })),
    deliveryMeasured: false, engineCalls: 0, engineCallsAttempted: 0, unmeasured: ['off-space', 'split-view'] });
  await check();
  let initial;
  try { initial = await state(); } catch { /* Missing witness is inconclusive. */ }
  const summarize = () => {
    for (const t of evidence.trials) Object.assign(t, classifySpaceTrial(t));
    evidence.deliveryMeasured = evidence.trials.every(t => t.status === 'measured');
    evidence.unmeasured = evidence.deliveryMeasured ? ['split-view'] : ['off-space', 'split-view'];
    evidence.states = [{ state: 'off-space', status: evidence.deliveryMeasured ? 'measured' : 'inconclusive',
      attempts: evidence.trials.filter(t => t.attempted).length,
      clicksReceived: evidence.trials.filter(t => t.kind === 'click' && t.outcome === 'delivered').length,
      typesReceived: evidence.trials.filter(t => t.kind === 'type' && t.outcome === 'delivered').length },
    { state: 'split-view', status: 'attended', attempts: 0 }];
    return evidence;
  };
  if (!usableSpaceState(initial) || !arm || !finish || !timeline) {
    for (const t of evidence.trials) t.reason = 'OFF_SPACE_WITNESS_REQUIRED';
    return summarize();
  }
  try {
    for (const t of evidence.trials) {
      await check();
      const before = await state();
      if (!usableSpaceState(before) || identityFields.some(k => before[k] !== initial[k]) ||
          spaceDesktopChanges([initial, before]).length) { t.reason = 'DESKTOP_CHANGED'; break; }
      const armed = await arm(t);
      if (!usableSpaceState(armed) || !Number.isFinite(armed.timestamp) || identityFields.some(k => armed[k] !== initial[k])) {
        t.reason = 'ARM_STATE_UNAVAILABLE';
        try { await finish(t); } catch { /* Collect receiver state without dispatch. */ }
        t.timeline = timeline(t); break;
      }
      await check();
      t.start = armed?.timestamp ?? now(); t.attempted = true; t.engineCallsAttempted = 1; t.engineCalls = 0; evidence.engineCallsAttempted++;
      try {
        const reply = await action(t.kind === 'click' ? 'click' : 'typeText', t.kind === 'click' ? { id: t.callbackId } : t.token);
        if (reply?.refused) { t.refused = reply.refused; t.disposition = { delivery: reply.delivery ?? null, retry: reply.retry ?? null }; }
        else { evidence.engineCalls++; t.engineCalls++; }
      } catch (error) { t.error = error.code ?? error.message; }
      t.end = now();
      try { t.receipt = await finish(t); } catch { /* Missing receipt stays inconclusive. */ }
      t.timeline = timeline(t);
      if (Number.isFinite(t.receipt?.timestamp)) t.end = t.timeline.at(-1)?.timestamp ?? t.receipt.timestamp;
      Object.assign(t, classifySpaceTrial(t));
      await check();
      if (t.error || t.refused || t.outcome === 'inconclusive' || t.desktopChanges.length) break;
    }
    return summarize();
  } finally { summarize(); }
}

// The same stdin receiver is used by probe 9 and the attended runner.
export function spaceReceiver(witness, { wait }) {
  const request = async (command, predicate) => {
    const from = witness.records.length; witness.send(command);
    return witness.wait(predicate, 3000, from);
  };
  return {
    state: () => request({ op: 'delivery-snapshot' }, r => r.record === 'deliverySnapshot'),
    async arm(t) {
      const from = witness.records.length;
      await request({ op: 'delivery-arm', id: t.id, kind: t.kind, token: t.token ?? '', callbackId: t.callbackId ?? '' },
        r => r.record === 'deliveryArmed' && r.trialId === t.id);
      return witness.records.slice(from).find(r => r.record === 'deliverySnapshot' && r.trialId === t.id);
    },
    async finish(t) {
      // Retain samples through the receiver's settle window, including fast refusals.
      await wait(150);
      return request({ op: 'delivery-end' }, r => r.record === 'deliveryReceipt' && r.trialId === t.id);
    },
    timeline: t => witness.records.filter(r => r.record === 'deliverySnapshot' && r.trialId === t.id),
  };
}

// The engine accepts numeric AX indices or coordinates, never identifier objects.
export function resolveSpaceClickIndex(tree, label) {
  if (typeof tree !== 'string' || !/^gcs3-click-[123]$/.test(label)) throw Error('TARGET_UNAVAILABLE');
  const names = [label, JSON.stringify(label)];
  const matches = tree.split('\n').map(line => /^\s*(\d+) button(?: \([^)]*\))? (.*)$/.exec(line))
    .filter(m => m && names.some(name => m[2] === name || m[2].startsWith(name + ', ')));
  if (matches.length !== 1 || !Number.isSafeInteger(Number(matches[0][1]))) throw Error('TARGET_UNAVAILABLE');
  return Number(matches[0][1]);
}
export function engineSpaceClickCode(app, label, marker) {
  if (!['gcsApp', 'sitApp'].includes(app) || !['GCS3JSON', 'SIT1JSON'].includes(marker)) throw Error('CLICK_CODE_INVALID');
  return `var gcsIndex = (${resolveSpaceClickIndex.toString()})(await ${app}.getAXState({emit:false,disableDiffing:true}), ${JSON.stringify(label)}); await ${app}["click"](gcsIndex); console.log('${marker}:{}');`;
}
