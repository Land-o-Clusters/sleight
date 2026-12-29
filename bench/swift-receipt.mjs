// Measurement only. Keep the source, absolute paths, argv and environment out of receipts.
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const entry = relative(repo, resolve(process.argv[1] ?? '.'));
const file = /^(tests|bench)\/[\w./-]+\.test\.mjs$/.test(entry) ? entry : null;
const digest = value => createHash('sha256').update(value).digest('hex');
let request;

function identity(command, args, options) {
  const cwd = options?.cwd ?? process.cwd();
  const sources = args.filter(arg => typeof arg === 'string' && arg.endsWith('.swift')).map(path => {
    try { return [basename(path), digest(readFileSync(resolve(cwd, path)))]; }
    catch { return [basename(path), null]; }
  });
  return { sourceDigest: digest(JSON.stringify(sources)),
    recipeDigest: digest(JSON.stringify([command, args, cwd, Object.entries(options?.env ?? process.env).sort()])) };
}

export function census(row) {
  const root = process.env.NODE_TEST_SWIFT_CENSUS_ROOT;
  if (root) appendFileSync(join(root, 'events-' + process.pid + '.jsonl'),
    JSON.stringify({ pid: process.pid, parent: process.ppid, file, ...row }) + '\n');
}

export function startLaunch(method, command, args, options) {
  const id = randomUUID();
  census({ kind: 'compiler', id, method, request: request?.id ?? null, start: Date.now(),
    ...identity(command, args, options) });
  return (exit, signal, error) => census({ kind: 'finish', id, finish: Date.now(), exit: exit ?? null,
    signal: signal ?? null, failed: Boolean(error) });
}

export function measureRequest(command, args, options, run) {
  if (!process.env.NODE_TEST_SWIFT_CENSUS_ROOT && process.env.NODE_TEST_SWIFT_CACHE_METRICS !== '1') return run({});
  const previous = request;
  const row = { id: randomUUID(), event: 'bypass', reason: 'refused', start: Date.now(), ...identity(command, args, options) };
  census({ kind: 'adapter', ...row });
  request = row;
  let result;
  try {
    result = run(row);
    return result;
  } finally {
    request = previous;
    const end = { finish: Date.now(), exit: result?.status ?? null, signal: result?.signal ?? null,
      failed: !result || Boolean(result.error) };
    census({ kind: 'finish', id: row.id, event: row.event, reason: row.reason, hash: row.hash,
      injected: row.injected, ...end });
    const root = process.env.NODE_TEST_SWIFT_CACHE_ROOT;
    if (root && process.env.NODE_TEST_SWIFT_CACHE_METRICS === '1' && row.hash)
      appendFileSync(join(root, 'stats-' + process.pid + '.jsonl'), JSON.stringify({ file, ...row, ...end }) + '\n');
  }
}

// A killed worker cannot flush an exit receipt. Preserve the unmatched start.
export function reconcile(events) {
  const processes = new Map(events.map(row => [row.pid, row]));
  const finishes = new Map(events.filter(row => row.kind === 'finish').map(row => [row.id, row]));
  const rows = events.filter(row => row.kind === 'compiler' || row.kind === 'adapter').map(start => {
    let owner = start;
    const seen = new Set();
    while (owner && !owner.file && !seen.has(owner.pid)) {
      seen.add(owner.pid);
      owner = processes.get(owner.parent);
    }
    const end = finishes.get(start.id);
    return { ...start, ...end, kind: start.kind, file: owner?.file ?? null, interrupted: !end || Boolean(end.signal) };
  });
  const requests = rows.filter(row => row.kind === 'adapter');
  const byId = new Map(requests.map(row => [row.id, row]));
  const compilers = rows.filter(row => row.kind === 'compiler');
  for (const row of compilers) {
    const adapter = byId.get(row.request);
    row.event = adapter?.event ?? 'bypass';
    row.reason = adapter?.reason ?? 'direct';
    if (adapter) adapter.launches = (adapter.launches ?? 0) + 1;
  }
  for (const row of requests) row.launches ??= 0;
  return { compilers, requests };
}
