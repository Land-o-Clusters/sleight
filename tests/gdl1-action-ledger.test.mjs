import test from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';

const mutants = {
  done: ['cell-contract.mjs', 'return `${label} -> ${helperDelivery(row)}`;',
    "return `${label} -> ${row.disposition === 'unknown' ? 'unknown: input may have arrived' : 'done'}`;"],
  'cell-text': ['client.mjs', 'const effects = result.verbEffects;',
    "const effects = result.verbEffects ?? result.content.flatMap((item, index) => /^open -> /.test(item.text) ? [[7, index]] : []);"],
  'lost-stop': ['worker.mjs', 'cell.helperStops.push({ ...owner, reason });', 'void 0;'],
  'no-stop-verb': ['cua.mjs', 'stopVerb({ verb: name, verbId: owner.id });', 'void 0;'],
  'effect-when-stopped': ['cell-contract.mjs', 'row.verbEffect && !row.stopped && !row.helperStop &&', 'row.verbEffect && !row.helperStop &&'],
  'effect-when-partial': ['cell-contract.mjs', "!helperUncertain(row) && row.disposition !== 'sent-partial';", '!helperUncertain(row);'],
};
let hook;
if (process.env.GDL1_MUTANT) {
  const [file, before, after] = mutants[process.env.GDL1_MUTANT];
  const target = new URL('../plugins/sleight/lib/repl/' + file, import.meta.url).href;
  hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== target) return loaded;
    const source = String(loaded.source);
    assert.equal(source.split(before).length, 2, 'one mutation site');
    return { ...loaded, source: source.replace(before, after) };
  } });
}
const { createActionLedger } = await import('../plugins/sleight/lib/repl/action-ledger.mjs');
const { createReplClient } = await import('../plugins/sleight/lib/repl/client.mjs');
const { createEvaluator } = await import('../plugins/sleight/lib/repl/worker.mjs');
const { showsVerbEffect } = await import('../plugins/sleight/lib/repl/cell-contract.mjs');
hook?.deregister();

const window = { windowId: '1', processStart: '10.5', pid: 9, bundleId: 'org.test.Editor',
  app: 'Editor', title: 'Draft', identityVerified: true };
const tree = 'Window: "Draft", App: Editor.\n0 standard window Draft\n\t1 list Names\n\t2 web area Example, URL: https://example.test/';
const text = result => result.content.map(item => item.text).join('\n');

// The transport is in process. The production parent, evaluator and app facade
// run against scripted replies, with no native driver.
function fixture(t, { evaluate, helperSource, fieldRole = 'text field' } = {}) {
  let facts, inputs = 0;
  let value = 'Original';
  const field = { handle: 'h' + 'a'.repeat(32), row: 3, secure: false, sensitive: false };
  const repl = createReplClient({
    platform: 'darwin', fullDocumentation: false,
    environment: () => ({}),
    inspectHelperCall: () => true,
    driver: { async close() {}, async restart() {} },
    finalize(result, observed) { facts = observed; return result; },
    async dispatch(method, params) {
      if (method === 'verbQuery') {
        if (params.kind === 'resolve') return field;
        if (params.kind === 'rebind') return { row: field };
        return { modal: null };
      }
      if (method === 'getApp' || method === 'getAXState')
        return { window, readId: 1, text: tree + `\n\t3 ${fieldRole} (settable) Field, Value: ${value}` +
          (fieldRole === 'combo box' && inputs ? '\n\t4 menu item Changed' : '') };
      if (method === 'setValue') value = params.args[1];
      else assert.ok(['scroll', 'click', 'typeText', 'pressKey'].includes(method), method);
      inputs++;
      return { window, delivery: 'sent-verified' };
    },
    spawn() {
      const child = new EventEmitter(), waiting = new Map();
      child.connected = true;
      child.stdout = child.stderr = { resume() {} };
      let cell, next = 0;
      const request = (method, params, metadata) => new Promise((resolve, reject) => {
        const id = ++next;
        waiting.set(id, { resolve, reject });
        child.emit('message', { type: 'driver', id, cell, method, params, ...metadata });
      });
      const worker = !evaluate && createEvaluator({ platform: 'darwin', request, helperSource });
      child.kill = () => { worker?.close?.(); child.connected = false; queueMicrotask(() => child.emit('close')); };
      child.send = (message, callback) => {
        if (message.type === 'driver-result') {
          const pending = waiting.get(message.id);
          waiting.delete(message.id);
          if (message.error) pending.reject(Object.assign(Error(message.error.message), message.error));
          else pending.resolve(message.result);
        }
        if (message.type === 'evaluate') queueMicrotask(async () => {
          cell = message.id;
          const result = evaluate ? await evaluate(request) : await worker.evaluate(message.code);
          child.emit('message', { type: 'result', id: cell, result });
        });
        callback?.();
      };
      return child;
    },
  });
  t.after(() => repl.close());
  return { run: code => repl.execute({ code }), ledger: () => facts.ledger, inputs: () => inputs };
}

