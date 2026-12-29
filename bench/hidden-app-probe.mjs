// unhide20 live probe (D226). It compiles the driver from this checkout, opens a file of its own in TextEdit through
// sleight-mcp and clicks a position read from a picture. Then Glide sends Cmd+H, which hides TextEdit: the app has to be
// shown again without ever coming to the front, the next read and a typed word have to work, and the word is undone.
// Last, TextEdit is hidden by the probe itself before a second Cmd+H, and has to stay hidden.
// It starts only when TextEdit isn't running, on the owner's saved approval for it, and answers no card.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { screenshotFrame } from '../plugins/sleight/lib/relay.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const SHOWN = /showed it again/, HIDDEN = /the app is hidden|The app is hidden/;
const TEXTEDIT = 'com.apple.TextEdit', LINE = 4;
// Capitals and digits only: a dot over a letter would look like a line of its own.
export const content = Array.from({ length: 8 }, (_, i) => `ROW ${i + 1} ABCDEFGH 12345678 KLMNOPQR`).join('\n') + '\n';

// An 8 or 16 bit RGB or RGBA PNG without interlacing, which is what a capture encodes.
export function decodePng(bytes) {
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20), depth = bytes[24], type = bytes[25];
  if (![8, 16].includes(depth) || ![2, 6].includes(type) || bytes[28] !== 0) throw Error(`PNG_KIND ${depth} ${type}`);
  const data = [];
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at))
    if (bytes.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  const raw = inflateSync(Buffer.concat(data)), step = (type === 6 ? 4 : 3) * depth / 8, stride = width * step;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x, a = x >= step ? pixels[i - step] : 0, b = y ? pixels[i - stride] : 0,
        c = x >= step && y ? pixels[i - stride - step] : 0, p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const add = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      pixels[i] = raw[y * (stride + 1) + 1 + x] + add;
    }
  }
  // The first byte of each channel is its high byte at 16 bits.
  return { width, height, rgb: (x, y) => [0, 1, 2].map(channel => pixels[y * stride + x * step + channel * depth / 8]) };
}

// The lines of ink inside a box of the picture: pixels unlike its usual brightness, in light or dark.
export function textRows(picture, [left, top, width, height]) {
  const light = (x, y) => picture.rgb(x, y).reduce((sum, value) => sum + value, 0) / 3;
  const x0 = Math.max(0, Math.ceil(left) + 2), x1 = Math.min(picture.width, Math.floor(left + width) - 2);
  const y0 = Math.max(0, Math.ceil(top) + 2), y1 = Math.min(picture.height, Math.floor(top + height) - 2);
  const samples = [];
  for (let y = y0; y < y1; y += 3) for (let x = x0; x < x1; x += 3) samples.push(light(x, y));
  const usual = samples.sort((a, b) => a - b)[samples.length >> 1], rows = [];
  for (let y = y0; y < y1; y++) {
    let first = -1, last = -1;
    for (let x = x0; x < x1; x++) if (Math.abs(light(x, y) - usual) > 80) { if (first < 0) first = x; last = x; }
    if (first < 0) continue;
    const row = rows.at(-1);
    if (row?.bottom === y - 1) Object.assign(row, { bottom: y, left: Math.min(row.left, first), right: Math.max(row.right, last) });
    else rows.push({ top: y, bottom: y, left: first, right: last });
  }
  return rows.filter(row => row.bottom - row.top >= 4);
}

// sleight-mcp over its own pipe. An approval card is declined: this run rests on the owner's saved one.
export function client(proc) {
  const pending = new Map();
  let next = 0;
  const send = message => proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  proc.stdin.on('error', () => {});
  createInterface({ input: proc.stdout }).on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method === 'elicitation/create') {
      console.log('A card was asked for and declined.');
      send({ id: message.id, result: { action: 'decline' } });
    } else if (message.method && message.id !== undefined) send({ id: message.id, error: { code: -32601, message: 'No client prompt' } });
    else pending.get(message.id)?.(message);
  });
  const request = (method, params, ms = 40000) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('NO_ANSWER ' + (params.name ?? method))); }, ms);
    pending.set(id, message => {
      clearTimeout(timer); pending.delete(id);
      resolve(message.result ?? { isError: true, content: [{ type: 'text', text: message.error?.message ?? 'no result' }] });
    });
    send({ id, method, params });
  });
  return {
    async start() {
      await request('initialize', { protocolVersion: '2025-06-18', capabilities: { elicitation: { form: {} } },
        clientInfo: { name: 'claude-code', version: '1' } });
      send({ method: 'notifications/initialized' });
    },
    call: (name, args) => request('tools/call', { name, arguments: args }),
    async close() {
      if (proc.exitCode !== null || proc.signalCode) return;
      const exited = once(proc, 'exit');
      proc.stdin.end();
      const soft = setTimeout(() => proc.kill('SIGTERM'), 4000), hard = setTimeout(() => proc.kill('SIGKILL'), 6000);
      await exited;
      clearTimeout(soft);
      clearTimeout(hard);
    },
  };
}

