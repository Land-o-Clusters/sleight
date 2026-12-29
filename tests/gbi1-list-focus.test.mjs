import test from 'node:test';
import assert from 'node:assert/strict';
import { listPicker } from '../plugins/sleight/lib/native-list-pick.mjs';
import { sameElement, windowFromText } from '../plugins/sleight/lib/document-scope.mjs';
import { createMacReplClient } from '../plugins/sleight/lib/repl/client.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// E5 cc-list-safari T72. T21–23 identifies the initial focusing click as row 21.
// The fixture replays the later recorded focus and selection, and varies the
// requested row's selection to check the picker's final readback separately.
const actions = ', Secondary Actions: show menu, AXScrollToVisible';
const list = 'list (collapsed) Collection, Description: Collection' + actions;
const focusedList = list.replace('(collapsed)', '(focused, collapsed)');
const names = ['Alder Archive', 'Alder Atrium', 'Alder Bay', 'Alder Court', 'Alder Depot',
  'Alder Field', 'Alder Garden', 'Alder Grove', 'Alder Hall'];
const target = 'Alder Field COL-0006';

function safariRead(focused, selected, { changed = false, duplicate = false } = {}) {
  const body = (focused ? focusedList : list).replace('Description: Collection',
    changed ? 'Description: Other' : 'Description: Collection');
  return [
    'Window: "Held-out list", App: Safari.',
    '0 standard window Held-out list',
    '\t16 ' + body,
    ...names.map((name, i) => {
      const label = name + ' COL-000' + (i + 1);
      return '\t\t' + (17 + i) + ' text (' + (label === selected ? 'selected, ' : '') +
        'collapsed) ' + label + ', Description: ' + label + actions;
    }),
    ...(duplicate ? ['\t30 ' + list] : []),
    focused ? 'The focused UI element is 16 ' + body : 'sleight: no element in this read reports focus.',
  ].join('\n');
}

async function replay(options = {}) {
  const clicks = [];
  const picker = listPicker({
    read: async () => safariRead(clicks.length > 0 && !options.noFocus,
      clicks.length === 1 ? 'Alder Depot COL-0005' : clicks.length === 2 ? target : undefined,
      clicks.length > 0 ? options : {}),
    observe() {},
    parse: windowFromText,
    sameElement,
    click: async line => clicks.push(line),
    press: async key => assert.fail('unexpected key ' + key),
    scroll: async () => assert.fail('unexpected scroll'),
  });
  return { result: await picker(16, target), clicks };
}

test('GLV4 Safari Collection accepts a reported focus on its uniquely matched list and verifies the selected row', async () => {
  const { result, clicks } = await replay();
  assert.equal(result.clicked, true, result.note);
  assert.equal(result.keys, 0);
  assert.match(clicks[0], /Alder Depot COL-0005/);
  assert.match(clicks[1], /Alder Field COL-0006/);
  assert.equal(clicks.length, 2);
});

test('GLV4 Safari Collection refuses missing focus, changed list identity or duplicate list identity', async () => {
  for (const options of [{ noFocus: true }, { changed: true }, { duplicate: true }]) {
    const { result, clicks } = await replay(options);
    assert.equal(result.reason, 'focus-lost', JSON.stringify(options));
    assert.equal(result.keys, 0);
    assert.equal(clicks.length, 1);
  }
});

test('GLV4 Safari Collection uses only the two shown rows through the real client', { skip: replWorkerSkip }, async t => {
  let readId = 0, selected;
  const clicks = [], inspected = [];
  const window = { windowId: '101', pid: 120, processStart: '1.2', bundleId: 'com.apple.Safari',
    app: 'Safari', title: 'Held-out list', identityVerified: true };
  const repl = createMacReplClient({ platform: 'darwin',
    driver: {
      async request(method, params) {
        if (method === 'click') {
          const [number] = params.args;
          clicks.push(number);
          selected = number === 21 ? 'Alder Depot COL-0005' : target;
          return { window, delivery: 'sent-unverified' };
        }
        assert.ok(['getApp', 'getAXState'].includes(method), method);
        return { window, text: safariRead(!!selected, selected), readId: ++readId, truncated: false };
      },
      async restart() {},
      async close() {},
    },
    admit: async () => true,
    inspectHelperCall(proposal) {
      inspected.push([proposal.method, proposal.params.args[0]]);
      return true;
    },
    environment: () => ({ LANE_FIXTURE: '1' }),
  });
  t.after(() => repl.close());
  assert.equal((await repl.execute({ code: 'let app = await cua.getApp("Safari");' })).isError, false);
  const result = await repl.execute({ code: 'await app.pickFromList(16, ' + JSON.stringify(target) + ');' });
  const output = result.content.map(item => item.text).join('\n');
  assert.equal(result.isError, false, output);
  assert.deepEqual(clicks, [21, 22]);
  assert.deepEqual(inspected, [['click', 21], ['click', 22]]);
});
