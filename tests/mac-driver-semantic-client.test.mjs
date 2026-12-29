import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CORE_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { normalizeMacDriverError, formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';

function fixture(t, methods = ['setValue', 'selectText', 'performSecondaryAction', 'paste'], metadata = { matchCount: 2 }, resultMetadata = {}) {
  const requests = [];
  const client = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', spawn() {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { queueMicrotask(() => child.emit('close')); return true; };
    child.stdin = new Writable({ write(bytes, _, done) {
      const request = JSON.parse(bytes); requests.push(request); done();
      const result = request.method === 'ping' ? { protocol: 'sleight.driver/1', apiVersion: 2, build: 'a'.repeat(64), methods: [...DRIVER_CORE_METHODS, ...methods] } :
        { delivery: request.params.args?.at(-1) === 'unverified' ? 'sent-unverified' : 'sent-verified', retry: 'read-first', clipboardRestored: true, ...resultMetadata };
      const response = { protocol: 'sleight.driver/1', platform: 'darwin', nonce: request.nonce, id: request.id, ok: true, result };
      if (request.params.args?.at(-1) === 'ambiguous') {
        delete response.result; response.ok = false;
        response.error = { code: 'AMBIGUOUS_ELEMENT', next: DRIVER_CODES.AMBIGUOUS_ELEMENT.next, unhealthy: false,
          message: 'AMBIGUOUS_ELEMENT', delivery: 'not-sent', retry: 'safe', ...metadata };
      }
      if (request.method === 'typeText' && request.params.args?.[0] === 'partial typing') {
        delete response.result; response.ok = false;
        response.error = { code: 'ACTION_UNCONFIRMED', next: DRIVER_CODES.ACTION_UNCONFIRMED.next, unhealthy: false,
          message: 'ACTION_UNCONFIRMED', delivery: 'sent-unverified', retry: 'read-first', ...metadata };
      }
      if (request.params.args?.at(-1) === 'busy') {
        delete response.result; response.ok = false;
        response.error = { code: 'AX_UNAVAILABLE', message: 'ignored provider text', next: 'retry-safe', unhealthy: false,
          delivery: 'not-sent', retry: 'safe', pasteRefusal: 'busy', ...metadata };
      }
      const rowSteps = { dialog: 'row-app-dialog', 'focus-timeout': 'row-editor-not-focused', 'focused-window': 'row-focused-window' };
      const step = rowSteps[request.params.args?.at(-1)];
      if (request.method === 'setValue' && step) {
        delete response.result; response.ok = false;
        response.error = { code: 'KEY_FOCUS_UNAVAILABLE', message: `KEY_FOCUS_UNAVAILABLE step=${step}`,
          step, next: DRIVER_CODES.KEY_FOCUS_UNAVAILABLE.next, unhealthy: false,
          delivery: 'unknown', retry: 'read-first', ...metadata };
      }
      if (request.method === 'paste' && request.params.args[0] === 'controls') {
        delete response.result; response.ok = false;
        response.error = { code: 'ACTION_UNSUPPORTED', message: 'ignored provider text', next: DRIVER_CODES.ACTION_UNSUPPORTED.next,
          unhealthy: false, delivery: 'not-sent', retry: 'safe', clipboard: 'untouched', textInput: 'unsupported-controls', ...metadata };
      }
      queueMicrotask(() => child.stdout.write(JSON.stringify(response) + '\n'));
    } });
    return child;
  } }) });
  t.after(() => client.close()); return { client, requests };
}
const identity = { windowId: '7', processStart: 'start', readId: 1, personToken: 'person' };

test('row fill reaches the helper through both setValue entry points', async t => {
  const { client, requests } = fixture(t);
  const args = [96, 'new.txt'];
  const params = { ...identity, args, rowFill: true, read: 'full' };
  await client.request('setValue', params);
  await client.setValue({ ...identity, rowFill: true }, args, { read: 'full' });
  assert.deepEqual(requests.filter(row => row.method === 'setValue').map(row => row.params), [params, params]);
});

