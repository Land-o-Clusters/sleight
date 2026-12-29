import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { removeTemp } from '../../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeMutants } from './ggconvA-gate-route.mjs';

// D62 batch A (ggconvA) route-level replays. Each existing keyboard harness runs its own scenarios and assertions with
// the production keyboard routes taking the gate path (tests/helpers/ggconvA-gate-route.mjs): K1 keys, chords and
// layout typing and K2 named focus (gbr3, gkb2b), K3 Finder rename (gtf15), and closed-select keys (gsel9). The gate
// stand-in logs every typed intent; each harness must produce its route's operands. D157 (strip1a) deleted the K2
// phase A samples (gkb2b) and the row editor guards (gtf15), and their harnesses with them. strip1m rewrote gbr3-keys as
// a recorded secure-value replay that types through no gate route, so its K1/K2 harness went too. GGCONVA_ROUTE_MUTANT
// applies one route mutant; GGCONVA_ROUTE_ONLY limits the run to one harness.
const root = fileURLToPath(new URL('../../', import.meta.url));
export const harnesses = {
  // The gate path adds census and landing reads around each key, which moves this fixture's read-indexed events (for
  // example its reversion now fires before the down), so most multi-key gsel9 cases are not a behavior replay under
  // the stand-in and their outcomes are not checked here (Astra r4 #3). Node cannot run single leaves of one parent
  // test, so the child exit is not checked either. Instead one leaf per select key class must pass with its exact
  // physical events, and the binary run for that leaf's case must send exactly that class's `.selectKey` step through
  // the gate (Astra fix check #1). The plain gsel9 run (97/97) is the full select base replay.
  // strip1a deleted the type-ahead key, the direction, readback and landing refusals, the unchanged stop and the focus
  // proofs, with their gsel9 leaves. The two select key classes left are Down and Up.
  'gsel9-closed-select': { kinds: ['select'], intentOnly: true, allowed: [], cases: [
    { mode: 'landing-control', leaf: 'gated survey keeps the three arrows', intents: Array(3).fill(['select', 'Down', '125']) },
    { leaf: 'Up is the only other stroke', mode: 'up', intents: [['select', 'Up', '126']] },
  ] },
};

export function registerRouteReplays(job) {
  const only = job ?? process.env.GGCONVA_ROUTE_ONLY;
  if (only) assert.ok(Object.hasOwn(harnesses, only), 'unknown ggconvA replay ' + only);
  test('ggconvA converted keyboard routes replay their harnesses through the gate path', {
    skip: process.platform !== 'darwin', timeout: 3600000,
  }, async t => {
    const mutant = process.env.GGCONVA_ROUTE_MUTANT;
    if (mutant) assert.ok(Object.hasOwn(routeMutants, mutant), mutant);
    const directory = await mkdtemp(join(await realpath(tmpdir()), 'sleight-ggconvA-route-'));
    t.after(() => removeTemp(directory));
    for (const [name, expected] of Object.entries(harnesses)) {
      if (only && only !== name) continue;
      await t.test(name, async () => {
        const log = join(directory, name + '.log');
        await writeFile(log, '', { flag: 'wx', mode: 0o600 });
        // A nested runner must not inherit the parent's test context, or it reports in the parent's private stream.
        const env = { ...process.env, GGCONVA_GATE_ROUTE: '1', GGCONVA_GATE_LOG: log, GGCONVA_ROUTE_ONLY: '' };
        delete env.NODE_TEST_CONTEXT;
        const run = spawnSync(process.execPath, ['--test', '--test-reporter=spec',
          '--test-concurrency=1', `tests/${name}.test.mjs`], { cwd: root, encoding: 'utf8', timeout: 1500000, killSignal: 'SIGKILL',
          maxBuffer: 64 * 2 ** 20, env });
        assert.ifError(run.error);
        const failing = new Set(run.stdout.split('\n').map(line => /^\s*✖ (.+?)(?: \([0-9.]+ms\))?$/.exec(line)?.[1])
          .filter(line => line && line !== 'failing tests:'));
        if (!expected.intentOnly) {
          const unexpected = [...failing].filter(line => !expected.allowed.includes(line));
          assert.deepEqual(unexpected, [], `${name} failures outside the documented set:\n${run.stdout.slice(-4000)}`);
          if (run.status !== 0) {
            assert.equal(run.status, 1);
            assert.ok(failing.has(expected.allowed[0]), `${name} failed without the documented leaf`);
          }
        }
        assert.equal(run.signal, null, `${name} ended by a signal`);
        assert.match(run.stdout, /^ℹ pass [1-9]\d*$/m, `${name} ran no tests:\n${run.stderr.slice(-2000)}`);
        assert.match(run.stdout, /^ℹ cancelled 0$/m, `${name} cancelled tests`);
        const intents = (await readFile(log, 'utf8')).split('\n').filter(Boolean);
        const passed = run.stdout.split('\n').map(line => /^\s*✔ (.+?)(?: \([0-9.]+ms\))?$/.exec(line)?.[1]).filter(Boolean);
        for (const expect of expected.cases ?? []) {
          assert.ok(passed.includes(expect.leaf), `${name}: "${expect.leaf}" did not pass on the gate path\n` +
            run.stdout.slice(run.stdout.lastIndexOf(expect.leaf), run.stdout.lastIndexOf(expect.leaf) + 1000));
          const own = intents.map(line => line.split(' ')).filter(words => {
            const tag = words.at(-1).startsWith('case=') ? JSON.parse(decodeURIComponent(words.at(-1).slice(5))) : null;
            return tag && tag[0] === expect.mode && (expect.loseFocusAt === undefined || tag[1]?.loseFocusAt === expect.loseFocusAt);
          });
          // The case runs once and sends exactly its class's select steps through the gate.
          assert.deepEqual(own.map((words, index) => words.slice(0, expect.intents[index]?.length ?? words.length)),
            expect.intents, `${name}: case ${expect.mode} intents`);
        }
        for (const kind of expected.kinds) {
          assert.ok(intents.some(line => kind.split(' ').every(word => line.split(' ').includes(word))),
            `${name}: no "${kind}" intent reached the gate (${intents.length} intents)`);
        }
      });
    }
  });
}
