import test from 'node:test';
import assert from 'node:assert/strict';
import { transform } from './instrument.mjs';

const tail = '\nfinishRun(results.at(-1));'.repeat(3) + '\n' +
  '{ SLEIGHT_TRACE: evidenceDir }; traceTiming(evidenceDir); { SLEIGHT_TRACE: dir }; traceTiming(dir);';
test('native observations survive the 1.6.0 private fixture directory boundary', () => {
  const source = 'mkdirSync(dir, { recursive: true, mode: 0o700 });\n        chmodSync(dir, 0o700);\n        const ctx = {};' + tail;
  const changed = transform('bench/run.mjs', source, '/private/tmp/config.json');
  assert.match(changed, /chmodSync\(dir, 0o700\);\n        __ql.startTask\(task.id\);\n        const ctx/);
  assert.equal(changed.split('__ql.endTask(task.id)').length - 1, 3);
  assert.equal(changed.split('__ql.traceDirectory(task.id)').length - 1, 4);
  assert.throws(() => transform('bench/run.mjs', source + source, '/private/tmp/config.json'), /boundary changed/);
});
test('legacy observation boundary stays supported and unknown native layouts refuse', () => {
  const source = 'mkdirSync(dir, { recursive: true });\n      const ctx = {};' + tail;
  assert.match(transform('bench/run.mjs', source, '/private/tmp/config.json'), /__ql.startTask/);
  assert.throws(() => transform('bench/run.mjs', 'unknown', '/private/tmp/config.json'), /boundary changed/);
});
