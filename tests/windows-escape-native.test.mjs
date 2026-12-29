import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackTemp, removeTemp } from '../scripts/temp-leftovers.mjs';
import { assertChildStatus } from './fixtures/child-status.mjs';
import { driverFiles, headlessPerson } from './fixtures/windows-wh1p-seams.mjs';

// Explicit guest diagnostic, expected to fail until the missing physical-key
// sample design is resolved. Normal test discovery never selects this mode.
const delayedHook = process.argv.includes('--escape-race-delayed');

test('C# 5 physical Escape reply race runs through real Type, person guard and keyboard callback', {
  skip: process.platform !== 'win32' ? 'requires guest csc.exe; no input APIs or visible windows' : false,
}, t => {
  const root = trackTemp(realpathSync(mkdtempSync(join(tmpdir(), 'wesc1-native-'))));
  t.after(() => removeTemp(root));
  const native = new URL('../plugins/sleight/lib/direct-browser/native/win/', import.meta.url);
  const framework = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319';
  const originals = Object.fromEntries(['Driver.cs', 'DriverInput.cs', 'DriverInventory.cs', 'DriverHook.cs'].map(name =>
    [name, readFileSync(new URL(name, native), 'utf8').replace(/\r\n/g, '\n')]));
  const variants = [
    ['baseline', null], ['ignore-reply-latch', 'escape-race-before'],
    ['ignore-progress', 'escape-race-progress'], ['injected-stops', 'escape-race-stop-boundary'],
    ['rewrite-success', 'escape-reply-preserve-success'], ['rewrite-retirement', 'escape-reply-preserve-retired-clean'],
  ];
  for (const [variant, witness] of delayedHook ? [['delayed-hook', null]] : variants) {
    const broken = witness !== null;
    const changed = { ...originals };
    if (variant === 'ignore-reply-latch') changed['Driver.cs'] = changed['Driver.cs'].replace(
      'job.Turn != null && job.Turn.Escaped &&', 'job.Turn != null && false &&');
    if (variant === 'ignore-progress') changed['DriverInventory.cs'] = changed['DriverInventory.cs'].replace(
      'progress == null ? DriverInput.Typed : Volatile.Read(ref progress.Units)', 'DriverInput.Typed');
    if (variant === 'injected-stops') changed['DriverHook.cs'] = changed['DriverHook.cs'].replace('(flags & 0x12) == 0', 'true');
    if (variant === 'rewrite-success') changed['Driver.cs'] = changed['Driver.cs'].replace(
      '!(bool)response["ok"] && !(bool)Json.Object(response["error"])["unhealthy"] &&', 'true &&');
    if (variant === 'rewrite-retirement') changed['Driver.cs'] = changed['Driver.cs'].replace(
      '!(bool)Json.Object(response["error"])["unhealthy"] &&', 'true &&');
    if (broken) assert.notDeepEqual(changed, originals, variant);
    for (const [file, source] of Object.entries(headlessPerson(changed))) writeFileSync(join(root, file), source);
    const binary = join(root, variant + '.exe');
    const built = spawnSync(join(framework, 'csc.exe'), ['/nologo', '/noconfig', '/langversion:5', '/target:exe',
      '/main:Sleight.Driver.PersonReviewChecks', '/out:' + binary,
      ...['System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Web.Extensions.dll'].map(file => '/r:' + join(framework, file)),
      ...driverFiles.map(file => originals[file] ? join(root, file) : fileURLToPath(new URL(file, native))),
      fileURLToPath(new URL('./fixtures/windows-wh1p-checks.cs', import.meta.url))],
    { cwd: root, encoding: 'utf8', timeout: 60000, windowsHide: true, killSignal: 'SIGKILL' });
    assertChildStatus(built, 0, variant + ': ' + built.stdout + built.stderr);
    const result = spawnSync(binary, [delayedHook ? '--escape-race-delayed' : '--escape-race'],
      { cwd: root, encoding: 'utf8', timeout: 20000, windowsHide: true, killSignal: 'SIGKILL' });
    assertChildStatus(result, broken ? 1 : 0, variant + ': ' + result.stdout + result.stderr);
    const checks = JSON.parse(result.stdout);
    assert.equal(checks.drawing, false);
    assert.equal(checks.failed, broken ? 1 : 0);
    if (broken) {
      assert.match(result.stderr, /assertion failed:/);
      assert.equal(checks.property, witness, variant + ': wrong failure witness');
    }
    t.diagnostic('ESCAPE_REPLY_NATIVE ' + JSON.stringify({ variant, exit: result.status, ...checks }));
  }
});
