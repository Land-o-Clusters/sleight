// gffx2: Safari's checkout contact fill, replayed from the 2026-12-08 05:22Z live probe run (record 27 of
// tests/fixtures/gffx2-probe-trace.jsonl). setValue on the unfocused Reference code field refused AX_UNAVAILABLE at
// step set-value-send with nothing sent (Safari's focus proof failed on an AX read). The base fell back to a click and
// then lost the field: the checkout tree changed (Safari flags the web area and its scroll area focused) and no D30
// refocus was armed. D30 allows one same-field refocus after a refusal that delivered no input.
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// gfix43: GFFX2_MUTANT names a broken variant of mac-driver/diff.mjs (the parent's rebind runs there); each must fail
// a test below. Each anchor must occur exactly once in the module.
const TRANSITION_ROWS = 'if (i !== index && (i !== prior || !outsideSurface(row))) return false;';
const MUTANTS = {
  // D30's transition without the allowance for the previously focused row giving up focus (an earlier batch field).
  'prior-focus': [[TRANSITION_ROWS, 'if (i !== index) return false;']],
  // D30's transition crediting any change to a row other than the field and the previously focused row.
  'other-rows': [['!sameNonFocusLines(basis.snapshot.text, current.snapshot.text) || ', ''],
    [TRANSITION_ROWS, 'if (i !== index && i !== prior) return true;']],
};
if (process.env.GFFX2_MUTANT) {
  const mutant = MUTANTS[process.env.GFFX2_MUTANT];
  assert.ok(mutant, 'unknown GFFX2_MUTANT');
  registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith('/plugins/sleight/lib/mac-driver/diff.mjs')) return loaded;
    let source = String(loaded.source);
    for (const [from, to] of mutant) {
      assert.equal(source.split(from).length, 2, 'unique mutation anchor: ' + from);
      source = source.replace(from, to);
    }
    return { ...loaded, source };
  } });
}
const { plain } = await import('./fixtures/gpm7-runtime.mjs');
const { focusReplayRead, recorded, replayRuntime } = await import('./fixtures/gffx2-replay.mjs');

const options = { skip: replWorkerSkip, timeout: 30000 };
const effect = result => plain(result).split('\n').find(line => /^fill \d+ ->/.test(line)) ?? plain(result).slice(0, 400);
async function replayFill(t, changes = {}, code = 'await app.fill(24, "probe-one");') {
  const recording = recorded(27);
  const firstRead = recording.wire.find(wire => wire.method === 'getAXState').answer;
  const first = changes.read && changes.read(structuredClone(firstRead), []);
  const run = await replayRuntime(t, recording, {
    ...changes, ...first && { first }, read: focusReplayRead(recording, changes.read),
  });
  assert.equal(run.acquired.isError, false, plain(run.acquired));
  const result = await run.js(code);
  return { ...run, result, line: effect(result) };
}

// gsaf2 (D43): only the field's own web area and the scroll area directly holding it may change, and only by their
// focused state. Here the row holding that scroll area is a scroll area too and turns focused after the click: it is
// not the field's own, so D30's transition fails and the retry never runs.

// gsaf2 (G9.1, Neon review of gsaf1): Safari's unread focus proof on a field D30 does not cover (here the recorded
// Reference code field relabelled "Confirm code", a consequential label) must stop the verb as a parent safety
// refusal. Before the fix fill took it as an ordinary focus refusal and clicked the field, then wrote again.
// D157 (strip1b) deleted fill's D30 refocus-and-retry rung, so a failed set-value write is not retried by click.
for (const code of ['await app.fill(24, "probe-one");', 'await app.fillBatch([[24, "probe-one"]]);'])
  test(`G9.1: an unread focus proof on a field D30 does not cover sends no click and no second write (${code.slice(10, 19)})`, options, async t => {
    const relabel = reply => ({ ...reply, text: reply.text.replaceAll('Reference code', 'Confirm code') });
    const run = await replayFill(t, { read: relabel, repeat: { setValue: 1 } }, code);
    assert.deepEqual(run.posts, [['setValue', 24, 'probe-one']], plain(run.result).slice(0, 600));
  });

// gint43 (gsaf2 with gbatch2): a Safari fillBatch sends each field's write as its own native setValue, so D39's focus
// proof (with D43's own document rows and D51's field relation) runs for each field, never once for the batch. Here
// Safari's unread focus proof refuses the first write of each contact field (the recorded refusal); each field then
// gets its own D30 refocus and retry. The reads follow the clicks: the clicked field is the focused one (its flag and
// the read's focused-element line), and a written field shows its value.
// gfix43: gint43a's version of this replay rewrote the fields' focus flags but kept the recorded line "The focused UI
// element is 24 ...", so after the click on 27 the read flagged 27 focused and named 24 as the focused element. D30's
// transition takes the focused element from that line and refused, both rows fell to the plain identity match (which
// refuses a changed row), and the batch stopped BATCH_TARGET_UNPROVED at its rebind of row 24. A real read names the
// clicked field in both places. `changed.values` are values nobody in the batch wrote, keyed by row, shown from the
// read after `changed.after` clicks.
function contactReplay(fields, { changed } = {}) {
  const attempts = new Map(), sends = [];
  const refuse = (method, params) => {
    if (method !== 'setValue') return false;
    const row = params.args[0], count = (attempts.get(row) ?? 0) + 1;
    attempts.set(row, count);
    sends.push(Object.keys(params).sort().join(','));
    return count === 1;
  };
  const pattern = new RegExp(`^(\\t*)(${fields.join('|')}) text field \\(([^)]*)\\)(.*)$`);
  const focusLine = /^(?:The focused UI element is |sleight: no element in this read reports focus\.$)/;
  const follow = (reply, posts) => {
    const clicks = posts.filter(([method]) => method === 'click');
    const focused = clicks.at(-1)?.[1];
    const written = new Map(posts.filter(([method, row]) => method === 'setValue' && attempts.get(row) >= 2)
      .map(([, row, text]) => [row, text]));
    if (changed && clicks.length >= changed.after)
      for (const [row, text] of Object.entries(changed.values)) written.set(Number(row), text);
    const lines = reply.text.split('\n').map(line => {
      const match = pattern.exec(line);
      if (!match) return line;
      const [, tabs, row, flags, rest] = match;
      const kept = flags.split(', ').filter(flag => flag !== 'focused');
      const value = written.has(Number(row)) ? ', Value: ' + written.get(Number(row)) : '';
      return `${tabs}${row} text field (${[...Number(row) === focused ? ['focused'] : [], ...kept].join(', ')})${rest}${value}`;
    });
    const own = focused === undefined ? undefined : lines.find(line => pattern.exec(line)?.[2] === String(focused));
    const text = lines.map(line => own && focusLine.test(line) ? 'The focused UI element is ' + own.trim() : line).join('\n');
    return { ...reply, text };
  };
  return { attempts, sends, refuse, follow };
}
async function replayBatch(t, fields, code, options) {
  const replay = contactReplay(fields, options);
  const firstRead = recorded(27).wire.find(wire => wire.method === 'getAXState').answer;
  const run = await replayRuntime(t, recorded(27), { refuse: replay.refuse, read: replay.follow,
    first: replay.follow(structuredClone(firstRead), []) });
  assert.equal(run.acquired.isError, false, plain(run.acquired));
  const result = await run.js(code);
  return { ...run, ...replay, result, line: plain(result).slice(0, 600) };
}

// gfix43: D30's refocus credits only focus changes, and the batch only its own verified writes. An earlier batch field
// whose value something else changed by the refocus read stops the batch before the second field's retry, as does a
// field outside the batch that changed then.
