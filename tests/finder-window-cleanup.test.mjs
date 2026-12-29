import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function fixture() {
  const source = { ObjC: { import() {} } };
  runInNewContext(readFileSync(new URL('../bench/real-fixture.js', import.meta.url), 'utf8'), source);
  const request = { bundle: 'com.apple.finder', mode: 'folder', target: '/scratch/sleight-bench/run/Files-12345678-0123456789abcdef',
    fixtureRoot: '/scratch/sleight-bench', token: 'Files-12345678-0123456789abcdef' };
  const windows = [
    { title: 'Files-12345678-0123456789abcdef', document: 'file:///scratch/sleight-bench/run/Files-12345678-0123456789abcdef' },
    { title: 'Created', document: 'file:///scratch/sleight-bench/run/Files-12345678-0123456789abcdef/Created' },
    { title: 'sleight-bench', document: 'file:///scratch/sleight-bench' },
    { title: 'Files-12345678-0123456789abcdef', document: '' },
    { title: 'sleight-bench', document: 'file:///owner/sleight-bench' },
    { title: 'sleight-bench', document: '' },
    { title: 'Files-12345678-0123456789abcdef', document: 'file:///scratch/sleight-bench-other/Files-12345678-0123456789abcdef' },
    { title: 'Files-12345678-0123456789abcdef', document: 'file:///scratch/sleight-bench/run/Files-12345678-0123456789abcdef' },
    { title: 'sleight-bench', document: 'file:///scratch/sleight-bench' },
    { title: 'Files-12345678-0123456789abcdef', document: '' },
  ];
  for (const window of windows) window.role = 'AXWindow';
  request.finderOwnership = { schema: 'finder-role-baseline-v1',
    baseline: windows.slice(4).map(reference => ({ reference, role: 'AXWindow' })), created: windows.slice(0, 4) };
  const closed = [], app = {};
  const api = {
    windows: () => windows.filter(w => !w.closed), equal: (a, b) => a === b,
    finderRole: w => w.role,
    text: (w, attr) => attr === 'AXDocument' ? w.document : attr === 'AXURL' ? w.url || '' : w.title,
    path: value => { try { return value.startsWith('file:') ? decodeURIComponent(new URL(value).pathname) : value.startsWith('/') ? value : null; } catch { return null; } },
    dialog: () => [], wait() {},
    closeButton(w, validate) { validate(); closed.push(w); w.closed = true; },
  };
  return { source, request, windows, closed, app, api,
    close() { return source.closeOwnedWindow(windows[0], request, app, api); } };
}

function boundFixture(title) {
  const f = fixture(), owned = f.windows[0];
  Object.assign(owned, { title, document: '', number: 71 });
  Object.assign(f.request.finderOwnership, { created: [owned], windowNumber: 71,
    baseline: f.windows.slice(1).map(reference => ({ reference, role: 'AXWindow' })) });
  f.api.windowNumber = window => window.number;
  f.api.exists = window => f.api.windows().includes(window);
  return f;
}

for (const name of ['renamed.txt', 'renamed.txt.txt']) {
  test(`Finder cleanup closes the newly opened ${name} Info window and confirms its removal`, () => {
    const f = fixture();
    const info = { title: `${name} Info`, role: 'AXWindow' };
    f.request.ownerAwayFile = '/test/owner-away';
    f.api.finderInfoAllowed = () => true;
    f.api.finderInfoWindow = () => true;
    f.api.finderInfoFolder = () => f.request.target;
    f.api.finderInfoFile = (root, base) => base === name ? `${root}/${base}` : null;
    f.windows.push(info);
    f.close();
    assert.deepEqual(f.closed, [...f.windows.slice(0, 4), info]);
    assert.ok(!f.api.windows().includes(info));
  });
}

