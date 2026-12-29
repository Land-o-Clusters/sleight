import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLiveStage } from '../bench/hand/stage-live.mjs';
import { stageVerdict } from '../bench/hand/stage-cost.mjs';
import { readStagePartial, validateStageResume, writeStagePartial } from '../bench/hand/stage-progress.mjs';
import { machine, identity, stops, collect, brokenModule, assertBehaviorLoad, liveFake } from './fixtures/stage-resume.mjs';

async function assertLiveLoad(t, runner = runLiveStage) {
  const full = liveFake(t), expected = await full.run(runner);
  const first = liveFake(t, { stop: stops[0][1] }); await assert.rejects(first.run(runner), /offline stop/);
  const saved = readStagePartial(first.out), next = liveFake(t);
  writeStagePartial(next.out, saved);
  const actual = await next.run(runner, { resume: true });
  assert.equal(expected.runs[0].loadAverageMax, 14);
  assert.equal(actual.runs[0].loadAverageMax, 14);
  assert.equal(actual.runs[1].loadAverageMax, 2);
  assert.deepEqual(next.collectorOptions.identity, identity);
  assert.deepEqual(next.collectorOptions.resumeEvidence, saved);
  assert.equal(stageVerdict(actual).runs[0].quiet, false);
  assert.equal(next.events.filter(event => event === 'lock').length, 1);
  assert.ok(next.events.indexOf('hold') < next.events.indexOf('lock'));
  assert.ok(next.events.indexOf('lock') < next.events.indexOf('priority'));
  assert.ok(next.events.indexOf('priority') < next.events.indexOf('collect'));
  assert.ok(next.events.indexOf('recording') < next.events.indexOf('collect'));
}
test('CHV2Q runLiveStage resumes with the real load closures and identity wiring', t => assertLiveLoad(t));

test('CHV2Q load and behavior assertions reject broken wiring', async t => {
  const broken = await brokenModule(t, source => source.replace('observeQualification: loadTracker.observe,',
    'observeQualification: () => ({ loadAverageMax: 0, puddleWindowHeld: false }),'));
  await assert.rejects(assertLiveLoad(t, broken.runLiveStage), { name: 'AssertionError' });
  const lost = await brokenModule(t, source => source.replace('activeBehavior = true;', 'activeBehavior = false;'));
  await assert.rejects(assertBehaviorLoad(lost.collectStageEvidence), { name: 'AssertionError' });
});

const liveChanges = [
  ['source', { commit: 'c'.repeat(40) }, /source commit changed/, 'build'],
  ['pack', { character: { sha256: 'c'.repeat(64) } }, /pack digest changed/, 'build'],
  ['hardware', { machineId: 'other-machine' }, /machine changed/, 'build'],
  ['display', { machine: { maximumHz: 60 } }, /display rate changed/, 'collect'],
  ['OS', { machine: { macOS: 'other-OS' } }, /display rate changed/, 'collect'],
];
async function assertLiveIdentity(t, runner = runLiveStage, selected = liveChanges) {
  const first = liveFake(t, { stop: stops[0][1] }); await assert.rejects(first.run(runner), /offline stop/);
  const saved = readStagePartial(first.out);
  for (const [label, changed, refusal, before] of selected) {
    const next = liveFake(t, { changed }); writeStagePartial(next.out, saved);
    const bytes = readFileSync(join(next.out, 'stage-cost.partial.json'), 'utf8');
    await assert.rejects(next.run(runner, { resume: true }), refusal, label);
    assert.ok(!next.events.includes(before), label);
    assert.equal(readFileSync(join(next.out, 'stage-cost.partial.json'), 'utf8'), bytes);
    assert.equal(next.events.filter(event => event === 'unlock').length, 1);
  }
  const dirty = liveFake(t, { dirty: true }); writeStagePartial(dirty.out, saved);
  await assert.rejects(dirty.run(runner, { resume: true }), /clean committed/);
  assert.ok(!dirty.events.includes('build'));
}
test('CHV2Q runLiveStage refuses changed live identities and dirty source before collection', t => assertLiveIdentity(t));
test('CHV2Q live identity assertion rejects a variant forwarding the stored identity', async t => {
  const broken = await brokenModule(t, source => source
    .replace(/if \(resumeEvidence && resumeEvidence.collection.identity.sourceCommit !== sourceCommit\)/, 'if (false)')
    .replace(/if \(resumeEvidence && JSON.stringify\(resumeEvidence.collection.identity.character\) !== JSON.stringify\(character.identity\)\)/, 'if (false)')
    .replace(/if \(resumeEvidence && resumeEvidence.collection.identity.machine.machineId !== machineId\)/, 'if (false)')
    .replace('if (resumeEvidence) validateStageResume(resumeEvidence, { identity, sizes, targetStress: opts.targetStress === true, controlLayout: STAGE_CONTROL_LAYOUT });', '')
    .replace('}, { sizes, identity,', '}, { sizes, identity: resumeEvidence?.collection.identity ?? identity,'));
  for (const change of liveChanges) await assert.rejects(assertLiveIdentity(t, broken.runLiveStage, [change]), { name: 'AssertionError' });
});
