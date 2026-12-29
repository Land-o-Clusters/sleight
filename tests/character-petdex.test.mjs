import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { cursorTestFlags, readConsentHostSource } from '../bench/consent-host-source.mjs';
import { assertChildStatus } from './fixtures/child-status.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { encodePng } from '../bench/hand/synthetic-character.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { swiftModuleCache } from '../bench/swift-cache.mjs';
import { prepareCharacterImport, installCharacter, checkCharacter, resolveCharacterStates, characterCallout } from '../plugins/sleight/lib/hand/character.mjs';
import { characterFrame } from '../plugins/sleight/lib/hand/character-frame.mjs';
import { cursorCommand } from '../plugins/sleight/lib/hand/cursor-command.mjs';

// Petdex documents nine states and two extra v2 rows. sleight uses its existing Codex row mapping.
// Draw colored squares ourselves. No pet files, images or remote services are used.
const counts = [6, 8, 8, 4, 5, 8, 6, 6, 6, 8, 8];
const atlases = new Map();
function atlas(rows) {
  if (!atlases.has(rows)) {
    const width = 1536, height = rows * 208, pixels = new Uint8Array(width * height * 4);
    for (let row = 0; row < rows; row++) for (let col = 0; col < counts[row]; col++) {
      for (let y = 80; y < 96; y++) for (let x = 80; x < 96; x++) {
        pixels.set([160 + row, 40 + col, 180, 255], ((row * 208 + y) * width + col * 192 + x) * 4);
      }
    }
    atlases.set(rows, encodePng(width, height, pixels));
  }
  return atlases.get(rows);
}
function fixture(t, version = 1, rows = version === 2 ? 11 : 9) {
  // The native decoder's macOS test override accepts only canonical /tmp banks.
  const temporary = process.platform === 'darwin' ? '/tmp' : tmpdir();
  const base = registerTemp(t, fs.realpathSync(fs.mkdtempSync(join(temporary, 'sleight-petdex-'))));
  const source = join(base, 'download'), root = join(base, 'characters'); fs.mkdirSync(source, { mode: 0o700 });
  const pet = { id: 'synthetic-pet', displayName: 'Synthetic pet', description: 'Generated squares.', spritesheetPath: 'spritesheet.png' };
  if (version !== undefined) pet.spriteVersionNumber = version;
  const save = () => fs.writeFileSync(join(source, 'pet.json'), JSON.stringify(pet), { mode: 0o600 });
  save(); fs.writeFileSync(join(source, 'spritesheet.png'), atlas(rows), { mode: 0o600 });
  return { base, source, root, pet, save };
}

for (const version of [1, 2, 'omitted']) test(`Petdex ${version} imports unchanged through the folder wizard and installed loader`, async t => {
  const w = fixture(t, version === 2 ? 2 : 1);
  if (version === 'omitted') { delete w.pet.spriteVersionNumber; w.save(); }
  const before = fs.readFileSync(join(w.source, 'pet.json')), rows = version === 2 ? 11 : 9;
  let output = '';
  const path = join(w.base, 'hand.json');
  assert.equal(await cursorCommand(['import', w.source, '--yes'], { root: w.root, path, out: s => output += s }), 0, output);
  const result = checkCharacter('synthetic-pet', { root: w.root });
  assert.equal(result.manifest.grid.rows, rows);
  assert.equal(result.manifest.codex.spriteVersionNumber, version === 2 ? 2 : 1);
  assert.equal(result.manifest.scale, 0.5);
  assert.equal(result.resolved.filter(s => s.own).length, version === 2 ? 9 : 7);
  assert.deepEqual(fs.readFileSync(join(result.folder, 'sheet.png')), atlas(rows));
  assert.deepEqual(fs.readFileSync(join(w.source, 'spritesheet.png')), atlas(rows));
  assert.deepEqual(fs.readFileSync(join(w.source, 'pet.json')), before);
  assert.equal(fs.existsSync(path), false, 'import must not select or display the sprite');
  assert.match(output, /The sprite stays hidden/);
  for (const file of fs.readdirSync(result.folder)) assert.equal(fs.statSync(join(result.folder, file)).mode & 0o777, 0o600);
  t.diagnostic(`rows=${rows} pngBytes=${atlas(rows).length} installedBytes=${result.total}`);
});

