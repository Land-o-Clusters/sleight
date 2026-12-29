import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// One replaceable slot per reviewed, single-input offline generator. No arbitrary
// temporary source, active mutant, historical baseline or production invocation.
const generators = new Set([
  'gfx1', 'gfx1b', 'gfx1d', 'gfx1e', 'gint15-selection-menu', 'gtr2-repeat-measurement',
  'gsa1-background-window', 'gspd8b-safari-click', 'mac-driver-keys-menu', 'mac-driver-keys-core',
  'gshown1-native-reuse', 'gpmi3-identity', 'gpmi4-identity', 'gls2b-menu', 'glint2-read-wire', 'gtr1-truncation',
]);
const tests = fileURLToPath(new URL('../tests/', import.meta.url));
const limit = 32 * 1024 * 1024;
const digest = (...values) => values.reduce((hash, value) => hash.update(value), createHash('sha256')).digest();
const variant = () => Object.keys(process.env).some(key => /_(?:MUTANT|MUTATION|BASELINE|BROKEN)$/.test(key) && process.env[key]);
let staged;

export function stageSwiftFixture(url, path, source) {
  writeFileSync(path, source, { flag: 'wx', mode: 0o600 });
  staged = undefined;
  const file = fileURLToPath(url), name = basename(file, '.test.mjs');
  if (generators.has(name) && file === join(tests, name + '.test.mjs') &&
      process.argv[1] && resolve(process.argv[1]) === file && !variant())
    staged = { path, name, bytes: Buffer.from(source) };
}

function privateFile(path, mode) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 0o777) !== mode)
    throw Error('Expected a private Swift fixture file');
  return stat;
}

function toolIdentity(env) {
  const query = (...args) => execFileSync('/usr/bin/xcrun', args, {
    env, encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
  }).trim();
  // --version includes the target triple. Resolve the selected SDK even when SDKROOT is absent.
  return [query('swiftc', '--version'), query('--find', 'swiftc'), query('--show-sdk-path'), query('--show-sdk-build-version')];
}

export function fixtureRequest(command, recipe, options, run) {
  const bank = process.env.NODE_TEST_SWIFT_FIXTURE_BANK;
  if (!bank || !process.env.NODE_TEST_CONTEXT || !process.env.NODE_TEST_SWIFT_CACHE_ROOT ||
      !staged || options.env || options.cwd || run || variant() || command !== '/usr/bin/xcrun') return;
  const [module, modules, source, outputFlag, output] = recipe.slice(-5);
  const flags = recipe.slice(0, -5);
  if (module !== '-module-cache-path' || outputFlag !== '-o' || staged.path !== source ||
      !source.endsWith('.swift') || modules !== join(dirname(source), 'modules') ||
      dirname(source) !== dirname(output) || existsSync(output) ||
      !(flags.length === 0 || (flags.length === 2 && flags[0] === '-D' && flags[1] === 'SLEIGHT_DRIVER_FIXTURES'))) return;
  const fixture = staged;
  staged = undefined;
  return { ...fixture, bank, output };
}

// Remove runner bookkeeping from the compiler process itself. The key includes
// every variable actually sent to the compiler, including SDK and toolchain overrides.
export function compilerEnvironment({ control = false } = {}) {
  const env = { ...process.env };
  delete env.NODE_TEST_WORKER_ID;
  if (!control) {
    delete env.NODE_TEST_SWIFT_CACHE_ROOT;
    delete env.NODE_TEST_SWIFT_CENSUS_ROOT;
  }
  return env;
}

// The caller holds the generator lock. Keep a stable physical #filePath and
// module name across runs. Only the disposable module cache and output directories vary.
export function useFixtureSlot({ path, bytes, output }, directory, command, args, env, compile, validate, row) {
  const source = join(directory, basename(path)), entry = join(directory, 'entry'), pending = join(directory, 'pending');
  const check = () => {
    privateFile(path, 0o600);
    if (!readFileSync(path).equals(bytes)) throw Error('Staged Swift fixture changed');
  };
  check();
  const invocation = [...args];
  invocation[invocation.length - 3] = source;
  const recipe = [...invocation];
  recipe[recipe.length - 4] = '<module-cache>';
  recipe[recipe.length - 1] = basename(output);
  const key = digest(JSON.stringify([process.platform, process.arch, process.cwd(), command, recipe,
    toolIdentity(env), Object.entries(env).sort()]), bytes);
  row.hash = key.toString('hex');
  rmSync(source, { force: true });
  rmSync(pending, { force: true });
  writeFileSync(source, bytes, { flag: 'wx', mode: 0o600 });
  try {
    const verify = () => {
      check();
      privateFile(source, 0o600);
      if (!readFileSync(source).equals(bytes)) throw Error('Canonical Swift fixture changed');
    };
    if (existsSync(entry) && privateFile(entry, 0o600).size <= limit + 64) {
      const packed = readFileSync(entry), binary = packed.subarray(64);
      if (binary.length && packed.subarray(0, 32).equals(key) && packed.subarray(32, 64).equals(digest(key, binary))) {
        validate?.(command, invocation);
        verify();
        writeFileSync(output, binary, { mode: 0o700, flag: 'wx' });
        row.event = 'hit';
        row.reason = 'fixture';
        return;
      }
    }
    verify();
    row.event = 'compile';
    row.reason = 'fixture';
    const result = compile(invocation, env);
    if (result.status === 0 && !result.error && !result.signal) {
      verify();
      const stat = lstatSync(output);
      if (stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1 && (stat.mode & 0o100) && stat.size && stat.size <= limit) {
        const binary = readFileSync(output);
        writeFileSync(pending, Buffer.concat([key, digest(key, binary), binary]), { flag: 'wx', mode: 0o600 });
        renameSync(pending, entry);
      }
    }
    return result;
  } finally {
    rmSync(source, { force: true });
    rmSync(pending, { force: true });
  }
}
