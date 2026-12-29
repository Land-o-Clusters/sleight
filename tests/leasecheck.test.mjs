// leasecheck1: every order of events against the shipped input-lease code, breadth first, up to a depth.
//
// Search: each sequence is replayed from fresh instances, then a fixed ending (tests/fixtures/leasecheck-world.mjs,
// probe). Two sequences that leave the same lease files, account and ending are one state, and only the first is
// extended. Breadth first, so the first sequence found for a rule is a shortest one.
//
// Rules, with their sources (docs/design/input-lease.md unless said):
//   two-holders          never two sessions holding one window: a second session is refused until the first ends or expires.
//   input-without-lease  input is sent only under the sender's own live lease ("The relay takes a lease before forwarding").
//   lapsed-during-call   a running action keeps its lease ("renew at admission, every five seconds while running").
//   holder-refused       a session that holds a lease can keep working.
//   refused-though-free  nobody else wants the window, and its last holder is turned away.
//   finished-blocks      an ended, closed or dead session blocks no one; a reused PID, 30 s (docs/known-problems.md).
//   wrong-holder-named   a refusal names a session that holds it.
//   input-after-stop     the person's Stop wins: nothing more is typed until their next message.
//   left-held            when every session has ended, no lease is left.
//   continued-over-another  a call that slept while another session used its window sends nothing more.
//
// Replay one sequence, with what each event left behind:
//   LEASECHECK_REPLAY='glide: A take, wait, wait, B take, A type' node --test tests/leasecheck.test.mjs
// LEASECHECK_DEPTH='glide=5' changes depths. LEASECHECK_ONLY=glide runs one search, and LEASECHECK_ONLY=directed the fixed cases below them. LEASECHECK_UNTIL=<rule> ends at it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { APPS, installClock, WORLDS, readRecords, settle } from './fixtures/leasecheck-world.mjs';
import { InputLease } from '../plugins/sleight/lib/input-lease.mjs';

const DEPTH = { store: 3, glide: 3, long: 3, wake: 4, stop: 4, relay: 1, ...Object.fromEntries((process.env.LEASECHECK_DEPTH ?? '').split(',').filter(Boolean)
  .map(part => part.split('=')).map(([name, depth]) => [name, Number(depth)])) };
const only = events => event => events.includes(event.split(' ').at(-1));
const SEARCHES = [
  // A dead process's file is already there in two seeds, searched one level less deep.
  { name: 'store', world: 'store', seeds: [[], ['ghost'], ['ghost-reused']] },
  // The next search has the events left out here.
  { name: 'glide', world: 'glide', seeds: [[], ['ghost'], ['ghost-reused']], events: event => !/(?:ahead|lock|drag|type2|slow|menu)$/.test(event) },
  // Deeper, from where a session has read its window: time passes, the clock is set, the lock is busy, the other one arrives.
  { name: 'long', world: 'glide', seeds: [['A take']], events: only(['take', 'take2', 'type', 'type2', 'done', 'read', 'select', 'drag', 'open',
    'wait', 'sleep', 'back', 'ahead', 'lock', 'end']) },
  // Deeper still, from a call that is typing: the Mac sleeps, and either session may be the first to act when it wakes.
  { name: 'wake', world: 'glide', seeds: [['A take', 'A type']], events: only(['sleep', 'wake', 'take', 'type', 'done', 'end', 'back']) },
  // From a call whose input waits for the Stop control to answer. Anything can happen meanwhile.
  { name: 'stop', world: 'glide', seeds: [['A take', 'A slow', 'A type'], ['A slow', 'A select'], ['A slow', 'A open'], ['A take', 'A slow', 'A drag']],
    events: event => ['sleep', 'B take', 'B type', 'A ready'].includes(event) },
  // The engine path costs about twenty times as much per sequence, so it starts from where its timers matter.
  { name: 'relay', world: 'relay', seeds: [[], ['ghost'], ['A take', 'A type'], ['A take', 'A type', 'wait'], ['A take', 'A type', 'A done', 'wait']] },
].filter(search => !process.env.LEASECHECK_ONLY || search.name === process.env.LEASECHECK_ONLY);
const until = process.env.LEASECHECK_UNTIL;

