import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { builtinCharactersDirectory, checkBuiltinCharacter, resolveCharacterStates } from '../../plugins/sleight/lib/hand/character.mjs';
import { characterFrame } from '../../plugins/sleight/lib/hand/character-frame.mjs';

export function builtinFrame(id, builtinRoot = builtinCharactersDirectory()) {
  const frame = characterFrame(checkBuiltinCharacter(id, { builtinRoot }), { nonce: 'a'.repeat(64), seq: 0, resolve: resolveCharacterStates });
  // Never send strips. Only the native loader can synthesize the rig's stage entries.
  delete frame.stage;
  return frame;
}

export function rigPack(id, work) {
  const pack = checkBuiltinCharacter(id);
  const source = builtinCharactersDirectory(), root = work ? join(work, 'characters') : source;
  if (work) {
    mkdirSync(join(root, 'rigs'), { recursive: true, mode: 0o700 });
    cpSync(join(source, id), join(root, id), { recursive: true });
    for (const file of ['manifest.json', 'rigs/pins.json', 'rigs/' + id + '.json'])
      copyFileSync(join(source, file), join(root, file));
  }
  const frame = builtinFrame(id, root);
  const path = join(root, 'rigs', id + '.json');
  const stat = lstatSync(path);
  if (realpathSync(path) !== path || !stat.isFile() || stat.size > 524288) throw Error('invalid package rig');
  const bytes = readFileSync(path);
  if (JSON.parse(bytes).id !== id) throw Error('wrong rig id');
  const identity = { kind: 'rig', id, sha256: createHash('sha256').update(bytes).digest('hex') };
  if (identity.sha256 !== pack.rigPin) throw Error('unregistered or mismatched package rig');
  return { frame, identity, env: { SLEIGHT_CURSOR_TEST: '1', SLEIGHT_BUILTIN_CHARACTERS: root } };
}

// Observe the production manifest reader and main-queue attachment in the disposable copy.
export function instrumentRig(source, { id, sha256 }) {
  if (!/^[a-z0-9-]+$/.test(id) || !/^[a-f0-9]{64}$/.test(sha256)) throw Error('invalid rig pin');
  const load = '(live.rig, live.rigWarning) = CharacterRig.bundled(frame)\n        let result = check(live, cancelled: cancelled)';
  const draw = 'add(layer, "contents", frames ?? [], cellTimes, discrete: true)';
  if (source.split(load).length !== 2 || source.split(draw).length !== 2)
    throw Error('missing or changed CharacterRig playback seams');
  return source.replace(load, load + `
        if let pin = result.character?.frame.rig?.digest {
            stageBenchJSON(["rigLoaded": frame.id, "seq": frame.seq, "hadStage": frame.stage != nil, "pin": pin])
        }`)
    .replace(draw, draw + `
                if Thread.isMainThread, let frames = frames, !frames.isEmpty, frames.count == cells.count, layer.contents != nil {
                    stageBenchJSON(["rigDrawn": character.frame.id, "seq": character.frame.seq, "cells": frames.count])
                }`);
}

export function verifyRig({ character, rigProof: { loads, draws, sequences } }) {
  if (sequences.length !== 3 || loads.length !== sequences.length ||
      sequences.some((seq, i) => !Number.isSafeInteger(seq) || (i && seq <= sequences[i-1]) ||
        loads[i].seq !== seq || loads[i].rigLoaded !== character.id ||
        loads[i].pin !== character.sha256 || loads[i].hadStage !== false))
    throw Error('missing pinned SpriteCharacter.load receipt');
  if (sequences.some(seq => !draws.some(d => d.seq === seq && d.rigDrawn === character.id && d.cells > 0)))
    throw Error('missing rig layer contents');
}