for (const fault of ['foreign-file', 'foreign-breadcrumb', 'missing-breadcrumb', 'unverified-info-window',
  'duplicate-title', 'away-revoked', 'changed-title', 'unconfirmed-close']) {
  test(`Finder Get Info cleanup fails closed for ${fault}`, () => {
    const f = fixture();
    f.request.ownerAwayFile = '/test/owner-away';
    f.api.finderInfoAllowed = () => true;
    f.api.finderInfoWindow = () => fault !== 'unverified-info-window';
    f.api.finderInfoFolder = () => fault === 'foreign-breadcrumb' ? '/owner' : fault === 'missing-breadcrumb' ? null : f.request.target;
    f.api.finderInfoFile = (root, base) => base === 'renamed.txt' ? `${root}/${base}` : null;
    const info = { title: 'renamed.txt Info', role: 'AXWindow' };
    if (fault === 'foreign-file') info.document = 'file:///owner/renamed.txt';
    if (fault === 'duplicate-title') f.windows[4].title = info.title;
    f.windows.push(info);
    const press = f.api.closeButton;
    f.api.closeButton = (window, validate, baseline, app) => {
      if (window !== info) return press(window, validate);
      assert.equal(app, f.app, 'close button must be checked against the Finder PID');
      if (fault === 'away-revoked') f.api.finderInfoAllowed = () => false;
      if (fault === 'changed-title') window.title = 'private.txt Info';
      validate();
      assert.equal(fault, 'unconfirmed-close');
    };
    assert.throws(() => f.close(), /ownership unconfirmed|identity changed|still open/);
    assert.ok(f.api.windows().includes(info));
    assert.deepEqual(f.closed, f.windows.slice(0, 4));
  });
}

test('Finder Get Info breadcrumb binds every component and the startup volume', () => {
  const { source } = fixture();
  const breadcrumb = '\u200e Macintosh HD  ▸  private  ▸  var  ▸  folders  ▸  T  ▸  sleight-bench  ▸  Files-3af212f3-dd37252c7b35e07f ';
  assert.equal(source.finderInfoLocation(breadcrumb, 'Macintosh HD'), '/private/var/folders/T/sleight-bench/Files-3af212f3-dd37252c7b35e07f');
  for (const value of [breadcrumb.replace('Macintosh HD', 'Other Disk'), breadcrumb + ' ▸ ..',
    breadcrumb.replace(' ▸  T', ' ▸  /T'), breadcrumb.replace(' ▸  T', ' ▸ ')]) {
    assert.equal(source.finderInfoLocation(value, 'Macintosh HD'), null);
  }
});

for (const title of ['Archive', 'Created', 'Recents', 'Desktop']) {
  for (const recovery of [false, true]) test(`Finder ${recovery ? 'recovery' : 'cleanup'} closes a bound documentless owned window titled ${title}`, () => {
    const f = boundFixture(title), owned = f.windows[0];
    if (recovery) assert.equal(f.source.recoverSetup(owned, f.request, f.api, f.app, {}), 'closed retained fixture');
    else f.close();
    assert.deepEqual(f.closed, [owned]);
    assert.deepEqual(f.api.windows(), f.windows.slice(1), 'every unrecorded window stays open');
  });
}

for (const title of ['Archive', 'Created', 'Recents', 'Desktop']) {
  test(`Finder cleanup preserves a documentless unrecorded window titled ${title} with the bound number`, () => {
    const f = boundFixture(title), unrecorded = { ...f.windows[0] };
    f.windows.push(unrecorded);
    assert.throws(() => f.close(), /replacement window ownership unconfirmed/);
    assert.deepEqual(f.closed, [f.windows[0]]);
    assert.ok(f.api.windows().includes(unrecorded));
  });
}

for (const mutation of ['unrecorded', 'baseline', 'wrong-number', 'missing-number', 'missing-binding', 'zero-binding', 'fractional-binding']) {
  test(`Finder cleanup refuses a documentless window with ${mutation} ownership`, () => {
    const f = boundFixture('Archive');
    if (mutation === 'unrecorded') f.request.finderOwnership.created = [];
    if (mutation === 'baseline') f.request.finderOwnership.baseline.push({ reference: f.windows[0], role: 'AXWindow' });
    if (mutation === 'wrong-number') f.windows[0].number = 72;
    if (mutation === 'missing-number') delete f.windows[0].number;
    if (mutation === 'missing-binding') delete f.request.finderOwnership.windowNumber;
    if (mutation === 'zero-binding') f.request.finderOwnership.windowNumber = f.windows[0].number = 0;
    if (mutation === 'fractional-binding') f.request.finderOwnership.windowNumber = f.windows[0].number = 71.5;
    assert.throws(() => f.close(), /ownership unconfirmed|identity changed/);
    assert.deepEqual(f.closed, []);
  });
}

