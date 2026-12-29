import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { PassThrough, Writable } from 'node:stream';
import { registerHooks } from 'node:module';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

if (process.env.GLS2D_DRIVER_MUTANT) {
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/driver-client.mjs', import.meta.url).href) return loaded;
    const [before, after] = process.env.GLS2D_DRIVER_MUTANT === 'allowlist'
      ? ["['reuseIfUnchanged', 'menuRequests']", "['reuseIfUnchanged']"]
      : ["if (Object.hasOwn(params, 'menuRequests') &&", 'if (false &&'];
    assert.ok(String(loaded.source).includes(before));
    return { ...loaded, source: String(loaded.source).replace(before, after) };
  } });
  process.on('exit', () => hook.deregister());
}

if (process.env.GGATE_LINEAGE_MUTANT === 'drop-lineage') {
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/driver-client.mjs', import.meta.url).href) return loaded;
    const before = 'const readLineages = inputLineage || keyboardLineage || coordinateLineage ?\n' +
      '      { input: inputLineage, keyboard: keyboardLineage, coordinate: coordinateLineage } : undefined;';
    const source = String(loaded.source);
    assert.equal(source.split(before).length, 2);
    return { ...loaded, source: source.replace(before, 'const readLineages = undefined;') };
  } });
  process.on('exit', () => hook.deregister());
}

if (process.env.GGATE_LINEAGE_MUTANT === 'leak-checkpoint-lineage') {
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/driver-client.mjs', import.meta.url).href) return loaded;
    const anchor = '  delete read.inputLineage;';
    const source = String(loaded.source);
    assert.equal(source.split(anchor).length, 2, 'one checkpoint lineage mutation anchor');
    return { ...loaded, source: source.replace(anchor, '  if (delivered) delete read.inputLineage;') };
  } });
  process.on('exit', () => hook.deregister());
}

if (process.env.GGATE_CAPTURE_LINEAGE_BASE === '1' || process.env.GGATE_CAPTURE_LINEAGE_MUTANT) {
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/driver-client.mjs', import.meta.url).href) return loaded;
    if (process.env.GGATE_CAPTURE_LINEAGE_BASE === '1') {
      const source = execFileSync('/usr/bin/git', ['show', '94a94ec12dcde2f741524c5eabc8633882a34d23:plugins/sleight/lib/driver-client.mjs'],
        { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8' });
      return { ...loaded, source };
    }
    const anchors = {
      'reuse-native-capture-id': ['      value.result.coordinateReadId = publicRead;', '      value.result.coordinateReadId = nativeRead;'],
      'borrow-numbered-lineage': ['const coordinateLineage = g.coordinateLineages?.get(params?.coordinateReadId);',
        'const coordinateLineage = g.readLineages?.get(params?.coordinateReadId) ?? g.coordinateLineages?.get(params?.coordinateReadId);'],
      'send-capture-without-lineage': ['const coordinateLineage = g.coordinateLineages?.get(params?.coordinateReadId);', 'const coordinateLineage = undefined;'],
    };
    const [before, after] = anchors[process.env.GGATE_CAPTURE_LINEAGE_MUTANT];
    const source = String(loaded.source);
    assert.equal(source.split(before).length, 2, 'one capture lineage mutation anchor');
    return { ...loaded, source: source.replace(before, after) };
  } });
  process.on('exit', () => hook.deregister());
}

if (process.env.GGATE_D25_MUTANT === 'reject-history-retry') {
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/driver-client.mjs', import.meta.url).href) return loaded;
    const before = '!retypeReadFirst && !personReadFirst && error.retry !==';
    const source = String(loaded.source);
    assert.equal(source.split(before).length, 2);
    return { ...loaded, source: source.replace(before, '!retypeReadFirst && error.retry !==') };
  } });
  process.on('exit', () => hook.deregister());
}

if (process.env.GGATE_D25_MUTANT === 'only-typing-latches') {
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/repl/client.mjs', import.meta.url).href) return loaded;
    const anchor = 'verbContext.selectOption !== undefined || action && error.personTookOver === true';
    const source = String(loaded.source);
    assert.equal(source.split(anchor).length, 2, 'one D25 cell latch mutation anchor');
    return { ...loaded, source: source.replace(anchor,
      'verbContext.selectOption !== undefined || message.method === "typeText" && error.personTookOver === true') };
  } });
  process.on('exit', () => hook.deregister());
}

if (process.env.GGATE_D25_MUTANT === 'forget-person-on-stop') {
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/repl/client.mjs', import.meta.url).href) return loaded;
    const anchor = "error.code === 'USER_STOPPED' && action && error.personTookOver === true";
    const source = String(loaded.source);
    assert.equal(source.split(anchor).length, 2, 'one published Stop latch mutation anchor');
    return { ...loaded, source: source.replace(anchor, 'false') };
  } });
  process.on('exit', () => hook.deregister());
}

if (['drop-launch-read-fence', 'drop-pending-launch-evidence'].includes(process.env.GGATE_D105_MUTANT)) {
  const pending = process.env.GGATE_D105_MUTANT === 'drop-pending-launch-evidence';
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    const file = pending ? 'repl/target-steps.mjs' : 'mac-safety.mjs';
    if (url !== new URL(`../plugins/sleight/lib/${file}`, import.meta.url).href) return loaded;
    const anchor = pending ? 'launchRestore: launchRestore === true || receipt.launchRestorePending === true' :
      'if (error[nativeInputRestrictions]?.launchRestore === true) knownReadRequired.add(key);\n              else ';
    const source = String(loaded.source);
    assert.equal(source.split(anchor).length, 2, 'one D105 read-fence mutation anchor');
    return { ...loaded, source: source.replace(anchor, pending ? 'launchRestore: restoreStep && launchRestore === true' : '') };
  } });
  process.on('exit', () => hook.deregister());
}

if (process.env.GGATE_D105_BASE === '1') {
  const files = new Map(['driver-client.mjs', 'mac-safety.mjs', 'repl/target-steps.mjs'].map(name => [
    new URL(`../plugins/sleight/lib/${name}`, import.meta.url).href,
    execFileSync('/usr/bin/git', ['show', `be4149586f7cd1fd4eb273bb6d5fdb4eb4755058:plugins/sleight/lib/${name}`], { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8' }),
  ]));
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    return files.has(url) ? { ...loaded, source: files.get(url) } : loaded;
  } });
  process.on('exit', () => hook.deregister());
}

if (process.env.GGATE_D26_MUTANT === 'reject-target-drift') {
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/driver-client.mjs', import.meta.url).href) return loaded;
    const anchor = '!targetDriftReadFirst && !retypeReadFirst';
    const source = String(loaded.source);
    assert.equal(source.split(anchor).length, 2, 'one D26 mutation anchor');
    return { ...loaded, source: source.replace(anchor, '!retypeReadFirst') };
  } });
  process.on('exit', () => hook.deregister());
}

