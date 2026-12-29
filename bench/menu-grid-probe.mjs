// Compare two Glide checkouts on one throwaway AppKit fixture. No key or coordinate input.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { acquireLiveLock } from './live-lock.mjs';
import { runOwned } from './preapproved-process.mjs';
import { compileSwiftHelper } from './swift-cache.mjs';
import { checkDocument, checkMiss, checkOpening, checkWheel, edgeMatch, trials } from './winshot-checks.mjs';

const [mode, marker, baseline, testFile] = process.argv.slice(2);
const winshot = mode === '--winshot', live = winshot || mode === '--run';
const id = 'org.sleight.MenuGridFixture';
const root = fileURLToPath(new URL('../', import.meta.url));
const cancellation = new AbortController();
let deadline = Infinity;
let stopped = false;
function check() {
  if (!stopped && Date.now() <= deadline && !existsSync('/tmp/sleight-hold')) {
    try { if (lstatSync(marker).isFile()) return; } catch {}
  }
  stopped = true;
  throw Error('STOPPED');
}

async function compile(dir) {
  const contents = join(dir, 'Menu Grid.app', 'Contents'), binary = join(contents, 'MacOS', 'fixture');
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  writeFileSync(join(contents, 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict>' +
    '<key>CFBundleIdentifier</key><string>' + id + '</string><key>CFBundleExecutable</key><string>fixture</string>' +
    '<key>CFBundleName</key><string>Menu Grid</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>');
  // Include the exact fold used by the head when diagnosing the edge trial on either driver.
  const source = join(dir, 'menu-grid.swift');
  writeFileSync(source, ['plugins/sleight/lib/mac-driver/native/DriverAppWindow.swift', 'bench/fixtures/menu-grid.swift']
    .map(path => readFileSync(join(root, path), 'utf8')).join('\n'), { flag: 'wx' });
  copyFileSync(await compileSwiftHelper(source, { timeoutMs: 50000, signal: cancellation.signal }), binary);
  return binary;
}

// The first popup fix broke menus drawn in the document. Keep that control isolated.
function snapshot(dir) {
  const revision = winshot ? '8a3f783cdcaddab0bae1568f04849db984a2e6b8' : 'a3cd1443dd18ac8428958ffe1f35251c58f1c5f7';
  const checkout = join(dir, 'previous'), archive = checkout + '.tar';
  mkdirSync(checkout);
  execFileSync('/usr/bin/git', ['archive', '--format=tar', '--output=' + archive, revision,
    'plugins/sleight/lib', 'plugins/sleight/hooks'], { cwd: root });
  const mask = process.umask(0o077);
  try { execFileSync('/usr/bin/tar', ['-xf', archive, '-C', checkout]); }
  finally { process.umask(mask); }
  return checkout;
}

async function prepare(name, checkout) {
  if (live) check();
  const start = Date.now();
  const load = file => import(pathToFileURL(join(checkout, 'plugins/sleight/lib/mac-driver', file)));
  const { createMacDriverClient } = await load('client.mjs');
  const { prepareMacDriver } = await load('build.mjs');
  const host = await prepareMacDriver({ signal: cancellation.signal });
  console.log(JSON.stringify({ name, buildMs: Date.now() - start, build: host.build, status: host.status }));
  assert.equal(host.status, 'ready');
  return () => createMacDriverClient({ prepare: async () => host });
}

function launchFixture(dir, binary, arm) {
  const file = join(dir, arm + '.jsonl'), stop = join(dir, arm + '.stop');
  const fd = openSync(file, 'wx', 0o600);
  let child, failure;
  try { child = spawn(binary, [marker, stop, arm], { stdio: ['ignore', fd, 'inherit'] }); }
  finally { try { closeSync(fd); } catch (error) { failure = error; } }
  child.once('error', error => { failure = error; });
  const exited = new Promise(resolve => child.once('close', resolve));
  return {
    pid: child.pid,
    records: () => readFileSync(file, 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line)),
    open: () => writeFileSync(stop + '.open', '', { flag: 'wx' }),
    active() {
      if (failure) throw failure;
      if (!child.pid || child.exitCode !== null || child.signalCode) throw Error('FIXTURE_EXIT');
    },
    async close() {
      try { writeFileSync(stop, ''); } finally { await exited; }
    },
  };
}

