import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import * as consent from '../plugins/sleight/lib/consent-wall.mjs';
import { engineConsent } from '../plugins/sleight/lib/consent-wall.mjs';
import { elementLines, guardedCode, readCode, windowFromText } from '../plugins/sleight/lib/document-scope.mjs';
import { allSegments, recordedSegments, completeSegments, sparseSegments, fixtureStrings, insertions, baseConsent, baseElements, gint29Recording, gint29Insertions, gint29nRecording, gpt1Recording, gint29qRecording, gint29sRecording } from './sa2m-fixtures.mjs';
import { gint29uRecording, gint29uSegments, gint29vRecording, gint29vSegments, gint29wRecording, gint29wSegments } from './sa2m-fixtures.mjs';
import { gint29yRecording, gspd4SurveySegments, gspd4HandoffSegments } from './sa2m-fixtures.mjs';
import { gint29zRecording, gint29zSegments, gtxt1Recording, gtxt1Segments } from './sa2m-fixtures.mjs';
import { gint31Recording, gint31Segments } from './sa2m-fixtures.mjs';
import { gint33Recording, gint33Segments } from './sa2m-fixtures.mjs';
import { gint34Recording, gint34Segments, gtab1Recording, gtab1Segments } from './sa2m-fixtures.mjs';
import { gint41Recording, gint41Segments, gint43Recording, gint43Segments, gint43dRecording, gint43dSegments } from './sa2m-fixtures.mjs';
import { observedFixtures, registeredRecording, registeredCorpora } from './sa2m-fixtures.mjs';
import { checkFixtures, historicalFixtures, recordings } from './sa2m-reviewed.mjs';
import { streamConsent, streamElements } from './sa2m-base.mjs';

const verdict = result => result?.blocked ? 'blocked' : result?.decline ? 'decline' : 'pass';
const gbr3 = ({ src }) => src === 'gbr3-safari-checkout.txt';
// The GBR3 checkout recording contains numbered rows 0 through 120.
const gbr3Rows = 121;
const gmb1 = ({ src }) => src.startsWith('gmb1-');
const gkw = ({ src }) => /^gkw[12]-/.test(src);
const gwk = ({ src }) => src.startsWith('gwk2-');
const gai = ({ src }) => /^(?:gai2|gmd1b|gnt2)-/.test(src);
const gtr2b = ({ src }) => src.startsWith('gtr2b-');
const gcl1 = ({ src }) => src.startsWith('payment-gate/gcl1-');
const gst1 = ({ src }) => src.startsWith('gst1-');
// The engine conformance trees and diffs are the reads tests/fixtures/engine-conformance/cases.mjs cites, each an exact copy
// of race-1017/validation-150f-rel3 events.jsonl text. GPG1's engine carts are that bank's race-safari-B-r3 handoff
// line 33 (whole) and race-firefox-B-r2 handoff line 34 (its tree, without sleight's notices).
const gec = ({ src }) => src.startsWith('engine-conformance/');
const gpg1 = ({ src }) => src.startsWith('payment-gate/gpg1-');
const extension = row => gbr3(row) || gmb1(row) || gkw(row) || gwk(row) || gai(row) || gtr2b(row) || gcl1(row) || gst1(row) || gec(row) || gpg1(row) || gint29Recording(row) || gint29nRecording(row) || gpt1Recording(row) || gint29qRecording(row) || gint29sRecording(row);
const gcl1Rows = 78 + 69;
const gtr2bRows = 405;
const legacySegments = allSegments.filter(row => !extension(row));
const gmb1Segments = allSegments.filter(gmb1);
const gmb1Recordings = recordedSegments.filter(gmb1);

test('consent inventory rejects missing, duplicate, unknown and altered recordings', () => {
  const reviewed = [...historicalFixtures, ...recordings];
  const fixture = observedFixtures.find(registeredRecording);
  assert.ok(fixture);
  const rest = observedFixtures.filter(row => row !== fixture);
  checkFixtures(observedFixtures, reviewed);
  assert.throws(() => checkFixtures(rest, reviewed), /missing fixture/);
  assert.throws(() => checkFixtures([...observedFixtures, fixture], reviewed), /duplicate fixture/);
  assert.throws(() => checkFixtures(observedFixtures, [...reviewed, fixture]), /duplicate registration/);
  assert.throws(() => checkFixtures([...rest, { ...fixture, src: 'unknown.txt' }], reviewed), /unknown fixture/);
  for (const change of [{ strings: fixture.strings - 1 }, { sha256: '0'.repeat(64) }])
    assert.throws(() => checkFixtures([...rest, { ...fixture, ...change }], reviewed), /changed fixture/);
});