test('nine-row movement chooses left or right at every distance; aim and scroll never reference direction rows', t => {
  const w = fixture(t), imported = prepareCharacterImport(w.source);
  assert.equal(imported.manifest.states.look, undefined);
  for (let direction = 0; direction < 16; direction++) for (const distance of [0, 30, 100]) {
    const result = resolveCharacterStates(imported.manifest, { heading: direction * 22.5, distance });
    const by = Object.fromEntries(result.map(s => [s.state, s]));
    const row = direction <= 8 ? 1 : 2;
    for (const state of ['move', 'drag-carry']) { assert.equal(by[state].row, row); assert.equal(by[state].frames, 8); assert.equal(by[state].own, false); }
    assert.equal(by.aim.row, 0); assert.equal(by.aim.own, false);
    for (const state of ['scroll-up', 'scroll-down']) { assert.equal(by[state].row, 7); assert.equal(by[state].look, undefined); }
    for (const s of result) { assert.ok(s.row >= 0 && s.row < 9); assert.ok(s.start + s.frames <= 8); assert.equal(s.flip, false); }
  }
  const callout = characterCallout(imported);
  assert.match(callout, /7 of sleight's 19 moves.*12 more:/);
  for (const s of imported.resolved.filter(s => !s.own)) assert.ok(callout.includes(`${s.label}: uses its`), s.label);
  assert.match(callout, /Move: uses its running right animation/);
  assert.match(callout, /Aim: uses its resting animation/);
  assert.match(callout, /no look directions.*running left or right.*idle while aiming/);
  assert.doesNotMatch(callout, /looking up|looking down/);
});

for (const [version, rows] of [[1, 11], [2, 9], [0, 9], [3, 11], [null, 9], ['1', 9], ['2', 11]]) {
  test(`refuses Petdex version ${JSON.stringify(version)} with ${rows} rows`, t => {
    const w = fixture(t, version, rows);
    assert.throws(() => prepareCharacterImport(w.source), [1, 2].includes(version)
      ? new RegExp(`Codex v${version} sheet dimensions must be 1536x${version === 1 ? 1872 : 2288}`) : /spriteVersionNumber/);
    assert.equal(fs.existsSync(w.root), false);
  });
}

test('an omitted version remains v1 and cannot silently reinterpret an 11-row atlas', t => {
  const w = fixture(t, 2); delete w.pet.spriteVersionNumber; w.save();
  assert.throws(() => prepareCharacterImport(w.source), /Codex v1 sheet dimensions must be 1536x1872/);
});

test('nine-row pet imports retain the common path, file and image validation', t => {
  const w = fixture(t), image = join(w.source, 'spritesheet.png');
  for (const name of ['../spritesheet.png', 'https://example.invalid/pet.png']) {
    w.pet.spritesheetPath = name; w.save(); assert.throws(() => prepareCharacterImport(w.source), /spritesheetPath: invalid sheet filename/);
  }
  w.pet.spritesheetPath = 'spritesheet.png'; w.save();
  fs.chmodSync(image, 0o666); assert.throws(() => prepareCharacterImport(w.source), /unsafe character file mode/); fs.chmodSync(image, 0o600);
  fs.renameSync(image, join(w.base, 'outside.png')); fs.symlinkSync(join(w.base, 'outside.png'), image);
  assert.throws(() => prepareCharacterImport(w.source), /symlinks or hardlinks/); fs.unlinkSync(image);
  fs.writeFileSync(image, Buffer.from('not a PNG'), { mode: 0o600 }); assert.throws(() => prepareCharacterImport(w.source), /invalid PNG/);
  fs.writeFileSync(image, atlas(9)); fs.writeFileSync(join(w.source, 'run.js'), 'throw 1', { mode: 0o600 });
  assert.throws(() => prepareCharacterImport(w.source), /extra character file refused/);
});

test('pasted gallery, asset and custom-protocol URLs refuse without fetching or installing', async t => {
  const w = fixture(t); let calls = 0;
  t.mock.method(globalThis, 'fetch', () => { calls++; throw Error('network must not run'); });
  for (const source of ['https://petdex.dev/pets/example', 'https://assets.petdex.dev/example/spritesheet.webp', 'petdex://example', 'codex://pets/install?name=example', 'file:///' + ['private', 'tmp', 'pet'].join('/'), 'data:application/json,{}']) {
    let output = '';
    assert.equal(await cursorCommand(['import', source, '--yes'], { root: w.root, out: s => output += s }), 1);
    assert.match(output, /never fetches.*download.*local folder/i);
    assert.doesNotMatch(output, /ENOENT/);
  }
  assert.equal(calls, 0); assert.equal(fs.existsSync(w.root), false);
  t.diagnostic('6 pasted URLs refused; fetchCalls=0; installedFolders=0');
});

test('known schemes without slashes refuse before filesystem lookup', async t => {
  const w = fixture(t);
  for (const source of ['mailto:artist@example.invalid', 'https:petdex.dev/pets/example', 'javascript:void(0)', 'blob:example']) {
    assert.throws(() => prepareCharacterImport(source), /never fetches/);
    let output = '';
    assert.equal(await cursorCommand(['import', source, '--yes'], { root: w.root, out: s => output += s }), 1);
    assert.match(output, /never fetches/); assert.doesNotMatch(output, /ENOENT/);
  }
  assert.equal(fs.existsSync(w.root), false);
});

test('a relative local folder named a:b imports through the CLI', async t => {
  const w = fixture(t), before = process.cwd();
  fs.renameSync(w.source, join(w.base, 'a:b'));
  try {
    process.chdir(w.base);
    let output = '';
    assert.equal(await cursorCommand(['import', 'a:b', '--yes'], { root: w.root, path: join(w.base, 'hand.json'), out: s => output += s }), 0, output);
    assert.equal(checkCharacter('synthetic-pet', { root: w.root }).manifest.grid.rows, 9);
  } finally { process.chdir(before); }
});

const hostSource = new URL('../plugins/sleight/lib/direct-browser/native/consent-host.swift', import.meta.url);
function characterCheckSource(source) {
  const section = (from, to) => {
    const start = source.indexOf(from), end = source.indexOf(to, start + from.length);
    assert.ok(start >= 0 && end > start, `missing character check source between ${from} and ${to}`);
    return source.slice(start, end);
  };
  const frameParser = section('func handFrame(', 'func handPoints(');
  const line = prefix => {
    const found = frameParser.split('\n').find(value => value.trimStart().startsWith(prefix));
    assert.ok(found, `missing character frame rule: ${prefix}`);
    return found;
  };
  return [
    'import Foundation', 'import CoreFoundation', 'import CoreGraphics', 'import ImageIO', 'import Darwin', 'import CryptoKit',
    section('let spriteStates:', 'struct SpritePose {'),
    section('let perchTableKeys:', '// Geometry. All in global top-left points.'),
    // Rig tracks and SpriteStagePose use the cell value without the placement plan.
    section('struct PerchCell:', 'struct PerchPlan {'),
    section('struct StageOptions {', 'func stageWindowEdgeDifference'),
    section('func honestFieldsValid(', '// Each cue'),
    section('@_silgen_name("sandbox_init") func spriteSandboxInit', '// END SPRITE DECODE CHILD'),
    // The check can only accept the character case. Keep its exact rules from handFrame.
    `enum HandFrame { case character(String, SpriteFrame) }
func handFrame(_ data: [String: Any]) -> HandFrame? {
${line('guard let nonce = data["nonce"]')}
${line('guard honestFieldsValid(data)')}
${line('if data["hand"] as? String == "character"')}
    return nil
}`,
    'let arguments = Array(CommandLine.arguments.dropFirst())',
    section('if arguments.first == "--decode-sheet"', 'if arguments == ["--settings-menu-dump"]'),
    'exit(64)',
  ].join('\n');
}

test('character check source uses only headless image APIs', () => {
  const source = characterCheckSource(readConsentHostSource(hostSource));
  const windowAPI = /\b(?:AppKit|NSApplication|NSApp|NSWindow|NSPanel|NSScreen|NSWorkspace|NSImage|NSGraphicsContext|CGWindow\w*|CGDisplay\w*|CGS[A-Z]\w*|SLS[A-Z]\w*)\b/;
  assert.equal(source.match(windowAPI)?.[0], undefined, 'character check must avoid window and display APIs');
  assert.equal(source.match(/\bstruct PerchCell\b/g)?.length, 1);
  assert.doesNotMatch(source, /\bstruct PerchPlan\b/);
  assert.match(source, /CGImageSourceCreateImageAtIndex/);
  assert.match(source, /guard let context = CGContext\(data: nil/);
});

test('generated pet atlases reach the existing sandboxed decoder with no windows', { skip: process.platform !== 'darwin' && 'requires macOS' }, async t => {
  const w = fixture(t);
  const source = join(w.base, 'character-check.swift');
  const check = characterCheckSource(readConsentHostSource(hostSource));
  const spawnGuard = 'guard spawned == 0 else { throw SpriteLoadError.child }';
  assert.ok(check.includes(spawnGuard), 'count only successful native decoder launches');
  fs.writeFileSync(source, check
    .replace('let arguments =', `// Runs in both the check process and its decode child, before either mode starts.
guard NSClassFromString("NSApplication") == nil else { exit(70) }
let arguments =`)
    .replace(spawnGuard, `${spawnGuard}
    FileHandle.standardError.write(Data("petdex decoder launch\\n".utf8))`));
  const binary = join(w.base, 'character-check');
  const build = cachedSwiftc('/usr/bin/xcrun', ['swiftc', ...cursorTestFlags, '-module-cache-path', swiftModuleCache(), source, '-o', binary], { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
  assertChildStatus(build, 0, build.stderr);
  const encoder = spawnSync('cwebp', ['-version'], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
  let checkSpawns = 0, decoderSpawns = 0;
  for (const version of [1, 2]) for (const ext of ['png', 'webp']) await t.test(`v${version} ${ext} decoding`, {
    skip: ext === 'webp' && encoder.status !== 0 && 'cwebp unavailable for synthetic WebP generation',
  }, t => {
    const f = fixture(t, version), rows = version === 1 ? 9 : 11;
    if (ext === 'webp') {
      const encoded = spawnSync('cwebp', ['-quiet', '-lossless', '-exact', join(f.source, 'spritesheet.png'), '-o', join(f.source, 'spritesheet.webp')], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
      assertChildStatus(encoded, 0, encoded.stderr);
      fs.chmodSync(join(f.source, 'spritesheet.webp'), 0o600); fs.unlinkSync(join(f.source, 'spritesheet.png'));
      f.pet.spritesheetPath = 'spritesheet.webp'; f.save();
    }
    const bytes = fs.readFileSync(join(f.source, f.pet.spritesheetPath));
    installCharacter(prepareCharacterImport(f.source), { root: f.root });
    const result = checkCharacter('synthetic-pet', { root: f.root });
    assert.deepEqual(fs.readFileSync(join(result.folder, `sheet.${ext}`)), bytes);
    const frame = characterFrame(result, { nonce: 'a'.repeat(64), seq: 0, resolve: resolveCharacterStates });
    for (const entry of [...Object.values(frame.table), ...Object.values(frame.perch.table)]) assert.ok(entry.row < rows);
    const run = input => {
      const result = spawnSync(binary, ['--check-character'], { input: JSON.stringify(input) + '\n', encoding: 'utf8', timeout: 15000,
        env: { PATH: '/usr/bin:/bin', SLEIGHT_CURSOR_TEST: '1', SLEIGHT_CURSOR_CHARACTERS_ROOT: f.root }, killSignal: 'SIGKILL' });
      if (result.pid) checkSpawns++;
      decoderSpawns += result.stderr?.match(/^petdex decoder launch$/gm)?.length ?? 0;
      return result;
    };
    const good = run(frame); assertChildStatus(good, 0, good.stderr);
    assert.deepEqual(JSON.parse(good.stdout), { id: 'synthetic-pet', loaded: true, reason: null, warnings: [] });
    assert.equal(good.stderr, 'petdex decoder launch\n');
    fs.writeFileSync(join(result.folder, `sheet.${ext}`), bytes.subarray(0, 16));
    const broken = run(frame); assertChildStatus(broken, 0, broken.stderr); assert.equal(JSON.parse(broken.stdout).loaded, false);
    assert.equal(broken.stderr, '');
    t.diagnostic(`sheetBytes=${bytes.length} frameBytes=${Buffer.byteLength(JSON.stringify(frame))}`);
  });
  t.diagnostic(`checkSpawns=${checkSpawns} decoderSpawns=${decoderSpawns} nativeHelperSpawns=${checkSpawns + decoderSpawns}`);
  t.diagnostic(`hostBytes=${fs.statSync(binary).size} cwebp=${encoder.stdout.trim()}`);
});