// Takeover can arrive in an otherwise successful reply. No later action or arm is safe then.
function stopReason(receipt) {
  if (receipt.code === 'DRIVER_RETIRE_TIMEOUT' || receipt.cleanup === 'unconfirmed' ||
      receipt.stopRelease === 'unconfirmed' || receipt.menuBeliefUnconfirmed ||
      receipt.stopRelease !== 'posted' && (receipt.delivery === 'unknown' ||
        receipt.unhealthy && receipt.delivery && receipt.delivery !== 'not-sent')) return 'CLEANUP_UNCONFIRMED';
  if (receipt.message === 'STOPPED' || ['STOPPED', 'USER_STOPPED', 'PERSON_TOOK_OVER'].includes(receipt.code) ||
      receipt.personTookOver || receipt.personPaused || receipt.waitedForPersonMs > 0 ||
      receipt.inputSource === 'input source unknown' ||
      ['person-active', 'person-pointer', 'input-source-unknown'].includes(receipt.reason)) return 'STOPPED';
}

async function run(arm, createDriver, { launch, check, log, winshot }, phase) {
  const driver = createDriver();
  let fixture;
  async function request(...args) {
    check();
    const reply = await driver.request(...args);
    const reason = stopReason(reply) ?? (driver.stopAfterSuccess ? 'STOPPED' : undefined);
    if (reason) throw Object.assign(Error(reason), reply, { code: reason });
    return reply;
  }
  try {
    phase('health');
    assert.equal((await request('health', {})).accessibility, true, 'Accessibility required');
    phase('launch');
    check();
    fixture = launch(arm);
    const { pid, records } = fixture;
    function active() { check(); fixture.active(); }
    async function waitFor(read) {
      for (let i = 0; i < 35; i++) {
        active();
        const value = await read();
        if (value) return value;
        await sleep(50);
      }
      throw Error('FIXTURE_TIMEOUT');
    }
    phase('ready');
    const ready = await waitFor(() => records().find(row => row.pid === pid));
    phase('bind');
    const window = await waitFor(async () => (await request('listWindows', {})).windows.find(w =>
      w.pid === pid && w.bundleId === id && w.windowId === String(ready.document) && w.onScreen));
    const binding = { windowId: window.windowId, processStart: window.processStart };
    async function input(read, number, action) {
      // A partial read can print a number before a later repeat revokes it.
      const cut = read.incompleteSubtrees?.find(group => group.rows.includes(number));
      assert.ok(!cut, 'Row ' + number + ' was removed from the read map (' + cut?.reason + ')');
      phase('person-state');
      active();
      const person = await request('personState', binding);
      active();
      const wheel = action === 'scroll';
      phase(action, { number, windowId: binding.windowId, readId: read.readId });
      const start = performance.now();
      const result = await request(wheel ? 'scroll' : 'click', { ...binding, readId: read.readId, personToken: person.token,
        args: wheel ? [number, 'down', { pixels: 20 }] : [number], read: winshot ? 'full' : 'none' },
      { beforeInput: active, checkActive: active });
      if (winshot) log({ arm, number, [wheel ? 'wheelReadMs' : 'clickReadMs']: performance.now() - start,
        delivery: result.delivery });
      return result;
    }
    const kind = arm.split('-').at(-1), head = arm.startsWith('head-');
    const wheel = winshot && arm.includes('-wheel-'), popup = kind === 'menu' || kind === 'longmenu';
    if (winshot && !popup) {
      phase('read-document');
      const initial = await request('getAXState', binding);
      const open = initial.text.match(/^[ \t]*(\d+) button .*Open grid.*$/m);
      log({ arm, step: 'read-document', readId: initial.readId, bound: initial.window?.windowId,
        opener: open?.[0].trim(), truncated: initial.truncated, incomplete: initial.incompleteSubtrees ?? [],
        repeatRefusals: initial.receipt?.repeatRefusalCounts, repeatListers: initial.receipt?.repeatListerRoles });
      if (kind === 'tiled' || kind === 'maximized') {
        log({ arm, ...ready, bound: initial.window?.windowId });
        checkDocument(ready, initial);
        return;
      }
      assert.ok(open, 'Missing opener');
      const start = await input(initial, Number(open[1]), 'open-grid');
      phase('capture');
      const capture = await waitFor(() => records().find(row => row.child > 0));
      active();
      phase('read-opening');
      const next = await request('getAXState', binding);
      phase('check-opening');
      const ids = key => [start, next].flatMap(result => (result[key] ?? []).map(w => Number(w.windowId)));
      const opened = ids('newWindows'), dialogs = ids('openDialogs');
      log({ arm, ...capture, opened, dialogs });
      if (kind === 'edge') log({ arm, edge: edgeMatch(capture, opened, dialogs) });
      checkOpening({ kind, head, ready, capture, start, opened, dialogs });
      if (kind === 'alert' || kind === 'stacked') return;
      if (kind === 'panel') binding.windowId = String(capture.child);
    } else {
      // Open the fixture's own menu only after binding its document.
      active();
      phase('open-menu', { windowId: binding.windowId });
      fixture.open();
      await waitFor(() => records().some(row => row.menu));
      await sleep(100);
    }
    active();
    phase('read-target');
    const read = await request('getAXState', binding);
    const cells = [...read.text.matchAll(/^[ \t]*(\d+) button \(disabled[^)]*\).*Grid cell (\d) by (\d)/gm)];
    const selected = cells.filter(([, , x, y]) => x === '2' && y === '3');
    const geometry = records().findLast(row => row.menuAX);
    log({ arm, ...geometry, ...records().findLast(row => row.cellAX),
      ...records().findLast(row => row.menu), cells: cells.length,
      selected: selected[0]?.[1], truncated: read.truncated, incomplete: read.incompleteSubtrees });
    if (!winshot || popup) assert.match(read.text, /menu \([^)]*expanded/);
    let number;
    if (kind === 'longmenu') {
      const size = records().find(row => row.rowsHeight);
      log({ arm, ...size, axHeight: geometry?.axHeight, windowHeight: geometry?.windowHeight });
      assert.ok(size?.rowsHeight > size?.screenHeight, 'Menu content must exceed the screen height');
      const menus = [...read.text.matchAll(/^[ \t]*(\d+) menu \([^)]*expanded/gm)];
      assert.equal(menus.length, 1, 'Expected one expanded menu');
      number = Number(menus[0][1]);
    } else {
      assert.equal(cells.length, 16);
      assert.equal(selected.length, 1);
      number = Number(selected[0][1]);
    }
    const offset = records().length;
    assert.ok(!records().some(row => row.closed), 'Menu closed before input');
    let result;
    try { result = await input(read, number, wheel ? 'scroll' : 'click'); }
    catch (error) {
      if (!['mismatch', 'inline-red'].includes(arm) || stopReason(error) ||
          error.code !== 'STALE_ELEMENT' || error.delivery !== 'not-sent') throw error;
      result = error;
    }
    phase('check-input');
    await sleep(350);
    active();
    const rows = records(), events = rows.slice(offset);
    const menu = rows.findLast(row => row.menu);
    const grid = events.filter(row => row.receiver === 'grid' && [1, 2].includes(row.type));
    const document = events.filter(row => row.receiver === 'document');
    const picked = events.filter(row => row.picked !== undefined);
    log({ arm, document: ready.document, ...menu, ...rows.findLast(row => row.menuAX),
      delivery: result.delivery, code: result.code, detail: result.message,
      ...rows.findLast(row => row.cellAX), events: events.filter(row => !row.menuAX && !row.cellAX) });
    if (wheel) {
      const target = rows.findLast(row => row.child)?.child ?? menu?.menu;
      checkWheel({ head, document: ready.document, target, result, events });
      log({ arm, wheelAt: head ? target : ready.document });
    } else if (winshot && !head && !['menu', 'panel'].includes(kind)) {
      checkMiss(ready.document, rows.findLast(row => row.child)?.child, result, picked, events);
    } else if (arm === 'base') {
      assert.equal(result.delivery, 'sent-unverified');
      assert.equal(picked.length, 0, 'Baseline already works');
      assert.ok(events.some(row => row.window === ready.document && row.type === 1), 'Missing misaddressed down');
    } else if (arm === 'mismatch' || arm === 'inline-red') {
      assert.equal(result.delivery, 'not-sent');
      assert.equal(result.code, 'STALE_ELEMENT');
      assert.ok(!events.some(row => [1, 2].includes(row.type) || row.picked !== undefined));
    } else {
      assert.equal(result.delivery, 'sent-unverified');
      const target = rows.findLast(row => row.child)?.child ?? menu.menu;
      assert.deepEqual(grid.map(row => [row.type, row.window]), [[1, target], [2, target]]);
      assert.deepEqual(picked.map(row => row.picked), [9]);
      assert.equal(target === ready.document, arm.startsWith('inline'));
      if (!arm.startsWith('inline')) assert.equal(document.length, 0);
      log({ arm, picked: 9, sequence: 'down/up' });
    }
  } finally {
    // Signal the fixture immediately. Wait for both exits even if one cleanup fails.
    const results = await Promise.allSettled([fixture, driver].map(async item => item?.close()));
    const failed = results.findIndex(result => result.status === 'rejected');
    if (failed !== -1) {
      phase(failed === 0 ? 'close-fixture' : 'close-driver');
      throw Object.assign(Error('CLEANUP_UNCONFIRMED'), { code: results[failed].reason?.code, cleanup: 'unconfirmed' });
    }
  }
}

