// Offline only. node bench/release-ab/v200/fastbench-replay.mjs BANK1 BANK2 first-timed.tsv rest-timed.tsv
// Each bank is a summary.json plus the original <id>/attempt.json files.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { intervalUnion } from '../../timing.mjs';
import { blocks, score, look, screen, speedSeconds } from './fastbench.mjs';

const tierA = [
  'native-haiku-textedit-window-drag', 'native-haiku-finder-create-folder', // word-memo quarantined
  'safari-haiku-form-travel', 'safari-haiku-form-settings', 'safari-haiku-form-checkout',
  'firefox-haiku-form-travel', 'firefox-haiku-form-checkout',
  'cc-haiku-cc-dropdown-slow-firefox', 'cc-haiku-cc-list-native',
];
const tierB = [
  'native-haiku-textedit-edit', 'native-haiku-textedit-two-windows', 'native-haiku-finder-rename',
  'safari-haiku-demoid', 'safari-haiku-size-guide', 'as3-safari-survey-p09',
  'cc-haiku-cc-new-tab-safari', 'cc-haiku-cc-dropdown-slow-safari',
  'firefox-haiku-demoid', 'firefox-haiku-handoff', 'as3-firefox-survey-p10',
  'cc-haiku-cc-list-firefox', 'cc-haiku-cc-new-tab-firefox', 'as3-safari-smoke-red',
];

// Only for untimed legacy grade files. Each confirmed timer ends at the
// matching reply. Older projected fixtures kept only cellMs for expiry.
export function legacyCardWait(dir, measured) {
  if (measured != null) return measured;
  if (!dir || !existsSync(dir)) return 0;
  const intervals = [];
  let untimed = 0;
  for (const name of readdirSync(dir).filter(name => /^trace-\d+\.jsonl$/.test(name))) {
    const trace = readFileSync(join(dir, name), 'utf8');
    if (!/answer on sleight|No answer came on sleight/.test(trace)) continue;
    const seen = new Set(), received = new Map();
    for (const line of trace.split('\n')) {
      if (!line.trim()) continue;
      const { t, direction, msg } = JSON.parse(line);
      if (msg?.id == null) continue;
      const at = Date.parse(t);
      if (direction === 'call-received') received.set(msg.id, at);
      const result = msg.result;
      if (direction !== 'to-client' || seen.has(msg.id) || result?.isError !== true || !Array.isArray(result.content)) continue;
      const has = prefix => result.content.some(p => p.text?.startsWith(prefix));
      const ms = has("sleight: waiting for the user's answer on sleight's card.") ? 45000 :
        has("PAYMENT_REQUIRED: No answer came on sleight's card,") ? 120000 : 0;
      if (!ms) continue;
      if (at - received.get(msg.id) >= ms) intervals.push([at - ms, at]);
      else if (!t && ms === 120000 && result.timing?.cellMs >= ms) untimed += ms;
      else continue;
      seen.add(msg.id);
    }
  }
  return (untimed + intervalUnion(intervals)) / 1000;
}

function readBank(dir) {
  const read = (...parts) => JSON.parse(readFileSync(join(dir, ...parts), 'utf8'));
  return read('summary.json').rows.filter(row => typeof row.passed === 'boolean').map(row => {
    const { id, seconds, agentSeconds, passed, timingResult } = row;
    assert.equal(timingResult, true, id);
    const { startedAt, endedAt } = read(id, 'attempt.json');
    const phases = row.phases.phases.filter(p => p.name !== 'agent').map(p => [p.startedMs, p.endedAt]);
    let browser;
    if (row.kind === 'as3-safari' || row.kind === 'safari-haiku') {
      const b = read(id, 'browser', 'browser.json');
      browser = [b.launches.map(l => l.readyMs), b.collections.map(c => [c.quitMs, c.exitProofMs])];
    }
    return [id, +passed, seconds, agentSeconds, startedAt, endedAt, phases, browser,
      row.cardWaitSeconds, join(dir, id, 'observations/tasks', row.task)];
  });
}

