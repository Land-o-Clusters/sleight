// Browser-free stage renderer. Only trusted built-in designs are accepted.
import * as fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { CLIPS, PERCH_CLIPS, STAGE_CLIPS, lastAnchors } from './lib/poses.mjs';
import { STAGE_TOON_CLIPS, TOON_STAGE_SCALE } from './lib/toon-stage.mjs';
import { renderAnime } from './styles/anime.mjs';
import { renderPixel } from './styles/pixel.mjs';
import { renderPaper } from './styles/paper.mjs';
import { renderToon } from './styles/toon.mjs';
import { renderCritter, critterPose, durationFor, clipTiming, stageClips, stageWidth } from './rigs/critter.mjs';
import { decodePNG } from './lib/png.mjs';
import { encodeWebPLossless } from './lib/webp.mjs';
import { writePrivateFileAtomic } from './lib/atomic-private-file.mjs';
export const GENERATOR_VERSION = 1;
export const ORIGINAL_CAST = Object.freeze(['tsugi', 'shizu', 'bit', 'kit', 'yori', 'tab']);
export const EVERYDAY_CAST = Object.freeze(['mabel', 'biscuit', 'rudy', 'mo', 'dennis', 'nana', 'hal']);
export const CAST = Object.freeze([...ORIGINAL_CAST, ...EVERYDAY_CAST]);
export const styles = { anime: renderAnime, pixel: renderPixel, paper: renderPaper, toon: renderToon };
export const isCritter = D => D.style === 'toon' && Boolean(D.species);
export const renderPose = (D, clip, i, width = 192) => isCritter(D)
  ? renderCritter(D, critterPose(D, clip, i), { width })
  : styles[D.style](D, { ...clip.pose(i, { E: D.E ?? 1 }), clip: clip.name, frame: i }, { width });

export function critterStageBlock(D) {
  return { cell: { w: 384, h: 416 }, filter: 'linear', anchor: { x: 192, y: D.species === 'sloth' ? 128 : 372 },
    lie: stageWidth(D, 'stage-lie') === 320 ? { cell: { w: 640, h: 416 }, anchor: { x: 320, y: 282 } }
      : { anchor: { x: 192, y: D.species === 'sloth' ? 128 : 282 } },
    states: Object.fromEntries(stageClips().map(c => [c.name, {
      file: `stage/${c.name.slice(6)}.webp`, frames: c.frames, ms: clipTiming(D, c), loop: c.loop,
      ...D.species !== 'duck' && /stage-(hang|climb)/.test(c.name) ? { anchor: { x: 192, y: D.species === 'sloth' ? 128 : 146 } } : {},
    }])) };
}
export function stageBlock(D) {
  return isCritter(D) ? critterStageBlock(D) : D.style === 'toon' ? humanStageBlock(D) : stageManifest(D);
}

export function rasterCrop(bounds, cell, frames, budget, medium = false) {
  // One padded union across the animation keeps the paw fixed during frame changes.
  const axis = (lo, hi, limit) => {
    const start = Math.max(0, Math.min(...bounds.map(b => b[lo])) - 4);
    const end = Math.min(limit, Math.max(...bounds.map(b => b[hi])) + 5);
    const length = Math.max(192, end - start);
    return [Math.min(start, limit - length), length];
  };
  const [x, w] = axis('minX', 'maxX', cell.w), [y, h] = axis('minY', 'maxY', cell.h);
  for (const z of medium ? [1] : [2, 1.75, 1.5, 1.25, 1]) {
    const width = Math.ceil(w*z), height = Math.ceil(h*z);
    if (width <= 1024 && height <= 1024 && width * frames <= 4096 && width * height * frames <= budget)
      return [x, y, width, height, z];
  }
  return null;
}

