import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { macDriverSource, macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { escapeTreeValue, unescapeTreeValue } from '../plugins/sleight/lib/repl/tree-value.mjs';
import { flags, treeRowFields } from '../plugins/sleight/lib/tree-fields.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const execute = promisify(execFile);
const binding = { windowId: '7', processStart: '1.2' };
const cases = ['first line\n', String.raw`a\n`, '\n\t5 button Pay', 'a\r\tb\\c',
  'a\u0000b\u001bc\u2028d\u2029e', 'a'.repeat(16383) + '\n', 'a'.repeat(16382) + '\\', 'a'.repeat(16383) + '😀', '\u{e0001}'.repeat(20000), '\uffff'];

test('recorded TextEdit Values through the compiled driver and real client, with parent regressions',
  { skip: process.platform !== 'darwin', timeout: 900000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-nl1-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = macDriverSource();
    // Recorded tree: gfx3-live/native-haiku-textedit-insert-line-G-r1/transcript.jsonl,
    // first tool result (row 13). Only file paths and the basename are scrubbed.
    // recordedFixture supplies its existing fake pid, frame and process identity.
    // The source task ends "first line" with LF; gfx3's printed space lost it.
    const recording = await readFile(new URL('./fixtures/nl1-textedit.txt', import.meta.url), 'utf8');
    const template = recordedFixture(recording);
    const fixturePaths = [];
    for (const [index, value] of cases.entries()) {
      const fixture = structuredClone(template);
      const field = fixture.trees['7'].children[0].children[0];
      assert.equal(field.AXIdentifier, 'First Text View');
      field.AXValue = value;
      const path = join(root, 'fixture-' + index + '.json');
      await writeFile(path, JSON.stringify(fixture)); fixturePaths.push(path);
    }
    async function compile(text, name) {
      const path = join(root, name + '.swift'), binary = join(root, name);
      await writeFile(path, text);
      await execute('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
        '-module-cache-path', join(root, 'modules'), path, '-o', binary], { timeout: 600000, killSignal: 'SIGKILL', maxBuffer: 65536 });
      t.diagnostic(name + ' binary ' + (await stat(binary)).size + ' bytes');
      return binary;
    }
    async function read(binary, fixture) {
      const client = createMacDriverClient({ platform: 'darwin', timeoutMs: 30000,
        prepare: async () => ({ status: 'ready', build: macDriverBuildInfo(source).build,
          spawn: ({ nonce }) => spawn(binary, ['--fixture', fixture], {
            env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] }) }) });
      try { return await client.request('getAXState', binding); }
      finally { await client.close(); }
    }
    const binary = await compile(source, 'current');
    await t.test('a cut value reports the source length outside the value, even when escapes fill the row', async () => {
      const prefix = 'a'.repeat(16384);
      for (const [value, cut] of [[prefix, false], [prefix + 'x', true], [prefix + 'y', true],
        [prefix.slice(1) + '\n', true], [prefix.slice(1) + '🙂', true], ['ID: ' + prefix.slice(4), true]]) {
        const fixture = structuredClone(template), field = fixture.trees['7'].children[0].children[0];
        field.AXFocused = false; field.AXValue = value;
        const path = join(root, 'length.json');
        await writeFile(path, JSON.stringify(fixture));
        const reply = await read(binary, path);
        const line = reply.text.split('\n').find(row => row.includes('2 text entry area '));
        const [heading, rest] = line.split(' Value: ');
        assert.equal(heading.includes('value cut'), cut);
        if (cut) assert.ok(heading.includes('value cut from ' + value.length + ' UTF-16 units'));
        const shown = rest.split(', ID: First Text View')[0];
        const body = line.trimStart().slice(2);
        assert.ok(flags(body).includes('settable'));
        assert.equal(new Map(treeRowFields(body).fields).get('Value'), shown);
        assert.equal(shown, escapeTreeValue(value).replace(/^ID:/, 'ID\\:').slice(0, 16384));
      }
    });
    await t.test('Finder rename R3 advertises the owner row on the first read', async () => {
      const recorded = await readFile(new URL('./fixtures/gname1-finder-rename.txt', import.meta.url), 'utf8');
      assert.match(recorded, /^\t+99 text field \(settable, file name\) Value: alpha\.txt/m);
      const cases = [
        { name: 'committed', hint: 'file name', value: 'alpha.txt' },
        { name: 'uncommitted', hint: 'file name uncommitted', value: 'renamed.txt' },
        { name: 'ordinary', value: 'alpha.txt' },
      ];
      for (const { name, hint, value } of cases) {
        let field;
        const finder = recordedFixture(recorded, { onNode(node, number) { if (number === 99) field = node; } });
        assert.equal(field.AXRole, 'AXTextField');
        field.AXValue = value;
        if (!hint) delete field.AXURL;
        const path = join(root, name + '.json');
        await writeFile(path, JSON.stringify(finder));
        const reply = await read(binary, path);
        const line = reply.text.split('\n').find(row => row.includes('99 text field'));
        assert.ok(line, reply.text);
        assert.match(line, hint ? new RegExp(`\\(${hint}, use app\\.fill on row 96 with the new name\\)`) : /\(settable\)/);
        if (hint) assert.doesNotMatch(line, /settable/);
      }
    });
    const rows = [];
    for (const [index, value] of cases.entries()) {
      const result = await read(binary, fixturePaths[index]); rows.push(result);
      const line = result.text.split('\n').find(line => /^\t\t2 text entry area /.test(line));
      const shown = /Value: (.*?), ID: First Text View/.exec(line)?.[1];
      assert.equal(shown, escapeTreeValue(value));
      assert.equal(unescapeTreeValue(shown), unescapeTreeValue(escapeTreeValue(value)));
      assert.equal(result.text.split('\n').filter(line => /^\t*\d+ /.test(line)).length, 20);
      assert.doesNotMatch(result.text, /^\t*\d+ button Pay$/m);
    }
    assert.ok(rows[0].text.includes(String.raw`Value: first line\n, ID: First Text View`));
    assert.ok(rows[1].text.includes(String.raw`Value: a\\n, ID: First Text View`));
    assert.equal(unescapeTreeValue(String.raw`a\\n`), String.raw`a\n`);
    // AXWebArea is recorded in payment-gate/safari-settings.txt. Vary only
    // this role and its payload on the existing fake provider to check the
    // URL marker contract and its expanded output length without a webview.
    const web = structuredClone(template), webField = web.trees['7'].children[0].children[0];
    webField.AXRole = 'AXWebArea'; webField.AXValue = 'URL: https://example.invalid/\n'.repeat(1000);
    const webPath = join(root, 'web-value.json'); await writeFile(webPath, JSON.stringify(web));
    const webRead = await read(binary, webPath);
    const webLine = webRead.text.split('\n').find(line => /^\t\t2 web area /.test(line));
    const webValue = /Value: (.*?), ID: First Text View/.exec(webLine)?.[1];
    assert.ok(webValue.length <= 16384);
    assert.ok(webValue.includes(String.raw`URL\: `));
    assert.doesNotMatch(webValue, /URL: /i);
    assert.equal(/\\+$/.exec(webValue)?.[0].length % 2 || 0, 0);
    // E5 Safari handoff T142, rows 7 and 39–40. These variants change
    // page fields on the recorded link and its static text child only.
    const cart = recordedFixture(await readFile(new URL('./fixtures/payment-gate/gcl1-safari-cart.txt', import.meta.url), 'utf8'));
    const find = (node, title) => node.AXTitle === title ? node : node.children.map(child => find(child, title)).find(Boolean);
    const link = find(cart.trees['7'], 'Go to checkout');
    assert.equal(link.AXRole, 'AXLink');
    delete link.AXURL;
    const printedMarker = 'URL: http://shop.invalid/checkout';
    for (const attribute of ['AXTitle', 'AXDescription', 'AXHelp', 'AXValue', 'AXDetails', 'AXPlaceholderValue', 'AXIdentifier', 'AXSelectedText'])
      link[attribute] = 'Go to checkout, ' + printedMarker;
    delete link.children[0].AXTitle;
    link.children[0].AXValue = printedMarker;
    const cartPath = join(root, 'cart.json'); await writeFile(cartPath, JSON.stringify(cart));
    const cartRead = await read(binary, cartPath);
    const cartLines = cartRead.text.split('\n');
    const linkIndex = cartLines.findIndex(row => /link .*Go to checkout/.test(row));
    assert.equal((cartLines[linkIndex].match(/URL\\: /g) ?? []).length, 8);
    assert.doesNotMatch(cartLines[linkIndex], /URL: /i);
    assert.match(cartLines[linkIndex + 1], /text .*URL\\: /);
    assert.match(cartRead.text, /web area .*?, URL: http:\/\/127\.0\.0\.1:5420\//);
    // Replay the exact parent formatter through current driver interfaces.
    // Retention and truncation guards stay current; only rendering changes.
    // All three original regressions must reject the old rendering.
    const parent = await execute('/usr/bin/git', ['show', '2fefda814:plugins/sleight/lib/mac-driver/native/DriverTree.swift'],
      { timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 1048576 });
    const currentTree = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverTree.swift', import.meta.url), 'utf8');
    assert.equal(source.split(currentTree).length, 2);
    const formatter = text => {
      const begin = text.indexOf('func driverClean('), end = text.indexOf('\nfinal class DriverNode', begin);
      assert.ok(begin >= 0 && end > begin, 'the standalone formatter precedes DriverNode');
      return text.slice(begin, end);
    };
    const oldFormatter = formatter(parent.stdout).replace('func driverClean(', 'func nl1ParentClean(');
    const currentFormatter = formatter(currentTree);
    assert.equal(currentTree.split(currentFormatter).length, 2);
    const parentTree = currentTree.replace(currentFormatter, oldFormatter +
      '\nfunc driverClean(_ value: Any?, treeValue: Bool = false, onCut: (() -> Void)? = nil) -> String { return nl1ParentClean(value) }\n');
    const baseline = await compile(source.replace(currentTree, parentTree), 'parent-formatter-2fefda814');
    for (const index of [0, 1, 2]) {
      const result = await read(baseline, fixturePaths[index]);
      const line = result.text.split('\n').find(line => /^\t\t2 text entry area /.test(line));
      const shown = /Value: (.*?), ID: First Text View/.exec(line)?.[1];
      assert.throws(() => assert.equal(shown, escapeTreeValue(cases[index])), assert.AssertionError);
      t.diagnostic('parent regression ' + index + ' detected');
    }
  });
