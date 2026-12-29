// Read back pixels from the stage dump's existing white-backed ink probe.
// Only the temporary test host exports the bitmap. The shipping host never does.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { copyFileSync, mkdirSync, readFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stageDumpSource } from './stage-dump-host.mjs';
import { rigPack } from '../../bench/hand/cloud-rig.mjs';
import { line, targets } from '../../bench/hand/cloud-record.mjs';
import { cursorWire } from '../../bench/hand/cursor-sequence.mjs';
import { BUILTIN_CHARACTER_IDS } from '../../plugins/sleight/lib/hand/character.mjs';
import { trackTemp } from '../../scripts/temp-leftovers.mjs';
import { assertChildStatus } from './child-status.mjs';
import { stageDumpRunner } from './stage-dump-batch.mjs';

function instrument() {
  const original = readFileSync(join(dirname(stageDumpSource), 'character-stage.swift'), 'utf8');
  const result = original
    .replace('region: CGRect, mask: CGRect) -> Int {', 'region: CGRect, mask: CGRect, capture: (CGImage, PerchCell) -> Void) -> Int {')
    .replace('let p = data.assumingMemoryBound(to: UInt8.self)\n        var count = 0\n        for y in 0..<h {',
      'capture(c.makeImage()!, track.cells[i])\n        $&')
    .replace('region: region, mask: mask) ?? 0', `region: region, mask: mask) { image, cell in
                    let bytes = NSMutableData()
                    let dst = CGImageDestinationCreateWithData(bytes, "public.png" as CFString, 1, nil)!
                    CGImageDestinationAddImage(dst, image, nil)
                    guard CGImageDestinationFinalize(dst) else { exit(65) }
                    write(["effect":"picture", "time":clock, "state":cell.state, "column":cell.column,
                           "png":(bytes as Data).base64EncodedString()])
                } ?? 0`);
  assert.equal(result.split('capture(c.makeImage()!').length, 2);
  return result;
}

const nonce = 'a'.repeat(64);
const windows = [{ id: 7, pid: 42, frame: [0, 30, 1280, 699] }, { id: 8, pid: 42, frame: [36, 320, 589, 364] }];
const points = targets({ pid: 42, windows: windows.map(({ id, frame }) => ({ id, bounds: frame })) });
const scene = { windows, hostPID: 42, pointer: [1260, 750], person: [670, 358, 564, 301],
  displays: [{ frame: [0, 0, 1280, 800], visible: [0, 30, 1280, 699] }], inputAge: 30, pointerAway: 10, cards: [] };
const clock = dumpClock => ({ dumpClock });
const ink = { dumpRigInk: { region: [0, 0, 1280, 800], mask: [1279, 799, 1, 1] } };

function replay(host, id, size, reduced, pictures) {
  const pack = rigPack(id), wire = cursorWire(nonce);
  wire.aim(points[0]);
  const cue = (name, index) => {
    const event = JSON.parse(line(wire, name, points[index]));
    if (name !== 'setValue') return event;
    delete event.detail;
    return { dumpWrite: event };
  };
  const samples = (start, count) => pictures ? Array.from({ length: count }, (_, i) =>
    [clock(start + i / 60), ink]).flat() : [];
  const input = [{ ...pack.frame, size, stageAttention: true }, { dumpStageArt: true }, { dumpWorld: scene },
    { dumpSyntheticArt: 'ready' }, { dumpSchedule: true }, cue('aim', 0), clock(0.85), cue('click', 0),
    clock(1.8), cue('thinking', 0), clock(3.2), cue('scroll', 1), clock(4.6), cue('done', 1),
    ...samples(5.85 - 1/60, 1), clock(5.85), cue('open_file', 2), ...samples(5.85, 36),
    clock(7.15), cue('type', 2), clock(8.85), cue('setValue', 3), clock(10.35), cue('waiting', 3), clock(11.75)];
  function run(lines) {
    const r = host.run(['--stage-dump', '--through-ring', ...reduced ? ['--reduce-motion'] : []],
      lines.map(row => JSON.stringify(row)).join('\n') + '\n',
      { env: { ...process.env, ...pack.env }, maxBuffer: 64 << 20, timeout: 60000 });
    assertChildStatus(r, 0, r.stderr || r.stdout.slice(-200));
    return r.stdout.trim().split('\n').map(JSON.parse);
  }
  const [x, y, w, h] = run(input.filter(row => row !== ink)).findLast(row => row.effect === 'stage').box;
  const move = pointer => ({ dumpWorld: { ...scene, pointer, inputAge: 0, pointerAway: 0 } });
  return run([...input, move([x+w/2, y+h/2]), clock(12.3), move([952, 508.5]),
    ...samples(21.55 - 1/60, 1), clock(21.55), cue('thinking', 2), ...samples(21.55, 22),
    clock(23), cue('error', 2), ...samples(24.5 - 1/60, 1), clock(24.5), cue('aim', 0), ...samples(24.5, 35),
    clock(25.3), cue('click', 0), clock(26.3), cue('done', 0), clock(27.8),
    { ...pack.frame, size: size === 'stage' ? 'medium' : 'stage', stageAttention: true, seq: JSON.parse(wire.aim(points[0])).seq },
    cue('aim', 2), clock(29.3), { ...pack.frame, size, stageAttention: true, seq: JSON.parse(wire.aim(points[0])).seq },
    cue('aim', 2), clock(30.65)]);
}

export function turnSamples(output) {
  const folder = trackTemp(realpathSync(mkdtempSync(join(tmpdir(), 'sleight-turn-'))));
  const source = join(folder, 'consent-host.swift');
  copyFileSync(stageDumpSource, source);
  writeFileSync(join(folder, 'character-stage.swift'), instrument());
  const host = stageDumpRunner(folder, source);
  const samples = {}, plans = {};
  try {
    if (output) mkdirSync(output, { mode: 0o700 });
    for (const id of output ? BUILTIN_CHARACTER_IDS : ['mo']) for (const size of ['medium', 'stage']) {
      const rows = replay(host, id, size, false, id === 'mo');
      const draws = rows.filter(r => r.effect === 'stage');
      plans[id + '/' + size] = createHash('sha256').update(JSON.stringify(draws)).digest('hex');
      if (id !== 'mo') continue;
      const frames = rows.filter(r => r.effect === 'picture').map(({ png, ...info }, i) => {
        const data = Buffer.from(png, 'base64'), file = size + '-' + String(i).padStart(3, '0') + '.png';
        if (output) writeFileSync(join(output, file), data);
        return { ...info, file, digest: createHash('sha256').update(data).digest('hex') };
      });
      samples[size] = { frames, draws, pixels: rows.filter(r => r.effect === 'stage-ink').map(r => r.pixels),
        reduced: replay(host, id, size, true, false).filter(r => r.effect === 'stage') };
    }
    if (output) writeFileSync(join(output, 'samples.json'), JSON.stringify({ plans, samples }, null, 2));
    return samples;
  } finally {
    host.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) turnSamples(process.argv[2]);
