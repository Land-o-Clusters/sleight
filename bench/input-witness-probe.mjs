// Offline parser/report and a bounded launcher for the owner-approved metadata study.
// Importing this module never compiles, listens, posts or creates a window.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export const routes = ['pid', 'session'];
export const actions = ['click', 'scroll', 'chord', 'drag'];
const pointerTypes = [1, 2, 3, 4, 5, 6, 7, 22, 25, 26, 27];
const keyTypes = [10, 11, 12];
const fail = () => { throw new Error('invalid input-witness metadata'); };
const keys = (row, names) => {
  if (!row || typeof row !== 'object' || Array.isArray(row) ||
      Object.keys(row).sort().join(',') !== names.split(' ').sort().join(',')) fail();
};
const integer = (n, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max;
const decimal = (n, signed = false) => typeof n === 'string' &&
  (signed ? /^-?(0|[1-9][0-9]*)$/ : /^(0|[1-9][0-9]*)$/).test(n) && n.length <= 20 &&
  BigInt(n) >= (signed ? -(1n << 63n) : 0n) && BigInt(n) < (signed ? 1n << 63n : 1n << 64n);
const nullableBoolean = n => n === null || typeof n === 'boolean';
const member = (n, values) => values.includes(n);

export function parseArgs(argv) {
  const options = { phase: 'away', seconds: 60, dryRun: false, observeOnly: false, ownerAwayFile: null, awayRecords: null };
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (seen.has(flag)) throw new Error('duplicate probe option');
    seen.add(flag);
    if (flag === '--dry-run') options.dryRun = true;
    else if (flag === '--observe-only') options.observeOnly = true;
    else if (flag === '--present') options.phase = 'present';
    else if (flag === '--owner-away-file' || flag === '--away-records') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('owner-away file required');
      options[flag === '--owner-away-file' ? 'ownerAwayFile' : 'awayRecords'] = resolve(argv[++i]);
    } else if (flag === '--seconds') {
      const value = argv[++i];
      if (!/^[1-9][0-9]*$/.test(value ?? '') || Number(value) > 60) throw new Error('seconds must be 1..60');
      options.seconds = Number(value);
    } else throw new Error('unknown probe option');
  }
  if (options.phase === 'present' && options.observeOnly) throw new Error('--observe-only requires the away phase');
  if (options.phase === 'away' && !options.ownerAwayFile) throw new Error('--owner-away-file is required');
  if (options.phase === 'present' && options.ownerAwayFile) throw new Error('--present uses explicit START, without an away marker');
  if (options.phase !== 'present' && options.awayRecords) throw new Error('--away-records is only for --present');
  return options;
}

export function dryPlan(options) {
  return { schema: 'sleight.input-witness-plan/1', phase: options.phase, seconds: options.seconds,
    start: options.phase === 'away' ? 'owner-away-file-required-and-monitored' : 'tty-START-required',
    permissions: 'read-only-preflight-no-requests', taps: ['pointer-listen-only', 'keyboard-listen-only'],
    routes: options.phase === 'away' && !options.observeOnly ? routes : [], actions: options.phase === 'away' && !options.observeOnly ? actions : [],
    repetitions: options.phase === 'away' && !options.observeOnly ? 5 : 0, compareAway: !!options.awayRecords, fixture: options.observeOnly ? 'none' : 'single-owned-window',
    output: 'new-private-temp-directory', screenCapture: false, childrenStarted: 0, windowsCreated: 0 };
}

