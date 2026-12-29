import { readdirSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { InputLease, LEASE_MS, leaseKey } from '../input-lease.mjs';
import { win32Paths } from '../platform/paths.mjs';
import { windowsFileOperation, createWindowsFileWorker } from '../platform/win32-files.mjs';
import { prepareWindowsHandHost } from '../direct-browser/windows-host.mjs';
import { createWindowsFilePermissions, createWindowsGateHelper } from '../direct-browser/windows-gates.mjs';

// Reuse SQLite's cross-session lock and token protocol. Native handle checks
// create and validate the directory, coordinator and every JSON record with
// protected user/SYSTEM DACLs. POSIX mode bits never establish Windows privacy.
export class WindowsInputLease extends InputLease {
  constructor({ directory, operate = windowsFileOperation, worker = createWindowsFileWorker, permissions, prepare = prepareWindowsHandHost, ...options } = {}) {
    // Windows leases go by the wall clock. The boot clock is macOS's (input-lease.mjs).
    super({ ...options, boot: null, directory: directory ?? (process.platform === 'win32' ? win32.join(win32Paths().settings, 'leases') : '') });
    this.operate = operate;
    this.worker = worker;
    this.permissions = permissions;
    this.prepare = prepare;
    this.renewAt = new Map();
  }
  async ready() {
    if (this.permissions) return;
    this.preparing ??= (async () => {
      // Build only. No host is spawned with a window. WIN2's existing validator
      // proves volume, reparse points, mandatory label, protected ACL and parents.
      const host = await this.prepare({ platform: 'win32' });
      if (host.status !== 'ready') throw Error(host.code ?? 'WINDOWS_LEASE_UNPROVED');
      this.permissions = createWindowsFilePermissions({ platform: 'win32',
        helper: createWindowsGateHelper({ platform: 'win32', receipt: host.receipt }) });
    })();
    await this.preparing;
  }
  // Keep the same SQLite lock, grant rules and native handle checks while
  // serving all acquisition operations from one compiled PowerShell helper.
  async acquireApp(window) {
    if (this.pending) throw Error('Input lease: acquisition already in progress.');
    this.pending = this.acquireWithWorker(window);
    try { return await this.pending; }
    finally { this.pending = undefined; }
  }
  async acquireWithWorker(window) {
    if (!window?.appId) throw Error('Input lease: missing bundle ID or invalid scope.');
    const worker = this.worker();
    const key = leaseKey(window, 'app'), path = join(this.directory, key + '.json');
    try {
      await worker.operate({ operation: 'lease-init', path: this.directory });
      const db = this.checkedCoordinator();
      this.beginTransaction(path, db);
      try {
        const entries = new Map();
        for (const name of readdirSync(this.directory)) {
          if (!name.endsWith('.json')) continue;
          const file = join(this.directory, name);
          entries.set(name, this.decode(file, await worker.operate({ operation: 'lease-read', path: file })));
        }
        const next = this.nextGrant(key, window, 'app', entries.get(key + '.json'), entries);
        const text = JSON.stringify(next) + '\n';
        this.confirm(path, text, await worker.operate({ operation: 'lease-write', path, text }));
        this.owned.set(key, next.token);
        this.renewAt.set(key, next.expires - LEASE_MS / 2);
      } catch (error) { this.finishTransaction(db, [error]); }
      this.finishTransaction(db);
      return key;
    } finally { await worker.close(); }
  }
  acquire(window, scope = 'window') {
    const grant = this.acquireGrant(window, scope);
    this.renewAt.set(grant.key, grant.expires - LEASE_MS / 2);
    return grant.key;
  }
  // Acquisition already wrote and validated a grant. Avoid compiling the
  // PowerShell helper three times on every request within that grant.
  maintain(key) {
    const now = this.now();
    if (this.owned.has(key) && now < this.renewAt.get(key)) return;
    this.renew([key]);
    this.renewAt.set(key, now + LEASE_MS / 2);
  }
  close() {
    if (this.pending) return this.pending.catch(() => {}).then(() => super.close());
    return super.close();
  }
  release(keys) {
    if (this.pending) return this.pending.catch(() => {}).then(() => this.release(keys));
    const selected = [...(keys ?? this.owned.keys())];
    for (const key of selected) this.renewAt.delete(key);
    return super.release(selected);
  }
  prove(path, directory = false) {
    const proof = directory ? this.permissions?.privateDirectory(path) : this.permissions?.privateFile(path);
    if (proof?.ok !== true) throw Error('WINDOWS_LEASE_UNPROVED: ' + (proof?.reason ?? 'validator unavailable'));
  }
  coordinator() {
    this.operate({ operation: 'lease-init', path: this.directory });
    return this.checkedCoordinator();
  }
  checkedCoordinator() {
    this.prove(this.directory, true);
    const proof = this.permissions?.privateCoordinator(win32.join(this.directory, '.coordinator.sqlite'));
    if (proof?.ok !== true) throw Error('WINDOWS_LEASE_UNPROVED: ' + (proof?.reason ?? 'coordinator validator unavailable'));
    return super.coordinator();
  }
  read(path) {
    return this.decode(path, this.operate({ operation: 'lease-read', path }));
  }
  decode(path, reply) {
    if (reply.absent === true) return undefined;
    this.prove(path);
    let value;
    try { value = JSON.parse(reply.text); } catch { throw Error('Input lease: invalid lease file; stop actions.'); }
    if (typeof value?.holder !== 'string' || typeof value.token !== 'string' || !Number.isFinite(value.expires) ||
        typeof value.window?.appId !== 'string' || !['window', 'app', 'desktop'].includes(value.scope))
      throw Error('Input lease: invalid lease record; stop actions.');
    return value;
  }
  store(path, record) {
    const text = JSON.stringify(record) + '\n';
    this.confirm(path, text, this.operate({ operation: 'lease-write', path, text }));
  }
  confirm(path, text, reply) {
    this.prove(path);
    if (reply.text !== text) throw Error('Input lease: native readback changed; stop actions.');
  }
}
