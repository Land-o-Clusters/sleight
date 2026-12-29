import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { validateMacDriverCompilerArguments } from '../plugins/sleight/lib/mac-driver/build.mjs';

const mutations = {
  'launch-from-lookup': ['guard launch, let name = parameters["selector"] as? String,',
    'guard let name = parameters["selector"] as? String,'],
  'escape-from-dry-run': ['payload["op"] as? String != "check" && payload["driverIdentity"] is DriverObject',
    'payload["driverIdentity"] is DriverObject'],
  'restore-from-arm': ['payload["action"] as? String == "finish" && driverBoolean(payload["success"]) == true',
    'driverBoolean(payload["success"]) == true'],
  'open-document-from-lookup': ['return payload["op"] as? String == "open" ? .openDocument : nil', 'return .openDocument'],
  'move-from-unknown-mode': ['return payload["mode"] as? String == "same" ? .textMove(sameWindow: true) : nil',
    'return .textMove(sameWindow: true)'],
  'ignore-original-scope': ['guard NSDictionary(dictionary: original).isEqual(to: params) else {', 'guard true else {'],
  'restore-enables-renderer': ['case "getAXState", "getAXStateAndScreenshot":',
    'case "rendererRestore":\n' +
      '            let envelope = try DriverRendererWireLease.envelope(parameters, read: false)\n' +
      '            return .renderer(try DriverRendererWireLease(envelope["lease"]))\n' +
      '        case "getAXState", "getAXStateAndScreenshot":'],
  'arbitrary-escape-key': ['return stroke.keyCode == 53 && stroke.flags == 0', 'return stroke.flags == 0'],
};

function slice(text, from, until) {
  assert.equal(text.split(from).length, 2, from);
  assert.equal(text.split(until).length, 2, until);
  const first = text.indexOf(from), last = text.indexOf(until, first);
  assert.ok(last > first, until);
  return text.slice(first, last);
}

const variants = process.env.GGATE_SCOPE_VERIFY === '1' ? [undefined, ...Object.keys(mutations)] : [process.env.GGATE_SCOPE_MUTANT];
for (const mutant of variants) test(mutant ?? 'readless gate ingress is limited to the original request and the exact effectful purpose', {
  skip: process.platform !== 'darwin', timeout: 180000,
}, async t => {
  const native = new URL('../plugins/sleight/lib/mac-driver/native/', import.meta.url);
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'sleight-ggate-scope-'));
  t.after(() => removeTemp(directory));
  const [gate, scope, protocol, app, values, sites, fixture] = await Promise.all([
    ...['DriverGate.swift', 'DriverGateScope.swift', 'DriverProtocol.swift', 'DriverAppLaunch.swift',
      'DriverValues.swift', 'DriverRefusalSites.swift'].map(file => readFile(new URL(file, native), 'utf8')),
    readFile(new URL('./fixtures/ggate-scoped-ingress.swift', import.meta.url), 'utf8'),
  ]);
  const rendererLease = slice(protocol, 'struct DriverRendererWireLease: Equatable {', '// Foundation accepts repeated object keys.');
  const diskIdentity = slice(app, 'struct DriverAppIdentity: Equatable {', '    static func files(') + '}';
  const ingress = slice(protocol, '    func gateScopedIngress()', '    // Call after the route\'s existing admission');
  const escapeProvider = scope.indexOf('struct DriverGateEscapeProof');
  assert.ok(escapeProvider > 0, 'scope selection ends before live provider checks');
  let proof = `${scope.slice(0, escapeProvider)}\nextension DriverRequest {\n${ingress}\n}`;
  if (mutant) {
    assert.ok(Object.hasOwn(mutations, mutant), mutant);
    const [anchor, replacement] = mutations[mutant];
    assert.equal(proof.split(anchor).length, 2, 'one scope mutation anchor');
    proof = proof.replace(anchor, replacement);
  }

  const codes = Object.entries(DRIVER_CODES).map(([code, row]) => `"${code}": ("${row.next}", ${row.unhealthy})`).join(',');
  const input = join(directory, 'scoped.swift'), binary = join(directory, 'scoped');
  const source = `#sourceLocation(file: "DriverGate.swift", line: 1)\n${gate}\n#sourceLocation()\n` +
    `${values}\n${sites}\n${rendererLease}\n${diskIdentity}\n${proof}\n${fixture}\n` +
    `let driverErrorCodes: [String: (next: String, unhealthy: Bool)] = [${codes}]`;
  await writeFile(input, source, { flag: 'wx', mode: 0o600 });
  const args = ['-D', 'SLEIGHT_DRIVER_FIXTURES', '-D', 'SLEIGHT_DRIVER_GATE_MINIMAL', '-parse-as-library',
    '-module-cache-path', join(directory, 'modules'), input, '-o', binary];
  validateMacDriverCompilerArguments(args, { fixture: true });
  const compiled = spawnSync('/usr/bin/xcrun', ['swiftc', ...args], { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 150000 });
  assert.ifError(compiled.error);
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = spawnSync(binary, [], { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 5000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const rows = JSON.parse(run.stdout);
  const expected = {
    'ordinary-action': 'ordinary', 'ordinary-read': 'ordinary', 'native-select': 'selectWindow', 'wrong-script': 'ordinary',
    'status-open': 'status:open', 'status-inventory': 'ordinary', 'wrong-status-caller': 'ordinary',
    'notification-press': 'notification', 'notification-list': 'ordinary', 'document-open': 'openDocument', 'document-lookup': 'ordinary',
    'escape-send': 'escape', 'escape-dry-run': 'ordinary', 'escape-no-identity': 'ordinary',
    'restore-finish': 'restoreFront', 'restore-arm': 'ordinary', 'move-same': 'sameWindowMove', 'move-cross': 'crossWindowMove',
    'move-unsupported': 'ordinary', 'approved-launch': 'launch:test.helper', 'lookup-only': 'ordinary',
    'lookup-by-window': 'ordinary', 'unapproved-launch': 'IDENTITY_UNVERIFIED',
    'renderer-proved': 'renderer:42:lease-1', 'renderer-restore': 'ordinary', 'renderer-invalid': 'INVALID_PARAMS',
    'renderer-copy-stripped': 'DRIVER_INTERNAL', 'changed-payload': 'DRIVER_INTERNAL', 'changed-operation': 'DRIVER_INTERNAL',
    'sealed-request': 'DRIVER_INTERNAL',
    'restore-cannot-disable': 'missing', 'restore-cannot-enable': 'missing', 'escape-key': 'match', 'escape-wrong-key': 'refuse',
    'escape-modified': 'refuse', 'select-cannot-press': 'refuse',
  };
  for (const [name, outcome] of Object.entries(expected)) await t.test(name, () => assert.equal(rows[name], outcome, name));
});
