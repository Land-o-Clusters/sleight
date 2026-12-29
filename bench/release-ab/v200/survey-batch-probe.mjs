import { readFileSync } from 'node:fs';
import { isMainModule } from '../../../plugins/sleight/lib/main-module.mjs';
import { findRows, parseTree, webArea } from '../../../plugins/sleight/lib/repl/intent-verbs.mjs';

const targets = [
  [{ role: 'text field', label: 'Reference code' }, 'p10'],
  [{ role: 'text field', label: 'Email' }, 'eli.vasquez-park@example.org'],
  [{ role: 'radio button', label: 'The app feels fast: Disagree' }],
  [{ role: 'radio button', label: 'The design is easy to understand: Neutral' }],
  [{ role: 'radio button', label: 'Support answers quickly: Strongly agree' }],
  [{ role: 'radio button', label: 'It is good value for money: Agree' }],
];

// The kit supplies its complete, displayed read after navigating to its own
// loopback fixture. A plan does not issue or schedule any input on its own.
export function surveyBatchCode(text, { includeImage = false } = {}) {
  const tree = parseTree(text);
  if (webArea(tree)?.attrs.URL !== 'http://127.0.0.1:5413/survey') throw Error('SURVEY_PROBE_FIXTURE_UNPROVED');
  const entries = [...targets, ...includeImage ? [[{ role: 'image', label: '2 stars' }]] : [],
    [{ role: 'checkbox', label: '9' }]].map(([query, ...value]) => {
    const rows = findRows(tree, query);
    if (rows.length !== 1) throw Error('SURVEY_PROBE_TARGET_UNPROVED');
    return [rows[0].number, ...value];
  });
  return `await probeApp.fillBatch(${JSON.stringify(entries)});`;
}

if (isMainModule(import.meta.url)) {
  if (process.argv.length !== 3 || process.argv[2] !== '--dry-run')
    throw Error('Use --dry-run. The live driver probe imports surveyBatchCode.');
  const { beforeScore } = JSON.parse(readFileSync(new URL('../../../tests/fixtures/gspd6-p10-recording.json', import.meta.url)));
  console.log(surveyBatchCode(beforeScore.rows.join('\n')));
  console.log(surveyBatchCode(beforeScore.rows.join('\n'), { includeImage: true }));
}