test('row fill requires literal true and is confined to setValue', async t => {
  const { client, requests } = fixture(t);
  for (const rowFill of [false, 1, 'true', null, undefined]) {
    const bound = { ...identity, rowFill };
    await assert.rejects(client.request('setValue', { ...bound, args: [96, 'new.txt'] }), { code: 'INVALID_PARAMS' });
    await assert.rejects(client.setValue(bound, [96, 'new.txt']), { code: 'INVALID_PARAMS' });
  }
  for (const [method, args] of [['selectText', [96, 'new.txt']], ['ping', []]]) {
    await assert.rejects(client.request(method, { ...identity, rowFill: true, args }), { code: 'INVALID_PARAMS' });
  }
  await assert.rejects(client.selectText({ ...identity, rowFill: true }, [96, 'new.txt']), { code: 'INVALID_PARAMS' });
  assert.equal(requests.length, 0);
});

test('row dialog wire diagnostics preserve only closed codes on row fill', async t => {
  const invalid = fixture(t, ['setValue'], { dialogWindow: 'AXPrivateRole/none/modal-missing/untitled' }).client;
  const params = { ...identity, args: [96, 'dialog'] };
  for (const role of ['AXWindow', 'AXTextField', 'AXTextArea']) {
    const dialogWindow = `${role}/none/modal-missing/untitled`;
    const { client } = fixture(t, ['setValue'], { dialogWindow });
    await assert.rejects(client.request('setValue', { ...params, rowFill: true }), error => {
      assert.equal(error.dialogWindow, dialogWindow);
      assert.ok(formatMacDriverError(error).includes(`step=row-app-dialog window=${dialogWindow};`));
      assert.equal(error.delivery, 'unknown');
      assert.equal(error.retry, 'read-first');
      return true;
    });
  }
  const valid = fixture(t, ['setValue'], { dialogWindow: 'AXWindow/none/modal-missing/untitled' }).client;
  for (const [client, rowFill] of [[valid, {}], [invalid, { rowFill: true }]]) {
    await assert.rejects(client.request('setValue', { ...params, ...rowFill }), error => {
      assert.equal(error.code, 'KEY_FOCUS_UNAVAILABLE');
      assert.equal(error.dialogWindow, undefined);
      assert.doesNotMatch(formatMacDriverError(error), /window=|AXPrivateRole/);
      return true;
    });
  }
});

test('row editor focus timeout keeps the window codes through the worker message', async t => {
  const dialogWindow = 'AXTextField/none/modal-missing/untitled';
  const { client } = fixture(t, ['setValue'], { dialogWindow });
  await assert.rejects(client.request('setValue', { ...identity, args: [96, 'focus-timeout'], rowFill: true }), error => {
    assert.equal(error.dialogWindow, dialogWindow);
    const message = formatMacDriverError(error);
    assert.match(message, /step=row-editor-not-focused window=AXTextField\/none\/modal-missing\/untitled;/);
    const workerError = normalizeMacDriverError({ code: error.code, message });
    assert.equal(workerError.dialogWindow, dialogWindow);
    assert.equal(workerError.focusStep, 'row-editor-not-focused');
    return true;
  });
});

test('D21 clauses survive the native wire and the formatted worker message', async t => {
  const dialogWindow = 'AXTextField/none/modal-missing/untitled';
  for (const [arg, d21] of [['dialog', 'frame-unreadable'], ['focus-timeout', 'focus-mismatch']]) {
    const { client } = fixture(t, ['setValue'], { dialogWindow, d21 });
    await assert.rejects(client.request('setValue', { ...identity, args: [96, arg], rowFill: true }), error => {
      assert.equal(error.d21, d21);
      const message = formatMacDriverError(error);
      assert.ok(message.includes(`window=${dialogWindow} d21=${d21};`), message);
      assert.equal(normalizeMacDriverError({ code: error.code, message }).d21, d21);
      return true;
    });
  }
});

