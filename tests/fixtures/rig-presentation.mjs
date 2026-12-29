import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readConsentHostSource, cursorTestFlags } from '../../bench/consent-host-source.mjs';
import { compileSwiftHelper } from '../../bench/swift-cache.mjs';
import { targets, line } from '../../bench/hand/cloud-record.mjs';
import { stageWire } from '../../bench/hand/stage-live.mjs';
import { rigPack } from '../../bench/hand/cloud-rig.mjs';
import { builtinCharactersDirectory } from '../../plugins/sleight/lib/hand/character.mjs';
import { trackTemp } from '../../scripts/temp-leftovers.mjs';

export async function reviewPresentation(t) {
  const src = readConsentHostSource();
  const host = src.slice(src.indexOf('final class PerchHost {'));
  const section = (from, until) => {
    const i = host.indexOf(from), j = host.indexOf(until, i + from.length);
    assert.ok(i >= 0 && j > i, from + ' … ' + until);
    return host.slice(i, j).trimEnd();
  };
  const parts = {
    cancelBadge: section('perch.rigRenderer.cancel()', '\n'),
    hideBadge: section('panel?.orderOut(nil); perch.panel?.orderOut(nil); perch.closeBubble()', '\n'),
    unlockBadge: section('perch.presented = nil; perch.stageSlot.release()', '\n'),
    admission: section('func yieldStageSlot()', '    func performStage('),
    recheck: section('if rigRenderer.starting || rigRenderer.missed { checkPresentedStage()', '        for effect in effects'),
    request: section('requestStage(draw)', '            case let .hide'),
    release: section('var visible = panel?.isVisible == true', '        schedule()'),
    published: section('var presented: (draw:', '    // Perch mode: perch on'),
    guards: section('func rigOpeningExpired()', '    // A small window correction'),
    install: section('func install(_ plan: PerchPlan', '\n#if SLEIGHT_STAGE_BENCH\n        let stageBenchBegan'),
    policy: section('let actual = stagePanelSnapshot(panel,', '        // AppKit submits'),
    opening: section('layer.contents = opening', '            layer.contentsRect'),
    commit: section('CATransaction.commit()\n        if !panel.isVisible { panel.orderFrontRegardless() }', '#if SLEIGHT_STAGE_BENCH'),
  };
  const track = section('rigRenderer.render(rig, cells: cells, times: cellTimes, prior: ', ',\n').split('prior: ')[1];
  assert.match(host, /self\.perch\.panel\?\.sharingType = [^\n]+\n\s+self\.perch\.verifyPanelCapture\(capture\)/);
  const probe = readFileSync(new URL('rig-presentation.swift', import.meta.url), 'utf8')
    .replace(/\/\/ USE (\w+)/g, (_, key) => parts[key]).replace('/* TRACK PRIOR */', track);
  const start = src.indexOf('func stageDump(reduced:');
  assert.ok(start > 0);
  const result = src.slice(0, start) + probe + '\n' + src.slice(start).replace('case let .draw(plan):',
    'case let .draw(plan): if let c = loadedArt { exercise(c, runtime, plan); exit(0) }');
  const dir = trackTemp(realpathSync(mkdtempSync(join('/private', 'tmp', 'sleight-presentation-'))));
  try {
    const file = join(dir, 'main.swift');
    writeFileSync(file, result);
    const binary = await compileSwiftHelper(file, { home: process.env.NODE_TEST_SWIFT_CACHE_ROOT, flags: cursorTestFlags });
    const windows = [{ id: 7, bounds: [0,30,1280,699] }, { id: 8, bounds: [36,320,589,364] }];
    const world = { hostPID: 42, windows: windows.map(({ id, bounds }) => ({ id, pid: 42, frame: bounds })),
      displays: [{ frame: [0,0,1280,800], visible: windows[0].bounds }], pointer: [1260,750], inputAge: 30,
      pointerAway: 10, person: [670,358,564,301], cards: [] };
    const wire = stageWire('a'.repeat(64), { size: 'stage' });
    for (const id of ['mo', 'hal']) {
      const input = [{ ...JSON.parse(wire.character(rigPack(id).frame)), stageAttention: true },
        { dumpStageArt: true }, { dumpLoadArt: true }, { dumpWorld: world },
        JSON.parse(line(wire, 'aim', targets({ windows, pid: 42 })[0]))].map(x => JSON.stringify(x) + '\n').join('');
      const r = spawnSync(binary, ['--stage-dump'], { input, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL',
        env: { PATH: '/usr/bin:/bin', SLEIGHT_CURSOR_TEST: '1', SLEIGHT_CURSOR_STAGE_ROOT: join(dir, 'stage'),
          SLEIGHT_BUILTIN_CHARACTERS: builtinCharactersDirectory() } });
      t.diagnostic(r.stdout);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.match(r.stdout, /failures \[\]/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
