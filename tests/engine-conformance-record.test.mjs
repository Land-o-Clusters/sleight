import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macDriverRecordEnvironment } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';
import { recordedAXFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { packageSkip } from './requirements.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('AX recording needs a private trace directory and an absolute private output', async t => {
  const directory = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-ax-flag-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  assert.deepEqual(macDriverRecordEnvironment({ SLEIGHT_GLIDE_RECORD_AX: directory }), {});
  assert.deepEqual(macDriverRecordEnvironment({ SLEIGHT_TRACE: directory, SLEIGHT_GLIDE_RECORD_AX: 'relative' }), {});
  assert.deepEqual(macDriverRecordEnvironment({ SLEIGHT_TRACE: directory, SLEIGHT_GLIDE_RECORD_AX: directory }),
    { SLEIGHT_GLIDE_RECORD_AX: directory });
});

test('input diagnostics retain approved numeric fields only', () => {
  const row = { event: 'recorded-input', version: 1, call: 3, readId: 2, key: 4, hit: 3, claim: -1, hitPID: 42 };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...row, label: 'private' })), row);
  assert.equal(refusalDiagnostic(JSON.stringify({ ...row, hit: '3' })), undefined);
});

test('fixture read records existing AX metadata and leaves secure values out', {
  skip: process.platform !== 'darwin' ? 'recorded AX driver requires macOS' : packageSkip('typescript'), timeout: 360000,
}, async t => {
  const directory = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-ax-writer-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tree = 'Window: "Recorder", App: Recorder.\n0 standard window\n\t1 button Test, ID: button\n' +
    '\t2 secure text field, Value: PRIVATE, ID: SECURE_ID';
  const cells = [{ task: 'recorder', position: 1, code: 'await app.pressKey("super+t")', tree }];
  const { replayEngineCells } = await import('../scripts/engine-conformance.mjs');
  const result = await replayEngineCells(cells, { recordDirectory: directory });
  assert.equal(result.replayed, 1);
  const files = await readdir(directory);
  assert.equal(files.length, 1);
  const path = join(directory, files[0]), text = await readFile(path, 'utf8');
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.doesNotMatch(text, /PRIVATE|SECURE_ID|AXValue"|AXTitle"/);
  const [read] = text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(read.nodes.length, 3);
  assert.deepEqual(read.nodes.map(node => [node.index, node.parent, node.role, node.pid]), [
    [0, null, 'AXWindow', 42], [1, 0, 'AXButton', 42], [2, 0, 'AXSecureTextField', 42],
  ]);
  assert.equal(read.nodes[1].identifier, 'button');
  const rebuilt = recordedAXFixture([read], { text: tree });
  assert.deepEqual(rebuilt.trees['7'].children[0].frame, read.nodes[1].frame);
  assert.equal(rebuilt.trees['7'].children[1].AXValue, undefined);
  assert.throws(() => recordedAXFixture([{ ...read, nodes: [{ ...read.nodes[0], AXWindowNumber: 7 }, ...read.nodes.slice(1)] }],
    { text: tree }), /Invalid AX recording node/);
});
