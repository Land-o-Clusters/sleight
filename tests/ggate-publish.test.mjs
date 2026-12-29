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

const mutants = {
  'late-person': ['completion.seal(variants, stopped: stopped, person: person || witnessed,',
    'completion.seal(variants, stopped: stopped, person: witnessed,'],
  'lose-pre-ticket-history': ['let history = inputBound ? request.gatePersonHistory : nil',
    'let history = request.inputTicketIssued || attempted ? request.gatePersonHistory : nil'],
  'override-person-read': ['let witnessed = (inputBound || request.isGateOpenEnvelope) && driverBoolean(receiptEvidence["personTookOver"]) == true',
    'let witnessed = driverBoolean(receiptEvidence["personTookOver"]) == true'],
  'override-unknown-delivery': ['let unknown = error?.disposition["delivery"] as? String == "unknown" || result?["delivery"] as? String == "unknown"',
    'let unknown = false'],
  'override-pointer-pause': ['history.withPublishEvidence(reportedPointerPause: reportedPointerPause)',
    'history.withPublishEvidence(reportedPointerPause: false)'],
  'lose-restrictions': ['for key in ["clipboardChanged", "personTookOver", "requiresRead"] where driverBoolean(receiptEvidence[key]) == true {',
    'for key in ["personTookOver", "requiresRead"] where driverBoolean(receiptEvidence[key]) == true {'],
  'lose-partial-text': ['for key in ["charactersPosted", "charactersDelivered"] {',
    'for key in [String]() {'],
  'second-winner': ['guard !done else { return nil }', '_ = done'],
  'wrong-request': ['guard request == self.request else { return nil }', '_ = request'],
  'lose-stop-evidence': ['case (true, true): value = lossOnly ? prepared.stopped : prepared.stoppedWithPerson',
    'case (true, true): value = prepared.stopped'],
  'output-limit-delivery': ['if request.inputTicketPosted() {\n                fault.disposition = ["delivery": "sent-unverified", "retry": "read-first", "requiresRead": true]',
    'if false {\n                fault.disposition = ["delivery": "sent-unverified", "retry": "read-first", "requiresRead": true]'],
  'expiry-before-wire': ['                    let variants = completion.expired ? expired ?? prepared : prepared',
    '                    let variants = prepared'],
  'selection-went-unrecorded': ['            if request.windowSelectionWasAttempted {', '            if false {'],
  'drop-open-delivery': ['request.inputAdmitted || request.isAction || request.isGateOpenEnvelope, failure.disposition["delivery"] == nil',
    'request.inputAdmitted || request.isAction, failure.disposition["delivery"] == nil'],
  'lose-open-writer-person': ['person: witnessed || openPerson)', 'person: witnessed)'],
  'lose-open-writer-stop': ['(openPublication.map { stopped || $0.stopRevision != revision } ?? false)', 'false'],
  'admission-implies-send': ['request.inputAdmitted, firstPostRefused, failure.code == "PERSON_TOOK_OVER",',
    'request.inputAdmitted, false, failure.code == "PERSON_TOOK_OVER",'],
};

function extract(source, first, last) {
  assert.equal(source.split(first).length, 2, first);
  assert.equal(source.split(last).length, 2, last);
  const start = source.indexOf(first), end = source.indexOf(last);
  assert.ok(start < end);
  return source.slice(start, end);
}

const variants = process.env.GGATE_PUBLISH_OPEN_VERIFY === '1'
  ? [null, 'open-base', 'drop-open-delivery', 'lose-open-writer-person', 'lose-open-writer-stop']
  : [process.env.GGATE_PUBLISH_MUTANT];
