// Share only within this tier's disposable root. Every caller generates its
// complete checked source first and launches its own private executable.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { cachedSwiftc, swiftModuleCache } from '../../bench/swift-cache.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');

function privatePath(path, directory) {
  const info = lstatSync(path);
  assert.ok((directory ? info.isDirectory() : info.isFile()) && info.uid === process.getuid() &&
    !(info.mode & (directory ? 0o077 : 0o022)), 'unsafe replay cache entry');
}

function toolchain(env) {
  const probe = (...args) => execFileSync('/usr/bin/xcrun', args,
    { env, encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' }).trim();
  return [probe('--find', 'swiftc'), probe('swiftc', '--version'), probe('--show-sdk-path'), probe('--show-sdk-build-version')];
}

export function compileReplay(path, output, { nice = true, timeout = 240000 } = {},
  { compile = cachedSwiftc, identify = toolchain, env = process.env } = {}) {
  const root = env.NODE_TEST_SWIFT_CACHE_ROOT;
  const command = nice ? '/usr/bin/nice' : '/usr/bin/xcrun';
  const prefix = nice ? ['-n', '20', '/usr/bin/xcrun', 'swiftc'] : ['swiftc'];
  const options = { encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 65536 };
  const build = (input, binary, modules) => {
    const result = compile(command, [...prefix, '-module-cache-path', modules, input, '-o', binary], options);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  };
  if (!root || Object.keys(env).some(key => key.endsWith('_MUTANT') && env[key])) {
    return build(path, output, join(dirname(path), 'modules'));
  }
  privatePath(root, true);
  const cache = realpathSync(root);
  const modules = swiftModuleCache(cache);
  // Remove only runtime routing and Node worker identity from the actual
  // compiler environment as well as its key. Never store environment values.
  options.env = { ...env };
  for (const key of ['GGCONVA_GATE_ROUTE', 'GGCONVA_GATE_LOG', 'GGCONVA_ROUTE_ONLY', 'NODE_TEST_CONTEXT', 'NODE_TEST_WORKER_ID'])
    delete options.env[key];
  const bytes = readFileSync(path);
  const key = digest(JSON.stringify([process.platform, process.arch, process.cwd(), identify(options.env),
    Object.entries(options.env).sort(), command, prefix, modules, basename(path), basename(output), digest(bytes)]));
  const bank = join(cache, 'replay-' + key);
  const input = join(bank, basename(path)), binary = join(bank, basename(output)), receipt = join(bank, 'ready');
  const until = Date.now() + timeout;
  let owner = false;
  try { mkdirSync(bank, { mode: 0o700 }); owner = true; }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  privatePath(bank, true);
  if (owner) {
    try {
      writeFileSync(input, bytes, { flag: 'wx', mode: 0o400 });
      build(input, binary, modules);
      assert.ok(readFileSync(input).equals(bytes), 'staged replay source changed');
      privatePath(binary, false);
      writeFileSync(receipt + '.tmp', digest(readFileSync(binary)), { flag: 'wx', mode: 0o600 });
      renameSync(receipt + '.tmp', receipt);
    } catch (error) {
      writeFileSync(join(bank, 'failed'), '', { flag: 'wx' });
      throw error;
    }
  }
  while (!existsSync(receipt)) {
    if (existsSync(join(bank, 'failed'))) throw Error('shared replay compilation failed');
    if (Date.now() >= until) throw Error('shared replay compilation timed out');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  for (const file of [input, binary, receipt]) privatePath(file, false);
  assert.ok(readFileSync(path).equals(bytes) && readFileSync(input).equals(bytes), 'replay source changed');
  const executable = readFileSync(binary);
  assert.equal(digest(executable), readFileSync(receipt, 'utf8'), 'replay binary changed');
  writeFileSync(output, executable, { flag: 'wx', mode: 0o700 });
  return owner ? 'compiled' : 'shared';
}
