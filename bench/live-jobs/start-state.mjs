// Read-only admission for the live harness. The runner that will own cleanup
// and execution can use these observations without changing their meaning.
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir, loadavg } from 'node:os';
import { isAbsolute, join, normalize, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const hostSource = fileURLToPath(new URL('./host.swift', import.meta.url));
const dialogs = new Set(['UserNotificationCenter', 'SecurityAgent', 'CoreServicesUIAgent']);
const screenKinds = ['canary', 'paired', 'sweep', 'smoke', 'e7', 'task'];
export const startKinds = Object.fromEntries([...screenKinds, 'doctor', 'host-smoke', 'release-preflight']
  .map(kind => [kind, { screen: screenKinds.includes(kind), login: kind !== 'doctor', maxLoad: 5 }]));

const ok = detail => ({ status: 'ok', detail });
const refuse = detail => ({ status: 'refuse', detail });
const knownPid = value => Number.isSafeInteger(value) && value > 0 && value <= 0x7fffffff;
const under = (file, root) => file === root || file.startsWith(root === '/' ? root : root + sep);
const privateTmp = path => path === '/tmp' || path.startsWith('/tmp/') ? '/private' + path : path;
const singleLine = line => String(line ?? '').replace(/[\x00-\x1f\x7f\u2028\u2029]/g, ' ').trim().slice(0, 450);
const sameProcess = (record, app) => record.pid === app.pid && record.bundle === app.bundle &&
  Number.isFinite(record.processStartedAtMs) && record.processStartedAtMs > 0 &&
  Math.abs(record.processStartedAtMs - app.processStartedAtMs) < 1;
const ageSeconds = (mtime, now) => Math.max(0, Math.floor((now - mtime) / 1000));
const version = ({ version, build }) => [version, build].join(' ');
const validEngine = engine => typeof engine?.version === 'string' && engine.version.length > 0 &&
  typeof engine.build === 'string' && engine.build.length > 0;
const overlap = (a, b) => a && b && a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 &&
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function optional(promise) {
  return promise.catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

async function readText(path, limit = 1024 * 1024) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw Error('invalid observation file');
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== stat.size) throw Error('observation file changed');
    return buffer.toString('utf8');
  } finally { await file.close(); }
}
const readJSON = async (path, limit) => JSON.parse(await readText(path, limit));

function execute(command, args, { input, timeout = 10000, env } = {}) {
  return new Promise((done, fail) => {
    const child = execFile(command, args, { timeout, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
      encoding: 'utf8', env }, (error, stdout) => error ? fail(error) : done(stdout));
    child.stdin.on('error', () => {}); // A rejected request may close its input first.
    child.stdin.end(input);
  });
}

