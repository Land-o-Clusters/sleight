// The compiled CHV9 host shared by the hand-chv9-native*.test.mjs files.
import { cursorTestFlags, readConsentHostSource } from '../../bench/consent-host-source.mjs';
import { cachedSwiftc } from '../../bench/swift-cache.mjs';
import { tmpdir } from 'node:os';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertChildStatus } from './child-status.mjs';
import { swiftModuleCache } from '../../bench/swift-cache.mjs';
import { trackTemp } from '../../scripts/temp-leftovers.mjs';
import { prepareStageCharacter, stageCostSource } from '../../bench/hand/stage-live.mjs';
import { stageSequence } from '../../bench/hand/stage-cost.mjs';

let binary, pack, folder;
after(() => { if (folder) rmSync(folder, { recursive: true, force: true }); });
function host(t) {
  if (binary) return binary;
  folder = realpathSync(trackTemp(mkdtempSync(join(tmpdir(), 'sleight-chv9-'))));
  let source = readConsentHostSource(process.env.CHV9_PARENT_SOURCE ?? new URL('../../plugins/sleight/lib/direct-browser/native/consent-host.swift', import.meta.url));
  const start = source.indexOf('    func install(_ plan: PerchPlan'), end = source.indexOf('    // Three z glyphs', start);
  assert.ok(start >= 0 && end > start);
  const bench = source.includes('struct SpritePanelGeometry');
  const install = source.slice(start, end).replaceAll('makeHandPanel(', 'chv9MakePanel(').replaceAll('appKitRect(', 'chv9AppKitRect(')
    .replace(/^#if SLEIGHT_STAGE_BENCH\n[\s\S]*?^#endif\n/gm, '');
  const zsStart = source.indexOf('    func perchZs('), zsEnd = source.indexOf('    func fadeOut(', zsStart);
  assert.ok(zsStart >= 0 && zsEnd > zsStart);
  const geometryStart = source.indexOf('func spritePanelGeometry('), geometryEnd = source.indexOf('// END SPRITE PANEL GEOMETRY', geometryStart);
  const brokenGeometry = bench ? source.slice(geometryStart, geometryEnd).replace('func spritePanelGeometry(', 'func chv9BrokenFlipGeometry(')
    .replace('(pose.entry.flip ? metrics.size.width - size.width : 0)', '0') : '';
  const brokenInstallers = bench ? [
    ['NoCrop', install.replace('let target = stageMetrics != nil && (plan.positions.count == 1 || !plan.scales.isEmpty) ? logicalPanel : geometry.target', 'let target = logicalPanel')],
    ['Extras', install.replace('clip: drawingClip, hasExtras: hasExtras)', 'clip: drawingClip, hasExtras: false)')],
    ['Flip', install.replace('let geometry = spritePanelGeometry(', 'let geometry = chv9BrokenFlipGeometry(')],
  ].map(([name, body]) => `final class Chv9Broken${name}: Chv9Installer {\n${body.replace('    func install(', '    override func install(')}\n}`).join('\n') + '\n' + brokenGeometry : '';
  const fixture = readFileSync(new URL('./chv9-install.swift', import.meta.url), 'utf8')
    .replace('// RIG RENDERER', source.match(/let rigRenderer = RigTrackRenderer\(\)/)?.[0] ?? '')
    .replace('// PRODUCTION INSTALL', install + source.slice(zsStart, zsEnd)).replace('// BROKEN INSTALLERS', brokenInstallers);
  const seam = 'let arguments = Array(CommandLine.arguments.dropFirst(channelValidationOnly ? 2 : 1))';
  assert.equal(source.split(seam).length, 2);
  if (bench) source = stageCostSource(source);
  source = source.replace(seam, fixture + '\n' + seam)
    .replace('spriteLiveSlots[i] = pid; return true', 'chraSpawns += 1; spriteLiveSlots[i] = pid; return true');
  if (bench) source += '\n' + readFileSync(new URL('../../bench/hand/stage-fixture.swift', import.meta.url), 'utf8');
  const mutations = {
    'no-crop': ['let target = stageMetrics != nil && (plan.positions.count == 1 || !plan.scales.isEmpty) ? logicalPanel : geometry.target', 'let target = logicalPanel'],
    'extras': ['clip: drawingClip, hasExtras: hasExtras)', 'clip: drawingClip, hasExtras: false)'],
    'flip-shift': ['(pose.entry.flip ? metrics.size.width - size.width : 0)', '0'],
    'wrong-cell': ['let cell = stagePose?.cell ?? character.frame.cell', 'let cell = character.frame.cell'],
    'roundoff': ['!stageSameWindowBounds(world.window, still)', 'world.window != still'],
    'dedup': ['guard seen.insert(SpritePanelPoseKey(sheet: pose.entry.sheet, scale: pose.entry.scale, flip: pose.entry.flip)).inserted else { continue }',
      'seen.insert(SpritePanelPoseKey(sheet: pose.entry.sheet, scale: pose.entry.scale, flip: pose.entry.flip))'],
  };
  if (process.env.CHV9_BROKEN) {
    const pair = mutations[process.env.CHV9_BROKEN]; assert.ok(pair && source.includes(pair[0]), 'production mutation site');
    source = source.replaceAll(pair[0], pair[1]);
  }
  // Admit only this test's canonical bank on every temporary volume.
  const bankGuard = 'env["SLEIGHT_CURSOR_CHARACTERS_ROOT"], p.hasPrefix(' + JSON.stringify(join('/', 'private', 'tmp') + '/') + ')';
  assert.ok(source.includes(bankGuard), 'character bank guard');
  source = source.replace(bankGuard, 'env["SLEIGHT_CURSOR_CHARACTERS_ROOT"], p.hasPrefix(' + JSON.stringify(folder + '/') + ')');
  const input = join(folder, 'main.swift'); binary = join(folder, 'host'); writeFileSync(input, source);
  const flags = bench ? ['-D', 'CHV9_GEOMETRY', '-D', 'SLEIGHT_STAGE_BENCH'] : [];
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-O', ...flags, ...cursorTestFlags, '-module-cache-path', swiftModuleCache(), input, '-o', binary],
    { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
  assertChildStatus(built, 0, built.stderr);
  pack = prepareStageCharacter(folder, process.env.CHV9_BENCH_PACK);
  return binary;
}
export function run(t, mode, extra = {}) {
  const executable = host(t);
  const windows = [{ pid: 42, id: 7, bounds: { x: 30, y: 592, width: 666, height: 350 } },
    { pid: 42, id: 8, bounds: { x: 816, y: 592, width: 666, height: 350 } }];
  const sequence = stageSequence(windows);
  const ran = spawnSync(executable, ['--chv9-install'], {
    input: JSON.stringify({ mode, frame: pack.frame, windows, steps: sequence.steps, ...extra }) + '\n',
    encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 4 << 20,
    env: { ...process.env, SLEIGHT_CURSOR_TEST: '1', SLEIGHT_CURSOR_CHARACTERS_ROOT: pack.root },
  });
  assertChildStatus(ran, 0, ran.stderr);
  return JSON.parse(ran.stdout);
}