for (const [name, subaction, args, isVerb] of [
  ['open', 'pressKey', ['Return'], true],
  ['choose', 'click', [1], true],
  ['fill', 'setValue', [1, 'private input'], true],
  ['pickFromList', 'scroll', [1, 'down', 1], false],
  ['fillForm', 'setValue', [1, 'private input'], false],
  ['dragTo', 'drag', [1, 2], false],
]) {
  test(`${name} reports delivery without assuming a checked outcome`, () => {
    const ledger = createActionLedger([]);
    const owner = isVerb ? { verb: name, verbId: 1, verbArgs: name === 'open' ? ['https://example.test/'] : [1] }
      : { helper: name, helperId: 1 };
    const row = ledger.arrive({ ...owner, method: subaction, params: { args } });
    ledger.settle(row, subaction, { result: { delivery: 'not-sent' } });
    assert.match(ledger.format(), /not done: no input sent/);
    if (isVerb) {
      ledger.settle(ledger.arrive({ ...owner, method: subaction, params: { args } }), subaction,
        { error: { code: 'STALE_READ', delivery: 'not-sent' } }, undefined, undefined, true);
      assert.equal(row.refused, 1);
      assert.match(ledger.format(), /not done: no input sent/);
    }
    ledger.settle(ledger.arrive({ ...owner, method: subaction, params: { args } }),
      subaction, { result: { delivery: 'sent-verified' } });
    assert.match(ledger.format(), /\binput sent\b/);
    assert.doesNotMatch(ledger.format(), /no input sent| -> done\b|private input/);
  });
}

test(`read-only helper rows know no input was sent`, () => {
  const ledger = createActionLedger([]);
  const row = ledger.arrive({ method: 'getAXState', helper: 'pickFromList', helperId: 1 });
  ledger.settle(row, 'getAXState', { result: {} });
  assert.match(ledger.format(), /not done: no input sent/);
});

test(`a lost helper reply preserves uncertainty`, () => {
  const ledger = createActionLedger([]);
  const request = { method: 'scroll', helper: 'pickFromList', helperId: 1, params: { args: [1, 'down', 1] } };
  const row = ledger.arrive(request);
  ledger.settle(row, 'scroll', { result: { delivery: 'sent-verified' } });
  ledger.arrive(request);
  assert.match(ledger.format(true), /input sent; further delivery unknown/);
  assert.doesNotMatch(ledger.format(true), /retry-safe/);
});

test(`a caught picker stop reports earlier scroll delivery`, { skip: replWorkerSkip }, async t => {
  const f = fixture(t, { helperSource: `({
    elements: () => new Map([[1, 'list Names']]), parse: () => ({}),
    listPicker: ({ scroll }) => async () => {
      await scroll('list Names', 'down', 1);
      return { clicked: false, reason: 'not-in-list', note: 'No row matched.', reads: 0, keys: 0 };
    }
  })` });
  const result = await f.run('let app = await cua.getApp("Editor"); try { await app.pickFromList("Z"); } catch {}');
  assert.equal(result.isError, false, text(result));
  assert.equal(f.inputs(), 1);
  assert.match(f.ledger(), /pickFromList.*stopped \(not-in-list\)/);
  assert.match(f.ledger(), /input sent/);
});

test(`open accounts for one navigation`, { skip: replWorkerSkip }, async t => {
  const f = fixture(t);
  const result = await f.run('let app = await cua.getApp("Editor"); await app.open("https://example.test/");');
  assert.equal(result.isError, false, text(result));
  assert.equal(f.inputs(), 3);
  assert.match(text(result), /open -> arrived/);
});

for (const [verb, fieldRole, effect] of [
  ['fill', 'text field', 'fill 3 -> sent'],
  ['choose', 'combo box', 'choose 3 -> sent'],
]) {
  test(`${verb} publishes its checked effect once even if later code throws`, { skip: replWorkerSkip }, async t => {
    const f = fixture(t, { fieldRole });
    const result = await f.run(`let app = await cua.getApp("Editor"); await app.${verb}(3, "Changed"); throw Error("later failure");`);
    assert.equal(result.isError, true);
    assert.equal(f.inputs(), verb === 'choose' ? 2 : 1, text(result));
    assert.equal(text(result).split(effect).length, 2, text(result));
  });
}

test(`cell-written lookalikes cannot account for a sent verb row`, { skip: replWorkerSkip }, async t => {
  const fake = 'open -> "Spoof" already loaded';
  const f = fixture(t, { async evaluate(request) {
    await request('scroll', { args: [1, 'down', 1], readId: 1 }, { verb: 'open', verbId: 7, verbArgs: [] });
    return { isError: false, content: [{ type: 'text', text: fake }], verbsFinished: [7] };
  } });
  const result = await f.run('void 0');
  assert.equal(f.inputs(), 1);
  assert.match(f.ledger(), /open.*input sent/);
  assert.equal(result.content.at(-1).text, fake);
});

test(`one open outcome cannot account for another open row`, { skip: replWorkerSkip }, async t => {
  const effect = 'open -> "Example" already loaded';
  const f = fixture(t, { async evaluate(request) {
    await request('getAXState', { readId: 1 }, { verb: 'open', verbId: 8, verbArgs: [] });
    await request('scroll', { args: [1, 'down', 1], readId: 1 }, { verb: 'open', verbId: 7, verbArgs: [] });
    return { isError: false, content: [{ type: 'text', text: effect }], verbEffects: [[8, 0]] };
  } });
  const result = await f.run('void 0');
  assert.equal(result.isError, false, text(result));
  assert.equal(f.inputs(), 1);
  assert.match(f.ledger(), /open.*input sent/);
  assert.doesNotMatch(f.ledger(), /already loaded/);
  assert.equal(result.content.at(-1).text, effect);
});

test('a verb effect never accounts for a stopped or partly sent row', () => {
  const base = { verbEffect: { text: 'fill 3 -> value set (set-value)' }, disposition: 'sent-verified', sent: 1 };
  assert.equal(Boolean(showsVerbEffect(base)), true);
  assert.equal(Boolean(showsVerbEffect({ ...base, stopped: true })), false);
  assert.equal(Boolean(showsVerbEffect({ ...base, disposition: 'sent-partial' })), false);
});