function pairRows(rows, grades, adjusted) {
  const pairs = new Map();
  for (const [id, raw, elapsed, agent, start, end, phases, browser, wait] of rows) {
    const seconds = adjusted ? speedSeconds({ seconds: elapsed, cardWaitSeconds: wait }) : elapsed;
    const [, task, side, round] = id.match(/^(.+)-([EAG])-r([1-5])$/);
    let pass = raw;
    if (task.endsWith('-form-checkout')) {
      const grade = grades.get(id);
      assert.equal(grade?.old, raw ? 'pass' : 'fail', id);
      pass = grade.corrected === 'void' ? null : Number(grade.corrected === 'pass');
    }
    const key = task + '/' + round;
    if (!pairs.has(key)) pairs.set(key, { task, round: +round });
    const pair = pairs.get(key);
    const arm = side === 'G' ? 'g' : 'ref';
    if (arm === 'ref') assert.equal(side, task.startsWith('chrome-') ? 'A' : 'E');
    const wall = (Date.parse(end) - Date.parse(start)) / 1000;
    assert(!pair[arm] && seconds > 0 && wall > 0 && agent > 0 && [0, 1].includes(raw), id);
    const bound = browser ? browser.flat(2).reduce((n, ms) => n + ms, 0)
      : phases.reduce((n, [ms, end]) => n + (Date.parse(end) - ms), 0);
    pair[arm] = { pass, seconds, agent, wall, start, bound };
  }
  const result = [];
  for (const { task, round, ref, g } of pairs.values()) {
    assert(ref && g, task);
    const invalid = g.pass === null || ref.pass === null;
    if (invalid) console.log('Void pair', task, round, 'unprovable draft');
    result.push({ task, round, gFirst: g.start < ref.start, invalid,
      bound: (g.bound + ref.bound) / 1000, g: invalid ? 0 : g.pass, ref: invalid ? 0 : ref.pass,
      log: g.pass && ref.pass ? Math.log(g.seconds / ref.seconds) : null,
      wall: (ref.wall + g.wall) / 60, agent: (ref.agent + g.agent) / 60 });
  }
  return result;
}

const draws = 20000;
const actual = blocks.map(([kind, task]) => kind + '-' + task);
const panels = ['safari', 'firefox'].flatMap(travel => ['safari', 'firefox'].map(smoke =>
  actual.map(key => key === 'safari-haiku-form-travel' ? travel + '-haiku-form-travel'
    : key === 'as3-firefox-smoke-red' ? 'as3-' + smoke + '-smoke-red' : key)));
const extra = ['firefox-haiku-form-settings', 'safari-haiku-handoff', 'as3-firefox-survey-p09',
  'cc-haiku-cc-calendar-safari', 'native-haiku-textedit-insert-line'];
const sign = s => Math.sign(s.g - s.ref);
function agreement(s, full) {
  const direction = Math.sign(s.ratio - 1) === Math.sign(full.ratio - 1);
  const interval = s.interval === full.interval, passes = sign(s) === sign(full);
  return { direction, interval, passes, joint: direction && interval && passes, equivalent: s.equivalent === full.equivalent,
    near: Math.abs(s.ratio / full.ratio - 1) <= .05, fits: s.wall <= 89 };
}
function sample() {
  const counts = {}, dist = { ratio: [], lo: [], hi: [], wall: [], agent: [] };
  return {
    record(s, full) {
      for (const key in dist) dist[key].push(s[key]);
      for (const [k, v] of Object.entries(agreement(s, full))) counts[k] = (counts[k] ?? 0) + Number(v);
    },
    print(label) {
      const summary = {};
      for (const [k, a] of Object.entries(dist)) {
        a.sort((a, b) => a - b);
        summary[k] = [.025, .5, .95, .975].map(p => +a[Math.ceil(a.length * p) - 1].toFixed(4));
      }
      console.log(label, JSON.stringify({ counts, ...summary }));
    },
  };
}
function randomPicker() {
  let state = 20261227;
  return a => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return a[Math.floor((state >>> 0) / 2 ** 32 * a.length)];
  };
}

