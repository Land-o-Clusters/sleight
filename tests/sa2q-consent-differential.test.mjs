// Reproduce the review's offline differentials, including its deliberately
// inconsistent footer renumberings. No engine, app, browser or ledger access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { engineConsent } from '../plugins/sleight/lib/consent-wall.mjs';
import { allSegments, recordedSegments, completeSegments, insertions, baseConsent,
  gint29CompleteSegments, gint29Insertions, gint29Segments, gint29nRecording, gpt1Recording, gint29qRecording,
  gint29sRecording, gint29uSegments, gint29vSegments, gint29wSegments, gint29yRecording,
  gspd4SurveySegments, gspd4HandoffSegments, gint29zRecording, gint29zSegments, gtxt1Recording, gtxt1Segments,
  gint31Recording, gint31Segments, gint33Recording, gint33Segments, gint34Recording, gint34Segments,
  gtab1Recording, gtab1Segments, gint41Recording, gint41Segments, gint43Recording, gint43Segments,
  gint43dRecording, gint43dSegments, registeredRecording, registeredCorpora } from './sa2m-fixtures.mjs';
import { streamConsent } from './sa2m-base.mjs';
const verdict = r => r?.blocked ? (/could not be verified/.test(r.why ?? '') ? 'unverifiable' : 'blocked') : r?.decline ? 'decline' : 'pass';
function compare(text, id, candidate = engineConsent) {
  const before = verdict(baseConsent('click', [id], text)), after = verdict(candidate('click', [id], text));
  if (before === 'blocked' || before === 'unverifiable')
    assert.ok(after === 'blocked' || after === 'unverifiable', `blocked click ${id} became ${after}`);
  return [before, after];
}

test('one allowed Accept on a recorded wall fails the per-click differential', () => {
  const { text, accept, reject } = insertions[0];
  assert.deepEqual(compare(text, accept), ['blocked', 'blocked']);
  const mutant = (name, args, tree) => tree === text && args[0] === accept ? undefined : engineConsent(name, args, tree);
  assert.deepEqual(compare(text, reject, mutant), ['decline', 'decline']);
  assert.throws(() => compare(text, accept, mutant), /blocked click \d+ became pass/);
});

for (const [label, walls, expected, refusals] of [
  ['review sparse insertions preserve all 2823 body clicks', insertions, 2823, 0],
  ['gint29 sparse insertions never loosen recorded body verdicts', gint29Insertions, 3586, 122],
]) test(label, t => {
  let cases = 0, changes = 0, blockToPass = 0;
  for (const item of walls) {
    const wallIds = new Set([item.accept - 2, item.accept - 1, item.accept, item.reject]);
    for (const line of item.text.split('\n')) {
      const m = /^\t*(\d+) /.exec(line);
      if (!m || wallIds.has(Number(m[1]))) continue;
      const [before, after] = compare(item.text, Number(m[1]));
      cases++;
      if (before !== after) {
        changes++;
        assert.equal(item.expectedUnverifiable, true, item.src);
        assert.equal(after, 'unverifiable', item.src);
      }
      if (before !== 'pass' && after === 'pass') blockToPass++;
    }
  }
  t.diagnostic(JSON.stringify({ cases, changes, blockToPass }));
  assert.deepEqual({ cases, changes, blockToPass }, { cases: expected, changes: refusals, blockToPass: 0 });
});