export function parseRecords(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 16 * 1024 * 1024) fail();
  const lines = text.trim() ? text.trim().split('\n') : [];
  if (lines.length > 50000) fail();
  return lines.map(line => {
    if (Buffer.byteLength(line) > 2048) fail();
    let r; try { r = JSON.parse(line); } catch { fail(); }
    switch (r?.kind) {
      case 'run':
        keys(r, 'kind phase pid nonce seconds');
        if (!member(r.phase, ['away', 'present']) || !integer(r.pid, 1, 0x7fffffff) ||
            !decimal(r.nonce, true) || BigInt(r.nonce) <= 0n || !integer(r.seconds, 1, 60)) fail();
        break;
      case 'permissions':
        keys(r, Object.hasOwn(r, 'hidListen') ? 'kind ax listen post hidListen' : 'kind ax listen post');
        if (Object.hasOwn(r, 'hidListen') && !integer(r.hidListen, 0, 2)) fail();
        if (![r.ax, r.listen, r.post].every(v => typeof v === 'boolean')) fail();
        break;
      case 'tap':
        keys(r, 'kind tap status');
        if (!member(r.tap, ['pointer', 'keyboard']) || !member(r.status,
          ['installed', 'permission-missing', 'creation-failed', 'disabled'])) fail();
        break;
      case 'event': case 'post': {
        const common = 'kind type timestampNS pid stateID userData hidReset';
        keys(r, common + (r.kind === 'event' ? ' tap' : ' route action repetition cleanup'));
        if (!integer(r.type) || !member(r.type, [...pointerTypes, ...keyTypes]) || !decimal(r.timestampNS) ||
            !integer(r.pid, -0x80000000, 0x7fffffff) || !integer(r.stateID, -0x80000000, 0x7fffffff) ||
            !decimal(r.userData, true) || !nullableBoolean(r.hidReset)) fail();
        if (r.kind === 'event') {
          if (!member(r.tap, ['pointer', 'keyboard', 'fixture']) ||
              r.tap === 'pointer' && !pointerTypes.includes(r.type) || r.tap === 'keyboard' && !keyTypes.includes(r.type)) fail();
        } else if (!member(r.route, routes) || !member(r.action, actions) || !integer(r.repetition, 1, 5) ||
          typeof r.cleanup !== 'boolean') fail();
        break;
      }
      case 'end':
        keys(r, 'kind reason');
        if (!member(r.reason, ['complete', 'owner-away-lost', 'fixture-lost', 'post-permission-missing',
          'event-build-failed', 'stdin-closed', 'stop', 'record-limit', 'tap-unavailable', 'phase-cap'])) fail();
        break;
      default: fail();
    }
    return r;
  });
}

const signature = r => `${r.pid}/${r.stateID}/${r.userData}`;
const identity = r => `${r.type}/${r.timestampNS}`;
const sourceSummary = events => {
  const counts = new Map();
  for (const e of events) {
    const value = signature(e);
    const row = counts.get(value) ?? { pid: e.pid, stateID: e.stateID, userData: e.userData, events: 0 };
    row.events++; counts.set(value, row);
  }
  return [...counts.values()];
};
export function buildReport(records) {
  // Revalidate callers too, so no extra payload can be copied into a report.
  records = parseRecords(records.map(r => JSON.stringify(r)).join('\n'));
  const runs = records.filter(r => r.kind === 'run');
  const permissions = records.filter(r => r.kind === 'permissions');
  const ends = records.filter(r => r.kind === 'end');
  if (runs.length !== 1 || permissions.length !== 1 || ends.length !== 1 || records[0] !== runs[0] ||
      records.at(-1) !== ends[0]) fail();
  const run = runs[0], posts = records.filter(r => r.kind === 'post' && !r.cleanup);
  if (run.phase === 'present' && records.some(r => r.kind === 'post')) fail();
  const events = records.filter(r => r.kind === 'event');
  const tapEvents = events.filter(r => r.tap !== 'fixture');
  const postIDs = new Set(posts.map(identity));
  if (postIDs.size !== posts.length) fail();
  const ownSignatures = new Set(posts.map(signature));
  const unmatched = tapEvents.filter(e => !postIDs.has(identity(e)));
  const rows = routes.flatMap(route => actions.map(action => {
    const selected = posts.filter(p => p.route === route && p.action === action);
    const matches = selected.map(p => ({ p, seen: tapEvents.filter(e => identity(e) === identity(p)),
      fixture: events.some(e => e.tap === 'fixture' && identity(e) === identity(p)) }));
    return { route, action, repetitions: new Set(selected.map(p => p.repetition)).size, posts: selected.length,
      tapSeen: matches.filter(m => m.seen.length).length,
      pidMatches: matches.filter(m => m.seen.some(e => e.pid === run.pid)).length,
      stateMatches: matches.filter(m => m.seen.some(e => e.stateID === m.p.stateID)).length,
      nonceMatches: matches.filter(m => m.seen.some(e => e.userData === run.nonce)).length,
      allSourceFieldsMatch: matches.filter(m => m.seen.some(e => e.pid === run.pid &&
        e.stateID === m.p.stateID && e.userData === run.nonce)).length,
      fixtureSeen: matches.filter(m => m.fixture).length,
      hidResets: selected.filter(p => p.hidReset === true).length,
      hidResetUnknown: selected.filter(p => p.hidReset === null).length,
      tapHidResets: matches.filter(m => m.seen.some(e => e.hidReset === true)).length };
  }));
  const tapStatus = records.filter(r => r.kind === 'tap');
  return { schema: 'sleight.input-witness-report/1', phase: run.phase, pid: run.pid, nonce: run.nonce,
    seconds: run.seconds, permissions: permissions[0], taps: tapStatus, end: ends[0].reason,
    counts: { posts: posts.length, cleanupPosts: records.filter(r => r.kind === 'post' && r.cleanup).length,
      tapEvents: tapEvents.length, fixtureEvents: events.length - tapEvents.length,
      unmatchedTapEvents: unmatched.length }, rows,
    sourceFields: { posted: sourceSummary(posts), unmatchedTap: sourceSummary(unmatched) },
    separation: { universal: 'unproven', timeWindowUsed: false,
      observedSourceSignatureOverlap: unmatched.filter(e => ownSignatures.has(signature(e))).length,
      physicalOriginCertified: false,
      reason: 'Source fields can be copied. Missing tap delivery and HID reset attribution remain unknown. No safety exemption follows.' } };
}

