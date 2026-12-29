import { mkdtemp, readFile, rm, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { prepareNativeHelpers } from '../plugins/sleight/lib/direct-browser/host.mjs';

async function prepareDiagnostic({ cacheRoot }) {
  if (process.platform !== 'darwin') return { status: 'unavailable' };
  const driver = macDriverSource();
  const support = driver.replace(/\ndriverMain\(\)\s*$/, '\n#sourceLocation()\n');
  if (support === driver) throw Error('DRIVER_DIAGNOSTIC_ENTRY_MISSING');
  const probe = await readFile(new URL('./DriverAXSelfTest.swift', import.meta.url), 'utf8');
  const main = await readFile(new URL('./DriverAXSelfTestMain.swift', import.meta.url), 'utf8');
  const source = support + probe + '\n' + main;
  const name = 'glide-ax-self-test', file = name + '.swift', sourceRoot = join(cacheRoot, '..');
  await writeFile(join(sourceRoot, file), source, { mode: 0o600, flag: 'wx' });
  const inventory = { accepted: true, protocol: 1, node: process.version, helperMode: 'source',
    files: [{ path: 'native/' + file, sha256: createHash('sha256').update(source).digest('hex') }] };
  const built = await prepareNativeHelpers({ inventory, sourceRoot, cacheRoot, waitForBuild: true }, { [name]: file });
  return built.status === 'ready' ? { status: 'ready', binary: join(built.directory, name) } : built;
}

const rawErrors = new Set([1, 0, -25200, -25201, -25202, -25203, -25204, -25205, -25206,
  -25207, -25208, -25209, -25210, -25211, -25212, -25213, -25214, -25220, -25221]);
export async function diagnoseGlideAX(args, { prepare = prepareDiagnostic, run = promisify(execFile) } = {}) {
  const word = args[0] === '--word';
  if (word) args = args.slice(1);
  if (args.length !== 2 || !args.every(n => /^[1-9]\d*$/.test(n)) ||
      Number(args[0]) <= 1 || Number(args[0]) > 2147483647 || Number(args[1]) > 4294967295)
    return { code: 64, rows: [] };
  const root = await mkdtemp(join(await realpath(tmpdir()), 'sleight-ax-selftest-'));
  try {
    const host = await prepare({ cacheRoot: join(root, 'diagnostic') });
    if (host.status !== 'ready') return { code: 70, rows: [] };
    // Direct operator CLI only, never host.spawn(), which admits the runtime.
    const out = await run(host.binary, [word ? '--diagnose-word' : '--diagnose-ax', ...args], {
      env: {}, timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 65536,
    });
    const rows = JSON.parse(out.stdout);
    const comparison = row => word && row.length === 7 && Number.isInteger(row[0]) && row[0] >= 3000 && row[0] <= 3030 &&
      [40, 41, 42, 43].includes(row[1]) && row.slice(2).every(Number.isInteger) && row[2] >= 0 && row[2] <= 5 &&
      row[3] >= 0 && row[3] <= 23 && row[4] >= 0 && row[4] <= 23 && row[5] >= 0 && row[5] <= 8 && row[6] >= 0 && row[6] <= 8;
    if (!Array.isArray(rows) || rows.length > 512 || rows.some(row => !Array.isArray(row) || !comparison(row) && (row.length !== 3 ||
        !Number.isSafeInteger(row[0]) || row[0] < 1 || row[0] > 2799 || !rawErrors.has(row[1]) ||
        !Number.isInteger(row[2]) || row[2] < 0 || row[2] > 3))) return { code: 70, rows: [] };
    return { code: 0, rows };
  } finally { await rm(root, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await diagnoseGlideAX(process.argv.slice(2));
    process.stdout.write(JSON.stringify(result.rows) + '\n'); process.exitCode = result.code;
  } catch { process.stdout.write('[]\n'); process.exitCode = 70; }
}