test('D21 strips unknown clauses and requires a valid window on row fill', async t => {
  const dialogWindow = 'AXTextField/none/modal-missing/untitled';
  for (const [window, d21, rowFill] of [
    [dialogWindow, 'private-title', true], [dialogWindow, 'secure private-value', true],
    ['AXPrivateRole/none/modal-missing/untitled', 'secure', true], [dialogWindow, 'secure', undefined],
  ]) {
    const { client } = fixture(t, ['setValue'], { dialogWindow: window, d21 });
    await assert.rejects(client.request('setValue', { ...identity, args: [96, 'dialog'], ...rowFill && { rowFill } }), error => {
      assert.equal(error.d21, undefined);
      assert.doesNotMatch(formatMacDriverError(error), /d21=|private/);
      return true;
    });
  }
});

test('D22 carries only a recognized focused-window kind through row fill', async t => {
  const window = 'AXTextField/none/modal-missing/untitled';
  for (const [arg, dialogWindow, d21, focusedWindow, expected] of [
    ['dialog', window, 'focused-window', 'other-window', 'other-window'],
    ['dialog', window, 'focused-window', 'unreadable', 'unreadable'],
    ['focused-window', undefined, 'focused-window', 'other-element', 'other-element'],
    ['dialog', window, 'focused-window', 'private-title', undefined],
    ['dialog', window, 'sheet', 'other-window', undefined],
    ['dialog', 'private/none/modal-missing/untitled', 'focused-window', 'other-window', undefined],
  ]) {
    const { client } = fixture(t, ['setValue'], { dialogWindow, d21, focusedWindow });
    await assert.rejects(client.request('setValue', { ...identity, args: [96, arg], rowFill: true }), error => {
      assert.equal(error.focusedWindow, expected);
      const message = formatMacDriverError(error);
      assert.doesNotMatch(message, /private/);
      if (expected) assert.ok(message.includes(`d21=focused-window focusedWindow=${expected};`), message);
      else assert.doesNotMatch(message, /focusedWindow=/);
      assert.equal(normalizeMacDriverError({ code: error.code, message }).focusedWindow, expected);
      return true;
    });
  }
  const { client } = fixture(t, ['setValue'], { dialogWindow: window, d21: 'focused-window', focusedWindow: 'other-window' });
  await assert.rejects(client.request('setValue', { ...identity, args: [96, 'dialog'] }), error => {
    assert.doesNotMatch(formatMacDriverError(error), /d21=|focusedWindow=/);
    return true;
  });
});

test('GTF15m carries bounded window facts through the formatted IPC error', async t => {
  const facts = { axerr: -25212, main: 'bound', 'editor-window': 'self', 'editor-top': 'absent', front: 'no',
    'win-focused': 'false', 'win-main': 'null' };
  const detail = 'axerr=-25212 main=bound editor-window=self editor-top=absent front=no win-focused=false win-main=null';
  const scope = { dialogWindow: 'AXTextField/none/modal-missing/untitled', d21: 'focused-window', focusedWindow: 'unreadable' };
  for (const [metadata, rowFill, expected] of [
    [{ ...scope, rowWindowFacts: { ...facts, title: 'PRIVATE title' } }, true, facts],
    [{ ...scope, rowWindowFacts: { ...facts, axerr: 12345 } }, true, undefined],
    [{ ...scope, rowWindowFacts: { ...facts, main: ['bound'] } }, true, undefined],
    [{ ...scope, rowWindowFacts: { ...facts, 'editor-top': 'PRIVATE title' } }, true, undefined],
    [{ ...scope, rowWindowFacts: { ...facts, front: false } }, true, undefined],
    [{ ...scope, d21: 'sheet', rowWindowFacts: facts }, true, undefined],
    [{ ...scope, rowWindowFacts: facts }, undefined, undefined],
  ]) {
    const { client } = fixture(t, ['setValue'], metadata);
    await assert.rejects(client.request('setValue', { ...identity, args: [96, 'dialog'], rowFill }), error => {
      assert.deepEqual(error.rowWindowFacts, expected);
      const message = formatMacDriverError(error);
      assert.doesNotMatch(message, /PRIVATE/);
      assert.equal(message.includes(` ${detail};`), Boolean(expected));
      assert.deepEqual(normalizeMacDriverError({ code: error.code, message }).rowWindowFacts, expected);
      return true;
    });
  }
});