// Findings not fixed yet. Delete each entry as its fix lands: one that stops happening fails.
// `when` limits an entry to the circumstance that causes it, so another fault under the same rule still shows.
const KNOWN = [];
const known = (world, violation) => KNOWN.find(entry => entry.world === world && entry.rule === violation.rule &&
  (!entry.when || violation.when.includes(entry.when)));

async function run(world, sequence, clock, scratch, note) {
  clock.reset();
  const instance = await WORLDS[world]({ clock, scratch });
  try {
    for (const event of sequence) {
      await instance.apply(event);
      note?.(event, instance.desk.told());
    }
    const state = instance.observe(), events = instance.enabled();
    const ended = await instance.probe();
    return { key: state + ended, events, violations: instance.violations };
  } finally { await instance.dispose(); }
}

// Drops every event the violation doesn't need.
async function shorten(world, sequence, rule, clock, scratch) {
  let best = sequence;
  for (let i = best.length - 1; i >= 0; i--) {
    const without = best.toSpliced(i, 1);
    const result = await run(world, without, clock, scratch);
    if (result.violations.some(v => v.rule === rule && !known(world, v))) best = without;
  }
  return best;
}

async function search({ name, world, seeds, events: wanted = () => true }, clock, scratch) {
  const started = performance.now(), seen = new Set(), found = new Map(), types = new Set(), expected = new Map();
  let tried = 0, longest = 0;
  async function visit(sequence) {
    const result = await run(world, sequence, clock, scratch);
    tried++; longest = Math.max(longest, sequence.length);
    for (const violation of result.violations) {
      const entry = known(world, violation);
      if (entry) { if (!expected.has(entry)) expected.set(entry, sequence); }
      else if (!found.has(violation.rule)) found.set(violation.rule, { sequence, detail: violation.detail, when: violation.when });
    }
    return result;
  }
  let frontier = [];
  for (const seed of seeds) frontier.push({ seed, sequence: seed, events: (await visit(seed)).events });
  const depthOf = seed => DEPTH[name] - (seed[0]?.startsWith('ghost') ? 1 : 0);
  for (let added = 1; added <= DEPTH[name] && !found.has(until); added++) {
    const next = [];
    level: for (const { seed, sequence, events } of frontier) if (added <= depthOf(seed)) for (const event of events) {
      // The sessions start alike, so A always moves first.
      if (!wanted(event) || !sequence.some(e => /^[ABC] /.test(e)) && /^[BC] /.test(event)) continue;
      const extended = [...sequence, event], result = await visit(extended);
      types.add(event.replace(/^[ABC] /, ''));
      if (!seen.has(result.key)) { seen.add(result.key); next.push({ seed, sequence: extended, events: result.events }); }
      if (found.has(until)) break level;
    }
    frontier = next;
  }
  for (const [rule, violation] of found) violation.sequence = await shorten(world, violation.sequence, rule, clock, scratch);
  return { found, expected, coverage: { search: name, world, eventTypes: types.size, longestSequence: longest, distinctStates: seen.size,
    sequencesTried: tried, unexpandedAtDepth: frontier.length, seconds: Math.round((performance.now() - started) / 100) / 10,
    events: [...types].sort().join(' ') } };
}

const describe = (world, rule, { sequence, detail, when }) => [`${rule} (${world} world${when.length ? ', ' + when.join() : ''}): ${detail}`,
  ...sequence.map((event, i) => `  ${i + 1}. ${event}`), '  then the ending: finish, type again, end and close everyone, a new session takes both apps',
  `  replay: LEASECHECK_REPLAY='${world}: ${sequence.join(', ')}' node --test tests/leasecheck.test.mjs`].join('\n');

