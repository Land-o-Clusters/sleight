import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { macCommandSkip } from './requirements.mjs';
import { stageDumpSource } from './fixtures/stage-dump-host.mjs';
import { stageDumpRunner } from './fixtures/stage-dump-batch.mjs';
import { runStageFuzz } from './fixtures/stage-stateful-fuzz.mjs';

describe('native stage stateful fuzz', { skip: macCommandSkip('xcrun') }, () => {
  // Keep the oracle's 60 s budget and give every prefix fresh runtime state
  // in the same no-window dump runner as the geometry tests.
  const folder = realpathSync(trackTemp(mkdtempSync(join(tmpdir(), 'sleight-stage-stateful-'))));
  const stage = stageDumpRunner(folder, stageDumpSource), host = stage.host;
  after(() => { stage.close(); rmSync(folder, { recursive: true, force: true }); });
  const run = ({ args, input }) => stage.run(args, input, { maxBuffer: 256 * 1024 * 1024, timeout: 60000 });

  const reviewerDumps = new Map();
  const dumpKey = ({ host, args, input }) => JSON.stringify([host, args, input]);

  test('reviewer stateful fuzz has zero violations across five display topologies', { timeout: 900000 }, t => {
    const result = runStageFuzz(host(), { seed0: 1, cases: 100, maxSteps: 14, stepBudget: 3000,
      useDump(request) {
        const dump = run(request);
        if (dump.status === 0) reviewerDumps.set(dumpKey(request), dump);
        return dump;
      },
    });
    assert.deepEqual(result.violations, {}, JSON.stringify(result.samples));
    assert.ok(result.ms < 60000);
    assert.equal(result.stats.cases, 100);
    assert.equal(result.stats.desktopTucks, 5);
    assert.ok(result.stats.flown > 0 && result.stats.blocked >= 5);
    assert.deepEqual(Object.keys(result.stats.adversarial).sort(), ['Space away/back', 'minimize/restore', 'move away/back', 'window ID reused by different PID'].sort());
    assert.ok(result.stats.multi > 0 && result.stats.negative > 0 && result.stats.tiny > 0 && result.stats.moves > 0 && result.stats.locks > 0 && result.stats.ptr > 0 && result.stats.draws > 0);
    assert.ok(result.stats.noPerson > 0, "FA1: draws with no person window exist and pass the oracle");
    t.diagnostic(JSON.stringify(result));
  });

  test('the stateful oracle detects a deliberately wrong aim radius', { timeout: 900000 }, t => {
    // The wrong radius changes only the oracle. Replay the same native dumps when the control ran.
    t.after(() => reviewerDumps.clear());
    let replayed = 0;
    const result = runStageFuzz(host(), { seed0: 1, cases: 100, maxSteps: 14, stepBudget: 3000, aimRadius: 60,
      useDump(request) {
        const dump = reviewerDumps.get(dumpKey(request));
        if (!dump) return run(request);
        replayed++;
        return dump;
      },
    });
    assert.ok(Object.keys(result.violations).some(k => k.includes('target/ring')), JSON.stringify(result));
    t.diagnostic(JSON.stringify({ ms: result.ms, replayed, violations: result.violations }));
  });

  test('the stateful oracle accepts seats frozen by pause at the review seeds', { timeout: 900000 }, t => {
    for (const seed0 of [1100, 5000]) {
      const result = runStageFuzz(host(), { seed0, cases: 20, maxSteps: 14, stepBudget: 600, useDump: run });
      assert.deepEqual(result.violations, {}, JSON.stringify(result.samples));
      t.diagnostic(JSON.stringify({ seed0, steps: result.stats.steps, draws: result.stats.draws, violations: result.violations }));
    }
  });
});
