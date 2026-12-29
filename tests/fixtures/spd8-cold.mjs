// Offline tools/list handshake. The parent clock starts before spawning Node.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

if (process.argv[2] === 'child') {
  const cleanup = [];
  await import('../../plugins/sleight/lib/launch.mjs');
  const { parityRuntime } = await import('./gpm7-runtime.mjs');
  try {
    const runtime = await parityRuntime({ after: fn => cleanup.push(fn) });
    const reply = await runtime.request('tools/list');
    const ready = Date.now();
    assert.ok(reply.result.tools.some(tool => tool.name === 'js'));
    console.log(ready);
  } finally {
    for (const fn of cleanup.reverse()) await fn();
  }
} else {
  // Optional baseline tree containing this same fixture. Alternate which
  // version goes first so a busy interval does not land on only one build.
  const builds = [{ name: 'candidate', script: fileURLToPath(import.meta.url), samples: [] }];
  if (process.argv[2]) builds.unshift({ name: 'base', script: resolve(process.argv[2], 'tests/fixtures/spd8-cold.mjs'), samples: [] });
  for (let i = 0; i < 30; i++) for (const { script, samples } of i % 2 ? builds.toReversed() : builds) {
    const start = Date.now();
    const child = spawnSync(process.execPath, [script, 'child'],
      { timeout: 15000, killSignal: 'SIGKILL', encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    samples.push(Number(child.stdout.trim()) - start);
  }
  for (const { name, samples } of builds) {
    assert.ok(samples.every(ms => ms > 0));
    const sorted = samples.toSorted((a, b) => a - b);
    console.log(JSON.stringify({ name, samples, mean: samples.reduce((a, b) => a + b) / samples.length,
      median: (sorted[14] + sorted[15]) / 2, p90: sorted[26] }));
  }
}