export function comparePhases(awayRecords, presentRecords) {
  const away = buildReport(awayRecords), present = buildReport(presentRecords);
  if (away.phase !== 'away' || present.phase !== 'present') fail();
  const ids = new Set(awayRecords.filter(r => r.kind === 'post' && !r.cleanup).map(identity));
  const own = awayRecords.filter(r => r.kind === 'event' && r.tap !== 'fixture' && ids.has(identity(r)));
  const other = presentRecords.filter(r => r.kind === 'event' && r.tap !== 'fixture');
  const combinations = [['pid'], ['stateID'], ['userData'], ['pid', 'stateID'], ['pid', 'userData'],
    ['stateID', 'userData'], ['pid', 'stateID', 'userData']];
  return { ownTapEvents: own.length, presentTapEvents: other.length,
    fieldCombinations: combinations.map(fields => {
      const project = r => fields.map(f => r[f]).join('/');
      const values = new Set(own.map(project));
      const overlapEvents = other.filter(e => values.has(project(e))).length;
      return { fields, overlapEvents, observedDisjoint: own.length && other.length ? overlapEvents === 0 : null };
    }), universalSeparation: 'unproven', physicalOriginCertified: false, timeWindowUsed: false,
    reason: 'Present-phase inputs are operator-designated, not attested hardware. Disjoint samples do not prove complete coverage or unforgeable fields.' };
}

export function markerIdentity(path) {
  const s = lstatSync(path);
  if (!s.isFile() || s.isSymbolicLink() || s.uid !== process.getuid()) throw new Error('invalid owner-away marker');
  return `${s.dev}:${s.ino}`;
}

// Each owned process group has a deadline and a close receipt. Never unref a child.
export async function runChild(command, args, { input, timeout, guard = () => true, onRecord = () => {},
  spawnImpl = spawn, signalSource = process } = {}) {
  if (!integer(timeout, 1, 180000)) throw new Error('bounded child timeout required');
  const child = spawnImpl(command, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  let stdout = '', stderr = '', pending = '', fault = null;
  let forced = false;
  const stop = reason => {
    if (fault) return;
    fault = reason;
    if (child.stdin.writable) child.stdin.end('STOP\n');
    forced = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') child.kill('SIGKILL'); }
    }, 1000);
  };
  const interrupt = () => stop('interrupted');
  signalSource.on('SIGINT', interrupt); signalSource.on('SIGTERM', interrupt);
  const deadline = setTimeout(() => stop('child-deadline'), timeout);
  const monitor = setInterval(() => { try { if (!guard()) stop('owner-away-lost'); } catch { stop('owner-away-lost'); } }, 20);
  try {
    return await new Promise((resolveChild, reject) => {
      let startError;
      child.on('error', error => { startError = error; });
      child.stdout.on('data', data => {
        if (Buffer.byteLength(stdout) + data.length > 16 * 1024 * 1024) return stop('output-limit');
        stdout += data.toString(); pending += data.toString();
        let index;
        while ((index = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, index); pending = pending.slice(index + 1);
          try { onRecord(line); } catch { stop('invalid-child-record'); }
        }
      });
      child.stderr.on('data', data => {
        stderr = (stderr + data.toString()).slice(0, 65536);
      });
      child.stdin.on('error', () => {});
      child.on('close', (code, signal) => {
        if (startError) reject(startError);
        else resolveChild({ code, signal, stdout, stderr, fault, collected: true });
      });
      if (input !== undefined) child.stdin.end(input);
    });
  } finally {
    clearTimeout(deadline); clearInterval(monitor); clearTimeout(forced);
    signalSource.removeListener('SIGINT', interrupt); signalSource.removeListener('SIGTERM', interrupt);
  }
}