for (const variant of variants) test(variant ?? 'publication seals one final disposition with late person and Stop evidence', {
  skip: process.platform !== 'darwin', timeout: 180000,
}, async t => {
  const native = new URL('../plugins/sleight/lib/mac-driver/native/', import.meta.url);
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'sleight-ggate-publish-'));
  t.after(() => removeTemp(directory));
  const [gate, stop, values, sites, protocol, fixture] = await Promise.all([
    ...['DriverGate.swift', 'DriverStop.swift', 'DriverValues.swift', 'DriverRefusalSites.swift', 'DriverProtocol.swift']
      .map(name => readFile(new URL(name, native), 'utf8')),
    readFile(new URL('./fixtures/ggate-publish.swift', import.meta.url), 'utf8'),
  ]);
  const mutant = variant === 'open-base' ? undefined : variant;
  const base = process.env.GGATE_PUBLISH_D105_BASE === '1' ? 'be4149586f7cd1fd4eb273bb6d5fdb4eb4755058' :
    variant === 'open-base' || process.env.GGATE_PUBLISH_OPEN_BASE === '1' ? '9c4ff414742d0d3b95b92ce911ca6cffc298b804' : undefined;
  let runtime = base ? execFileSync('/usr/bin/git', ['show',
    `${base}:plugins/sleight/lib/mac-driver/native/DriverProtocol.swift`],
  { timeout: 10000, killSignal: 'SIGKILL', cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8' }) : protocol;
  if (mutant) {
    assert.ok(Object.hasOwn(mutants, mutant));
    const [anchor, replacement] = mutants[mutant];
    assert.equal(runtime.split(anchor).length, 2, 'one publication mutation anchor');
    runtime = runtime.replace(anchor, replacement);
  }
  let writer = extract(runtime, '    func replyEnvelope(', '    func serve()');
  if (base) writer = writer.replace('withPublishEvidence(reportedPointerPause: reportedPointerPause) { person in',
    'withPublishEvidence(reportedPointerPause: reportedPointerPause) { person, _ in');
  const completion = extract(runtime, 'private struct DriverReplyFrame {', '// The watchdog can reply while');
  const codes = Object.entries(DRIVER_CODES).map(([code, row]) => `"${code}": ("${row.next}", ${row.unhealthy})`).join(',');
  const source = `#sourceLocation(file: "DriverGate.swift", line: 1)\n${gate}\n#sourceLocation()\n` +
    `${fixture}\n${values}\n${sites}\n${stop}\n${completion}\n` +
    `struct DriverRuntime { let nonce = "fixture", userStop = DriverUserStop(), output = NSLock()\n` +
    `${writer.replaceAll('request.method', 'request.operation')}\n}\n` +
    `let driverErrorCodes: [String: (next: String, unhealthy: Bool)] = [${codes}]`;
  const input = join(directory, 'publish.swift'), binary = join(directory, 'publish');
  await writeFile(input, source, { flag: 'wx', mode: 0o600 });
  const args = ['-D', 'SLEIGHT_DRIVER_FIXTURES', '-D', 'SLEIGHT_DRIVER_GATE_MINIMAL', '-parse-as-library', '-module-cache-path', join(directory, 'modules'), input, '-o', binary];
  validateMacDriverCompilerArguments(args, { fixture: true });
  const compiled = spawnSync('/usr/bin/xcrun', ['swiftc', ...args], { encoding: 'utf8', timeout: 150000, killSignal: 'SIGKILL' });
  assert.ifError(compiled.error);
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = spawnSync(binary, [], { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 8000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const frames = run.stdout.trim().split('\n').map(line => JSON.parse(line));
  const summary = frames.pop();
  assert.equal(frames.length, 22, 'the watchdog cannot issue a second reply');
  assert.equal(summary.loser, true);
  assert.equal(summary.boundedWatchdog, true);
  assert.deepEqual(summary.handoff, [true, true, true], 'the prepared disposition belongs to one request and can be spent once');
  assert.deepEqual(frames.map(frame => frame.error ?? frame.result), summary.events, 'action events use the exact wire disposition');
  const last = frames.splice(-4);
  if (!base) assert.deepEqual(last.map(({ error }) =>
    [error?.code, error?.personTookOver, error?.delivery, error?.retry, error?.charactersDelivered]), [
    ['PERSON_TOOK_OVER', false, 'sent-unverified', 'read-first', 3],
    ['PERSON_TOOK_OVER', true, 'sent-unverified', 'read-first', 3],
    ['USER_STOPPED', undefined, 'sent-unverified', 'read-first', 3],
    ['PERSON_TOOK_OVER', false, 'sent-unverified', 'read-first', undefined],
  ], 'F9 loss alone keeps the refusal without alleging touch, F5 late Escape wins');
  const d113 = frames.splice(-5);
  const pending = frames.splice(-3);
  if (process.env.GGATE_PUBLISH_D105_BASE !== '1') {
    assert.equal(summary.openDisposition, 'not-sent', 'the read-only open rejection has a wire disposition');
    assert.equal(summary.openPersonSamples, 1, 'the writer samples open person evidence before sealing');
    assert.deepEqual(pending.map(({ error }) => [error?.code, error?.delivery, error?.retry, error?.personTookOver]), [
      ['PERSON_TOOK_OVER', 'not-sent', 'read-first', true],
      ['PERSON_TOOK_OVER', 'not-sent', 'read-first', true],
      ['USER_STOPPED', 'not-sent', 'safe', undefined],
    ], 'late person or Stop evidence cannot publish a clear open census');
  }
  const paused = frames.pop();
  assert.equal(paused.ok, true, 'the existing pointer-only pause keeps its read-first refusal');
  assert.deepEqual(paused.result, { personPaused: true, delivery: 'not-sent', retry: 'read-first' });
  const personState = frames.pop();
  assert.equal(personState.ok, true, 'observing the person remains a successful read');
  assert.deepEqual(personState.result, { personTookOver: true, token: 'read-evidence' });
  assert.deepEqual(frames.map(({ error }) => [error.code, error.delivery, error.retry, error.requiresRead, error.personTookOver]), [
    ['PERSON_TOOK_OVER', 'sent-unverified', 'read-first', true, true],
    ['USER_STOPPED', 'sent-unverified', 'read-first', true, true],
    ['OUTPUT_LIMIT', 'sent-unverified', 'read-first', true, undefined],
    ['DEADLINE_EXCEEDED', 'sent-unverified', 'read-first', true, undefined],
    ['DEADLINE_EXCEEDED', 'sent-unverified', 'read-first', true, undefined],
    ['DEADLINE_EXCEEDED', 'not-sent', 'safe', undefined, undefined],
    ['USER_STOPPED', 'not-sent', 'safe', undefined, true],
    ['PERSON_TOOK_OVER', 'unknown', 'read-first', true, true],
  ]);
  for (const i of [0, 2, 3]) {
    assert.equal(frames[i].error.clipboardChanged, true, 'the writer retains the confirmed clipboard restriction');
    assert.equal(frames[i].error.charactersPosted, 2, 'the writer preserves posted progress');
    assert.equal(frames[i].error.charactersDelivered, 1, 'the writer preserves delivered progress');
  }
  assert.deepEqual(d113.map(({ error }) => [error?.code, error?.next, error?.delivery, error?.retry, error?.personTookOver]), [
    ['SCREEN_LOCKED', 'ask-user', 'unknown', 'read-first', undefined],
    ['SECURE_INPUT_ACTIVE', 'stop-tell-user', 'unknown', 'read-first', undefined],
    ['PERSON_TOOK_OVER', 'read-again', 'not-sent', 'safe', true],
    ['PERSON_TOOK_OVER', 'read-again', 'sent-unverified', 'read-first', true],
    ['PERSON_TOOK_OVER', 'read-again', 'unknown', 'read-first', true],
  ], 'D113 preserves pointer-only desktop refusals and retains any earlier possible send');
});
