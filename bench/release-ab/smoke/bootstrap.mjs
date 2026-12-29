// Fixed-seed within-cell bootstrap from the A side, independently for A and B.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { groups, judge } from './policy.mjs';
export function simulate(trials = 20000, seed = 0x1026140, flakeRate = 0) {
  if (!Number.isInteger(trials) || trials < 1 || !Number.isFinite(flakeRate) || flakeRate < 0 || flakeRate > 1) throw Error('Invalid bootstrap parameters');
  const fixture = JSON.parse(readFileSync(new URL('./baseline-140.json', import.meta.url)));
  let state = seed >>> 0;
  const random = () => { state = (Math.imul(1664525, state) + 1013904223) >>> 0; return state / 4294967296; };
  let nullPass = 0, chromeFailures = 0;
  for (let i = 0; i < trials; i++) {
    const rows = Object.entries(groups).flatMap(([kind, group]) => group.tasks.flatMap(task => ['A', 'B'].flatMap(side =>
      Array.from({ length: group.runs }, () => {
        const values = fixture.cells[kind][task], sample = values[Math.floor(random() * values.length)];
        const failed = flakeRate > 0 && random() < flakeRate;
        return { kind, task, side, ...sample, passed: sample.passed && !failed };
      }))));
    if (judge(rows).pass) nullPass++;
    const slow = rows.filter(r => r.kind === 'chrome-haiku').map(r => ({ ...r, seconds: r.seconds * (r.side === 'B' ? 1.15 : 1) }));
    if (judge(slow).verdicts.find(v => v.kind === 'chrome-haiku').reasons.length) chromeFailures++;
  }
  return { trials, seed, flakeRate, nullPass, nullPassRate: nullPass / trials, chromeFailures, chromeDetectionRate: chromeFailures / trials };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify([0, 0.005, 0.01, 0.02].map(rate => simulate(20000, 0x1026140, rate)), null, 2));
