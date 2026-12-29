// Development comparison only. Times are seconds per four-slot block from the
// ab20 replay (round 2 plus the mean of rounds 1 and 3). No warm-start credit.
export const blocks = [
  ['native-haiku', 'textedit-window-drag', 430],
  ['native-haiku', 'finder-create-folder', 123],
  ['safari-haiku', 'form-travel', 413],
  ['safari-haiku', 'form-settings', 615],
  ['safari-haiku', 'form-checkout', 577],
  ['cc-haiku', 'cc-dropdown-slow-firefox', 159],
  ['cc-haiku', 'cc-list-native', 398],
  ['native-haiku', 'textedit-edit', 85],
  ['native-haiku', 'textedit-two-windows', 167],
  ['native-haiku', 'finder-rename', 99],
  ['safari-haiku', 'demoid', 298],
  ['safari-haiku', 'size-guide', 208],
  ['as3-safari', 'survey-p09', 290],
  ['cc-haiku', 'cc-new-tab-safari', 211],
  ['cc-haiku', 'cc-dropdown-slow-safari', 190],
  ['firefox-haiku', 'demoid', 106],
  ['firefox-haiku', 'handoff', 128],
  ['as3-firefox', 'survey-p10', 140],
  ['cc-haiku', 'cc-list-firefox', 148],
  ['cc-haiku', 'cc-new-tab-firefox', 87],
  ['as3-firefox', 'smoke-red', 76],
];
export const warning = '# Development comparison only. A release requires the full bank.';
export const look = 16;
export const threshold = 4;
const rule = `Stop at ${look * 4} slots only if either build leads by at least ${threshold} passes and wins the two-sided task sign test (p ≤ 0.05). Speed remains provisional.`;
export function printFast(print) {
  print(warning);
  print('# A = baseline Glide, G = candidate Glide. Two rounds per task, reversing first build.');
  print('# Live preflight ~1.1 min plus preparation. Cold browser starts. Holds and retries add time.');
  for (const part of [blocks.slice(0, look), blocks.slice(look)]) {
    const minutes = part.reduce((n, block) => n + block[2], 0) / 60;
    print(`# ${part.length * 4} slots, ${minutes.toFixed(1)} min from recorded E/G attempts.`);
  }
  print(`# Total ${blocks.length * 4} slots, ~${(blocks.reduce((n, block) => n + block[2], 0) / 60 + 1.1).toFixed(1)} min including preflight.`);
  print('# ' + rule);
}

function slot(kind, task, side, round) {
  return { kind, task, side, round, runtime: 'own', runtimeEnv: 'own', id: `${kind}-${task}-${side}-r${round}` };
}
export function fastPlan() {
  return blocks.flatMap(([kind, task], i) => [...(i % 2 ? 'GAAG' : 'AGGA')]
    .map((side, j) => slot(kind, task, side, j < 2 ? 1 : 2)));
}
export const probes = [slot('as3-safari', 'smoke-red', 'A', 0), slot('as3-firefox', 'smoke-red', 'G', 0)];

export const agentTimeout = row => row.class === 'glide-fail' && row.passed === false && row.facts?.timeoutPhase === 'agent';

export function accountProblem(message) {
  if (/not (?:logged|signed) in|please (?:run )?\/login|login (?:required|expired)|authentication[_ ](?:error|failed|required)|(?:invalid|expired) (?:api key|oauth token)|ACCOUNT_LOGIN_UNVERIFIED/i.test(message)) return 'LOGIN_LOST';
  if (/\b(?:usage|rate|session|weekly|monthly|spending)[ _-]limit(?:ed|s|_error)?\b|hit your (?:\w+ )?limit|quota (?:exceeded|exhausted)|API Error: 429/i.test(message)) return 'USAGE_LIMIT';
}

export function pauseReason(row) {
  const timeout = agentTimeout(row);
  if (row.cleanupWarning || row.cleanupError || row.quarantine?.exited === false || row.groupClean === false ||
      timeout && row.quarantine?.exited !== true) return 'cleanup';
  if (row.skipped || row.void || row.class && !['pass', 'glide-fail'].includes(row.class) ||
      row.facts?.interrupted || typeof row.passed !== 'boolean' || row.facts?.setupFailed || row.facts?.observerError ||
      row.facts?.approvalStop || row.facts?.appDialog || row.facts?.timeoutPhase && !timeout)
    return row.reason || 'ungraded';
  // The agent cap sends SIGINT. A missing final report or exit 130 is expected.
  if (timeout) return;
  if (!row.passed && !(row.toolCalls > 0 || row.transcript?.toolCalls > 0)) return 'NO_TOOL_CALL: check login and quota';
  if (row.receiptError || row.childFailed && row.childExit !== 1)
    return row.reason || row.receiptError || 'ungraded';
  if (row.passed && (!(speedSeconds(row) > 0) || !Number.isFinite(row.seconds) || !row.glideServed)) return 'missing timing or serving proof';
}

export function speedSeconds(row) {
  const wait = row.cardWaitSeconds ?? 0;
  return Number.isFinite(wait) && wait >= 0 ? row.seconds - wait : NaN;
}

