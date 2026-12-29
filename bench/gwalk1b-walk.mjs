// gwalk1b offline bench: the Firefox survey-page walk on fake AX, base against head, in one process each.
// Every fake AX call spins for the live mean AX call (53 µs: gobs2's 65 survey walks, 114 ms over 2,153 calls a walk),
// so AX time scales with the call count and the rest is the helper's own work. The build matches the shipped
// helper (host-cache.mjs: no -O). Reads alternate as the survey cell's do:
// a plain read, then one that asks to reuse it (35 of gobs2's 65 walks asked). Medians start at read 3: on head the first
// read is cold and the second keeps the facts the rest serve.
// Usage: nice -n 15 node bench/gwalk1b-walk.mjs [--base <ref>] [--reads <n>] [--latency-us <n>] [--dry-run]
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cachedSwiftc } from './swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { isMainModule } from '../plugins/sleight/lib/main-module.mjs';
import { surveyFixture, surveySourcePatches } from '../tests/fixtures/gwalk1b-survey.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const nativeDir = 'plugins/sleight/lib/mac-driver/native';
// The relay clock adds this to the helper's own elapsedMs on a survey walk (gobs2 median, 36 to 300).
export const OUTSIDE_MS = 59;
const LATENCY = ['func record(since began: Double) {\n        DriverGuardPhases.axCopy()',
  'func record(since began: Double) {\n        if gwalk1bLatency > 0 { let end = ProcessInfo.processInfo.systemUptime + gwalk1bLatency; while ProcessInfo.processInfo.systemUptime < end {} }\n        DriverGuardPhases.axCopy()'];

export function parseArgs(argv) {
  const options = { base: 'private/codex/gint43d', reads: 30, latencyUs: 53, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--base') options.base = argv[++i];
    else if (arg === '--reads') options.reads = Number(argv[++i]);
    else if (arg === '--latency-us') options.latencyUs = Number(argv[++i]);
    else throw Error(`unknown argument ${arg}`);
  }
  if (!Number.isSafeInteger(options.reads) || options.reads < 4 || options.reads > 400) throw Error('--reads must be 4 to 400');
  if (!Number.isFinite(options.latencyUs) || options.latencyUs < 0 || options.latencyUs > 1000) throw Error('--latency-us must be 0 to 1000');
  if (!/^[\w./-]+$/.test(options.base)) throw Error('--base must be a ref');
  return options;
}

// The helper source at a ref: the working tree's contract header with that ref's Driver*.swift files, in the order
// build.mjs uses (sorted, DriverMain last).
export function sourceAt(ref, head = macDriverSource()) {
  const header = head.slice(0, head.indexOf('// Source: '));
  const names = execFileSync('git', ['ls-tree', '--name-only', ref, nativeDir + '/'], { cwd: repo, encoding: 'utf8' })
    .split('\n').map(line => line.split('/').at(-1)).filter(name => /^Driver[A-Za-z0-9]*\.swift$/.test(name)).sort();
  const ordered = [...names.filter(name => name !== 'DriverMain.swift'), 'DriverMain.swift'];
  const body = ordered.map((name, index) => {
    const text = execFileSync('git', ['show', `${ref}:${nativeDir}/${name}`], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 26 });
    return `// Source: ${name}\n${index ? '#sourceLocation()\n' : ''}#sourceLocation(file: "${name}", line: 1)\n${text}\n`;
  }).join('\n');
  return header + body;
}

function patched(source, arm) {
  let out = source.replace(/\ndriverMain\(\)\s*$/, '\n');
  for (const [from, to] of [...surveySourcePatches, LATENCY]) {
    if (out.split(from).length !== 2) throw Error(`${arm}: anchor ${from.slice(0, 60)}`);
    out = out.replace(from, () => to);
  }
  return out + '\nlet gwalk1bLatency = Double(ProcessInfo.processInfo.environment["GWALK1B_LATENCY_US"] ?? "0")! / 1_000_000\n';
}