export async function runArms(arms, options) {
  const { check, log, winshot } = options;
  let ok = true;
  for (const [arm, createDriver] of arms) {
    check();
    let step = 'start';
    log({ arm, step });
    function phase(name, details) {
      step = name;
      if (details) log({ arm, step, ...details });
    }
    try {
      await run(arm, createDriver, options, phase);
      log({ arm, status: 'passed' });
    } catch (error) {
      const stop = stopReason(error);
      // A refused opener never measured the sheet. It cannot prove a misaddressed cell click.
      const refused = winshot && arm.startsWith('base-') && step === 'open-grid' &&
        error.code === 'STALE_ELEMENT' && error.delivery === 'not-sent' && !error.unhealthy;
      const { code, delivery, timing, retry, reason, personTookOver, personPaused, waitedForPersonMs,
        inputSource, unhealthy, cleanup, stopRelease } = error;
      log({ arm, step, status: stop ? 'stopped' : refused ? 'refused' : 'failed', code: code ?? error.message,
        delivery, timing, retry, reason, personTookOver, personPaused, waitedForPersonMs, inputSource, unhealthy, cleanup, stopRelease,
        message: error.message ?? null, detail: error.detail ?? (code === 'ERR_ASSERTION' ? error.message : error.step ?? null),
        refusalSite: error.refusalSite, pointerRefusal: error.pointerRefusal, targetRole: error.targetRole });
      if (stop === 'CLEANUP_UNCONFIRMED') await options.keep(arm + ' ' + step + ' cleanup unconfirmed');
      if (stop) throw Error(stop);
      ok = false;
    }
    check();
  }
  return ok;
}

