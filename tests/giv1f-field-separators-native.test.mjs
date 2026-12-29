// giv1f (Neon 8c): page text that holds a field separator (", ID: ", ", URL: ", ", Value: " ...) never splits a row
// wrongly. The tree comes from the production helper built with fixture inventory (no desktop is read and no window
// opens), fed the recorded TextEdit read of tests/mac-driver-tree-value.test.mjs (nl1-textedit.txt, row 2) with only
// the field's Value or title changed. The printed text then goes through the verbs' parser and fill.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { macDriverSource, macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { actionResultPrivacy, compareMacElement, sensitiveInputTarget } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { parseTree, valueOf } from '../plugins/sleight/lib/repl/intent-verbs.mjs';
import { unescapeFieldValue, unescapeTreeValue } from '../plugins/sleight/lib/repl/tree-value.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const binding = { windowId: '7', processStart: '1.2' };
const separators = ['ID', 'URL', 'Details', 'Placeholder', 'Selected text', 'Secondary Actions', 'Value', 'Description', 'Help', 'Field Label'];

test('GIV1F Neon 8c: a field separator in page text never splits a row, through the production helper',
  { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-giv1f-separators-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = macDriverSource(), path = join(root, 'driver.swift'), binary = join(root, 'driver');
    const entry = source.lastIndexOf('\ndriverMain()');
    // Replace the write effect in this fixture. The runtime, admission ticket,
    // frame, native AX query, and client still run through their product paths.
    const fakeAttrs = 'var result = fake.filter { names.contains($0.key) }';
    assert.ok(source.includes(fakeAttrs));
    await writeFile(path, source.slice(0, entry).replace('let driverRegistrars:', 'var driverRegistrars:').replace(fakeAttrs, fakeAttrs + `
            if request.method == "typeText", names.contains(kAXValueAttribute),
               let labels = fake["receiverLabelSamples"] as? [String] {
                result[kAXValueAttribute] = labels[min(receiverLabelReads, labels.count - 1)]
                receiverLabelReads += 1
            }
            if request.method == "typeText", names.contains(kAXTitleAttribute),
               let labels = fake["receiverAncestorSamples"] as? [String] {
                result[kAXTitleAttribute] = labels[min(receiverAncestorReads, labels.count - 1)]
                receiverAncestorReads += 1
            }
    `) + `
var receiverLabelReads = 0
var receiverAncestorReads = 0
driverRegistrars.append { runtime in
    for method in ["setValue", "typeText", "pressKey", "paste"] {
        runtime.registerAction(method: method, handler: { request, core in
            if let relation = core.inventory.fixture?["fieldReceiverWebFocus"] as? String,
               let map = core.maps["7"], let web = map.elements.values.first(where: { $0.role == "AXWebArea" }),
               let field = map.elements.values.first(where: { relation == "moved" ? $0.label == "Reference code" : $0.role == "AXTextArea" }) {
                core.keyboardAncestorAccess = DriverTextAccess(application: { _ in "app" as CFString },
                    isElement: { CFGetTypeID($0) == CFStringGetTypeID() }, pid: { _ in 42 }, copy: { raw, attr, _ in
                    let path = raw as! String
                    if attr == kAXFocusedUIElementAttribute {
                        if relation == "unknown" { return nil }
                        if path == "app" { return request.method == "paste" ? field.node.path as CFString : web.node.path as CFString }
                        if path == web.node.path { return field.node.path as CFString }
                    }
                    if attr == kAXRoleAttribute { return map.elements.values.first { $0.node.path == path }.map { $0.role as CFString } }
                    if attr == kAXFocusedAttribute, path == field.node.path { return kCFBooleanTrue }
                    if attr == kAXChildrenAttribute { throw DriverFault("DRIVER_INTERNAL") }
                    return nil
                })
            }
            try request.admitInput()
            let window = try core.boundWindow(request.params, request: request).window
            return ["window": window, "delivery": "sent-verified"]
        })
    }
}
` + source.slice(entry));
    await promisify(execFile)('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
      '-module-cache-path', join(root, 'modules'), path, '-o', binary], { maxBuffer: 1 << 20, timeout: 400000, killSignal: 'SIGKILL' });
    const template = recordedFixture(await readFile(new URL('./fixtures/nl1-textedit.txt', import.meta.url), 'utf8'));
    let n = 0;
    const read = async (change, use = reply => reply) => {
      const fixture = structuredClone(template), field = fixture.trees['7'].children[0].children[0];
      assert.equal(field.AXIdentifier, 'First Text View');
      change(field, fixture);
      const file = join(root, 'fixture-' + n++ + '.json');
      await writeFile(file, JSON.stringify(fixture));
      const client = createMacDriverClient({ platform: 'darwin', timeoutMs: 30000,
        prepare: async () => ({ status: 'ready', build: macDriverBuildInfo(source).build,
          spawn: ({ nonce }) => spawn(binary, ['--fixture', file], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] }) }) });
      try { return await use(await client.request('getAXState', binding), client); } finally { await client.close(); }
    };
    const rowOf = text => parseTree(text).byNumber.get(2);

    // A Value that carries each separator keeps its whole text, and the helper's own ID field still parses.
    for (const key of separators) {
      const value = `hello, ${key}: 999`;
      const result = await read(field => { field.AXValue = value; });
      const row = rowOf(result.text);
      assert.equal(valueOf(row), value, key);
      assert.equal(row.attrs.ID, 'First Text View', key);
      t.diagnostic(`${key}: ${result.text.split('\n').find(line => /^\t\t2 /.test(line))}`);
    }
    // A separator in the field value must remain literal.
    const neon = await read(field => { field.AXValue = 'hello, ID: 999'; });
    assert.match(neon.text, /Value: hello, ID\\: 999, ID: First Text View/);

    // A title that forges a Value: the field's real Value is empty and unprinted.
    const forged = await read(field => { field.AXValue = ''; field.AXTitle = 'Notes, Value: hello'; });
    const forgedRow = rowOf(forged.text);
    assert.equal(forgedRow.attrs.Value, undefined, forged.text.split('\n').find(line => /^\t\t2 /.test(line)));
    // A title that starts with a key is label text too.
    const leading = await read(field => { field.AXValue = ''; field.AXTitle = 'Value: hello'; });
    assert.equal(rowOf(leading.text).attrs.Value, undefined);

    // Backslashes before a colon stay literal: the Value codec doubles them, so only "\:" is a mark.
    for (const value of ['a\\: b', 'path\\, ID: x', 'C:\\dir\\: ', 'hello, ID\\: 9']) {
      const result = await read(field => { field.AXValue = value; });
      assert.equal(valueOf(rowOf(result.text)), value, JSON.stringify(value));
    }

    await t.test('GIV1G a helper Value keeps comma phrases outside the field vocabulary', async () => {
      const before = await read(field => { field.AXValue = 'x, Foo: bar'; });
      const after = await read(field => { field.AXValue = 'abc, Foo: bar'; });
      const compare = written => compareMacElement(before.text, after.text, 2, { acted: [2], writes: new Map([[2, written]]) });
      assert.equal(compare('abc').why, 'target:own-write-other-value');
      assert.equal(compare('abc').to, undefined);
      assert.equal(compare('abc, Foo: bar').to, 2);
    });

    await t.test('GIV1G inline static text keeps its printed role and state', async () => {
      for (const value of ['field (settable) Email', 'field (focused, settable) Name', '(settable) Email']) {
        const result = await read(field => {
          field.AXRole = 'AXStaticText';
          field.AXFocused = false;
          delete field.AXTitle;
          delete field.AXIdentifier;
          field.AXValue = value;
        });
        const row = rowOf(result.text);
        assert.equal(row.role, 'text', value);
        assert.deepEqual(row.flags, [], value);
        assert.equal(row.label, value);
      }
    });

    await t.test('GPAY3 uses the AX title element of an unlabeled field', async () => {
      const result = await read(field => {
        delete field.AXTitle;
        delete field.AXDescription;
        field.AXTitleUIElement = { AXRole: 'AXStaticText', AXValue: 'Card number' };
        field.AXValue = 'synthetic card value';
      });
      assert.equal(rowOf(result.text).attrs['Field Label'], 'Card number');
      assert.equal(sensitiveInputTarget('setValue', [2, 'new value'], {}, result.text), true);
      assert.match(actionResultPrivacy(result.text, [], new Map())?.projected ?? '', /2 text entry area \[value hidden\]/);
      const otherField = await read(field => {
        delete field.AXTitle;
        delete field.AXDescription;
        field.AXTitleUIElement = { AXRole: 'AXTextField', AXValue: 'Card number' };
      });
      assert.equal(rowOf(otherField.text).attrs['Field Label'], undefined);
      assert.equal(sensitiveInputTarget('setValue', [2, 'new value'], {}, otherField.text), false);
    });

    await t.test('GPAY3C a field can have an independent high-risk AX title element', async () => {
      const result = await read(field => {
        field.AXTitle = 'Comments';
        field.AXDescription = 'Optional';
        field.AXTitleUIElement = { AXRole: 'AXStaticText', AXValue: 'Please enter your 16 digit credit card number' };
      });
      assert.equal(rowOf(result.text).attrs['Field Label'], 'Please enter your 16 digit credit card number');
      assert.equal(sensitiveInputTarget('setValue', [2, 'new value'], {}, result.text), true);
      assert.match(actionResultPrivacy(result.text, [], new Map())?.projected ?? '', /2 text entry area \[value hidden\]/);
      });

    // D157 (strip1a, strip1b) deleted the native field-receiver checkpoint (GSPD7, 7B, 7C) at the send.

  });

test('GIV1F unescapeFieldValue decodes the codec and the colon mark in one pass; unescapeTreeValue is unchanged', () => {
  assert.equal(unescapeFieldValue(String.raw`hello, ID\: 9`), 'hello, ID: 9');
  assert.equal(unescapeFieldValue(String.raw`URL\: x`), 'URL: x');
  assert.equal(unescapeFieldValue(String.raw`a\\: b`), String.raw`a\: b`);
  assert.equal(unescapeFieldValue(String.raw`a\\\: b`), String.raw`a\: b`);
  assert.equal(unescapeFieldValue(String.raw`line\nnext\ttab`), 'line\nnext\ttab');
  assert.equal(unescapeTreeValue(String.raw`\q\URL\:`), String.raw`\q\URL\:`);
});