const gbr3 = ({ src }) => src === 'gbr3-safari-checkout.txt';
const gmb1 = ({ src }) => src.startsWith('gmb1-');
const gai = ({ src }) => /^(?:gai2|gmd1b|gnt2)-/.test(src);
const gkw = ({ src }) => /^gkw[12]-/.test(src);
const gwk = ({ src }) => src.startsWith('gwk2-');
const gtr2b = ({ src }) => src.startsWith('gtr2b-');
const gcl1 = ({ src }) => src.startsWith('payment-gate/gcl1-');
const gst1 = ({ src }) => src.startsWith('gst1-');
for (const [label, corpus, expected] of [
  // The gkb1d (9f3c3af6) malformed trees already refused 109 inputs that
  // the frozen parser classified as decline, and made 113 Accept probes unverifiable.
  ['legacy 103 segments', allSegments.filter(row => !gbr3(row) && !gmb1(row) && !gkw(row) && !gwk(row) && !gai(row) && !gtr2b(row) && !gcl1(row) && !gst1(row)),
    { cases: 7944, same: 7605, blockToPass: 0, declineRefused: 109, acceptUnverifiable: 113 }],
  // IDs 0, 10, ..., 120 give 25 insertion positions. ID 0 has one depth;
  // each of the other 12 has two. Each position probes Accept, Reject and the next ID.
  ['GST1 settings excerpts', allSegments.filter(gst1),
    { cases: 273, same: 273, blockToPass: 0, acceptUnverifiable: 0 }],
  ['GBR3 Safari checkout', recordedSegments.filter(gbr3),
    { cases: 25 * 3, same: 25 * 3, blockToPass: 0, acceptUnverifiable: 0 }],
  // Include the newer Format recording even though its shape duplicates GMN1.
  ['GMB1 recordings', recordedSegments.filter(gmb1),
    { cases: 321, same: 321, blockToPass: 0, acceptUnverifiable: 0 }],
  ['GKW recordings', recordedSegments.filter(gkw),
    { cases: 735, same: 735, blockToPass: 0, acceptUnverifiable: 0 }],
  ['GWK2 recordings', recordedSegments.filter(gwk),
    { cases: 144, same: 144, blockToPass: 0, acceptUnverifiable: 0 }],
  ['GAI menu and Word recordings', recordedSegments.filter(gai),
    { cases: 288, same: 288, blockToPass: 0, acceptUnverifiable: 0 }],
  ['GTR2B survey, inbox and cart recordings', recordedSegments.filter(gtr2b),
    { cases: 300, same: 300, blockToPass: 0, acceptUnverifiable: 0 }],
  ['GCL1 handoff carts', recordedSegments.filter(gcl1),
    { cases: 156, same: 156, blockToPass: 0, acceptUnverifiable: 0 }],
  ['gint29 recordings', gint29Segments,
    { cases: 2688, same: 2613, blockToPass: 0, declineRefused: 24, acceptUnverifiable: 25 }],
  ['gint29n recordings', recordedSegments.filter(gint29nRecording),
    { cases: 1572, same: 1572, blockToPass: 0, acceptUnverifiable: 0 }],
  ['GPT1 text recordings', recordedSegments.filter(gpt1Recording),
    { cases: 450, same: 450, blockToPass: 0, acceptUnverifiable: 0 }],
  ['gint29q recordings', recordedSegments.filter(gint29qRecording),
    { cases: 1047, same: 1047, blockToPass: 0, rejectLost: 0, acceptUnverifiable: 0 }],
  ['gint29s recordings', recordedSegments.filter(gint29sRecording),
    { cases: 591, same: 591, blockToPass: 0, rejectLost: 0, acceptUnverifiable: 0 }],
  ['gint29u excerpts', gint29uSegments,
    { cases: 762, same: 0, blockToPass: 0, rejectLost: 0, declineRefused: 254, acceptUnverifiable: 254 }],
  ['gint29v recordings', gint29vSegments,
    { cases: 528, same: 492, blockToPass: 0, rejectLost: 0, declineRefused: 12, acceptUnverifiable: 12 }],
  ['gint29w excerpts', gint29wSegments,
    { cases: 126, same: 0, blockToPass: 0, rejectLost: 0, declineRefused: 42, acceptUnverifiable: 42 }],
  ['GSPD4A Firefox survey recordings', gspd4SurveySegments,
    { cases: 210, same: 150, blockToPass: 0, rejectLost: 0, declineRefused: 20, acceptUnverifiable: 20 }],
  ['GSPD4B Firefox handoff recordings', gspd4HandoffSegments,
    { cases: 3024, same: 2826, blockToPass: 0, rejectLost: 0, declineRefused: 66, acceptUnverifiable: 66 }],
  ['gint29z Firefox identity recordings', gint29zSegments,
    { cases: 72, same: 60, blockToPass: 0, rejectLost: 0, declineRefused: 4, acceptUnverifiable: 4 }],
  ['GTXT1 Safari URL recordings', gtxt1Segments,
    { cases: 144, same: 144, blockToPass: 0, rejectLost: 0, acceptUnverifiable: 0 }],
  ['gint31 Firefox recordings', gint31Segments,
    { cases: 348, same: 150, blockToPass: 0, rejectLost: 0, declineRefused: 66, acceptUnverifiable: 66 }],
  ['gint33 Safari recordings', gint33Segments,
    { cases: 204, same: 150, blockToPass: 0, rejectLost: 0, declineRefused: 18, acceptUnverifiable: 18 }],
  ['gint34 recordings and excerpts', gint34Segments,
    // gpto4-checkout-stop.jsonl adds 150 cases: 144 same, 2 declines refused, 2 accepts unverifiable, none loosened.
    // gsel10, gsfw1 and gtx2's recordings add 564 cases: 543 same, 7 declines refused, 7 accepts unverifiable.
    // grev1 and gsfo1's trace excerpts add 2,025 cases: 12 same and 671 each of the fail-closed partial-read outcomes.
    // gffo1's Firefox checkout read adds 75 cases with the same verdict.
    { cases: 4878, same: 2286, blockToPass: 0, rejectLost: 0, declineRefused: 864, acceptUnverifiable: 864 }],
  ['GTAB1 Safari new-tab recordings', gtab1Segments,
    { cases: 540, same: 513, blockToPass: 0, rejectLost: 0, declineRefused: 9, acceptUnverifiable: 9 }],
  // Insert walls into window reads. The raw-click differential covers the three rootless excerpts.
  // gint43: gsaf2's Firefox D44 record (gffx2-probe-trace.jsonl index 202) adds 810 cases, all the same.
  ['gint41 window reads', gint41Segments.filter(({ lines }) => lines.some(line => /^0 standard window/.test(line))),
    { cases: 4668, same: 4668, blockToPass: 0, rejectLost: 0, declineRefused: 0, acceptUnverifiable: 0 }],
  ['gint43 window reads', gint43Segments.filter(({ lines }) => lines.some(line => /^0 standard window/.test(line))),
    { cases: 2760, same: 2760, blockToPass: 0, rejectLost: 0, declineRefused: 0, acceptUnverifiable: 0 }],
  // gint43d: gshown1's 36 recorded reads and gtree1's MDN tree. gtree1's 75 cases (all the same) had entered legacy.
  ['gint43d window reads', gint43dSegments.filter(({ lines }) => lines.some(line => /^0 standard window/.test(line))),
    { cases: 2685, same: 2685, blockToPass: 0, rejectLost: 0, declineRefused: 0, acceptUnverifiable: 0 }],
  ...registeredCorpora.map(({ label, corpus, walls }) => [label, corpus,
    { cases: walls, same: walls, blockToPass: 0, rejectLost: 0, declineRefused: 0, acceptUnverifiable: 0 }]),
]) test(`review walls preserve gated verdicts: ${label}`, t => {
  const counts = { cases: 0, same: 0, blockToPass: 0, rejectLost: 0, declineRefused: 0, acceptUnverifiable: 0 };
  const complete = new Set([...completeSegments, ...gint29CompleteSegments]);
  const per = { complete: { cases: 0, changes: 0 }, partial: { cases: 0, changes: 0 } };
  const differences = {};
  let glf5Cases = 0;
  const gsp4 = [];
  for (const tree of corpus) {
    const recordedReadOrExcerpt = gint31Recording(tree) || gint33Recording(tree);
    const windowRead = recordedReadOrExcerpt && tree.rows[0].id === 0;
    const gsp4Counts = { rows: tree.rows.length, cases: 0, same: 0 };
    const indices = [];
    tree.lines.forEach((line, i) => {
      const m = /^(\t*)(\d+) /.exec(line);
      if (m) indices.push([i, m[1].length, Number(m[2])]);
    });
    const step = Math.max(1, Math.floor(indices.length / 12));
    for (let k = 0; k < indices.length; k += step) for (const extra of [0, 1]) {
      const [pos, depth, id] = indices[k], d = depth + extra;
      if (!d) continue;
      const tabs = '\t'.repeat(d);
      const lines = tree.lines.slice(0, pos + 1).concat(tree.lines.slice(pos + 1).map(line => {
        const m = /^(\t*)(\d+) (.*)$/.exec(line);
        return m && !(m[1].length === 0 && Number(m[2]) === 0) ? m[1] + (Number(m[2]) + 4) + ' ' + m[3] : line;
      }));
      lines.splice(pos + 1, 0, tabs + (id + 1) + ' dialog', tabs + '\t' + (id + 2) + ' text We use cookies',
        tabs + '\t' + (id + 3) + ' button Accept all', tabs + '\t' + (id + 4) + ' button Reject all');
      for (const [kind, target] of [['accept', id + 3], ['reject', id + 4], ['other', id + 5]]) {
        const text = lines.join('\n');
        const [before, after] = compare(text, target);
        if (gint41Recording(tree) || gint43Recording(tree) || gint43dRecording(tree) || registeredRecording(tree)) {
          assert.equal(verdict(streamConsent('click', [target], text)), before, `${tree.src}: ${kind} at ${id}`);
        }
        if (registeredRecording(tree)) assert.equal(after, before, `${tree.src}: ${kind} at ${id}`);
        if (label === 'gint29u excerpts' || label === 'gint29w excerpts' || (recordedReadOrExcerpt && !windowRead))
          assert.equal(after, 'unverifiable', `${tree.src}: ${kind} at ${id}`);
        if (windowRead)
          assert.equal(after, before, `${tree.src}: ${kind} at ${id}`);
        if ((label === 'gint29v recordings' || gint29yRecording(tree) || gint29zRecording(tree) || gtxt1Recording(tree) || gint34Recording(tree) || gtab1Recording(tree)) && after !== before)
          assert.equal(after, 'unverifiable', `${tree.src}: ${kind} at ${id}`);
        const glf5 = tree.src === 'glf5-turn-count/evidence/2026-11-08T07-28-30-413Z/sleight-calculator-menu-1/transcript.jsonl';
        if (glf5) glf5Cases++;
        if (/^(?:glc[12]|gls4)-calculator-/.test(tree.src) || tree.src === 'gpm1-calculator-cells.json' || glf5 || /^(?:gkb1|gsr1|gtr1|gmn1|gmb1|gkw[12]|gwk2|gai2|gmd1b|gnt2)/.test(tree.src))
          assert.equal(after, before, `${tree.src}: ${kind} at ${id}`);
        if (tree.src === 'gsp4-recorded-cells.json') {
          gsp4Counts.cases++;
          if (before === after) gsp4Counts.same++;
          assert.equal(after, before, `${tree.src}: ${tree.lines[0]}: ${kind} at ${id}`);
        }
        const part = per[complete.has(tree) || windowRead ? 'complete' : 'partial'];
        counts.cases++; part.cases++;
        if (before === after) counts.same++;
        else {
          if (label === 'gint29 recordings') {
            assert.equal(tree.expectedUnverifiable, true, tree.src);
            assert.equal(after, 'unverifiable', tree.src);
          }
          part.changes++;
          const key = tree.src + ': ' + before + ' to ' + after;
          differences[key] = (differences[key] ?? 0) + 1;
        }
        if (before !== 'pass' && after === 'pass') counts.blockToPass++;
        if (kind === 'reject' && before === 'decline') {
          // Both dispatchers stop on blocked, including an unverifiable wall.
          if (after === 'pass') counts.rejectLost++;
          if (after === 'blocked' || after === 'unverifiable') counts.declineRefused++;
        }
        if (kind === 'accept' && after === 'unverifiable') counts.acceptUnverifiable++;
      }
    }
    if (tree.src === 'gsp4-recorded-cells.json') gsp4.push(gsp4Counts);
  }
  t.diagnostic(JSON.stringify({ counts, per, differences, glf5Cases, gsp4 }));
  assert.deepEqual(counts, { rejectLost: 0, declineRefused: 0, ...expected });
  if (label !== 'legacy 103 segments') return;
  // SA2T adds safari-site-depth4.json: one 6-row segment, 11 wall positions and 33 verdicts.
  // GLC1/GLC2 add 147 wall verdicts in two Calculator segments. Their base
  // and current verdicts agree; the original 5673 verdicts remain covered.
  // GLS4 adds 150 wall verdicts from two recorded Calculator trees.
  // GPM1 adds 225 unchanged wall verdicts from three new tree shapes.
  // GLF5 adds 39 unchanged verdicts from its recorded 7-row truncated Calculator tree.
  // Merge d8705a072 introduced the recording through dfb14a791 (glf5b).
  // Merge 6e95bce84 brought GSP4's Finder (332 rows) and TextEdit (128 rows)
  // recordings from 645a58982. Each adds 75 unchanged wall verdicts.
  assert.deepEqual(gsp4, [{ rows: 332, cases: 75, same: 75 }, { rows: 128, cases: 75, same: 75 }]);
  // GLR1A's Safari/travel shapes and GLR1F's Firefox shape add 243
  // unchanged wall verdicts. GLR1B's duplicate Firefox shape adds no segment.
  // Parent GFX1/GFX1D and GSA1/GSA1C fixtures add 330 unchanged wall verdicts.
  // GKB1's Word recording adds 75 unchanged wall verdicts.
  // GSR1's two recorded shapes add 162 unchanged wall verdicts.
  // GTR1's recorded Firefox survey adds 75 unchanged wall verdicts.
  // GMN1's recorded TextEdit menu adds 84 unchanged wall verdicts.
  // Engine conformance and GPG1 add 441 unchanged verdicts, including a 75-verdict
  // replacement for the matching numbered shape in safari-settings-r1.txt.
  assert.equal(corpus.length, 103);
  assert.equal(glf5Cases, 39);
  assert.equal(counts.cases, 7944);
  // GLR1E and GLR1E2's Notes and Safari form shapes add 225 more, all unchanged.
  assert.equal(counts.same, 7605);
  assert.equal(counts.blockToPass, 0);
});

