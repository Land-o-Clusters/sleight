import { relative, sep } from 'node:path';
import { survivors } from '../../tests/helpers/file-deadline.mjs';

// The second reporter writes only structured events. Text from nested runners
// and fixtures (including their own totals) never enters the accounting.
export default async function* report(events) {
  const files = [], errors = new Map();
  const path = file => relative(process.cwd(), file).split(sep).join('/');
  for await (const { type, data } of events) {
    // Node 26 sends one scheduler completion per file, even on a crash
    // before registration. Events from inside a worker have entryFile.
    if (type === 'test:complete' && !data.entryFile && data.file) files.push(path(data.file));
    if (type === 'test:fail' && !data.todo) {
      const file = path(data.entryFile ?? data.file);
      const error = data.details.error;
      const message = error?.cause?.message ?? error?.message ?? data.name;
      const reason = error?.signal ?? (error?.exitCode ? 'exit ' + error.exitCode : undefined);
      if (!errors.has(file)) errors.set(file, reason ?? String(message).split(/\r?\n/)[0]);
    }
    if (type === 'test:summary' && !data.file) {
      const { tests, passed: pass, failed: fail, skipped, cancelled } = data.counts;
      yield JSON.stringify({ files, ...(survivors.length ? { survivors } : {}), totals: { tests, pass, fail, skipped, cancelled },
        failures: Array.from(errors, ([file, error]) => ({ file, error })) });
    }
  }
}