// The head arm gives the fixture window a watch, as a live window gets an AXObserver. Both arms give the reuse proof a
// read observer, as live reads that ask for reuse get one.
const harness = head => `
let gwbNonce = String(repeating: "c", count: 64)
var gwbSequence = 0
let gwbFixture = try! JSONSerialization.jsonObject(with: try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as! DriverObject
let gwbReads = Int(CommandLine.arguments[2])!
let gwbCore = DriverCore(fixture: gwbFixture)
gwbCore.observeRead = { _ in DriverReadObservation(sample: { 0 }) }
${head ? 'gwbCore.walks.observe = { _ in DriverWalkWatch() }' : ''}
var gwbPrevious = 0
for index in 0..<gwbReads {
    var params: DriverObject = ["windowId": "7", "processStart": "1.2"]
    if index % 2 == 1 { params["reuseIfUnchanged"] = gwbPrevious }
    gwbSequence += 1
    let request = try! DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": gwbNonce, "id": gwbSequence,
        "method": "getAXState", "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 25000], nonce: gwbNonce, previous: 0)
    let result = try! gwbCore.readTree(params, request: request)
    gwbPrevious = driverInteger(result["readId"]) ?? 0
    let row: DriverObject = ["index": index, "reuse": index % 2 == 1, "elapsedMs": result["elapsedMs"]!, "reused": result["reused"]!,
        "textBytes": (result["text"] as? String ?? "").utf8.count, "receipt": result["receipt"]!]
    print(String(data: try! JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]), encoding: .utf8)!)
}
`;

const median = values => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor((sorted.length - 1) / 2)]; };
export function summarize(rows) {
  const warm = rows.filter(row => row.index > 1);
  const pick = key => median(warm.map(row => row.receipt[key] ?? 0));
  return { reads: rows.length, firstMs: rows[0]?.elapsedMs, medianMs: median(warm.map(row => row.elapsedMs)),
    windowMs: pick('windowMs'), digestMs: pick('digestMs'), axCalls: pick('axCalls'), windowCalls: pick('windowCalls'),
    digestCalls: pick('digestCalls'), hits: pick('walkCacheHits'), settleFromRead: warm.every(row => row.receipt.settleFromRead),
    textBytes: [...new Set(rows.map(row => row.textBytes))] };
}

export function plan(options) {
  return { arms: [['base', options.base], ['head', 'working tree']], reads: options.reads, latencyUs: options.latencyUs,
    fixture: 'tests/fixtures/gwalk1b-survey.mjs (gtr2b body, gcc1f chrome, 30 aliases)', outsideMs: OUTSIDE_MS };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.dryRun) { console.log(JSON.stringify(plan(options), null, 1)); return; }
  const dir = mkdtempSync(join(tmpdir(), 'sleight-gwalk1b-bench-'));
  try {
    const fixture = join(dir, 'survey.json');
    writeFileSync(fixture, JSON.stringify(surveyFixture()));
    const head = macDriverSource();
    const results = {};
    for (const [arm, source] of [['base', sourceAt(options.base, head)], ['head', head]]) {
      const path = join(dir, arm + '.swift'), binary = join(dir, arm);
      writeFileSync(path, patched(source, arm) + harness(arm === 'head'));
      const built = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path', join(dir, 'modules'), path, '-o', binary],
        { timeout: 900000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1 << 22 });
      if (built.status !== 0) throw Error(`${arm} build failed:\n${built.stderr}`);
      const load = loadavg()[0];
      const run = spawnSync(binary, [fixture, String(options.reads)], { env: { ...process.env, GWALK1B_LATENCY_US: String(options.latencyUs) },
        timeout: 600000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1 << 24 });
      if (run.status !== 0) throw Error(`${arm} run failed:\n${run.stderr}`);
      const rows = run.stdout.trim().split('\n').map(line => JSON.parse(line));
      results[arm] = { ...summarize(rows), load: Number(load.toFixed(2)) };
    }
    for (const arm of Object.values(results)) arm.estimatedWireMs = Math.round(arm.medianMs + OUTSIDE_MS);
    console.log(JSON.stringify({ ...plan(options), results }, null, 1));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (isMainModule(import.meta.url)) main();