if (['1', 'restrictions'].includes(process.env.GGATE_D26_BASE)) {
  const pin = process.env.GGATE_D26_BASE === '1' ? '90f2bf753' : '83797f876';
  const files = ['driver-client.mjs'];
  if (process.env.GGATE_D26_BASE === 'restrictions') files.push('repl/target-steps.mjs', 'mac-safety.mjs', 'repl/client.mjs');
  const originals = new Map(files.map(file => [new URL(`../plugins/sleight/lib/${file}`, import.meta.url).href,
    execFileSync('/usr/bin/git', ['show', `${pin}:plugins/sleight/lib/${file}`], { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8' })]));
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    return originals.has(url) ? { ...loaded, source: originals.get(url) } : loaded;
  } });
  process.on('exit', () => hook.deregister());
}

const d26Mutants = {
  'conflicting-native-step': ['  if (!driftSteps.has(step) || personTookOver !== false ||\n' +
    '      targetStep !== undefined && targetStep !== step || printed.some(value => value !== step)) return null;\n', ''],
  'posted-not-sent': ["const countsContradictDelivery = delivery === 'not-sent' && counts.some(count => count !== 0);",
    'const countsContradictDelivery = false;'],
  'partial-counters': ['  const invalidCounts = counts.some(value => !Number.isSafeInteger(value) || value < 0 ||\n' +
    "    method === 'typeText' && (!Number.isSafeInteger(requested) || value > requested)) ||\n" +
    '    charactersPosted !== undefined && charactersDelivered !== undefined && charactersDelivered > charactersPosted;',
    '  const invalidCounts = false;'],
  'discard-malformed-partial': ["const completeAX = textDrift === null && method === 'typeText' &&",
    "const completeAX = textDrift !== null && method === 'typeText' &&"],
  'discard-malformed-person': ['const person = !successful && receipt.personTookOver === true;',
    'const person = textDrift !== null && !successful && receipt.personTookOver === true;'],
  'discard-malformed-clipboard': ['const clipboard = receipt.clipboardChanged === true;',
    'const clipboard = textDrift !== null && receipt.clipboardChanged === true;'],
};
if (Object.hasOwn(d26Mutants, process.env.GGATE_D26_MUTANT)) {
  const [anchor, replacement] = d26Mutants[process.env.GGATE_D26_MUTANT];
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/repl/target-steps.mjs', import.meta.url).href) return loaded;
    const source = String(loaded.source);
    assert.equal(source.split(anchor).length, 2, 'one canonical D26 mutation anchor');
    return { ...loaded, source: source.replace(anchor, replacement) };
  } });
  process.on('exit', () => hook.deregister());
}

if (process.env.GGATE_D26_MUTANT === 'drop-canonical-record') {
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/driver-client.mjs', import.meta.url).href) return loaded;
    const anchor = '      if (textDrift) Object.defineProperty(error, nativeTextDrift, { value: textDrift });';
    const source = String(loaded.source);
    assert.equal(source.split(anchor).length, 2, 'one D26 projection mutation anchor');
    return { ...loaded, source: source.replace(anchor, '') };
  } });
  process.on('exit', () => hook.deregister());
}

if (process.env.GGATE_D26_MUTANT === 'drop-guard-record') {
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== new URL('../plugins/sleight/lib/driver-client.mjs', import.meta.url).href) return loaded;
    const anchor = '        Object.defineProperty(guardError, nativeTextDrift, { value: textDrift });';
    const source = String(loaded.source);
    assert.equal(source.split(anchor).length, 2, 'one D26 guard merge anchor');
    return { ...loaded, source: source.replace(anchor, '') };
  } });
  process.on('exit', () => hook.deregister());
}

const { nativeInputRestrictions, nativeTextDrift } = await import('../plugins/sleight/lib/repl/target-steps.mjs');

test('the driver returns bounded key-send receipts only for a tagged Cmd+L', async t => {
  const phases = [[1, 1, 0], [2, 2, 500148]];
  const failure = { code: 'TARGET_CHANGED', message: 'TARGET_CHANGED', unhealthy: false,
    next: DRIVER_CODES.TARGET_CHANGED.next, delivery: 'sent-unverified', retry: 'read-first', keySendPhases: phases };
  const binding = { windowId: '7', processStart: '1.2', readId: 1, args: ['super+l'] };
  const tagged = await fixture(t, 'darwin', {}, failure, undefined, { macClient: true });
  await assert.rejects(tagged.client.request('pressKey',
    { ...binding, openLocation: 'd0f3b914-63a4-4956-9686-589d812fe9fb' }),
  { code: 'TARGET_CHANGED', keySendPhases: phases });
  const ordinary = await fixture(t, 'darwin', {}, failure, undefined, { macClient: true });
  await assert.rejects(ordinary.client.request('pressKey', binding), { code: 'DRIVER_PROTOCOL' });
});

// gopen5 r4: a refusal on the tagged open chord keeps the native site and gate line; any other key refusal drops them.
test('a tagged open chord refusal carries its native site and gate line', async t => {
  const failure = { code: 'TARGET_CHANGED', message: 'TARGET_CHANGED', unhealthy: false, next: DRIVER_CODES.TARGET_CHANGED.next,
    delivery: 'sent-unverified', retry: 'read-first', refusalSite: 500001, gateLine: 4210 };
  const binding = { windowId: '7', processStart: '1.2', readId: 1, args: ['super+t'] };
  const tagged = await fixture(t, 'darwin', {}, failure, undefined, { macClient: true });
  const refusal = await tagged.client.request('pressKey', { ...binding, openLocation: 'd0f3b914-63a4-4956-9686-589d812fe9fb' })
    .then(() => assert.fail('refused'), error => error);
  assert.equal(refusal.refusalSite, 500001);
  assert.equal(refusal.gateLine, 4210);
  const ordinary = await fixture(t, 'darwin', {}, failure, undefined, { macClient: true });
  const plain = await ordinary.client.request('pressKey', binding).then(() => assert.fail('refused'), error => error);
  assert.equal(plain.code, 'TARGET_CHANGED');
  assert.equal('refusalSite' in plain || 'gateLine' in plain, false);
});

// gopen5 r3 (Astra 2): every value the native Firefox new-tab settle returns is a valid reply, so a foreground change
// after Cmd+T stops the open without retiring the helper that owns the enhanced-UI restore.
test('a tagged Firefox Cmd+T accepts each native new-tab settle value', async t => {
  const binding = { windowId: '7', processStart: '1.2', readId: 1, args: ['super+t'], openLocation: 'd0f3b914-63a4-4956-9686-589d812fe9fb' };
  for (const value of ['ready', 'unproved', 'baseline-unavailable', 'foreground-changed']) {
    const { client } = await fixture(t, 'darwin', { delivery: 'sent-verified', keysDelivered: 1, firefoxOpenTab: value,
      window: { windowId: '7', processStart: '1.2', bundleId: 'org.mozilla.firefox' } }, undefined, undefined, { macClient: true });
    assert.equal((await client.request('pressKey', binding)).firefoxOpenTab, value, value);
  }
  const { client } = await fixture(t, 'darwin', { delivery: 'sent-verified', keysDelivered: 1, firefoxOpenTab: 'other',
    window: { windowId: '7', processStart: '1.2', bundleId: 'org.mozilla.firefox' } }, undefined, undefined, { macClient: true });
  await assert.rejects(client.request('pressKey', binding), { code: 'DRIVER_PROTOCOL' });
});

async function fixture(t, platform, fields = {}, failure, binarySha256,
  { macClient = false, checkpoint, fieldReceiver, selectOptions, additionalMethods = [], ...clientOptions } = {}) {
  const module = await import('../plugins/sleight/lib/driver-client.mjs').catch(error => { if (error.code === 'ERR_MODULE_NOT_FOUND') return {}; throw error; });
  assert.equal(typeof module.createDriverClient, 'function', 'both drivers need the shared client');
  const requests = [], children = [];
  const createClient = macClient ? module.createMacDriverClient : module.createDriverClient;
  const client = createClient({ driverPlatform: platform, platform, ...clientOptions, prepare: async () => ({ status: 'ready',
    build: 'b'.repeat(64), binarySha256, spawn({ nonce }) {
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.stdin = new Writable({ write(bytes, encoding, done) {
        const r = JSON.parse(bytes); requests.push(r); done();
        if (selectOptions && (r.method === 'click' || r.control === 'deny' || r.control === 'allow')) {
          const body = r.method === 'click' ? { checkpoint: 'select-options', labels: selectOptions } :
            { ok: true, result: { delivery: 'not-sent', retry: 'safe' } };
          queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: r.protocol, platform, nonce, id: r.id, ...body }) + '\n'));
          return;
        }
        if (fieldReceiver && (r.method === 'typeText' || r.control === 'deny' || r.control === 'allow')) {
          const body = r.method === 'typeText'
            ? { checkpoint: 'field-receiver', receiver: fieldReceiver }
            : { ok: false, error: failure };
          queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: r.protocol, platform, nonce, id: r.id, ...body }) + '\n'));
          return;
        }
        if (checkpoint && (r.method === 'pressKey' || r.control === 'allow')) {
          const frame = { protocol: r.protocol, platform, nonce, id: r.id };
          const body = r.method === 'pressKey'
            ? { checkpoint: 'person-wait', observation: checkpoint(r) }
            : { ok: true, result: { delivery: 'sent-verified', retry: 'read-first' } };
          queueMicrotask(() => child.stdout.write(JSON.stringify({ ...frame, ...body }) + '\n'));
          return;
        }
        const result = r.method === 'ping' ? { protocol: r.protocol, apiVersion: r.platform === 'darwin' ? 2 : 1, build: 'b'.repeat(64),
          methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'echo', ...additionalMethods] } : {
          ...r.params,
          ...platform === 'darwin' && r.method === 'getAXState' ? {
            text: '0 standard window Fixture', readId: r.id,
            window: { windowId: r.params.windowId ?? '7', processStart: r.params.processStart ?? '1.2' },
          } : {},
          ...(typeof fields === 'function' ? fields(r) : fields),
        };
        queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: r.protocol,
          ...platform === 'darwin' ? { platform } : {}, nonce, id: r.id,
          ...failure && r.method !== 'ping' ? { ok: false, error: failure } : { ok: true, result } }) + '\n'));
      } });
      child.kill = () => { queueMicrotask(() => child.emit('close')); return true; };
      children.push(child); return child;
    } }) });
  t.after(() => client.close());
  return { client, requests, children };
}

