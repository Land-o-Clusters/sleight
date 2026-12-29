// stopcheck1: every order of events against the shipped Stop code, breadth first, up to a depth.
//
// Search: each sequence is replayed from a fresh instance (no snapshot of a running program is possible), then
// followed by a fixed ending: let everything finish, send the person's message, use sleight, press Stop. Two
// sequences that leave the same observable world and the same ending are one state, and only the first is extended.
// Breadth first, so the first sequence found for a rule is a shortest one. Deleting events then confirms it.
//
// Rules, with their sources:
//   stop-not-lifted          the person's messages lift Stop (wire1-ROUND2.md). Two messages at most.
//   second-message-not-lifted  their second message after a Stop lifts it (stopfix1 round 3).
//   resume-not-lifted        their /sleight resume lifts any Stop once the release has ended (stopfix1 round 3).
//   old-message-lifts-stop   one message submitted before a Stop never lifts it, however late it arrives (stopfix1 brief).
//   false-release-claim      Stop never says released unless the release was confirmed (wire1-ROUND2.md items 3, 4).
//   stopped-reported-done    a stopped or failed call is never reported done.
//   normal-reported-stopped  a call that ended normally is never reported stopped. Its own Stop may (relay.mjs,
//                            stoppedInFlight), and so may a release its helper never answered (stop.mjs, finish).
//   healthy-call-reported-lost  a stopped call whose releases were all confirmed does not fail as lost (b82a997ae).
//   refused-without-stop     nothing is refused as stopped when nobody stopped it.
//   action-while-stopped     no new action reaches the helper while Stop holds; reads may (mac-driver.md, "Session and stop").
//   lifted-before-release    a message before the stopped call finishes does not resume (same section).
//   false-warning            a Stop after a healthy call warns nothing (wire1-ROUND2.md item 2).
//   second-card              T3's resume card comes once for each Stop and turn (D209).
//   card-without-stop        and only for a call that a Stop holds back.
//   no-card                  a call after a Stop, in a new turn, brings it.
//   stale-card               the form goes away with its call, or when a newer Stop is pressed.
//   card-outside-claude      never in Codex, whose threads in T3 can answer a form with no person.
//   wrong-way-out            a Codex Stop names a new thread, the only way out there.
//   left-behind              when everything has ended: no open call, request, timer or unaccounted held input.
//
// Replay one sequence:  STOPCHECK_REPLAY='relay: stop, message' node --test tests/stopcheck.test.mjs
// STOPCHECK_DEPTH='relay=5,driver=6' changes the depths. STOPCHECK_UNTIL=<rule> ends a search at that rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { installClock, createRelayWorld, createCardWorld, createCodexWorld, createDriverWorld } from './fixtures/stopcheck-world.mjs';

const WORLDS = { relay: createRelayWorld, card: createCardWorld, codex: createCodexWorld, driver: createDriverWorld };
const DEPTH = { relay: 4, driver: 4, late: 3, card: 3, 'card-open': 3, codex: 3, 'card-restart': 3, 'card-cleanup': 3, ...Object.fromEntries((process.env.STOPCHECK_DEPTH ?? '').split(',').filter(Boolean)
  .map(part => part.split('=')).map(([name, depth]) => [name, Number(depth)])) };
// Where each search starts. `late` begins where five events would leave it, too deep to reach from the start: a Stop has
// finished, the person has sent a message since, and another message of theirs is still in transit.
const SEARCHES = [
  { name: 'relay', world: 'relay', seed: [] },
  { name: 'driver', world: 'driver', seed: [] },
  { name: 'late', world: 'relay', seed: ['stop', 'answer:stopped', 'message', 'submit'] },
  { name: 'card', world: 'card', seed: [] },
  { name: 'codex', world: 'codex', seed: [] },
  // A yes whose fresh engine is held up, and a yes that has to try an unconfirmed cleanup again.
  { name: 'card-restart', world: 'card', seed: ['stop', 'answer:stopped', 'call', 'restart:hold', 'card:yes'] },
  { name: 'card-cleanup', world: 'card', seed: ['stop', 'answer:refused', 'call', 'card:yes'] },
  // A Stop has finished in T3 and Claude's next call has brought the card.
  { name: 'card-open', world: 'card', seed: ['stop', 'answer:stopped', 'call'] },
];
const until = process.env.STOPCHECK_UNTIL;

// Findings not fixed yet. Delete each entry as its fix lands: one that stops happening fails.
// `when` limits an entry to the circumstance that causes it, so another fault under the same rule still shows.
const KNOWN = [];
const known = (name, violation) => KNOWN.find(entry => entry.worlds.includes(name) && entry.rule === violation.rule &&
  (!entry.when || violation.when.includes(entry.when)));

async function run(name, sequence, clock, scratch, ending) {
  clock.reset();
  const world = await WORLDS[name]({ clock, scratch });
  try {
    for (const event of sequence) await world.apply(event);
    const state = world.observe(), events = world.enabled();
    const ended = await world.probe(ending);
    return { key: state + ended, events, violations: world.violations, stopped: world.stoppedAtEnd };
  } finally { await world.dispose(); }
}

