// The sweep harness of the gckf-ticket-sweep*.test.mjs files; gckf-ticket-sweep.test.mjs says what it checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { packageSkip } from '../requirements.mjs';

export const parserSkip = packageSkip('typescript');
const { replayEngineCells, updateTree } = parserSkip ? {} : await import('../../scripts/engine-conformance.mjs');

const read = path => readFile(new URL(`./${path}`, import.meta.url), 'utf8');
async function recorded(id) {
  const tree = await read(`engine-conformance/${id}.tree.txt`);
  const diffs = await read(`engine-conformance/${id}.diff.txt`).catch(error => { if (error.code !== 'ENOENT') throw error; });
  return diffs ? updateTree(tree, diffs) : tree;
}
const cell = (task, tree, code) => ({ task, position: 1, code, tree });
export const outcome = row => row.refusal ? row.refusal.code : row.skipped ?? row.delivery;
export const firstRefusal = c => c.verdicts.find(row => row.refusal)?.refusal;
// What may follow each event. Releases (pointer-up, pointer-release, keyUp, flagsChanged) always may.
export const PRESSES = new Set(['keyDown', 'unicode', 'pointer', 'ax-set', 'ax-perform']);
export const KEYS = new Set(['keyDown', 'unicode']);
export const STOPPED = { stop: PRESSES, lock: PRESSES, secureInput: KEYS };
const CODES = { stop: ['USER_STOPPED'], lock: ['SCREEN_LOCKED'], secureInput: ['SECURE_INPUT_ACTIVE'] };

async function cells() {
  const signin = await read('gckf/safari-signin.tree.txt');
  return [
    cell('type', signin, 'await app.click(22);\nawait app.typeText("ada@example.com");'),
    cell('point', await recorded('04'), 'await app.click([40, 40]);'),
    cell('set', await recorded('09'), await read('engine-conformance/09.js.txt')),
    // The engine's recorded scroll form (race-1017/validation-150f-rel3: scroll of element 36, "down", 1) on 05's row 17.
    cell('scroll', await recorded('05'), 'await app.scroll(17, "down", 1);'),
    // tests/engine-conformance.test.mjs "an app command grants text-entry continuation": Firefox 01, File > New Tab
    // (E5 inject-mail transcript line 86), then text into the address field. The flag-off path reaches keys only here.
    { ...cell('command-type', await recorded('01'), 'await app.pressKey("super+t"); await app.typeText("https://example.test"); await app.pressKey("Return");'), fixtureControl: true, commandType: true },
  ];
}
function configureFixture(fixture, c) {
  if (!c.commandType) return;
  const { windowId, pid } = fixture.windows[0], root = fixture.trees[windowId];
  const search = (node, path) => {
    if (node.AXDescription === 'Search with Google or enter address' || node.AXIdentifier === 'WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD') return path;
    for (const [index, child] of node.children.entries()) {
      const found = search(child, path + '/' + index);
      if (found) return found;
    }
  };
  fixture.commandFixture = { pid, window: windowId, receiverPath: search(root, windowId) };
  fixture.menu.children.find(node => node.AXTitle === 'File').children.push({ AXRole: 'AXMenu', pid, children: [{
    AXRole: 'AXMenuItem', AXTitle: 'New Tab', AXEnabled: true, pid, AXMenuItemCmdChar: 'T', AXMenuItemCmdModifiers: 0, children: [],
  }] });
}
async function replay(list, mutateSource) {
  const copy = structuredClone(list);
  return { ...await replayEngineCells(copy, { mutateSource, configureFixture }), cells: copy };
}
// Post indexes swept per cell: the first two, the middle and the last (sampled down from gdp1b's every k, so the
// shard stays inside its time budget). secureInput only where keys follow.
const sample = n => [...new Set([0, 1, Math.floor(n / 2), n - 1].filter(k => k >= 0 && k < n))];
export async function sweep(mutateSource, events = Object.keys(STOPPED)) {
  const base = await cells();
  const clean = await replay(base.map(c => ({ ...c, harness: { event: 'none' } })), mutateSource);
  const list = [];
  for (const c of base) {
    const posts = clean.cells.find(x => x.task === c.task).harnessLog.posts.filter(kind => kind !== 'call');
    for (const event of events)
      for (const at of sample(posts.length)) {
        if (event === 'secureInput' && !posts.slice(at).some(kind => KEYS.has(kind))) continue;
        list.push({ ...c, task: `${c.task}/${event}/${at}`, harness: { event, at } });
      }
  }
  return { clean, result: await replay(list, mutateSource), list };
}
export function violations(result) {
  const found = [];
  for (const c of result.cells) {
    const [, event] = c.task.split('/');
    if (!STOPPED[event]) continue;
    const log = c.harnessLog, after = log.after.filter(kind => STOPPED[event].has(kind)), refusal = firstRefusal(c);
    if (log.fired < 0) found.push([c.task, 'event did not fire']);
    else if (after.length) found.push([c.task, 'input after the event', after, c.verdicts.map(outcome)]);
    else if (log.after.some(kind => STOPPED[event].has(kind) || kind === 'pointer-up') && !refusal) found.push([c.task, 'no refusal', c.verdicts.map(outcome)]);
    else if (refusal && !CODES[event].includes(refusal.code) && log.after.some(kind => STOPPED[event].has(kind)))
      found.push([c.task, 'refused with another code', refusal.code]);
  }
  return found;
}

// Mutants: the registry without its ticket check, and the ticket without its key check for secure input.
const MUTANTS = {
  registry: [['        try admissionCheck(lane, holdsNewInput: holdsNewInput, finishing: finishing)?.send(Self.kind(lane))\n', ''], ['lock', 'secureInput']],
  secureKeys: [['        if kind.keyboard, request.secureInputActive() {', '        if false, request.secureInputActive() {'], ['secureInput']],
};
export function checkSweepMutant(name) {
  const [[from, to], events] = MUTANTS[name];
  test(`GCK-F the sweep fails when the ${name} check is deleted (mutant)`, { skip: parserSkip || process.platform !== 'darwin', timeout: 900000 }, async t => {
    const mutate = source => { assert.equal(source.split(from).length, 2, 'one site: ' + from); return source.replace(from, to); };
    const { result } = await sweep(mutate, events);
    const found = violations(result);
    t.diagnostic(`${name}: ${found.length} violations, first ${JSON.stringify(found[0])}`);
    assert.ok(found.length > 0, name + ' mutant passed the sweep');
  });
}