for (const [method, args] of [
  ['setValue', [2, 'value']], ['setValue', [{ id: 'field' }, 4.5]], ['setValue', [{ label: 'Check' }, true]],
  ['selectText', [2, 'value', { prefix: 'before', suffix: 'after', selectionType: 'cursor_after' }]],
  ['performSecondaryAction', [2, 'Show menu']], ['paste', ['text']], ['paste', ['html', { format: 'html' }]],
]) test(`${method} keeps binding and arguments separate from transport options`, async t => {
  const { client, requests } = fixture(t);
  const result = await client[method](identity, args, { timeoutMs: 500, read: 'full', context: { call: 'semantic' } });
  assert.deepEqual(requests.at(-1).params, { ...identity, args, read: 'full' });
  assert.deepEqual(requests.at(-1).context, { call: 'semantic' }); assert.equal(result.clipboardRestored, true);
});

for (const [method, args] of [
  ['setValue', [true, 'v']], ['setValue', [2, null]], ['setValue', [2, {}]], ['setValue', [2, Infinity]],
  ['setValue', [[1, 2], 'v']], ['setValue', [{ id: 'x', label: 'x' }, 'v']],
  ['selectText', [2, '']], ['selectText', [2, 'x', { selectionType: 'all' }]], ['selectText', [2, 'x', { prefix: 1 }]],
  ['selectText', [2, 'x', { unknown: true }]], ['performSecondaryAction', [2, '']],
  ['paste', ['text', { format: 'other' }]], ['paste', ['text', { preserve: false }]], ['paste', [null]],
]) test(`${method} rejects malformed ${JSON.stringify(args)} before helper preparation`, async t => {
  const { client, requests } = fixture(t);
  await assert.rejects(client[method](identity, args), { code: 'INVALID_PARAMS' }); assert.equal(requests.length, 0);
});

test('raw semantic requests use the same validation and cannot supply clipboard authority', async t => {
  const { client, requests } = fixture(t);
  await assert.rejects(client.request('paste', { ...identity, args: ['v'], clipboard: { preserve: false } }), { code: 'INVALID_PARAMS' });
  await assert.rejects(client.request('setValue', { ...identity, args: [2, {}] }), { code: 'INVALID_PARAMS' });
  assert.equal(requests.length, 0);
});

test('GFL1 the driver transport carries the fill readback request only for a bound text write', async t => {
  const { client, requests } = fixture(t);
  for (const [method, args, fillReadback] of [
    ['selectText', [2, 'v'], true],
    ['setValue', [{ label: 'Field' }, 'v'], true],
    ['setValue', [2, 1], true],
    ['setValue', [2, 'v'], 'true'],
  ]) await assert.rejects(client.request(method, { ...identity, args, fillReadback }), { code: 'INVALID_PARAMS' });
  assert.equal(requests.length, 0);
  const params = { ...identity, args: [2, 'v'], fillReadback: true };
  await client.request('setValue', params);
  assert.deepEqual(requests.at(-1).params, params);
});

test('semantic calls remain unavailable until the helper explicitly advertises them', async t => {
  const { client, requests } = fixture(t, []);
  await assert.rejects(client.paste(identity, ['text']), { code: 'DRIVER_VERSION_MISMATCH' });
  assert.deepEqual(requests.map(r => r.method), ['ping']);
});

test('ambiguous selection keeps numeric count in the error and never retries', async t => {
  const { client, requests } = fixture(t);
  await assert.rejects(client.selectText(identity, [2, 'ambiguous']), e => {
    assert.equal(e.code, 'AMBIGUOUS_ELEMENT'); assert.equal(e.delivery, 'not-sent'); assert.equal(e.matchCount, 2);
    assert.equal(normalizeMacDriverError(e).matchCount, 2); assert.match(formatMacDriverError(e), /matches=2/);
    return true;
  });
  assert.equal(requests.filter(r => r.method === 'selectText').length, 1);
});

