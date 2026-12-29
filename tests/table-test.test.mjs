import test from 'node:test';
import assert from 'node:assert/strict';
import { tableTest, checkRows } from './helpers/table-test.mjs';

test('an emptied table fails its declared base row count', () => {
  assert.throws(() => tableTest('lost table', () => {}, 24), /lost table: expected 24 rows, collected 0/);
});

test('folded rows all run, including rows after sync and async failures', async () => {
  const visited = [];
  const rows = Array.from({ length: 24 }, (_, index) => ({
    name: `case key=${index} amount=${index + 10}`,
    run: () => {
      visited.push(index);
      if (index === 7) assert.equal(index, -1, 'broken expectation');
      if (index === 18) return Promise.reject(new Error('async broken expectation'));
    },
  }));
  await assert.rejects(checkRows(rows), error => {
    assert.equal(error.code, 'ERR_ASSERTION');
    assert.match(error.message, /2\/24 table rows failed/);
    assert.match(error.message, /row 8: case key=7 amount=17/);
    assert.match(error.message, /row 19: case key=18 amount=28/);
    assert.match(error.message, /broken expectation/);
    assert.match(error.message, /async broken expectation/);
    return true;
  });
  assert.deepEqual(visited, Array.from({ length: 24 }, (_, index) => index));
});

test('table registration folds 20 rows and retains the original closures and order', async () => {
  const registered = [], visited = [], diagnostics = [];
  tableTest('twenty rows', rowTest => {
    for (let index = 0; index < 20; index++) rowTest(`key=${index}`, async () => {
      await Promise.resolve();
      visited.push(index);
    });
  }, 20, (name, run) => registered.push({ name, run }));
  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, 'twenty rows');
  assert.deepEqual(visited, []);
  await registered[0].run({ diagnostic: text => diagnostics.push(text) });
  assert.deepEqual(visited, Array.from({ length: 20 }, (_, index) => index));
  assert.deepEqual(diagnostics, ['20 table rows checked']);
});

test('tables below 20 rows keep every individual test name and callback', async () => {
  for (const count of [0, 1, 19]) {
    const registered = [], rows = Array.from({ length: count }, (_, key) => ({ name: `key=${key}`, run() {} }));
    tableTest('small table', rowTest => {
      for (const row of rows) rowTest(row.name, row.run);
    }, count, (name, run) => registered.push({ name, run }));
    assert.deepEqual(registered, rows, `count=${count}`);
  }
});

test('a partly depleted table fails before registering any rows', () => {
  const registered = [];
  for (const count of [1, 19, 20, 23]) {
    assert.throws(() => tableTest('shrunk table', rowTest => {
      for (let i = 0; i < count; i++) rowTest(`row ${i}`, () => {});
    }, 24, (...args) => registered.push(args)), new RegExp(`expected 24 rows, collected ${count}`));
  }
  assert.deepEqual(registered, []);
});

test('row diagnostics retain long names, thrown strings and repeated names by index', async () => {
  const name = 'key=' + 'x'.repeat(500);
  await assert.rejects(checkRows([
    { name, run() { throw 'broken row'; } },
    { name, run() { assert.fail('second broken row'); } },
  ]), error => {
    assert.ok(error.message.includes(`row 1: ${name}\nbroken row`));
    assert.ok(error.message.includes(`row 2: ${name}\nAssertionError`));
    return true;
  });
});
