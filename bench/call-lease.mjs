// What a Glide call's lease costs, offline: 1,000 calls each, against real lease files in a temporary directory.
// Each call asks before admission, before the send and once per character group (3 asks), then ends.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCallLease } from '../plugins/sleight/lib/call-lease.mjs';
import { InputLease, leaseKey } from '../plugins/sleight/lib/input-lease.mjs';

const N = 1000, directory = mkdtempSync(join(tmpdir(), 'sleight-calllease-bench-'));
let skew = 0;
const clock = () => Number(process.hrtime.bigint()) / 1e6 + skew, now = () => Date.now() + skew;
const lease = new InputLease({ directory, holder: 'bench', now, clock });
const others = Array.from({ length: 4 }, (_, i) => new InputLease({ directory, holder: 'other ' + i, now, clock }));
const target = { appId: 'com.example.Editor', title: '["1",120,"1.2"]', url: null }, key = leaseKey(target);
const calls = createCallLease(lease), active = () => true;
function measure(name, before) {
  const samples = [];
  for (let i = 0; i < N; i++) {
    before();
    const began = performance.now();
    for (let ask = 0; ask < 3; ask++) calls.use(i, active, key, target);
    calls.end(i);
    samples.push(performance.now() - began);
  }
  samples.sort((a, b) => a - b);
  console.log(JSON.stringify({ case: name, calls: N, medianMs: +samples[N / 2].toFixed(4), p99Ms: +samples[N * 0.99].toFixed(3), worstMs: +samples[N - 1].toFixed(3) }));
}
try {
  calls.take('first', active, target);
  calls.end('first');
  for (const [i, other] of others.entries()) other.acquire({ appId: 'com.example.App' + i, title: 'x' });
  measure('read or used in the last 20 s', () => {});
  measure('last used 20 to 30 s ago, renewed', () => { skew += 25000; });
  measure('lapsed, taken back', () => { skew += 60000; });
  calls.use('keys', active, key, target);
  const began = performance.now();
  for (let i = 0; i < 1e5; i++) calls.use('keys', active, key, target);
  console.log(JSON.stringify({ case: 'each later key or click', asks: 1e5, meanMs: +((performance.now() - began) / 1e5).toFixed(6) }));
} finally {
  calls.end('keys');
  for (const other of [lease, ...others]) other.close();
  rmSync(directory, { recursive: true, force: true });
}
