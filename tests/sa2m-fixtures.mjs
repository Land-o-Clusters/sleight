// Offline recorded-tree corpus. No relay, browser, ledger or host access.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkFixtures, historicalFixtures, recordings } from './sa2m-reviewed.mjs';
export { baseConsent, baseElements } from './sa2m-base.mjs';

const strings = value => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
const root = fileURLToPath(new URL('./fixtures/', import.meta.url));
const files = [];
function walk(dir) { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else files.push(path); } }
walk(root);
export const fixtureStrings = [];
export const observedFixtures = [];
for (const file of files) {
  const src = relative(root, file).split(sep).join('/');
  const bytes = readFileSync(file), text = bytes.toString('utf8');
  let values = [text];
  if (file.endsWith('.json')) { try { values = strings(JSON.parse(text)); } catch {} }
  if (file.endsWith('.jsonl')) values = text.split('\n').flatMap(line => { try { return strings(JSON.parse(line)); } catch { return []; } });
  const numbered = values.filter(value => /^(?:\+ )?\t*\d+ /m.test(value)).length;
  if (numbered) observedFixtures.push({ src, strings: numbered, sha256: createHash('sha256').update(bytes).digest('hex') });
  for (const text of values) fixtureStrings.push({ src, text });
}
checkFixtures(observedFixtures, [...historicalFixtures, ...recordings]);
const gint29Sources = new Set([
  'gbt1-recorded-trees.json', 'gcc1f-survey-p10.json', 'gckf/safari-signin.tree.txt',
  'gdp1/firefox-popup.tree.txt', 'gdp1/safari-signin.tree.txt', 'gdp1d/safari-smoke-red.tree.txt',
  'gdp1d/textedit-edit.tree.txt', 'giv1-recorded-trees.json', 'giv2-recorded-trees.json',
  'gk1-firefox-handoff.json', 'grf1-recorded-trees.json',
]);
export const gint29Recording = ({ src }) => gint29Sources.has(src);
// Append the Finder and GCF recordings after the historical shape census.
const gint29nSources = new Set([
  'genv1-safari-address.json', 'gff1-firefox-open.json', 'gpe1-handoff.jsonl', 'gpe1-p10.jsonl',
  'gsel1-safari-selects.json', 'gtf15-finder-tree.txt', 'gtf15d-finder-tree.txt',
]);
export const gint29nRecording = ({ src }) => gint29nSources.has(src);
const gpt1Sources = new Set(['gpt1-form-travel.jsonl', 'gpt1-survey-p09.jsonl']);
export const gpt1Recording = ({ src }) => gpt1Sources.has(src);
const gint29qSources = new Set([
  'gff2-firefox-open.json', 'gfh1-survey-p09.json', 'gfl2-safari-fills.json',
  'gpe2-p09.jsonl', 'gpe2-travel.jsonl', 'gpt1d-travel-setvalue-refusal.txt',
  'gsel2-safari-selects.json',
]);
export const gint29qRecording = ({ src }) => gint29qSources.has(src);
const gint29sSources = new Set([
  'gbc1-rating-recordings.json', 'gff3-firefox-open.json', 'gff4-firefox-first-open.jsonl',
]);
export const gint29sRecording = ({ src }) => gint29sSources.has(src);
const gint29uSafariSources = ['gsel3-safari-selects.json', 'gsel4-safari-selects.json'];
const gint29uFirefoxSource = 'gscr1-firefox-survey.jsonl';
const gint29uSources = new Set([...gint29uSafariSources, gint29uFirefoxSource, 'gharn2-safari-collections.json']);
export const gint29uRecording = ({ src }) => gint29uSources.has(src);

