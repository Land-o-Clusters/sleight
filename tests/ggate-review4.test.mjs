import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { validateMacDriverCompilerArguments } from '../plugins/sleight/lib/mac-driver/build.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const driver = 'plugins/sleight/lib/mac-driver/';
const builder = new URL(`../${driver}build.mjs`, import.meta.url);
const base = 'bb1bf8dc524444fa998e778949dce359e5b5e5a7';
const expected = {
  fingerprint: [true, false, false, false],
  // D157 protection 2 pauses on the person's touch in the driven app (strip1a). The recorded key comes from another
  // frontmost app (312, target 42), so "key" and "parent-key" stay quiet. A tap gap or a lost tap still takes over.
  tap: ['quiet', 'quiet', 'quiet', 'quiet', 'takenOver', 'takenOver'],
  'native-retry': [['not-sent', 'read-first'], ['not-sent', 'safe']],
  'keyboard-retry': [['not-sent', 'read-first'], ['unknown', 'read-first']],
};
const mutants = {
  fingerprint: ['DriverPauseFacts.swift',
    'target.coordinateIdentity[kAXValueAttribute] == next.coordinateIdentity[kAXValueAttribute],\n                      (attrs[kAXValueAttribute]',
    '(attrs[kAXValueAttribute]'],
  tap: ['DriverInputWitness.swift',
    'lock.withLock { .init(sequence: sequence, lossGeneration: lossGeneration, up: reason == nil) }',
    'lock.withLock { reason == nil ? .init(sequence: sequence, lossGeneration: lossGeneration) : nil }'],
  'native-retry': ['DriverProtocol.swift',
    '                if request.inputAdmitted || failure.disposition["retry"] == nil {\n                    failure.disposition["retry"] = request.inputAdmitted ? "read-first" : "safe"\n                }',
    '                failure.disposition["retry"] = request.inputAdmitted ? "read-first" : "safe"'],
  'keyboard-retry': ['DriverKeyboard.swift', 'delivery == "not-sent" && refusalOrigin?.disposition["retry"] as? String != "read-first"',
    'delivery == "not-sent"'],
};

function slice(source, first, last) {
  assert.equal(source.split(first).length, 2, first);
  assert.equal(source.split(last).length, 2, last);
  const began = source.indexOf(first), end = source.indexOf(last);
  assert.ok(began < end, last);
  return source.slice(began, end);
}