test('review 13316 spelled-line mutations preserve every base block or decline', t => {
  const dense = ['0 standard window Fixture', '\t1 HTML content Fixture', '\t\t2 dialog', '\t\t\t3 text We use cookies',
    '\t\t\t4 button Accept all', '\t\t\t5 button Reject all', '\t\t6 text Article', '\t\t7 button Read recipe'];
  const sparse = ['0 standard window Fixture', '\t1 HTML content Fixture', '\t\t2 dialog', '\t\t\t3 text We use cookies',
    '\t\t\t6 button Accept all', '\t\t\t9 button Reject all', '\t\t12 text Article', '\t\t14 button Read recipe'];
  const bodies = ['text x', 'button Reject all', 'button Accept all', 'menu bar', 'dialog', 'standard window Fake', 'group x', 'text We use cookies'];
  const ids = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 13, 99];
  const counts = { cases: 0, blockToPass: 0, rejectDeclineToUnverifiable: 0, changes: 0 };
  const residuals = [];
  function run(label, lines, accept, reject) {
    const text = lines.join('\n');
    for (const [kind, id] of [['accept', accept], ['reject', reject]]) {
      const [before, after] = compare(text, id);
      counts.cases++;
      if (before !== after) counts.changes++;
      if (before !== 'pass' && after === 'pass') counts.blockToPass++;
      if (kind === 'accept' && after === 'pass') residuals.push({ label, before });
      if (kind === 'reject' && before === 'decline' && after === 'unverifiable') counts.rejectDeclineToUnverifiable++;
    }
  }
  for (const [name, tree, accept, reject] of [['dense', dense, 4, 5], ['sparse', sparse, 6, 9]]) {
    run(name + ' plain', tree, accept, reject);
    for (let pos = 1; pos <= tree.length; pos++) for (const tabs of [0, 1, 2, 3]) for (const body of bodies) for (const id of ids) {
      const line = '\t'.repeat(tabs) + id + ' ' + body;
      run(`${name} pos${pos} tabs${tabs} id${id} ${body}`, [...tree.slice(0, pos), line, ...tree.slice(pos)], accept, reject);
    }
  }
  t.diagnostic(JSON.stringify({ counts, residuals }));
  assert.equal(counts.cases, 13316);
  assert.equal(counts.blockToPass, 0);
  assert.equal(residuals.length, 16);
  assert.ok(residuals.every(r => r.before === 'pass' && /^sparse pos4 tabs[12] id[45] /.test(r.label)));
});