// These recordings contain excerpts without window roots. Keep each excerpt
// in its own segment, with its original numbering, indentation and gaps.
const excerptSegments = (src, blocks) => blocks.map(block => {
  const lines = block.map(line => line.replace(/^\+ /, ''));
  const rows = lines.flatMap(line => {
    const match = /^(\t*)(\d+) (.*)$/.exec(line);
    return match ? [{ id: Number(match[2]), depth: match[1].length, body: match[3] }] : [];
  });
  return { src, lines, rows };
}).filter(segment => segment.rows.length > 0);
export const gint29uSegments = [
  ...excerptSegments(gint29uFirefoxSource, readFileSync(join(root, gint29uFirefoxSource), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line).lines ?? [])),
  ...gint29uSafariSources.flatMap(src => excerptSegments(src,
    JSON.parse(readFileSync(join(root, src), 'utf8')).flatMap(row => [row.before, row.after]))),
];
const gint29vSources = new Set([
  'gspd3a/trace.jsonl', 'gspd3a/transcript.jsonl', 'gspd3a/trees.json',
  'gspd3b-firefox-open.jsonl', 'gspd3b-mdn-redirect.txt', 'gspd3d-mdn-settled.txt',
  'gd24b-safari-census.jsonl',
]);
export const gint29vRecording = ({ src }) => gint29vSources.has(src);
// Keep both numbered excerpts and full reads apart from the historical shapes.
// Timing and census records without numbered AX rows contribute no segments.
export const gint29vSegments = fixtureStrings.filter(gint29vRecording)
  .flatMap(({ src, text }) => excerptSegments(src, [text.trimEnd().split('\n')]));
// Each recording keeps its closed-before, closed-after and open-order excerpts
// separate. No synthetic window root or role enters the historical corpus.
const gint29wSelectSource = 'gsel9-safari-selects.json';
const gint29wSources = new Set([gint29wSelectSource, 'gd24f-safari-return.jsonl', 'gharn3-safari-collections.json']);
export const gint29wRecording = ({ src }) => gint29wSources.has(src);
export const gint29wSegments = excerptSegments(gint29wSelectSource,
  Object.values(JSON.parse(readFileSync(join(root, gint29wSelectSource), 'utf8')))
    .flatMap(({ before, after, openedOptions }) => [[before], [after], openedOptions]));
const gspd4SurveySource = 'gspd4a-survey-recordings.json';
const gspd4HandoffSources = new Set([
  'gspd4b-gint29s-trace.jsonl', 'gspd4b-gint29s-transcript.jsonl',
  'gspd4b-gint29w-trace.jsonl', 'gspd4b-gint29w-transcript.jsonl',
]);
export const gint29yRecording = ({ src }) => src === gspd4SurveySource || gspd4HandoffSources.has(src);
// Keep every numbered observation, including repeated reads and diff fragments,
// without replacing the historical representative of any numbered tree shape.
const recordingSegments = predicate => fixtureStrings.filter(predicate)
  .flatMap(({ src, text }) => excerptSegments(src, [text.trimEnd().split('\n')]));
export const gspd4SurveySegments = recordingSegments(({ src }) => src === gspd4SurveySource);
export const gspd4HandoffSegments = recordingSegments(({ src }) => gspd4HandoffSources.has(src));
const gint29zSources = new Set([
  'gid2-firefox-handoff-trace.jsonl', 'gid4-firefox-census.jsonl',
]);
export const gint29zRecording = ({ src }) => gint29zSources.has(src);
export const gint29zSegments = recordingSegments(gint29zRecording);
const gtxt1Source = 'gtxt1-safari-url.jsonl';
export const gtxt1Recording = ({ src }) => src === gtxt1Source;
// The pre-action rows are stored as an array. Keep their original ID gaps,
// and take AX excerpts from the replies without counting action-ledger lines.
export const gtxt1Segments = excerptSegments(gtxt1Source, readFileSync(join(root, gtxt1Source), 'utf8')
  .trimEnd().split('\n').flatMap(line => {
    const { tree, msg } = JSON.parse(line);
    if (tree) return [tree];
    return (msg?.result?.content ?? []).flatMap(({ text }) =>
      typeof text === 'string' && /^0 standard window/m.test(text) ? [text.split('\n')] : []);
  }));
