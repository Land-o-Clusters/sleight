import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { spawn } from '../helpers/native-launch.mjs';

// One fresh fixture scope per JSON line. Never restart or replay after a
// failed exchange. EOF and the actual exit are part of the last assertion.
export function lineReplay(binary, args, { timeout, maxBuffer = 1024 * 1024, quiet = false }) {
  const child = spawn(binary, args);
  let failure, stderr = '', ended = false;
  function fail(error) {
    failure ??= error;
    child.kill('SIGKILL');
  }
  child.on('error', fail);
  child.stdin.on('error', fail);
  child.stderr.setEncoding('utf8').on('data', chunk => {
    stderr += chunk;
    if (Buffer.byteLength(stderr) > maxBuffer) fail(Error('fixture stderr overflow'));
  });
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function bounded(action) {
    const timer = setTimeout(() => fail(Error('fixture exchange timeout')), timeout);
    try { return await action(); } finally { clearTimeout(timer); }
  }
  return {
    async run(input) {
      assert.ok(!ended);
      if (failure) throw failure;
      if (!quiet) stderr = '';
      return bounded(async () => {
        child.stdin.write(JSON.stringify(input) + '\n');
        const { value, done } = await lines.next();
        if (failure) throw failure;
        assert.ok(!done, 'fixture closed before reply: ' + stderr);
        assert.ok(Buffer.byteLength(value) + 1 <= maxBuffer);
        return JSON.parse(value);
      });
    },
    async close() {
      if (ended) return;
      ended = true;
      await bounded(async () => {
        child.stdin.end();
        const { code, signal } = await closed;
        if (failure) throw failure;
        assert.equal(signal, null, stderr);
        assert.equal(code, 0, stderr);
        if (quiet) assert.equal(stderr, '');
        assert.ok((await lines.next()).done, 'unexpected extra fixture response');
      });
    },
  };
}