test('darwin: the open census preserves a witnessed takeover through the decoder', async t => {
  const basis = { windowId: '7', processStart: '1.2', openEnvelope: { phase: 'publish', verb: 2 } };
  const receipt = { code: 'PERSON_TOOK_OVER', message: 'The person took over.', next: DRIVER_CODES.PERSON_TOOK_OVER.next,
    unhealthy: false, retry: 'read-first', personTookOver: true };
  const options = { macClient: true, additionalMethods: ['appModals'] };
  const final = await fixture(t, 'darwin', {}, { ...receipt, delivery: 'not-sent' }, undefined, options);
  await assert.rejects(final.client.request('appModals', basis, { observationOnly: true }),
    { code: 'PERSON_TOOK_OVER', delivery: 'not-sent', retry: 'read-first', personTookOver: true });
  const pinned = await fixture(t, 'darwin', {}, receipt, undefined, options);
  await assert.rejects(pinned.client.request('appModals', basis, { observationOnly: true }), { code: 'DRIVER_PROTOCOL' });
});

test('darwin: an open checkpoint rechecks prompt authority on the wire acknowledgment', async t => {
  const receipt = { code: 'PERSON_TOOK_OVER', message: 'Input was denied.', next: DRIVER_CODES.PERSON_TOOK_OVER.next,
    unhealthy: false, delivery: 'not-sent', retry: 'safe' };
  const h = await fixture(t, 'darwin', {}, receipt, undefined, { checkpoint: () => undefined });
  let authority = true;
  const openStep = { token: 'c0000000-0000-4000-8000-000000000042', verb: 2, stage: 'submit' };
  await assert.rejects(h.client.request('pressKey', { windowId: '7', processStart: '1.2', readId: 1, args: ['Return'], openStep }, {
    beforeInput() { authority = false; },
    checkActive() { if (!authority) throw Object.assign(Error('Prompt authority changed.'), { code: 'TARGET_CHANGED' }); },
  }), { code: 'TARGET_CHANGED', delivery: 'not-sent' });
  assert.equal(h.requests.at(-1).control, 'deny');
});

test('darwin: native read lineage stays private and follows both bound reads', async t => {
  const helper = '6BE2AFEB-E2D0-4CDF-BD53-1201F923D081';
  const root = 'BDA70540-87B5-4B99-942D-577AC2D4C54A';
  const token = id => `${helper}/${root}/${id}`;
  const h = await fixture(t, 'darwin', frame => frame.method === 'getAXState'
    ? { inputLineage: token(frame.id) } : { delivery: 'not-sent', retry: 'safe' });
  const window = { windowId: '7', processStart: '1.2' };
  const older = await h.client.request('getAXState', window);
  const fresh = await h.client.request('getAXState', window);
  await h.client.request('pressKey', { ...window, readId: fresh.readId, keyboardReadId: older.readId, args: ['Left'] });
  const key = h.requests.at(-1);
  assert.deepEqual(key.readLineages, { input: token(key.params.readId), keyboard: token(key.params.keyboardReadId) });
  assert.equal(Object.hasOwn(fresh, 'inputLineage'), false);
  assert.equal(Object.hasOwn(older, 'inputLineage'), false);
  await h.client.restart();
  await assert.rejects(h.client.request('pressKey', { ...window, readId: fresh.readId, args: ['Left'] }), { code: 'STALE_READ' });
  assert.notEqual(h.requests.at(-1).method, 'pressKey');
});

test('darwin: native lineage cannot assert another read id', async t => {
  const h = await fixture(t, 'darwin', {
    inputLineage: '6BE2AFEB-E2D0-4CDF-BD53-1201F923D081/BDA70540-87B5-4B99-942D-577AC2D4C54A/200',
  });
  await assert.rejects(h.client.request('getAXState', { windowId: '7', processStart: '1.2' }), { code: 'DRIVER_PROTOCOL' });
});

test('darwin: screenshot lineage stays private and follows only the delivered capture', async t => {
  const window = { windowId: '7', processStart: '1.2' };
  const token = id => `6BE2AFEB-E2D0-4CDF-BD53-1201F923D081/BDA70540-87B5-4B99-942D-577AC2D4C54A/${id}`;
  const h = await fixture(t, 'darwin', frame => {
    if (frame.method === 'getScreenshot') return { window, coordinateReadId: frame.id, coordinateLineage: token(frame.id),
      screenshot: { data: 'Zml4dHVyZQ==', mimeType: 'image/png' } };
    if (frame.method === 'getAXState') return { inputLineage: token(frame.id) };
    return { delivery: 'not-sent', retry: 'safe' };
  });
  const older = await h.client.request('getScreenshot', window);
  await h.client.restart();
  const capture = await h.client.request('getScreenshot', window);
  const captureNative = h.requests.at(-1).id;
  const numbered = await h.client.request('getAXState', window);
  const numberedNative = h.requests.at(-1).id;
  assert.ok(capture.coordinateReadId > older.coordinateReadId);
  assert.equal(Object.hasOwn(capture, 'coordinateLineage'), false);
  const click = coordinateReadId => h.client.request('click', { ...window, readId: numbered.readId, coordinateReadId, args: [[1, 2]] });
  await click(capture.coordinateReadId);
  assert.equal(h.requests.at(-1).params.coordinateReadId, captureNative);
  assert.deepEqual(h.requests.at(-1).readLineages, { input: token(numberedNative), coordinate: token(captureNative) });
  for (const [method, args] of [['scroll', [[1, 2], 'down', 1]], ['drag', [[1, 2], 70]], ['drag', [70, [1, 2]]]]) {
    await h.client.request(method, { ...window, readId: numbered.readId, coordinateReadId: capture.coordinateReadId, args });
    assert.equal(h.requests.at(-1).params.coordinateReadId, captureNative);
    assert.deepEqual(h.requests.at(-1).readLineages, { input: token(numberedNative), coordinate: token(captureNative) });
  }
  for (const [method, args] of [['scroll', [70, 'down', 1]], ['drag', [70, 71]]]) {
    const requests = h.requests.length;
    await assert.rejects(h.client.request(method, { ...window, readId: numbered.readId,
      coordinateReadId: capture.coordinateReadId, args }), { code: 'INVALID_PARAMS' });
    assert.equal(h.requests.length, requests);
  }
  await click(numbered.readId);
  assert.deepEqual(h.requests.at(-1).readLineages, { input: token(numberedNative) });
  await assert.rejects(click(older.coordinateReadId), { code: 'STALE_READ' });
  assert.equal(h.requests.at(-1).params.coordinateReadId, numberedNative);
});