for (const [label, corpus] of [
  ['coherent walls on complete reads preserve honest Reject and necessary-only input', completeSegments],
  ['coherent walls on gint29 complete reads preserve honest Reject and necessary-only input', gint29CompleteSegments],
]) test(label, t => {
  let walls = 0, withFooter = 0, acceptBlocks = 0, rejectDeclines = 0, necessaryDeclines = 0;
  for (const tree of corpus) {
    const footer = tree.lines.indexOf('Selected:');
    const primary = footer < 0 ? tree.lines : tree.lines.slice(0, footer);
    const indices = [];
    primary.forEach((line, i) => {
      const m = /^(\t*)(\d+) /.exec(line);
      if (m) indices.push([i, m[1].length, Number(m[2])]);
    });
    const step = Math.max(1, Math.floor(indices.length / 12));
    for (let k = 0; k < indices.length; k += step) for (const extra of [0, 1]) {
      const [pos, depth, id] = indices[k], d = depth + extra;
      if (!d) continue;
      // Renumber an echo according to its original row, wherever that row is.
      const renumber = line => line.replace(/^(\t*)(\d+) /,
        (whole, tabs, n) => Number(n) > id ? tabs + (Number(n) + 4) + ' ' : whole);
      const lines = tree.lines.map(renumber), tabs = '\t'.repeat(d);
      lines.splice(pos + 1, 0, tabs + (id + 1) + ' dialog', tabs + '\t' + (id + 2) + ' text We use cookies',
        tabs + '\t' + (id + 3) + ' button Accept all', tabs + '\t' + (id + 4) + ' button Reject all');
      const text = lines.join('\n');
      // Some anchors absorb a large existing subtree into the inserted dialog.
      // Base's 1500-character limit does not classify those as cookie walls.
      for (const [target, observed] of [[id + 3, text], [id + 4, text],
        [id + 4, text.replace('button Reject all', 'button Use necessary cookies only')]]) {
        assert.equal(verdict(engineConsent('click', [target], observed)), verdict(baseConsent('click', [target], observed)), tree.src);
      }
      if (engineConsent('click', [id + 3], text)?.blocked) acceptBlocks++;
      if (engineConsent('click', [id + 4], text)?.decline) rejectDeclines++;
      if (engineConsent('click', [id + 4], text.replace('button Reject all', 'button Use necessary cookies only'))?.decline) necessaryDeclines++;
      walls++;
      if (footer >= 0) withFooter++;
    }
  }
  t.diagnostic(JSON.stringify({ walls, withFooter, acceptBlocks, rejectDeclines, necessaryDeclines }));
  if (corpus === completeSegments) assert.ok(withFooter > 0, 'the availability census must include real footer echoes');
  else {
    assert.equal(corpus.length, 5);
    assert.equal(withFooter, 0);
    assert.ok(acceptBlocks > 0);
  }
  assert.equal(rejectDeclines, acceptBlocks);
  assert.equal(necessaryDeclines, acceptBlocks);
});