for (const matchCount of [-1, 1, 1.5, null, '2', true, 1_048_577]) test(`invalid match count ${JSON.stringify(matchCount)} retires before replay`, async t => {
  const { client, requests } = fixture(t, ['selectText'], { matchCount });
  await assert.rejects(client.selectText(identity, [2, 'ambiguous']), { code: 'DRIVER_PROTOCOL', unhealthy: true });
  assert.equal(requests.filter(r => r.method === 'selectText').length, 1);
  assert.equal(Object.hasOwn(normalizeMacDriverError({ code: 'AMBIGUOUS_ELEMENT', matchCount }), 'matchCount'), false);
});

test('only a typed pre-input paste contention selects DRIVER_BUSY regardless of provider wording', async t => {
  async function contentionReply(native, { method = 'paste' } = {}) {
    const { client, requests } = fixture(t, [method], native.error);
    const args = method === 'setValue' ? [2, 'busy'] : ['busy'];
    try { return { ok: true, result: await client.request(method, { ...identity, args }) }; }
    catch (error) { return { ok: false, error: { ...error, ...normalizeMacDriverError(error, { action: true }) } }; }
    finally {
      assert.equal(requests.filter(row => row.method === method).length, 1);
      await client.close();
    }
  }
  const error = { code: 'AX_UNAVAILABLE', message: 'diagnostic', unhealthy: false, next: 'retry-safe',
    delivery: 'not-sent', retry: 'safe', pasteRefusal: 'busy' };
  for (const message of ['DRIVER_BUSY', 'untrusted provider text', '', 'DRIVER_BUSY\ninjected']) {
    const reply = await contentionReply({ ok: false, error: { ...error, message } }, { method: 'paste' });
    assert.equal(reply.error.code, 'DRIVER_BUSY');
    assert.equal(reply.error.message, 'The driver request queue is full.');
    assert.equal(reply.error.delivery, 'not-sent'); assert.equal(reply.error.retry, 'safe');
    assert.equal(reply.error.next, 'retry-safe'); assert.equal(reply.error.unhealthy, false);
  }
  const forged = await contentionReply({ ok: false, error: { ...error, pasteRefusal: undefined,
    message: 'DRIVER_BUSY' } }, { method: 'paste' });
  assert.equal(forged.error.code, 'AX_UNAVAILABLE');
  assert.equal(forged.error.message, 'The app did not provide a usable accessibility response.');
  assert.equal(forged.error.retry, 'safe'); assert.equal(forged.error.next, 'retry-safe');
  for (const patch of [
    { pasteRefusal: null }, { pasteRefusal: false }, { pasteRefusal: true }, { pasteRefusal: 1 },
    { pasteRefusal: ['busy'] }, { pasteRefusal: {} }, { pasteRefusal: '' },
    { pasteRefusal: 'unknown' }, { pasteRefusal: 'busy\ninjected' },
    { code: 'INVALID_PARAMS' }, { delivery: undefined }, { retry: undefined }, { delivery: undefined, retry: undefined },
    { unhealthy: undefined }, { unhealthy: 0 }, { message: undefined },
  ]) {
    const reply = await contentionReply({ ok: false, error: { ...error, ...patch } }, { method: 'paste' });
    assert.equal(reply.error.code, 'DRIVER_PROTOCOL', JSON.stringify(patch));
    assert.equal(reply.error.unhealthy, true); assert.equal(reply.error.retry, 'read-first');
    assert.equal(Object.hasOwn(reply.error, 'pasteRefusal'), false);
  }
  // strip2 F8 (D157): any well-formed code (its own next) and delivery/retry pair crosses. The busy selection keeps the
  // helper's own delivery and retry, so a sent paste still reads first.
  for (const patch of [
    { code: 'ACTION_UNSUPPORTED', next: 'none' },
    { delivery: 'unknown', retry: 'read-first' }, { delivery: 'sent-unverified', retry: 'read-first' },
    { delivery: 'sent-verified', retry: 'read-first' }, { retry: 'read-first' }, { unhealthy: true },
  ]) {
    const sent = { ...error, ...patch };
    const reply = await contentionReply({ ok: false, error: sent }, { method: 'paste' });
    assert.equal(reply.error.code, 'DRIVER_BUSY', JSON.stringify(patch));
    assert.equal(reply.error.delivery, sent.delivery, JSON.stringify(patch));
    assert.equal(reply.error.retry, sent.retry, JSON.stringify(patch));
    assert.equal(Object.hasOwn(reply.error, 'pasteRefusal'), false);
  }
  // F8 also dropped the paste-only method condition: the typed busy refusal crosses from any method, not-sent and safe.
  for (const method of ['click', 'setValue', 'getState']) {
    const reply = await contentionReply({ ok: false, error }, { method });
    assert.equal(reply.error.code, 'DRIVER_BUSY', method);
    assert.equal(reply.error.delivery, 'not-sent', method); assert.equal(reply.error.retry, 'safe', method);
    assert.equal(Object.hasOwn(reply.error, 'pasteRefusal'), false);
  }
  const changed = await contentionReply({ ok: false, error: { ...error, clipboardChanged: true } });
  assert.equal(changed.error.code, 'CLIPBOARD_CHANGED');
  assert.equal(changed.error.retry, 'read-first'); assert.equal(changed.error.next, 'stop-tell-user');
  assert.equal(Object.hasOwn(changed.error, 'pasteRefusal'), false);
});

