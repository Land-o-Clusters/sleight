// Cooperative window leases. SQLite supplies crash-safe, nonwaiting file locks;
// JSON holds the actual lease and is removed on release. Keep the lock sidecar:
// unlinking an open coordinator would let two processes lock different inodes.
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, unlinkSync, chmodSync, lstatSync, statSync } from 'node:fs';
import { writeFileAtomic } from './atomic-write.mjs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDocumentRead } from './document-scope.mjs';
import { isInventoryRead } from './inventory-read.mjs';
import { aliveProcess, processStartTime } from './routine-lock.mjs';
import { parseModule } from '../vendor/meriyah/dist/meriyah.min.mjs';

export const LEASE_MS = 30000;
const validKey = key => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key);
const publicLease = (key, { token: _token, ...record }, active) => ({ key, ...record, active });
// Deadlines use the clock every process of this boot shares. On macOS process.hrtime reads mach_continuous_time (libuv
// 1.48 in Node 22.5 through 1.52 in Node 26.15): it counts sleep, and setting the Mac's clock doesn't move it.
const continuousMs = () => Number(process.hrtime.bigint()) / 1e6;
let cachedBoot;
// Names the boot that clock counts from. Elsewhere, or if macOS doesn't say, leases stay on the wall clock.
function currentBoot() {
  if (cachedBoot !== undefined) return cachedBoot;
  cachedBoot = null;
  if (process.platform === 'darwin') try {
    const text = execFileSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { encoding: 'utf8', timeout: 2000, killSignal: 'SIGKILL' }).trim();
    if (/^[0-9A-Fa-f-]{36}$/.test(text)) cachedBoot = text;
  } catch { /* see above */ }
  return cachedBoot;
}
const sameFile = (a, b) => Boolean(a && b && a.dev === b.dev && a.ino === b.ino);
const validOwnerProcess = value => value && typeof value === 'object' && !Array.isArray(value) &&
  Number.isSafeInteger(value.pid) && value.pid > 0 && value.pid <= 2147483647 &&
  typeof value.processStart === 'string' && value.processStart.trim().length > 0 && value.processStart.length <= 128;
let cachedOwnerProcess;
function currentOwnerProcess() {
  if (cachedOwnerProcess === undefined) {
    const processStart = processStartTime(process.pid);
    cachedOwnerProcess = processStart ? Object.freeze({ pid: process.pid, processStart }) : null;
  }
  return cachedOwnerProcess;
}
// Only a positive absence frees a reservation. Permission errors and every live
// PID, including a reused PID, retain it. Its start time need not be queried.
// Executing here already proves this PID is live. Renewals need no self probe.
const leaseProcessInfo = pid => pid === process.pid || aliveProcess(pid) ? { pid } : null;
function coordinatorIdentity(path) {
  try {
    const stat = lstatSync(path, { bigint: true });
    if (!stat.isFile()) throw new Error('Input lease: coordinator is not a regular file; stop actions.');
    return stat;
  } catch (err) { if (err.code === 'ENOENT') return undefined; throw err; }
}
export const leaseKey = (window, scope = 'window') => createHash('sha256')
  .update(JSON.stringify([scope, scope === 'desktop' ? '*' : window.appId || window.app,
    scope === 'window' ? window.url || window.title : '*'])).digest('hex');

// A read that filters its tree before printing it, such as
//   const s = await ff.getAXState(); const lines = s.split("\n"); nodeRepl.write(lines.filter(l => /Kilimanjaro/.test(l)).join("\n"));
// was refused as stale when the page had retitled since the last result (wikipedia, 2026-10-18), though it sends
// no input. It stays an action for the lease and the guard, which filter and track its output; this only lets the
// relay run it against the window its own acquisition just showed. It is a read-only call when its awaited calls
// are all getAXState, getAXStateAndScreenshot or getScreenshot, and every other call is a string or array method
// below, nodeRepl.write or nodeRepl.emitImage. Anything else, a bare call, a computed or chained call, a template
// literal, a comment, a keyword that runs code, or an assignment into a property, is not.
const PURE_METHODS = new Set(['split', 'slice', 'join', 'filter', 'map', 'trim', 'includes', 'indexOf', 'test', 'match',
  'replace', 'toLowerCase', 'startsWith', 'endsWith', 'substring', 'concat', 'some']);