for (const [label, corpus, expectedClicks] of [
  ['legacy', legacySegments, 7957],
  ['GST1 settings excerpts', recordedSegments.filter(gst1), 151],
  ['GBR3 Safari checkout', recordedSegments.filter(gbr3), gbr3Rows],
  ['GMB1 recordings', gmb1Recordings, 448],
  ['GKW recordings', recordedSegments.filter(gkw), 890],
  ['GWK2 recordings', recordedSegments.filter(gwk), 266],
  ['GAI menu and Word recordings', recordedSegments.filter(gai), 222],
  ['GTR2B survey, inbox and cart recordings', recordedSegments.filter(gtr2b), gtr2bRows],
  ['GCL1 handoff carts', recordedSegments.filter(gcl1), gcl1Rows],
  ['engine conformance recordings', recordedSegments.filter(gec), 851],
  ['GPG1 engine carts', recordedSegments.filter(gpg1), 121],
  ['gint29 recordings', recordedSegments.filter(gint29Recording), 3584],
  ['gint29n recordings', recordedSegments.filter(gint29nRecording), 685],
  ['GPT1 text recordings', recordedSegments.filter(gpt1Recording), 626],
  ['gint29q recordings', recordedSegments.filter(gint29qRecording), 891],
  ['gint29s recordings', recordedSegments.filter(gint29sRecording), 1297],
  ['gint29u excerpts', gint29uSegments, 128],
  ['gint29v recordings', gint29vSegments, 281],
  ['gint29w excerpts', gint29wSegments, 21],
  ['GSPD4A Firefox survey recordings', gspd4SurveySegments, 422],
  ['GSPD4B Firefox handoff recordings', gspd4HandoffSegments, 2889],
  ['gint29z Firefox identity recordings', gint29zSegments, 15],
  ['GTXT1 Safari URL recordings', gtxt1Segments, 27],
  ['gint31 Firefox recordings', gint31Segments, 449],
  ['gint33 Safari recordings', gint33Segments, 168],
  // gpto4-checkout-stop.jsonl (gint34 canary, firefox form-checkout r3) adds 2 segments and 284 targets, 0 changed.
  // gsel10, gsfw1 and gtx2's gint34-canary recordings add 12 segments and 209 targets, 0 changed (gint37).
  // grev1 and gsfo1's trace excerpts add 342 segments and 342 targets, 0 changed (gint38).
  // gffo1's Firefox checkout recording adds one complete tree with 141 targets.
  ['gint34 recordings and excerpts', gint34Segments, 1759],
  ['GTAB1 Safari new-tab recordings', gtab1Segments, 270],
  // gsaf2's Firefox D44 record (gffx2-probe-trace.jsonl index 202) adds 1,310 targets to gint41's set, 0 changed (gint43).
  ['gint41 recordings and excerpts', gint41Segments, 7930],
  // gsaf1's and gsaf2's Safari and Firefox checkout recordings: 5,479 targets, 0 changed, stream verdicts equal (gint43).
  ['gint43 recordings and excerpts', gint43Segments, 5479],
  // gshown1's 18 recorded refusals (shown and current trees, 36 segments) and gtree1's 700-row MDN tree: 2,506 targets,
  // 0 changed, stream verdicts equal (gint43d). gtree1's tree had entered the legacy census as its 99th segment.
  ['gint43d recordings', gint43dSegments, 2506],
  ...registeredCorpora.map(({ label, corpus, clicks }) => [label, corpus, clicks]),
]) test(`every recorded segment and row target preserves the base verdict: ${label}`, t => {
  // GLS4 adds the recorded Scientific and Basic trees with 134 and 104 rows.
  // GPM1 adds three unique numbered/depth shapes in its 24 recorded trees.
  // GLF5's 2026-11-08T07-28-30-413Z Calculator menu transcript adds a 7-row shape.
  // The same transcript also adds two root strings.
  // GSP4 adds two recorded native trees with 460 rows between them.
  // GLR1F adds the recorded Firefox size-guide tree with 183 rows.
  // GLR1A adds Safari's 33-row tree and the 216-row travel write recording.
  // GLR1E and GLR1E2 add the recorded Notes table (153 rows) and Safari form-settings (102) and form-travel (88) trees.
  // GFX1/GFX1D and GSA1/GSA1C in the parent add four segments and 83 rows.
  // GKB1 adds Word's 150-row shape; its 38-row Safari shape is a recorded duplicate.
  assert.deepEqual(allSegments.filter(tree => tree.src.startsWith('gkb1')).map(tree => [tree.src, tree.rows.length]),
    [['gkb1-safari-demoid.txt', 38], ['gkb1-word-brief.txt', 150]]);
  // GSR1 contributes the recorded Firefox form and Word dialog shapes.
  assert.deepEqual(allSegments.filter(tree => tree.src === 'gsr1-recorded-trees.json').map(tree => tree.rows.length), [106, 56]);
  assert.deepEqual(allSegments.filter(tree => tree.src === 'gtr1-firefox-survey-p09.txt').map(tree => tree.rows.length), [206]);
  assert.deepEqual(allSegments.filter(tree => tree.src === 'gmn1-textedit-format.txt').map(tree => tree.rows.length), [57]);
  // GMB1 adds 3 shapes. Its 57-row Format shape duplicates GMN1, which stays
  // the representative. The original 98 segments and 7,957 verdicts stay pinned.
  assert.equal(legacySegments.length, 98);
  assert.deepEqual(gmb1Segments.map(tree => [tree.src, tree.rows.length]), [
    ['gmb1-textedit-window.txt', 43], ['gmb1-word-edit.txt', 177], ['gmb1-word-format.txt', 171],
  ]);
  // GWK2's memo and brief each have 133 rows and share one numbered/depth
  // shape. Keep the legacy corpus fixed and pin this extension separately.
  // The engine conformance trees add three shapes and GPG1's carts two.
  assert.equal(allSegments.length, 121);
  assert.deepEqual(allSegments.filter(gec).map(tree => [tree.src, tree.rows.length]), [
    ['engine-conformance/07.tree.txt', 108], ['engine-conformance/09.tree.txt', 109], ['engine-conformance/12.tree.txt', 97],
  ]);
  assert.deepEqual(allSegments.filter(gpg1).map(tree => [tree.src, tree.rows.length]), [
    ['payment-gate/gpg1-engine-firefox-cart.txt', 65], ['payment-gate/gpg1-engine-safari-cart.txt', 56],
  ]);
  assert.equal(recordedSegments.filter(gec).length, 12);
  assert.deepEqual(allSegments.filter(gcl1).map(tree => [tree.src, tree.rows.length]), [
    ['payment-gate/gcl1-firefox-cart.txt', 78], ['payment-gate/gcl1-safari-cart.txt', 69],
  ]);
  assert.deepEqual(allSegments.filter(gtr2b).map(tree => [tree.src, tree.rows.length]), [
    ['gtr2b-cart.txt', 39], ['gtr2b-firefox-survey.txt', 167],
    ['gtr2b-inbox.txt', 39], ['gtr2b-safari-survey.txt', 160],
  ]);
  assert.deepEqual(allSegments.filter(gbr3).map(tree => [tree.src, tree.rows.length]),
    [['gbr3-safari-checkout.txt', gbr3Rows]]);
  assert.deepEqual(allSegments.filter(gwk).map(tree => [tree.src, tree.rows.length]),
    [['gwk2-live-word-brief.txt', 133]]);
  assert.equal(recordedSegments.filter(gwk).length, 2);
  assert.deepEqual(allSegments.filter(gkw).map(tree => [tree.src, tree.rows.length]), [
    ['gkw2-gcp1b-live-word-memo-r3-word-memo-T43.txt', 57],
    ['gkw2-gfx3-live-word-memo-T59.txt', 155],
  ]);
  assert.deepEqual(allSegments.filter(gai).map(tree => [tree.src, tree.rows.length]), [['gai2-word-brief.txt', 129], ['gmd1b-textedit-open.txt', 22]]);
  assert.equal(recordedSegments.filter(gkw).length, 9);
  assert.equal(gmb1Recordings.length, 4);
  const shape = tree => tree.rows.map(({ id, depth }) => [id, depth]);
  assert.deepEqual(shape(gmb1Recordings.find(tree => tree.src === 'gmb1-textedit-format.txt')),
    shape(allSegments.find(tree => tree.src === 'gmn1-textedit-format.txt')));
  // The five engine conformance and GPG1 shapes are complete (each has its menu bar); none is sparse.
  assert.deepEqual(completeSegments.filter(row => gec(row) || gpg1(row)).map(tree => tree.src), [
    'engine-conformance/07.tree.txt', 'engine-conformance/09.tree.txt', 'engine-conformance/12.tree.txt',
    'payment-gate/gpg1-engine-firefox-cart.txt', 'payment-gate/gpg1-engine-safari-cart.txt',
  ]);
  assert.equal(completeSegments.length, 57 + 5);
  assert.equal(sparseSegments.length, 12);
  let clicks = 0, changed = 0, blockToPass = 0;
  const counts = { base: {}, head: {} };
  const segments = [];
  for (const tree of corpus) {
    const text = tree.lines.join('\n');
    let changes = 0;
    for (const { id } of tree.rows) {
      const before = verdict(baseConsent('click', [id], text)), after = verdict(engineConsent('click', [id], text));
      if (gint41Recording(tree) || gint43Recording(tree) || gint43dRecording(tree) || registeredRecording(tree)) {
        assert.equal(verdict(streamConsent('click', [id], text)), before, `${tree.src}:${id}`);
      }
      counts.base[before] = (counts.base[before] ?? 0) + 1;
      counts.head[after] = (counts.head[after] ?? 0) + 1;
      clicks++;
      if (before !== after) { changed++; changes++; }
      if (before !== 'pass' && after === 'pass') blockToPass++;
      assert.equal(after, before, `${tree.src}:${id}`);
    }
    segments.push({ src: tree.src, rows: tree.rows.length, ids: tree.rows.map(row => row.id), changes });
  }
  t.diagnostic(JSON.stringify({ segments, clicks, changed, blockToPass, counts }));
  assert.equal(clicks, expectedClicks);
  assert.equal(blockToPass, 0);
  assert.equal(changed, 0);
});