for (const metadata of ['document', 'url']) {
  test(`Finder cleanup refuses foreign ${metadata} on a bound window after navigation`, () => {
    const f = boundFixture('Archive');
    f.windows[0][metadata] = 'file:///owner/Archive';
    assert.throws(() => f.close(), /identity changed/);
    assert.deepEqual(f.closed, []);
  });
}

for (const mutation of ['creation-receipt', 'bound-number', 'foreign-document', 'foreign-url']) {
  test(`Finder cleanup rechecks documentless ownership at the close boundary after ${mutation} changes`, () => {
    const f = boundFixture('Created');
    f.api.closeButton = (window, validate) => {
      if (mutation === 'creation-receipt') f.request.finderOwnership.created = [];
      if (mutation === 'bound-number') window.number = 72;
      if (mutation === 'foreign-document') window.document = 'file:///owner/Created';
      if (mutation === 'foreign-url') window.url = 'file:///owner/Created';
      validate();
      assert.fail('pressed changed window');
    };
    assert.throws(() => f.close(), /identity changed/);
    assert.deepEqual(f.closed, []);
  });
}

test('Finder cleanup closes windows with creation receipts and preserves baseline windows at matching fixture paths', () => {
  const f = fixture();
  assert.equal(typeof f.source.closeFinderFixtureWindows, 'function', 'Finder enumeration cleanup is missing');
  f.close();
  assert.deepEqual(f.closed, f.windows.slice(0, 4));
  assert.deepEqual(f.api.windows(), f.request.finderOwnership.baseline.map(entry => entry.reference));
});

test('Finder cleanup presses only owned AXCloseButtons and preserves a baseline scroll area through the native adapter', () => {
  const f = fixture(), presses = [];
  f.windows[4].role = 'AXScrollArea';
  f.request.finderOwnership.baseline[0].role = 'AXScrollArea';
  f.source.ObjC.unwrap = value => value;
  f.source.ObjC.castRefToObject = value => value;
  f.source.Ref = () => [];
  const native = value => value;
  native.CFEqual = (a, b) => a === b;
  native.AXUIElementCopyAttributeValue = (element, attribute, output) => {
    const value = element[attribute] ?? null;
    output[0] = Array.isArray(value) ? { count: value.length, objectAtIndex: i => value[i] } : value;
    return 0;
  };
  native.AXUIElementPerformAction = (button, action) => {
    assert.equal(action, 'AXPress');
    presses.push(button);
    f.app.AXWindows = f.app.AXWindows.filter(w => w.AXCloseButton !== button);
    return 0;
  };
  native.AXUIElementGetPid = (_element, output) => { output[0] = 735; return 0; };
  f.request.ownerAwayFile = '/test/away';
  const infoFile = `${f.request.target}/renamed.txt`;
  native.NSFileType = 'NSFileType';
  native.NSFileManager = { defaultManager: {
    fileExistsAtPath: name => name === f.request.ownerAwayFile,
    attributesOfItemAtPathError: path => path === infoFile ? { objectForKey: () => 'NSFileTypeRegular' } : null,
  } };
  native.NSThread = { sleepForTimeInterval() {} };
  native.NSURL = {
    fileURLWithPath: path => ({ absoluteString: `file://${path}`, getResourceValueForKeyError: output => { output[0] = 'Macintosh HD'; return true; } }),
    URLWithString: value => ({ isNil: () => false, isFileURL: value.startsWith('file:'),
      URLByResolvingSymlinksInPath: { path: decodeURIComponent(new URL(value).pathname) } }),
  };
  f.source.$ = native;
  for (const w of f.windows) Object.assign(w, { AXRole: w.role, AXDocument: w.document, AXTitle: w.title, AXCloseButton: {} });
  const breadcrumb = `\u200e Macintosh HD  ▸  ${f.request.target.slice(1).split('/').join('  ▸  ')} `;
  const info = { AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXIdentifier: 'Info', AXTitle: 'renamed.txt Info',
    AXCloseButton: { AXRole: 'AXButton' }, AXChildren: [{ AXRole: 'AXScrollArea', AXChildren: [{ AXRole: 'AXGroup',
      AXChildren: [{ AXRole: 'AXStaticText', AXIdentifier: 'Where Value', AXValue: breadcrumb }] }] }] };
  f.app.AXWindows = [...f.windows, info];
  const api = f.source.nativeAX({ cleanup: true }, { check() {}, emit() {}, now: () => 0 });
  f.source.closeOwnedWindow(f.windows[0], f.request, f.app, api);
  assert.deepEqual(presses, [...f.windows.slice(0, 4), info].map(w => w.AXCloseButton));
  assert.deepEqual(f.app.AXWindows, f.windows.slice(4));
});