const READ_METHODS = ['getAXState', 'getAXStateAndScreenshot', 'getScreenshot'];
export function isFilteredRead(code) {
  if (typeof code !== 'string' || code.length > 4000) return false;
  let ast, comments = false;
  try {
    // Use the cell parser's module goal. An illegal top-level return refuses too.
    ast = parseModule(code, { next: true, preserveParens: true, disableWebCompat: true,
      onComment: () => { comments = true; } });
  } catch { return false; }
  if (comments) return false;
  const locals = new Set(), handles = new Set();
  // Inventory bindings before checking reads: even a later declaration or a
  // callback parameter must not shadow a handle or nodeRepl.
  const inventory = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') locals.add(node.id.name);
    if (node.type === 'ArrowFunctionExpression') for (const param of node.params) {
      if (param.type === 'Identifier') locals.add(param.name);
    }
    if (node.type === 'AwaitExpression' && node.argument.type === 'CallExpression') {
      const callee = node.argument.callee;
      if (callee.type === 'MemberExpression' && !callee.computed && callee.object.type === 'Identifier' &&
          READ_METHODS.includes(callee.property.name)) handles.add(callee.object.name);
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(inventory);
      else if (value && typeof value === 'object') inventory(value);
    }
  };
  inventory(ast);
  if (!handles.size || locals.has('nodeRepl') || [...handles].some(name => locals.has(name))) return false;
  let reads = 0;
  const options = args => args.length === 0 || args.length === 1 && args[0].type === 'ObjectExpression' &&
    args[0].properties.every(p => p.type === 'Property' && p.kind === 'init' && !p.method && !p.shorthand && !p.computed &&
      p.key.type === 'Identifier' && ['disableDiffing', 'emit'].includes(p.key.name) &&
      p.value.type === 'Literal' && typeof p.value.value === 'boolean');
  const expression = node => {
    if (!node) return false;
    switch (node.type) {
      case 'Literal': return true; // Meriyah has already separated regexes from executable expressions.
      case 'ParenthesizedExpression': return expression(node.expression);
      case 'Identifier': return !handles.has(node.name) && (locals.has(node.name) || node.name === 'undefined');
      case 'ArrayExpression': return node.elements.every(element => element === null || expression(element));
      case 'UnaryExpression': return ['!', '~', '+', '-', 'typeof'].includes(node.operator) && expression(node.argument);
      case 'BinaryExpression': case 'LogicalExpression': return expression(node.left) && expression(node.right);
      case 'ConditionalExpression': return expression(node.test) && expression(node.consequent) && expression(node.alternate);
      case 'AwaitExpression': {
        const call = node.argument, callee = call.callee;
        if (call.type !== 'CallExpression' || call.optional || callee.type !== 'MemberExpression' || callee.optional ||
            callee.computed || callee.object.type !== 'Identifier' || !handles.has(callee.object.name) ||
            !READ_METHODS.includes(callee.property.name) || !options(call.arguments)) return false;
        reads++; return true;
      }
      case 'MemberExpression':
        // .state is the tree in getAXStateAndScreenshot's read result. Receivers
        // still have to be pure data expressions; handles and unknown calls refuse.
        return !node.computed && !node.optional && ['length', 'state'].includes(node.property.name) && expression(node.object);
      case 'CallExpression': {
        const callee = node.callee;
        if (node.optional || callee.type !== 'MemberExpression' || callee.optional || callee.computed) return false;
        if (callee.object.type === 'Identifier' && callee.object.name === 'nodeRepl') {
          return ['write', 'emitImage'].includes(callee.property.name) && node.arguments.every(expression);
        }
        if (!PURE_METHODS.has(callee.property.name) || !expression(callee.object)) return false;
        return node.arguments.every(arg => {
          // Pure expression callbacks retain the recorded filter/map reads.
          // No async body, block, default parameter or callback handle alias.
          if (arg.type !== 'ArrowFunctionExpression') return expression(arg);
          return !arg.async && arg.params.every(p => p.type === 'Identifier') && expression(arg.body);
        });
      }
      default: return false; // Includes computed, indirect and parenthesized callees, functions and templates.
    }
  };
  const allowed = ast.body.every(statement => {
    if (statement.type === 'VariableDeclaration') return statement.declarations.every(d =>
      d.id.type === 'Identifier' && d.init && expression(d.init));
    if (statement.type === 'ExpressionStatement') return expression(statement.expression);
    if (statement.type === 'ReturnStatement') return !statement.argument || expression(statement.argument);
    return false;
  });
  return allowed && reads > 0;
}

