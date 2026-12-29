import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
// Run the existing queue fixtures with this copy's additional module dependencies.
// Production ledger files stay read only. Fake runners never launch a model or app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { trackTemp } from '../../../scripts/temp-leftovers.mjs';

test('existing offline queue fixtures and observational receipts', () => {
  const base = dirname(fileURLToPath(import.meta.url));
  const temp = trackTemp(mkdtempSync(join(tmpdir(), 'ql1-offline-suite-')));
  cpSync(base, join(temp, 'v150'), { recursive: true });
  for (const dir of ['smoke', 'night', 'reruns']) cpSync(join(base, '..', dir), join(temp, dir), { recursive: true });
  for (const file of ['mk-a160h.sh', 'mk-b160.sh', 'paths.mjs']) cpSync(join(base, '..', file), join(temp, file));
  const sample = join(temp, 'reruns/sample-chrome/rerun.json');
  const selection = JSON.parse(readFileSync(sample)); selection.first.bank = 'ql1-absent-preview-bank';
  writeFileSync(sample, JSON.stringify(selection));
  const file = join(temp, 'smoke/offline.test.mjs');
  let code = readFileSync(file, 'utf8').replace("from '../../../scripts/temp-leftovers.mjs'", 'from ' + JSON.stringify(new URL('../../../scripts/temp-leftovers.mjs', import.meta.url).href));
  code += `\ntest('new queue receipts retain step load and trace mode on both sides', () => {
    const f = fixture(), r = f.run('v150/queue.sh', ['--smoke']);
    assert.equal(r.status, 0, r.stderr);
    for (const side of ['A', 'B']) {
      const id = 'chrome-' + side + '-r1';
      const receipt = json(join(f.out, id + '.receipt.json'));
      assert.equal(receipt.observations.trace, true);
      assert.equal(receipt.observations.intervalMs, 30000);
      assert.equal(Object.keys(receipt.observations.tasks).length, receipt.tasks.split(',').length);
      const rows = readFileSync(receipt.observations.load, 'utf8').trim().split('\\n').map(JSON.parse);
      assert.deepEqual(rows.map(row => row.phase), ['start', 'end']);
    }
    const resumed = f.run('v150/queue.sh', ['--smoke', '--no-trace']);
    assert.notEqual(resumed.status, 0);
    assert.match(resumed.stderr, /changed since first launch/);
    const fresh = f.run('v150/queue.sh', ['--smoke', '--bank', 'validation-150f-quiet-first']);
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.equal(json(join(f.W, 'race-1017/validation-150f-quiet-first/verdict.json')).pass, true);
    const historical = fixture();
    write(join(historical.out, 'queue-identity.json'), JSON.stringify({startedAt: new Date().toISOString()}));
    const refused = historical.run('v150/queue.sh', ['--smoke']);
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /Historical bank stays read only/);
    assert.equal(existsSync(join(historical.W, 'fake-runs')), false);
    assert.equal(existsSync(join(historical.out, '.queue-owner')), false);
  });
  test('mid-bank edits to either observation module refuse the next step', () => {
    for (const file of ['observe.mjs', 'instrument.mjs']) {
      const f = fixture();
      const r = f.run('v150/queue.sh', ['--smoke'], { QL1_EDIT_OBSERVATION: 'chrome-A-r1', QL1_EDIT_FILE: file });
      assert.equal(r.status, 2, r.stdout + r.stderr);
      assert.match(r.stderr, /A.B source changed during queue/);
      assert.deepEqual(readFileSync(join(f.W, 'fake-runs'), 'utf8').trim().split('\\n'), ['chrome-A-r1']);
      assert.equal(existsSync(join(f.out, '.queue-owner')), false);
    }
  });
  test('both rebuild guards refuse owners in every bank namespace', () => {
    const f = fixture();
    for (const name of ['validation-150f-fresh', 'unexpected-bank']) {
      const owner = join(f.W, 'race-1017', name, '.queue-owner'); mkdirSync(owner, {recursive:true});
      for (const script of ['mk-a160h.sh', 'mk-b160.sh']) {
        const code = readFileSync(join(p160, script), 'utf8');
        const path = join(f.W, script); write(path, code);
        const args = script === 'mk-a160h.sh' ? ['--commit', f.current] : [f.current];
        const r = spawnSync('/bin/zsh', [path, ...args], {encoding:'utf8', timeout: 30000, killSignal: 'SIGKILL',
          env: { ...process.env, SLEIGHT_RELEASE_REPO_ROOT: f.source, SLEIGHT_RELEASE_WORKTREE_ROOT: f.W }});
        assert.equal(r.status, 2, r.stdout + r.stderr); assert.match(r.stderr, /queue ownership remains/);
        assert.equal(existsSync(join(f.W,'b160')), false);
      }
      rmSync(owner, {recursive:true});
    }
  });
  test('missing task observations preserve results and stop queue advancement', () => {
    const f = fixture(), r = f.run('v150/queue.sh', ['--smoke'], {QL1_MISSING_OBSERVATIONS:'1'});
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const receipt = json(join(f.out, 'chrome-A-r1.receipt.json'));
    assert.match(receipt.reason, /Task observations incomplete/);
    assert.equal(existsSync(receipt.result), true);
    assert.match(readFileSync(join(f.out,'queue.log'),'utf8'), /observations.*missing/);
    assert.deepEqual(readFileSync(join(f.W,'fake-runs'),'utf8').trim().split('\\n'), ['chrome-A-r1']);
  });
  test('rerun refuses trace mode different from first bank before launching', () => {
    const f = fixture(); mkdirSync(join(f.base,'reruns')); firstBank(f);
    const r = f.run('v150/queue.sh', ['--rerun','two-chrome','--no-trace']);
    assert.equal(r.status, 2, r.stdout + r.stderr); assert.match(r.stderr, /trace mode differs/);
    assert.equal(existsSync(join(f.W,'fake-runs')), false);
  });

  test('fixture hold logs one wait and its resumption without touching host markers', () => {
    const f = fixture();
    write(f.qp, readFileSync(f.qp, 'utf8').replace('await sleep(1000);', "rmSync(join(W, 'hold')); await sleep(1);"));
    write(join(f.W,'hold'), 'fixture');
    const r = f.run('v150/queue.sh', ['--smoke']); assert.equal(r.status, 0, r.stdout + r.stderr);
    const log = readFileSync(join(f.out,'queue.log'),'utf8');
    assert.equal(log.split('waiting for hold markers:').length - 1, 1);
    assert.match(log, /hold markers cleared/);
  });
\n`;
  writeFileSync(file, code);
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', file], { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL', env });
  console.log(r.stdout); if (r.stderr) console.error(r.stderr);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.equal(Number(r.stdout.match(/tests (\d+)/)?.[1]), (code.match(/\btest\('/g) || []).length);
});
