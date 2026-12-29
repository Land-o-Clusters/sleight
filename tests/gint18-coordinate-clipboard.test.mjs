import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('GINT18 b: coordinate label batches cannot silently enable menu equivalents',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gint18-labels-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = macDriverSource();
    async function compile(name, transform = s => s) {
      let variant = transform(source);
      // Execute the actual two coordinate call statements. Additional command
      // slots are a future-batch perturbation, not recorded AX observations.
      const calls = variant.split('\n').filter(line => /try DriverKeyboard\.refuseClipboard(?:Labels|Menu)\(labels[,)]/.test(line));
      assert.equal(calls.length, 2);
      const structural = variant.split('\n').find(line => line.includes('try DriverKeyboard.refuseClipboardMenu(structural,'));
      assert.ok(structural);
      const entry = `
let config = try! DriverJSON.decode(Data(readLine()!.utf8))
let labels = config["labels"] as! DriverObject, structural = labels
let current = DriverNode(fake: [:], path: "inert")
var result: DriverObject = [:]
do {
    switch config["path"] as! String {
    case "lineage": ${calls[0]}
    case "menu": ${calls[1]}
    default: ${structural}
    }
    result["ok"] = true
} catch let fault as DriverFault { result = ["ok": false, "code": fault.code] }
print(String(data: try! JSONSerialization.data(withJSONObject: result), encoding: .utf8)!)
`;
      assert.ok(variant.includes('\ndriverMain()\n'));
      variant = variant.replace('\ndriverMain()\n', '\n' + entry + '\n');
      const path = join(root, name + '.swift'), binary = join(root, name);
      await writeFile(path, variant);
      const built = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc',
        '-module-cache-path', join(root, 'modules'), path, '-o', binary],
      { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
      assert.equal(built.status, 0, built.stderr);
      return (path, labels) => {
        const out = spawnSync(binary, [], { input: JSON.stringify({ path, labels }) + '\n',
          timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
        assert.equal(out.status, 0, out.stderr); assert.equal(out.stderr, '');
        return JSON.parse(out.stdout);
      };
    }
    const plain = { AXRole: 'AXMenuItem', AXTitle: 'Duplicate', AXDescription: 'Ordinary item' };
    const extended = { ...plain, AXMenuItemCmdChar: 'c', AXMenuItemCmdModifiers: 0 };
    const allowed = row => assert.deepEqual(row, { ok: true });
    const refused = row => assert.deepEqual(row, { ok: false, code: 'ACTION_UNSUPPORTED' });
    const run = await compile('production');
    for (const path of ['lineage', 'menu']) await t.test(path + ' labels stay independent of command slots', () => {
      allowed(run(path, plain));
      allowed(run(path, extended));
      refused(run(path, { ...plain, AXTitle: 'Copy' }));
    });
    await t.test('the preceding structural batch still refuses the command equivalent', () => refused(run('structural', extended)));
    for (const path of ['lineage', 'menu']) await t.test(path + ' menu-equivalent mutant fails the same oracle', async () => {
      const broken = await compile(path + '-mutant', text => {
        const from = 'try DriverKeyboard.refuseClipboardLabels(labels)';
        const at = path === 'lineage' ? text.indexOf(from) : text.lastIndexOf(from);
        assert.ok(at >= 0, 'label-only coordinate call exists');
        return text.slice(0, at) + 'try DriverKeyboard.refuseClipboardMenu(labels, layout: [:])' + text.slice(at + from.length);
      });
      const row = broken(path, extended);
      refused(row);
      assert.throws(() => allowed(row), assert.AssertionError);
      t.diagnostic('menu-equivalent mutant=' + path + ' oracle=FAIL production=PASS');
    });
  });