// One look. Count a task once even if its two rounds both favor the same build.
export function screen(deltas) {
  const delta = deltas.reduce((sum, d) => sum + d, 0);
  if (deltas.length !== look || Math.abs(delta) < threshold) return null;
  const n = deltas.filter(Boolean).length, losses = deltas.filter(d => d * delta < 0).length;
  let term = 1, tail = 1;
  for (let i = 1; i <= losses; i++) {
    term *= (n - i + 1) / i;
    tail += term;
  }
  const p = 2 * tail / 2 ** n;
  return p <= .05 ? { leader: delta > 0 ? 'G' : 'A', margin: Math.abs(delta), p } : null;
}

// Approximate 97.5% t quantile via the inverse-df expansion, with small df tabulated.
function critical(df) {
  if (df <= 9) return [Infinity, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262][df];
  return 1.959964 + 2.37227 / df + 2.8225 / df ** 2 + 2.556 / df ** 3;
}

// Cluster the intercept-only log ratio by task so copies of a receipt cannot add
// independent clusters. Retain pair weighting, including extra rounds for tier A.
export function score(pairs) {
  const clusters = new Map();
  let g = 0, ref = 0, log = 0, n = 0, wall = 0, agent = 0;
  for (const p of pairs) {
    g += p.g;
    ref += p.ref;
    wall += p.wall;
    agent += p.agent;
    if (p.log === null) continue;
    n++;
    log += p.log;
    if (!clusters.has(p.task)) clusters.set(p.task, { sum: 0, count: 0 });
    const c = clusters.get(p.task);
    c.sum += p.log;
    c.count++;
  }
  const k = clusters.size;
  if (k < 2) return { g, ref, n, k, ratio: null, lo: null, hi: null };
  const mean = log / n;
  let ss = 0;
  for (const c of clusters.values()) ss += (c.sum - mean * c.count) ** 2;
  const margin = critical(k - 1) * Math.sqrt(k / (k - 1) * ss) / n;
  const ratio = Math.exp(mean), lo = Math.exp(mean - margin), hi = Math.exp(mean + margin);
  return { slots: pairs.length * 2, g, ref, n, k, ratio, lo, hi, wall, agent,
    interval: hi < 1 ? -1 : lo > 1 ? 1 : 0, equivalent: lo >= .9 && hi <= 1.1 };
}

export function fastSummary(rows, speedTasks, earlyStop) {
  const pairs = [];
  for (let i = 0; i + 1 < rows.length; i += 2) {
    const [a, g] = rows[i].side === 'A' ? [rows[i], rows[i + 1]] : [rows[i + 1], rows[i]];
    if (a.side !== 'A' || g.side !== 'G' || a.kind !== g.kind || a.task !== g.task || a.round !== g.round)
      throw Error('FAST_PAIR_MISMATCH');
    const both = a.passed && g.passed;
    pairs.push({ task: a.kind + '/' + a.task, g: +g.passed, ref: +a.passed, agent: 0, wall: 0,
      log: both ? Math.log(speedSeconds(g) / speedSeconds(a)) : null,
      elapsedLog: both ? Math.log(g.seconds / a.seconds) : null });
  }
  const measured = list => {
    const { wall, agent, slots, ...stats } = score(list);
    return { pairs: list.length, ...stats };
  };
  const subset = pairs.filter(p => speedTasks.has(p.task));
  const cardWaitSeconds = { A: 0, G: 0 };
  for (const row of rows) cardWaitSeconds[row.side] += row.cardWaitSeconds ?? 0;
  return { ...measured(pairs), rule, earlyStop, cardWaitSeconds, elapsed: measured(pairs.map(p => ({ ...p, log: p.elapsedLog }))),
    speed: { ...measured(subset), tasks: new Set(subset.map(p => p.task)).size } };
}
export function fastMarkdown(report) {
  const data = report.fast;
  const line = s => `A ${s.ref}/${s.pairs}, G ${s.g}/${s.pairs} paired passes. G/A ` +
    (s.ratio === null ? 'insufficient data' : `${s.ratio.toFixed(3)} [95% CI ${s.lo.toFixed(3)}, ${s.hi.toFixed(3)}] on ${s.n} joint passes`);
  return [warning, `All tasks excluding card waits — ${line(data)}`, `Speed subset (${data.speed.tasks} of 9) — ${line(data.speed)}`,
    `All tasks including card waits — ${line(data.elapsed)}`,
    `Recorded card wait — A ${data.cardWaitSeconds.A.toFixed(3)} s, G ${data.cardWaitSeconds.G.toFixed(3)} s.`,
    `Baseline A ${report.identity?.builds?.A}, candidate G ${report.identity?.builds?.G}. Both Glide.`, rule,
    ...(report.identity?.hashes?.A?.bench !== report.identity?.hashes?.G?.bench
      ? ['Benchmark trees differ. Check harness changes before attributing differences to the builds.'] : []),
    data.earlyStop ? `Stopped early. ${data.earlyStop.leader} leads by ${data.earlyStop.margin} passes (p=${data.earlyStop.p}).` :
      report.stopped || report.notRun ? 'Incomplete. No decision.' : 'Finished all tasks.',
    ''].join('\n');
}
