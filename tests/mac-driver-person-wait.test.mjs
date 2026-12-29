import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('GPAUSE1 wait retains the release reserve, 20 ms checkpoints and 250 ms indicator delay', () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverPerson.swift', import.meta.url), 'utf8');
  assert.match(source, /max\(0, remaining\(\) - 0\.05\)/);
  assert.match(source, /at - began >= 0\.250/);
  assert.match(source, /providers.wait\(min\(0\.020/);
  const resume = source.slice(source.indexOf('let quiet = watch.proveGateQuiet()'), source.indexOf('try request.inputRelease?.resumePerson()'));
  // strip2 F4: the clipboard baseline is rebased after a pause; the person's copy never refuses.
  assert.match(resume, /try request.rebaseClipboardAfterPause\(\)/);
  assert.doesNotMatch(resume, /checkClipboardStep/);
  assert.match(resume, /history.resume\(quiet\)/);
  assert.doesNotMatch(resume, /readTree\(|facts.changed\(|checkParentAdmission\(/);
  assert.doesNotMatch(source, /throw changed|person-changed|first && !request.inputAdmitted/);
});
