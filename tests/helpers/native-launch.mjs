// Test process preload. Leave the actual child, its pipes, argv and return value in Node's hands.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import { basename, delimiter, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLaunchLock } from './native-launch-lock.mjs';

// Keep the preload's inspection independent of tests that mock the built-in fs exports.
const { appendFileSync, closeSync, constants, fstatSync, openSync, readSync } = fs;

const mach64 = 0xfeedfacf;
const universal32 = 0xcafebabe;
const universal64 = 0xcafebabf;
const dylibCommands = new Set([0xc, 0x80000018, 0x8000001f, 0x20, 0x80000023]);
const appFramework = /\/(?:AppKit|Cocoa|SwiftUI)\.framework\//;
const cache = new Map();
let waitTotalNs = 0n;
let installed = false;

export function nativeLaunchWaitMs() {
  return Number(waitTotalNs) / 1e6;
}

function read(fd, size, offset) {
  const buffer = Buffer.alloc(size);
  return readSync(fd, buffer, 0, size, offset) === size ? buffer : null;
}

function appKitSlice(fd, start) {
  const header = read(fd, 32, start);
  if (!header || header.readUInt32LE(0) !== mach64 || header.readUInt32LE(12) !== 2) return false;
  const count = header.readUInt32LE(16), bytes = header.readUInt32LE(20);
  if (bytes > 1024 * 1024) throw Error('Oversized Mach-O command list');
  const commands = read(fd, bytes, start + 32);
  for (let index = 0, pos = 0; commands && index < count && pos + 8 <= bytes; index++) {
    const kind = commands.readUInt32LE(pos), size = commands.readUInt32LE(pos + 4);
    if (size < 8 || pos + size > bytes) break;
    if (dylibCommands.has(kind) && size >= 24) {
      const name = commands.readUInt32LE(pos + 8);
      if (name < size && appFramework.test(commands.toString('utf8', pos + name, pos + size).split('\0')[0])) return true;
    }
    pos += size;
  }
  return false;
}

export function appKitExecutable(path) {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK); }
  catch (error) {
    if (['EACCES', 'ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return undefined;
    throw error;
  }
  try {
    const info = fstatSync(fd, { bigint: true });
    if (!info.isFile() || !(info.mode & 0o111n)) return undefined;
    const identity = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
    if (cache.has(path) && cache.get(path).identity === identity) return cache.get(path).linked;
    const header = read(fd, 8, 0);
    const magic = header?.readUInt32BE(0);
    let linked;
    if (magic === universal32 || magic === universal64) {
      const width = magic === universal32 ? 20 : 32;
      const count = header.readUInt32BE(4);
      const slices = count <= 64 && read(fd, count * width, 8);
      linked = !!slices && Array.from({ length: count }, (_, index) => index * width + 8)
        .some(offset => appKitSlice(fd, width === 20 ? slices.readUInt32BE(offset) : Number(slices.readBigUInt64BE(offset))));
    } else linked = appKitSlice(fd, 0);
    cache.set(path, { identity, linked });
    return linked;
  } finally { closeSync(fd); }
}

// Match the command's working directory and PATH. Unwrap the launch prefixes used by the tests.
function linkedCommand(file, args, cwd, path) {
  if (typeof file !== 'string') return false;
  cwd = cwd instanceof URL ? fileURLToPath(cwd) : cwd ?? process.cwd();
  if (typeof cwd !== 'string' || (path != null && typeof path !== 'string')) return false;
  if (basename(file) === 'time' && args[0] === '-l') return linkedCommand(args[1], args.slice(2), cwd, path);
  if (basename(file) === 'nice' && args[0] === '-n') return linkedCommand(args[2], args.slice(3), cwd, path);
  if (file.includes('/')) return appKitExecutable(resolve(cwd, file));
  for (const dir of (path ?? '/usr/bin:/bin').split(delimiter)) {
    const linked = appKitExecutable(resolve(cwd, dir, file));
    if (linked !== undefined) return linked;
  }
  return false;
}

export function installNativeLaunchLimiter() {
  if (installed || process.platform !== 'darwin') return;
  installed = true;
  // The kernel's shared temporary directory is independent of per-suite TMPDIR overrides.
  const lock = createLaunchLock('/tmp/sleight-test-appkit-launch.lock', ({ started, ended, waitNs }) => {
    waitTotalNs += waitNs;
    const trace = process.env.SLEIGHT_TEST_APPKIT_TRACE;
    if (trace) appendFileSync(trace, JSON.stringify({ pid: process.pid, started: String(started),
      ended: String(ended), waitNs: String(waitNs) }) + '\n');
  });
  const originalSpawn = cp.ChildProcess.prototype.spawn;
  cp.ChildProcess.prototype.spawn = function limitedSpawn(options) {
    let result;
    const path = options.envPairs?.find(value => value.startsWith('PATH='))?.slice(5);
    const launch = () => { result = originalSpawn.call(this, options); return this; };
    if (linkedCommand(options.file, (options.args ?? []).slice(1), options.cwd, path)) lock.runAsync(launch);
    else launch();
    return result;
  };
  // execFileSync closes over Node's own spawnSync. Both public entry points need a wrapper.
  for (const method of ['spawnSync', 'execFileSync']) {
    const original = cp[method];
    cp[method] = function limitedSync(file, args, options) {
      const argv = Array.isArray(args) ? args : [];
      const opts = Array.isArray(args) || args == null ? options : args;
      const launch = () => original.apply(this, arguments);
      const path = (opts?.env ?? process.env).PATH;
      return linkedCommand(file, argv, opts?.cwd, path) ? lock.runSync(launch) : launch();
    };
  }
  syncBuiltinESMExports();
}

// A standalone Node test gets the same limiter. Bench commands may import the stage oracle for audit only.
if (process.env.NODE_TEST_CONTEXT) installNativeLaunchLimiter();

export { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
