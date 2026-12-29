import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { CHARACTER_ROWS, characterDecision } from '../plugins/sleight/lib/hand/character-decisions.mjs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settingsRefusal, refusalLine, walkAncestors } from '../plugins/sleight/lib/person-gate.mjs';
import { settingsChangeRefusal } from '../plugins/sleight/lib/launch.mjs';
import { assertChildStatus } from './fixtures/child-status.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const launch = new URL('../plugins/sleight/lib/launch.mjs', import.meta.url).pathname;
const launchSource = fs.readFileSync(launch, 'utf8');
const tty = { isTTY: true };
const terminal = '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal';

// Inject the actual ancestor walker, including its tty/session checks. No host process is inspected here.
function ancestors(kind, age = '01:00') {
  const table = { 300: [200, '/bin/zsh'], 200: [100, 'login -pf fixture'], 100: [1, terminal] };
  if (kind === 'claude') table[200] = [100, '/opt/bin/claude'];
  if (kind === 'multiplexer') table[200] = [1, '/opt/bin/tmux'];
  return ({ freshMs = 10000 } = {}) => walkAncestors({ freshMs, platform: 'darwin', pid: kind === 'orphaned' ? 1 : 300, self: 400, home: '/fixture',
    ps: args => {
      if (args[1] === 'tty=') return 'ttys006';
      if (args[0] === '-t') return '200 Ss\n300 S+\n400 R+';
      if (args[1] === 'etime=') return age;
      const row = table[Number(args.at(-1))];
      if (!row) throw Error('missing fixture process');
      return `${row[0]} ${row[1].slice(0, 16)} ${row[1]}`;
    }, executable: pid => table[pid][1] });
}
const kinds = { terminal: undefined, claude: 'started under an agent', orphaned: 'not started from a terminal app',
  multiplexer: 'inside a terminal multiplexer' };
const forms = [['replay', 's.json'], ['record', 'session', 'out.json'], ['record', '--watch', 'com.example.App', 'out.json'],
  ['replay'], ['record'], ['replay', '--help'], ['record', '--help'], ['record', 'future-form']];
for (const family of ['replay', 'record']) for (const [age, fresh] of [['00:00', true], ['00:09', true], ['00:10', false], ['01:00', false]])
  test(`INT27G ${family} terminal session age ${age}`, async () => {
    let observed;
    const refusal = await settingsChangeRefusal([family, 's.json'], {
      gate: (argv, options) => {
        observed = options.freshMs;
        return settingsRefusal(argv, { ...options, stdin: tty, stdout: tty, env: {}, ancestors: ancestors('terminal', age) });
      },
      confirmation: { presence: () => { assert.equal(fresh, false); return true; },
        confirm: () => { assert.equal(fresh, false); return 'ok'; }, notice: () => {} },
    });
    assert.equal(observed, 10000, 'the launcher must pass the age bar to the real ancestor walk');
    assert.equal(refusal, fresh ? refusalLine(`${family} s.json`, 'fresh session') : undefined);
  });
for (const args of forms) for (const [kind, reason] of Object.entries(kinds))
  test(`SA1W process gate ${kind}: ${args.join(' ')}`, () => {
    const refusal = settingsRefusal(args, { stdin: tty, stdout: tty, env: {}, ancestors: ancestors(kind) });
    if (reason) assert.ok(refusal?.endsWith(`Reason: ${reason}.`), refusal);
    else assert.equal(refusal, undefined);
  });

