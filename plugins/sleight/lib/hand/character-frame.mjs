// The hand host's character frame, from VC3's installed snapshot (loadCharacter(folder, { installed: true })). It reads no
// files and decodes nothing. The caller passes VC3's resolveCharacterStates as `resolve`, so this module has no import of
// character.mjs.
import { isAbsolute, join } from 'node:path';
import { characterSizeValid } from './settings.mjs';

// The host's caps: 8 columns of at most 192 px, 11 rows of at most 208 px (13.4 MiB decoded per sheet).
export const SPRITE_LIMITS = Object.freeze({ sheet: Object.freeze({ width: 1536, height: 2288 }), cell: Object.freeze({ width: 192, height: 208 }) });
// R3 1.4: horizontal glides over 60 px play the running rows. 100 is any distance past that threshold.
const FAR = 100;

/** Build once after host spawn, using the host's nonce and shared increasing sequence counter. Throws when the host would
 * refuse the character's size, so the wizard and the doctor can say so. */
export function characterFrame(character, { nonce, seq, resolve, perch = true, size, stageAttention }) {
  const { manifest: m, folder, sheets } = character;
  if (!/^[0-9a-f]{64}$/.test(nonce) || !Number.isSafeInteger(seq) || seq < 0 || !isAbsolute(folder)) throw Error('Invalid character frame identity');
  if (typeof resolve !== 'function') throw Error('characterFrame needs VC3 resolveCharacterStates as resolve');
  if (size !== undefined && !characterSizeValid(size) || stageAttention !== undefined && typeof stageAttention !== 'boolean') throw Error('Invalid character size options');
  const { sheet: capSheet, cell: capCell } = SPRITE_LIMITS;
  if (m.frame.w > capCell.width || m.frame.h > capCell.height) throw Error(`Character cells over ${capCell.width}x${capCell.height} are too large to draw`);
  for (const s of Object.values(sheets)) {
    if (s.width > capSheet.width || s.height > capSheet.height) throw Error(`Character sheets over ${capSheet.width}x${capSheet.height} are too large to draw`);
  }
  const key = s => s.sheet === m.extra ? 'extra' : m.perch?.sheet && s.sheet === m.perch.sheet ? 'perch' : 'sheet';
  const lookSheet = m.states.look?.sheet === 'extra' ? 'extra' : 'sheet';
  const entry = s => {
    const size = [sheets[key(s)].width, sheets[key(s)].height];
    // A scroll state without its own art shows the look pose up (scroll-up) or down (scroll-down).
    if (s.look) {
      return { sheet: lookSheet, row: s.look.row, frames: [s.look.start], ms: [160], loop: false, flip: s.flip === 'h',
        hotspot: [s.hotspot.x, s.hotspot.y], size: [sheets[lookSheet].width, sheets[lookSheet].height], scale: m.scale };
    }
    return { sheet: key(s), row: s.row,
      // Explicit columns preserve imported starts and double-click repeats without copying the atlas.
      frames: Array.from({ length: s.frames * (s.repeat ?? 1) }, (_, i) => s.start + i % s.frames),
      ms: Array.from({ length: s.frames * (s.repeat ?? 1) }, (_, i) => s.ms[i % s.frames]),
      loop: s.loop, flip: s.flip === 'h', hotspot: [s.hotspot.x, s.hotspot.y], size, scale: m.scale,
      ...s.then ? { then: s.then } : {} };
  };
  const table = Object.fromEntries(character.resolved.map(s => [s.state, entry(s)]));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // Only direction-sensitive entries get variants. No JS runs on each glide.
  for (let direction = 0; direction < 16; direction++) {
    const heading = direction * 22.5, near = resolve(m, { heading }), far = resolve(m, { heading, distance: FAR });
    for (const s of near) {
      if (!['move', 'aim', 'drag-carry'].includes(s.state)) continue;
      const value = entry(s);
      if (!same(value, table[s.state])) table[`${s.state}@${direction}`] = value;
      const travel = far.find(f => f.state === s.state);
      if (s.state !== 'aim' && travel && !same(entry(travel), value)) table[`${s.state}-far@${direction}`] = entry(travel);
    }
  }
  const frame = { hand: 'character', nonce, seq, id: m.id, sheet: join(folder, m.sheet), extra: m.extra ? join(folder, m.extra) : null,
    cell: [m.frame.w, m.frame.h], table,
    ...size !== undefined ? { size } : {}, ...stageAttention === false ? { stageAttention } : {} };
  // Perch mode (A2): the seat point and the complete perch table, the third sheet, and the lines block. The host uses them
  // only with perch and lines on; it draws lines and does nothing else with them.
  // perch: false (the setting is off) leaves the perch sheet and table out, so the host never decodes or checks them.
  if (character.perch && perch) {
    const p = character.perch, wire = s => ({ sheet: key(s), row: s.row, frames: s.columns, ms: s.ms, loop: s.loop, flip: s.flip === 'h',
      hotspot: [s.hotspot.x, s.hotspot.y], size: [sheets[key(s)].width, sheets[key(s)].height], scale: m.scale });
    frame.perch = { anchor: [p.anchor.x, p.anchor.y], table: Object.fromEntries(Object.entries(p.states).map(([k, s]) => [k, wire(s)])) };
    frame.perchSheet = m.perch?.sheet ? join(folder, m.perch.sheet) : null;
  }
  if (m.lines) frame.lines = m.lines;
  if (m.stage && character.stage && perch) {
    const fallbackWire = s => ({ sheet: key(s), row: s.row, frames: s.columns, ms: s.ms, loop: s.loop, flip: s.flip === 'h',
      hotspot: [s.hotspot.x, s.hotspot.y], size: [sheets[key(s)].width, sheets[key(s)].height], scale: m.scale });
    frame.stage = { ...character.stageKey ? { cache: character.stageKey } : {}, table: Object.fromEntries(Object.entries(character.stage.states).map(([name, s]) => [name, {
      fallback: s.fallback.state, art: fallbackWire(s.fallback),
      ...s.file ? { file: join(character.stageFolder ?? folder, s.file), ...character.stagePins ? { sha256: character.stagePins[s.file] } : {}, cell: [s.cell.w, s.cell.h], anchor: [s.anchor.x, s.anchor.y],
        hotspot: [s.hotspot.x, s.hotspot.y], frames: s.frames, ms: s.ms, loop: s.loop, flip: s.flip,
        ...s.crop ? { crop: s.crop } : {}, filter: s.filter, next: s.next } : {},
    }])) };
  }
  if (Buffer.byteLength(JSON.stringify(frame)) > 32768) throw Error('Character frame exceeds 32 KiB');
  return frame;
}
