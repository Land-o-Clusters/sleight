import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { runOwned } from './preapproved-process.mjs';
import { compilerEnvironment, fixtureRequest, useFixtureSlot } from './swift-fixture-bank.mjs';
import { measureRequest } from './swift-receipt.mjs';
export { stageSwiftFixture } from './swift-fixture-bank.mjs';

// One module cache for every benchmark helper compile. A fresh cache per compile cost about 230 MB
// of disk and a full module build each time, and a killed test left it behind: 35 of them held
// 6.5 GB of the temp folder on 2026-10-10. Concurrent swiftc runs share a module cache safely.
export function swiftModuleCache(home = homedir()) {
  const path = join(home, 'Library', 'Caches', 'sleight-bench', 'swift-module-cache');
  mkdirSync(path, { recursive: true });
  return path;
}

// Compile only on demand, before driving an app. Publish complete helpers by rename, as window-cover does.
// runOwned collects the compiler and its frontend group before a timeout returns.
export async function compileSwiftHelper(source, { home = homedir(), run = runOwned, signal, timeoutMs = 310000,
  flags = [], compilerVersion, fresh = false } = {}) {
  signal?.throwIfAborted();
  compilerVersion ??= swiftCompilerVersion();
  const bytes = readFileSync(source);
  const hash = swiftCompileHash([source], flags, compilerVersion);
  const helpers = join(home, 'Library', 'Caches', 'sleight-bench', 'helpers');
  const binary = join(helpers, `${basename(source, '.swift')}-${hash}`);
  const cached = () => {
    if (!readFileSync(source).equals(bytes)) throw new Error('Swift helper source changed while waiting for cache');
    return binary;
  };
  if (!fresh && existsSync(binary)) return cached();
  mkdirSync(helpers, { recursive: true });
  const lock = binary + '.lock', until = Date.now() + timeoutMs;
  let release;
  if (!fresh) {
    while (!(release = claim(lock))) {
      signal?.throwIfAborted();
      if (existsSync(binary)) return cached();
      if (Date.now() >= until) throw new Error('Swift helper cache lock timed out: ' + lock);
      await pause(25, undefined, { signal });
    }
    if (existsSync(binary)) { release(); return cached(); }
  }
  if (!readFileSync(source).equals(bytes)) {
    if (!fresh) release();
    throw new Error('Swift helper source changed while waiting for cache');
  }
  const bank = mkdtempSync(join(helpers, '.build-')), output = join(bank, 'helper');
  let uncollected = false;
  try {
    const result = await run('/usr/bin/xcrun', ['swiftc', ...flags, '-module-cache-path', swiftModuleCache(home), source, '-o', output],
      { signal, timeoutMs });
    if (result.groupClean !== true) {
      uncollected = true;
      throw Object.assign(new Error(`Swift helper compiler process group cleanup unconfirmed; staging: ${bank}`), { uncollected: true });
    }
    if (result.timedOut || result.cancelled || result.spawnError || result.exit?.code !== 0) {
      const reason = result.timedOut ? `timed out after ${timeoutMs} ms` : result.cancelled ? 'cancelled' :
        result.stderr?.trim() || result.spawnError || `exit ${result.exit?.code}`;
      throw new Error(`Swift helper compilation failed: ${reason}`);
    }
    signal?.throwIfAborted();
    if (!readFileSync(source).equals(bytes)) throw new Error('Swift helper source changed during compilation');
    if (fresh) return output;
    renameSync(output, binary);
    return binary;
  } finally {
    if (!uncollected && !(fresh && existsSync(output))) rmSync(bank, { recursive: true, force: true });
    if (!fresh && !uncollected) release();
  }
}


let version;
function readCompilerVersion() {
  return execFileSync('/usr/bin/xcrun', ['swiftc', '--version'], {
    encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
  }).trim();
}
export function swiftCompilerVersion() {
  return version ??= readCompilerVersion();
}