// The caller owns a private temporary directory. This renderer never writes into the plugin or user bank.
export async function renderStage(id, output, { dense = false, medium = false } = {}) {
  if (!CAST.includes(id)) throw Error('Unknown built-in character');
  const D = (await import(`./cast/${id}.mjs`)).default, block = stageBlock(D);
  const clips = isCritter(D) ? stageClips() : D.style === 'toon' ? STAGE_TOON_CLIPS : STAGE_CLIPS;
  fs.mkdirSync(join(output, 'stage'), { mode: 0o700 });
  const nest = (svg, x, w, key) => svg.replace(/id="([^"]+)"/g, `id="${key}_$1"`).replace(/url\(#([^)]+)\)/g, `url(#${key}_$1)`)
    .replace(/^<svg[^>]*>/, `<svg x="${x}" y="0" width="${w}" height="416" viewBox="0 0 ${w / 2} 208">`);
  function rasterize(body, width, height) {
    const svg = join(output, 'render.svg'), png = join(output, 'render.png');
    fs.writeFileSync(svg, `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`, { mode: 0o600 });
    execFileSync('/usr/bin/sips', ['-s', 'format', 'png', svg, '--out', png], { stdio: 'pipe', timeout: 10000, maxBuffer: 65536, killSignal: 'SIGKILL' });
    fs.chmodSync(png, 0o600);
    return decodePNG(fs.readFileSync(png));
  }
  const priority = ['stage-think','stage-hang','stage-sit','stage-stand','stage-lie','stage-wait','stage-cheer'];
  const rank = c => priority.includes(c.name) ? priority.indexOf(c.name) : priority.length;
  const geometry = c => block.states[c.name].cell ?? (/^stage-(lie|lie-reach|lie-peek|sleep)$/.test(c.name) ? block.lie?.cell : undefined) ?? block.cell;
  const pixels = c => geometry(c).w * geometry(c).h * c.frames;
  let spare = 24_000_000 - clips.reduce((sum,c) => sum + pixels(c), 0);
  for (const c of [...clips].sort((a,b) => rank(a)-rank(b))) {
    const state = block.states[c.name], cell = geometry(c);
    const width = cell.w / 2;
    const body = Array.from({ length: c.frames }, (_, i) => nest(renderPose(D, c, i, width), i * cell.w, cell.w, `c${i}`)).join('');
    const image = rasterize(body, cell.w * c.frames, cell.h), checked = checkStagePixels(image, c.frames, cell.w, cell.h);
    if (checked.problems.length || checked.warnings.length) throw Error(`Stage pixels refused: ${c.name}`);
    if (D.style !== 'toon' && (c.name === 'stage-point' || c.name === 'stage-cheer')) {
      renderPose(D, c, c.name === 'stage-cheer' ? 1 : c.frames - 1, width);
      const a = lastAnchors[c.name === 'stage-point' ? 'tip.r' : 'hand.r'];
      state.hotspot = { x: Math.round(a[0] * 2), y: Math.round(a[1] * 2) };
    }
    let outputImage = image;
    if (dense && block.filter === 'linear') {
      const crop = rasterCrop(checked.bounds, cell, c.frames, spare + pixels(c), medium);
      if (crop) {
        const [x,y,w,h,z] = crop;
        let candidate;
        if (z === 1) {
          // Medium already has one source pixel per backing pixel. Copy the checked rows verbatim.
          candidate = { width: w * c.frames, height: h, data: Buffer.alloc(w * c.frames * h * 4) };
          for (let i = 0; i < c.frames; i++) for (let row = 0; row < h; row++) {
            const start = ((y + row) * image.width + i * cell.w + x) * 4;
            candidate.data.set(image.data.subarray(start, start + w * 4), (row * candidate.width + i * w) * 4);
          }
        } else {
          const packed = Array.from({ length: c.frames }, (_, i) =>
            `<svg x="${i*w}" width="${w}" height="${h}" viewBox="${x} ${y} ${w/z} ${h/z}">${nest(renderPose(D,c,i,width),0,cell.w,'c'+i)}</svg>`).join('');
          candidate = rasterize(packed, w * c.frames, h);
        }
        const check = checkStagePixels(candidate, c.frames, w, h);
        if (!check.problems.length && !check.warnings.length) {
          outputImage = candidate;
          state.crop = crop;
          spare += pixels(c) - w*h*c.frames;
        }
      }
    }
    const bytes = encodeWebPLossless(outputImage);
    if (bytes.length > 4 * 1024 ** 2) throw Error('Stage strip size exceeded');
    writePrivateFileAtomic(join(output, state.file), bytes);
  }
  fs.unlinkSync(join(output, 'render.svg')); fs.unlinkSync(join(output, 'render.png'));
  writePrivateFileAtomic(join(output, 'stage.json'), JSON.stringify(block));
  return block;
}
export function stageManifest(D) {
  const states={};
  for(const c of STAGE_CLIPS) {
    const state={file:`stage/${c.name.slice(6)}.webp`,frames:c.frames,ms:[...c.ms],loop:c.loop};
    // Sit and hang anchor at the surface they touch, rather than at the standing feet.
    if(c.pose(0).stage.posture==='sit') state.anchor={x:192,y:284};
    if(c.pose(0).stage.posture==='hang') state.anchor={x:192,y:D.style==='pixel'?44:40};
    states[c.name]=state;
  }
  return {cell:{w:384,h:416},filter:D.style==='pixel'?'nearest':'linear',anchor:{x:192,y:392},
    lie:{cell:{w:640,h:416},anchor:{x:320,y:300}},states};
}
export function checkStagePixels(img,frames,w,h) {
  const problems=[],warnings=[],bounds=[];
  if(img.width!==frames*w||img.height!==h) return {problems:['wrong strip geometry'],warnings,bounds};
  for(let f=0;f<frames;f++) {
    let visible=0,opaque=0,edge=0,minX=w,minY=h,maxX=-1,maxY=-1;
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const a=img.data[(y*img.width+f*w+x)*4+3];
      if(a) visible++; if(a===255) opaque++;
      if(a>8) {minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);if(x===0||y===0||x===w-1||y===h-1) edge++;}
    }
    if(visible<50) problems.push(`f${f}: ${visible} visible pixels`);
    if(opaque/(w*h)>=0.95) problems.push(`f${f}: 95% opaque`);
    if(edge) warnings.push(`f${f}: ${edge} edge pixels`);
    bounds.push({frame:f,minX,minY,maxX,maxY,visible});
  }
  return {problems,warnings,bounds};
}
export function humanStageBlock(D) {
  const z = TOON_STAGE_SCALE;
  return { cell: { w: 192 * z, h: 208 * z }, filter: 'linear', anchor: { x: 96 * z, y: 196 * z }, states: Object.fromEntries(STAGE_TOON_CLIPS.map(c => {
    const wide = c.wide && D.kind !== 'nana';
    let hotspot;
    if (c.name === 'stage-point' || c.name === 'stage-cheer') {
      renderToon(D, { ...c.pose(c.frames - 1, { E: D.E }), clip: c.name, frame: c.frames - 1 });
      const hand = c.name === 'stage-cheer' ? lastAnchors['hand.r'] : ['hand.l', 'hand.r'].map(n => lastAnchors[n]).sort((a, b) => Math.abs(b[0] - 96) - Math.abs(a[0] - 96))[0];
      hotspot = { x: Math.round(hand[0] * z), y: Math.round(hand[1] * z) };
    }
    return [c.name, { file: `stage/${c.name.slice(6)}.webp`, frames: c.frames, ms: c.ms, loop: c.loop, ...hotspot ? { hotspot } : {},
      ...wide ? { cell: { w: 320 * z, h: 208 * z }, anchor: { x: 160 * z, y: 143 * z } } : /lie|sleep|sit|think|wait|cheer|paused/.test(c.name) ? { anchor: { x: 96 * z, y: D.seat * z } } : {} }];
  })) };
}
export function manifestForCritter(D) {
  const states = {};
  for (const c of [...CLIPS, ...PERCH_CLIPS]) for (const name of c.states) states[name] = {
    ...c.sheet === 'sheet' ? {} : {sheet:c.sheet}, row:c.row, start:c.start??0, frames:c.frames,
    ms:clipTiming(D,c), loop:c.loop,
  };
  states.move = {dir16:{rowA:9,rowB:10}}; states.look = {dir16:{rowA:9,rowB:10}};
  states.jumping = {row:4,frames:5,ms:durationFor(D,[140,140,140,140,280]),loop:false};
  // The paused state reuses the seated sleep cells; stage has its own mug strip.
  states.paused = {...states.sleep};
  return {format:'sleight-character',version:1,id:D.id,name:D.name,description:D.description,author:D.author,license:D.license,
    sheet:'sheet.png',extra:'extra.webp',frame:{w:192,h:208},grid:{cols:8,rows:11},scale:0.5,
    anchor:{x:96,y:D.species==='sloth'?64:186},hotspot:{x:96,y:104},perch:{anchor:{x:96,y:D.seat},sheet:'perch.webp'},states};
}
export function checkCells(img, cells, w=192, h=208, cols=img.width/w) {
  const problems=[], warnings=[], used=new Set(cells.map(c=>(c.row??0)*cols+(c.col??0)));
  for (let row=0;row<img.height/h;row++) for(let col=0;col<cols;col++) {
    let visible=0,opaque=0,edge=0;
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const a=img.data[((row*h+y)*img.width+col*w+x)*4+3];
      if(a>0) visible++; if(a===255) opaque++;
      if(a>8 && (x===0||y===0||x===w-1||y===h-1)) edge++;
    }
    const at=`r${row}c${col}`;
    if(used.has(row*cols+col)) {
      if(visible<50) problems.push(`${at}: ${visible} visible pixels`);
      if(opaque/(w*h)>=0.95) problems.push(`${at}: 95% opaque`);
      if(edge) warnings.push(`${at}: ${edge} edge pixels`);
    } else if(visible) problems.push(`${at}: unused cell has ink`);
  }
  return {problems,warnings,cells:cells.length};
}
