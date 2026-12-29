// Scripted host playback. Never launch a host on the operator's Mac.
import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { buildStageBench, jsonChild, prepareStageCharacter, stageWire } from './stage-live.mjs';
import { characterEnv } from './synthetic-character.mjs';
import { prepareMabel } from './check4-build.mjs';
import { rigPack, verifyRig } from './cloud-rig.mjs';
import { handCommand } from '../../plugins/sleight/lib/hand/command.mjs';
import { createCharacterStageCache } from '../../plugins/sleight/lib/hand/character-stage.mjs';
import { readHandConfig } from '../../plugins/sleight/lib/hand/settings.mjs';

// [cue, target, hold ms]. Preserve the same order and dwell times for both takes.
export const script = [
  ['aim', 0, 850], ['click', 0, 950], ['thinking', 0, 1400], ['scroll', 1, 1400],
  // End the browser turn. A scroll after a click protects that whole window until turn end.
  ['done', 1, 1250], ['open_file', 2, 1300], ['type', 2, 1700], ['setValue', 3, 1500], ['waiting', 3, 1400],
  ['approach', 3, 550], ['takeover', 3, 900], ['quiet', 3, 8350], ['thinking', 2, 1450],
  ['error', 2, 1500], ['aim', 0, 800], ['click', 0, 1000], ['done', 0, 1500],
  ['resize', 2, 1500], ['restore', 2, 1350], ['approach', 2, 700], ['handback', 2, 1800],
];

export function targets({ windows, pid }) {
  return [[0, .18, .16], [0, .76, .22], [1, .23, .29], [1, .73, .67]].map(([i, u, v]) => {
    const { id, bounds: [x, y, w, h] } = windows[i];
    const at = [Math.round(x + u*w), Math.round(y + v*h)];
    return { pid, windowId: id, at, windowRect: [x,y,w,h], rect: [at[0]-30,at[1]-15,60,30] };
  });
}

// open_file is a window change with a thinking status. The v1 wire has no open_file act.
// setValue uses the planner's type kind with only the constant write marker.
export function line(wire, cue, target) {
  // Like seedFixture, let the host observe window geometry at admission. The diagram
  // snapshot can differ by a point on the VM and is not a fresh action measurement.
  const { pid, windowId, at, rect } = target;
  const point = { pid, windowId, at, rect };
  if (cue === 'aim') return wire.aim({ ...point, kind: 'click' });
  if (['click','scroll','type','setValue'].includes(cue)) {
    const kind = cue === 'setValue' ? 'type' : cue;
    const act = wire.act({ ...point, kind, beats: kind === 'type' ? 4 : 1 });
    return cue === 'setValue' ? JSON.stringify({ ...JSON.parse(act), detail: 'setValue' }) + '\n' : act;
  }
  return wire.status({ ...point, state: cue === 'open_file' ? 'thinking' : cue });
}

export function diagram(layout, points, events) {
  const [, , width, height] = layout.display;
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" font-family="sans-serif" font-size="18">`];
  layout.windows.forEach(({ bounds: [x,y,w,h] }, i) => {
    parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${['#f2f5fa','#dde6ee','#c4d3dc'][i]}" stroke="#324866"/>`,
      `<text x="${x+12}" y="${y+24}">${['Browser','Editor','Terminal · front'][i]}</text>`);
  });
  points.forEach(({ at: [x,y] }, i) => parts.push(`<circle cx="${x}" cy="${y}" r="7" fill="#057158"/><text x="${x+12}" y="${y+5}">T${i+1}</text>`));
  const path = events.filter(e => e.moved).map(e => e.pointer);
  parts.push(`<polyline points="${path.map(p => p.join(',')).join(' ')}" fill="none" stroke="#a3311a" stroke-dasharray="6 5"/>`);
  const visits = new Map();
  path.forEach(([x,y], i) => {
    const key = [Math.round(x),Math.round(y)].join(',');
    if (!visits.has(key)) visits.set(key, {x,y,steps:[]});
    visits.get(key).steps.push(i+1);
  });
  for (const {x,y,steps} of visits.values()) {
    parts.push(`<circle cx="${x}" cy="${y}" r="7" fill="#a3311a"/><text x="${x>width-130?x-115:x+10}" y="${y<36?y+24:y-10}">Pointer ${steps.join(', ')}</text>`);
  }
  return parts.join('\n') + '</svg>\n';
}