test('clipboard reservation contention is a busy refusal with safe retry and no replay', async t => {
  const { client, requests } = fixture(t, ['paste'], {});
  await assert.rejects(client.paste(identity, ['busy']), error => {
    assert.equal(error.code, 'DRIVER_BUSY'); assert.equal(error.delivery, 'not-sent'); assert.equal(error.retry, 'safe');
    assert.equal(error.message, 'DRIVER_BUSY');
    assert.equal(normalizeMacDriverError(error).next, 'retry-safe');
    assert.equal(formatMacDriverError(error), 'sleight: DRIVER_BUSY: The driver request queue is full. delivery=not-sent; retry=safe; next=retry-safe: Correct the request if needed, then retry only the operation that was not sent.');
    return true;
  });
  assert.equal(requests.filter(row => row.method === 'paste').length, 1);
});

test('a delivered semantic action carries the existing unconfirmed note when its target vanishes', async t => {
  const { client } = fixture(t);
  const result = await client.setValue(identity, [2, 'unverified']);
  assert.equal(result.delivery, 'sent-unverified');
  assert.equal(result.note, 'Input was attempted, but its effect could not be confirmed.');
});

test('an unavailable full observation keeps delivered input and attaches the existing note without replay', async t => {
  const { client, requests } = fixture(t, ['click'], {}, { delivery: 'sent-unverified', observation: 'unavailable', observationError: 'WINDOW_NOT_FOUND' });
  const result = await client.click(identity, [2], { read: 'full' });
  assert.equal(result.delivery, 'sent-unverified'); assert.equal(result.observation, 'unavailable');
  assert.equal(result.note, 'Input was attempted, but its effect could not be confirmed.');
  assert.equal(requests.filter(row => row.method === 'click').length, 1);
});

test('an oversized setValue readback retains its cap metadata and the existing unconfirmed note', async t => {
  const { client } = fixture(t, ['setValue'], {}, { delivery: 'sent-unverified', valueVerified: false, valueReadback: 'over-limit', valueReadbackLimit: 1_048_576 });
  const result = await client.setValue(identity, [2, 'value']);
  assert.equal(result.valueReadback, 'over-limit'); assert.equal(result.valueReadbackLimit, 1_048_576);
  assert.equal(result.valueVerified, false); assert.equal(result.note, 'Input was attempted, but its effect could not be confirmed.');
});

test('a name with a changed field value and an unchanged backing name reports an uncommitted write', async t => {
  const { client, requests } = fixture(t, ['setValue'], {}, { delivery: 'sent-unverified', valueVerified: false, valueReadback: 'uncommitted' });
  const result = await client.setValue(identity, [2, 'new.txt']);
  assert.equal(result.delivery, 'sent-unverified');
  const uncommitted = 'The field value was written. The app has yet to commit the name.';
  assert.equal(result.note, uncommitted + ' Rename its list row with app.fill(<row>, "<name>").');
  assert.ok(Buffer.byteLength(result.note) <= 120);
  const rowFill = await client.setValue({ ...identity, rowFill: true }, [2, 'new.txt']);
  assert.equal(rowFill.note, uncommitted);
  assert.equal(requests.filter(row => row.method === 'setValue').length, 2);
});