for (const checkpointReason of ['person-after-effect', 'own-reveal']) {
  test(`darwin: ${checkpointReason} callback keeps its provisional read private`, async t => {
    const stamp = read => `6BE2AFEB-E2D0-4CDF-BD53-1201F923D081/BDA70540-87B5-4B99-942D-577AC2D4C54A/${read}`;
    const window = { windowId: '7', processStart: '1.2' };
    const checkpoint = frame => ({ window, readId: frame.id + 1, inputLineage: stamp(frame.id + 1),
      text: '0 standard window Fixture', checkpointReason });
    const h = await fixture(t, 'darwin', frame => frame.method === 'getAXState' ? { inputLineage: stamp(frame.id) } : {},
      undefined, undefined, { checkpoint });
    const previous = await h.client.request('getAXState', window);
    await h.client.restart();
    let observed;
    const result = await h.client.request('pressKey', { ...window, args: ['Left'] }, { beforeInput: value => { observed = value; } });
    const key = h.requests.findLast(frame => frame.method === 'pressKey');
    assert.equal(result.delivery, 'sent-verified');
    assert.equal(observed.checkpointReason, checkpointReason);
    assert.equal(Object.hasOwn(observed, 'inputLineage'), false);
    assert.equal(observed.readId, previous.readId + key.id + 1);
  });
}