test('native person reproof preserves D67 and the request read-first decision',
  { skip: process.platform !== 'darwin', timeout: 180000 }, async t => {
    const directory = await mkdtemp(join(await realpath(tmpdir()), 'sleight-ggate-review4-'));
    t.after(() => removeTemp(directory));
    const compareBase = process.env.GGATE_REVIEW4_BASE === '1';
    const mutant = process.env.GGATE_REVIEW4_MUTANT;
    assert.ok(!mutant || Object.hasOwn(mutants, mutant));
    assert.ok(!compareBase || !mutant);
    const read = async relative => compareBase
      ? execFileSync('/usr/bin/git', ['show', `${base}:${driver}${relative}`], { timeout: 10000, killSignal: 'SIGKILL', cwd: repo, encoding: 'utf8' })
      : readFile(new URL(relative, builder), 'utf8');
    const native = async name => {
      const source = await read(`native/${name}`);
      if (!mutant || mutants[mutant][0] !== name) return source;
      const [, anchor, replacement] = mutants[mutant];
      assert.equal(source.split(anchor).length, 2, 'one mutation anchor');
      return source.replace(anchor, replacement);
    };
    const [gate, witness, person, pause, protocol, keyboard, values, sites, tree, harness] = await Promise.all([
      native('DriverGate.swift'), native('DriverInputWitness.swift'), native('DriverPerson.swift'), native('DriverPauseFacts.swift'),
      native('DriverProtocol.swift'), native('DriverKeyboard.swift'), native('DriverValues.swift'), native('DriverRefusalSites.swift'),
      native('DriverTree.swift'),
      readFile(new URL('./fixtures/ggate-review4.swift', import.meta.url), 'utf8'),
    ]);
    const witnessCore = slice(witness, 'import AppKit\n', '// One dedicated run loop');
    const rebuild = slice(witness, '    func rebuildIfDown() {', '    static func listening()');
    const reconcile = slice(person, '        if let history = requestHistory {', '        // (d) strict mode:');
    const denial = slice(person, '    static func historyRefusal(', '    func admitWitness()').replace('    static func historyRefusal', 'func fixtureNativeDenial');
    const envelope = slice(protocol, '    func replyEnvelope(', '    func reply(_ request: DriverRequest');
    const keyboardFault = slice(keyboard, 'struct DriverKeyboardFault: Error {', 'struct DriverTextSnapshot {');
    const secureRole = /^func driverRoleIsSecure\([\s\S]*?^\}/m.exec(tree)?.[0];
    assert.ok(secureRole, 'production secure-role classifier');
    const codes = Object.entries(DRIVER_CODES).map(([code, row]) => `"${code}": ("${row.next}", ${row.unhealthy})`).join(',');
    const replay = compareBase ? harness.replace('includeParentTap(parent.gateCheckpoint)', 'includeParentTap(parent.gateCheckpoint, at: time)') : harness;
    const source = `#sourceLocation(file: "DriverGate.swift", line: 1)\n${gate}\n#sourceLocation()\n` +
      `${replay}\n${values}\n${sites}\n${witnessCore}\nextension DriverInputWitness {\n${rebuild}\n}\n` +
      // Use the inert request's property name. The input tripwire reserves
      // .method for NSWorkspace's Objective-C method lookup until link checks.
      `${secureRole}\n${pause.replaceAll('request.method', 'request.operation')}\n${denial}\n${keyboardFault}\n` +
      `struct DriverRuntime { let nonce = "fixture"\n${envelope.replaceAll('request.method', 'request.operation')}\n}\n` +
      `let driverErrorCodes: [String: (next: String, unhealthy: Bool)] = [${codes}]\n` +
      `func reconcileWatch(_ requestHistory: DriverGatePersonHistory?, previous: DriverPersonSample, current: DriverPersonSample, now: Double) {
        struct Providers { let now: () -> Double }
        let providers = Providers(now: { now }), pid = 42, global = false
        ${reconcile}
      }\n`;
    let validate = validateMacDriverCompilerArguments;
    if (compareBase) {
      const root = "const sourceRoot = fileURLToPath(new URL('./native/', import.meta.url));";
      let staged = await read('build.mjs');
      assert.equal(staged.split(root).length, 2, 'base source root');
      staged = staged.replace(root, `const sourceRoot = ${JSON.stringify(directory)};`)
        .replace(/from '(\.[^']+)'/g, (_, path) => `from '${new URL(path, builder).href}'`)
        .replaceAll('import.meta.url', JSON.stringify(builder.href));
      await writeFile(join(directory, 'DriverGate.swift'), gate, { flag: 'wx', mode: 0o600 });
      const stagedBuilder = join(directory, 'build.mjs');
      await writeFile(stagedBuilder, staged, { flag: 'wx', mode: 0o600 });
      ({ validateMacDriverCompilerArguments: validate } = await import(pathToFileURL(stagedBuilder)));
    }
    const input = join(directory, 'review4.swift'), binary = join(directory, 'review4');
    await writeFile(input, source, { flag: 'wx', mode: 0o600 });
    const args = ['-D', 'SLEIGHT_DRIVER_FIXTURES', '-D', 'SLEIGHT_DRIVER_GATE_MINIMAL', '-parse-as-library', '-module-cache-path', join(directory, 'modules'), input, '-o', binary];
    validate(args, { fixture: true });
    const compiled = spawnSync('/usr/bin/xcrun', ['swiftc', ...args], { encoding: 'utf8', timeout: 150000, killSignal: 'SIGKILL' });
    assert.ifError(compiled.error);
    assert.equal(compiled.status, 0, compiled.stderr);
    const result = spawnSync(binary, [], { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 5000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const observed = JSON.parse(result.stdout);
    for (const [name, outcomes] of Object.entries(expected)) {
      if (!mutant || mutant === name) await t.test(name, () => assert.deepEqual(observed[name], outcomes));
    }
  });