const gclk1Source = 'gclk1-firefox-survey.json';
const gspd6Source = 'gspd6-p10-recording.json';
export const gint31Recording = ({ src }) => src === gclk1Source || src === gspd6Source;
const { transcript: gclk1Transcript } = JSON.parse(readFileSync(join(root, gclk1Source), 'utf8'));
const gspd6Recording = JSON.parse(readFileSync(join(root, gspd6Source), 'utf8'));
// Keep each recorded read or diff together, including repeats. GCLK1's other
// transcript entries and its trace contain actions and geometry, not AX rows.
export const gint31Segments = [
  ...excerptSegments(gclk1Source, [gclk1Transcript['62']]),
  ...excerptSegments(gspd6Source, Object.values(gspd6Recording).flatMap(entry =>
    Array.isArray(entry?.rows) ? [entry.rows] : [])),
];
const gspd8Source = 'gspd8-checkout.json';
const gspd8bSource = 'gspd8b-safari-click.jsonl';
export const gint33Recording = ({ src }) => src === gspd8Source || src === gspd8bSource;
const { tree: checkoutTree, rows: checkoutExcerpts } = JSON.parse(readFileSync(join(root, gspd8Source), 'utf8'));
const { tree: safariClickTree } = JSON.parse(readFileSync(join(root, gspd8bSource), 'utf8').split('\n', 1)[0]);
// Checkout stores its tree and focused excerpts as row arrays. Its numbered
// action receipts and the Safari click's native trace contain no AX reads.
export const gint33Segments = [
  ...excerptSegments(gspd8Source, [checkoutTree, ...Object.values(checkoutExcerpts)]),
  ...excerptSegments(gspd8bSource, [safariClickTree.split('\n')]),
];
const gint34Sources = new Set([
  'gown1-firefox-handoff.json', 'gref2b/trace-55944.jsonl', 'gref2b/trace-59671.jsonl',
  'gref2b/trace-61473.jsonl', 'gref2b/trace-63473.jsonl', 'gref2b/trace-69665.jsonl', 'gref2b/trace-81854.jsonl',
  'gref2c-firefox-handoff.jsonl', 'gref2e-phone.json', 'gref2e-scoreboard.json',
  'gturn1a-textedit-close.jsonl', 'gturn1c-survey.json', 'gturn1d-firefox-survey.jsonl', 'gturn1e-shipping.json',
  // gpto4 recorded this from the gint34 canary (firefox form-checkout r3).
  'gpto4-checkout-stop.jsonl',
  // Recorded from the gint34 canary by gsel10, gsfw1 and gtx2 (merged in gint37).
  'gsel10-safari-select-focus.json', 'gsfw1-safari-checkout-tree.txt', 'gsfw1-safari-value-focus.json', 'gtx2-textedit.json',
  // Recorded from the gint34 canary by grev1 and gsfo1 (merged in gint38).
  'grev1-firefox-reveal.json', 'gsfo1-safari-checkout.json', 'gsfo1-safari-smoke-red.json',
  // The complete Firefox checkout read from the gint34 canary (gffo1).
  'gffo1-firefox-checkout.txt',
]);
export const gint34Recording = ({ src }) => gint34Sources.has(src);
// Keep new full reads and excerpts without replacing the historical shape representatives.
// A numbered action ledger line is not an AX row.
const reviewedRecordingSegments = predicate => fixtureStrings.filter(predicate).flatMap(({ src, text }) =>
  excerptSegments(src, [text.trimEnd().split('\n').filter(line => !/^\d+ [A-Za-z]+\(/.test(line))]));
export const gint34Segments = reviewedRecordingSegments(gint34Recording);
const gint41Sources = new Set([
  'gffx2-probe-trace.jsonl', 'gname1-finder-rename.txt', 'gname1-handoff.txt',
  'gname1-shipping-link.txt', 'gstop1-reveal-misses.json',
]);
export const gint41Recording = ({ src }) => gint41Sources.has(src);
export const gint41Segments = reviewedRecordingSegments(gint41Recording);
// gint43: gsaf1's and gsaf2's recorded Safari and Firefox checkout calls and trees (D42 to D45, D50, D51).
const gint43Sources = new Set([
  'gsaf1-q6-trace.jsonl', 'gsaf1-q8-trace.jsonl', 'gsaf1-q9-trace.jsonl',
  'gsaf2-d43-checkout-tree.txt', 'gsaf2-d44-trace.jsonl', 'gsaf2-d51-checkout-tree.txt',
]);
export const gint43Recording = ({ src }) => gint43Sources.has(src);
export const gint43Segments = reviewedRecordingSegments(gint43Recording);
// gint43d: gshown1's recorded refusal trees (each record's shown and current read, stored one line per string) and gtree1's
// recorded MDN tree. gtree1's standInTail stands in for lines that were never recorded and enters no segment.
const gshown1Source = 'gshown1-recorded-trees.json', gtree1Source = 'gtree1-mdn-418.json';
export const gint43dRecording = ({ src }) => src === gshown1Source || src === gtree1Source;
export const gint43dSegments = [
  ...excerptSegments(gshown1Source, Object.values(JSON.parse(readFileSync(join(root, gshown1Source), 'utf8')))
    .flatMap(record => [record.shown, record.current])),
  ...excerptSegments(gtree1Source, [JSON.parse(readFileSync(join(root, gtree1Source), 'utf8')).tree.split('\n')]),
];
// Preserve repeated reads, even when an older fixture has the same shape.
const registered = new Set(recordings.map(row => row.src));
export const registeredRecording = ({ src }) => registered.has(src);
// Reviewed extractors for registered recordings that are not one read per string.
// 'line arrays': every top-level value of the JSON file is one read, stored as an array of its lines.
const readExtractors = {
  'line arrays': src => Object.values(JSON.parse(readFileSync(join(root, src), 'utf8'))).map(lines => {
    assert.ok(Array.isArray(lines) && lines.every(line => typeof line === 'string'), 'not a line array: ' + src);
    return lines.join('\n');
  }),
};
export const registeredCorpora = recordings.map(record => {
  assert.ok(!record.format || Object.hasOwn(readExtractors, record.format), 'no reviewed extractor: ' + record.format);
  const reads = record.format ? readExtractors[record.format](record.src)
    : fixtureStrings.filter(row => row.src === record.src).map(row => row.text);
  const corpus = reads.flatMap(text =>
    excerptSegments(record.src, [text.trimEnd().split('\n').filter(line => !/^\d+ [A-Za-z]+\(/.test(line))]));
  assert.ok(corpus.length > 0, 'no numbered reads: ' + record.src);
  assert.equal(corpus.length, record.segments, record.src);
  return { ...record, reads, corpus };
});
export const gtab1Recording = ({ src }) => src === 'gtab1-safari.json';
export const gtab1Segments = recordingSegments(gtab1Recording);
const segments = new Map();
export const recordedSegments = [];
export const gint29Segments = [];
// Append GMB1 and GKW recordings after the existing corpus. TextEdit Format
// read has GMN1's exact numbered/depth shape; preserve GMN1 as that shape's
// representative instead of silently replacing it by directory sort order.
// Every added string still participates in the raw-string R7 census.
// The engine conformance trees and GPG1's engine carts (recorded in race-1017/validation-150f-rel3) go last too, so a
// shape they share with an older fixture keeps the older representative.
const extension = ({ src }) => /^(?:gmb1|gkw[12]|gwk2|gai2|gmd1b|gnt2|gtr2b|gst1)-|^engine-conformance\/|^payment-gate\/gpg1-/.test(src);
const historical = row => !gint29Recording(row) && !gint29nRecording(row) && !gpt1Recording(row) &&
  !gint29qRecording(row) && !gint29sRecording(row) && !gint29uRecording(row) && !gint29vRecording(row) &&
  !gint29wRecording(row) && !gint29yRecording(row) && !gint29zRecording(row) && !gtxt1Recording(row) &&
  !gint31Recording(row) && !gint33Recording(row) && !gint34Recording(row) && !gtab1Recording(row) && !gint41Recording(row) && !gint43Recording(row) &&
  !gint43dRecording(row) && !registeredRecording(row);
const reviewed = fixtureStrings.filter(historical);
for (const { src, text } of [...reviewed.filter(row => !extension(row)), ...reviewed.filter(extension),
  ...fixtureStrings.filter(gint29Recording), ...fixtureStrings.filter(gint29nRecording), ...fixtureStrings.filter(gpt1Recording),
  ...fixtureStrings.filter(gint29qRecording), ...fixtureStrings.filter(gint29sRecording)]) {
  let current;
  const flush = () => {
    if (current && gint29Recording({ src })) {
      // GIV1's firefox-country-open excerpt jumps from depth 9 to 11 at
      // the recorded 52/108 boundary. A wall on that read must remain unverifiable.
      const expectedUnverifiable = src === 'giv1-recorded-trees.json' && current.rows.some((row, i) =>
        row.id === 108 && row.depth === 11 && current.rows[i - 1]?.id === 52 && current.rows[i - 1].depth === 9);
      gint29Segments.push({ src, ...current, expectedUnverifiable });
    }
    if (current?.rows.length >= 3) {
      recordedSegments.push({ src, ...current });
      const key = current.rows.map(row => row.id + ':' + row.depth).join(',');
      if (!segments.has(key)) segments.set(key, { src, ...current });
    }
  };
  for (const raw of text.split('\n')) {
    const match = /^(\t*)(\d+) (.*)$/.exec(raw);
    if (match && !match[1].length && Number(match[2]) === 0) { flush(); current = { rows: [], lines: [] }; }
    if (current) {
      current.lines.push(raw);
      if (match) current.rows.push({ id: Number(match[2]), depth: match[1].length, body: match[3] });
    }
  }
  flush();
}
// The historical wall variants pin their original numbered/depth shapes.
// The separate gint29 arm includes its root-only reads as well.
export const allSegments = [...segments.values()].filter(historical);
const completeRead = t => t.rows.some(r => !r.depth && r.body === 'menu bar') &&
  !t.lines.some(l => /^sleight: \d+ tree lines omitted/.test(l)) &&
  // A later header followed by indented rows but no root is a filtered tail,
  // as in excel-reacquire. Footer echoes do not affect completeness.
  !t.lines.some((line, i) => /^Window: /.test(line) && t.lines.slice(i + 1).some(l => /^\t+\d+ /.test(l)));
export const completeSegments = allSegments.filter(completeRead);
export const gint29CompleteSegments = gint29Segments.filter(completeRead);
// Sparse insertion inputs have ascending primary rows. Completeness above does
// not depend on the parser's verdict or on row ordering, including footer IDs.
export const sparseSegments = completeSegments.filter(t =>
  t.rows.every((r, i) => !i || r.id > t.rows[i - 1].id) && !t.rows.every((r, i) => r.id === i));
function wallAt(t, index, depth, gap = 1) {
  const next = t.rows[index].id + gap, following = t.rows[index + 1]?.id ?? Infinity;
  const pos = t.lines.indexOf('\t'.repeat(t.rows[index].depth) + t.rows[index].id + ' ' + t.rows[index].body);
  const out = t.lines.slice(0, pos + 1);
  let rest = t.lines.slice(pos + 1);
  if (following <= next + 3) rest = rest.map(line => line.replace(/^(\t*)(\d+) /,
    (_, tabs, id) => tabs + (Number(id) + next + 4 - following) + ' '));
  const tabs = '\t'.repeat(depth);
  out.push(tabs + next + ' dialog', tabs + '\t' + (next + 1) + ' text We use cookies',
    tabs + '\t' + (next + 2) + ' button Accept all', tabs + '\t' + (next + 3) + ' button Reject all');
  return { text: out.concat(rest).join('\n'), accept: next + 2, reject: next + 3 };
}
export const insertions = sparseSegments.flatMap((tree, segment) => {
  const html = tree.rows.findIndex(r => /^HTML content/i.test(r.body));
  const gap = tree.rows.findIndex((r, i) => i && r.id !== tree.rows[i - 1].id + 1);
  const inPage = i => i > html && tree.rows[i].depth > tree.rows[html].depth;
  const pageGap = html < 0 ? -1 : tree.rows.findIndex((r, i) => inPage(i) && r.id !== tree.rows[i - 1].id + 1);
  const anchors = html >= 0 ? [['page start', html], ['before first gap', gap - 1], ['after first gap row', gap],
    ...(pageGap > 0 ? [['before page gap', pageGap - 1], ['after page gap', pageGap]] : []),
    ['page end', tree.rows.findLastIndex((_, i) => inPage(i))]]
    : [['before first gap', gap - 1], ['after first gap row', gap],
      ['window end', tree.rows.findLastIndex((r, i) => r.depth > 0 && i < tree.rows.findIndex(x => x.body === 'menu bar'))]];
  return anchors.filter(([, i]) => i >= 0).map(([anchor, index]) => ({
    segment, src: tree.src, rows: tree.rows.length, anchor, afterId: tree.rows[index].id,
    ...wallAt(tree, index, tree.rows[index].depth + (index === html ? 1 : 0)),
  }));
});

// The new complete recordings have dense IDs. Leave one ID unassigned at
// the insertion point and put the dialog after the window content, before any menu.
export const gint29Insertions = gint29Segments.map((tree, segment) => {
  const menu = tree.rows.findIndex(row => row.depth === 0 && /^menu bar(?: |$)/.test(row.body));
  const index = menu < 0 ? tree.rows.length - 1 : menu - 1;
  return { segment, src: tree.src, original: tree.lines.join('\n'), expectedUnverifiable: tree.expectedUnverifiable,
    ...wallAt(tree, index, 1, 2) };
});