// Only literal, standalone reads pass without a lease. Arbitrary JS is treated
// as an action, including read/action mixtures and expressions in read options.
export function isLeaseRead(code = '') {
  if (isDocumentRead(code) || isInventoryRead(code)) return true;
  // `const state = await cua.getState(); return state;` is the same read bound to a name: the
  // bound expression must pass on its own. Refusing it cost a turn (calculator-click, 2026-10-10).
  const bound = String(code).trim().match(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;]+?)\s*;?\s*(?:return\s+)?\1\s*;?$/);
  if (bound && isLeaseRead(bound[2])) return true;
  const options = String.raw`\s*(?:\{\s*(?:(?:disableDiffing|emit)\s*:\s*(?:true|false)\s*,?\s*)*\})?\s*`;
  const call = String.raw`[A-Za-z_$][\w$]*\.(?:getAXState|getAXStateAndScreenshot|getScreenshot)\(${options}\)`;
  return new RegExp(String.raw`^await\s+${call}\s*;?$`).test(code.trim()) ||
    new RegExp(String.raw`^(?:await\s+)?nodeRepl\.(?:emitImage|write)\(\s*await\s+${call}\s*\)\s*;?$`).test(code.trim()) ||
    /^await\s+cua\.rewriteDocumentation\(\s*\)\s*;?$/.test(code.trim());
}