async function inWorld(t, body) {
  const before = { ...process.env }, scratch = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-leasecheck-'))));
  for (const key of Object.keys(process.env)) if (key.startsWith('SLEIGHT_')) delete process.env[key];
  Object.assign(process.env, { HOME: scratch, SLEIGHT_RUNTIME: 'own', SLEIGHT_TURBO: '0', SLEIGHT_HAND: '0' });
  // The runtime announces itself on every start, thousands of times here.
  const write = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => String(chunk).startsWith('sleight: ') || write.call(process.stderr, chunk, ...rest);
  const clock = installClock();
  try { return await body(clock, scratch); }
  finally {
    clock.restore();
    process.stderr.write = write;
    for (const key of Object.keys(process.env)) if (!Object.hasOwn(before, key)) delete process.env[key];
    Object.assign(process.env, before);
    rmSync(scratch, { recursive: true, force: true });
  }
}

const replay = process.env.LEASECHECK_REPLAY;
if (replay) test('replay ' + replay, async t => {
  const colon = replay.indexOf(':'), world = replay.slice(0, colon).trim();
  const sequence = replay.slice(colon + 1).split(',').map(event => event.trim()).filter(Boolean);
  const result = await inWorld(t, (clock, scratch) => run(world, sequence, clock, scratch,
    (event, told) => t.diagnostic(`${event}  |  ${told}`)));
  assert.deepEqual(result.violations, [], JSON.stringify(result.violations, null, 2));
});
else for (const branch of SEARCHES) test(`every order of events keeps the lease rules (${branch.name}, depth ${DEPTH[branch.name]})`,
  { timeout: 600000 }, async t => {
    const { found, expected, coverage } = await inWorld(t, (clock, scratch) => search(branch, clock, scratch));
    console.log('leasecheck coverage ' + JSON.stringify(coverage));
    for (const [entry, sequence] of expected) console.log(`leasecheck known ${branch.name} ${entry.rule}: ${sequence.join(', ')}`);
    assert.equal(found.size, 0, '\n' + [...found].map(([rule, violation]) => describe(branch.world, rule, violation)).join('\n\n') + '\n');
    if (!until) assert.deepEqual(KNOWN.filter(entry => entry.search === branch.name && !expected.has(entry))
      .map(entry => entry.rule + (entry.when ? ' when ' + entry.when : '')), [], 'these known findings no longer happen: delete them from KNOWN');
    // A search that stopped reaching the product would pass by finding nothing.
    assert.ok(coverage.distinctStates > (DEPTH[branch.name] > 1 ? 20 : 5), 'the search reached almost nothing');
  });

const directed = !replay && [undefined, '', 'directed'].includes(process.env.LEASECHECK_ONLY);
async function scene(t, body) {
  await inWorld(t, async (clock, scratch) => {
    clock.reset();
    const world = await WORLDS.glide({ clock, scratch });
    const { driver } = world.sessions.A, { sent } = driver;
    try { await body({ clock, world, driver, sent, told: () => world.desk.sessions.A.last }); assert.deepEqual(world.violations, []); }
    finally { await world.dispose(); }
  });
}
const play = async (world, sequence) => { for (const event of sequence.split(', ')) await world.apply(event); };

// Astra's order (leasefix1 review, 2026-12-23): both sessions typed into one window after the clock was set and corrected.
if (directed) test('a clock set forward and corrected between two checks lets nobody in', t => scene(t, async ({ world, told }) => {
  await play(world, 'A take, ahead, B take, back, B type, A type');
  assert.equal(world.desk.sessions.A.flight?.app, 'TextEdit');
  assert.match(world.desk.sessions.B.last, /held by A;/);
  await play(world, 'A done');
  assert.equal(told(), 'ok');
}));
if (directed) test('a window lost while asleep stays lost when the clock is set back', t => scene(t, async ({ world, told }) => {
  await play(world, 'A take, sleep, B take, back, B type, A type');
  assert.match(told(), /held by B;/);
}));

