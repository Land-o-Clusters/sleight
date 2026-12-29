import { writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { tap } from 'node:test/reporters';
import { refusals } from '../../tests/tiers/refusals.mjs';

// Keep TAP for humans. Use structured events for accounting, so diagnostic
// text (including TAP from deliberately parser-disabled children) is inert.
export default async function* report(events) {
  const rows = [], parents = [];
  async function* observe() {
    for await (const event of events) {
      const { type, data } = event;
      if (type === 'test:start') parents[data.nesting] = data.name;
      if (type === 'test:pass' || type === 'test:fail') {
        rows.push({ file: relative(process.cwd(), data.file).split(sep).join('/'), path: [...parents.slice(0, data.nesting), data.name],
          type: data.details.type, outcome: type === 'test:fail' ? 'failed' : data.todo ? 'todo' : data.skip ? 'skipped' : 'passed',
          reason: data.skip || data.todo || undefined });
      }
      yield event;
    }
  }
  yield* tap(observe());
  writeFileSync(join(process.env.SLEIGHT_TIER_REPORT, process.pid + '.json'), JSON.stringify(rows),
    { flag: 'wx', mode: 0o600 });
}

export function auditResults(files, rows, required = files) {
  const missing = new Set(files), strict = new Set(required), seen = new Set();
  for (const { file, path, outcome, reason, type } of rows) {
    if (outcome !== 'passed' && !(outcome === 'skipped' && !strict.has(file)))
      throw Error(JSON.stringify({ file, path, outcome, reason }));
    if (type === 'test' && outcome === 'passed') {
      seen.add(file + '\0' + path.at(-1));
      missing.delete(file);
    } else if (!strict.has(file)) missing.delete(file);
  }
  if (missing.size) throw Error('missing results: ' + [...missing].join(', '));
  for (const [stem, names] of Object.entries(refusals)) {
    const file = 'tests/' + stem + '.test.mjs';
    for (const name of names) if (!seen.has(file + '\0' + name)) throw Error('missing witness: ' + file + ' ' + name);
  }
}

export function reconcile(merge, nightly) {
  if (JSON.stringify(merge.flags) !== JSON.stringify(nightly.flags)) throw Error('qualification flags differ');
  const selected = new Set(merge.files);
  const ids = rows => rows.filter(row => selected.has(row.file)).map(row =>
    JSON.stringify([row.file, row.type, row.path, row.outcome, row.reason])).sort();
  const expected = ids(merge.rows), actual = ids(nightly.rows);
  for (let i = 0; i < Math.max(expected.length, actual.length); i++)
    if (expected[i] !== actual[i]) throw Error('test ID or result differs: ' + expected[i] + ' vs ' + actual[i]);
}