test('strict unverified delivery preserves its note and untouched clipboard evidence', async t => {
  const { client, requests } = fixture(t, ['paste'], {}, { delivery: 'sent-unverified', clipboard: 'untouched' });
  const result = await client.paste(identity, ['v']);
  assert.equal(result.clipboard, 'untouched'); assert.equal(result.retry, 'read-first');
  assert.equal(result.note, 'Input was attempted, but its effect could not be confirmed.');
  assert.equal(requests.filter(row => row.method === 'paste').length, 1);
});

test('typed control refusal crosses the client once and selects a fixed recovery reason', async t => {
  const { client, requests } = fixture(t, ['paste'], {});
  await assert.rejects(client.paste(identity, ['controls']), error => {
    assert.equal(error.code, 'ACTION_UNSUPPORTED'); assert.equal(error.textInput, 'unsupported-controls');
    assert.equal(error.delivery, 'not-sent'); assert.equal(error.clipboard, 'untouched');
    assert.match(formatMacDriverError(error), /Line breaks and tabs require/);
    assert.doesNotMatch(formatMacDriverError(error), /ignored provider text/);
    return true;
  });
  assert.equal(requests.filter(row => row.method === 'paste').length, 1);
});

test('invalid control refusal metadata retires the helper: {"textInput":"unknown"}', async t => {
  const { client } = fixture(t, ['paste'], { textInput: 'unknown' });
  await assert.rejects(client.paste(identity, ['controls']), { code: 'DRIVER_PROTOCOL', unhealthy: true });
});

// strip2 F8 (D157): a well-formed delivery and retry pair crosses with the refusal, and the reader keeps it.
test('a control refusal with a well-formed unknown delivery keeps read-first', async t => {
  const { client } = fixture(t, ['paste'], { delivery: 'unknown', retry: 'read-first' });
  await assert.rejects(client.paste(identity, ['controls']),
    { code: 'ACTION_UNSUPPORTED', delivery: 'unknown', retry: 'read-first' });
});

test('semantic UTF-8 over-limit text refuses before helper preparation', async t => {
  const { client, requests } = fixture(t);
  for (const [method, args] of [['paste', ['é'.repeat(524289)]], ['selectText', [2, 'é'.repeat(524289)]]])
    await assert.rejects(client[method](identity, args), { code: 'INVALID_PARAMS' });
  assert.equal(requests.length, 0);
});

test('UC2F partial text errors preserve verified counts, focus and IME disposition', async t => {
  const metadata = { charactersDelivered: 5, charactersPosted: 10, focusChanged: true, focusRestored: false,
    compositionBypassed: true, textBeliefFallback: false };
  const { client } = fixture(t, ['typeText'], metadata);
  await assert.rejects(client.request('typeText', { ...identity, args: ['partial typing'] }), error => {
    for (const [key, value] of Object.entries(metadata)) assert.equal(error[key], value, key);
    for (const [key, value] of Object.entries(metadata)) assert.equal(normalizeMacDriverError(error)[key], value, key);
    for (const [key, value] of Object.entries(metadata)) assert.ok(formatMacDriverError(error).includes(`${key}=${value};`), key);
    return true;
  });
});
for (const metadata of [{ charactersPosted: -1 }, { charactersPosted: 1.5 }, { compositionBypassed: 'yes' },
  { textBeliefFallback: 1 }, { focusChanged: 'yes' }, { focusRestored: 0 }]) {
  test(`UC2F malformed text disposition refuses ${JSON.stringify(metadata)}`, async t => {
    const { client } = fixture(t, ['typeText'], metadata);
    await assert.rejects(client.request('typeText', { ...identity, args: ['partial typing'] }), { code: 'DRIVER_PROTOCOL' });
  });
}