// Selections and opens can raise any window of the app, so a refusal has to come before anything is sent.
for (const [tool, holder] of [['select', 'take'], ['select', 'take2'], ['open', 'take'], ['open', 'take2']]) for (const read of ['', 'A takeN, ', 'A take2, B end, '])
  if (directed && !(read.includes('take2') && holder === 'take2')) test(`${tool} sends nothing while another session has ${holder === 'take2' ? 'another' : 'that'} window of the app (first: ${read || 'nothing'})`,
    t => scene(t, async ({ world, sent, told }) => {
      await play(world, `${read}B ${holder}, B type${holder === 'take2' ? '2' : ''}, A ${tool}`);
      assert.deepEqual(sent, []);
      assert.match(told(), /held by B;/);
    }));
for (const tool of ['select', 'open']) if (directed) test(`${tool} sends nothing if another session takes a window of the app while it looks the app up`,
  t => scene(t, async ({ clock, world, driver, sent, told }) => {
    await play(world, 'A take');
    const { windowId, pid, processStart, bundleId } = APPS.TextEdit2;
    driver.onResolve = () => {
      clock.sleep(40000);
      world.desk.leases.B.acquire({ appId: bundleId, title: JSON.stringify([windowId, pid, processStart]), url: null });
      world.desk.contacted('B', 'TextEdit2');
    };
    await play(world, `A ${tool}`);
    assert.deepEqual(sent, []);
    assert.match(told(), /held by B;/);
    // B has the other window. This session keeps its own.
    driver.onResolve = undefined;
    await play(world, 'A type, A done');
    assert.equal(told(), 'ok');
  }));
// Astra's second order (2026-12-23): the last check came before the wait for the Stop control, and both sessions typed.
for (const [what, before] of [['type', 'A take, '], ['drag', 'A take, '], ['select', ''], ['open', '']]) for (const [other, events] of [
  ['is typing', 'B take, B type'], ['has typed and still holds the window', 'B take, B type, B done'], ...what === 'type' ? [['has finished', 'B take, B type, B done, B end']] : []])
  if (directed) test(`${what} sends nothing if the Mac slept while the Stop control answered and another session ${other}`, t => scene(t, async ({ world, sent, told }) => {
    await play(world, `${before}A slow, A ${what}, sleep, ${events}`);
    assert.deepEqual(world.sessions.B.driver.sent, ['typeText']);
    await play(world, 'A ready');
    assert.deepEqual(sent, []);
    assert.match(told(), other === 'has finished' ? /another session used this window/ : /held by B;/);
    assert.doesNotMatch(told(), /DRIVER_PROTOCOL/);
  }));