// Both ways a person can end a Stop, each on its own instance.
async function runBoth(...args) {
  const result = await run(...args);
  if (result.stopped) result.violations.push(...(await run(...args, 'resume')).violations);
  return result;
}

// Drops every event the violation doesn't need.
async function shorten(name, sequence, rule, clock, scratch) {
  let best = sequence;
  for (let i = best.length - 1; i >= 0; i--) {
    const without = best.toSpliced(i, 1);
    const result = await runBoth(name, without, clock, scratch);
    if (result.violations.some(v => v.rule === rule && !known(name, v))) best = without;
  }
  return best;
}

async function search({ name, world, seed }, clock, scratch) {
  const started = performance.now(), seen = new Set(), found = new Map(), types = new Set(), expected = new Map();
  let tried = 0, longest = seed.length;
  async function visit(sequence) {
    const result = await run(world, sequence, clock, scratch);
    // Sequences that leave the same state share one resume ending.
    if (result.stopped && !seen.has(result.key)) result.violations.push(...(await run(world, sequence, clock, scratch, 'resume')).violations);
    tried++; longest = Math.max(longest, sequence.length);
    for (const violation of result.violations) {
      const entry = known(world, violation);
      if (entry) { if (!expected.has(entry)) expected.set(entry, sequence); }
      else if (!found.has(violation.rule)) found.set(violation.rule, { sequence, detail: violation.detail });
    }
    return result;
  }
  let frontier = [{ sequence: seed, events: (await visit(seed)).events }];
  for (let added = 1; added <= DEPTH[name] && !found.has(until); added++) {
    const next = [];
    level: for (const { sequence, events } of frontier) for (const event of events) {
      const extended = [...sequence, event], result = await visit(extended);
      types.add(event);
      if (!seen.has(result.key)) { seen.add(result.key); next.push({ sequence: extended, events: result.events }); }
      if (found.has(until)) break level;
    }
    frontier = next;
  }
  for (const [rule, violation] of found) violation.sequence = await shorten(world, violation.sequence, rule, clock, scratch);
  return { found, expected, coverage: { search: name, eventTypes: types.size, longestSequence: longest, distinctStates: seen.size,
    sequencesTried: tried, unexpandedAtDepth: frontier.length, seconds: Math.round((performance.now() - started) / 100) / 10,
    events: [...types].sort().join(' ') } };
}

const describe = (name, rule, { sequence, detail }) => [`${rule} (${name} world): ${detail}`,
  ...sequence.map((event, i) => `  ${i + 1}. ${event}`), '  then the ending: finish everything, message, call, Stop',
  `  replay: STOPCHECK_REPLAY='${name}: ${sequence.join(', ')}' node --test tests/stopcheck.test.mjs`].join('\n');

async function inWorld(t, body) {
  const before = { ...process.env }, scratch = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-stopcheck-'))));
  for (const key of Object.keys(process.env)) if (key.startsWith('SLEIGHT_')) delete process.env[key];
  Object.assign(process.env, { HOME: scratch, SLEIGHT_RUNTIME: 'own', SLEIGHT_TURBO: '0', SLEIGHT_HAND: '0' });
  // The runtime announces the host on every start, thousands of times here.
  const write = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => String(chunk).startsWith('sleight: host ') || write.call(process.stderr, chunk, ...rest);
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

const replay = process.env.STOPCHECK_REPLAY;
if (replay) test('replay ' + replay, async t => {
  // Event names hold colons (answer:ok, call:slow-drain), so only the first colon ends the world's name.
  const colon = replay.indexOf(':'), name = replay.slice(0, colon).trim();
  const sequence = replay.slice(colon + 1).split(',').map(event => event.trim()).filter(Boolean);
  const result = await inWorld(t, (clock, scratch) => runBoth(name, sequence, clock, scratch));
  assert.deepEqual(result.violations, [], JSON.stringify(result.violations, null, 2));
});
else for (const branch of SEARCHES) test(`every order of events keeps Stop's rules (${branch.name}, depth ${DEPTH[branch.name]}` +
  `${branch.seed.length ? ' after ' + branch.seed.join(', ') : ''})`, { timeout: 600000 }, async t => {
  const { found, expected, coverage } = await inWorld(t, (clock, scratch) => search(branch, clock, scratch));
  console.log('stopcheck coverage ' + JSON.stringify(coverage));
  for (const [entry, sequence] of expected) console.log(`stopcheck known ${branch.name} ${entry.rule}: ${sequence.join(', ')}`);
  assert.equal(found.size, 0, '\n' + [...found].map(([rule, violation]) => describe(branch.world, rule, violation)).join('\n\n') + '\n');
  if (!until && !branch.seed.length) assert.deepEqual(KNOWN.filter(entry => entry.worlds.includes(branch.world) && !expected.has(entry))
    .map(entry => entry.rule + (entry.when ? ' when ' + entry.when : '')), [], 'these known findings no longer happen: delete them from KNOWN');
  // A search that stopped reaching the product would pass by finding nothing.
  assert.ok(coverage.distinctStates > (DEPTH[branch.name] > 2 ? 100 : 5), 'the search reached almost nothing');
});
