import { spawn } from '../helpers/native-launch.mjs';

// These raw fixtures have no ready byte. The limiter may block spawn for
// seconds. Start the wire clock only on successful spawn, just before stdin.
// Setup isn't a request. Explicit deadlines (including invalid ones) are data.
export function spawnDriver(binary, args, requests, {
  budget, timeout, setup, env, events = false, maxBuffer = 1024 * 1024,
}) {
  const prefix = setup === undefined ? '' : JSON.stringify(setup) + '\n';
  const child = spawn(binary, args, { env, timeout, killSignal: 'SIGKILL',
    stdio: events ? ['pipe', 'pipe', 'pipe', 'pipe'] : 'pipe' });
  return new Promise((resolve, reject) => {
    let failure;
    function fail(error) {
      failure ??= error;
      child.kill('SIGKILL');
    }
    child.on('error', fail);
    child.stdin.on('error', fail);
    const output = [];
    for (const [fd, pipe] of child.stdio.entries()) {
      if (fd === 0) continue;
      let bytes = 0;
      output[fd] = '';
      pipe.on('error', fail);
      pipe.setEncoding('utf8').on('data', chunk => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > maxBuffer) return fail(Error('driver output overflow on fd ' + fd));
        output[fd] += chunk;
      });
    }
    child.once('close', (status, signal) => {
      if (failure) return reject(failure);
      if (signal) return reject(Error('driver ended by ' + signal + ': ' + output[2]));
      resolve({ status, stdout: output[1], stderr: output[2], output });
    });
    child.once('spawn', () => {
      try {
        const deadline = Date.now() + budget;
        const input = requests.map(row => {
          if (row === null || typeof row !== 'object' || Array.isArray(row) || Object.hasOwn(row, 'deadline')) return row;
          return { ...row, deadline };
        });
        child.stdin.end(prefix + input.map(JSON.stringify).join('\n') + '\n');
      } catch (error) { fail(error); }
    });
  });
}
