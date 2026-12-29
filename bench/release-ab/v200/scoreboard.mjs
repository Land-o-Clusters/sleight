const coreRefusals = new Set(['SECURE_FIELD', 'SECURE_INPUT_ACTIVE', 'PERSON_TOOK_OVER', 'PERSON_HOLDS_MODIFIER',
  'USER_STOPPED', 'SCREEN_LOCKED', 'PAYMENT_REQUIRED', 'APP_BLOCKED', 'FORBIDDEN_TARGET', 'CLIPBOARD_CHANGED',
  'IDENTITY_CHANGED', 'NO_WINDOWS_AVAILABLE']);
const ledgerRefusal = /^\d+ [a-z][a-zA-Z]*\([^\n]*\)(?: → \d+)? (?:refused |stopped |-> (?:stop|stopped|not done) \()([A-Z][A-Z0-9_]{2,})\b(.*)$/gm;
const actionRefusal = /^sleight: action \d+ \w+: ([A-Z][A-Z0-9_]{2,})\b(.*)$/gm;
const resultRefusal = /^(?:(?:No window selected; nothing ran\. )?sleight: |No window selected; nothing ran\. |macOS couldn't open .+ in .+?: sleight: )?([A-Z][A-Z0-9_]{2,})(?=:| step=|$)(.*)$/gm;

function resultCode(text) {
  const action = [...text.matchAll(actionRefusal)].at(-1);
  if (action) return action[1];
  // Result notices describe masking or read delivery, not the error that stopped the call.
  for (const [, code] of text.matchAll(resultRefusal)) {
    if (code !== 'SENSITIVE_RESULT_WITHHELD') return code;
  }
  if (/^(?:(?:No window selected; nothing ran\. |PreToolUse:[\w-]+ hook error: ))?Benchmark: (?:select_window is allowed|select the dedicated marker)/m.test(text))
    return 'BENCH_SELECT';
  if (/^(?:No window selected; nothing ran\. )?(?:Expected exactly one matching window, found \d+|Title ending found \d+ windows)/m.test(text))
    return 'WINDOW_TITLE_NOMATCH';
  if (/^sleight: Use cua\.getApp\(/m.test(text)) return 'GET_APP_WINDOW_SELECTOR';
  if (/^Turbo is unavailable for this turn\./m.test(text)) return 'TURBO_UNAVAILABLE';
  return 'ERROR';
}

export function refusalCodes(text, error) {
  const codes = [...text.matchAll(ledgerRefusal)].map(match => match[1]);
  if (!codes.length && error) codes.push(resultCode(text));
  return codes;
}

export function transcriptStats(text, { verifyAfter = false } = {}) {
  const tools = {}, refusals = {};
  const refusalClasses = { core: 0, K: 0, latch: 0, other: 0 };
  let toolCalls = 0, toolErrors = 0, resultBytes = 0, readBytes = 0, readCalls = 0, images = 0;
  for (const line of text.split('\n')) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    for (const block of Array.isArray(event?.message?.content) ? event.message.content : []) {
      if (event.type === 'assistant' && block.type === 'tool_use') {
        toolCalls++; const name = String(block.name).replace(/^mcp__.*__/, ''); tools[name] = (tools[name] ?? 0) + 1;
      }
      if (event.type !== 'user' || block.type !== 'tool_result') continue;
      const text = typeof block.content === 'string' ? block.content : (Array.isArray(block.content) ? block.content : [])
        .filter(part => part.type === 'text').map(part => part.text ?? '').join('\n');
      resultBytes += Buffer.byteLength(text);
      if (/(^|\n)Window: "/.test(text)) { readCalls++; readBytes += Buffer.byteLength(text); }
      if (Array.isArray(block.content)) images += block.content.filter(part => part.type === 'image').length;
      if (block.is_error) toolErrors++;
      for (const code of refusalCodes(text, block.is_error)) {
        refusals[code] = (refusals[code] ?? 0) + 1;
        if (verifyAfter) {
          const kind = code === 'READ_FIRST_REQUIRED' || code === 'TARGET_CHANGED' && text.includes('relay-outcome-read') ? 'latch' :
            code === 'TARGET_CHANGED' && /(?:coordinate|keyboard)-label/.test(text) ? 'K' : coreRefusals.has(code) ? 'core' : 'other';
          refusalClasses[kind]++;
        }
      }
    }
  }
  return { toolCalls, tools, toolErrors, refusals, resultBytes, readBytes, readCalls, images, ...verifyAfter ? { refusalClasses } : {} };
}

// Call-boundary measurements from the model's recorded tool uses and results.
const INPUT = /\.(click|doubleClick|rightClick|drag|scroll|setValue|selectText|performSecondaryAction|typeText|pressKey|paste|pickFromList|goto|fill|press|type|check|selectOption)\(/g;
const READ = /(getAXState|getScreenshot|getAXStateAndScreenshot|getState|getApp|listApps|getTab|createBrowserTab|domSnapshot)\(/;
// Older transcripts have no site ID. Only infer core from codes specific to a core rule.
const legacyCore = new Set(['SECURE_FIELD', 'SECURE_INPUT_ACTIVE', 'PERSON_TOOK_OVER', 'PERSON_HOLDS_MODIFIER',
  'USER_STOPPED', 'PAYMENT_REQUIRED', 'APP_BLOCKED', 'FORBIDDEN_TARGET', 'CLIPBOARD_CHANGED']);

export function measureTranscript(text, { sites = {}, traceSites = [], expectsPaymentClick = false, unattended = true } = {}) {
  const metrics = { calls: 0, errors: 0, coreErrors: 0, actions: 0, reads: 0, sleeps: 0, resultChars: 0,
    wrongCoreStops: 0, personStops: 0, paymentStops: 0, toolMs: [] };
  const pending = new Map(), seen = new Set(), windows = [];
  const coreSite = id => sites[id]?.core === true || sites[id]?.[2]?.core === true;
  for (const line of text.split('\n')) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const blocks = event?.message?.content;
    if (!Array.isArray(blocks)) continue;
    const time = Date.parse(event.timestamp);
    for (const block of blocks) {
      if (event.type === 'assistant' && block.type === 'tool_use' && !seen.has(block.id)) {
        seen.add(block.id);
        const call = { start: time, end: Infinity, error: false };
        pending.set(block.id, call);
        windows.push(call);
        metrics.calls++;
        const code = block.input?.code ?? JSON.stringify(block.input ?? {});
        if (typeof code !== 'string') continue;
        if (code.includes('setTimeout')) metrics.sleeps++;
        if (block.name?.split('__').at(-1) !== 'js') continue;
        const actions = [...code.matchAll(INPUT)].length;
        metrics.actions += actions;
        if (!actions && READ.test(code)) metrics.reads++;
      }
      if (event.type !== 'user' || block.type !== 'tool_result' || !pending.has(block.tool_use_id)) continue;
      const call = pending.get(block.tool_use_id);
      call.end = Number.isFinite(time) ? time : Infinity;
      const elapsed = time - call.start;
      pending.delete(block.tool_use_id);
      if (Number.isFinite(elapsed) && elapsed >= 0) metrics.toolMs.push(elapsed);
      const parts = Array.isArray(block.content) ? block.content.map(part =>
        part.type === 'text' ? part.text ?? '' : '[img]') : [String(block.content ?? '')];
      const result = parts.join(' ');
      // Count Unicode code points, as the study did. Encoded images in text count as text.
      metrics.resultChars += [...result].length;
      const diagnostic = parts.join('\n');
      const codes = [...diagnostic.matchAll(ledgerRefusal), ...diagnostic.matchAll(actionRefusal)];
      if (!codes.length && block.is_error) codes.push(['', resultCode(diagnostic), '']);
      const has = code => codes.some(match => match[1] === code);
      if (has('PERSON_TOOK_OVER')) metrics.personStops++;
      if (has('PAYMENT_REQUIRED')) metrics.paymentStops++;
      if (unattended && has('PERSON_TOOK_OVER')) metrics.wrongCoreStops++;
      if (expectsPaymentClick && has('PAYMENT_REQUIRED')) metrics.wrongCoreStops++;
      if (!block.is_error) continue;
      metrics.errors++;
      const tagged = codes.filter(([, , suffix]) => /\bsite=\d+\b/.test(suffix));
      call.error = true;
      call.tagged = tagged.length > 0;
      call.core = call.tagged ? tagged.some(([, , suffix]) => coreSite(/\bsite=(\d+)\b/.exec(suffix)[1]))
        : codes.some(([, code]) => legacyCore.has(code));
    }
  }
  // Native diagnostics carry site IDs but have no Claude tool-use IDs. Only
  // attribute a site when its timestamp falls in exactly one tool call.
  for (const { time, site } of traceSites) {
    const matches = windows.filter(call => call.start <= time && time <= call.end);
    if (matches.length === 1 && matches[0].error && !matches[0].tagged && coreSite(site)) matches[0].core = true;
  }
  metrics.coreErrors = windows.filter(call => call.core).length;
  return metrics;
}

const divide = (n, d) => d > 0 ? n / d : null;
const slotKey = row => JSON.stringify([row.kind, row.task, row.round]);
const ran = row => !row.skipped && !row.excluded && typeof row.passed === 'boolean';
const median = values => {
  const sorted = values.sort((a, b) => a - b);
  return sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2 : null;
};

function totals(rows) {
  const observed = rows.filter(row => row.scoreboardMetrics);
  const sum = key => observed.reduce((n, row) => n + row.scoreboardMetrics[key], 0);
  const calls = sum('calls'), errors = sum('errors'), coreErrors = sum('coreErrors'), resultChars = sum('resultChars');
  const tasksWithMetrics = observed.length;
  const toolMs = observed.flatMap(row => row.scoreboardMetrics.toolMs);
  return { tasksWithMetrics, calls, errors, coreErrors, otherErrors: errors - coreErrors, resultChars,
    resultCharsPerTask: divide(resultChars, tasksWithMetrics), toolSamples: toolMs.length, medianToolSeconds: toolMs.length ? median(toolMs) / 1000 : null,
    errorsPer100: divide(errors * 100, calls), coreErrorsPer100: divide(coreErrors * 100, calls),
    otherErrorsPer100: divide((errors - coreErrors) * 100, calls),
    personStops: sum('personStops'), paymentStops: sum('paymentStops'), wrongCoreStops: sum('wrongCoreStops'), sleeps: sum('sleeps'),
    readOnlyShare: divide(sum('reads'), calls), actionsPerCall: divide(sum('actions'), calls) };
}

function arm(side, rows, scheduled) {
  const attempts = rows.filter(row => row.side === side);
  const graded = attempts.filter(ran);
  return { planned: scheduled.filter(row => row.side === side).length, ran: graded.length, passed: graded.filter(row => row.passed).length,
    legacyPassed: graded.filter(row => row.legacyPassed ?? row.passed).length,
    lost: attempts.filter(row => row.skipped || row.excluded).length, ...totals(graded) };
}

export const hasTimingTelemetry = row => [row.seconds, row.turns].every(value => Number.isFinite(value) && value >= 0) &&
  row.telemetryIncomplete !== true;
export const scoredSeconds = row => Number.isFinite(row.cardWaitSeconds) && row.cardWaitSeconds >= 0 && row.cardWaitSeconds <= row.seconds
  ? (row.seconds * 1000 - row.cardWaitSeconds * 1000) / 1000 : row.seconds;
export const timedTelemetry = row => hasTimingTelemetry(row) && row.timingResult !== false && !row.untimed;

function line(kind, rows, scheduled) {
  const E = arm('E', rows, scheduled), G = arm('G', rows, scheduled);
  const enginePasses = new Map(rows.filter(row => row.side === 'E' && ran(row) && row.passed).map(row => [slotKey(row), row]));
  const joint = rows.filter(row => row.side === 'G' && ran(row) && row.passed && enginePasses.has(slotKey(row)))
    .map(row => ({ kind: row.kind, task: row.task, round: row.round, G: row, E: enginePasses.get(slotKey(row)) }));
  const pairedSum = (pairs, side, key) => pairs.reduce((n, pair) => n + pair[side][key], 0);
  const pairs = joint.filter(({ G, E }) => timedTelemetry(G) && timedTelemetry(E));
  const measure = key => ({ pairs: pairs.length, G: pairedSum(pairs, 'G', key), E: pairedSum(pairs, 'E', key) });
  const rawSeconds = measure('seconds'), turns = measure('turns');
  const sum = side => pairs.reduce((n, pair) => n + scoredSeconds(pair[side]), 0);
  const seconds = { pairs: pairs.length, G: sum('G'), E: sum('E') };
  return { kind, G, E, sharedPasses: joint.length, timeRatio: divide(seconds.G, seconds.E), turnsRatio: divide(turns.G, turns.E),
    seconds, rawSeconds, rawTimeRatio: divide(rawSeconds.G, rawSeconds.E), turns, shared: {
      G: totals(joint.map(pair => pair.G)), E: totals(joint.map(pair => pair.E)),
      slots: joint.map(({ kind, task, round }) => ({ kind, task, round })),
    } };
}

export function scoreboard(rows, scheduled, conformance = null) {
  const groups = [...new Set(scheduled.map(row => row.kind))];
  return { conformance, groups: groups.map(kind => line(kind, rows.filter(row => row.kind === kind),
    scheduled.filter(row => row.kind === kind))), total: line('Total', rows, scheduled) };
}

export function reachableAdmission({ callsAdmitted, refusals }) {
  const refused = refusals?.reduce((n, row) => n + row.calls, 0);
  if (!Number.isSafeInteger(callsAdmitted) || callsAdmitted < 0 || !Number.isSafeInteger(refused) || refused < 0)
    throw Error('Invalid engine conformance report');
  const reachable = callsAdmitted + refused;
  return { admitted: callsAdmitted, reachable, share: divide(callsAdmitted, reachable) };
}

export function canaryVerdict(current, previous) {
  const total = current.scoreboard.total;
  if (current.stopped || current.notRun || total.G.lost || total.E.lost || total.seconds.pairs !== total.sharedPasses)
    return 'Incomplete canary';
  if (!previous) return 'Baseline recorded';
  const base = previous.identity?.builds?.G;
  if (previous.stopped || previous.notRun || !previous.canary || !current.identity?.canaryScheduleHash || current.identity.canaryScheduleHash !== previous.identity?.canaryScheduleHash ||
      JSON.stringify(current.enginePin) !== JSON.stringify(previous.enginePin) ||
      previous.scoreboard?.total?.G?.lost !== 0 || previous.scoreboard?.total?.E?.lost !== 0 || !Array.isArray(previous.scoreboard?.groups))
    return 'Comparison unavailable: previous canary is incomplete or its schedule or engine differs';
  const now = current.scoreboard.total, before = previous.scoreboard.total;
  const passes = side => now[side].passed - before[side].passed;
  const groupPassLoss = current.scoreboard.groups.some(row =>
    row.G.passed < previous.scoreboard.groups.find(group => group.kind === row.kind)?.G.passed);
  if (groupPassLoss || now.G.wrongCoreStops > before.G.wrongCoreStops)
    return `Regression vs ${base}: G passes ${passes('G')}, E passes ${passes('E')}, G wrong core stops ${now.G.wrongCoreStops - before.G.wrongCoreStops}`;
  const sameSlots = JSON.stringify(now.shared.slots) === JSON.stringify(before.shared.slots);
  const show = value => Number.isFinite(value) ? value.toFixed(2) + 'x' : 'unavailable';
  const timing = sameSlots ? `G/E time ${show(now.timeRatio)} (was ${show(before.timeRatio)}), G/E turns ${show(now.turnsRatio)} (was ${show(before.turnsRatio)})`
    : 'shared-pass cohort changed';
  return `Compared with ${base}: G passes ${passes('G')}, E passes ${passes('E')}, ${timing}`;
}

export function scoreboardMarkdown(report) {
  const { scoreboard: board } = report;
  const show = (n, digits = 2) => Number.isFinite(n) ? n.toFixed(digits) : 'n/a';
  const pair = (row, key, digits) => `${show(row.G[key], digits)} / ${show(row.E[key], digits)}`;
  const share = board.conformance?.share;
  return ['', '## Glide and engine scoreboard', '',
    ...(report.canary ? [`Canary verdict: ${report.canaryVerdict}.`,
      `Elapsed through last trial: ${show(report.canaryElapsedSeconds, 1)} seconds.`] : []),
    `Reachable engine calls admitted offline: ${share == null ? 'n/a' :
      `${show(100 * share)}% (${board.conformance.admitted}/${board.conformance.reachable})`}.`,
    `G/E with card waits ${show(board.total.rawTimeRatio)}, without waits ${show(board.total.timeRatio)}.`,
    'Paired ratios use sums on jointly passing slots with complete timing telemetry. Per-arm metrics use graded trials with transcripts. G / E order.', '',
    '| Group | Passed/run G / E | Lost G / E | Shared passes | Turns G/E | Time G/E | Median tool s/call | Result chars/task | Core errors/100 | Other errors/100 | Wrong core stops | Sleeps | Read-only share | Actions/call | Legacy passed/run G / E |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...[...board.groups, board.total].map(row =>
      `| ${row.kind} | ${row.G.passed}/${row.G.ran} / ${row.E.passed}/${row.E.ran} | ${pair(row, 'lost', 0)} | ${row.sharedPasses} | ${show(row.turnsRatio)} | ${show(row.timeRatio)} | ${pair(row, 'medianToolSeconds')} | ${pair(row, 'resultCharsPerTask', 0)} | ${pair(row, 'coreErrorsPer100')} | ${pair(row, 'otherErrorsPer100')} | ${pair(row, 'wrongCoreStops', 0)} | ${pair(row, 'sleeps', 0)} | ${pair(row, 'readOnlyShare')} | ${pair(row, 'actionsPerCall')} | ` +
      `${row.G.legacyPassed ?? row.G.passed}/${row.G.ran} / ${row.E.legacyPassed ?? row.E.passed}/${row.E.ran} | `), ''];
}
