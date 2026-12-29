// Offline. No NSApplication or window. --compare builds today's strips in a
// fresh private bank. --sheet emits an offline review sheet in the same bank,
// copied to a fresh owner-only directory for inspection by the caller.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compileSwiftHelper } from '../swift-cache.mjs';
import { cursorTestFlags, readConsentHostSource } from '../consent-host-source.mjs';
import { BUILTIN_CHARACTER_IDS, builtinCharactersDirectory, checkBuiltinCharacter, resolveCharacterStates } from '../../plugins/sleight/lib/hand/character.mjs';
import { characterFrame } from '../../plugins/sleight/lib/hand/character-frame.mjs';
import { createCharacterStageCache } from '../../plugins/sleight/lib/hand/character-stage.mjs';
import { trackTemp } from '../../scripts/temp-leftovers.mjs';

export async function measureRig({ compare = false, sheet = false, fixture, output, growth, wraps = false, boundaries, handoff = false, takes, footprint = false, overlap = false } = {}) {
  const bank = trackTemp(realpathSync(mkdtempSync(join('/private', 'tmp', 'sleight-rig-'))));
  try {
    const root = join(bank, 'stage'), input = join(bank, 'main.swift');
    const probe = readFileSync(new URL('../../tests/fixtures/character-rig.swift', import.meta.url), 'utf8');
    const marker = 'if arguments == ["--stage-cache-dump"] { spriteStageCacheDump(); exit(0) }';
    const source = readConsentHostSource();
    assert.equal(source.split(marker).length, 2);
    // The contents track samples the same crop and pixel bounds as the host.
    const startMapping = source.indexOf('        let crop = stagePose?.crop, pixels =');
    const endMapping = source.indexOf('\n', source.indexOf('        layer.magnificationFilter = layer.minificationFilter', startMapping)) + 1;
    const startInstall = source.indexOf('        let animated = Set(plan.keyPaths(cell))');
    const endInstall = source.indexOf('        if let text = character.frame.sessionBadge', startInstall);
    assert.ok(startMapping > 0 && endMapping > startMapping && startInstall > endMapping && endInstall > startInstall);
    const track = 'let (cells, cellTimes, frames, clean) = track', worker = 'let track = autoreleasepool {';
    const body = source.slice(startMapping, endMapping) + source.slice(startInstall, endInstall);
    assert.equal(body.split(track).length, 2);
    assert.equal(source.split(worker).length, 2);
    const installed = probe.replace('// PRODUCTION CONTENTS INSTALL', () => body.replace(track, `
                precondition(Thread.isMainThread)
                let attachStart = clock()
                defer { attachMS = clock() - attachStart }
                ${track}`));
    // Feed the real stage dump a finite script and tap its actual StageDraw
    // values before serialization, including hides that clear the prior pose.
    const startDump = source.indexOf('func stageDump(reduced:'), end = source.indexOf('// END STAGE DUMP', startDump);
    assert.ok(startDump > 0 && end > startDump);
    const dump = source.slice(startDump, end)
      .replace('throughRing: Bool = false)', 'throughRing: Bool = false, readInput: () -> Data = { FileHandle.standardInput.availableData }, loadedRig: SpriteCharacter? = nil, tap: ((StageDraw?, Double) -> Void)? = nil)')
      .replace('let result = SpriteCharacter.check(frame)', 'let result = loadedRig.map { SpriteCharacter.Result(character: $0, reason: nil, warnings: []) } ?? SpriteCharacter.check(frame)')
      .replace('let bytes = FileHandle.standardInput.availableData', 'let bytes = readInput()')
      .replace('func write(_ object: [String: Any]) {', 'func write(_ object: [String: Any]) { if tap != nil { return }')
      .replace('case let .draw(plan):', 'case let .draw(plan): tap?(plan, clock)')
      .replace('case let .hide(reason, duration):', 'case let .hide(reason, duration): tap?(nil, clock)');
    const measured = (source.slice(0, startDump) + dump + source.slice(end))
      // Instrument only the compiled probe. Keep the worker clock separate
      // from submission, time in the queue and main-thread delivery.
      .replace('private var current: Ticket?', 'var openingProbe = RigOpeningProbe(), beforeTrack: (() -> Void)?\n    private var current: Ticket?')
      .replace('        Self.openings.async { [weak ticket, weak rig]', '        let stamp = openingProbe\n        stamp.submit()\n        Self.openings.async { [weak ticket, weak rig]')
      .replace('let image = autoreleasepool { rig.openingImage', 'precondition(!Thread.isMainThread)\n            stamp.begin()\n            let image = autoreleasepool { rig.openingImage')
      .replace('DispatchQueue.main.async { [weak ticket] in ticket?.opening?(image)', 'stamp.finish()\n            DispatchQueue.main.async { [weak ticket] in ticket?.opening?(image)')
      .replace('self.attach = attach', 'self.attach = attach\n        let barrier = beforeTrack')
      .replace(worker, 'precondition(!Thread.isMainThread)\n            barrier?()\n            ' + worker);
    writeFileSync(input, measured.replace(marker, () => installed + '\nif arguments == ["--stage-cache-dump"] { try rigProbe(); exit(0) }'));
    // All rigs use the same generated host. Only stdin and the private stage bank vary.
    // Use the tier's shared build root when present, so its cleanup owns the helper.
    const binary = await compileSwiftHelper(input, {
      home: process.env.NODE_TEST_SWIFT_CACHE_ROOT, flags: ['-O', ...cursorTestFlags], timeoutMs: 600000,
    });
    const run = (data, output = false) => {
      const r = spawnSync(binary, ['--stage-cache-dump'], { input: JSON.stringify(data), encoding: 'utf8', timeout: 90000,
        maxBuffer: 16 << 20, killSignal: 'SIGKILL', env: { PATH: '/usr/bin:/bin', SLEIGHT_CURSOR_TEST: '1',
          SLEIGHT_CURSOR_STAGE_ROOT: root, SLEIGHT_BUILTIN_CHARACTERS: builtinCharactersDirectory(), RIG_SHEET: output ? '1' : '0' } });
      assert.equal(r.status, 0, r.stderr + r.stdout.slice(0, 1024));
      const rows = r.stdout.trim().split('\n').map(JSON.parse);
      if (output) {
        const folder = mkdtempSync(join('/private', 'tmp', 'sleight-rig-review-'));
        writeFileSync(join(folder, 'contact.png'), Buffer.from(rows.pop().sheet, 'base64'), { mode: 0o600 });
        console.log(join(folder, 'contact.png'));
      }
      return rows;
    };
    if (growth) {
      // Local, offline, opt-in. Never fetch history or import code from a comparison revision.
      const path = 'plugins/sleight/characters/rigs/mabel.json';
      const samples = [...growth, 'working'].map(ref => {
        let bytes;
        if (ref === 'working') bytes = readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
        else {
          assert.match(ref, /^[0-9a-f]{9,40}$/);
          const result = spawnSync('/usr/bin/git', ['show', ref + ':' + path], {
            cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
          });
          assert.equal(result.status, 0, result.stderr);
          bytes = result.stdout;
        }
        return { ref, bytes, poses: Object.keys(JSON.parse(bytes).poses).length };
      });
      const trials = [];
      for (let i = 0; i < 5; i++) {
        for (const { ref, bytes, poses } of samples) {
          for (const points of [184, 315]) trials.push({ ref, poses, ...run({ growth: bytes, points })[0] });
        }
        samples.reverse();
      }
      return trials;
    }
    if (fixture) {
      const bytes = readFileSync(fixture, 'utf8');
      if (output) mkdirSync(output, { mode: 0o700 });
      return run({ fixture: bytes, id: JSON.parse(bytes).id, output }, sheet);
    }
    const pack = checkBuiltinCharacter('mabel');
    const wire = (c, size = 'stage') => characterFrame(c, { nonce: 'a'.repeat(64), seq: 0, resolve: resolveCharacterStates, size });
    if (takes) {
      const { script, targets, line } = await import('./cloud-record.mjs');
      const { stageWire } = await import('./stage-live.mjs');
      const { rigPack } = await import('./cloud-rig.mjs');
      const windows = [{ id: 7, bounds: [0, 30, 1280, 699] }, { id: 8, bounds: [36, 320, 589, 364] }];
      const points = targets({ windows, pid: 42 });
      const world = { hostPID: 42, windows: windows.map(({ id, bounds }) => ({ id, pid: 42, frame: bounds })),
        displays: [{ frame: [0, 0, 1280, 800], visible: windows[0].bounds }], pointer: [1260, 750],
        inputAge: 30, pointerAway: 10, person: [670, 358, 564, 301], cards: [] };
      return takes.map(({ id, size, cues, pointers, frames }) => {
        const pack = rigPack(id), cursor = stageWire('a'.repeat(64), { size });
        const character = size => ({ ...JSON.parse(cursor.character(pack.frame)), size, stageAttention: true });
        const first = character(size);
        const lines = [first, { dumpStageArt: true }, { dumpLoadArt: true }, { dumpWorld: world }, { dumpSchedule: true }];
        assert.equal(cues.length, script.length);
        let pointerIndex = 0;
        for (const [j, [cue, i]] of script.entries()) {
          if (j) lines.push({ dumpClock: (cues[j] - cues[0]) / 1e6 });
          if (cue === 'approach' || cue === 'takeover') {
            lines.push({ dumpWorld: { ...world, pointer: pointers[pointerIndex++], inputAge: 0, pointerAway: 0 } });
          } else if (cue !== 'quiet') {
            const change = cue === 'resize' || cue === 'restore';
            if (change) lines.push(character(cue === 'restore' ? size : size === 'medium' ? 'stage' : 'medium'));
            const event = JSON.parse(line(cursor, change ? 'aim' : cue, points[i]));
            if (cue === 'setValue') { delete event.detail; lines.push({ dumpWrite: event }); }
            else lines.push(event);
          }
        }
        lines.push({ dumpClock: (frames.at(-1) - cues[0]) / 1e6 });
        const input = lines.map(event => JSON.stringify(event) + '\n');
        return { id, size, ...run({ take: first, input, footprint, overlap, times: frames.map(t => (t - cues[0]) / 1e6) })[0] };
      });
    }
    if (boundaries) {
      return Object.entries(boundaries).flatMap(([label, times]) => {
        const [id, size] = label.split('/');
        return run({ boundary: wire(checkBuiltinCharacter(id), size), times }).map(row => ({ label, ...row }));
      });
    }
    if (handoff) {
      if (output) mkdirSync(output, { mode: 0o700 });
      // true checks every character. A list checks those, so a slow machine can share the work.
      return BUILTIN_CHARACTER_IDS.filter(id => (handoff === true || handoff.includes(id)) && (!output || ['dennis', 'hal', 'mabel'].includes(id)))
        .map(id => run({ handoff: wire(checkBuiltinCharacter(id)), output })[0]);
    }
    if (wraps) {
      const strips = await createCharacterStageCache({ root }).ensure(pack);
      assert.ok(strips);
      return [...BUILTIN_CHARACTER_IDS.map(id => checkBuiltinCharacter(id)), strips].map(character =>
        run({ wraps: wire(character) })[0]);
    }
    const rig = run(wire(pack), sheet);
    const tab = run({ fixture: readFileSync(join(builtinCharactersDirectory(), 'rigs', 'tab-proof.json'), 'utf8'), id: 'tab' });
    if (!compare) return { rig, tab };
    const cache = createCharacterStageCache({ root });
    const start = performance.now(), old = await cache.ensure(pack), renderMs = performance.now() - start;
    assert.ok(old, 'fresh raster stage generation');
    const raster = wire(old);
    const { cell, crop, frames } = raster.stage.table['stage-stand'];
    const strips = run(raster);
    const art = JSON.parse(readFileSync(join(builtinCharactersDirectory(), 'rigs', 'mabel.json')));
    art.parts.push({ id: 'swatch', drawing: 'swatch', pivot: [0, 0] });
    const paints = [['-', 0], ['#FF0000', 0], ['#FF0000', 4]].map(([stroke, width]) => {
      art.drawings.swatch = [['#FFFFFF', stroke, width, 'E 20 20 12 12']];
      return JSON.stringify(art);
    });
    const [paint] = run({ paints });
    const blocks = run({ cold: wire(pack) });
    // Exercise both manifest readers on the ordinary wire, without injecting art.
    const cast = BUILTIN_CHARACTER_IDS.flatMap(id => {
      const character = checkBuiltinCharacter(id);
      return ['small', 'medium', 315].map(size => {
        const frame = wire(character, size);
        assert.equal(frame.stage, undefined, id);
        const [row] = run({ cast: frame });
        assert.equal(row.id, id);
        assert.equal(row.digest, character.rigPin, id);
        return row;
      });
    });
    return { rig, tab, strips, stripLayout: { cell, crop, frames }, renderMs, paint, blocks, cast };
  } finally { rmSync(bank, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--strict-openings') {
  const { recordedTimes } = await import('../../tests/fixtures/rig-take-times.mjs');
  const rows = await measureRig({ takes: recordedTimes(), overlap: true });
  for (const row of rows) console.log('ℹ H6 ' + JSON.stringify(row));
  assert.equal(rows.length, 26);
  assert.equal(rows.reduce((sum, row) => sum + row.installs, 0), 876);
  assert.deepEqual(rows.filter(r => r.misses || r.planted !== 2 || r.bad.length || r.drops).map(r => r.id), []);
  assert.equal(rows.filter(r => r.blockedMiss).length, 0, 'opening blocked behind a suspended track');
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const fixture = args.includes('--fixture') ? args[args.indexOf('--fixture') + 1] : undefined;
  const output = args.includes('--output') ? args[args.indexOf('--output') + 1] : undefined;
  const growth = args.includes('--growth') ? args.slice(args.indexOf('--growth') + 1) : undefined;
  console.log(JSON.stringify(await measureRig({ fixture, output, growth, handoff: args.includes('--handoff'), sheet: args.includes('--sheet'), compare: args.includes('--compare') }), null, 2));
}
