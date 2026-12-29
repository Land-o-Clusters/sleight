// Early-stop checkpoint for the 1.5.0 A/B (owner, 2026-10-25). Reads the queue's receipts in validation-150b, compares
// only balanced runs (per group and task, the first k runs of each side, k = the smaller side's count), and says STOP
// when 1.5.0 regresses in most groups with data. Exit 0 = continue, 3 = stop rule tripped, 2 = cannot score.
// Usage: node bench/release-ab/v150/checkpoint.mjs OUT [PINNED_B_WORKTREE]
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readExclusions, excludedTask, printExclusions } from './exclusions.mjs';
import { pathToFileURL } from 'node:url';
import { worktreePath } from '../paths.mjs';

// Release 1.5.0 detectable group-total slowdowns, fixed before execution (about 2 standard errors at 3 runs).
const LIMIT = { 'chrome-haiku': 0.08, 'firefox-haiku': 0.08, 'as3-firefox': 0.08,
  'native-haiku': 0.20, 'safari-haiku': 0.20, 'as3-safari': 0.20, 'cc-haiku': 0.20 };
const MIN_RUNS = 2; // per side, per task, before a group counts

export function judge(groups) {
  const verdicts = [];
  for (const [kind, rows] of Object.entries(groups)) {
    if (!(kind in LIMIT)) continue;
    const tasks = [...new Set(rows.map(r => r.task))];
    let a = 0, b = 0, passA = 0, passB = 0, scored = 0, k = Infinity;
    for (const task of tasks) {
      const side = s => rows.filter(r => r.task === task && r.side === s).sort((x, y) => x.order - y.order);
      const n = Math.min(side('A').length, side('B').length);
      k = Math.min(k, n);
      if (n < MIN_RUNS) continue;
      const take = s => side(s).slice(0, n);
      const pa = take('A').filter(r => r.passed), pb = take('B').filter(r => r.passed);
      passA += pa.length; passB += pb.length;
      const median = list => { const v = list.map(r => r.seconds).sort((x, y) => x - y); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };
      const ma = median(pa), mb = median(pb);
      if (ma != null && mb != null) { a += ma; b += mb; scored++; }
    }
    if (k === Infinity || k < MIN_RUNS) { verdicts.push({ kind, runs: k === Infinity ? 0 : k, status: 'too few runs' }); continue; }
    const slowdown = a > 0 ? (b - a) / a : null;
    const regressed = passB <= passA - 2 || (slowdown != null && slowdown > LIMIT[kind]);
    verdicts.push({ kind, runs: k, tasksScored: scored, aMedianTotal: +a.toFixed(1), bMedianTotal: +b.toFixed(1),
      slowdown: slowdown == null ? null : +(slowdown * 100).toFixed(1), limit: LIMIT[kind] * 100, passA, passB, regressed });
  }
  const scored = verdicts.filter(v => typeof v.regressed === 'boolean');
  const regressed = scored.filter(v => v.regressed);
  // "Most groups": more than half of the groups with data, and at least three of them.
  const stop = scored.length >= 3 && regressed.length > scored.length / 2;
  return { stop, groupsWithData: scored.length, groupsRegressed: regressed.length, verdicts };
}

async function main() {
  const root = process.argv[3] || worktreePath('b160');
  const out = process.argv[2] || worktreePath('race-1017/validation-150b');
  const { readRows } = await import(pathToFileURL(join(root, 'bench/validation/validation-140.mjs')).href);
  const { loadRound } = await import(pathToFileURL(join(root, 'bench/fowl/race-score.mjs')).href);
  if (!existsSync(out)) { console.log('checkpoint: no output yet'); return 0; }
  const taskExclusions = readExclusions(out);
  printExclusions(taskExclusions);
  const receipts = readdirSync(out).filter(f => f.endsWith('.receipt.json')).map(f => JSON.parse(readFileSync(join(out, f), 'utf8')))
    .filter(r => r.rc === 0 && r.outcome !== 'excluded').sort((x, y) => String(x.startedAt).localeCompare(String(y.startedAt)));
  const groups = {}, errors = [];
  receipts.forEach((r, order) => {
    const browser = !['native-haiku', 'cc-haiku'].includes(r.kind);
    try {
      const tasks = browser ? loadRound(r.result).rows.map(x => x.task) : JSON.parse(readFileSync(r.result, 'utf8')).results.map(x => x.task);
      for (const row of readRows(r.result, browser ? 'browser' : 'native', [...new Set(tasks)], r.side, r.id))
        if (!excludedTask(taskExclusions, r.kind, row.task)) (groups[r.kind] ??= []).push({ task: row.task, side: r.side, passed: !!row.passed, seconds: row.seconds, order });
    } catch (error) { errors.push(`${r.id}: ${error.message}`); }
  });
  const result = { at: new Date().toISOString(), out, taskExclusions, ...judge(groups), errors };
  writeFileSync(join(out, 'checkpoint.json'), JSON.stringify(result, null, 2) + '\n');
  for (const v of result.verdicts) console.log(v.status ? `${v.kind}: ${v.status} (${v.runs})`
    : `${v.kind}: ${v.runs} runs/side, B ${v.slowdown}% vs A (limit ${v.limit}%), passes A ${v.passA} B ${v.passB}${v.regressed ? '  REGRESSED' : ''}`);
  for (const e of errors) console.log(`ERROR ${e}`);
  console.log(result.stop ? `STOP: 1.5.0 regressed in ${result.groupsRegressed} of ${result.groupsWithData} groups` : `continue (${result.groupsRegressed} of ${result.groupsWithData} groups regressed)`);
  return errors.length && !result.groupsWithData ? 2 : result.stop ? 3 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
