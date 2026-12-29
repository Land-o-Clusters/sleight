// Shared setup of the character-stage-native*.test.mjs files.
import { cachedSwiftc } from '../../bench/swift-cache.mjs';
import { consentHostInputs, cursorTestFlags, readConsentHostSource } from '../../bench/consent-host-source.mjs';
import { assertChildStatus } from './child-status.mjs';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { trackTemp } from '../../scripts/temp-leftovers.mjs';
import { loadCharacter, resolveCharacterStates } from '../../plugins/sleight/lib/hand/character.mjs';
import { characterFrame } from '../../plugins/sleight/lib/hand/character-frame.mjs';

export const source = process.env.CHVIS_BASELINE_SOURCE ?? new URL('../../plugins/sleight/lib/direct-browser/native/consent-host.swift', import.meta.url).pathname;
export const mac = process.platform === 'darwin';
let root;
const binaries = new Map();
export const placementMutations = {
  'redecode-strip': ['if ready != nil { ready!.use = use; cache[file] = ready; cacheHits += 1 }',
    `if ready != nil { ready!.use = use; cache[file] = ready; cacheHits += 1 }
            if let cached = ready, cacheHits == 1 { bytes -= cached.bytes; cache.removeValue(forKey: file); ready = nil }`],
  'fifth-seat-art': ['let typing = ["type", "scroll", "drag"].contains(reaction)',
    'if reaction == "key" { return "stage-wait" }; let typing = ["type", "scroll", "drag"].contains(reaction)'],
};
export const bank = () => root ??= trackTemp(fs.realpathSync(fs.mkdtempSync(join('/private', 'tmp', 'sleight-stage-native-'))));
export function build(variant = 'product') {
  if (binaries.has(variant)) return binaries.get(variant);
  let input;
  if (variant !== 'product') {
    const [before, after] = placementMutations[variant], text = readConsentHostSource(source);
    assert.equal(text.split(before).length - 1, 1, variant + ' one production mutation site');
    input = join(bank(), variant + '.swift'); fs.writeFileSync(input, text.replace(before, after));
  }
  if (process.env.CHV2C_BROKEN === 'no-priority' && variant === 'product') {
    const text = readConsentHostSource(source);
    const site = 'for name in ["stage-think", "stage-hang", "stage-cheer", "stage-wait", "stage-paused", "stage-sit", "stage-stand"] {';
    assert.ok(text.includes(site), 'priority warm mutation site');
    input = join(bank(), 'no-priority.swift');
    fs.writeFileSync(input, text.replace(site, 'for name in [String]() {'));
  }
  const output = join(bank(), variant);
  const inputs = input ? [input] : consentHostInputs(bank(), source);
  const r = cachedSwiftc('/usr/bin/xcrun', ['swiftc', ...cursorTestFlags, '-module-cache-path', join(bank(), 'modules'), ...inputs, '-o', output], { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
  assertChildStatus(r, 0, r.stderr); binaries.set(variant, output); return output;
}
export function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]); let crc = 0xffffffff;
  for (const b of body) { crc ^= b; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
  const size = Buffer.alloc(4), sum = Buffer.alloc(4); size.writeUInt32BE(data.length); sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([size, body, sum]);
}
export function png(cw, ch, frames, columns = frames) {
  const w = cw * columns, bytes = Buffer.alloc((w * 4 + 1) * ch);
  for (let col = 0; col < frames; col++) for (let x = 0; x < 60; x++) {
    const offset = 1 + (col * cw + x) * 4; bytes.set([180, 90, 10, 255], offset);
  }
  const h = Buffer.alloc(13); h.writeUInt32BE(w); h.writeUInt32BE(ch, 4); h[8] = 8; h[9] = 6;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', h), chunk('IDAT', deflateSync(bytes)), chunk('IEND', Buffer.alloc(0))]);
}
let id = 0;
export function fixture({ baseCell = [64, 64], perched = false } = {}) {
  const name = `stage-${++id}`, folder = join(bank(), name); fs.mkdirSync(folder, { mode: 0o700 }); fs.mkdirSync(join(folder, 'stage'), { mode: 0o700 });
  const m = { format: 'sleight-character', version: 1, id: name, name: 'Fixture', description: '', author: 'Test', license: 'MIT', sheet: 'sheet.png',
    frame: { w: baseCell[0], h: baseCell[1] }, grid: { cols: 8, rows: 1 }, anchor: { x: 32, y: 60 }, hotspot: { x: 32, y: 32 },
    states: { idle: { row: 0, frames: 1, ms: 100, loop: true } }, stage: { cell: { w: 384, h: 416 }, anchor: { x: 192, y: 392 }, states: {} } };
  const states = ['lie', 'lie-reach', 'lie-peek', 'sleep', 'sit', 'sit-notes', 'wait', 'cheer', 'hang', 'hang-peek', 'climb', 'stand', 'point', 'carry', 'wince', 'handoff', 'paused', 'leap'];
  const strip = png(384, 416, 6);
  for (const state of states) {
    const file = `stage/${state}.png`; fs.writeFileSync(join(folder, file), strip, { mode: 0o600 });
    m.stage.states[`stage-${state}`] = { file, frames: 6, ms: 100, loop: true, next: [] };
  }
  fs.writeFileSync(join(folder, 'sheet.png'), png(...baseCell, 1, 8), { mode: 0o600 });
  fs.writeFileSync(join(folder, 'character.json'), JSON.stringify(m), { mode: 0o600 });
  const pack = loadCharacter(folder), frame = characterFrame(pack, { nonce: 'a'.repeat(64), seq: 0, resolve: resolveCharacterStates });
  // These eviction, retry and fault cases require an initially empty cache.
  return { frame: { ...frame, size: 'small', perch: perched ? frame.perch : undefined }, folder, states: states.map(s => `stage-${s}`) };
}
export function run(frames, env = {}) {
  const r = spawnSync(build(), ['--stage-cache-dump'], { encoding: 'utf8', timeout: 90000, maxBuffer: 1 << 24,
    input: frames.map(f => JSON.stringify(f) + '\n').join(''),
    env: { PATH: '/usr/bin:/bin', SLEIGHT_CURSOR_TEST: '1', SLEIGHT_CURSOR_CHARACTERS_ROOT: bank(), CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, ...env }, killSignal: 'SIGKILL' });
  assertChildStatus(r, 0, r.stderr); return r.stdout.trim().split('\n').map(JSON.parse);
}
export function placementSequence(blockTop, variant = 'product') {
  const f = fixture({ baseCell: [192, 208] });
  const frame = { ...f.frame, size: 'stage', perch: { anchor: [96, 150], table: Object.fromEntries(
    ['perch', 'perch-peek', 'perch-hop', 'perch-point-left', 'perch-point-right', 'sleep', 'high-five', 'perch-wait', 'startle', 'jumping', 'running-right', 'running-left', 'error', 'handoff', 'paused']
      .map(k => [k, f.frame.table.idle])) } };
  const world = cards => ({ dumpWorld: { windows: [{ id: 7, pid: 42, frame: [200, 500, 1000, 350] }],
    displays: [{ frame: [0, 0, 1800, 1200], visible: [0, 30, 1800, 1140] }],
    person: [1500, 800, 100, 100], pointer: [1750, 1150], inputAge: 20, pointerAway: 10, cards } });
  const lines = [frame, { dumpLoadArt: true }];
  const kinds = ['click', 'type', 'key', 'scroll', 'drag', 'double', 'right'];
  for (let i = 0; i < 60; i++) {
    lines.push(world(blockTop && i % 3 === 0 ? [[200, 30, 1000, 500]] : []),
      { hand: 'act', nonce: frame.nonce, seq: i + 2, kind: kinds[i % kinds.length], pid: 42, windowId: 7,
        at: [700, 750], path: [[700, 750]], delayMs: 0, beats: 1 });
    for (let tick = 0; tick < 4; tick++) lines.push({ dumpAwaitArt: true }, { dumpClock: i + (tick + 1) * 0.2 });
  }
  lines.push({ dumpAwaitArt: true });
  const r = spawnSync(build(variant), ['--stage-dump'], { input: lines.map(x => JSON.stringify(x)).join('\n') + '\n',
    encoding: 'utf8', timeout: 90000, maxBuffer: 16 * 1024 ** 2, env: { PATH: '/usr/bin:/bin', SLEIGHT_CURSOR_TEST: '1',
      SLEIGHT_CURSOR_CHARACTERS_ROOT: bank(), CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }, killSignal: 'SIGKILL' });
  assertChildStatus(r, 0, r.stderr);
  return r.stdout.trim().split('\n').map(JSON.parse);
}
export function assertPlacementDecodes(rows, blockTop) {
  const last = rows.findLast(r => 'decodes' in r);
  assert.ok(last, 'placement must report cache counters');
  const draws = rows.filter(r => r.effect === 'stage');
  const used = [...new Set(draws.filter(r => !r.fallback).map(r => r.artSource))];
  assert.ok(used.length >= 2, JSON.stringify(used));
  if (blockTop) assert.ok(last.decodes <= 6, JSON.stringify({ used, ...last }));
  else {
    const allowed = ['stage-lie-reach', 'stage-lie-peek', 'stage-lie', 'stage-hang', 'stage-hang-peek'];
    assert.ok(used.every(state => allowed.includes(state)), 'unexpected seat art: ' + JSON.stringify(used));
    assert.equal(last.decodes, used.length, 'each used strip must decode exactly once');
    assert.equal(last.failed, 0, 'placement strip decodes must succeed');
    assert.equal(last.attempts, last.decodes, 'placement must not retry strip decodes');
  }
  assert.equal(last.evictions, 0);
  assert.ok(draws.every(r => ['edge-lie', 'corner-hang', 'edge-hang', 'floor-stand'].includes(r.seat.kind)));
  return { used, last };
}