function living(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

async function lockOwner(path) {
  const stat = await optional(lstat(path));
  if (!stat) return null;
  if (!stat.isDirectory()) return {};
  return await optional(readJSON(join(path, 'glh1-owner.json'), 8192)) ?? {};
}

async function firstSlotHolder(paths, now = Date.now()) {
  const slots = await Promise.all(paths.map(async path => {
    const raw = await optional(readText(join(path, 'holder'), 8192));
    if (raw === null) return await optional(lstat(path)) ? { holder: 'unverified', started: now } : null;
    const match = /^([\w-]+) ([1-9]\d*) (\S+)\s*$/.exec(raw);
    const started = Date.parse(match?.[3]);
    return match && knownPid(Number(match[2])) && Number.isFinite(started)
      ? { holder: match[1], pid: Number(match[2]), started } : { holder: 'unverified', started: now };
  }));
  return slots.filter(Boolean).sort((a, b) => a.started - b.started)[0] ?? null;
}

export function startStateReaders(options, { run = execute, home = homedir(), env = process.env } = {}) {
  const state = join(home, 'Library', 'Application Support', 'sleight-live');
  const leases = join(home, 'Library', 'Application Support', 'sleight', 'leases');
  const childEnv = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home,
    ...Object.fromEntries(['USER', 'LOGNAME'].filter(key => env[key]).map(key => [key, env[key]])) };
  return {
    living,
    host: async ownership => {
      const ownedBundles = ownership.filter(item => knownPid(item.pid) && typeof item.bundle === 'string').map(item => item.bundle);
      const bundles = [...new Set([...options.targetBundles, ...ownedBundles, 'com.apple.finder'])];
      const data = JSON.parse(await run('/usr/bin/swift', [hostSource, '--start-state'], {
        input: JSON.stringify({ bundles }), timeout: 23000, env: { ...childEnv, TMPDIR: '/private/tmp' },
      }));
      if (![data.accessibility, data.screenRecording, data.sessionLocked, data.displayAsleep, data.windowListAvailable]
        .every(value => typeof value === 'boolean') ||
        ![data.apps, data.windows, data.documents, data.unreadableApps].every(Array.isArray)) {
        throw Error('invalid host snapshot');
      }
      return data;
    },
    secureInput: async () => {
      const text = await run('/usr/sbin/ioreg', ['-l', '-w', '0', '-d', '1']);
      if (!/"IOConsoleUsers"\s*=/.test(text)) throw Error('missing console session');
      const fields = [...text.matchAll(/"kCGSSessionSecureInputPID"\s*=\s*([^,}\s]+)/g)];
      const pids = fields.map(([, value]) => /^\d+$/.test(value) ? Number(value) : NaN);
      if (pids.some(pid => !knownPid(pid) && pid !== 0)) throw Error('invalid secure input owner');
      return pids.find(knownPid) ?? null;
    },
    away: () => options.ownerAwayFile ? optional(lstat(options.ownerAwayFile)) : null,
    hold: () => optional(lstat(options.holdFile ?? '/tmp/sleight-hold')),
    lock: () => lockOwner(options.lockDir ?? '/tmp/sleight-live.lock'),
    leases: async () => {
      const names = await optional(readdir(leases));
      if (!names) return [];
      const files = names.filter(name => /^[a-f0-9]{64}\.json$/.test(name));
      if (files.length > 256) throw Error('too many lease records');
      return (await Promise.all(files.map(name => optional(readJSON(join(leases, name), 8192))))).filter(Boolean);
    },
    queue: () => options.out ? optional(readJSON(join(options.out, '.queue-owner'), 8192).then(owner => owner ?? {})) : null,
    slot: () => {
      if (!options.slotDirs?.length) throw Error('missing slot path');
      return firstSlotHolder(options.slotDirs);
    },
    ownership: async () => {
      const text = await optional(readText(options.ownershipFile ?? join(state, 'owned.jsonl')));
      const rows = text?.split('\n').filter(line => line.trim()).map(line => JSON.parse(line)) ?? [];
      if (rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw Error('invalid ownership ledger');
      return rows;
    },
    login: async () => {
      if (!options.claude || !isAbsolute(options.config)) return null;
      const config = await optional(realpath(options.config));
      const owner = await optional(realpath(join(home, '.claude'))) ?? join(home, '.claude');
      if (!config || under(config, owner) || !(await lstat(config)).isDirectory()) return null;
      return JSON.parse(await run(options.claude, ['auth', 'status', '--json'], { env: {
        ...childEnv, TMPDIR: '/private/tmp', CLAUDE_CONFIG_DIR: options.config,
        DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1',
      } }));
    },
    engine: async () => {
      const file = '/Applications/ChatGPT.app/Contents/Info.plist';
      const fields = ['CFBundleShortVersionString', 'CFBundleVersion'];
      const [version, build] = await Promise.all(fields.map(key =>
        run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', file]).then(value => value.trim())));
      return { version, build };
    },
    lastEngine: () => optional(readJSON(options.lastEngineFile ?? join(state, 'last-engine.json'), 8192)),
    tree: async () => {
      if (!options.tree) return null;
      const git = (...args) => run('/usr/bin/git', ['--no-optional-locks', '-C', options.tree,
        '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args], { env: childEnv });
      const info = (await git('rev-parse', '--show-toplevel', 'HEAD')).trim().split('\n');
      if (info.length !== 2 || info[0] !== await realpath(options.tree) || !/^[a-f0-9]{40,64}$/.test(info[1])) return null;
      const dirty = (await git('status', '--porcelain', '--untracked-files=normal')).length > 0;
      return { head: info[1], dirty };
    },
    temp: async path => {
      const canonical = await realpath(path);
      return { canonical, directory: (await lstat(canonical)).isDirectory() };
    },
    load: () => loadavg()[0],
    watcher: async () => {
      if (options.watcherLog) {
        const log = await optional(readText(options.watcherLog));
        const last = log?.trimEnd().split('\n').at(-1);
        const match = /^(\S+) pass ok$/.exec(last ?? '');
        return match ? { mtimeMs: Date.parse(match[1]), maxAgeMs: 65000 } : null;
      }
      const stat = options.watcherHeartbeat && await optional(lstat(options.watcherHeartbeat));
      return stat?.isFile() ? { mtimeMs: stat.mtimeMs, maxAgeMs: 5000 } : null;
    },
  };
}

export async function runStartState(options, {
  readers = startStateReaders(options), write = console.log, now = Date.now, clock = () => performance.now(), timeoutMs = 28000,
} = {}) {
  const started = clock(), wall = now();
  const kind = Object.hasOwn(startKinds, options.kind) ? startKinds[options.kind] : null;
  const observe = name => Promise.resolve().then(() => readers[name]());
  const owned = kind?.screen ? observe('ownership') : Promise.resolve([]);
  // A malformed ledger should fail the ownership rows, while grants and dialogs still get checked.
  const host = kind?.screen ? owned.catch(() => []).then(rows => readers.host(rows)) : Promise.resolve(null);
  const screen = check => async () => kind?.screen ? check(await host) : ok('not required');
  const live = check => () => kind?.screen ? check() : ok('not required');
  const isFixture = row => typeof row.document === 'string' && (options.fixtureRoots ?? [])
    .some(root => under(privateTmp(row.document), privateTmp(root)));
  const owns = (snapshot, rows, pid) => snapshot.apps.some(app => app.pid === pid && rows.some(row => sameProcess(row, app)));
  const activeOwner = (snapshot, rows, pid) => owns(snapshot, rows.filter(row =>
    knownPid(row.runnerPid) && readers.living(row.runnerPid)), pid);

  const checks = [
    ['accessibility', 'HOST_ACCESSIBILITY_UNVERIFIED', screen(s => s.accessibility ? ok() : refuse('HOST_NO_ACCESSIBILITY'))],
    ['screen-recording', 'HOST_SCREEN_RECORDING_UNVERIFIED', screen(s => s.screenRecording ? ok() : refuse('HOST_NO_SCREEN_RECORDING'))],
    ['session', 'SESSION_UNVERIFIED', screen(s => s.sessionLocked || s.displayAsleep ? refuse('SESSION_LOCKED') : ok())],
    ['secure-input', 'SECURE_INPUT_UNVERIFIED', live(async () => {
      const pid = await observe('secureInput');
      return pid === null ? ok() : knownPid(pid) ? refuse('SECURE_INPUT_HELD: ' + pid) : refuse('SECURE_INPUT_UNVERIFIED');
    })],
    ['owner-away', 'OWNER_AWAY_UNVERIFIED', live(async () => {
      const stat = await observe('away');
      return stat && (stat.isFile?.() ?? true) ? ok('age ' + ageSeconds(stat.mtimeMs, wall) + 's') : refuse('OWNER_AWAY_REQUIRED');
    })],
    ['hold', 'LIVE_HOLD_UNVERIFIED', live(async () => await observe('hold') ? refuse('LIVE_HOLD') : ok())],
    ['live-lock', 'LIVE_LOCK_OWNER_UNVERIFIED', live(async () => {
      const owner = await observe('lock');
      if (owner === null) return ok();
      if (!knownPid(owner.pid) || !Number.isFinite(owner.expires)) return refuse('LIVE_LOCK_OWNER_UNVERIFIED');
      const reason = readers.living(owner.pid) ? 'LIVE_LOCK_HELD' : 'LIVE_LOCK_OWNER_DEAD';
      return refuse(reason + ': ' + owner.pid);
    })],
    ['input-lease', 'INPUT_LEASE_UNVERIFIED', live(async () => {
      for (const lease of await observe('leases')) {
        if (!Number.isFinite(lease.expires)) return refuse('INPUT_LEASE_UNVERIFIED');
        if (lease.expires <= wall) continue;
        const pid = lease.ownerProcess?.pid;
        if (!knownPid(pid)) return refuse('INPUT_LEASE_HELD: unverified owner');
        if (readers.living(pid)) return refuse('INPUT_LEASE_HELD: ' + pid);
      }
      return ok();
    })],
    ['queue-owner', 'QUEUE_OWNER_UNVERIFIED', async () => {
      const owner = await observe('queue');
      if (owner === null) return ok();
      if (!knownPid(owner.pid)) return refuse('QUEUE_OWNER_UNVERIFIED');
      return readers.living(owner.pid) ? refuse('QUEUE_OWNER_RETAINED: ' + owner.pid) : ok('owner gone');
    }],
    ['slot', 'SLOT_UNVERIFIED', live(async () => {
      const slot = await observe('slot');
      if (!slot) return ok();
      return refuse('SLOT_BUSY: ' + slot.holder + ', ' + Math.floor(ageSeconds(slot.started, wall) / 60) + ' min');
    })],
    ['leftover-app', 'OWNERSHIP_UNVERIFIED', screen(async s => {
      const rows = await owned;
      const left = s.apps.find(app => rows.some(row => sameProcess(row, app)));
      return left ? refuse('APP_LEFT_RUNNING: ' + left.app + ' ' + left.pid) : ok();
    })],
    ['owner-app', 'APP_USE_UNVERIFIED', screen(async s => {
      if (!s.accessibility) return ok('blocked by accessibility check');
      const rows = await owned;
      const targets = s.apps.filter(app => options.targetBundles.includes(app.bundle) && !owns(s, rows, app.pid));
      for (const target of targets) {
        if (s.documents.some(row => row.pid === target.pid && !isFixture(row)))
          return refuse('APP_IN_USE_BY_OWNER: ' + target.app);
        if (s.unreadableApps.includes(target.pid)) return refuse('APP_USE_UNVERIFIED: ' + target.app);
      }
      return ok();
    })],
    ['fixture-windows', 'FIXTURE_WINDOWS_UNVERIFIED', screen(async s => {
      if (!s.accessibility) return ok('blocked by accessibility check');
      if (!options.fixtureRoots?.length) return refuse('FIXTURE_WINDOWS_UNVERIFIED: fixture roots missing');
      const rows = await owned;
      const left = s.documents.filter(row => isFixture(row) && !activeOwner(s, rows, row.pid));
      if (left.length) return refuse('FIXTURE_WINDOWS_LEFT: ' + left.length);
      return s.unreadableApps.length ? refuse('FIXTURE_WINDOWS_UNVERIFIED') : ok();
    })],
    ['system-dialog', 'SYSTEM_DIALOG_UNVERIFIED', screen(s => {
      const dialog = s.windows.find(row => dialogs.has(row.app));
      if (dialog) return refuse('SYSTEM_DIALOG: ' + dialog.app);
      return s.windowListAvailable === false ? refuse('SYSTEM_DIALOG_UNVERIFIED') : ok();
    })],
    ['cover', 'COVER_UNVERIFIED', screen(async s => {
      if (!s.screenRecording) return ok('blocked by screen-recording check');
      if (s.windowListAvailable === false) return refuse('COVER_UNVERIFIED');
      const rows = await owned;
      const fixtureWindows = s.documents.filter(isFixture);
      const areas = [...(options.coverRects ?? []), ...fixtureWindows.map(row => row.bounds).filter(Boolean)];
      if (!areas.length) return refuse('COVER_UNVERIFIED: fixture area missing');
      const cover = s.windows.find(row => row.layer === 0 && !owns(s, rows, row.pid) &&
        !fixtureWindows.some(doc => doc.pid === row.pid && doc.bounds && row.bounds &&
          ['x', 'y', 'width', 'height'].every(key => Math.abs(doc.bounds[key] - row.bounds[key]) < 2)) &&
        areas.some(area => overlap(area, row.bounds)));
      return cover ? refuse('COVER_ON_SCREEN: ' + cover.app + ' ' + (cover.title || '(untitled)') +
        ' (pid ' + cover.pid + ', started ' + (cover.processStartedAtMs || 'unknown') + ')') : ok();
    })],
    ['login', 'ARM_NOT_LOGGED_IN: ' + options.config, async () => {
      if (!kind?.login) return ok('not required');
      const status = await observe('login');
      return status?.loggedIn === true && status.authMethod === 'claude.ai' ? ok() : refuse('ARM_NOT_LOGGED_IN: ' + options.config);
    }],
    ['kind', 'KIND_FLAGS', () => kind ? ok(options.kind) : refuse('KIND_FLAGS')],
    ['engine', 'ENGINE_UNVERIFIED', async () => {
      const [current, previous] = await Promise.all([observe('engine'), observe('lastEngine')]);
      if (!validEngine(current) || (previous !== null && !validEngine(previous))) return refuse('ENGINE_UNVERIFIED');
      if (previous && (current.version !== previous.version || current.build !== previous.build))
        return refuse('ENGINE_CHANGED: ' + version(previous) + ' to ' + version(current));
      return ok(version(current) + (previous ? '' : ' (no prior version)'));
    }],
    ['tree', 'TREE_NOT_A_WORKTREE', async () => {
      const tree = await observe('tree');
      if (!tree) return refuse('TREE_NOT_A_WORKTREE');
      return tree.dirty ? refuse('TREE_DIRTY') : ok(tree.head);
    }],
    ['tmpdir', 'TMPDIR_UNSAFE', async () => {
      const path = options.tempDir ?? '/private/tmp';
      if (!isAbsolute(path) || normalize(path) !== path || path.endsWith('/') ||
        path.split(sep).some(part => part.startsWith('sleight-lane-'))) return refuse('TMPDIR_UNSAFE');
      const state = await readers.temp(path);
      if (!state.directory || state.canonical !== path || !under(path, '/private/tmp')) return refuse('TMPDIR_UNSAFE');
      return options.inheritedTemp && options.inheritedTemp !== path ?
        { status: 'fixed', detail: 'ignored inherited TMPDIR, selected ' + path } : ok(path);
    }],
    ['load', 'LOAD_UNVERIFIED', async () => {
      const load = await observe('load');
      if (!Number.isFinite(load) || load < 0) return refuse('LOAD_UNVERIFIED');
      return load < (kind?.maxLoad ?? 5) ? ok(String(load)) : refuse('LOAD_NOT_QUIET: ' + load);
    }],
    ['watcher', 'WATCHER_NOT_RUNNING', live(async () => {
      const watcher = await observe('watcher');
      const age = wall - watcher?.mtimeMs;
      if (!Number.isFinite(age) || age < -1000 || age > (watcher.maxAgeMs ?? 5000)) return refuse('WATCHER_NOT_RUNNING');
      return ok('last pass ' + Math.max(0, Math.round(age)) + 'ms ago');
    })],
  ];

  let failed;
  const rows = await Promise.all(checks.map(async ([name, errorReason, check]) => {
    const began = clock();
    let timer;
    let result;
    try {
      const budget = name === 'slot' ? Math.min(4500, timeoutMs) : timeoutMs;
      const deadline = new Promise(resolve => {
        timer = setTimeout(() => resolve(refuse(errorReason + ' (timed out)')), budget);
      });
      result = await Promise.race([Promise.resolve().then(check), deadline]);
    } catch { result = refuse(errorReason); }
    finally { clearTimeout(timer); }
    const elapsedMs = Math.round(clock() - began);
    if (result.status === 'refuse') failed ??= result;
    write([result.status, name, '(' + elapsedMs + 'ms)', singleLine(result.detail)].filter(Boolean).join(' '));
    return { name, ...result, elapsedMs };
  }));
  const elapsedMs = Math.round(clock() - started);
  const slowest = rows.reduce((a, b) => a.elapsedMs >= b.elapsedMs ? a : b);
  write('preflight total ' + elapsedMs + 'ms, slowest ' + slowest.name + ' ' + slowest.elapsedMs + 'ms');
  if (failed) write('REFUSED ' + singleLine(failed.detail));
  return { rows, elapsedMs, slowest, exitCode: failed ? 3 : 0 };
}