export async function withCapture(path, request, run) {
  async function change(capture) {
    if (handCommand(['capture', capture], { path, env: {}, out() {} }) || readHandConfig(path).capture !== capture)
      throw Error('settings readback failed: ' + capture);
    const check = await request({ capture });
    if (check.capture !== capture || !check.sharingVerified) throw Error('panel readback failed: ' + capture);
    return { capture, panelID: check.panelID, hostMs: check.hostMs, sharingVerified: true };
  }
  let visible, result, hidden;
  try { visible = await change('visible'); result = await run(); }
  finally { hidden = await change('hidden'); }
  return { ...result, visible, hidden };
}

export function syncFrames(rows, observations) {
  let index = 0;
  return rows.filter(r => r.frame).map(({ frame, hostMs, ptsMs }) => {
    while (observations[index+1]?.hostMs <= hostMs) index++;
    if (!observations[index] || observations[index].hostMs > hostMs) throw Error('missing initial observation');
    return { frame, hostMs, ptsMs, observation: index };
  });
}

async function take(binary, recorder, pack, size, dir) {
  const host = jsonChild(binary, ['--stage-bench', '--hand'], pack.env ?? characterEnv(pack.root));
  const sequences = [];
  const request = args => host.request({ bench: 'cloud', ...args });
  const wire = stageWire(undefined, { size });
  async function load(next) {
    const from = host.rows.length;
    const frame = { ...JSON.parse(wire.character(pack.frame)), size: next, stageAttention: true };
    sequences.push(frame.seq);
    host.write(JSON.stringify(frame) + '\n');
    await host.wait(r => r.characterReady, 90000, from);
  }
  try {
    await host.wait(r => r.ready);
    await request({ layout: true });
    await load(size);
    // Let AppKit finish its initial frame changes before taking the diagram snapshot.
    // Leave later window changes and all resulting protection decisions visible.
    await sleep(1200);
    const layout = await request({ geometry: true }), points = targets(layout);
    if (host.pid !== layout.pid || layout.capture !== 'hidden') throw Error('unexpected initial state');
    const evidence = await withCapture(join(dir, 'hand.json'), request, async () => {
      const observations = [{ ...await request({}), cue: 'start', moved: true }];
      const movie = jsonChild(recorder, [String(host.pid), binary, join(dir, size + '.mp4'), ...layout.windows.map(w => String(w.id))]);
      try {
        const stream = await movie.wait(r => r.ready);
        // SCK can remain idle until a panel draws. Never gate the first cue on its own pixels.
        let requested = size;
        for (const [cue, i, ms] of script) {
          const target = points[i];
          let pointer;
          if (cue === 'approach') {
            const seat = observations.findLast(o => o.box);
            if (!seat) {
              const q = await host.request({ bench: 'query' });
              console.error('No visible seat', layout.windows, observations.at(-1), q.hideReasonCounts, q.callMonitor, q.usableFrame);
              throw Error('no seat before pointer approach');
            }
            const [x,y,w,h] = seat.box;
            pointer = [x+w/2, y+h/2];
          } else if (cue === 'takeover') {
            const [x,y,w,h] = layout.windows[2].bounds;
            pointer = [x+w/2, y+h/2];
          } else if (cue === 'resize' || cue === 'restore') {
            requested = cue === 'restore' ? size : size === 'stage' ? 'medium' : 'stage';
            await load(requested);
            host.write(line(wire, 'aim', target));
          } else if (cue !== 'quiet') host.write(line(wire, cue, target));
          const until = performance.now() + ms;
          let first = true;
          do {
            const sample = await request(first && pointer ? { pointer } : {});
            if (!sample.sharingVerified || sample.capture !== 'visible') throw Error('capture policy drift');
            observations.push({ ...sample, cue, target: i+1, requested, moved: !!pointer && first, onset: first });
            first = false;
            await sleep(32);
          } while (performance.now() < until);
          const last = observations.at(-1);
          if (cue === 'setValue' && last.detail !== 'setValue') throw Error('missing setValue PerchEvent');
          console.log(size, cue, last.seat ?? last.hide, last.size, last.pose, last.wideCount, last.installs, last.foreignCoverCount);
        }
        movie.write('stop\n');
        const finish = await movie.wait(r => r.finished, 30000);
        const frames = syncFrames(movie.rows, observations);
        if (frames.length !== finish.frames || !observations.some(o => o.pose && o.shown)) throw Error('missing video or poses');
        return { stream, finish, observations, frames };
      } finally { if ((await movie.close()).code !== 0) console.error('movie process failed'); }
    });
    const origin = evidence.frames[0].hostMs;
    if (pack.identity.kind === 'rig') {
      evidence.rigProof = { sequences, loads: host.rows.filter(r => r.rigLoaded), draws: host.rows.filter(r => r.rigDrawn) };
      verifyRig({ character: pack.identity, rigProof: evidence.rigProof });
      console.log(size, 'pinned rig loads', evidence.rigProof.loads, 'layer installs', evidence.rigProof.draws.length);
    }
    for (const o of evidence.observations) o.tMs = o.hostMs - origin;
    writeFileSync(join(dir, size+'.json'), JSON.stringify({ size, character: pack.identity, layout, points, ...evidence }, null, 2));
    writeFileSync(join(dir, size+'.svg'), diagram(layout, points, evidence.observations));
    console.log(size, evidence.finish, evidence.hidden);
  } finally { if ((await host.close()).code !== 0) console.error('host process failed'); }
}