test('darwin: screenshot-only read retains the capture and withholds numbered lineage', async t => {
  const source = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverInputRegistrar.swift', import.meta.url), 'utf8');
  const branches = [...source.matchAll(/if method == "getScreenshot"\s*\{\s*for key in (\[[^\n]+?\]) \{ result\.removeValue\(forKey: key\) \}/g)];
  assert.equal(branches.length, 1, 'one screenshot result projection');
  let projection = branches[0][1];
  if (process.env.GGATE_LINEAGE_MUTANT === 'screenshot-lineage') {
    const anchor = '"inputLineage", ';
    assert.equal(projection.split(anchor).length, 2, 'one screenshot lineage mutation anchor');
    projection = projection.replace(anchor, '');
  }
  const capture = { data: 'Zml4dHVyZQ==', mimeType: 'image/png' };
  const projected = { screenshot: capture, readId: 7, coordinateReadId: 7, text: '0 standard window Fixture',
    inputLineage: '6BE2AFEB-E2D0-4CDF-BD53-1201F923D081/BDA70540-87B5-4B99-942D-577AC2D4C54A/7' };
  for (const key of JSON.parse(projection)) delete projected[key];
  const h = await fixture(t, 'darwin', projected);
  const result = await h.client.request('getScreenshot', { windowId: '7', processStart: '1.2' });
  assert.deepEqual([result.screenshot, result.coordinateReadId], [capture, 7]);
  assert.equal(Object.hasOwn(result, 'readId') || Object.hasOwn(result, 'inputLineage'), false);
});

const { replWorkerSkip } = await import('./fixtures/repl-requirement.mjs');
function takeoverTest(name, firstCode, exercise) {
  test(name, { skip: replWorkerSkip }, t => exercise(t));
  if (!firstCode) return;
  test(name + ' (parent alone)', { skip: replWorkerSkip }, t => exercise(t, firstCode));
}

function checkWorkerStop(h, method, result) {
  assert.match(result, /Read blocked USER_STOPPED/);
  assert.match(result, /Next USER_STOPPED/);
  const index = h.calls.findIndex(call => call.method === method);
  assert.ok(index >= 0);
  assert.deepEqual(h.calls.slice(index + 1).filter(call => call.method === 'getAXState'), []);
}

for (const [method, operation, witness] of [
  ['typeText', 'typeText("p10")', true], ['pressKey', 'pressKey("Left")', true], ['pressKey', 'pressKey("Left")', false],
]) takeoverTest(`darwin: D25 cell fence for ${method} with ${witness ? 'witnessed person' : 'quiet input'}`,
  witness && 'PERSON_TOOK_OVER', async (t, parentOnly) => {
  const native = witness && await fixture(t, 'darwin', {}, {
    code: 'PERSON_TOOK_OVER', next: DRIVER_CODES.PERSON_TOOK_OVER.next, message: 'PERSON_TOOK_OVER', unhealthy: false,
    personTookOver: true, delivery: 'not-sent', retry: 'read-first',
  });
  const { fixture: runtime, recorded, SURVEY, surveyAct, text } = await import('./fixtures/grf1-runtime.mjs');
  const tree = recorded('surveyShown');
  tree.focus(44, 'text field');
  let denial, clicked = false;
  const h = await runtime(t, { ...SURVEY, parentOnly, treeText: tree.text(), act: async (called, params, current) => {
    if (!witness && called === method) return { delivery: 'sent-verified', read: true };
    if (called === 'click' && (params.args[0] === 70 || params.args[0]?.label === 'The app feels fast: Disagree')) {
      const row = 70;
      assert.match(current.lines[current.at(row)], /The app feels fast: Disagree, Value: 0/);
      const receipt = surveyAct(called, { ...params, args: [row] }, current);
      clicked = receipt.delivery === 'sent-verified' && /Value: 1/.test(current.lines[current.at(row)]);
      return receipt;
    }
    if (called !== method) return surveyAct(called, params, current);
    try { return await native.client.request(called, params); }
    catch (error) { denial = error; throw error; }
  } });
  await h.js('await app.getAXState();');
  const click = 'await app.click({label: "The app feels fast: Disagree"});';
  const reply = await h.js(`try { await app.${operation}; } catch {}\n` +
    'try { await app.getAXState(); console.log("D25 fresh read completed"); } catch (e) { console.log("Read blocked", e.code); }\n' +
    (witness ? `try { ${click} } catch (error) { console.log("Next", error.code); }` : click));
  const result = text(reply);
  if (witness && !parentOnly) checkWorkerStop(h, method, result);
  else assert.match(result, /D25 fresh read completed/);
  assert.deepEqual(h.inputs().map(([called]) => called), witness ? [method] : [method, 'click']);
  if (witness) {
    assert.deepEqual([denial?.code, denial?.delivery, denial?.retry, denial?.personTookOver],
      ['PERSON_TOOK_OVER', 'not-sent', 'read-first', true], result);
    if (parentOnly) assert.match(result, /Next PERSON_TOOK_OVER/);
  } else {
    assert.equal(reply.isError, false, result);
    assert.equal(clicked, true, 'the quiet click changed the radio value');
  }
});

takeoverTest('darwin: published Stop keeps witnessed person takeover in the cell', 'USER_STOPPED', async (t, parentOnly) => {
  const native = await fixture(t, 'darwin', {}, {
    code: 'USER_STOPPED', next: DRIVER_CODES.USER_STOPPED.next, message: 'USER_STOPPED', unhealthy: false,
    personTookOver: true, delivery: 'sent-unverified', retry: 'read-first', stopRelease: 'posted',
  });
  const { fixture: runtime, recorded, SURVEY, surveyAct, text } = await import('./fixtures/grf1-runtime.mjs');
  const tree = recorded('surveyShown');
  tree.focus(44, 'text field');
  const h = await runtime(t, { ...SURVEY, parentOnly, treeText: tree.text(), act: (method, params, current) => {
    if (method === 'pressKey') return native.client.request(method, params);
    assert.equal(params.args[0]?.label, 'The app feels fast: Disagree');
    return surveyAct(method, { ...params, args: [70] }, current);
  } });
  await h.js('await app.getAXState();');
  const out = text(await h.js('try { await app.pressKey("Left"); } catch (error) { console.log("First", error.code); }\n' +
    'try { await app.getAXState(); console.log("Read completed"); } catch (e) { console.log("Read blocked", e.code); }\n' +
    'try { await app.click({label: "The app feels fast: Disagree"}); } catch (error) { console.log("Next", error.code); }'));
  assert.deepEqual(h.inputs().map(([method]) => method), ['pressKey']);
  if (parentOnly) {
    assert.match(out, /Read completed/);
    assert.match(out, /Next PERSON_TOOK_OVER/);
  } else {
    assert.match(out, /First USER_STOPPED/);
    checkWorkerStop(h, 'pressKey', out);
  }
});

for (const [method, step, personTookOver, accepted] of [
  ['typeText', 'text-receiver', false, true], ['typeText', 'text-value', false, true], ['typeText', 'text-selection', false, true],
  // strip2 F8: a well-formed step on another method or an unknown text step is accepted as sent.
  ['pressKey', 'text-receiver', false, true], ['typeText', 'text-unknown', false, true], ['typeText', 'text-receiver', true, false],
]) test(`darwin: D26 ${method} ${step}, person=${personTookOver}`, async t => {
  const h = await fixture(t, 'darwin', {}, {
    code: 'TARGET_CHANGED', next: DRIVER_CODES.TARGET_CHANGED.next, message: `TARGET_CHANGED step=${step}`, unhealthy: false,
    personTookOver, step, delivery: 'not-sent', retry: 'read-first',
  });
  await assert.rejects(h.client.request(method, { windowId: '7', processStart: '1.2', args: [method === 'typeText' ? 'p10' : 'Left'] }),
    accepted ? { code: 'TARGET_CHANGED', delivery: 'not-sent', retry: 'read-first', personTookOver: false } : { code: 'DRIVER_PROTOCOL' });
});

const d26 = { code: 'TARGET_CHANGED', next: DRIVER_CODES.TARGET_CHANGED.next, unhealthy: false,
  message: 'TARGET_CHANGED step=text-value', step: 'text-value', personTookOver: false, delivery: 'not-sent', retry: 'read-first' };

// Protection 3 (D157, strip4): every native landing goes to the caller's payment policy (beforeInput's third argument)
// before any key. Its refusal is the call's error, so mac-safety can ask on the payment card and send the select again.
test('darwin: select-options hands every native landing to the caller before permitting a key', async t => {
  const params = { windowId: '7', processStart: '1.2', args: [70], selectOption: 'Denmark', selectSequence: true };
  const policy = seen => async (_observation, _receiver, labels) => {
    seen.push(labels);
    if (labels?.includes('Pay now')) throw Object.assign(Error('PAYMENT_REQUIRED'), { code: 'PAYMENT_REQUIRED', selectOption: 'Pay now' });
  };
  for (const [labels, control] of [
    [['Denmark', 'Canada'], 'allow'],
    [['Denmark', 'Pay now'], 'deny'],
    [[], undefined],
  ]) {
    const helper = await fixture(t, 'darwin', {}, undefined, undefined, { selectOptions: labels });
    const seen = [], request = helper.client.request('click', params, { beforeInput: policy(seen) });
    if (control === 'allow') await request;
    else if (control === 'deny') await assert.rejects(request, { code: 'PAYMENT_REQUIRED', selectOption: 'Pay now', delivery: 'not-sent' });
    else await assert.rejects(request, { code: 'DRIVER_PROTOCOL' });
    assert.equal(helper.requests.find(row => row.control === 'deny' || row.control === 'allow')?.control, control);
    assert.deepEqual(seen, control ? [labels] : []);
  }
  const adjacent = await fixture(t, 'darwin', {}, undefined, undefined, { selectOptions: ['Canada', 'Denmark'] });
  await adjacent.client.request('click', { windowId: '7', processStart: '1.2', args: [70], selectOption: 'Denmark' },
    { beforeInput: policy([]) });
  assert.ok(adjacent.requests.some(row => row.control === 'allow'), 'an adjacent select uses the same parent check');
  const bare = await fixture(t, 'darwin', {}, undefined, undefined, { selectOptions: ['Denmark', 'Canada'] });
  await assert.rejects(bare.client.request('click', params), { code: 'PERSON_TOOK_OVER' });
  assert.equal(bare.requests.find(row => row.control)?.control, 'deny', 'a call without a caller policy sends no arrows');
  const helper = await fixture(t, 'darwin', {}, undefined, undefined, { selectOptions: ['Denmark'] });
  await assert.rejects(helper.client.request('click', { windowId: '7', processStart: '1.2', args: [70] }),
    { code: 'DRIVER_PROTOCOL' });
});

test('darwin: a field change is allowed and native delivery survives', { skip: replWorkerSkip }, async t => {
  const native = await fixture(t, 'darwin', {}, { ...d26, message: 'TARGET_CHANGED', charactersPosted: 0, charactersDelivered: 0 },
    undefined, { fieldReceiver: { kind: 'other', sameReceiver: false } });
  const { fixture: runtime, recorded, SURVEY, surveyAct, text } = await import('./fixtures/grf1-runtime.mjs');
  const tree = recorded('surveyShown');
  tree.focus(44, 'text field');
  let receipt;
  const h = await runtime(t, { ...SURVEY, treeText: tree.text(), act: async (method, params, current, beforeInput) => {
    if (method === 'typeText') {
      assert.equal(typeof beforeInput, 'function');
      try { return await native.client.request(method, { ...params, checkFieldReceiver: true }, { beforeInput }); }
      catch (error) { receipt = error; throw error; }
    }
    return surveyAct(method, { ...params, args: [70] }, current);
  } });
  await h.js('await app.getAXState();');
  const out = text(await h.js('try { await app.typeText("p10"); } catch (error) { console.log("First", error.code); }\n' +
    'try { await app.click({label: "The app feels fast: Disagree"}); } catch (error) { console.log("Next", error.code); }'));
  assert.ok(native.requests.some(row => row.control === 'allow'));
  assert.equal(receipt.code, 'TARGET_CHANGED');
  assert.deepEqual(h.inputs().map(([method]) => method), ['typeText', 'click']);
  assert.equal(receipt[nativeTextDrift]?.step, 'text-value');
  assert.equal(receipt.charactersPosted, 0);
  assert.equal(receipt.charactersDelivered, 0);
  assert.match(out, /First TARGET_CHANGED/);
  assert.doesNotMatch(out, /Next TARGET_CHANGED/);
});

const launchRestoreFailure = { code: 'KEY_FOCUS_UNAVAILABLE', next: DRIVER_CODES.KEY_FOCUS_UNAVAILABLE.next,
  message: 'KEY_FOCUS_UNAVAILABLE step=launch-focus', unhealthy: false, step: 'launch-restore',
  focusChanged: true, focusRestored: false, requiresRead: true, delivery: 'not-sent', retry: 'read-first' };

test('darwin: launch restore failure is reported without requiring a read', { skip: replWorkerSkip }, async t => {
  const native = await fixture(t, 'darwin', {}, launchRestoreFailure);
  const { fixture: runtime, recorded, SURVEY, surveyAct, text } = await import('./fixtures/grf1-runtime.mjs');
  const tree = recorded('surveyShown');
  tree.focus(44, 'text field');
  const h = await runtime(t, { ...SURVEY, treeText: tree.text(), act: (method, params, current) => {
    if (method === 'typeText') return native.client.request(method, params);
    return surveyAct(method, { ...params, args: [70] }, current);
  } });
  await h.js('await app.getAXState();');
  const click = 'await app.click({label: "The app feels fast: Disagree"});';
  const trace = text(await h.js('try { await app.typeText("p10"); } catch (error) { console.log("Restore", error.code, error.retry); }\n' +
    `try { ${click} } catch (error) { console.log("Blocked", error.code); }`));
  assert.match(trace, /Restore KEY_FOCUS_UNAVAILABLE read-first/);
  assert.doesNotMatch(trace, /Blocked/);
  assert.deepEqual(h.inputs().map(([method]) => method), ['typeText', 'click']);
});

test('darwin: field changes leave the next action available after a native failure', { skip: replWorkerSkip }, async t => {
  const native = await fixture(t, 'darwin', {}, launchRestoreFailure,
    undefined, { fieldReceiver: { kind: 'other', sameReceiver: false } });
  const { fixture: runtime, recorded, SURVEY, surveyAct, text } = await import('./fixtures/grf1-runtime.mjs');
  const tree = recorded('surveyShown');
  tree.focus(44, 'text field');
  const h = await runtime(t, { ...SURVEY, treeText: tree.text(), act: (method, params, current, beforeInput) => {
    if (method === 'typeText') return native.client.request(method, { ...params, checkFieldReceiver: true }, { beforeInput });
    return surveyAct(method, { ...params, args: [70] }, current);
  } });
  await h.js('await app.getAXState();');
  const out = text(await h.js('try { await app.typeText("p10"); } catch (error) { console.log("First", error.code); }\n' +
    'try { await app.click({label: "The app feels fast: Disagree"}); } catch (error) { console.log("Next", error.code); }'));
  assert.ok(native.requests.some(row => row.control === 'allow'));
  assert.match(out, /First KEY_FOCUS_UNAVAILABLE/);
  assert.doesNotMatch(out, /Next TARGET_CHANGED/);
  assert.deepEqual(h.inputs().map(([method]) => method), ['typeText', 'click']);
});

test('darwin: pre-ticket refusal is reported without a launch fence', { skip: replWorkerSkip }, async t => {
  const code = 'ACTION_UNSUPPORTED';
  const native = await fixture(t, 'darwin', {}, { code, message: code, next: DRIVER_CODES[code].next, unhealthy: false,
    launchRestorePending: true, requiresRead: true, delivery: 'not-sent', retry: 'read-first' });
  const { fixture: runtime, recorded, SURVEY, surveyAct, text } = await import('./fixtures/grf1-runtime.mjs');
  const tree = recorded('surveyShown');
  tree.focus(44, 'text field');
  const h = await runtime(t, { ...SURVEY, treeText: tree.text(), act: (method, params, current) => {
    if (method === 'typeText') return native.client.request(method, params);
    return surveyAct(method, { ...params, args: [70] }, current);
  } });
  await h.js('await app.getAXState();');
  const out = text(await h.js('try { await app.typeText("p10"); } catch (error) { console.log("First", error.code); }\n' +
    'try { await app.click({label: "The app feels fast: Disagree"}); } catch (error) { console.log("Next", error.code); }'));
  assert.match(out, /First ACTION_UNSUPPORTED/);
  assert.doesNotMatch(out, /Next TARGET_CHANGED/);
  assert.deepEqual(h.inputs().map(([method]) => method), ['typeText', 'click']);
});

test('darwin: D105 deadline retirement keeps the authenticated launch obligation', async t => {
  const code = 'DEADLINE_EXCEEDED';
  const native = await fixture(t, 'darwin', {}, { code, message: code, next: DRIVER_CODES[code].next, unhealthy: true,
    launchRestorePending: true, requiresRead: true, delivery: 'sent-unverified', retry: 'read-first' });
  await assert.rejects(native.client.request('typeText', { windowId: '7', processStart: '1.2', args: ['p10'] }), error => {
    assert.equal(error.code, code);
    assert.equal(error.delivery, 'sent-unverified');
    assert.equal(error.retry, 'read-first');
    assert.equal(error[nativeInputRestrictions]?.launchRestore, true);
    return true;
  });
});

test('darwin: malformed partial leaves the replacement app usable after a screenshot', { skip: replWorkerSkip }, async t => {
  const native = await fixture(t, 'darwin', {}, { ...d26, delivery: 'unknown', charactersPosted: 4, charactersDelivered: 1 });
  const { fixture: runtime, recorded, SURVEY, surveyAct, text } = await import('./fixtures/grf1-runtime.mjs');
  const tree = recorded('surveyShown');
  tree.focus(44, 'text field');
  let receipt, allowFullAX = true;
  const screenshot = { mimeType: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+VO4kAAAAASUVORK5CYII=' };
  const h = await runtime(t, { ...SURVEY, treeText: tree.text(), screenshot,
    onRead: read => allowFullAX ? read : { ...read, truncated: true },
    act: async (method, params, current) => {
      if (method === 'typeText') {
        try { return await native.client.request(method, params); }
        catch (error) { receipt = error; allowFullAX = false; throw error; }
      }
      return surveyAct(method, { ...params, args: [70] }, current);
    } });
  await h.js('await app.getAXState();');
  await h.js('try { await app.typeText("p10"); } catch {}');
  assert.equal(receipt.code, 'DRIVER_PROTOCOL');
  assert.equal(receipt.charactersPosted, undefined);
  assert.equal(receipt.charactersDelivered, undefined);
  const capture = await h.js('app = await cua.getApp({windowId: 39424}); await app.getScreenshot();');
  assert.equal(capture.isError, false, text(capture));
  assert.ok(capture.content.some(item => item.type === 'image'), 'screenshot was actually delivered');
  allowFullAX = true;
  const click = 'await app.click({label: "The app feels fast: Disagree"});';
  const done = await h.js(click);
  assert.equal(done.isError, false, text(done));
  assert.deepEqual(h.inputs().map(([method]) => method), ['typeText', 'click']);
});

for (const restriction of ['person', 'clipboard']) takeoverTest(`darwin: D26 restrictive malformed receipt preserves ${restriction} across windows`,
  restriction === 'person' && 'DRIVER_PROTOCOL', async (t, parentOnly) => {
    const counters = { delivery: 'not-sent', retry: 'safe', charactersPosted: 1 };
    const native = restriction === 'person' ? await fixture(t, 'darwin', {}, {
      ...counters, code: 'PERSON_TOOK_OVER', next: DRIVER_CODES.PERSON_TOOK_OVER.next,
      message: 'PERSON_TOOK_OVER', unhealthy: false, personTookOver: true,
    }) : await fixture(t, 'darwin', { ...counters, clipboardChanged: true });
    const { fixture: runtime, recorded, SURVEY, surveyAct, text } = await import('./fixtures/grf1-runtime.mjs');
    const tree = recorded('surveyShown');
    tree.focus(44, 'text field');
    let receipt;
    const h = await runtime(t, { ...SURVEY, parentOnly, treeText: tree.text(), secondWindow: true, act: async (method, params, current) => {
      if (method === 'typeText') {
        try { return await native.client.request(method, params); }
        catch (error) { receipt = error; throw error; }
      }
      return surveyAct(method, { ...params, args: [70] }, current);
    } });
    const acquired = await h.js('await app.getAXState();');
    assert.equal(acquired.isError, false, text(acquired));
    // A malformed receipt invalidates existing handles. Try to acquire the
    // other window after the fault, as a caller recovering in this cell would.
    const out = text(await h.js('try { await app.typeText("p10"); } catch (error) { console.log("First", error.code); }\n' +
      'let other; try { other = await cua.getApp({windowId: 39425}); } catch (e) { console.log("Acquisition blocked", e.code); }\n' +
      'if (other) { await other.getAXState(); console.log("Other window read completed");\n' +
      'try { await other.click({label: "The app feels fast: Disagree"}); } catch (error) { console.log("Next", error.code); } }'));
    assert.equal(receipt.code, 'DRIVER_PROTOCOL');
    assert.equal(receipt.delivery, 'unknown');
    assert.equal(receipt.charactersPosted, undefined);
    assert.match(out, /First DRIVER_PROTOCOL/);
    assert.deepEqual(h.inputs().map(([method]) => method), ['typeText'], `${restriction} still restricts the next dispatch`);
    if (restriction === 'person' && !parentOnly) {
      assert.match(out, /Acquisition blocked USER_STOPPED/);
      assert.doesNotMatch(out, /Other window read completed/);
      return;
    }
    assert.match(out, /Other window read completed/);
    assert.match(out, restriction === 'person' ? /Next PERSON_TOOK_OVER/ : /Next CLIPBOARD_CHANGED/);
  });

for (const [name, fields] of [
  ['conflicting alias', { step: 'text-unknown', message: 'TARGET_CHANGED', targetStep: 'text-receiver' }],
  ['missing structured step', { step: undefined }],
  ['conflicting message', { message: 'TARGET_CHANGED step=text-receiver' }],
  ['posted character', { charactersPosted: 1, charactersDelivered: 0 }],
  ['delivered character', { charactersDelivered: 1 }],
  ['partial delivered exceeds posted', { delivery: 'unknown', charactersPosted: 1, charactersDelivered: 2 }],
  ['partial posted exceeds requested', { delivery: 'unknown', charactersPosted: 4, charactersDelivered: 1 }],
]) test(`darwin: D26 refuses invalid ${name} as unknown delivery`, async t => {
  const h = await fixture(t, 'darwin', {}, { ...d26, ...fields });
  await assert.rejects(h.client.request('typeText', { windowId: '7', processStart: '1.2', args: ['p10'] }),
    { code: 'DRIVER_PROTOCOL', delivery: 'unknown', retry: 'read-first' });
});

test('darwin: D26 refuses invalid no-send result with posted text as unknown delivery', async t => {
  const h = await fixture(t, 'darwin', { delivery: 'not-sent', retry: 'read-first', charactersPosted: 1 });
  await assert.rejects(h.client.request('typeText', { windowId: '7', processStart: '1.2', args: ['p10'] }),
    { code: 'DRIVER_PROTOCOL', delivery: 'unknown', retry: 'read-first' });
});

test('darwin: a missing ticket reports the native refusal with its own delivery pair', async t => {
  const refusal = { code: 'DRIVER_INTERNAL', message: 'INPUT_TICKET step=other-request', step: 'input-ticket',
    next: 'restart-helper', unhealthy: true, delivery: 'not-sent' };
  const request = client => client.request('pressKey', { windowId: '7', processStart: '1.2', args: ['Escape'] });
  const fixed = await fixture(t, 'darwin', {}, { ...refusal, retry: 'safe' });
  await assert.rejects(request(fixed.client), { code: 'DRIVER_INTERNAL', delivery: 'not-sent', retry: 'safe' });
  // strip2 F8: any well-formed delivery and retry pair is accepted as the native sent it.
  const readFirst = await fixture(t, 'darwin', {}, { ...refusal, retry: 'read-first' });
  await assert.rejects(request(readFirst.client), { code: 'DRIVER_INTERNAL', delivery: 'not-sent', retry: 'read-first' });
  const malformed = await fixture(t, 'darwin', {}, { ...refusal, retry: 'later' });
  await assert.rejects(request(malformed.client), { code: 'DRIVER_PROTOCOL' });
});

for (const [kind, delivery, posted, delivered] of [
  ['no-send', 'not-sent', 0, 0], ['partial', 'unknown', 2, 1], ['legacy partial', 'unknown', undefined, 1],
]) test(`darwin: D26 canonical ${kind} receipt does not fence later input`,
  { skip: replWorkerSkip }, async t => {
    const wire = { ...d26, message: 'TARGET_CHANGED', delivery, charactersPosted: posted, charactersDelivered: delivered };
    const native = await fixture(t, 'darwin', {}, wire);
    const { fixture: runtime, recorded, SURVEY, surveyAct, text } = await import('./fixtures/grf1-runtime.mjs');
    const tree = recorded('surveyShown');
    tree.focus(44, 'text field');
    let stopped;
    const h = await runtime(t, { ...SURVEY, treeText: tree.text(), act: async (method, params, current) => {
      if (method !== 'typeText') return surveyAct(method, params, current);
      try { return await native.client.request(method, params); }
      catch (error) { stopped = error; throw error; }
    } });
    await h.js('await app.getAXState();');
    const result = text(await h.js('try { await app.typeText("p10"); } catch {}\n' +
      'try { await app.click({label: "The app feels fast: Disagree"}); } catch (error) { console.log("D26 next input", error.code); }'));
    assert.deepEqual(h.inputs().map(([method]) => method), ['typeText', 'click']);
    assert.equal(stopped?.code, 'TARGET_CHANGED');
    assert.equal(stopped.charactersPosted, wire.charactersPosted);
    assert.equal(stopped.charactersDelivered, wire.charactersDelivered);
    const canonical = stopped[nativeTextDrift];
    assert.ok(canonical && Object.isFrozen(canonical));
    assert.deepEqual(canonical, { step: 'text-value', delivery, retry: 'read-first', personTookOver: false,
      ...(posted !== undefined ? { charactersPosted: posted } : {}), charactersDelivered: delivered });
    assert.doesNotMatch(result, /relay-outcome-read|D26 next input TARGET_CHANGED/);
  });

for (const [name, invalid] of [
  ['an extra key', { spare: true }],
  ['a 129-character token', { token: 'a'.repeat(129) }],
  ['a negative epoch', { touchEpoch: -1 }],
]) test(`darwin: ownClose rejects ${name} at the real client boundary`, async t => {
  const h = await fixture(t, 'darwin', {}, undefined, undefined, { macClient: true });
  const binding = { windowId: '7', processStart: '1.2' };
  const ownClose = { token: 'a'.repeat(128), touchEpoch: 0 };
  const params = { ...binding, args: [{ ...binding, pid: 12, bundleId: 'com.apple.TextEdit' }] };
  await assert.rejects(h.client.request('verifyWindowIdentity', { ...params, ownClose: { ...ownClose, ...invalid } }),
    { code: 'INVALID_PARAMS' });
  assert.equal(h.requests.length, 0);
  await h.client.request('verifyWindowIdentity', { ...params, ownClose });
  assert.deepEqual(h.requests.at(-1).params.ownClose, ownClose);
});

test('GLINT3 serving identity uses the verified handshake and this generations prepared binary', async t => {
  const h = await fixture(t, 'darwin', {}, undefined, 'c'.repeat(64));
  assert.equal(h.client.runtimeReceipt(), undefined, 'inspection must not start a helper');
  assert.equal(h.children.length, 0);
  await h.client.getState();
  const receipt = h.client.runtimeReceipt();
  assert.equal(receipt.driverSourceBuild, 'b'.repeat(64));
  assert.equal(receipt.driverBuild, 'c'.repeat(64));
  assert.equal(receipt.ping.build, 'b'.repeat(64));
  receipt.ping.build = 'd'.repeat(64);
  assert.equal(h.client.runtimeReceipt().ping.build, 'b'.repeat(64), 'callers cannot rewrite serving identity');
  await h.client.restart();
  assert.equal(h.client.runtimeReceipt(), undefined, 'retired helpers cannot attest the next cell');
  await h.client.getState(); assert.equal(h.children.length, 2);
  assert.equal(h.client.runtimeReceipt().driverBuild, 'c'.repeat(64));
});
test('GLINT3 missing or malformed binary identity stays unverified', async t => {
  for (const hash of [undefined, null, '', 'private path', 'A'.repeat(64), 'g'.repeat(64), 'é'.repeat(64), '0'.repeat(63) + '\n', '0'.repeat(64) + '\n']) {
    const h = await fixture(t, 'darwin', {}, undefined, hash);
    await h.client.getState();
    assert.equal(h.client.runtimeReceipt(), undefined);
  }
});
for (const platform of ['darwin', 'win32']) {
  test(`${platform}: shared client preserves the wire and one lazy child`, async t => {
    const h = await fixture(t, platform);
    assert.equal(h.children.length, 0);
    assert.deepEqual(await h.client.request('echo', { selector: 'fixture' }), { selector: 'fixture' });
    await h.client.getState();
    assert.equal(h.children.length, 1);
    assert.deepEqual(h.requests.map(r => r.id), platform === 'darwin' ? [1, 2, 3] : [1, 2]);
    assert.ok(h.requests.every(r => r.protocol === (platform === 'darwin' ? 'sleight.driver/1' : 'sleight.windows-driver/1')));
    assert.ok(h.requests.every(r => platform === 'darwin' ? r.platform === platform : !Object.hasOwn(r, 'platform')));
  });
}
for (const method of ['getAXState', 'getAXStateAndScreenshot']) {
  for (const menuRequests of [undefined, [], ['Recent Items', 'Font']])
    test(`darwin: ${method} forwards parent menu requests ${JSON.stringify(menuRequests)}`, async t => {
      const h = await fixture(t, 'darwin');
      const params = { windowId: '7', processStart: '1.2', ...(menuRequests === undefined ? {} : { menuRequests }) };
      await h.client.request(method, params);
      assert.deepEqual(h.requests.at(-1).params, params);
    });
  test(`darwin: ${method} rejects malformed parent menu requests before spawning`, async t => {
    const h = await fixture(t, 'darwin');
    for (const menuRequests of [null, 'Font', {}, [1], Array(1), Array(129).fill('Font'), ['é'.repeat(513)]])
      await assert.rejects(h.client.request(method, { menuRequests }), { code: 'INVALID_PARAMS' });
    assert.equal(h.children.length, 0);
  });
}
test('darwin: menu requests remain read-only parameters', async t => {
  const h = await fixture(t, 'darwin');
  for (const method of ['getScreenshot', 'click', 'echo'])
    await assert.rejects(h.client.request(method, { menuRequests: [] }), { code: 'INVALID_PARAMS' });
  assert.equal(h.children.length, 0);
});

test('GMB1 the parent menu read binding is validated before spawn and stays on AX reads', async t => {
  const h = await fixture(t, 'darwin');
  for (const menuReadId of [null, false, '1', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(h.client.request('getAXState', { menuReadId }), { code: 'INVALID_PARAMS' });
  for (const method of ['getAXStateAndScreenshot', 'getScreenshot', 'click', 'echo'])
    await assert.rejects(h.client.request(method, { menuReadId: 1 }), { code: 'INVALID_PARAMS' });
  assert.equal(h.children.length, 0);
  await h.client.request('getAXState', { menuReadId: 17 });
  assert.equal(h.requests.at(-1).params.menuReadId, 17);
});

test('GLS3 real client carries only vocabulary parameter fields on refusals', async t => {
  const h = await fixture(t, 'darwin', {}, { code: 'INVALID_PARAMS', next: 'none', unhealthy: false,
    message: 'PRIVATE VALUE', field: 'menuRequests' });
  await assert.rejects(h.client.request('getAXState', {}), { code: 'INVALID_PARAMS', field: 'menuRequests' });
  for (const field of ['PRIVATE VALUE', 'menuRequests\nPRIVATE', 4, null]) {
    const invalid = await fixture(t, 'darwin', {}, { code: 'INVALID_PARAMS', next: 'none', unhealthy: false,
      message: 'PRIVATE VALUE', field });
    await assert.rejects(invalid.client.request('getAXState', {}), { code: 'DRIVER_PROTOCOL', unhealthy: true });
  }
  await assert.rejects(h.client.request('getAXState', { menuRequests: ['PRIVATE'.repeat(200)] }), { code: 'INVALID_PARAMS', field: 'menuRequests' });
});

test('GLS3 empty and private unknown parameter names refuse before spawning', async t => {
  const h = await fixture(t, 'darwin');
  for (const field of ['', 'PRIVATE KEY'])
    await assert.rejects(h.client.request('getAXState', { [field]: 'PRIVATE VALUE' }), { code: 'INVALID_PARAMS', field: 'params' });
  assert.equal(h.children.length, 0);
});

test('GTURN1D only a numbered coordinate-object refusal can carry click post evidence', async t => {
  const evidence = { code: 'TARGET_CHANGED', message: 'TARGET_CHANGED step=coordinate-object',
    next: 'read-again', unhealthy: false, delivery: 'unknown', retry: 'read-first', clickPost: 'unposted' };
  const bound = { windowId: '7', processStart: '1.2', readId: 1 };
  const valid = await fixture(t, 'darwin', {}, evidence);
  await assert.rejects(valid.client.request('click', { ...bound, args: [149] }),
    { code: 'TARGET_CHANGED', delivery: 'unknown', retry: 'read-first', clickPost: 'unposted' });
  for (const [method, args, patch] of [
    ['click', [149], { clickPost: 'private' }],
    ['click', [149], { message: 'TARGET_CHANGED step=web-viewport' }],
    ['click', [149], { delivery: 'not-sent', retry: 'safe' }],
    ['click', [{ label: '2 stars' }], {}],
    ['rightClick', [149], {}],
  ]) {
    const invalid = await fixture(t, 'darwin', {}, { ...evidence, ...patch });
    await assert.rejects(invalid.client.request(method, { ...bound, args }), { code: 'DRIVER_PROTOCOL', unhealthy: true });
  }
});

test('UC2B client preserves bounded wait receipts and rejects malformed durations', async t => {
  const h = await fixture(t, 'darwin', { waitedForPersonMs: 3020 });
  assert.equal((await h.client.request('echo', {})).waitedForPersonMs, 3020);
  for (const value of [-1, 1.5, 30001, 'private']) {
    const invalid = await fixture(t, 'darwin', { waitedForPersonMs: value });
    await assert.rejects(invalid.client.request('echo', {}), { code: 'DRIVER_PROTOCOL' });
  }
  const refused = await fixture(t, 'darwin', {}, { code: 'PERSON_TOOK_OVER', message: 'person', unhealthy: false,
    next: 'read-again', delivery: 'not-sent', retry: 'safe', waitedForPersonMs: 8000, reason: 'person-pointer' });
  await assert.rejects(refused.client.request('echo', {}), error =>
    error.code === 'PERSON_TOOK_OVER' && error.waitedForPersonMs === 8000 && error.reason === 'person-pointer');
});

test('UC2B2 client validates effective wait caps on success and refusal', async t => {
  const h = await fixture(t, 'darwin', { waitedForPersonMs: 1200, personWaitCapMs: 4849 });
  assert.equal((await h.client.request('echo', {})).personWaitCapMs, 4849);
  // Native waits get the remaining action deadline, including a full 30-second budget.
  const full = await fixture(t, 'darwin', { personWaitCapMs: 30000 });
  assert.equal((await full.client.request('echo', {})).personWaitCapMs, 30000);
  for (const personWaitCapMs of [-1, 30001, 1.5, 'private']) {
    const invalid = await fixture(t, 'darwin', { personWaitCapMs });
    await assert.rejects(invalid.client.request('echo', {}), { code: 'DRIVER_PROTOCOL' });
  }
  const refused = await fixture(t, 'darwin', {}, { code: 'PERSON_TOOK_OVER', message: 'person', unhealthy: false,
    next: 'read-again', delivery: 'not-sent', retry: 'safe', personWaitCapMs: 4849, waitedForPersonMs: 4849 });
  await assert.rejects(refused.client.request('echo', {}), error => error.personWaitCapMs === 4849 && !error.unhealthy);
});

test('UC2B wait and UC2F text receipts survive both error envelopes together', async t => {
  const receipt = { waitedForPersonMs: 1200, personWaitCapMs: 4849, charactersDelivered: 32,
    charactersPosted: 64, focusChanged: true, focusRestored: false, compositionBypassed: true,
    textBeliefFallback: false, personTookOver: true };
  const refused = await fixture(t, 'darwin', {}, { ...receipt, code: 'PERSON_TOOK_OVER', message: 'person',
    unhealthy: false, next: 'read-again', delivery: 'sent-unverified', retry: 'read-first', reason: 'person-pointer' });
  const clipboard = await fixture(t, 'darwin', { ...receipt, clipboardChanged: true,
    delivery: 'sent-unverified', retry: 'read-first' });
  for (const [h, code] of [[refused, 'PERSON_TOOK_OVER'], [clipboard, 'CLIPBOARD_CHANGED']]) {
    await assert.rejects(h.client.request('echo', {}), error => {
      assert.equal(error.code, code);
      for (const [key, value] of Object.entries(receipt)) assert.equal(error[key], value, key);
      if (code === 'PERSON_TOOK_OVER') assert.equal(error.reason, 'person-pointer');
      return true;
    });
  }
});


test('GPM7B hover uses the real client input and Stop accounting even on native refusal', async t => {
  let starts = 0, ends = 0, admissions = 0;
  const h = await fixture(t, 'darwin', {}, { code: 'ACTION_UNSUPPORTED', message: 'unqualified hover',
    unhealthy: false, delivery: 'not-sent', retry: 'safe', next: 'none' }, undefined,
  { stopControl: { begin: async () => { starts++; return () => { ends++; }; } } });
  await assert.rejects(h.client.request('hover', { windowId: '7', processStart: '1.2', args: [1] },
    { beforeInput: () => { admissions++; } }), { code: 'ACTION_UNSUPPORTED', delivery: 'not-sent' });
  assert.equal(starts, 1); assert.equal(ends, 1);
  assert.equal(admissions, 0, 'the native refusal never reached an input checkpoint');
  assert.equal(h.requests.filter(row => row.method === 'hover').length, 1);
});
