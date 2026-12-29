import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { boundaryInventory } from './boundary-inventory.mjs';
import { candidateRoot } from './candidate.mjs';

const manifest = JSON.parse(readFileSync(new URL('./core-files.json', import.meta.url), 'utf8'));
const router = 'plugins/sleight/lib/runtime-router.mjs';
const actual = boundaryInventory(candidateRoot);

function verifyPins(actual, expected) {
  const drift = [];
  for (const file of [...new Set([...Object.keys(actual), ...Object.keys(expected)])].sort()) {
    const sites = actual[file] ?? {};
    const pins = expected[file] ?? {};
    for (const rule of [...new Set([...Object.keys(sites), ...Object.keys(pins)])].sort()) {
      const lines = sites[rule] ?? [];
      if (lines.length !== (pins[rule] ?? 0))
        drift.push(`${file}${lines.length ? ':' + lines.join(',') : ''} ${rule}: expected ${pins[rule] ?? 0}, found ${lines.length}`);
    }
  }
  assert.ok(!drift.length, drift.join('\n'));
}

test('X1 pins JS imports, Stop lifts, attribution, approval writers and detector patterns', () => {
  const pins = { ...manifest.javascript };
  // Secure patterns, document-scope 3 to 1 and payment-gate 2 to 4: gsfx4 moved isPaymentTarget and its two regexes
  // unchanged into payment-gate.mjs (document-scope re-exports it). The total stays 5.
  // gint26 predates the router. Once present, its legacy sites are pinned.
  // D112 and c59d75892 removed selectReuseOnly's localTool ticket issuer
  // with the parent select fence. Pin all four surviving sites.
  // runtime-select approval writer 6 to 7: uxb 3187eb42f compares storage.add with addPreapprovedAsync to tell an
  // injected fixture store from the real one. It reads the identifier and writes nothing; the writers are unchanged.
  // 7 to 8: D196 (743b28184) repeats that comparison for the native notifications card.
  // Its save uses storage.add only after the relay receives the private nativeAlways symbol.
  // 56984504: one approvalStore replaces the launcher's and the runtime's own copies, because the launcher's lacked GT1's
  // `enroll`. The inventory now counts that name as well. runtime-select 8 to 7, launch stays 3, and preapproved 4 to 7 is
  // the object's definition and its two writers. The writers themselves are unchanged.
  // eb9892802 imports loadMacAppPolicy in browser-worker before narrowing to the selected browser.
  // allow-add 0 to 3 (28b970ba3): a person at the Mac runs it, and it saves only the bundle IDs named on a Touch ID or password sheet.
  // thread-approvals 0 to 3 (LAWS D211): a person's yes on a T3 thread's form is saved in that thread's own list, never as Always.
  // legacy-engine/start 0 to 3 and runtime-select 7 to 8: both compare the store with approvalStore, so a test's or a
  // benchmark's store never reaches the person's thread lists. They write nothing.
  // browser-turbo-plan clipboard pattern 0 to 1 (runhalt21 6bdef9589): "# Cut: more rows omitted." marks
  // an incomplete page read. This check never copies, cuts or pastes.
  // payment-rule secure pattern 0 to 1 (payrule21 3c3001f0e): "password" names a text field role for
  // typing and Enter. The check reads no value.
  if (!existsSync(join(candidateRoot, router))) delete pins[router];
  verifyPins(actual.javascript, pins);
});

test('X1 pins Swift raw input, admission, read-map and detector sites', () => {
  // 43fec6b09 reads map.elements[0] in checkOpenedWindow to verify the opening document and root.
  // DriverTree admission 0 to 2 (df291a93d, 9664e2f95): aimInput admits the request before each post that puts a window in front.
  // DriverSemantic 9 to 10 (966c5b503): pressMenuItem hands the admission to the active interval, as clicks and keys do.
  // DriverKeyboard 3 to 5 (da168c028, 30c63f4bf): a Finder rename selects the row and then the whole name through the gate,
  // each admitted right before it.
  verifyPins(actual.swift, manifest.swift);
});

// Pin the reviewed sites as well as their totals. A new use must not be
// able to take the place of a removed one by preserving the file's count.
test('X1 keeps the browser and field read sites and limits the extra AX setter to the renderer hold', () => {
  const native = 'plugins/sleight/lib/mac-driver/native/';
  const sites = (file, rule) => {
    const path = native + file + '.swift';
    const lines = readFileSync(join(candidateRoot, path), 'utf8').split('\n');
    return actual.swift[path][rule].map(n => {
      const owner = lines.slice(0, n).reverse().find(line => /^\s*(?:\w+ )*func \w+\(/.test(line));
      return { owner: owner?.match(/\bfunc (\w+)\(/)?.[1], line: lines[n - 1] };
    });
  };
  const accesses = file => sites(file, 'read-map subscript').map(({ owner, line }) =>
    [owner, line.match(/[\w.]+\.elements\[[^\]]+\]/)?.[0]]);
  for (const file of ['DriverFieldReceiver', 'DriverGate', 'DriverBinding']) {
    assert.equal(actual.swift[native + file + '.swift']?.['read-map subscript'], undefined);
  }
  // Only the renderer hold can treat notImplemented as an attempted write.
  // Its caller still owns the lease and checks the effect in DriverRenderer.
  assert.deepEqual(sites('DriverGate', 'AXUIElementSetAttributeValue').map(site => site.owner),
    ['invokeAttribute', 'invokeRendererHoldAttribute']);
  const gate = readFileSync(join(candidateRoot, native + 'DriverGate.swift'), 'utf8');
  assert.deepEqual([...gate.matchAll(/^\s*try invokeRendererHoldAttribute\(([^\n]+)\)$/gm)].map(m => m[1]),
    ['proof.app, name, kCFBooleanFalse', 'proof.app, name, kCFBooleanTrue']);
});