// Select the panel on one round only. No held-out grades, timings or target
// enter the choice. Use log error to break ties in training agreement.
function choose(training) {
  const target = score([...training.values()].filter(p => !p.invalid));
  const losses = panels.map(keys => {
    const s = score(keys.map(k => training.get(k)));
    const { direction, interval, passes } = agreement(s, target);
    return Number(!direction) + Number(!interval) + Number(!passes) + Math.abs(Math.log(s.ratio / target.ratio));
  });
  return losses.indexOf(Math.min(...losses));
}

export function unusedPairs(bank, sample) {
  const used = new Set(sample);
  return bank.filter(p => !p.invalid && !used.has(p));
}

function holdout(tasks, balanced) {
  const pick = randomPicker(), short = sample(), longer = sample(), fixed = sample(), selected = [0, 0, 0, 0];
  const other = sample(), other104 = sample();
  let stops = 0, reversals = 0, wrongFull = 0, nullStops = 0, saved = 0, unguarded = 0;
  for (let i = 0; i < draws; i++) {
    const training = new Map(), test = new Map();
    for (const [key, a] of tasks) {
      const one = pick(balanced ? a.filter(p => !p.gFirst) : a);
      training.set(key, one);
      test.set(key, a.filter(p => p !== one));
    }
    const index = choose(training);
    selected[index]++;
    const take = keys => keys.flatMap(k => test.get(k));
    const held = [...test.values()].flat().filter(p => !p.invalid);
    const full = score(held);
    const panel = take(panels[index]);
    const extended = [...panel, ...take(extra)];
    short.record(score(panel), full);
    longer.record(score(extended), full);
    other.record(score(panel), score(unusedPairs(held, panel)));
    other104.record(score(extended), score(unusedPairs(held, extended)));
    const all = score(take(actual));
    fixed.record(all, full);
    const first = score(take(actual.slice(0, look)));
    const deltas = actual.slice(0, look).map(k => test.get(k).reduce((d, p) => d + p.g - p.ref, 0));
    if (screen(deltas)) {
      stops++;
      reversals += sign(first) !== sign(all);
      wrongFull += sign(first) !== sign(full);
      saved += all.wall - first.wall;
    }
    // Null control: swap labels together for both rounds within a task.
    const shuffled = deltas.map(d => d * pick([-1, 1]));
    unguarded += Math.abs(shuffled.reduce((sum, d) => sum + d, 0)) >= 4;
    nullStops += !!screen(shuffled);
  }
  console.log(balanced ? 'balanced' : 'any', JSON.stringify({ selected, stops, reversals, wrongFull, nullStops, unguarded, saved: saved / draws }));
  short.print('held84'); longer.print('held104'); fixed.print('fixed84');
  other.print('held84 vs unused'); other104.print('held104 vs unused');
}

export function replayRows(rows, tsv) {
  const waits = new Map();
  let column = -1;
  for (const line of tsv.split(/\r?\n/)) {
    const fields = line.split('\t'), id = fields[0];
    if (id === 'id') column = fields.indexOf('cardWaitSeconds');
    if (column < 0 || !/-[EAG]-r\d+$/.test(id) || !fields[column]?.trim()) continue;
    const seconds = Number(fields[column]);
    assert(!waits.has(id) && Number.isFinite(seconds) && seconds >= 0, id);
    waits.set(id, seconds);
  }
  return rows.map(row => [...row.slice(0, 8), legacyCardWait(row[9], row[8] ?? waits.get(row[0]))]);
}