export class InputLease {
  constructor({ directory = join(homedir(), 'Library', 'Application Support', 'sleight', 'leases'),
    holder = `session ${randomUUID()} (pid ${process.pid})`, now = Date.now, clock = now === Date.now ? continuousMs : now, boot,
    ownerProcess = currentOwnerProcess(), processInfo = leaseProcessInfo } = {}) {
    if (ownerProcess != null && !validOwnerProcess(ownerProcess)) throw new Error('Input lease: invalid lease record; stop actions.');
    this.directory = directory;
    this.holder = holder;
    this.now = now;
    this.clock = clock;
    // Here, like the owner's start time: never a child process while the lock is held.
    this.boot = boot === undefined ? currentBoot() : boot;
    this.written = new Map();
    this.ownerProcess = ownerProcess ? { ...ownerProcess } : undefined;
    this.processInfo = processInfo;
    this.owned = new Map();
  }
  deadline() {
    // `expires` is for sleight 1.6 and earlier 2.0 builds, the injected guards and Glide's helper, which read the wall clock.
    return { expires: this.now() + LEASE_MS, ...this.boot ? { boot: this.boot, until: this.clock() + LEASE_MS } : {} };
  }
  // Milliseconds left. An older sleight's record has only its wall-clock expiry. One from an earlier boot is over.
  remaining(record) {
    if (record.boot === undefined || !this.boot) return record.expires - this.now();
    return record.boot === this.boot ? record.until - this.clock() : 0;
  }
  // Whether the lease file is still the one this session wrote last. Anyone who takes a lease writes a new file, so this
  // also notices an older sleight that went by the wall clock. It reads no content and takes no lock.
  untouched(key) {
    const was = this.written.get(key), now = was && statSync(join(this.directory, key + '.json'), { bigint: true, throwIfNoEntry: false });
    return Boolean(now) && now.ino === was.ino && now.mtimeNs === was.mtimeNs;
  }
  read(path) {
    let value;
    try { value = JSON.parse(readFileSync(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return undefined; throw new Error('Input lease: invalid lease file; stop actions.'); }
    if (typeof value.holder !== 'string' || typeof value.token !== 'string' || !Number.isFinite(value.expires) ||
        !value.window || typeof value.window.appId !== 'string' || !['window', 'app', 'desktop'].includes(value.scope) ||
        value.boot !== undefined && (typeof value.boot !== 'string' || !Number.isFinite(value.until)) ||
        value.ownerProcess !== undefined && !validOwnerProcess(value.ownerProcess)) {
      throw new Error('Input lease: invalid lease record; stop actions.');
    }
    return value;
  }
  ownerGone(record) {
    // Legacy and broker records carry no process lifetime. Their expiry remains
    // authoritative; never infer an owner from display text such as "(pid N)".
    if (!record.ownerProcess) return false;
    try { return this.processInfo(record.ownerProcess.pid) === null; }
    catch { return false; }
  }
  refusal(record) {
    return new Error(record
      ? `Input lease: held by ${record.holder}; ${Math.max(0, Math.ceil(this.remaining(record) / 1000))} s remaining. Stop actions and retry after that turn ends or the lease expires.`
      : "Input lease: another session is updating sleight's leases at this moment. Try the call again.");
  }
  disposeCoordinator() {
    const db = this.db ?? this.failedDb;
    this.db = undefined; this.dbIdentity = undefined;
    try { db?.close(); this.failedDb = undefined; this.dbFailure = undefined; }
    catch (err) { this.failedDb = db; this.dbFailure = err; throw err; }
  }
  coordinator() {
    if (this.dbFailure) throw new Error('Input lease: coordinator cleanup failed; stop actions and close this session.', { cause: this.dbFailure });
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const path = join(this.directory, '.coordinator.sqlite');
    if (this.db && sameFile(this.dbIdentity, coordinatorIdentity(path))) return this.db;
    this.disposeCoordinator();
    for (let attempt = 0; attempt < 3; attempt++) {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      // Establish the inode before SQLite opens it. Never open/close a verification fd:
      // a POSIX close on that inode could release this process's SQLite locks.
      try { writeFileSync(path, '', { flag: 'wx', mode: 0o600 }); }
      catch (err) { if (err.code !== 'EEXIST') throw err; }
      const before = coordinatorIdentity(path);
      if (!before) continue;
      const db = new DatabaseSync(path);
      this.db = db;
      this.dbIdentity = before;
      try {
        chmodSync(path, 0o600);
        if (sameFile(before, coordinatorIdentity(path))) return db;
      } catch (err) {
        try { this.disposeCoordinator(); }
        catch (closeError) { throw new AggregateError([err, closeError], 'Input lease: coordinator open and cleanup failed; stop actions.'); }
        throw err;
      }
      this.disposeCoordinator();
    }
    throw new Error('Input lease: coordinator changed repeatedly while opening; stop actions.');
  }
  beginTransaction(path, db) {
    try { db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE'); }
    catch (err) {
      if (err.errcode === 5 || /locked|busy/i.test(err.message)) {
        // Name a holder only if the file shows one. A busy database says nothing about this window.
        const record = this.read(path), key = basename(path, '.json');
        const refusal = this.refusal(record && record.token !== this.owned.get(key) && this.remaining(record) > 0 ? record : undefined);
        refusal.leaseBusy = true; throw refusal;
      }
      throw err;
    }
    try {
      if (!sameFile(this.dbIdentity, coordinatorIdentity(join(this.directory, '.coordinator.sqlite')))) {
        throw new Error('Input lease: coordinator changed while taking its lock; stop actions.');
      }
    } catch (err) {
      try { this.disposeCoordinator(); }
      catch (closeError) { throw new AggregateError([err, closeError], 'Input lease: coordinator changed and cleanup failed; stop actions.'); }
      throw err;
    }
  }
  transact(key, operation) {
    const path = join(this.directory, key + '.json');
    const db = this.coordinator();
    this.beginTransaction(path, db);
    let value;
    try { value = operation(path, this.read(path)); }
    catch (err) { this.finishTransaction(db, [err]); }
    this.finishTransaction(db);
    return value;
  }
  finishTransaction(db, failures = []) {
    try { db.exec('ROLLBACK'); }
    catch (err) {
      const errors = [...failures, err];
      try { this.disposeCoordinator(); } catch (closeError) { errors.push(closeError); }
      if (errors.length > 1) throw new AggregateError(errors, 'Input lease: operation or rollback failed; stop actions.', { cause: err });
      throw err;
    }
    if (failures.length) throw failures[0];
  }
  store(path, record) {
    writeFileAtomic(path, JSON.stringify(record) + '\n', { mode: 0o600 });
    const { ino, mtimeNs } = statSync(path, { bigint: true });
    this.written.set(basename(path, '.json'), { ino, mtimeNs });
  }
  acquire(window, scope = 'window') {
    return this.acquireGrant(window, scope).key;
  }
  acquireGrant(window, scope = 'window') {
    if (!window?.appId || !['window', 'app', 'desktop'].includes(scope)) throw new Error('Input lease: missing bundle ID or invalid scope.');
    const key = leaseKey(window, scope);
    return this.transact(key, (path, record) => {
      const next = this.nextGrant(key, window, scope, record, this.records());
      const token = next.token;
      this.store(path, next);
      this.owned.set(key, token);
      return { ...publicLease(key, next, true), token };
    });
  }
  *records() {
    for (const name of readdirSync(this.directory)) {
      if (name.endsWith('.json')) yield [name, this.read(join(this.directory, name))];
    }
  }
  nextGrant(key, window, scope, record, entries) {
    const own = this.owned.get(key);
    for (const [name, other] of entries) {
      if (!other || this.remaining(other) <= 0 || this.owned.get(name.slice(0, -5)) === other.token) continue;
      const otherScope = other.scope || 'window';
      const overlaps = scope === 'desktop' || otherScope === 'desktop' ||
        (other.window.appId === window.appId && (scope === 'app' || otherScope === 'app' || name === key + '.json'));
      if (!overlaps) continue;
      if (this.ownerGone(other)) { unlinkSync(join(this.directory, name)); continue; }
      throw this.refusal(other);
    }
    const token = record && record.token === own ? own : randomUUID();
    return { holder: this.holder, token, ...this.deadline(), window, scope,
      ...this.ownerProcess ? { ownerProcess: this.ownerProcess } : {} };
  }
  inspect(key) {
    if (!validKey(key)) throw new Error('Input lease: invalid lease key.');
    return this.transact(key, (_path, record) => record ?
      publicLease(key, record, this.remaining(record) > 0 && !this.ownerGone(record)) : null);
  }
  withGrant(key, token, operation) {
    if (!validKey(key) || typeof token !== 'string' || !token) throw new Error('Input lease: invalid lease key or token.');
    return this.transact(key, (path, record) => {
      if (!record || record.token !== token || this.remaining(record) <= 0 || this.ownerGone(record)) {
        throw new Error('Input lease: ownership lost or expired; stop actions and read the window again.');
      }
      return operation(path, record);
    });
  }
  renewGrant(key, token) {
    return this.withGrant(key, token, (path, record) => {
      const next = { ...record, ...this.deadline() };
      this.store(path, next);
      return publicLease(key, next, true);
    });
  }
  releaseGrant(key, token) {
    return this.withGrant(key, token, path => {
      unlinkSync(path);
      if (this.owned.get(key) === token) this.owned.delete(key);
    });
  }
  renew(keys = this.owned.keys()) {
    for (const key of keys) this.transact(key, (path, record) => {
      if (!record || record.token !== this.owned.get(key) || this.remaining(record) <= 0 || this.ownerGone(record)) {
        throw new Error('Input lease: ownership lost or expired; stop actions and read the window again.');
      }
      this.store(path, { ...record, ...this.deadline() });
    });
  }
  grant(key) {
    return { path: join(this.directory, key + '.json'), token: this.owned.get(key) };
  }
  release(keys = this.owned.keys()) {
    const errors = [];
    for (const key of keys) {
      const token = this.owned.get(key);
      if (!token) continue;
      try {
        this.transact(key, (path, record) => { if (record?.token === token) unlinkSync(path); });
        this.owned.delete(key);
      } catch (err) { errors.push(err); }
    }
    if (errors.length) throw new AggregateError(errors, 'Input lease: release failed; remaining leases expire without renewal.');
  }
  close() {
    const errors = [];
    try { this.release(); } catch (err) { errors.push(err); }
    try { this.disposeCoordinator(); } catch (err) { errors.push(err); }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'Input lease: release and coordinator cleanup failed.');
  }
  releaseChecked(keys = this.owned.keys()) {
    const selected = [...keys];
    const tokens = new Set(selected.map(key => this.owned.get(key)).filter(Boolean));
    this.release(selected);
    let names;
    try { names = readdirSync(this.directory); }
    catch (error) { if (error.code !== 'ENOENT') throw error; names = []; }
    for (const name of names.filter(name => name.endsWith('.json'))) {
      if (tokens.has(this.read(join(this.directory, name))?.token)) throw new Error('Input lease: owned record remains after release.');
    }
    if (selected.some(key => this.owned.has(key))) throw new Error('Input lease: owned reservations remain.');
  }
}
