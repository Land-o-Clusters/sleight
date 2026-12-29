import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { nativeFocusGateTypes, nativeInputTicketSource, unusedFocusGate, unusedFocusLaunchObserver,
  unusedRowWindowObservation, unusedTicketRequest } from './helpers/native-input-ticket-source.mjs';

test('GINT3 unchanged focus source: kernel identity, main-loop expiry and timeout',
  { skip: process.platform !== 'darwin', timeout: 120000 }, async t => {
    const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gint3-focus-')));
    const native = new URL('../plugins/sleight/lib/mac-driver/native/', import.meta.url);
    const focus = readFileSync(new URL('DriverStop.swift', native), 'utf8') + '\n' + readFileSync(new URL('DriverOwnPosts.swift', native), 'utf8') + '\n' + readFileSync(new URL('DriverFocusBelief.swift', native), 'utf8');
    const keyboard = readFileSync(new URL('DriverKeyboard.swift', native), 'utf8');
    const traceStart = keyboard.indexOf('final class DriverKeySendTrace {');
    const traceEnd = keyboard.indexOf('\n}\n', traceStart);
    assert.ok(traceStart >= 0 && traceEnd > traceStart, 'key-send trace type span');
    const keySendTrace = keyboard.slice(traceStart, traceEnd + 2) + '\n';
    const inventory = readFileSync(new URL('DriverInventory.swift', native), 'utf8');
    const begin = inventory.indexOf('func driverStart(');
    const end = inventory.indexOf('\n}\n', begin);
    assert.ok(begin >= 0 && end > begin, 'kernel identity function span');
    const start = inventory.slice(begin, end + 2);
    assert.match(start, /proc_pidinfo/);
    const harness = readFileSync(new URL('./fixtures/gint3-focus-selftest.swift', import.meta.url), 'utf8');
    const codes = Object.entries(DRIVER_CODES).map(([code, row]) => `"${code}": ("${row.next}", ${row.unhealthy})`).join(',\n');
    const types = `let driverProtocol = "sleight.driver/1"\nlet driverErrorCodes: [String: (next: String, unhealthy: Bool)] = [${codes}]\n` +
      readFileSync(new URL('DriverValues.swift', native), 'utf8') + '\n' +
      readFileSync(new URL('DriverRefusalSites.swift', native), 'utf8');
    const binaries = new Map();
    function binary(variant = 'production') {
      if (binaries.has(variant)) return binaries.get(variant);
      let source = focus;
      if (variant === 'accept-expired') {
        for (const guard of ['guard shouldRead else { return }', 'guard !expired else { return }']) {
          assert.equal(source.split(guard).length, 2);
          source = source.replace(guard, '// Broken variant accepts expired work.');
        }
      }
      const file = join(root, `${variant}.swift`), output = join(root, variant);
      writeFileSync(file, source + keySendTrace + types + unusedRowWindowObservation + nativeInputTicketSource() + unusedTicketRequest +
        nativeFocusGateTypes() + unusedFocusLaunchObserver + unusedFocusGate + start + harness);
      const compiled = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc',
        '-module-cache-path', join(root, 'modules'), file, '-o', output],
      { encoding: 'utf8', timeout: 90000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 });
      assert.equal(compiled.status, 0, compiled.stderr || compiled.error?.message);
      binaries.set(variant, output);
      return output;
    }
    function run(mode, variant) {
      return spawnSync(binary(variant), [], { input: JSON.stringify({ mode }) + '\n',
        encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
    }
    for (const mode of ['identity', 'expiry', 'timeout']) await t.test(mode, () => {
      const result = run(mode);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), `${mode} passed`);
    });
    await t.test('broken variant accepts an expired main-loop sample', () => {
      const result = run('expiry', 'accept-expired');
      assert.equal(result.status, 1);
      assert.match(result.stderr, /a queued late block never reads/);
    });
  });
