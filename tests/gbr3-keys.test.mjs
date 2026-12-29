import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { replay } from './helpers/native-gate-replay.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';

test('GBR3 recorded Safari text snapshots protect secure values', { skip: process.platform !== 'darwin' }, async t => {
  const shape = JSON.parse(await readFile(new URL('./fixtures/gbr1b-safari-shape.json', import.meta.url)));
  // Exact attributes, including absent identifiers, from shape.source T:102.
  const recorded = recordedFixture(await readFile(new URL('./fixtures/gbr3-safari-checkout.txt', import.meta.url), 'utf8'));
  const paths = {}, nodes = {};
  function tree(id, path, parent, actual) {
    paths[id] = path;
    const row = shape.nodes[id], children = row.children ?? [];
    assert.equal(actual.AXRole, row.role); assert.equal(actual.children.length, children.length);
    nodes[path] = { ...row, subrole: actual.AXSubrole, identifier: actual.AXIdentifier,
      attributes: Object.fromEntries(['AXTitle', 'AXDescription', 'AXIdentifier', 'AXHelp', 'AXPlaceholderValue']
        .filter(name => Object.hasOwn(actual, name)).map(name => [name, actual[name]])),
      parent, children: children.map((_, i) => path + '/' + i) };
    return { ...actual, pid: 42, frame: { x: 0, y: 0, width: 400, height: 300 },
      children: children.map((id, i) => tree(id, path + '/' + i, path, actual.children[i])) };
  }
  tree(shape.root, '7', undefined, recorded.trees['7']);
  const filterRows = [
    ['4111  1111  1111  1111', [], null], ['4111/1111/1111/1111', [], null], ['123  45  6789', [], null],
    ['https://bank.example/acct?ssn=123456789', [], null], ['https://x.example/reset?token=abc123def456', [], null],
    ['hunter2', ['Secure code'], null], ['hunter2', ['Ｐａｓｓｗｏｒｄ'], null],
    ['4111 1111 1111 1111', [], null], ['123-45-6789', [], null], ['hunter2', ['Card number'], null],
    ['X1234567', ['Passport number'], null], ['hunter2', ['Security Code'], null], ['anything', null, null],
    ['http://127.0.0.1:5413/travel', [], 'http://127.0.0.1:5413/travel'],
    ['howsweeteats.com/2012/05/fresh-st…', [], 'howsweeteats.com/2012/05/fresh-st…'],
    ['apple pie recipe', ['Address and search'], 'apple pie recipe'], ['line1\nline2', [], 'line1line2'],
  ];
  const result = replay(t, 'gbr3-keys', {
    nodes, address: paths[shape.address], field: paths[shape.field], web: paths[shape.web],
    rows: filterRows.map(([value, labels]) => ({ value, labels })), note: 'say "hi" \\ there',
  });
  // strip2 F5 (D157): a plain field's name is not a secure signal, so one relabelled "Password" mid-call, or one
  // whose name can't be read, types. Secure role, subrole and ancestry still refuse.
  for (const control of ['address', 'field', 'label-mid', 'name-unreadable'])
    assert.deepEqual(result[control], { code: 'ok', reads: 1 }, control);
  for (const control of ['secure', 'secure-mid', 'secure-ancestor']) {
    assert.deepEqual(result[control], { code: 'SECURE_FIELD', reads: 0 }, control);
  }
  assert.deepEqual(result.shown, filterRows.map(row => row[2]));
  assert.equal(result.note.endsWith('Its value is now "say \\"hi\\" \\\\ there".'), true);
});
