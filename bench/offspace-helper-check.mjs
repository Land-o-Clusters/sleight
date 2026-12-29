// Non-drawing startup diagnostic. No witness, fixture launch, input or capture.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkedOffspaceTool } from './offspace-tools.mjs';

export function checkOffspaceHelpers(tools) {
  const hashes = {}, binaries = {};
  for (const name of ['offspace-probe', 'guard']) binaries[name] = checkedOffspaceTool(tools, name, hashes);
  const bank = mkdtempSync(join(realpathSync(tmpdir()), 'gcs4-helper-check-'));
  const records = [];
  try {
    // This Node process is ours and is not an allowlisted witness. Bind must
    // refuse before looking up any window; never borrow an owner's window.
    const bind = JSON.stringify({ op: 'bind', pid: process.pid, windowNumber: 1 }) + '\n';
    for (const [name, binary, args, input] of [
      ['offspace-probe-eof', 'offspace-probe', ['--serve', '--bank', bank], ''],
      ['offspace-probe-bind', 'offspace-probe', ['--serve', '--bank', bank], bind],
      ['capture-probe-bind', 'offspace-probe', ['--serve'], bind],
      ['guard-eof', 'guard', ['--serve'], ''],
      ['guard-readiness', 'guard', ['--serve'], '{"op":"input-readiness"}\n'],
    ]) {
      const result = spawnSync(binaries[binary], args, { input, encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
      records.push({ name, code: result.status, signal: result.signal, error: result.error?.code ?? null,
        stderr: result.stderr?.slice(-4096) ?? '', stdout: result.stdout });
    }
  } finally { rmSync(bank, { recursive: true, force: true }); }
  return { drawing: false, capture: 0, input: 0, tools: hashes, records };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [tools, output] = process.argv.slice(2);
  if (!tools || !output || resolve(tools) !== tools || resolve(output) !== output) throw Error('TOOLS_AND_OUTPUT_REQUIRED');
  const report = checkOffspaceHelpers(tools);
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify(report));
}