for (const record of registeredCorpora) test('R7 elementLines counts each recorded tree separately: ' + record.label, () => {
  const roots = record.reads.filter(text => /^0 standard window/m.test(text));
  const dropped = new Map();
  let targets = 0;
  for (const text of roots) {
    const before = baseElements(text), head = elementLines(text);
    assert.deepEqual(streamElements(text), before);
    for (const id of new Set([...before.keys(), ...head.keys()])) {
      targets++;
      if (before.get(id) === head.get(id)) continue;
      assert.match(before.get(id), /^menu bar \(collapsed\)(?: |$)/);
      assert.equal(head.has(id), false);
      dropped.set(id, (dropped.get(id) ?? 0) + 1);
    }
  }
  assert.equal(roots.length, record.roots);
  assert.equal(targets, record.targets);
  assert.deepEqual(Object.fromEntries(dropped), record.dropped);
});

test('gint29w recordings keep exact select excerpts separate from the historical census', () => {
  // Address Return receipts have no string values for fixtureStrings to collect.
  assert.deepEqual([...new Set(fixtureStrings.filter(gint29wRecording).map(row => row.src))].sort(),
    ['gharn3-safari-collections.json', 'gsel9-safari-selects.json']);
  assert.deepEqual(gint29wSegments.map(segment => segment.rows.length), [1, 1, 7, 1, 1, 5, 1, 1, 3]);
  assert.equal(recordedSegments.some(gint29wRecording), false);
});

test('R7 elementLines preserves the gint29v scope outside the five decorated menu roots', () => {
  const roots = gint29vSegments.filter(({ lines }) => lines.some(line => /^0 standard window/.test(line)));
  assert.equal(roots.length, 7);
  const dropped = [];
  let targets = 0;
  for (const { src, lines } of roots) {
    const text = lines.join('\n');
    const base = baseElements(text), stream = streamElements(text), current = elementLines(text);
    for (const id of new Set([...base.keys(), ...stream.keys(), ...current.keys()])) {
      targets++;
      assert.equal(stream.get(id), base.get(id), `${src}: ${id}`);
      if (base.get(id) === current.get(id)) continue;
      assert.equal(src, 'gspd3a/trees.json');
      assert.match(base.get(id), /^menu bar \(collapsed\)(?: |$)/);
      assert.equal(current.has(id), false);
      dropped.push(id);
    }
  }
  assert.equal(targets, 269);
  assert.deepEqual(dropped, [36, 119, 40, 40, 41]);
});

