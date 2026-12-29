import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWindowsSafety } from '../plugins/sleight/lib/driver-safety.mjs';
import { forbiddenWindowsTarget, windowsForbiddenWarning } from '../plugins/sleight/lib/blocked-apps-windows.mjs';
import { fakeWindows } from './fixtures/windows-driver-fake.mjs';
import { topologySeam, native, body } from './fixtures/windows-review-seams.mjs';

function fixture(t, image, extra = {}) {
  const window = { ...fakeWindows[0], image: 'C:\\Apps\\' + image + '.exe', app: image, ...extra };
  const calls = [], cards = [], checks = [];
  const safety = createWindowsSafety({ allowForbidden: false,
    lease: { acquire: () => 'key', renew() {}, close() {} },
    approve: async card => { cards.push(card); return true; },
    driver: { async request(method, params) {
      calls.push(method);
      if (method === 'getState') return { windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return { window, text:'Window: "Note", App: Fixture.\n0 standard window Note\n\t1 text field (focused)\n\t2 button Copy', readId: 7, focusedElement: 1 };
      assert.deepEqual(params.clipboardBlocked, [2]);
      return { window, foregroundExecutable:'Private.exe', foregroundChanged:true, clipboardChanged:false };
    } } });
  safety.setPolicy({ beforeAction(action) { checks.push(action); return action.args; }, checkPause() { checks.push('pause'); } });
  t.after(() => safety.close());
  return { safety, calls, cards, checks, get: () => safety.request('getApp', {selector:{windowId:'101'}}) };
}
test('one parent read owns the focus, payment and clipboard facts through dispatch', async t => {
  const f = fixture(t, 'Notepad');
  const {window,readId} = await f.get();
  const result = await f.safety.request('typeText', { windowId:'101', processStart:window.processStart, readId, args:['abc'] });
  assert.deepEqual(f.calls, ['getState','getAXState','typeText']);
  assert.equal(f.checks[0].focusedElement, 1);
  assert.equal(f.checks[1], 'pause');
  assert.equal(result.foregroundExecutable, null);
});
for (const name of ['ChatGPT','Codex','Atlas']) test(name+' gets one ordinary session card', async t => {
  const f = fixture(t,name,{aumid:'OpenAI.'+name+'_test!App'});
  await f.get(); await f.get();
  assert.equal(f.cards.length, 1);
  assert.equal(f.cards[0].warning, undefined);
});
test('terminal opt-in never admits protected Windows surfaces or password stores', () => {
  for (const image of ['consent','CredentialUIBroker','LogonUI','SmartScreen','SystemSettings',
    '1Password','Bitwarden','Dashlane','LastPass','KeePassXC','Enpass','Proton Pass']) {
    for (const allowForbidden of [false,true]) {
      assert.ok(forbiddenWindowsTarget({image:image+'.exe'}, {allowForbidden}), image);
      assert.equal(forbiddenWindowsTarget({image:image+'Tools.exe',productName:image}, {allowForbidden}), undefined);
    }
  }
  assert.ok(forbiddenWindowsTarget({aumid:'windows.immersivecontrolpanel'}, {allowForbidden:true}));
  assert.match(windowsForbiddenWarning({image:'cmd.exe'}), /terminal/);
});
test('RichEdit client churn and unrelated children never retire a bound focus chain', () => {
  const e = topologySeam(), retired = [];
  e.Track(101, 41, e.members([102,103]));
  for (const kind of [0x8000,0x8001,0x8004,0x800f]) for (const h of [101,102,103,104]) {
    for (const object of [-4,0]) {
      if (!object && h!==104 && [0x8001,0x800f].includes(kind)) continue;
      e.Record(kind,h,object,0,41,()=>true,r=>retired.push(r));
    }
  }
  assert.deepEqual(retired, []);
  e.Record(0x800f,102,0,0,0,()=>false,r=>retired.push(r));
  e.Record(0x8001,101,0,0,0,()=>false,r=>retired.push(r));
  assert.deepEqual(retired,[101,101]);
});
test('posted units never observe inventory or walk descendants', () => {
  assert.doesNotMatch(body(native('DriverInput.cs'),'internal static void Check(WindowRecord window, IntPtr hwnd)'), /DriverInventory\.Observe/);
  assert.doesNotMatch(native('DriverInventory.cs'), /NativeDescendants|RequireCompleteTopology/);
});

test('an explicit read discovers owned menus after fetching the root that can open them', () => {
  const read = body(native('DriverUia.cs'), 'internal object Read(WindowRecord window,');
  const root = read.indexOf('Fetch(window, nodes, canFetch)');
  const popups = read.indexOf('DriverInventory.AppWindows(window.Pid)');
  assert.ok(root >= 0 && popups > root && popups < read.indexOf('Fetch(popup, nodes, canFetch)'));
  assert.doesNotMatch(native('Driver.cs'), /reader\.Read\(window, inventory \?\? DriverInventory\.AppWindows/);
});

test('a live same-process pattern stays under its own window and originating binding', () => {
  const source = native('DriverActions.cs');
  const boundary = body(source, 'void EffectBoundary(DriverNode node, WindowRecord window)');
  assert.match(boundary, /CheckReceiver\(window, node.Host, ReceiverHandle\(node\), DriverInput.Check\)/);
  const check = body(source, 'internal static void CheckReceiver(');
  const window = { InputRoot: 101 }, popup = { InputRoot: 301 };
  let parent = 101, bound = true, effects = 0;
  function invoke(host) {
    runInNewContext(check, { window, host, receiver: 102, check(root, hwnd) {
      if (root === window && !bound || hwnd !== root.InputRoot && parent !== root.InputRoot) throw Error('IDENTITY_CHANGED');
    } });
    effects++;
  }
  invoke(window);
  parent = 201;
  assert.throws(() => invoke(window), /IDENTITY_CHANGED/);
  parent = 301;
  invoke(popup);
  bound = false;
  assert.throws(() => invoke(popup), /IDENTITY_CHANGED/);
  assert.equal(effects, 2);
});

for (const route of ['Return', 'Invoke']) test(route + ' resolves clipboard facts after waiting for quiet', () => {
  const run = body(native('DriverActions.cs'), 'object RunAction(');
  // Replay the production admission order. Copy shares the original editor HWND.
  const order = ['WaitForQuiet(', 'FocusedTarget(', 'RefuseClipboardTarget(node, plan)', 'clipboardWatch.Admit()'];
  for (const step of order) assert.ok(run.includes(step), step);
  order.sort((a, b) => run.indexOf(a) - run.indexOf(b));
  for (const changed of [false, true]) {
    let focus = 'Edit', label = 'OK', refused = false, sends = 0;
    for (const step of order) {
      if (step === 'WaitForQuiet(' && changed) {
        if (route === 'Return') focus = 'Copy';
        else label = 'Copy';
      }
      if (step === 'FocusedTarget(' && route === 'Return' && focus !== 'Edit') refused = true;
      if (step === 'RefuseClipboardTarget(node, plan)' && label !== 'OK') refused = true;
      if (step === 'clipboardWatch.Admit()' && !refused) sends++;
    }
    assert.equal(sends, changed ? 0 : 1);
  }
});