export function replay(rows, tsv) {
  rows = replayRows(rows, tsv);
  const grades = new Map();
  for (const line of tsv.split(/\r?\n/)) {
    const [id, , , old, corrected] = line.split('\t');
    if (!id.includes('-form-checkout-') || !['pass', 'fail'].includes(old)) continue;
    assert(!grades.has(id) && ['pass', 'fail', 'void'].includes(corrected), id);
    grades.set(id, { old, corrected });
  }
  assert.equal(grades.size, 24);
  const waits = { A: 0, E: 0, G: 0 };
  for (const row of rows) waits[row[0].split('-').at(-2)] += row[8] ?? 0;
  console.log('card wait seconds including voids', JSON.stringify(waits));
  for (const adjusted of [true, false]) {
    console.log(adjusted ? 'Without card wait' : 'Including card wait');
    compare(pairRows(rows, grades, adjusted));
  }
}

function compare(pairs) {
  const engine = pairs.filter(p => !p.task.startsWith('chrome-'));
  const chrome = pairs.filter(p => p.task.startsWith('chrome-'));
  const tasks = new Map();
  for (const p of engine) {
    if (!tasks.has(p.task)) tasks.set(p.task, []);
    tasks.get(p.task).push(p);
  }
  assert.equal(tasks.size, 57);
  for (const [key, a] of tasks) {
    assert.deepEqual(a.map(p => p.round).sort(), [1, 2, 3], key);
    assert.equal(a.filter(p => p.gFirst).length, 1, key);
  }
  const target = score(engine.filter(p => !p.invalid));
  assert.equal(chrome.length, 78);
  console.log('G/E', JSON.stringify(target), 'G/A', JSON.stringify(score(chrome)), 'draws', draws);
  // Upper bound, not savings. Include even the first required cold launch.
  const bounds = {};
  for (const key of actual.filter(k => /safari|firefox/.test(k))) {
    const a = tasks.get(key);
    const group = key.startsWith('cc-') ? 'controls' : key.includes('safari') ? 'safari' : 'firefox';
    const max = a.find(p => p.gFirst).bound + Math.max(...a.filter(p => !p.gFirst).map(p => p.bound));
    bounds[group] = (bounds[group] || 0) + max;
  }
  console.log('cold upper seconds', JSON.stringify(bounds));
  // Keep entire rounds together as a check on randomly mixing tasks across rounds.
  for (const round of [1, 2, 3]) {
    const selected = choose(new Map([...tasks].map(([k, a]) => [k, a.find(p => p.round === round)])));
    const remaining = engine.filter(p => p.round !== round && !p.invalid);
    const full = score(remaining), short = score(remaining.filter(p => panels[selected].includes(p.task)));
    console.log('train', round, 'panel', selected, 'ratios', full.ratio, short.ratio, JSON.stringify(agreement(short, full)));
  }
  const pick = randomPicker(), proposed = sample(), fixed = sample(), any = sample(), other = sample();
  const two = k => {
    const a = tasks.get(k);
    return [pick(a.filter(p => !p.gFirst)), a.find(p => p.gFirst)];
  };
  for (let i = 0; i < draws; i++) {
    proposed.record(score([...tierA, ...tierB, ...tierA].flatMap(two)), target);
    const panel = actual.flatMap(two);
    const short = score(panel);
    fixed.record(short, target);
    other.record(short, score(unusedPairs(engine, panel)));
    any.record(score(actual.flatMap(k => {
      const a = tasks.get(k), omit = pick(a);
      return a.filter(p => p !== omit);
    })), target);
  }
  other.print('fixed vs unused'); proposed.print('proposed incl void time'); fixed.print('fixed vs full'); any.print('any vs full');
  holdout(tasks, true);
  holdout(tasks, false);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [first, rest, a, b] = process.argv.slice(2);
  replay([first, rest].flatMap(readBank), [a, b].map(file => readFileSync(file, 'utf8')).join('\n'));
}
