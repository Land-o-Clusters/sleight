import { relative } from 'node:path';
export default async function* fileTiming(source) {
  const files = new Map();
  for await (const { type, data } of source) {
    if (!['test:pass', 'test:fail'].includes(type) || !data?.file) continue;
    const file = relative(process.cwd(), data.file);
    if (!files.has(file)) files.set(file, { tests: 0, ms: 0, fail: 0, skip: 0 });
    const row = files.get(file);
    const suite = data.details?.type === 'suite';
    if (!suite) row.tests++;
    if (data.nesting === 0) row.ms += data.details?.duration_ms ?? 0;
    if (!suite && type === 'test:fail') row.fail++;
    if (!suite && data.skip) row.skip++;
  }
  yield 'file\ttests\tsum_ms\tfail\tskip\n';
  for (const [file, row] of [...files].sort()) yield `${file}\t${row.tests}\t${row.ms.toFixed(3)}\t${row.fail}\t${row.skip}\n`;
}
