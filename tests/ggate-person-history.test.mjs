import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateMacDriverCompilerArguments } from '../plugins/sleight/lib/mac-driver/build.mjs';

const builder = new URL('../plugins/sleight/lib/mac-driver/build.mjs', import.meta.url);
const gate = new URL('../plugins/sleight/lib/mac-driver/native/DriverGate.swift', import.meta.url);
const mutations = {
  'keyboard-takeover': ['evidence != .uncertain && at.isFinite', 'evidence == .pointer && at.isFinite'],
  'forget-pause': ['            resumptions.append(Resumption(through: quiet.through, readID: readID))', '            observations.removeAll()'],
  'ignore-key-release': ['                if current != prior { observeLocked(.keyboard, at: at) }',
    '                if type != 11 && current != prior { observeLocked(.keyboard, at: at) }'],
  'accept-stale-quiet': ['outstandingQuiet === quiet, quiet.through == observations.count,', ''],
  'ignore-tap-loss': ['guard let sample, sample.lossGeneration == before.lossGeneration,',
    'let sample = sample ?? before\n            guard sample.lossGeneration == before.lossGeneration,'],
  'skip-rebuilt-tap': ['guard let sample, sample.lossGeneration == before.lossGeneration,', 'guard let sample,'],
  'tap-high-water': ['if pendingTapSequences.remove(cursor) == nil, let kind = event.kind { observeLocked(kind, at: event.at) }',
    'if cursor >= (pendingTapSequences.max() ?? 0), pendingTapSequences.remove(cursor) == nil, let kind = event.kind { observeLocked(kind, at: event.at) }'],
  'ignore-parent-tap': ['if tap == nil || parent.sequence < tap!.sequence { tap = parent }', ''],
  'ignore-tap-gap': ['guard event.sequence - 1 == cursor, event.sequence <= sample.sequence else {', 'guard event.sequence <= sample.sequence else {'],
  'ignore-pointer-gap': ['return seal(person, pending == .pointerPause && !hasGap,', 'return seal(person, pending == .pointerPause,'],
  'resume-before-tap': ['guard pending == .pointerPause, pendingTapSequences.isEmpty,', 'guard pending == .pointerPause,'],
};

test('request history resumes pointer and keyboard input after quiet and latches lost evidence',
  { skip: process.platform !== 'darwin', timeout: 180000 }, async t => {
    const directory = await mkdtemp(join(await realpath(tmpdir()), 'sleight-ggate-person-'));
    t.after(() => removeTemp(directory));
    let gateSource = await readFile(gate, 'utf8');
    let validate = validateMacDriverCompilerArguments;
    const mutant = process.env.GGATE_PERSON_MUTANT;
    if (mutant) {
      const [anchor, replacement] = mutations[mutant];
      assert.equal(gateSource.split(anchor).length, 2, 'one history mutation anchor');
      gateSource = gateSource.replace(anchor, replacement);
      let stage = await readFile(builder, 'utf8');
      const root = "const sourceRoot = fileURLToPath(new URL('./native/', import.meta.url));";
      const pin = /const reviewedGateHash = '[a-f0-9]{64}';/g;
      assert.equal(stage.split(root).length, 2);
      assert.equal([...stage.matchAll(pin)].length, 1);
      stage = stage.replace(root, `const sourceRoot = ${JSON.stringify(directory)};`)
        .replace(pin, `const reviewedGateHash = '${createHash('sha256').update(gateSource).digest('hex')}';`)
        .replace(/from '(\.[^']+)'/g, (_, path) => `from '${new URL(path, builder).href}'`)
        .replaceAll('import.meta.url', JSON.stringify(builder.href));
      const stagedBuilder = join(directory, 'build.mjs');
      await writeFile(join(directory, 'DriverGate.swift'), gateSource, { flag: 'wx', mode: 0o600 });
      await writeFile(stagedBuilder, stage, { flag: 'wx', mode: 0o600 });
      ({ validateMacDriverCompilerArguments: validate } = await import(pathToFileURL(stagedBuilder)));
    }
    const harness = await readFile(new URL('./fixtures/ggate-person-history.swift', import.meta.url), 'utf8');
    const witness = await readFile(new URL('DriverInputWitness.swift', gate), 'utf8');
    const core = witness.slice(0, witness.indexOf('// One dedicated run loop'));
    const rebuild = witness.slice(witness.indexOf('    func rebuildIfDown() {'), witness.indexOf('    static func listening()'));
    assert.ok(core.includes('func proof()') && rebuild.includes('func rebuildIfDown()'));
    const input = join(directory, 'history.swift'), binary = join(directory, 'history');
    await writeFile(input, `#sourceLocation(file: "DriverGate.swift", line: 1)\n${gateSource}\n#sourceLocation()\n` +
      `${core}\nextension DriverInputWitness {\n${rebuild}\n}\n${harness}`,
      { flag: 'wx', mode: 0o600 });
    const args = ['-D', 'SLEIGHT_DRIVER_FIXTURES', '-D', 'SLEIGHT_DRIVER_GATE_MINIMAL', '-parse-as-library', '-module-cache-path', join(directory, 'modules'), input, '-o', binary];
    validate(args, { fixture: true });
    const compiled = spawnSync('/usr/bin/xcrun', ['swiftc', ...args], { encoding: 'utf8', timeout: 150000, killSignal: 'SIGKILL' });
    assert.ifError(compiled.error);
    assert.equal(compiled.status, 0, compiled.stderr);
    const result = spawnSync(binary, [], { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 5000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /gate person history passed/);
  });