// A menu reserves the desktop and a drag its app. A window the call isn't bound to counts as well.
for (const what of ['menu', 'drag']) if (directed) test(`${what} sends nothing if another session took the app's other window meanwhile`, t => scene(t, async ({ world, sent, told }) => {
  await play(world, `A take, A slow, A ${what}, sleep, B take2, B type2, A ready`);
  assert.deepEqual(sent, []);
  assert.match(told(), /held by B;/);
}));
if (directed) test('a call that slept while the Stop control answered goes on if nobody else came', t => scene(t, async ({ world, sent, told }) => {
  await play(world, 'A take, A slow, A type, sleep, A ready, A done');
  assert.deepEqual([sent, told()], [['typeText'], 'ok']);
}));
if (directed) test('a Stop pressed while its control was still answering reaches the helper without the window', t => scene(t, async ({ world, driver, sent }) => {
  await play(world, 'A take, A slow, A type, sleep, B take, A stop, A ready');
  assert.deepEqual(sent, []);
  assert.equal(world.desk.sessions.A.flight, undefined);
  assert.equal(driver.released, true);
}));
for (const what of ['type', 'drag', 'menu', 'select', 'open']) if (directed) test(`${what} sends nothing if the turn ended while the Stop control answered`, t => scene(t, async ({ world, sent }) => {
  await play(world, `A take, A slow, A ${what}, A over, B take, B type, A ready`);
  assert.deepEqual(sent, []);
}));
// Interrupt each pre-dispatch lookup. Open reuses the inspected bundle ID, so its fourth lookup checks the result.
for (const [what, lookupsMade] of [['select', 3], ['open', 3]]) for (let nth = 1; nth <= lookupsMade; nth++) if (directed) test(`${what} neither sends nor reserves if the turn ended during its app lookup ${nth}`, t => scene(t, async ({ world, driver, sent }) => {
  let lookups = 0;
  driver.onResolve = () => { if (++lookups === nth) { world.sessions.A.apply('end'); return settle(); } };
  await play(world, `A ${what}`);
  assert.ok(lookups >= nth, `${lookups} lookups`);
  await world.apply('wait');
  assert.deepEqual(sent, []);
  assert.deepEqual(readRecords(world.desk.directory), []);
}));
for (const what of ['drag', 'menu', 'select', 'open']) if (directed) test(`${what} sends nothing if the app was taken away while the Stop control answered`, t => scene(t, async ({ world, sent }) => {
  await play(world, `A take, A slow, A ${what}`);
  world.sessions.A.safety.revoke(['com.apple.TextEdit']);
  await play(world, 'A ready');
  assert.deepEqual(sent, []);
}));
if (directed) test('an open turned away at the last moment leaves the session its own window', t => scene(t, async ({ world, sent, told }) => {
  await play(world, 'A take, A slow, A open, sleep, B take2, A ready');
  assert.deepEqual(sent, []);
  await play(world, 'A type, A done');
  assert.equal(told(), 'ok');
}));
if (directed) test('a selection holds the whole app until the window it raised has its own lease', t => scene(t, async ({ world, driver }) => {
  const seen = [];
  driver.onVerify = () => seen.push(readRecords(world.desk.directory).map(row => row.scope).sort().join());
  await play(world, 'A select');
  assert.ok(seen.length > 0 && seen.every(scopes => scopes === 'app'), seen.join(' | '));
  assert.deepEqual(readRecords(world.desk.directory).map(row => row.scope), ['window']);
  seen.length = 0;
  await play(world, 'A end, A open');
  assert.ok(seen.some(scopes => scopes === 'app') && seen.every(scopes => ['app', 'app,window', 'window'].includes(scopes)), seen.join(' | '));
  assert.deepEqual(readRecords(world.desk.directory).map(row => row.scope), ['window']);
}));
if (directed) test('an open that another session kept out leaves the session its own window', t => scene(t, async ({ world, told }) => {
  await play(world, 'A take, B take2, A open');
  assert.match(told(), /held by B;/);
  await play(world, 'A type, A done');
  assert.equal(told(), 'ok');
}));

// The searches put a sleep between calls. This one falls inside a drag, after its checks and before its input.
if (directed) for (const [name, others, moved] of [['alone, goes out', false, true],
  ['while another session used the window, is refused', true, false]])
  test('a drag that slept ' + name, async t => inWorld(t, async (clock, scratch) => {
    clock.reset();
    const world = await WORLDS.glide({ clock, scratch });
    try {
      await world.apply('A take');
      const { driver } = world.sessions.A;
      driver.onVerify = () => {
        driver.onVerify = undefined;
        clock.sleep(3600000);
        if (others) for (const record of readRecords(world.desk.directory)) {
          const other = new InputLease({ directory: world.desk.directory, holder: 'B', now: clock.wall, clock: clock.boot, boot: 'this boot' });
          other.acquire(record.window); other.close();
        }
      };
      await world.apply('A drag');
      assert.equal(driver.sent.length, moved ? 1 : 0);
      assert.match(world.desk.sessions.A.last, moved ? /^ok$/ : /another session used this window/);
    } finally { await world.dispose(); }
  }));