test('R7 elementLines keeps the GSPD4 recordings in separate arms', () => {
  assert.equal(recordedSegments.some(gint29yRecording), false);
  assert.equal(allSegments.some(gint29yRecording), false);
  assert.equal(gspd4SurveySegments.length, 12);
  assert.equal(gspd4HandoffSegments.length, 85);
  const bySource = new Map();
  for (const { src, text } of fixtureStrings.filter(row => gint29yRecording(row) && /^0 standard window/m.test(row.text))) {
    if (!bySource.has(src)) bySource.set(src, { strings: 0, targets: 0, dropped: [] });
    const counts = bySource.get(src);
    counts.strings++;
    const base = baseElements(text), stream = streamElements(text), current = elementLines(text);
    for (const id of new Set([...base.keys(), ...stream.keys(), ...current.keys()])) {
      counts.targets++;
      assert.equal(stream.get(id), base.get(id), `${src}: ${id}`);
      if (base.get(id) === current.get(id)) continue;
      assert.match(base.get(id), /^menu bar \(collapsed\)(?: |$)/);
      assert.equal(current.has(id), false);
      counts.dropped.push(id);
    }
  }
  assert.deepEqual(Object.fromEntries(bySource), {
    'gspd4a-survey-recordings.json': { strings: 2, targets: 412, dropped: [195, 195] },
    'gspd4b-gint29s-trace.jsonl': { strings: 10, targets: 51, dropped: [] },
    'gspd4b-gint29s-transcript.jsonl': { strings: 12, targets: 986, dropped: [110, 110, 61, 61, 61, 61, 67, 67, 72, 72, 56, 56] },
    'gspd4b-gint29w-trace.jsonl': { strings: 12, targets: 62, dropped: [] },
    'gspd4b-gint29w-transcript.jsonl': { strings: 18, targets: 1724, dropped: [110, 110, 61, 61, 163, 163, 112, 112, 61, 61, 61, 61, 67, 67, 72, 72, 56, 56] },
  });
});
test('R7 elementLines checks gint29z excerpts separately', () => {
  assert.equal(recordedSegments.some(gint29zRecording), false);
  assert.equal(allSegments.some(gint29zRecording), false);
  assert.deepEqual(gint29zSegments.map(({ src, rows }) => [src, rows.length]), [
    ['gid2-firefox-handoff-trace.jsonl', 2],
    ['gid2-firefox-handoff-trace.jsonl', 6],
    ['gid2-firefox-handoff-trace.jsonl', 2],
    ['gid2-firefox-handoff-trace.jsonl', 5],
  ]);
  const roots = fixtureStrings.filter(row => gint29zRecording(row) && /^0 standard window/m.test(row.text));
  assert.deepEqual(roots.map(({ src, text }) => {
    const base = baseElements(text);
    assert.deepEqual(streamElements(text), base, src);
    assert.deepEqual(elementLines(text), base, src);
    return [src, base.size];
  }), [
    ['gid2-firefox-handoff-trace.jsonl', 6],
    ['gid2-firefox-handoff-trace.jsonl', 5],
  ]);
});
test('R7 elementLines checks all six GTXT1 Safari AX excerpts separately', () => {
  assert.equal(recordedSegments.some(gtxt1Recording), false);
  assert.equal(allSegments.some(gtxt1Recording), false);
  assert.deepEqual(gtxt1Segments.map(({ rows }) => rows.map(({ id }) => id)), [
    [0, 96, 103, 104, 105], [0, 1, 2, 3],
    [0, 96, 103, 104, 105], [0, 1, 2, 3],
    [0, 96, 103, 104, 105], [0, 1, 2, 3],
  ]);
  for (const { src, lines, rows } of gtxt1Segments) {
    const text = lines.join('\n');
    const base = baseElements(text);
    assert.deepEqual([...base.keys()], rows.map(({ id }) => id), src);
    assert.deepEqual(streamElements(text), base, src);
    assert.deepEqual(elementLines(text), base, src);
  }
});
test('R7 elementLines checks all eight gint31 Firefox AX excerpts separately', () => {
  assert.equal(recordedSegments.some(gint31Recording), false);
  assert.equal(allSegments.some(gint31Recording), false);
  const coverage = gint31Segments.map(({ src, lines, rows }) => {
    const text = lines.join('\n');
    const base = baseElements(text);
    assert.deepEqual([...base], rows.map(({ id, body }) => [id, body]), src);
    assert.deepEqual(streamElements(text), base, src);
    const expected = new Map(base);
    const omitted = rows.filter(({ depth, body }) => depth === 0 && /^menu bar \(/.test(body))
      .map(({ id }) => id);
    for (const id of omitted) expected.delete(id);
    assert.deepEqual(elementLines(text), expected, src);
    return [src, rows.length, omitted];
  });
  assert.deepEqual(coverage, [
    ['gclk1-firefox-survey.json', 3, []],
    ['gspd6-p10-recording.json', 206, [195]],
    ['gspd6-p10-recording.json', 1, []],
    ['gspd6-p10-recording.json', 22, []],
    ['gspd6-p10-recording.json', 210, [199]],
    ['gspd6-p10-recording.json', 2, []],
    ['gspd6-p10-recording.json', 2, []],
    ['gspd6-p10-recording.json', 3, []],
  ]);
});
function assertWallChoices(parser, item) {
  assert.match(parser('click', [item.accept], item.text)?.why ?? '', /Reject all/, item.src);
  assert.equal(parser('click', [item.reject], item.text)?.decline, true, item.src);
  assert.equal(parser('click', [item.reject], item.text.replace('button Reject all', 'button Use necessary cookies only'))?.decline, true, item.src);
}
for (const item of insertions) test(`real sparse wall ${item.segment + 1}: ${item.src}, ${item.anchor}, after ${item.afterId}`, () => {
  for (const parser of [baseConsent, engineConsent]) assertWallChoices(parser, item);
});
test('gint29 sparse insertion arm exercises every new root-bearing recording', () => {
  assert.equal(gint29Insertions.length, 37);
  assert.equal(gint29Insertions.filter(({ original }) => original.split('\n').filter(line => /^\t*\d+ /.test(line)).length === 1).length, 2);
  assert.equal(gint29Insertions.filter(item => item.expectedUnverifiable).length, 1);
  for (const item of gint29Insertions) {
    assert.doesNotMatch(item.text, new RegExp(`^\\t*${item.accept - 3} `, 'm'), item.src);
    assertWallChoices(baseConsent, item);
    if (!item.expectedUnverifiable) assertWallChoices(engineConsent, item);
    else for (const id of [item.accept, item.reject]) {
      const result = engineConsent('click', [id], item.text);
      assert.equal(result?.blocked, true, item.src);
      assert.match(result?.why ?? '', /could not be verified/, item.src);
    }
  }
});
for (const label of ['Reject all', 'Use necessary cookies only']) test('real sparse Firefox guard observes closure after ' + label, async () => {
  const item = insertions.find(item => item.text.includes('HTML Content') && item.anchor === 'page start');
  assert.ok(item);
  const header = 'Window: "Fixture", App: Browser\n';
  const before = header + item.text.replace(/^Window: .*\n/gm, '').replace('button Reject all', 'button ' + label);
  const after = header + item.text.split('\n')[0] + '\n\t999 text Article';
  let current = before;
  const sent = [], written = [];
  const raw = { getAXState: async () => current, click: async id => { sent.push(id); current = after; } };
  const context = { cua: { getApp: async () => raw }, nodeRepl: { write: text => written.push(text) } };
  const run = code => runInNewContext(`(async () => { ${code} })()`, context);
  await run(readCode('await cua.getApp("Browser");'));
  await run(guardedCode(`await app.click(${item.reject});`, windowFromText(before), 'Stopped.'));
  assert.deepEqual(sent, [item.reject]);
  const output = written.join('\n');
  assert.ok(output.includes('cookie wall no longer shown after clicking ' + JSON.stringify(label)));
  assert.doesNotMatch(output, /Decline confirmed|declined non-essential cookies|Decline unverified/);
});
test('sparse insertion census', t => {
  assert.equal(insertions.length, 57);
  t.diagnostic(JSON.stringify(insertions.map(({ text, ...item }) => item)));
});
test('broken stream rule fails all 57 real sparse wall insertion oracles', () => {
  const variant = runInNewContext('(' + engineConsent.toString().replace('if (id <= last)', 'if (id !== last + 1)') + ')', consent);
  let failed = 0;
  for (const item of insertions) {
    assert.throws(() => {
      assert.match(variant('click', [item.accept], item.text)?.why ?? '', /Reject all/);
      assert.equal(variant('click', [item.reject], item.text)?.decline, true);
    }, assert.AssertionError);
    failed++;
  }
  assert.equal(failed, 57);
});
test('rejected b372fdb9 stream fails 39 of 57 real sparse insertion oracles', t => {
  let acceptsBlocked = 0, rejectsDeclined = 0, failed = 0;
  for (const item of insertions) {
    if (streamConsent('click', [item.accept], item.text)?.blocked) acceptsBlocked++;
    if (streamConsent('click', [item.reject], item.text)?.decline) rejectsDeclined++;
    try {
      assert.match(streamConsent('click', [item.accept], item.text)?.why ?? '', /Reject all/);
      assert.equal(streamConsent('click', [item.reject], item.text)?.decline, true);
    } catch (error) { assert.ok(error instanceof assert.AssertionError); failed++; }
  }
  t.diagnostic(JSON.stringify({ acceptsBlocked, rejectsDeclined, failed }));
  assert.deepEqual({ acceptsBlocked, rejectsDeclined, failed }, { acceptsBlocked: 18, rejectsDeclined: 18, failed: 39 });
});
test('broken base column-zero row rule fails the G2 and address Accept oracles', () => {
  const wall = '0 standard window Fixture\n\t1 HTML content Fixture\n\t\t2 dialog\n\t\t\t3 text We use cookies\n\t\t\t4 button Accept all\n\t\t\t5 button Reject all';
  for (const line of ['4 text x', '12 Main St']) {
    const text = wall.replace('\n\t\t\t4 button', '\n' + line + '\n\t\t\t4 button');
    assert.equal(baseConsent('click', [4], text), undefined);
    assert.throws(() => assert.match(baseConsent('click', [4], text)?.why ?? '', /Reject all/), assert.AssertionError);
    assert.match(engineConsent('click', [4], text)?.why ?? '', /Reject all/);
  }
});
test('R7 elementLines checks all five gint33 Safari AX excerpts separately', () => {
  assert.equal(recordedSegments.some(gint33Recording), false);
  assert.equal(allSegments.some(gint33Recording), false);
  const expectedCoverage = [
    ['gspd8-checkout.json', 121, 111],
    ['gspd8-checkout.json', 3, undefined],
    ['gspd8-checkout.json', 3, undefined],
    ['gspd8-checkout.json', 3, undefined],
    ['gspd8b-safari-click.jsonl', 38, 28],
  ];
  assert.deepEqual(gint33Segments.map(({ src, rows }) => [src, rows.length]),
    expectedCoverage.map(([src, count]) => [src, count]));
  for (const [index, { src, lines, rows }] of gint33Segments.entries()) {
    const text = lines.join('\n');
    const base = baseElements(text);
    assert.deepEqual([...base], rows.map(({ id, body }) => [id, body]), src);
    assert.deepEqual(streamElements(text), base, src);
    // Both full reads have a decorated menu-bar root excluded from the map.
    const omittedMenuRoot = expectedCoverage[index][2];
    if (omittedMenuRoot !== undefined) {
      assert.match(base.get(omittedMenuRoot), /^menu bar \(/, src);
      base.delete(omittedMenuRoot);
    }
    assert.deepEqual(elementLines(text), base, src);
  }
});

test('R7 elementLines count over every root-bearing fixture string', t => {
  let strings = 0, targets = 0, changed = 0, dropped = 0, added = 0, streamChanged = 0;
  const gmb1Counts = { strings: 0, targets: 0, changed: 0, dropped: 0, added: 0 };
  const gkwCounts = { strings: 0, targets: 0, changed: 0, dropped: 0, added: 0 };
  const gwkCounts = { strings: 0, targets: 0, changed: 0, dropped: 0, added: 0 };
  const gecCounts = { strings: 0, targets: 0, changed: 0, dropped: 0, added: 0 };
  const gpg1Counts = { strings: 0, targets: 0, changed: 0, dropped: 0, added: 0 };
  const gint29Counts = { strings: 0, targets: 0, changed: 0, dropped: 0, added: 0 };
  const gint29nCounts = { strings: 0, targets: 0, changed: 0, dropped: 0, added: 0 };
  const gpt1Counts = { strings: 0, targets: 0, changed: 0, dropped: 0, added: 0 };
  const gint29qCounts = { strings: 0, targets: 0, changed: 0, dropped: 0, added: 0 };
  const gint29sCounts = { strings: 0, targets: 0, changed: 0, dropped: 0, added: 0 };
  const differences = [];
  for (const { src, text } of fixtureStrings.filter(s => !gint29uRecording(s) && !gint29vRecording(s) &&
      !gint29yRecording(s) && !gint29zRecording(s) && !gtxt1Recording(s) && !gint31Recording(s) && !gint33Recording(s) &&
      !gint34Recording(s) && !gtab1Recording(s) && !gint41Recording(s) && !gint43Recording(s) && !gint43dRecording(s) && !registeredRecording(s) &&
      /^0 standard window/m.test(s.text))) {
    strings++;
    const group = gmb1({ src }) ? gmb1Counts : gkw({ src }) ? gkwCounts : gwk({ src }) ? gwkCounts
      : gec({ src }) ? gecCounts : gpg1({ src }) ? gpg1Counts : gint29Recording({ src }) ? gint29Counts
      : gint29nRecording({ src }) ? gint29nCounts : gpt1Recording({ src }) ? gpt1Counts
      : gint29qRecording({ src }) ? gint29qCounts : gint29sRecording({ src }) ? gint29sCounts : undefined;
    if (group) group.strings++;
    const before = baseElements(text), after = elementLines(text);
    const stream = streamElements(text);
    for (const id of new Set([...stream.keys(), ...after.keys()])) if (stream.get(id) !== after.get(id)) streamChanged++;
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      targets++;
      if (group) group.targets++;
      if (before.get(id) !== after.get(id)) {
        changed++;
        if (group) group.changed++;
        if (!after.has(id)) dropped++;
        if (!before.has(id)) added++;
        if (group && !after.has(id)) group.dropped++;
        if (group && !before.has(id)) group.added++;
        differences.push({ src, id, before: before.get(id), after: after.get(id) });
      }
    }
  }
  t.diagnostic(JSON.stringify({ strings, targets, changed, dropped, added, streamChanged, gmb1Counts, gkwCounts, differences }));
  // The recorded Calculator trees extend the corpus, not the parser. The column-zero
  // rule refuses these decorated menu-bar roots. Pin each omission,
  // retaining zero tolerance for any other added, dropped or changed row.
  // GPM1 adds 24 before/after strings, each with the same decorated root.
  const recorded = fixtureStrings.filter(row => row.src === 'gpm1-calculator-cells.json' && /^0 standard window/m.test(row.text))
    .map(({ src, text }) => {
      const match = /^(\d+) (menu bar \(collapsed\) Secondary Actions: cancel)$/m.exec(text);
      assert.ok(match, 'each GPM1 recording retains its decorated menu root');
      return {src, id:Number(match[1]), before:match[2], after:undefined};
    });
  assert.equal(recorded.length, 24);
  // The same GLF5 transcript has two truncated root-bearing strings, 7 rows each.
  // GLR1F adds one root string and its decorated menu-bar omission.
  // GLR1A adds two root strings, 249 rows and two decorated menu roots.
  // GLR1B repeats the 183-row Firefox recording in a separate root string.
  // GLR1E and GLR1E2 add four root strings (Notes table, Safari shallow, form-settings, form-travel), each with a
  // decorated menu-bar root the column-zero rule omits.
  // The parent fixtures add eight root strings; NL1 adds one recorded duplicate.
  // GKB1's Safari and Word recordings add 2 root strings and 188 row targets.
  // GSR1 retains before/after strings for both shapes, 324 row targets in all.
  // These are the four gkb1d-live recordings cited by GMB1's test. Each has
  // one decorated depth-0 menu root, omitted by the unchanged column-zero rule.
  assert.deepEqual(gmb1Counts, { strings: 4, targets: 448, changed: 4, dropped: 4, added: 0 });
  assert.deepEqual(differences.filter(gmb1), [
    { src: 'gmb1-textedit-format.txt', id: 36, before: 'menu bar (collapsed) ID: _NS:834, Secondary Actions: cancel', after: undefined },
    { src: 'gmb1-textedit-window.txt', id: 11, before: 'menu bar (collapsed) ID: _NS:834, Secondary Actions: cancel', after: undefined },
    { src: 'gmb1-word-edit.txt', id: 138, before: 'menu bar (collapsed) ID: _NS:128, Secondary Actions: cancel', after: undefined },
    { src: 'gmb1-word-format.txt', id: 138, before: 'menu bar (collapsed) ID: _NS:128, Secondary Actions: cancel', after: undefined },
  ]);
  assert.deepEqual(gkwCounts, { strings: 10, targets: 891, changed: 4, dropped: 4, added: 0 });
  assert.deepEqual(differences.filter(gkw), [
    ['gkw1-word-memo.txt', 138],
    ['gkw2-gcp1b-live-word-memo-r1-word-memo-T8.txt', 138],
    ['gkw2-gfx3-live-word-memo-T59.txt', 143],
    ['gkw2-gkb1d-live-word-brief-T8.txt', 138],
  ].map(([src, id]) => ({ src, id, before: 'menu bar (collapsed) ID: _NS:128, Secondary Actions: cancel', after: undefined })));
  assert.deepEqual(gwkCounts, { strings: 2, targets: 266, changed: 2, dropped: 2, added: 0 });
  assert.deepEqual(differences.filter(gwk), ['gwk2-live-word-brief.txt', 'gwk2-live-word-memo.txt'].map(src => ({
    src, id: 121, before: 'menu bar (collapsed) ID: _NS:128, Secondary Actions: cancel', after: undefined,
  })));
  // GBR3 contributes one string and all 121 row IDs to the R7 union.
  // Row 111 is a decorated column-zero menu root. elementLines accepts
  // only the bare menu bar at column zero, so the frozen map alone has it.
  assert.equal(fixtureStrings.filter(gbr3).length, 1);
  assert.deepEqual(differences.filter(gbr3), [{ src: 'gbr3-safari-checkout.txt', id: 111,
    before: 'menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel', after: undefined }]);
  assert.deepEqual(differences.filter(gtr2b), []);
  assert.deepEqual(differences.filter(gcl1), [
    { src: 'payment-gate/gcl1-firefox-cart.txt', id: 67, before: 'menu bar (collapsed) Secondary Actions: cancel', after: undefined },
    { src: 'payment-gate/gcl1-safari-cart.txt', id: 59, before: 'menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel', after: undefined },
  ]);
  assert.deepEqual(differences.filter(gst1), []);
  // The engine conformance reads (12 trees, 3 diffs) and GPG1's 2 engine carts parse identically under both maps.
  assert.deepEqual(gecCounts, { strings: 15, targets: 854, changed: 0, dropped: 0, added: 0 });
  assert.deepEqual(gpg1Counts, { strings: 2, targets: 121, changed: 0, dropped: 0, added: 0 });
  assert.deepEqual(gint29Counts, { strings: 37, targets: 3586, changed: 30, dropped: 30, added: 0 });
  for (const { before, after } of differences.filter(gint29Recording)) {
    assert.match(before, /^menu bar \(collapsed\)(?: |$)/);
    assert.equal(after, undefined);
  }
  assert.deepEqual(gint29nCounts, { strings: 21, targets: 634, changed: 13, dropped: 13, added: 0 });
  assert.deepEqual(differences.filter(gint29nRecording), [
    ...['gff1-firefox-open.json', 'gpe1-handoff.jsonl', 'gpe1-p10.jsonl'].flatMap((src, i) =>
      Array.from({ length: i === 2 ? 4 : 2 }, () => ({
        src, id: 4, before: 'menu bar (collapsed) Secondary Actions: cancel', after: undefined,
      }))),
    ...[38, 42, 79, 87].map(id => ({
      src: 'gsel1-safari-selects.json', id, before: 'menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel', after: undefined,
    })),
    { src: 'gtf15-finder-tree.txt', id: 138, before: 'menu bar (collapsed) ID: _NS:1085, Secondary Actions: cancel', after: undefined },
  ]);
  assert.deepEqual(gpt1Counts, { strings: 6, targets: 626, changed: 6, dropped: 6, added: 0 });
  assert.deepEqual(differences.filter(gpt1Recording), [
    ...Array.from({ length: 4 }, () => ({ src: 'gpt1-form-travel.jsonl', id: 78 })),
    ...Array.from({ length: 2 }, () => ({ src: 'gpt1-survey-p09.jsonl', id: 187 })),
  ].map(row => ({ ...row, before: 'menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel', after: undefined })));
  // Each of these recorded strings has one decorated depth-zero menu root.
  assert.deepEqual(gint29qCounts, { strings: 14, targets: 891, changed: 14, dropped: 14, added: 0 });
  assert.deepEqual(differences.filter(gint29qRecording), [
    ...Array.from({ length: 9 }, () => ({ src: 'gff2-firefox-open.json', id: 38,
      before: 'menu bar (collapsed) Secondary Actions: cancel', after: undefined })),
    ...[
      ['gfh1-survey-p09.json', 180],
      ['gpe2-p09.jsonl', 39], ['gpe2-p09.jsonl', 39],
      ['gpe2-travel.jsonl', 39], ['gpe2-travel.jsonl', 39],
    ].map(([src, id]) => ({ src, id, before: 'menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel', after: undefined })),
  ]);
  // The three GBC1 trees and four short GFF3 trees each have a decorated menu root.
  assert.deepEqual(gint29sCounts, { strings: 8, targets: 1297, changed: 7, dropped: 7, added: 0 });
  assert.deepEqual(differences.filter(gint29sRecording), [
    ...Array.from({ length: 3 }, () => ({ src: 'gbc1-rating-recordings.json', id: 180,
      before: 'menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel', after: undefined })),
    ...Array.from({ length: 4 }, () => ({ src: 'gff3-firefox-open.json', id: 38,
      before: 'menu bar (collapsed) Secondary Actions: cancel', after: undefined })),
  ]);
  const newer = key => gmb1Counts[key] + gkwCounts[key] + gwkCounts[key] + gecCounts[key] + gpg1Counts[key] + gint29Counts[key] + gint29nCounts[key] + gpt1Counts[key] + gint29qCounts[key] + gint29sCounts[key];
  assert.equal(strings - newer('strings'), 308);
  assert.equal(targets - newer('targets'), 20937);
  assert.deepEqual(differences.filter(gai), [{ src: 'gai2-word-brief.txt', id: 117, before: 'menu bar (collapsed) ID: _NS:128, Secondary Actions: cancel', after: undefined }, { src: 'gmd1b-textedit-open.txt', id: 36, before: 'menu bar (collapsed) ID: _NS:834, Secondary Actions: cancel', after: undefined }]);
  assert.deepEqual(differences.filter(row => !extension(row)).sort((a, b) => a.src.localeCompare(b.src) || a.id - b.id), [
    { src: 'glc1-calculator-closed.txt', id: 38, before: 'menu bar (collapsed) Secondary Actions: cancel', after: undefined },
    { src: 'glc2-calculator-after-seven.txt', id: 36, before: 'menu bar (collapsed) Secondary Actions: cancel', after: undefined },
    { src: 'glr1a-safari-tree.txt', id: 15, before: 'menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel', after: undefined },
    { src: 'glr1a-travel-write.json', id: 95, before: 'menu bar (collapsed) Secondary Actions: cancel', after: undefined },
    { src: 'glr1b-firefox-size-guide.txt', id: 61, before: 'menu bar (collapsed) Secondary Actions: cancel', after: undefined },
    { src: 'glr1e-notes-table.txt', id: 35, before: 'menu bar (collapsed) ID: _NS:834, Secondary Actions: cancel', after: undefined },
    { src: 'glr1e-safari-shallow.txt', id: 15, before: 'menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel', after: undefined },
    { src: 'glr1e2-safari-form-settings.txt', id: 115, before: 'menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel', after: undefined },
    { src: 'glr1e2-safari-form-travel.txt', id: 78, before: 'menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel', after: undefined },
    { src: 'glr1f-scroll.json', id: 61, before: 'menu bar (collapsed) Secondary Actions: cancel', after: undefined },
    { src: 'gls4-calculator-basic.txt', id: 38, before: 'menu bar (collapsed) Secondary Actions: cancel', after: undefined },
    { src: 'gls4-calculator-scientific.txt', id: 68, before: 'menu bar (collapsed) Secondary Actions: cancel', after: undefined },
    { src: 'gsp4-recorded-cells.json', id: 149, before: 'menu bar (collapsed) ID: _NS:1085, Secondary Actions: cancel', after: undefined },
    { src: 'gsp4-recorded-cells.json', id: 11, before: 'menu bar (collapsed) ID: _NS:834, Secondary Actions: cancel', after: undefined },
    { src: 'gfx1-textedit-replace-save.txt', id: 11, before: 'menu bar (collapsed) ID: _NS:834, Secondary Actions: cancel', after: undefined },
    { src: 'gfx1d-textedit-insert-line.txt', id: 12, before: 'menu bar (collapsed) ID: _NS:834, Secondary Actions: cancel', after: undefined },
    { src: 'gsa1c-safari-windows.json', id: 28, before: 'menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel', after: undefined },
    { src: 'gsa1c-safari-windows.json', id: 28, before: 'menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel', after: undefined },
    { src: 'nl1-textedit.txt', id: 11, before: 'menu bar (collapsed) ID: _NS:834, Secondary Actions: cancel', after: undefined },
    { src: 'gkb1-safari-demoid.txt', id: 28, before: 'menu bar (collapsed) ID: _NS:1290, Secondary Actions: cancel', after: undefined },
    { src: 'gkb1-word-brief.txt', id: 138, before: 'menu bar (collapsed) ID: _NS:128, Secondary Actions: cancel', after: undefined },
    ...[95, 95, 47, 47].map(id => ({ src: 'gsr1-recorded-trees.json', id,
      before: id === 95 ? 'menu bar (collapsed) Secondary Actions: cancel' : 'menu bar (collapsed) ID: _NS:834, Secondary Actions: cancel', after: undefined })),
    { src: 'gtr1-firefox-survey-p09.txt', id: 195, before: 'menu bar (collapsed) Secondary Actions: cancel', after: undefined },
    { src: 'gmn1-textedit-format.txt', id: 36, before: 'menu bar (collapsed) ID: _NS:834, Secondary Actions: cancel', after: undefined },
    ...recorded,
  ].sort((a, b) => a.src.localeCompare(b.src) || a.id - b.id));
  assert.equal(changed - newer('changed'), 53 + 1 + 2);
  assert.equal(dropped - newer('dropped'), 53 + 1 + 2);
  assert.equal(added, 0);
});

function recordedElementMaps(isRecording) {
  assert.equal(recordedSegments.some(isRecording), false);
  assert.equal(allSegments.some(isRecording), false);
  // The Window: header separates the AX read from the action ledger and notices.
  const tree = text => { const at = text.search(/^Window: /m); return at > 0 ? text.slice(at) : text; };
  const roots = fixtureStrings.filter(row => isRecording(row) && /^0 standard window/m.test(row.text))
    .map(row => ({ ...row, text: tree(row.text) }));
  const omitted = new Map();
  let targets = 0;
  for (const { src, text } of roots) {
    const before = baseElements(text);
    assert.deepEqual(streamElements(text), before, src);
    targets += before.size;
    for (const [id, row] of before) {
      if (!/^menu bar \(collapsed\)/.test(row)) continue;
      const key = `${src}:${id}`;
      omitted.set(key, (omitted.get(key) ?? 0) + 1);
      before.delete(id);
    }
    assert.deepEqual(elementLines(text), before, src);
  }
  return { roots: roots.length, targets, omitted: Object.fromEntries(omitted) };
}

test('gint34 element maps keep every root-bearing recording outside the historical census', () => {
  assert.equal(gint34Segments.length, 481); // 480 through gint38, plus the gffo1 checkout read
  const { roots, targets, omitted } = recordedElementMaps(gint34Recording);
  assert.equal(roots, 38); // 37 through gint38, plus the gffo1 checkout root
  assert.equal(targets, 1314); // 1173 through gint38, plus 141 from the gffo1 checkout root
  assert.deepEqual(omitted, {
    'gturn1a-textedit-close.jsonl:11': 6, 'gturn1a-textedit-close.jsonl:12': 2,
    'gturn1c-survey.json:199': 1, 'gturn1e-shipping.json:28': 1, 'gturn1e-shipping.json:50': 4,
    'gpto4-checkout-stop.jsonl:130': 2, 'gsfw1-safari-checkout-tree.txt:111': 1,
    'gtx2-textedit.json:11': 3, 'gtx2-textedit.json:12': 1,
    'gffo1-firefox-checkout.txt:130': 1,
  });
});

test('gint41 element maps preserve all recorded roots outside the historical census', () => {
  // gint43: gsaf2's D44 record (index 202) adds 10 segments, 10 roots and 1,310 targets.
  assert.equal(gint41Segments.length, 65);
  const { roots, targets, omitted } = recordedElementMaps(gint41Recording);
  assert.equal(roots, 62);
  assert.equal(targets, 7927);
  // The same decorated menu roots are absent from the current element map.
  assert.deepEqual(omitted, {
    ...Object.fromEntries(Object.entries({ 34: 2, 49: 4, 61: 2, 77: 2, 101: 7, 110: 2, 113: 2, 121: 10,
      125: 6, 126: 3, 130: 1, 136: 2, 140: 1, 141: 2, 155: 3, 163: 1, 165: 2, 214: 2, 219: 1 })
      .map(([id, count]) => [`gffx2-probe-trace.jsonl:${id}`, count])),
    'gname1-finder-rename.txt:138': 1, 'gname1-handoff.txt:61': 1, 'gname1-shipping-link.txt:101': 1,
    'gstop1-reveal-misses.json:61': 2, 'gstop1-reveal-misses.json:195': 2,
  });
});

test('gint43 element maps preserve all recorded roots outside the historical census', () => {
  assert.equal(gint43Segments.length, 38);
  const { roots, targets, omitted } = recordedElementMaps(gint43Recording);
  assert.equal(roots, 37);
  assert.equal(targets, 5478);
  // The same decorated menu roots are absent from the current element map.
  assert.deepEqual(omitted, {
    'gsaf1-q6-trace.jsonl:155': 3, 'gsaf1-q6-trace.jsonl:101': 2, 'gsaf1-q8-trace.jsonl:122': 6,
    'gsaf1-q8-trace.jsonl:121': 6, 'gsaf1-q9-trace.jsonl:130': 1, 'gsaf1-q9-trace.jsonl:121': 1,
    'gsaf1-q9-trace.jsonl:165': 3, 'gsaf1-q9-trace.jsonl:111': 2, 'gsaf2-d43-checkout-tree.txt:111': 1,
    'gsaf2-d44-trace.jsonl:130': 5, 'gsaf2-d44-trace.jsonl:234': 2, 'gsaf2-d44-trace.jsonl:228': 1,
    'gsaf2-d44-trace.jsonl:145': 3, 'gsaf2-d51-checkout-tree.txt:111': 1,
  });
});

test('gint43d element maps preserve gshown1 and gtree1 recorded roots outside the historical census', () => {
  assert.equal(recordedSegments.some(gint43dRecording), false);
  assert.equal(allSegments.some(gint43dRecording), false);
  assert.equal(allSegments.length, 121);
  // gshown1 stores each read one line per string, so the segments come from each record's shown and current arrays.
  assert.equal(gint43dSegments.filter(row => row.src === 'gshown1-recorded-trees.json').length, 36);
  assert.deepEqual(gint43dSegments.filter(row => row.src === 'gtree1-mdn-418.json').map(({ rows }) => rows.length), [700]);
  const roots = gint43dSegments.filter(({ lines }) => lines.some(line => /^0 standard window/.test(line)));
  assert.equal(roots.length, 37);
  const omitted = {};
  let targets = 0;
  for (const { src, lines } of roots) {
    const text = lines.join('\n');
    const before = baseElements(text);
    assert.deepEqual(streamElements(text), before, src);
    targets += before.size;
    for (const [id, row] of before) {
      if (!/^menu bar \(collapsed\)/.test(row)) continue;
      omitted[`${src}:${id}`] = (omitted[`${src}:${id}`] ?? 0) + 1;
      before.delete(id);
    }
    assert.deepEqual(elementLines(text), before, src);
  }
  assert.equal(targets, 2506);
  // gshown1's Safari menu bar root is decorated in all 36 reads; gtree1's tree was cut before its menu bar.
  assert.deepEqual(omitted, { 'gshown1-recorded-trees.json:40': 30, 'gshown1-recorded-trees.json:41': 6 });
});

test('GTAB1 Safari new-tab reads preserve the element map outside the historical census', () => {
  assert.equal(recordedSegments.some(gtab1Recording), false);
  assert.equal(allSegments.some(gtab1Recording), false);
  assert.deepEqual(gtab1Segments.map(({ rows }) => rows.length), [46, 41, 3, 46, 41, 3, 46, 41, 3]);
  const roots = gtab1Segments.filter(({ lines }) => lines.some(line => /^0 standard window/.test(line)));
  assert.equal(roots.length, 6);
  const omitted = [];
  for (const { lines } of roots) {
    const text = lines.join('\n');
    const before = baseElements(text);
    assert.deepEqual(streamElements(text), before);
    for (const [id, row] of before) {
      if (!/^menu bar \(collapsed\)/.test(row)) continue;
      omitted.push(id);
      before.delete(id);
    }
    assert.deepEqual(elementLines(text), before);
  }
  assert.deepEqual(omitted, [36, 31, 36, 31, 36, 31]);
});
