import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloudCheckout, diagram, line, script, syncFrames, targets, withCapture } from './cloud-record.mjs';
import { stageWire } from './stage-live.mjs';
import { builtinFrame, instrumentRig, rigPack, verifyRig } from './cloud-rig.mjs';
import { readConsentHostSource } from '../consent-host-source.mjs';
import { stageCostSource } from './stage-live.mjs';
import { readHandConfig } from '../../plugins/sleight/lib/hand/settings.mjs';

const layout = { pid: 17, display: [0,0,1280,800], windows: [[0,24,1280,756],[30,360,590,390],[670,400,570,350]]
  .map((bounds,i) => ({ bounds, id: i+1, title: 'secret' })) };
const points = targets(layout);
test('rig wire preserves the package id and sheet and carries no stage strips', () => {
  const frame = JSON.parse(stageWire().character(builtinFrame('mabel')));
  assert.equal(frame.id, 'mabel');
  assert.match(frame.sheet, /\/plugins\/sleight\/characters\/mabel\/sheet\.webp$/);
  assert.ok(!('stage' in frame));
  assert.throws(() => builtinFrame('../mabel'));
});
test('the temporary bank supplies the committed manifest and the native probes only observe', t => {
  const bank = realpathSync(mkdtempSync(join(tmpdir(), 'cloud-rig-')));
  t.after(() => rmSync(bank, { recursive: true, force: true }));
  const { identity, frame } = rigPack('mabel', bank);
  assert.equal(frame.sheet, join(bank, 'characters/mabel/sheet.webp'));
  assert.deepEqual(readFileSync(join(bank, 'characters/rigs/pins.json')),
    readFileSync(new URL('../../plugins/sleight/characters/rigs/pins.json', import.meta.url)));
  const source = stageCostSource(readConsentHostSource());
  const bench = instrumentRig(source, identity);
  assert.ok(bench.includes('result.character?.frame.rig?.digest'));
  assert.ok(!bench.includes(identity.sha256));
  assert.ok(bench.includes('Thread.isMainThread, let frames'));
  assert.ok(bench.includes('layer.contents != nil'));
  assert.throws(() => instrumentRig(source.replace('(live.rig, live.rigWarning)', 'unused'), identity));
  assert.throws(() => instrumentRig(source.replace('frames ?? [], cellTimes', 'unused'), identity));
  assert.throws(() => instrumentRig(source, { ...identity, id: '"bad' }));
});
test('all three loads must take the pinned rig path and install real layer contents', () => {
  const character = { id: 'mabel', sha256: 'd'.repeat(64) }, sequences = [0, 7, 10];
  const loads = sequences.map(seq => ({ seq, rigLoaded: 'mabel', pin: character.sha256, hadStage: false }));
  const draws = sequences.map(seq => ({ seq, rigDrawn: 'mabel', cells: 2 }));
  const check = patch => verifyRig({ character, rigProof: { sequences, loads, draws, ...patch } });
  check({});
  assert.throws(() => check({ loads: [] }), /SpriteCharacter.load/);
  for (const fault of [{ seq: 2 }, { pin: 'bad' }, { hadStage: true }, { rigLoaded: 'other' }])
    assert.throws(() => check({ loads: [{ ...loads[0], ...fault }, ...loads.slice(1)] }), /SpriteCharacter.load/);
  assert.throws(() => check({ draws: draws.slice(1) }), /layer/);
  assert.throws(() => check({ draws: draws.map(d => ({ ...d, cells: 0 })) }), /layer/);
});
test('scene covers two pointer encounters, the takeover, eight quiet seconds and both size changes', () => {
  const cues = script.map(s => s[0]);
  assert.equal(cues.filter(x => x === 'approach').length, 2);
  assert.equal(cues.at(-1), 'handback');
  assert.deepEqual(cues.slice(cues.indexOf('scroll'), cues.indexOf('open_file')+1), ['scroll','done','open_file']);
  assert.deepEqual(cues.slice(cues.indexOf('takeover'), cues.indexOf('takeover')+2), ['takeover','quiet']);
  assert.ok(script.find(s => s[0] === 'quiet')[2] >= 8000);
  assert.ok(cues.indexOf('resize') > 0 && cues.indexOf('restore') > cues.indexOf('resize'));
});
test('production wire frames, editor transition and setValue adaptation', () => {
  const wire = stageWire();
  const cues = ['aim','click','scroll','open_file','type','setValue','thinking','waiting','error','done','handback'];
  const frames = cues.map(cue => JSON.parse(line(wire, cue, points[cue === 'open_file' ? 2 : 0])));
  assert.deepEqual(frames.map(f => f.kind ?? f.state), ['click','click','scroll','thinking','type','type','thinking','waiting','error','done','handback']);
  assert.equal(frames[0].hand, 'aim');
  assert.equal(frames[3].windowId, 2);
  assert.ok(frames.every(f => !('windowRect' in f) && f.at.length === 2));
  assert.deepEqual(frames[2].rect, points[0].rect);
  assert.ok(frames.every((f,i) => f.seq === i && f.nonce === wire.nonce && !('value' in f)));
  assert.ok(cues.every(c => script.some(s => s[0] === c)));
});
test('setValue adds only a constant detail to an otherwise identical type cue', () => {
  const target = { ...points[3], value: 'PRIVATE', text: 'PRIVATE', detail: 'PRIVATE' };
  const cue = name => JSON.parse(line(stageWire('a'.repeat(64)), name, target));
  const type = cue('type');
  assert.equal(type.kind, 'type');
  assert.ok(!('detail' in type));
  assert.doesNotMatch(JSON.stringify(type), /PRIVATE/);
  assert.deepEqual(cue('setValue'), { ...type, detail: 'setValue' });
});
test('diagram contains geometry and fixed labels only', () => {
  const svg = diagram(layout, points, [{ moved: true, pointer: [64,80], title: 'secret' }]);
  assert.doesNotMatch(svg, /secret|<title/);
  for (const label of ['Browser','Terminal','Editor','T4','Pointer 1']) assert.ok(svg.includes(label));
  assert.ok(points.every(({at:[x,y],windowRect:[a,b,w,h]}) => x>a && y>b && x<a+w && y<b+h));
});
test('returning to the same seat combines pointer labels', () => {
  const svg = diagram(layout, points, [1,2].map(() => ({ moved:true, pointer:[70,90] })));
  assert.match(svg, /Pointer 1, 2/);
  assert.equal(svg.match(/>Pointer /g).length, 1);
});
test('presentation timestamps join to the latest preceding host sample, including holds', () => {
  const frames = [40,45,50,920].map((hostMs,i) => ({ frame:i+1,hostMs,ptsMs:hostMs-40 }));
  assert.deepEqual(syncFrames(frames,[{hostMs:37},{hostMs:50}]).map(f => f.observation), [0,0,1,1]);
  assert.throws(() => syncFrames(frames, [{hostMs:41}]), /missing/);
});
for (const fault of ['none','record','visible','hidden']) test('capture readback and cleanup, fault ' + fault, async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'cloud-settings-')));
  t.after(() => rmSync(dir,{recursive:true}));
  const path = join(dir,'hand.json'), calls = [];
  const run = withCapture(path, async ({capture}) => {
    calls.push(capture);
    return {capture, sharingVerified: capture !== fault};
  }, async () => {
    assert.equal(readHandConfig(path).capture,'visible');
    if (fault === 'record') throw Error('record failed');
    return {};
  });
  if (fault === 'none') assert.equal((await run).hidden.capture,'hidden');
  else await assert.rejects(run, new RegExp(fault));
  assert.deepEqual(calls, ['visible','hidden']);
  assert.equal(readHandConfig(path).capture,'hidden');
});
test('one inclusion-only stream bound to an executable, PID and three fixture identities', () => {
  const swift = readFileSync(new URL('./cloud-movie.swift', import.meta.url),'utf8');
  assert.equal(swift.match(/SCContentFilter\(/g)?.length,1);
  assert.match(swift,/proc_pidpath\(pid/);
  assert.match(swift,/fixtures.count == 3, fixtures.allSatisfy.*processID == pid/);
  assert.match(swift,/including: \[app\], exceptingWindows: \[\]/);
  assert.match(swift,/"includedFixtures": ids.sorted\(\)/);
  assert.match(swift,/showsCursor = false; config.capturesAudio = false/);
});
test('playback can start while ScreenCaptureKit is idle', () => {
  const source = readFileSync(new URL('./cloud-record.mjs',import.meta.url),'utf8');
  const startup = source.slice(source.indexOf('const stream = await movie.wait'), source.indexOf('for (const [cue, i, ms] of script)'));
  assert.match(startup, /movie.wait\(r => r.ready\)/);
  assert.doesNotMatch(startup, /r\.frame/);
});
test('the MP4 holds the last sample for at least one refresh even if its PTS leads stop', () => {
  const source = readFileSync(new URL('./cloud-movie.swift', import.meta.url),'utf8');
  assert.match(source, /lastPTS = relative/);
  assert.match(source, /CMTimeAdd\(movie.lastPTS, CMTime\(value: 1, timescale: 60\)\)/);
  assert.match(source, /endSession\(atSourceTime: CMTimeMaximum\(stopped, minimum\)\)/);
});
test('recording branches select macOS and retain the no-op install', t => {
  const launch = readFileSync(new URL('./cloud-launch.zsh', import.meta.url), 'utf8');
  // Run only the two file-generation commands, without cloning, sending or pushing.
  const writer = launch.match(/^  mkdir -p \.cursor\n  print -r -- '[^'\n]+' > \.cursor\/environment\.json$/m);
  assert.ok(writer);
  const cwd = mkdtempSync(join(tmpdir(), 'cloud-environment-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  execFileSync('zsh', ['-fe', '-c', writer[0]], { cwd, timeout: 5000, killSignal: 'SIGKILL' });
  const config = JSON.parse(readFileSync(join(cwd, '.cursor', 'environment.json'), 'utf8'));
  assert.equal(config.install, 'true');
  assert.equal(config.platform, 'macos');
});
test('one clean private send, collection through CLI, cloud-only push', () => {
  const home = join(tmpdir(), 'account'), repo = join(home, 'agent/repos/sleight-dev');
  assert.ok(cloudCheckout(repo, home, home));
  assert.ok(!cloudCheckout(repo, home, home + '-other'));
  assert.ok(!cloudCheckout(repo + '-other', home, home));
  assert.ok(!cloudCheckout(join(repo, 'nested'), home, home));
  const launch = readFileSync(new URL('./cloud-launch.zsh',import.meta.url),'utf8');
  const run = readFileSync(new URL('./cloud-run.zsh',import.meta.url),'utf8');
  assert.equal(launch.match(/cloud send /g)?.length,1);
  assert.ok(launch.indexOf('dirty clone') < launch.indexOf('cloud send '));
  assert.match(launch,/cloud get /); assert.match(launch,/cloud transcript --stdout/);
  assert.match(run,/\^cloud\//); assert.match(run,/git push origin "HEAD:refs\/heads\/\$branch"/);
  assert.doesNotMatch(launch+run,/\bopen\s|--force|--push\s+-m/);
});