if (import.meta.main) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => { stopped = true; });
  assert.ok(['--compile-only', '--fixture-only'].includes(mode) || live && marker && (winshot || baseline));
  if (live) check();
  const unlock = live ? await acquireLiveLock() : undefined;
  let dir, watcher;
  try {
    if (live) watcher = setInterval(() => {
      try { check(); } catch { stopped = true; cancellation.abort(); }
    }, 50);
    dir = mkdtempSync('/private/tmp/menu-grid-');
    const start = Date.now();
    const binary = await compile(dir);
    console.log(JSON.stringify({ name: 'fixture', buildMs: Date.now() - start }));
    const head = mode === '--fixture-only' ? null : await prepare('head', root);
    if (live) {
      const base = await prepare('base', winshot ? snapshot(dir) : resolve(baseline));
      const previous = winshot ? null : await prepare('a3cd1443d', snapshot(dir));
      if (!winshot && testFile) {
        check();
        assert.equal(testFile, 'tests/menugrid20.test.mjs');
        const started = Date.now();
        const tests = await runOwned(process.execPath, [testFile, '--compare-base'], {
          cwd: root, signal: cancellation.signal, timeoutMs: 600000, onStdout: data => process.stdout.write(data),
        });
        console.log(JSON.stringify({ testFile, testMs: Date.now() - started, exit: tests.exit }));
        if (tests.stderr) process.stderr.write(tests.stderr);
        check();
        assert.ok(tests.groupClean && !tests.timedOut && !tests.spawnError);
        if (tests.exit.code !== 0) process.exitCode = 1;
      }
      deadline = Date.now() + (winshot ? 120000 : 60000);
      const arms = winshot ? trials.flatMap(kind => [['base-' + kind, base], ['head-' + kind, head]]) :
        [['inline-base', base], ['inline-red', previous], ['inline-head', head], ['base', base], ['head', head], ['mismatch', head]];
      if (!await runArms(arms, { launch: arm => launchFixture(dir, binary, arm), check, winshot, keep: unlock.keep,
        log: row => console.log(JSON.stringify(row)) })) process.exitCode = 1;
    }
  } finally {
    clearInterval(watcher);
    if (dir) rmSync(dir, { recursive: true, force: true });
    await unlock?.();
  }
}