export function cloudCheckout(cwd, home, accountHome) {
  return home === accountHome && cwd === join(home, 'agent/repos/sleight-dev');
}

async function main() {
  if (process.platform !== 'darwin' || !cloudCheckout(process.cwd(), homedir(), userInfo().homedir)) throw Error('cloud Mac only');
  const work = realpathSync(mkdtempSync('/private/tmp/sleight-cloud-'));
  try {
    const recorder = join(work, 'movie');
    await promisify(execFile)('/usr/bin/xcrun', ['swiftc', 'bench/hand/cloud-movie.swift', '-o', recorder], { timeout: 180000, killSignal: 'SIGKILL' });
    const mode = process.argv[2] ?? 'raster';
    let pack;
    if (mode.startsWith('rig-')) pack = rigPack(mode.slice(4), work);
    else if (mode === 'raster') {
      const cache = createCharacterStageCache({ root: join(work, 'stage-cache'), timeoutMs: 180000 });
      const mabel = await prepareMabel(work, { cache });
      pack = { ...prepareStageCharacter(work, mabel.folder), identity: mabel.identity };
    } else if (/^raster-[a-z0-9-]+$/.test(mode)) {
      pack = prepareStageCharacter(work, join('bench/hand/cloud-imports', mode.slice(7)));
    } else throw Error('invalid recording mode');
    const binary = await buildStageBench(work, { cloudRecording: true, cloudRig: pack.identity.kind === 'rig' ? pack.identity : undefined });
    mkdirSync('recordings');
    for (const size of ['medium', 'stage']) await take(binary, recorder, pack, size, work);
    for (const size of ['medium','stage']) for (const ext of ['json','svg','mp4'])
      copyFileSync(join(work, size+'.'+ext), join('recordings', size+'.'+ext));
  } finally { rmSync(work, { recursive: true, force: true }); }
}
if (import.meta.main) await main();
