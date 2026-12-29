import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createToolDispatcher } from '../plugins/sleight/lib/direct-browser/tools.mjs';
import { createV3Context, createV3TurnBinding } from '../plugins/sleight/lib/direct-browser/v3-context.mjs';

function fixture({ captureImage, ctx, onRun } = {}) {
  const state = () => ({ snapshotNo: 0, submitUnconfirmed: { snapshotNo: 0, fixture: true } });
  const parent = { page: Object.assign(new EventEmitter(), { url: () => 'https://parent.invalid/' }), state: state(), popups: [], tab: 'tparent' };
  const reads = [], deliveries = [], queue = [];
  const pages = {
    tab: id => { assert.equal(id, 'tparent'); return parent; },
    closedOpener: () => undefined,
    async enqueue(id, fn) { queue.push(id); return fn(pages.tab(id)); },
    endTurn: async () => ({ cleanedUp: true }),
  };
  const d = createToolDispatcher({ pages, siteMemory: null, captureImage, ctx,
    snapshot: async page => {
      reads.push(page);
      return { text: '# Snapshot 1 (untrusted page content)\n- button "Child only" [ref=e1]', number: 1 };
    },
    runSteps: async (_tab, _steps, _ctx, options) => {
      await onRun?.(parent, options);
      parent.popups.push({ tab: 'tchild' });
      return { lines: ['1 click e1: opened background tab; opener below', '2 wait: not reached'], stoppedAt: 1,
        observe: { text: '# Snapshot 2 (untrusted page content)\n- button "Parent only" [ref=e1]', number: 2, capturedAt: Date.now() } };
    },
    fillFields: () => assert.fail('no fill'),
    deliverSnapshot: (s, capture) => { deliveries.push(capture); s.snapshotNo = capture.number; return true; },
  });
  return { d, parent, reads, deliveries, queue,
    call: (observe = 'diff', extra = {}) => d.call({ name: 'browser_act', arguments: { tab: 'tparent', steps: [{ do: 'click', ref: 'e1' }, { do: 'wait', ms: 1000 }], observe, ...extra } }) };
}

test('Opening a popup delivers the parent only and preserves its submit fence', async () => {
  const f = fixture(), result = await f.call();
  assert.equal(result.isError, false);
  assert.match(result.text, /2 wait: not reached/);
  assert.match(result.text, /Parent only/);
  assert.doesNotMatch(result.text, /Child only/);
  assert.equal(f.reads.length, 0);
  assert.deepEqual(f.queue, ['tparent']);
  assert.equal(f.d.delivered({ ...result }), false);
  assert.equal(f.deliveries.length, 0);
  assert.equal(f.d.delivered(result), true);
  assert.equal(f.d.delivered(result), false);
  assert.equal(f.deliveries.length, 1);
  assert.equal(f.deliveries[0].page, f.parent.page);
  assert.ok(f.parent.state.submitUnconfirmed, 'the parent submit fence stays armed');
});

test('None observation never adds a child read', async () => {
  const f = fixture(), result = await f.call('none');
  assert.equal(f.reads.length, 0); assert.doesNotMatch(result.text, /Child only/);
});

test('Screenshot observation preserves parent images without reading a child', async () => {
  const images = [{ type: 'image', mimeType: 'image/jpeg', data: 'synthetic-parent-image' }];
  let captures = 0;
  const f = fixture({ captureImage: async entry => {
    assert.equal(entry, f.parent); captures++;
    return { images, note: 'Synthetic parent screenshot' };
  } });
  const result = await f.call('screenshot');
  assert.equal(result.isError, false); assert.equal(captures, 1);
  assert.deepEqual(result.images, images); assert.equal(f.reads.length, 0);
  assert.deepEqual(f.queue, ['tparent']); assert.doesNotMatch(result.text, /Child only|New tab/);
  assert.equal(f.d.delivered(result), true); assert.equal(f.deliveries.length, 1);
});

test('Motion observation preserves parent frames without reading a child', async t => {
  const ctx = createV3Context({ browser: 'bfixture', binding: createV3TurnBinding({ source: 'user',
    session: 'session', turn: 'turn', id: 'request', text: 'Inspect the animation after this click.' }, () => true) });
  t.after(() => ctx.dispose());
  let input, captures = 0, detached = 0;
  const f = fixture({ ctx, onRun: () => { input('mousePressed'); input('mouseReleased'); } });
  f.parent.observeInput = fn => { input = fn; return () => { input = undefined; }; };
  // Native CDP replies are fixture data. No browser, image capture or input is sent.
  const data = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, 0, 10, 0, 10, 0, 0xff, 0xd9]).toString('base64');
  const frame = { _connection: { toImpl: () => ({ utilityContext: async () => ({ world: 'utility', evaluateExpression: async () => {} }) }) } };
  Object.assign(f.parent.page, { frames: () => [frame], mainFrame: () => frame, isClosed: () => false,
    context: () => ({ async newCDPSession(target) {
      assert.equal(target, frame);
      const cdp = new EventEmitter();
      cdp.detach = async () => { detached++; };
      cdp.send = async method => {
        if (method === 'Runtime.getIsolateId') return { id: 'fixture-renderer' };
        if (method === 'Runtime.evaluate') cdp.emit('Debugger.paused');
        if (method === 'DOMSnapshot.captureSnapshot') return { strings: [], documents: [{ nodes: { nodeName: [], nodeValue: [], parentIndex: [], attributes: [] } }] };
        if (method === 'Accessibility.getFullAXTree') return { nodes: [] };
        if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 10, clientHeight: 10, scale: 1, pageX: 0, pageY: 0 } };
        if (method === 'Page.captureScreenshot') { captures++; return { data }; }
        assert.ok(['Debugger.enable', 'Debugger.pause', 'Runtime.evaluate', 'Debugger.disable'].includes(method), method);
        return {};
      };
      return cdp;
    } }),
  });
  const result = await f.call('diff', { steps: [{ do: 'click', ref: 'e1' }], frames: 2, frame_ms: 50 });
  assert.equal(result.isError, false); assert.match(result.text, /Motion frames 10x10, 10x10/);
  assert.equal(captures, 2); assert.equal(detached, 2);
  assert.deepEqual(result.images, Array.from({ length: 2 }, () => ({ type: 'image', mimeType: 'image/jpeg', data })));
  assert.equal(f.reads.length, 0); assert.deepEqual(f.queue, ['tparent']);
  assert.doesNotMatch(result.text, /Child only|New tab/);
  assert.equal(f.d.delivered(result), true); assert.equal(f.deliveries.length, 1);
});

for (const changed of ['text', 'images', 'end']) test(`Popup opener delivery cannot be acknowledged after ${changed}`, async () => {
  const f = fixture(), result = await f.call();
  if (changed === 'text') result.text += '\nchanged';
  if (changed === 'images') result.images = [{ type: 'image', data: 'foreign', mimeType: 'image/png' }];
  if (changed === 'end') await f.d.end();
  assert.equal(f.d.delivered(result), false); assert.equal(f.deliveries.length, 0);
});