const textOf = result => (result.content ?? []).map(item => item.type === 'text' ? item.text : `[${item.type}]`).join('\n');

// Everything from open_file to the last answer. textedit() is the helper's reading of TextEdit. Returns what did not hold.
export async function drive({ relay, textedit, watch, path, print, check, pause = sleep }) {
  const failures = [];
  const expect = (holds, what) => { if (!holds) failures.push(what); };
  async function ask(label, tool, args) {
    check();
    const result = await relay.call(tool, args), text = textOf(result);
    print(`\n----- ${label}${result.isError ? ' (error)' : ''} -----\n${text}`);
    return { result, text };
  }
  const js = (label, code) => ask(label, 'js', { code, timeout_ms: 20000 });

  const opened = await ask('open_file', 'open_file', { app: 'TextEdit', path });
  let handle = /(?:Window handle|Handle): `(__sleightOpenedApp\d+)`/.exec(opened.text)?.[1], retried = false;
  if (opened.result.isError || !handle) {
    // The file can be open all the same. TextEdit wasn't running before this run, so a lone window of ours is that one.
    const state = textedit('state');
    print(`\nTextEdit after open_file ${JSON.stringify(state)}`);
    if (state.ours !== 1 || state.windows !== 1) return ['open_file gave no window handle, and our file is not open'];
    const again = await js('getApp on the same window, after the failed open', `var retried = await cua.getApp("${TEXTEDIT}");`);
    if (again.result.isError) return ['open_file failed, and so did getApp on its window'];
    handle = 'retried';
    retried = true;
  }
  const shot = await js('picture', `await ${handle}.getScreenshot({format:"png", scale:"point"});`);
  const frame = screenshotFrame(shot.result.content ?? []), image = shot.result.content?.find(item => item.type === 'image');
  const before = textedit('state');
  print(`\nTextEdit before the click ${JSON.stringify(before)}`);
  if (!frame || !image || !before.area) failures.push('no readable line under the picture, or no text area');
  else {
    const picture = decodePng(Buffer.from(image.data, 'base64'));
    const { x: left, y: top } = frame.windowBounds, [ax, ay, aw, ah] = before.area;
    const rows = textRows(picture, [(ax - left) * frame.scaleX, (ay - top) * frame.scaleY, aw * frame.scaleX, ah * frame.scaleY]);
    print(`picture ${picture.width}x${picture.height}, ${rows.length} lines of text in it, line ${LINE + 1} at ${JSON.stringify(rows[LINE])}`);
    if (rows.length !== 8) failures.push(`the picture shows ${rows.length} lines of text, not 8`);
    else {
      const row = rows[LINE], at = [Math.round((row.left + row.right) / 2), Math.round((row.top + row.bottom) / 2)];
      await js('click', `await ${handle}.click([${at}]);`);
      let after;
      for (let i = 0; i < 10; i++) {
        after = textedit('state');
        if (after.caret && after.caret[0] !== before.caret?.[0]) break;
        await pause(100);
      }
      const point = [left + at[0] / frame.scaleX, top + at[1] / frame.scaleY], box = after.character;
      const line = after.caret ? content.slice(0, after.caret[0]).split('\n').length - 1 : -1;
      print(`\nclick: picture position ${at}, on the screen ${point}; caret ${JSON.stringify(after.caret)} on line ${line + 1}, ` +
        `its character at ${JSON.stringify(box)}`);
      // Down: the clicked line. Across: within one character of the caret.
      expect(line === LINE && after.caret[1] === 0 && box && point[1] >= box[1] - 1 && point[1] <= box[1] + box[3] + 1 &&
        Math.abs(point[0] - box[0]) <= box[2] + 1, 'the caret is not where the picture position says');
    }
  }

  // Cmd+H through Glide, then a read and a typed word, with the watcher on all of it.
  const behind = textedit('state');
  let watching = watch?.();
  await pause(500);
  const keyAt = Date.now();
  const key = await js('Cmd+H through Glide. The text Claude gets', `await ${handle}.pressKey("super+h");`);
  const read = await js('the next read, same handle', `await ${handle}.getScreenshot();`);
  await js('typing a word', `await ${handle}.typeText("UNHIDDEN");`);
  await pause(500);
  const shown = textedit('state'), seen = await watching?.stop();
  print(`\nTextEdit after that ${JSON.stringify(shown)}\nthe watcher ${JSON.stringify(seen)}`);
  const since = at => at ? Math.round(at - keyAt) : 'never';
  print(`\nfrom the key call: hidden after ${since(seen?.hiddenAtMs[0])} ms, a window back on screen after ${since(seen?.windowBackAtMs)} ms`);
  print(`windows in front of TextEdit: before ${JSON.stringify(behind.above)}, after ${JSON.stringify(shown.above)}`);
  expect(Array.isArray(behind.above) && Array.isArray(shown.above) && behind.above.every(window => shown.above.includes(window)),
    'TextEdit is no longer behind every window it was behind');
  expect(!key.result.isError && SHOWN.test(key.text), "the key's answer does not say it was shown again");
  expect(seen?.hiddenAtMs.length >= 1, 'Cmd+H never hid TextEdit');
  expect(seen?.shownAtMs.length >= 1 && shown.hidden === false, 'TextEdit was not shown again');
  expect(seen?.samplesFrontChanged === 0, 'the front app changed');
  expect(seen?.samplesFrontmost === 0 && seen.samplesActive === 0, 'TextEdit came to the front');
  expect(!read.result.isError && !HIDDEN.test(read.text), 'the next read did not work');
  expect(shown.typed === true, 'the typed word is not in the document');
  // Undone, so the document is unedited again when its window closes.
  for (let i = 0; i < 3 && textedit('state').typed; i++) await js('undo', `await ${handle}.pressKey("super+z");`);
  expect(textedit('state').typed === false, 'the typed word could not be undone');

  // Hidden before the key, so not Claude's doing: it has to stay hidden.
  const put = textedit('hide');
  print(`\nthe probe hides TextEdit itself ${JSON.stringify(put)}`);
  expect(put.hidden === true, 'the probe could not hide TextEdit');
  if (put.hidden) {
    watching = watch?.();
    await pause(500);
    const second = await js('Cmd+H on an app that is already hidden', `await ${handle}.pressKey("super+h");`);
    await pause(1000);
    const still = textedit('state'), quiet = await watching?.stop();
    print(`\nTextEdit after that ${JSON.stringify(still)}\nthe watcher ${JSON.stringify(quiet)}`);
    expect(still.hidden === true && quiet?.shownAtMs.length === 0, 'an app hidden before the key was shown');
    expect(!SHOWN.test(second.text), "the answer says it was shown though it wasn't");
  }
  if (retried) print('\nopen_file failed first. The run went on with getApp.');
  return failures;
}