test('an already closed retained Finder window does not prevent sibling fixture cleanup', () => {
  const f = fixture();
  f.windows[0].closed = true;
  f.close();
  assert.deepEqual(f.closed, f.windows.slice(1, 4));
});

test('Finder cleanup recognizes AXURL metadata when AXDocument is absent', () => {
  const f = fixture();
  const window = { role: 'AXWindow', title: 'Other fixture folder', document: '', url: 'file:///scratch/sleight-bench/run/Created' };
  const baseline = { ...window };
  f.windows.push(window, baseline);
  f.request.finderOwnership.created.push(window);
  f.request.finderOwnership.baseline.push({ reference: baseline, role: 'AXWindow' });
  f.close();
  assert.ok(window.closed, 'AXURL fixture window was left open');
  assert.equal(baseline.closed, undefined, 'AXURL location alone must not authorize a close');
});

for (const conflict of ['document', 'url']) test(`Finder cleanup refuses a conflicting ${conflict} even with a matching unique title`, () => {
  const f = fixture();
  f.windows[0].url = f.windows[0].document;
  f.windows[0][conflict] = 'file:///owner/private';
  assert.throws(() => f.close(), /identity changed/);
  assert.deepEqual(f.closed, []);
});

for (const metadata of ['document', 'url']) test(`Finder cleanup rechecks ${metadata === 'url' ? 'AXURL' : 'AXDocument'} identity at the AX press boundary`, () => {
  const f = fixture();
  if (metadata === 'url') { f.windows[0].url = f.windows[0].document; f.windows[0].document = ''; }
  f.api.closeButton = (w, validate) => { w[metadata] = 'file:///owner/Files-12345678-0123456789abcdef'; validate(); assert.fail('pressed changed window'); };
  assert.throws(() => f.close(), /identity changed/);
  assert.equal(f.closed.length, 0);
});

for (const [failure, expected, description] of [
  ['dialog', /dialog/, 'dialogs'], ['inventory', /inventory unavailable/, 'unavailable inventories'], ['stays', /still open/, 'windows that stay listed'],
]) test(`Finder cleanup refuses ${description} after creation ownership is established`, () => {
    const f = fixture();
    if (failure === 'dialog') f.api.dialog = () => [{ category: 'permission' }];
    if (failure === 'inventory') f.api.windows = () => { throw Error('inventory unavailable'); };
    if (failure === 'stays') f.api.closeButton = (_w, validate) => validate();
    assert.throws(() => f.close(), expected);
    assert.equal(f.closed.length, 0);
});

test('Finder cleanup refuses matching fixture paths without a creation receipt', () => {
  const f = fixture();
  delete f.request.finderOwnership;
  assert.throws(() => f.close(), /ownership unconfirmed/);
  assert.deepEqual(f.closed, []);
  assert.equal(f.api.windows().length, f.windows.length);
});

test('Finder cleanup preserves an unreceipted extra window even at the exact target path', () => {
  const f = fixture(), extra = { ...f.windows[0] };
  f.windows.push(extra);
  assert.throws(() => f.close(), /replacement window ownership unconfirmed/);
  assert.deepEqual(f.closed, f.windows.slice(0, 4));
  assert.ok(f.api.windows().includes(extra));
});

test('Finder cleanup refuses a retained reference that belongs to the baseline', () => {
  const f = fixture();
  f.request.finderOwnership.baseline.push({ reference: f.windows[0], role: 'AXWindow' });
  assert.throws(() => f.close(), /ownership unconfirmed/);
  assert.deepEqual(f.closed, []);
});

for (const document of ['file:///owner/Files-12345678-0123456789abcdef', 'file:///scratch/sleight-bench-other/Files-12345678-0123456789abcdef', ''])
  test(`Finder creation ownership still requires fixture location (${document || 'wrong title without a path'})`, () => {
    const f = fixture();
    Object.assign(f.windows[0], { document, title: document ? 'Files-12345678-0123456789abcdef' : 'sleight-bench' });
    assert.throws(() => f.close(), /identity changed/);
    assert.deepEqual(f.closed, []);
  });