async function explicitStart() {
  if (!process.stdin.isTTY) throw new Error('--present requires an operator terminal');
  const reader = createInterface({ input: process.stdin, output: process.stderr });
  process.stderr.write('Owned input study: type START and press Return to begin the physical-input phase (60 s maximum).\n');
  try {
    for await (const line of reader) {
      if (line !== 'START') throw new Error('explicit START required');
      return;
    }
    throw new Error('operator start missing');
  } finally { reader.close(); }
}

export async function main(argv, { onReady = () => {} } = {}) {
  const options = parseArgs(argv);
  if (options.dryRun) { process.stdout.write(JSON.stringify(dryPlan(options)) + '\n'); return; }
  if (process.platform !== 'darwin') throw new Error('macOS required');
  let awayRecords;
  if (options.awayRecords) {
    const s = lstatSync(options.awayRecords);
    if (!s.isFile() || s.size > 16 * 1024 * 1024) throw new Error('invalid away metadata file');
    awayRecords = parseRecords(readFileSync(options.awayRecords, 'utf8'));
    if (buildReport(awayRecords).phase !== 'away') throw new Error('away-phase metadata required');
  }
  const marker = options.phase === 'away' ? markerIdentity(options.ownerAwayFile) : null;
  const guard = () => options.phase !== 'away' || markerIdentity(options.ownerAwayFile) === marker;
  const bank = mkdtempSync(join(realpathSync(tmpdir()), 'sleight-input-witness-'));
  chmodSync(bank, 0o700);
  process.stderr.write(`Metadata bank: ${bank}\n`);
  const binary = join(bank, 'input-witness-probe');
  const built = await runChild('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc',
    '-module-cache-path', join(bank, 'module-cache'), fileURLToPath(new URL('./input-witness-probe.swift', import.meta.url)),
    '-o', binary], { timeout: 120000, guard });
  writeFileSync(join(bank, 'compile.log'), built.stderr, { mode: 0o600 });
  if (built.code !== 0 || built.fault) throw new Error(`probe compilation failed (${built.code ?? built.signal})`);
  if (!guard()) throw new Error('owner-away marker changed');
  if (options.phase === 'present') await explicitStart();
  const nonce = (randomBytes(8).readBigUInt64BE() & 0x7fffffffffffffffn || 1n).toString();
  const config = { phase: options.phase, seconds: options.seconds, nonce, ownerAwayFile: options.ownerAwayFile, observeOnly: options.observeOnly };
  const configPath = join(bank, 'config.json');
  writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
  const records = [];
  let ready = false;
  const result = await runChild(binary, ['--live', configPath], { timeout: (options.seconds + 2) * 1000,
    guard, onRecord: line => {
      records.push(...parseRecords(line));
      if (!ready && records.filter(row => row.kind === 'tap' && row.status === 'installed').length === 2) {
        ready = true; onReady();
      }
    } });
  // Save only admitted metadata, including partial evidence on a failed child.
  writeFileSync(join(bank, 'metadata.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + '\n', { mode: 0o600 });
  writeFileSync(join(bank, 'child.json'), JSON.stringify({ code: result.code, signal: result.signal,
    fault: result.fault, collected: result.collected }), { mode: 0o600 });
  const report = buildReport(records);
  if (awayRecords) report.comparison = comparePhases(awayRecords, records);
  writeFileSync(join(bank, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  process.stdout.write(JSON.stringify({ bank, report }) + '\n');
  if (result.code !== 0 || result.fault || report.end !== 'complete') throw new Error('study incomplete; retain metadata bank');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
}