test('SA1W launcher gate stays before conversion, relay startup and every dispatch', async () => {
  for (const family of ['record', 'replay']) {
    const args = [family, '/nonexistent/sa1w-input.json'];
    assert.match(await settingsChangeRefusal(args, {
      gate: argv => settingsRefusal(argv, { stdin: tty, stdout: tty, env: {}, ancestors: ancestors('claude') }),
      confirmation: { presence: () => assert.fail('no presence probe'), confirm: () => assert.fail('no sheet') },
    }), /Reason: started under an agent\.$/);
    // A real executable with pipes must stop before reading the deliberately nonexistent input.
    const run = spawnSync(process.execPath, [launch, ...args], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
    assertChildStatus(run, 3, run.stderr);
    assert.equal(run.stdout, '');
    assert.equal(run.stderr, refusalLine(`${family} ${args[1]}`, 'no terminal') + '\n');
  }
});

test('SA1W no environment flag can turn a refusing walk into a person', () => {
  for (const env of [{}, { SLEIGHT_PERSON_GATE: '0', SLEIGHT_SHELL_GUARD: '0', SLEIGHT_SKIP_PERSON: '1' },
    { CLAUDECODE: '', CLAUDE_CODE_ENTRYPOINT: '', TERM: 'xterm', TMUX: '', CI: '' }])
    for (const family of ['replay', 'record'])
      assert.match(settingsRefusal([family, 's.json'], { stdin: tty, stdout: tty, env, ancestors: ancestors('claude') }),
        /Reason: started under an agent\.$/);
});

test('SA1W executable gates replay before the separate Windows dispatcher too', () => {
  for (const family of ['replay', 'record']) {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { registerHooks } from 'node:module';
      registerHooks({ resolve(specifier, context, next) {
        if (specifier === './windows-launch.mjs') throw Error('refused command reached the Windows dispatcher');
        return next(specifier, context);
      } });
      process.argv = [process.execPath, ${JSON.stringify(launch)}, ${JSON.stringify(family)}, 's.json'];
      Object.defineProperty(process, 'platform', { value: 'win32' });
      await import(${JSON.stringify(new URL('../plugins/sleight/lib/launch.mjs', import.meta.url).href)});
    `], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
    assertChildStatus(run, 3, run.stderr);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /Reason: no terminal\./);
  }
});
test('SA1W broken variant caught: Windows dispatch precedes the gate', () => {
  const before = "process.platform === 'win32' && ['replay', 'record'].includes(process.argv[2])";
  assert.ok(launchSource.includes(before));
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { registerHooks } from 'node:module';
    registerHooks({
      resolve(specifier, context, next) {
        if (specifier === './windows-launch.mjs') return { shortCircuit: true,
          url: 'data:text/javascript,export async function windowsCommand() { return 64; }' };
        return next(specifier, context);
      },
      load(url, context, next) {
        const result = next(url, context);
        if (url === ${JSON.stringify(new URL('../plugins/sleight/lib/launch.mjs', import.meta.url).href)})
          return { ...result, source: String(result.source).replace(${JSON.stringify(before)}, 'false') };
        return result;
      }
    });
    process.argv = [process.execPath, ${JSON.stringify(launch)}, 'replay', 's.json'];
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await import(${JSON.stringify(new URL('../plugins/sleight/lib/launch.mjs', import.meta.url).href)});
  `], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assertChildStatus(run, 64, run.stderr);
  assert.throws(() => assertChildStatus(run, 3, run.stderr), { code: 'ERR_ASSERTION' });
});

function replace(source, before, after) {
  assert.ok(source.includes(before), `mutation precondition: ${before}`);
  return source.replace(before, after);
}

const traceSources = ['bench/plugin-arm-proof.mjs', 'bench/preapproved-live.mjs', 'bench/hand/h8-hidden-tab.mjs'];
function traceDirectory(t, file, mutate = false) {
  let source = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const expression = file.includes('h8-') ? /mkdirSync\(plan.env.SLEIGHT_TRACE, \{[^\n]+\}\);/ : /mkdirSync\(trace, \{[^\n]+\}\);/;
  const statement = source.match(expression)?.[0];
  assert.ok(statement, file);
  source = mutate ? replace(statement, 'mode: 0o700', 'mode: 0o755') : statement;
  const bank = trackTemp(fs.mkdtempSync(join(tmpdir(), 'sleight-sa1w-trace-'))), trace = join(bank, 'trace');
  t.after(() => fs.rmSync(bank, { recursive: true, force: true }));
  Function('mkdirSync', 'trace', 'plan', source)((path, config) => {
    assert.equal(config.mode, 0o700, 'creation requests 0700 even under a restrictive umask');
    fs.mkdirSync(path, config);
  }, trace, { env: { SLEIGHT_TRACE: trace } });
  assert.equal(fs.statSync(trace).mode & 0o777, 0o700, file);
  const body = launchSource.slice(launchSource.indexOf('function traceTo('), launchSource.indexOf('// Asks about an app approval'))
    .replace('export function approvalLogging', 'function approvalLogging');
  const { default: ignored, ...filesystem } = fs;
  const messages = [];
  const bindings = { ...filesystem, CHARACTER_ROWS, characterDecision, join, homedir: () => bank, createGrantAudit: () => undefined,
    process: { pid: process.pid, getuid: () => process.getuid(), stderr: { write: line => messages.push(line) } } };
  const logging = Function(...Object.keys(bindings), body + '\nreturn approvalLogging;')(...Object.values(bindings));
  const writer = logging({ size: 0 }, { SLEIGHT_TRACE: trace }).trace;
  assert.equal(typeof writer, 'function');
  writer('sent', { sa1w: true });
  const path = join(trace, `trace-${process.pid}.jsonl`);
  assert.equal(fs.statSync(path).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(path, 'utf8')).msg.sa1w, true);
  assert.equal(messages.some(line => line.includes('disabled')), false);
}
for (const file of traceSources) {
  test(`SA1W private trace accepted: ${file}`, t => traceDirectory(t, file));
  test(`SA1W broken variant caught: public trace folder ${file}`, t => {
    assert.throws(() => traceDirectory(t, file, true), { code: 'ERR_ASSERTION' });
  });
}
