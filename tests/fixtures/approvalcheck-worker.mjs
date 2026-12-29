// One share of tests/approvalcheck.test.mjs's search. The clock, the random marks and the ban on starting programs replace
// globals, so each share has a thread of its own.
import { workerData, parentPort } from 'node:worker_threads';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixRandomness, forbidPrograms, installClock, loadProduct } from './approvalcheck-world.mjs';
import { search } from './approvalcheck-rules.mjs';

for (const key of Object.keys(process.env)) if (/^(?:SLEIGHT_|CLAUDE)/.test(key)) delete process.env[key];
const scratch = mkdtempSync(join(tmpdir(), 'sleight-approvalcheck-'));
process.env.HOME = scratch;
// The launcher announces the host and every card on stderr, tens of thousands of times here.
process.stderr.write = () => true;
forbidPrograms(); fixRandomness();
const results = [];
try {
  for (const { root, jobs, faults, until, full } of workerData) {
    const product = await loadProduct(root, faults), clock = installClock();
    try {
      for (const { engine, only } of jobs) if (engine !== 'Glide' || product.glide) results.push({ version: product.version, ...await search(product, engine, { clock, scratch }, { only, until, full }) });
    } finally { clock.restore(); }
  }
} finally { rmSync(scratch, { recursive: true, force: true }); }
parentPort.postMessage(results);