export function swiftCompileHash(sources, flags, compilerVersion) {
  const hash = createHash('sha256').update(JSON.stringify([process.platform, process.arch, compilerVersion, flags]));
  for (const source of sources) {
    // Swift gives main.swift a special role in multi-file builds. Preserve basenames and order.
    const bytes = readFileSync(source);
    hash.update(JSON.stringify([sources.length > 1 ? basename(source) : '', bytes.length])).update(bytes);
  }
  return hash.digest('hex');
}
// Thirty minutes exceeds the 600 s test allowance and the measured cold compiles. Age also
// recovers legacy empty locks and abandoned compiler groups whose Node parent is still alive.
export const SWIFT_LOCK_MAX_AGE_MS = 30 * 60 * 1000;
function processStart(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    return execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf8', timeout: 1000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    }).trim() || null;
  } catch (error) {
    if (error.status === 1) return null;
    return undefined; // An inspection failure is not proof that the owner died.
  }
}
function ownerAlive(owner) {
  try { process.kill(owner.pid, 0); }
  catch (error) {
    // ESRCH proves death. Permission and inspection failures leave ownership intact.
    return error.code !== 'ESRCH';
  }
  const start = processStart(owner.pid);
  return start === undefined || start === owner.start;
}
let ownStart;
function removeOwner(lock, name) {
  // Delete only the observed owner's unique file. A replacement directory is always nonempty,
  // so a delayed loser cannot rmdir a new owner's lock (including the release path).
  try { if (name) unlinkSync(join(lock, name)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  try { rmdirSync(lock); }
  catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
}
function claim(lock) {
  try {
    const names = readdirSync(lock), stamp = lstatSync(lock);
    const name = names.length === 1 && names[0].startsWith('owner-') ? names[0] : null;
    let owner;
    try { if (name) owner = JSON.parse(readFileSync(join(lock, name), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    const expired = Date.now() - stamp.mtimeMs > SWIFT_LOCK_MAX_AGE_MS;
    if (!expired && (!owner || ownerAlive(owner))) return false;
    // Unknown files fail closed. Empty directories are the old format and expire by age.
    if (names.length && !name) return false;
    removeOwner(lock, name);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  ownStart ??= processStart(process.pid);
  if (!ownStart) throw new Error('Cannot identify Swift cache lock owner');
  const candidate = mkdtempSync(lock + '.claim-');
  const name = `owner-${process.pid}-${randomUUID()}`;
  let installed = false;
  try {
    writeFileSync(join(candidate, name), JSON.stringify({ pid: process.pid, start: ownStart }), { mode: 0o600 });
    // rename cannot replace a nonempty directory. Owner metadata is visible with the lock,
    // never after it, and exactly one contender can install its prepared directory.
    try { renameSync(candidate, lock); installed = true; }
    catch (error) { if (['ENOTEMPTY', 'EEXIST'].includes(error.code)) return false; throw error; }
    return () => removeOwner(lock, name);
  } finally { if (!installed) rmSync(candidate, { recursive: true, force: true }); }
}

// Test compile adapter. Repository sources and the conformance control use
// per-run storage. Only explicitly staged offline fixtures can persist.
// A check can provide its own empty cache root; independent Node test processes use atomic directory locks.
const repository = fileURLToPath(new URL('../', import.meta.url));
let sourceDigests;
function repositorySourceCopy(source) {
  sourceDigests ??= new Set();
  if (!sourceDigests.size) {
    const walk = directory => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.isFile() && entry.name.endsWith('.swift'))
          sourceDigests.add(createHash('sha256').update(readFileSync(path)).digest('hex'));
      }
    };
    for (const directory of ['plugins', 'bench', 'tests/fixtures']) walk(join(repository, directory));
  }
  return sourceDigests.has(createHash('sha256').update(readFileSync(source)).digest('hex'));
}
function privateCache(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const metadata = lstatSync(root);
  if (!metadata.isDirectory() || metadata.isSymbolicLink() || metadata.uid !== process.getuid() || (metadata.mode & 0o077))
    throw new Error('Swift test cache must be a private owned directory');
}

// A worker publishes complete bytes once, without replacing a winning
// worker's file. The runner owns this path for the lifetime of the tier.
let control;
export function stageConformanceSource(directory, source, mutated) {
  const root = process.env.NODE_TEST_SWIFT_CACHE_ROOT;
  if (root && !mutated) {
    privateCache(root);
    directory = join(realpathSync(root), 'conformance-' + createHash('sha256').update(source).digest('hex'));
    privateCache(directory);
    const path = join(directory, 'main.swift');
    if (!existsSync(path)) {
      const candidate = join(directory, randomUUID());
      writeFileSync(candidate, source, { flag: 'wx', mode: 0o600 });
      try { linkSync(candidate, path); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      finally { unlinkSync(candidate); }
    }
    if (!lstatSync(path).isFile() || readFileSync(path, 'utf8') !== source)
      throw Error('Canonical Swift control changed');
    control = { root, source, path };
    return path;
  }
  const path = join(directory, 'main.swift');
  writeFileSync(path, source, { flag: 'wx', mode: 0o600 });
  return path;
}

function waitForLock(lock, timeout, ready = () => false) {
  const until = Date.now() + timeout;
  let release;
  while (!(release = claim(lock))) {
    if (ready()) return;
    if (Date.now() >= until) throw new Error('Swift test cache lock timed out: ' + lock);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
  return release;
}

function cachedResult(options) {
  const empty = () => options.encoding ? '' : Buffer.alloc(0);
  return { status: 0, signal: null, error: undefined, stdout: empty(), stderr: empty(), output: [null, empty(), empty()], pid: 0 };
}

export function cachedSwiftc(command, args, options = {}, hooks = {}) {
  return measureRequest(command, args, options, row => compileTest(command, args, options, hooks, row));
}

function compileTest(command, args, options, hooks, row) {
  const { run = spawnSync, compilerVersion, validateInvocation } = hooks;
  if (hooks.run) row.injected = true;
  const originalCommand = command;
  let invocationArgs = args;
  const timeout = options.timeout ?? 600000;
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('Swift child needs a positive timeout');
  const compile = (argv, env) => {
    validateInvocation?.(originalCommand, argv);
    return run(originalCommand, argv, { ...options, ...env && { env }, timeout, killSignal: 'SIGKILL' });
  };
  const bypass = reason => {
    row.event = 'bypass';
    row.reason = reason;
    return compile(invocationArgs);
  };
  let recipe = [...args];
  if (command === '/usr/bin/nice' && recipe[0] === '-n' && recipe[1] === '20') {
    command = recipe[2]; recipe = recipe.slice(3);
  }
  if (command === '/usr/bin/xcrun' && recipe[0] === 'swiftc') recipe.shift();
  else if (!['/usr/bin/swiftc', 'swiftc'].includes(command)) return bypass('command');
  const outputIndex = recipe.indexOf('-o'), moduleIndex = recipe.indexOf('-module-cache-path');
  if (outputIndex < 0) return bypass('no-output');
  const root = process.env.NODE_TEST_SWIFT_CACHE_ROOT ?? join(tmpdir(), 'sleight-swift-tests-v1');
  privateCache(root);
  if (moduleIndex >= 0) {
    invocationArgs = [...args];
    invocationArgs[invocationArgs.indexOf('-module-cache-path') + 1] = swiftModuleCache(root);
  }
  const fixture = fixtureRequest(command, recipe, options, hooks.run);
  if (fixture) {
    privateCache(dirname(fixture.output));
    privateCache(fixture.bank);
    const directory = join(realpathSync(fixture.bank), fixture.name);
    privateCache(directory);
    const release = waitForLock(directory + '.lock', timeout);
    try {
      return useFixtureSlot(fixture, directory, originalCommand, invocationArgs, compilerEnvironment(),
        compile, validateInvocation, row) ?? cachedResult(options);
    } finally { release(); }
  }
  const sources = recipe.filter(arg => typeof arg === 'string' && arg.endsWith('.swift'));
  if (control?.root === root && sources.includes(control.path) && readFileSync(control.path, 'utf8') !== control.source)
    throw Error('Canonical Swift control changed');
  const conformance = control?.root === root && validateInvocation && !options.env && !options.cwd &&
    originalCommand === '/usr/bin/xcrun' && recipe.length === 7 && recipe[0] === '-D' &&
    recipe[1] === 'SLEIGHT_DRIVER_FIXTURES' && moduleIndex === 2 && recipe[4] === control.path &&
    outputIndex === 5 && basename(recipe[6]) === 'driver';
  if (!conformance && (!sources.length || sources.some(source => {
    try {
      const path = realpathSync(resolve(options.cwd ?? process.cwd(), source));
      return !path.startsWith(repository) && !repositorySourceCopy(path);
    }
    catch { return true; }
  }))) return bypass('generated');
  // Restrict cacheable recipes to self-contained Swift builds. Unknown response files, bridging headers,
  // include/library paths and compiler plugins must go through the real compiler on every call.
  const flags = [];
  for (let i = 0; i < recipe.length; i++) {
    const arg = recipe[i];
    if (i === outputIndex || i === moduleIndex) { i++; continue; }
    if (sources.includes(arg)) continue;
    if (['-O', '-Onone', '-parse-as-library'].includes(arg)) flags.push(arg);
    else if (['-D', '-framework'].includes(arg) && recipe[i + 1]) flags.push(arg, recipe[++i]);
    else if (arg === '-Xfrontend' && /^-warn-long-(expression-type-checking|function-bodies)=\d+$/.test(recipe[i + 1] ?? ''))
      flags.push(arg, recipe[++i]);
    else return bypass('flags');
  }
  // Caller environment can select a different SDK/toolchain. Never reuse a binary across those controls.
  const environment = conformance ? compilerEnvironment({ control: true }) : options.env ?? process.env;
  const toolchain = ['DEVELOPER_DIR', 'SDKROOT', 'TOOLCHAINS', 'MACOSX_DEPLOYMENT_TARGET'].map(key => environment[key] ?? null);
  const inputs = sources.map(source => resolve(options.cwd ?? process.cwd(), source));
  const version = (compilerVersion ?? (conformance ? readCompilerVersion : swiftCompilerVersion))();
  const key = conformance
    ? ['conformance', originalCommand, ...invocationArgs.slice(0, -1), 'driver', process.cwd(), Object.entries(environment).sort()]
    : [...flags, ...toolchain];
  const hash = swiftCompileHash(inputs, key, version);
  row.hash = hash;
  row.reason = conformance ? 'conformance' : 'repository';
  const binary = join(root, hash), lock = binary + '.lock', output = resolve(options.cwd ?? process.cwd(), recipe[outputIndex + 1]);
  const hit = () => {
    validateInvocation?.(originalCommand, invocationArgs);
    if (swiftCompileHash(inputs, key, version) !== hash)
      throw new Error('Swift helper source changed while waiting for cache');
    copyFileSync(binary, output);
    row.event = 'hit';
    return cachedResult(options);
  };
  if (existsSync(binary)) return hit();
  const release = waitForLock(lock, timeout, () => existsSync(binary));
  if (!release) return hit();
  try {
    if (existsSync(binary)) return hit();
    const before = swiftCompileHash(inputs, key, version);
    if (before !== hash) {
      if (conformance) throw Error('Canonical Swift control changed');
      return bypass('source-changed');
    }
    row.event = 'compile';
    const result = compile(invocationArgs, conformance ? environment : undefined);
    if (result.status === 0 && !result.error && !result.signal && existsSync(output) &&
        before === swiftCompileHash(inputs, key, version)) {
      const staging = join(root, hash + '.' + process.pid + '.tmp');
      try { copyFileSync(output, staging); renameSync(staging, binary); }
      finally { rmSync(staging, { force: true }); }
    }
    return result;
  } finally { release(); }
}
