// Parent admission for ordinary presses.
import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { productModule } from './fixtures/runtime-helper-inspection.mjs';

const variants = {
  'before-input-skip': ['beforeInput: async (observation, receiver) => {', 'beforeInput: async () => {}, unused: async (observation, receiver) => {'],
};
const mutant = process.env.GLF1A_PARENT_MUTANT;
if (mutant) assert.ok(variants[mutant], 'known variant');
const { createMacSafety } = await productModule('mac-safety.mjs', source => {
  if (variants[mutant]) { const [before, after] = variants[mutant]; assert.ok(source.includes(before), 'variant anchor'); source = source.replace(before, after); }
  return source.replace("'./mac-driver/input-registrar.mjs'",
    JSON.stringify(new URL('../plugins/sleight/lib/mac-driver/input-registrar.mjs', import.meta.url).href));
});

const text = "Window: \"Fixture\", App: Fixture.\n0 standard window Fixture\n\t1 container ID: Pad\n\t\t2 button One, ID: One\n\t\t3 button Two, ID: Two";
async function fixture(t, options = {}) {
  const window = { windowId: '42', pid: 42, processStart: '1.0', bundleId: 'test.bind', app: 'Fixture', title: 'Fixture',
    identityVerified: true, onScreen: true, bounds: { x: 0, y: 0, width: 100, height: 100 }, ...options.window };
  const state = { generation: Symbol('helper'), readId: 0 };
  const calls = [], reads = createMacReadState();
  const driver = { ping: async () => ({ build: 'b'.repeat(64) }), supports: method => method === 'getAXState',
    get helperGeneration() { return state.generation; },
    async request(method, params, request) {
      calls.push({ method, params: structuredClone(params) });
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, pid: 42, processStart: '1.0' }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return { window, text, readId: ++state.readId, truncated: false, reused: false };
      if (method === 'listApps' || method === 'getState') return { apps: [] };
      if (method === 'personState') return { token: 'person', personTookOver: false };
      if (['click', 'pressKey', 'setValue'].includes(method)) {
        await options.onSend?.(method, params, state);
        // The native client asks the parent's beforeInput when the helper admits input.
        await request?.beforeInput?.();
        state.delivered = (state.delivered ?? 0) + 1;
        return { window, delivery: 'sent-unverified' };
      }
      assert.fail(method);
    } };
  const safety = createMacSafety({ driver, approvalScope: options.approvalScope,
    inputRegistrar: await prepareMacInputRegistrar(driver, 'b'.repeat(64)),
    lease: { acquire: () => 'lease', renew() { if (state.leaseLost) throw Error('lease ended'); }, release() {}, close() {} },
    approve: async () => state.approve ?? true, policy: () => state.forbidden ? { allow: false, code: 'FORBIDDEN_TARGET', message: 'no' } : { allow: true },
    targetParents: () => [1], ancestry: () => [{ pid: 500, path: '/fixture/host' }],
    permissions: { app() {}, page() {}, sitesLimited: () => false } });
  safety.setPolicy({ observe() {}, menuReadRequests: () => [],
    beforeAction: async action => { calls.push({ method: 'policy' }); return { args: action.args }; },
    checkPause() { if (state.paused) throw Object.assign(Error('PAUSED'), { code: 'PAUSED' }); }, reset() {} });
  t.after(() => safety.close());
  const first = await safety.request('getApp', { selector: 'Fixture' });
  reads.endCell([{ type: 'text', text: first.text }], [reads.read(first)]);
  const h = { safety, calls, state, reads, readId: first.readId };
  h.context = (cell = 'cell') => ({ cell, observe: row => reads.read(row),
    beforeRequest: (method, params) => assertCurrent(reads, method, params, cell), fullTree: params => reads.fullTree(params) });
  h.click = async (id, cell) => {
    try {
      const result = await safety.request('click', { windowId: '42', processStart: '1.0', readId: h.readId, args: [{ id }] }, h.context(cell));
      h.readId = result.readId; return result;
    } catch (error) { if (Number.isSafeInteger(error.readId)) h.readId = error.readId; throw error; }
  };
  return h;
}

test('ordinary button presses do not request the retired bound route', { skip: !!mutant }, async t => {
  const h = await fixture(t);
  h.calls.length = 0;
  await h.click('One');
  await h.click('Two');
  const reads = h.calls.filter(row => row.method === 'getAXState');
  const posts = h.calls.filter(row => row.method === 'click');
  assert.equal(reads.length, 0);
  assert.equal(posts.length, 2);
  assert.ok(reads.every(({ params }) => params.bindWitness === undefined && params.incrementalFrom === undefined));
  assert.ok(posts.every(({ params }) => params.bound === undefined));
});

test('Pause halts input and declined approval or a forbidden target blocks acquisition', async t => {
  const h = await fixture(t, { approvalScope: 'once' });
  await h.click('One');
  h.state.paused = true;
  await assert.rejects(h.click('Two'), { code: 'PAUSED' });
  h.state.paused = false;
  h.state.approve = false;
  await assert.rejects(h.safety.request('getApp', { selector: 'Fixture' }), { code: 'APP_DECLINED' });
  h.state.forbidden = true;
  await assert.rejects(h.safety.request('getApp', { selector: 'Fixture' }), { code: 'FORBIDDEN_TARGET' });
  assert.equal(h.state.delivered, 1);
});