// Show TextEdit again, close the probe's window, quit. Returns false while our window may still be open.
export function putBack(textedit, print) {
  let state = textedit('state');
  if (!state.running) return true;
  if (state.hidden) {
    print(`unhide ${JSON.stringify(textedit('unhide'))}`);
    state = textedit('state');
  }
  if (state.ours) print(`close ${JSON.stringify(textedit('close'))}`);
  state = textedit('state');
  if (state.ours) {
    print('Our TextEdit window is still open. TextEdit is left running.');
    return false;
  }
  // A window that isn't ours means TextEdit brought one back by itself. Quitting could put a sheet on it.
  if (state.windows) print(`TextEdit has ${state.windows} window(s) that aren't ours. Left running.`);
  else print(`quit ${JSON.stringify(textedit('quit'))}`);
  return true;
}

async function main([mode, marker]) {
  if (mode === '--dry-run') { console.log('Inert. App: ' + TEXTEDIT + '.'); return 0; }
  if (mode !== '--run' || !marker) throw Error('--run <owner-away file> or --dry-run');
  let interrupted = false, release, relay, dir, helper, path, started = false;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { interrupted = true; });
  const check = () => {
    if (interrupted || existsSync('/tmp/sleight-hold') || !lstatSync(marker, { throwIfNoEntry: false })?.isFile()) throw Error('STOPPED');
  };
  const print = text => console.log(String(text).replaceAll(dir, '<scratch>').replaceAll(homedir(), '~'));
  const textedit = command => JSON.parse(execFileSync(helper, [command, path], { encoding: 'utf8', timeout: 20000 }));
  const watch = () => {
    const child = spawn(helper, ['watch', path], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', bytes => { out += bytes; });
    const done = once(child, 'close');
    return { async stop() { child.stdin.end(); await done; return out ? JSON.parse(out) : undefined; } };
  };
  // Only after the run itself launched TextEdit, and safe to call twice.
  const restore = () => {
    if (!started) return true;
    try { return putBack(textedit, print); }
    catch (error) { print('Clean-up failed: ' + error.message); return false; }
  };
  check();
  const { acquireLiveLock } = await import('./live-lock.mjs');
  release = await acquireLiveLock();
  const watchdog = setTimeout(async () => {
    console.log('STOPPED time limit');
    restore();
    await release();
    process.exit(3);
  }, 600000);
  try {
    dir = mkdtempSync(join(realpathSync('/tmp'), 'hidden-app-'));
    path = join(dir, `Probe-${basename(dir).slice(-6)}.txt`);
    writeFileSync(path, content, { mode: 0o600, flag: 'wx' });

    console.log('== driver build ' + new Date().toISOString());
    const { prepareGlide } = await import('./glide-preflight.mjs');
    const { prepareHandHost } = await import('../plugins/sleight/lib/direct-browser/host.mjs');
    const ready = await prepareGlide();
    console.log(JSON.stringify({ status: ready.status, code: ready.code, origin: ready.origin, compileMs: Math.round(ready.compileMs) }));
    if (ready.status !== 'ready' || ready.origin !== 'source') throw Error('the driver was not built from this checkout');
    const stop = await prepareHandHost();
    if (stop.status !== 'ready') throw Error('no Stop host: ' + stop.code);
    const { compileSwiftHelper } = await import('./swift-cache.mjs');
    helper = await compileSwiftHelper(join(root, 'bench/fixtures/textedit-probe.swift'), { timeoutMs: 120000 });
    check();

    // Read only. Both hold for the owner's entry, so the runtime has no card to ask and nothing to write.
    const { loadPreapproved } = await import('../plugins/sleight/lib/preapproved.mjs');
    const approved = loadPreapproved();
    if (!approved.allows(TEXTEDIT, 'low') || approved.launchTeam(TEXTEDIT) !== 'apple') throw Error('TextEdit has no saved approval. Nothing was opened.');
    if (textedit('state').running) throw Error('TextEdit is running. Nothing was opened.');

    console.log('== live ' + new Date().toISOString());
    const serverLog = openSync(join(dirname(marker), 'unhide20-mcp.log'), 'w', 0o600);
    let proc;
    try {
      proc = spawn(join(root, 'plugins/sleight/bin/sleight-mcp'), [], { cwd: dir, stdio: ['pipe', 'pipe', serverLog],
        env: { ...process.env, PATH: dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin', SLEIGHT_RUNTIME: 'own' } });
    } finally { closeSync(serverLog); }
    relay = client(proc);
    await relay.start();
    started = true;
    const failures = await drive({ relay, textedit, watch, path, print, check });
    console.log('\n' + (failures.length ? 'NOT AS SAID: ' + failures.join('; ') : 'ALL AS SAID') + ' ' + new Date().toISOString());
    return failures.length ? 1 : 0;
  } finally {
    clearTimeout(watchdog);
    try { await relay?.close(); }
    finally {
      // The file goes only once no TextEdit window of ours shows it.
      if (restore()) { if (dir) rmSync(dir, { recursive: true, force: true }); }
      else print('The probe file is kept in ' + basename(dir) + '.');
      await release();
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch (error) { console.log('STOPPED ' + String(error.message).replaceAll(homedir(), '~').slice(0, 600)); process.exitCode = 3; }
  process.exit();
}
