import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { readyDriver, runDriver } from './fixtures/ready-driver.mjs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';
import { plainWebRevealPress } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import selects from './fixtures/gsel1-safari-selects.json' with { type: 'json' };
import gsel2 from './fixtures/gsel2-safari-selects.json' with { type: 'json' };
import gsel3 from './fixtures/gsel3-safari-selects.json' with { type: 'json' };
import gsel4 from './fixtures/gsel4-safari-selects.json' with { type: 'json' };
import gclk1 from './fixtures/gclk1-firefox-survey.json' with { type: 'json' };
import grev1 from './fixtures/grev1-firefox-reveal.json' with { type: 'json' };

const bounds = { x: 0, y: 0, width: 1280, height: 900 };
const binding = { windowId: '7', processStart: '1.2' };
const nonce = 'a'.repeat(64);
function request(id, method, params = {}) {
  return { protocol: 'sleight.driver/1', platform: 'darwin', nonce, id, method,
    params: { ...binding, ...params } };
}

const read = () => request(1, 'getAXState');
const click = (args, extra) => request(2, 'click', { readId: 1, read: 'full', settleCapMs: 40, args, ...extra });
const scrollAction = { actions: ['AXShowMenu', 'AXScrollToVisible'],
  actionDescriptions: { AXShowMenu: 'show menu', AXScrollToVisible: 'AXScrollToVisible' } };

// Class I from the E5 bank's transcripts. Recorded rows provide the AX role,
// name, state, secondary actions, and click address. Frame movement is injected.
const controls = [
  { slot: 'Safari Size guide T59/T61/T68', app: 'Safari', bundleId: 'com.apple.Safari', number: 27, AXRole: 'AXButton',
    AXTitle: 'Size guide', AXExpanded: false, labelRetry: true },
  { slot: 'Firefox Size guide T48/T50/T57', app: 'Firefox', bundleId: 'org.mozilla.firefox', number: 50, AXRole: 'AXButton',
    AXTitle: 'Size guide', labelRetry: true },
  { slot: 'Safari German T141/T272/T296', app: 'Safari', bundleId: 'com.apple.Safari', number: 51, AXRole: 'AXStaticText',
    AXTitle: 'German', AXSelected: false, selectable: true, AXExpanded: false, labelRetry: true },
  { slot: 'Firefox time zone T31/T58', app: 'Firefox', bundleId: 'org.mozilla.firefox', number: 114, AXRole: 'AXComboBox',
    AXTitle: 'Time zone', AXExpanded: false, AXValue: 'UTC', settable: true },
];

function fixture({ app, bundleId, number, slot, labelRetry, ...attrs }, extra = {}) {
  const target = { ...scrollAction, pid: 42, key: 'target', frame: { x: 20, y: 920, width: 60, height: 22 },
    children: [], ...attrs, ...extra.target };
  const content = { AXRole: extra.surfaceRole ?? 'AXWebArea', frame: bounds, pid: 42,
    children: [{ AXRole: extra.ancestorRole ?? 'AXGroup', frame: bounds, pid: 42,
    children: [...extra.mode === 'changed-sibling-consent' ? [{
      // E5 Firefox checkout tool use 34, row 124. The replacement is row 125.
      AXRole: 'AXButton', AXTitle: 'Only essential', key: 'consent-sibling', frame: bounds,
      pid: 42, children: [],
    }] : [], target] }] };
  let children = [content];
  if (extra.scrollArea) {
    // E5 Safari Size guide T59 and T119. Row 34 is a native scroll bar
    // alongside the web area, under row 6. Its only printed change is 0 to 1.
    const bar = { ...scrollAction, AXRole: 'AXScrollBar', AXExpanded: false, AXValue: 0, settable: true,
      pid: 42, key: 'scrollbar', frame: bounds, children: [] };
    const area = { AXRole: 'AXScrollArea', frame: bounds, pid: 42, children: [content] };
    if (extra.mode === 'outside-ancestor-bar') children = [area, bar];
    else { area.children.push(bar); children = [area]; }
  }
  return { recordedNumber: number, mode: extra.mode, apps: [{ id: bundleId, name: app, pid: 42, processStart: '1.2' }],
    windows: [{ ...binding, bounds, pid: 42, bundleId, app, title: 'Fixture', onScreen: true, layer: 0, hidden: false }],
    trees: { 7: { AXRole: 'AXWindow', AXTitle: 'Fixture', frame: bounds, AXFullScreen: false, AXMinimized: false,
      children } } };
}

const gclk1Label = JSON.parse(gclk1.transcript['53'].match(/label: ("[^"]+")/)[1]);
const gclk1Number = Number(gclk1.transcript['62'].find(line => line.endsWith(gclk1Label)).trim().split(' ')[0]);
const [webX, webY, webWidth, webHeight] = gclk1.trace['134'].msg.frames[0];
const gclk1Viewport = { x: webX, y: webY, width: webWidth, height: webHeight };
const gclk1VisiblePoint = [324, 502.5];

function gclk1ClickFixture({ safari = false, canReveal = true, onScreen = false, clipAfterPlan = false } = {}) {
  const window = gclk1.trace['127'].windowBounds;
  // The recording captures the viewport and resulting chrome focus. The
  // target's two positions are synthetic, one on either side of the edge.
  const chromeY = gclk1Viewport.y - 39;
  const visibleFrame = { x: 294, y: 491.5, width: 60, height: 22 };
  const target = { frame: onScreen ? visibleFrame : { ...visibleFrame, y: chromeY - 11 } };
  if (!canReveal) target.actions = [];
  const control = { ...controls[safari ? 0 : 1], number: gclk1Number, AXRole: 'AXImage',
    AXTitle: undefined, AXDescription: gclk1Label };
  const data = fixture(control, { target, scrollArea: true });
  const root = data.trees[7], [scroller] = root.children;
  const [web] = scroller.children;
  root.pid = 42;
  root.frame = data.windows[0].bounds = window;
  // Either clipping ancestor can establish the offscreen case on its own.
  scroller.frame = safari ? window : gclk1Viewport;
  web.frame = safari ? gclk1Viewport : window;
  if (clipAfterPlan) (safari ? web : scroller).key = 'gclk1-clip-after-plan';
  data.surveyRevealFrame = visibleFrame;
  data.gclk1ChromePoint = [324, chromeY];
  return data;
}

// E5 normal T21 and slow T14 show a focused, collapsed Region. The passing
// engine fixture in compound-recordings.json rows 12 and 23 supplies the
// option names. The fake provider supplies the primary action and owner edge.
function popupFixture({ title = 'Region', mode, press = true } = {}) {
  const region = title === 'Region';
  const number = region ? 13 : 16;
  const select = { ...controls[0], number, AXRole: 'AXPopUpButton', AXTitle: title, AXExpanded: false,
    AXEnabled: true, AXFocused: true, AXValue: region ? 'Choose a region' : 'Choose a workshop' };
  const item = (AXTitle, AXIdentifier) => ({ AXRole: 'AXMenuItem', AXTitle, AXIdentifier, pid: 42, actions: ['AXPress'], children: [] });
  const option = region ? 'Coast' : 'Harbor workshop';
  return { ...fixture(select, { mode, target: { frame: bounds,
    actions: [...scrollAction.actions, ...press ? ['AXPress'] : []] } }),
    popup: { AXRole: 'AXMenu', AXExpanded: true, pid: 42, children: [item(option, 'option'), ...mode === 'popup-sibling-state' ? [item('Forest', 'sibling')] : []] },
    contextMenu: { AXRole: 'AXMenu', AXExpanded: true, AXIdentifier: 'SafariContextMenu', pid: 42,
      children: [item('Back', 'WKMenuItemIdentifierGoBack'), item('Reload Page', 'safariMenuItemIdentifierReloadIgnoringUnifiedField')] },
    option };
}

function detachedRegionFixture(mode, placeholderMutation) {
  // speed3-verbs/cc-haiku-cc-dropdown-safari-G-r1/transcript.jsonl:17 and :21,
  // rows 1–23. gsm1-live trace-18689.jsonl:57,77 records no menu parent
  // sample and a positive item-to-menu parent check. PIDs and the action
  // sink are fixture plumbing. Twin and closed states are test mutations.
  const data = fixture({ ...controls[0], number: 13, AXRole: 'AXPopUpButton', AXTitle: 'Region',
    AXExpanded: false, AXValue: 'Choose a region' }, { mode, target: {
    frame: { x: 90, y: 105, width: 160, height: 24 }, actions: ['AXPress'],
  } });
  const node = (AXRole, children = [], attributes = {}) => ({ AXRole, pid: 42, frame: bounds, children, ...attributes });
  const group = children => node('AXGroup', children, { AXExpanded: false });
  const label = AXValue => node('AXStaticText', [], { AXValue, AXExpanded: false });
  const root = data.trees[7];
  const target = root.children[0].children[0].children[0];
  root.pid = 42;
  root.children = [node('AXSplitGroup', [
    node('AXSplitter', [], { AXEnabled: false, AXExpanded: false, AXValue: -1, settable: true }),
    node('AXTabGroup', [node('AXGroup', [node('AXGroup', [node('AXScrollArea', [
      node('AXWebArea', [group([
        node('AXHeading', [], { AXTitle: 'Workshop assignment', AXValue: 1, AXExpanded: false }),
        label('Workshop assignment'), group([label('Region '), target]),
        group([label('Workshop '), node('AXPopUpButton', [], { AXTitle: 'Workshop', AXEnabled: false,
          AXExpanded: mode === 'detached-two-expanded-controls', AXValue: 'Choose a region first' })]),
        group([node('AXButton', [], { AXTitle: 'Save workshop', AXEnabled: false, AXExpanded: false })]), group([]),
      ])], { AXExpanded: false }),
    ], { AXExpanded: false })])], { key: 'browser-view', AXIdentifier: 'BrowserView?IsPageLoaded=true&WebViewProcessID=80564' })]),
  ])];
  const options = ['Choose a region', 'Coast', mode === 'twin-detached-option' ? 'Coast' : 'Forest'];
  data.detachedPopup = true;
  data.popup = node('AXMenu', options.map((AXTitle, index) => node('AXMenuItem', [], { AXTitle,
    AXIdentifier: '_popUpItemAction:', AXSelected: index === 0, selectable: true, AXExpanded: false,
    AXEnabled: true, actions: ['AXPress'], detachedOption: true })),
  { key: 'detached-menu', frame: { x: 90, y: 102, width: 180, height: 75 },
    actions: ['AXCancel'], actionDescriptions: { AXCancel: 'cancel' } });
  if (mode === 'detached-empty-echo') {
    const children = placeholderMutation === 'has-option' ? [structuredClone(data.popup.children[1])] : [];
    const actions = placeholderMutation === 'extra-action' ? ['AXCancel', 'AXPress'] : ['AXCancel'];
    target.children = [node('AXMenu', children, {
      AXExpanded: false, key: 'empty-echo', actions, actionDescriptions: { AXCancel: 'cancel' },
    })];
  }
  if (mode === 'detached-list-before' || mode === 'detached-list-live') {
    root.children.push(node('AXList', [node('AXRow', [], { AXTitle: 'Workshop' })],
      { key: 'workshop-list', AXExpanded: mode === 'detached-list-before' }));
  }
  return data;
}

function recordedCountry(placeholderControl) {
  const data = detachedRegionFixture('detached-empty-echo');
  const host = data.trees[7].children[0].children[1].children[0];
  const target = host.children[0].children[0].children[0].children[0].children[2].children[1];
  const country = gsel2.country.before.find(line => line.includes('32 pop up button'));
  [, target.AXTitle, target.AXValue] = country.match(/\) (.*), Value: (.*)$/);
  data.popup.children = gsel2.country.open.filter(line => line.includes(' menu item ')).map((line, index) => ({
    ...data.popup.children[0], AXTitle: line.match(/\) (.*), ID:/)[1], AXSelected: index === 0,
  }));
  data.placeholderControl = placeholderControl;
  if (placeholderControl === 'changed-subrole') target.children[0].AXSubrole = 'AXFixtureOldSubrole';
  return data;
}

function recordedSelect(slot, control) {
  const placeholder = slot.opener !== 'Region';
  const data = detachedRegionFixture(placeholder ? 'detached-empty-echo' : 'detached-host-parent');
  const host = data.trees[7].children[0].children[1].children[0];
  const target = host.children[0].children[0].children[0].children[0].children[2].children[1];
  const opener = slot.before.find(line => line.includes(' pop up button '));
  [, target.AXTitle, target.AXValue] = opener.match(/\) (.*), Value: (.*)$/);
  data.popup.children = slot.after.filter(line => line.includes(' menu item ')).map(line => ({
    ...data.popup.children[0], AXTitle: line.match(/\) (.*), ID:/)[1], AXSelected: line.includes('(selected,'),
  }));
  const hostRow = slot.before.find(line => line.includes(' ID: BrowserView?'));
  if (hostRow) host.AXIdentifier = hostRow.split(' ID: ')[1];
  data.placeholderControl = control;
  if (control === 'changed-subrole') target.children[0].AXSubrole = 'AXFixtureOldSubrole';
  if (placeholder && control === 'hidden-secondary') {
    target.children[0].actions.push('AXScrollToVisible');
    target.children[0].actionDescriptions.AXScrollToVisible = 'AXScrollToVisible';
  }
  if (placeholder && control === 'hidden-press') target.children[0].actions.push('AXPress');
  return data;
}

function recordedGsel4Select(slot, { control, mode, parent } = {}) {
  const data = recordedSelect(slot, control);
  const host = data.trees[7].children[0].children[1].children[0];
  const target = host.children[0].children[0].children[0].children[0].children[2].children[1];
  const [before, after] = slot.maps;
  const row = (map, index) => map.nodes.find(node => node.index === index);
  const hostRow = slot.after.find(line => line.includes(' ID: BrowserView?'));
  host.AXIdentifier = hostRow.split(' ID: ')[1];
  assert.equal(row(after, 4).role, 'AXGroup');
  assert.equal(row(before, slot.openerIndex).role, 'AXPopUpButton');
  assert.equal(row(after, slot.menuIndex).role, 'AXMenu');
  target.actions = row(before, slot.openerIndex).actions;
  data.popup.actions = row(after, slot.menuIndex).actions;
  assert.equal(row(after, slot.menuIndex).parent, 4);
  const items = after.nodes.filter(node => node.parent === slot.menuIndex);
  assert.equal(items.length, data.popup.children.length);
  for (const [index, item] of items.entries()) {
    const treeRow = slot.after.find(line => line.trimStart().startsWith(`${item.index} menu item `));
    assert.ok(treeRow.includes(data.popup.children[index].AXTitle));
    assert.equal(item.role, 'AXMenuItem');
    data.popup.children[index].AXEnabled = item.enabled;
    data.popup.children[index].AXSelected = item.selected;
  }
  if (slot.placeholderIndex !== null) {
    const prior = row(before, slot.placeholderIndex), current = row(after, slot.placeholderIndex);
    assert.deepEqual([prior.role, prior.parent, prior.subrole], ['AXMenu', slot.openerIndex, current.subrole]);
    assert.deepEqual([current.role, current.parent], ['AXMenu', slot.openerIndex]);
    assert.deepEqual(prior.actions, current.actions);
    target.children[0].actions = [...prior.actions];
    if (control === 'duplicate-raw-action') target.children[0].actions.push('AXPress');
    if (control === 'changed-actions-in-map') data.placeholderLiveActions = prior.actions;
    if (control === 'live-action-superset') data.placeholderLiveActions = [...prior.actions, 'AXPick'];
    target.children[0].AXSubrole = prior.subrole ?? '';
    Object.assign(target.children[0].actionDescriptions, scrollAction.actionDescriptions);
  }
  if (mode) data.mode = mode;
  data.popupParentMode = parent ?? 'detached-host-parent';
  return data;
}
const showMenu = target => request(2, 'performSecondaryAction', { readId: 1, read: 'full', settleCapMs: 0, args: [target, 'show menu'] });
const chooseItem = id => request(3, 'click', { readId: 2, read: 'full', settleCapMs: 0, args: [{ id }] });

async function buildFixture(root) {
  let source = macDriverSource().replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
  const handle = 'func handle(_ request: DriverRequest, announceNewWindows: Bool = true) throws -> DriverObject {';
  assert.equal(source.split(handle).length, 2);
  source = source.replace(handle, handle + '\n        gateEffectRequest = request\n        defer { gateEffectRequest = nil }');
  const fixtureAttributes = 'var result = fake.filter { names.contains($0.key) }';
  // Keep the retained handle, but expose the frame changed by updateNode
  // when the gate delivers AXScrollToVisible to the fake provider.
  const frame = 'if let frame = fake?["frame"] as? DriverObject {';
  assert.equal(source.split(frame).length, 2);
  source = source.replace(frame, `
        if fake?["key"] as? String == "target", actions.contains(where: { $0.hasPrefix("AXScrollToVisible:") }),
           let root = (core.inventory.fixture?["trees"] as? DriverObject)?["7"] as? DriverObject,
           let live = liveNode("target", in: DriverNode(fake: root, path: "7")),
           let box = driverRect(live.fake?["frame"]) { return box }
        ${frame}`);
  assert.equal(source.split(fixtureAttributes).length, 2);
  source = source.replace(fixtureAttributes, fixtureAttributes + `
            if fixture["recordedGroupHit"] != nil, names.contains(kAXParentAttribute),
               let parent = liveGroupParent(path) { result[kAXParentAttribute] = parent }
            if mode == "d131-late-second-page", request.isAction, deadline != nil,
               fake["key"] as? String == "d131-tab-group", names.contains(kAXChildrenAttribute) {
                let children = fake["children"] as! [DriverObject]
                result[kAXChildrenAttribute] = children + [["AXRole": "AXWebArea", "pid": 42, "children": [DriverObject]()]]
            }
            // D126 after the live hit: the tab group's enclosing group reads as a payment once the preflight is done.
            if mode == "d126-late-payment-description", request.isAction, deadline != nil, d126PreflightRead,
               fake["key"] as? String == "d126-group", names.contains(kAXDescriptionAttribute) {
                result[kAXDescriptionAttribute] = "Confirm payment"
            }
            if request.isAction, deadline != nil, names.contains(kAXChildrenAttribute),
               fake["key"] as? String == "browser-view", let live = liveFixtureChildren("browser-view") {
                result[kAXChildrenAttribute] = live
            }
            if request.isAction, deadline != nil, names.contains(kAXChildrenAttribute) {
                let key = fake["key"] as? String
                let page: DriverObject = ["AXRole": "AXWebArea", "pid": 42, "children": [DriverObject]()]
                if mode == "d131-late-nested-page", key == "d131-web-area" {
                    result[kAXChildrenAttribute] = (fake["children"] as! [DriverObject]) + [page]
                }
                if mode == "d131-late-sibling-page", key == "d131-window" {
                    let branch: DriverObject = ["AXRole": "AXTabGroup", "pid": 42, "children": [page]]
                    result[kAXChildrenAttribute] = (fake["children"] as! [DriverObject]) + [branch]
                }
                if mode == "d131-retained-sibling-page", key == "d131-window" {
                    let children = fake["children"] as! [DriverObject]
                    result[kAXChildrenAttribute] = children.filter { $0["key"] as? String != "second-page" }
                }
                if mode == "d131-toolbar-reparent", key == "d131-view" {
                    // The upward path saw a group. The downward provider now
                    // gives the same page objects beneath a toolbar.
                    var parent = (fake["children"] as! [DriverObject])[0]
                    parent["AXRole"] = "AXToolbar"
                    result[kAXChildrenAttribute] = [parent]
                }
            }
  `);
  const readEpoch = 'let textInputEpoch = person.textInputEpoch()';
  const readEntry = 'publishObservation: ((DriverReadMap) -> Bool)? = nil, ordinaryRows: Bool = false,\n' +
    '                  cutList: DriverRowSample? = nil) throws -> DriverObject {\n        ' + readEpoch;
  assert.equal(source.split(readEntry).length, 2);
  source = source.replace(readEntry, readEntry + '\n        applySafariChoice()');
  const pidSample = 'func pid(sample: DriverWindowCensus.Entry? = nil) -> pid_t? {';
  assert.equal(source.split(pidSample).length, 2);
  source = source.replace(pidSample, pidSample + `
        if mode == "detached-pid-mismatch", fixtureCall == 4, fake?["AXTitle"] as? String == "Coast" { return 99 }`);
  // The fixture provider normally equates window membership with PID. Model
  // a live AXParent walk that cannot reach the window through this menu.
  const fakeBelongs = 'if fake != nil { return self.pid().map { $0 == pid_t(pid) } ?? true }';
  assert.equal(source.split(fakeBelongs).length, 2);
  source = source.replace(fakeBelongs, 'if fake?["detachedOption"] as? Bool == true { return false }\n        ' + fakeBelongs);
  const at = source.lastIndexOf('\ndriverMain()');
  assert.ok(at > 0);
  const swift = join(root, 'fixture.swift'), binary = join(root, 'fixture');
  await writeFile(swift, source.slice(0, at) + '\n' +
    await readFile(new URL('./fixtures/gwc1-person-clock.swift', import.meta.url), 'utf8') + '\n' +
    await readFile(new URL('./fixtures/gwc1-web-controls.swift', import.meta.url), 'utf8'));
  const compile = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), swift, '-o', binary],
    { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
  assert.equal(compile.status, 0, compile.stderr);
  return binary;
}

describe('GWC1 banked web controls through native action registration', { skip: process.platform !== 'darwin' }, () => {
  let root, binary;
  before(async () => {
    root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gwc1-')));
    binary = await buildFixture(root);
  }, { timeout: 300000 });
  after(() => root && rm(root, { recursive: true, force: true }));

  // Register all cases up front. A slow bank replay cannot cancel later client tests.
  const scenario = (name, fn) => test(name, { timeout: 300000 }, fn);
  const clientTest = (name, fn) => test(name, { timeout: 60000 }, fn);
  const run = async (data, requests, recordDirectory = '') => {
    const child = await runDriver(console.log, binary, [], requests, { budget: 30000, timeout: 10000, setup: data,
      env: { ...process.env, SLEIGHT_GLIDE_RECORD_AX: recordDirectory } });
    assert.equal(child.status, 0, child.detail + child.stderr);
    const responses = child.rows;
    assert.equal(responses.length, requests.length, child.detail);
    responses.at(-1).diagnostics = child.stderr.split('\n').map(refusalDiagnostic).filter(Boolean);
    return responses;
  };
  for (const [selector, kind] of [[{ label: gclk1Label }, 'label'], [gclk1Number, 'number']]) {
    scenario(`GCLK1 Firefox ${kind}: reveal the recorded star and click its moved midpoint`, async () => {
      const [initial, reply] = await run(gclk1ClickFixture(), [read(), click([selector])]);
      assert.deepEqual(reply.actions, ['AXScrollToVisible:' + gclk1Label]);
      assert.deepEqual(reply.downPoint, gclk1VisiblePoint);
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.equal(reply.posts, 2);
      assert.equal(reply.result.window.pid, initial.result.window.pid);
    });
  }
  scenario(`GCLK1 Firefox: send an on-screen click without revealing`, async () => {
    const [, reply] = await run(gclk1ClickFixture({ onScreen: true }),
      [read(), click([gclk1Number])]);
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.deepEqual(reply.actions, []);
    assert.equal(reply.posts, 2);
    assert.deepEqual(reply.downPoint, gclk1VisiblePoint);
  });

  // strip2 F7: an unreadable clip frame on the target's web ancestry used to refuse with TARGET_CHANGED
  // step=web-viewport. The click now goes ahead at the target's own frame.
  scenario('GCLK1 Firefox: an unreadable web clip frame does not refuse the click', async () => {
    const data = gclk1ClickFixture({ onScreen: true });
    const [scroller] = data.trees[7].children;
    scroller.frame = { x: 0, y: 0, width: 0, height: 0 };
    const [, reply] = await run(data, [read(), click([gclk1Number])]);
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.notEqual(reply.error?.message, 'TARGET_CHANGED step=web-viewport');
    assert.equal(reply.posts, 2);
  });

  const survey = (readFileSync(new URL('./fixtures/gscr1-firefox-survey.jsonl', import.meta.url), 'utf8'))
    .trim().split('\n').map(JSON.parse);
  const surveyReply = survey.find(row => row.source === 'transcript.jsonl' && row.line === 48);
  const surveyActions = survey.find(row => row.source === 'speed3-direct2/transcript.jsonl');
  const wheel = survey.find(row => row.native?.call === 141).native;
  const surveyTargets = [...survey[0].call.code.matchAll(/app\.click\((\d+)\)/g)].map(match => Number(match[1]));
  const surveyFixture = (number, mode, targetRole, label, field) => {
    const viewport = { x: wheel.frames[1][0], y: wheel.frames[1][1], width: wheel.frames[1][2], height: wheel.frames[1][3] };
    const window = { ...viewport, y: 33, height: 854 };
    const data = fixture({ ...controls[1], number, AXRole: targetRole, AXTitle: undefined, [field]: label }, {
      mode,
      target: { actions: mode === 'unlisted-reveal' ? [] : scrollAction.actions,
        frame: { x: 294, y: 990, width: 60, height: 22 } },
    });
    const root = data.trees[7], [web] = root.children;
    root.pid = 42;
    root.frame = data.windows[0].bounds = window;
    web.frame = viewport;
    root.children = mode === 'no-scroller' ? [web] : [{
      AXRole: 'AXScrollArea', pid: mode === 'foreign-scroller' ? 99 : 42, frame: viewport,
      children: [web],
    }];
    // The native trace records the scroller frame and sampled wheel point.
    // The target's off-window and revealed frames are controlled fixture data.
    data.surveyRevealFrame = { x: 294, y: mode === 'outside-scroller' ? 50 : 491.5, width: 60, height: 22 };
    return data;
  };
  assert.match(surveyReply.lines[1], /INVALID_PARAMS.*Target is outside the window/);
  assert.ok(surveyReply.lines.some(line => /^\s*28 scroll area$/.test(line)));
  for (const [number, role, label, field, selector] of [
    [surveyTargets[0], 'AXImage', '2 stars', 'AXDescription', { label: '2 stars' }],
    [surveyTargets[1], 'AXRadioButton', 'No', 'AXTitle', surveyTargets[1]],
  ]) {
    assert.ok(surveyActions.lines.some(line => line.trim().startsWith(number + ' ') &&
      line.includes(label) && line.endsWith('AXScrollToVisible')));
    scenario(`GSCR1: reveal and click survey row ${number}`, async () => {
      const [initial, reply] = await run(surveyFixture(number, 'move', role, label, field), [read(), click([selector])]);
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.deepEqual(reply.actions, ['AXScrollToVisible:' + label]);
      assert.deepEqual(reply.downPoint, gclk1VisiblePoint);
      assert.equal(reply.posts, 2);
      assert.equal(reply.result.window.windowId, initial.result.window.windowId);
    });
  }
  for (const mode of ['foreign-scroller']) {
    scenario(`GSCR1: ${mode} sends no click`, async () => {
      const number = surveyTargets[0];
      const [, reply] = await run(surveyFixture(number, mode, 'AXImage', '2 stars', 'AXDescription'),
        [read(), click([number], mode === 'stale-survey-read' ? { readId: 0 } : {})]);
      assert.equal(reply.posts, 0, JSON.stringify(reply));
      assert.deepEqual(reply.actions, []);
      assert.equal(reply.readAtDown, 0);
    });
  }

  for (const control of controls) {
    scenario(control.slot + ' reveals the recorded control once before clicking', async () => {
      for (const address of [control.number, ...control.labelRetry ? [{ label: control.AXTitle }] : []]) {
        const [, reply] = await run(fixture(control), [read(), click([address])]);
        assert.equal(reply.ok, true, JSON.stringify(reply));
        assert.deepEqual(reply.actions, ['AXScrollToVisible:' + control.AXTitle]);
        assert.deepEqual(reply.downPoint, [50, 51]);
        assert.equal(reply.posts, 2);
      }
    });
    scenario(control.slot + ' refuses its malformed neighbor before either step', async () => {
      const [, reply] = await run(fixture(control, { target: { frame: bounds } }), [read(), click([control.number, { modifier: 'shift' }])]);
      assert.equal(reply.error?.code, 'INVALID_PARAMS', JSON.stringify(reply));
      assert.equal(reply.error?.message, 'Unknown click options.');
      assert.deepEqual(reply.actions, []);
      assert.equal(reply.posts, 0);
    });
  }
  for (const slow of [false, true]) {
    for (const title of ['Region', 'Workshop']) {
      scenario(`Safari ${slow ? 'slow' : 'normal'} ${title} opens its own popup and selects the observed option`, async () => {
        const data = popupFixture({ title });
        for (const open of [click([data.recordedNumber]), showMenu(data.recordedNumber)]) {
          const [, opened, chosen] = await run(data, [read(), open, chooseItem('option')]);
          assert.equal(opened.ok, true, JSON.stringify(opened));
          assert.match(opened.result.text, new RegExp(`menu item .*?${data.option}`));
          assert.doesNotMatch(opened.result.text, /SafariContextMenu/);
          assert.equal(chosen.ok, true, JSON.stringify(chosen));
          assert.match(chosen.result.text, new RegExp(`Value: ${data.option}`));
          assert.deepEqual(chosen.actions, ['AXPress:' + title, 'AXPress:' + data.option]);
          assert.equal(chosen.posts, 0);
        }
      });
    }
  }
  scenario('GVA1 verifies the recorded Region popup after a sibling selection change', async () => {
    const data = popupFixture({ mode: 'popup-sibling-state' });
    const calls = [read(), click([data.recordedNumber]), chooseItem('option')];
    const reply = (await run(data, calls)).at(-1);
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.deepEqual(reply.actions, ['AXPress:Region', 'AXPress:Coast']);
    assert.equal(reply.result.delivery, 'sent-unverified');
  });
  scenario('D131 admits the recorded Safari page beneath its tab group', async () => {
    for (const [data, title] of [[detachedRegionFixture('detached-host-parent'), 'Region'], [recordedCountry(), 'Country']]) {
      const [shown, opened] = await run(data, [read(), click([13])]);
      assert.match(shown.result.text, /^\t\t3 tab group$/m);
      assert.match(shown.result.text, /^\t{6}7 web area/m);
      assert.equal(opened.ok, true, JSON.stringify(opened));
      assert.deepEqual(opened.actions, [`AXPress:${title}`]);
      assert.equal(opened.posts, 0);
    }
  });
  for (const [mode, refusal] of [['detached-host-parent', null],
    ['closed-before-option', 'STALE_ELEMENT'], ['reordered-before-option', 'STALE_ELEMENT'],
    ['detached-parent-read-error', null]]) {
    scenario('Safari recorded detached Region menu ' + (mode ?? 'presses Coast once'), async () => {
      const [before, opened, fresh, chosen] = await run(detachedRegionFixture(mode), [read(), click([13]),
        request(3, 'getAXState'), request(4, 'click', { readId: 3, read: 'full', settleCapMs: 0, args: [22] })]);
      assert.match(before.result?.text, /^\t+13 pop up button \(collapsed\) Region, Value: Choose a region$/m);
      assert.deepEqual(opened.actions, ['AXPress:Region']);
      assert.match(fresh.result?.text, /^\t{4}20 menu \(expanded\)/m);
      assert.match(fresh.result?.text, /^\t{5}22 menu item .*Coast, ID: _popUpItemAction:$/m);
      assert.equal(chosen.posts, 0);
      if (refusal) {
        assert.equal(chosen.error?.code, refusal, JSON.stringify(chosen));
        assert.equal(chosen.error?.delivery, 'not-sent');
        assert.deepEqual(chosen.actions, ['AXPress:Region']);
      } else {
        assert.equal(chosen.ok, true, JSON.stringify(chosen));
        assert.deepEqual(chosen.actions, ['AXPress:Region', 'AXPress:Coast']);
        assert.match(chosen.result.text, /13 pop up button .*Region, Value: Coast/);
        assert.doesNotMatch(chosen.result.text, /menu item .*Coast/);
      }
    });
  }
  scenario('GSEL1B detached Safari proof refuses a competing native list before opening or before option admission', async () => {
    const calls = [read(), click([13]), request(3, 'getAXState'), request(4, 'click',
      { readId: 3, read: 'full', settleCapMs: 0, args: [{ label: 'Coast' }] })];
    for (const phase of ['before', 'live']) {
      const data = detachedRegionFixture('detached-list-' + phase);
      const [before, opened, current, refused] = await run(data, calls);
      const expandedList = /list \(expanded\)/;
      assert.equal(expandedList.test(before.result.text), phase === 'before');
      assert.doesNotMatch(opened.result.text, expandedList);
      assert.equal(expandedList.test(current.result.text), phase === 'live');
      assert.equal(refused.error?.code, 'STALE_ELEMENT', JSON.stringify({ phase, refused }));
      assert.equal(refused.error?.delivery, 'not-sent');
      assert.deepEqual(refused.actions, ['AXPress:Region']);
      assert.equal(refused.posts, 0);
    }
  });

  scenario('GSEL3 detached cancel sends nothing when the placeholder cannot be proved', async () => {
    const slot = gsel3.find(row => row.lane === 'gsel2' && row.opener === 'Country');
    const prefix = [read(), click([{ label: slot.opener }]), request(3, 'getAXState')];
    for (const control of ['changed-subrole', 'second-actionable-menu', 'unreadable-children', 'hidden-press']) {
      const data = recordedSelect(slot, control);
      const current = (await run(data, prefix)).at(-1);
      const [, number] = current.result.text.match(/^\t{4}(\d+) menu \(expanded\) Secondary Actions: cancel$/m);
      const cancel = request(4, 'performSecondaryAction',
        { readId: 3, read: 'full', settleCapMs: 0, args: [Number(number), 'cancel'] });
      const refused = (await run(data, [...prefix, cancel])).at(-1);
      assert.equal(refused.error?.delivery, 'not-sent', JSON.stringify({ control, error: refused.error }));
      assert.deepEqual(refused.actions, ['AXPress:Country']);
      assert.equal(refused.posts, 0);
    }
  });

  scenario('GSEL6 recording preserves option and cancel outcomes and leaves no samples when disabled', async () => {
    const region = gsel4.find(slot => slot.opener === 'Region');
    const prefix = [read(), click([13]), request(3, 'getAXState')];
    const outcome = reply => [reply.ok, reply.error?.code, reply.error?.delivery ?? reply.result?.delivery,
      reply.result?.text, reply.actions, reply.posts, reply.checkpoints];
    for (const [method, args, sent] of [
      ['click', [22], 'AXPress:Coast'], ['performSecondaryAction', [20, 'cancel'], 'AXCancel:'],
    ]) {
      const action = request(4, method, { readId: 3, read: 'full', settleCapMs: 0, args });
      for (const parent of ['detached-host-parent', 'detached-parent-read-error']) {
        const data = recordedGsel4Select(region, { parent });
        const disabled = (await run(data, [...prefix, action])).at(-1);
        const directory = mkdtempSync(join(root, 'gsel6-outcome-'));
        const enabled = (await run(data, [...prefix, action], directory)).at(-1);
        const withoutSamples = row => row.event !== 'safari-popup-links';
        assert.ok(disabled.diagnostics.every(withoutSamples));
        const existingProof = row => row.event === 'safari-popup-check' || row.event === 'safari-popup-read';
        assert.deepEqual(enabled.diagnostics.filter(existingProof), disabled.diagnostics.filter(existingProof));
        assert.deepEqual(outcome(enabled), outcome(disabled));
        assert.deepEqual(enabled.actions, ['AXPress:Region', sent]);
        assert.equal(enabled.error?.code, undefined);
        const checks = enabled.diagnostics.filter(row => row.event === 'safari-popup-read' && row.stage === 3);
        assert.equal(enabled.diagnostics.filter(row => row.event === 'safari-popup-links' && row.stage === 2).length, checks.length);
      }
    }
  });

  const throughClient = async (t, data, filename) => {
    const path = join(root, filename);
    await writeFile(path, JSON.stringify(data));
    const client = createMacDriverClient({ requiredMethods: ['getAXState', 'click', 'personState'],
      prepare: async () => {
        const { child, timing, closed } = await readyDriver(binary, [path], { client: true,
          env: process.env });
        t.after(async () => {
          if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
          await closed;
          t.diagnostic(timing());
        });
        return { status: 'ready', spawn: ({ nonce }) => {
          child.stdio[6].end(nonce);
          return child;
        } };
      } });
    t.after(() => client.close());
    return client;
  };

  scenario('a payment label cannot get a plain web press grant', async () => {
    const { number, role } = grev1.find(row => row.slot === 'survey-p10');
    for (const label of ['Confirm arrival', 'Pay now', 'Confirm payment']) {
      const [shown] = await run(surveyFixture(number, 'move', role, label, 'AXDescription'), [read()]);
      const line = shown.result.text.split('\n').find(line => line.includes(' image ') && line.includes(label));
      assert.ok(line, label);
      assert.equal(plainWebRevealPress(shown.result, Number(line.trim().split(' ')[0])), false);
    }
  });
  scenario('an expired wire request stays expired after fixture readiness', async t => {
    const path = join(root, 'expired.json');
    await writeFile(path, JSON.stringify(gclk1ClickFixture()));
    const result = await runDriver(line => t.diagnostic(line), binary, [path], [{ ...read(), deadline: Date.now() - 1 }],
      { client: true, budget: 30000, timeout: 10000 });
    assert.equal(result.status, 70, result.detail);
    assert.equal(result.rows[0].error.code, 'DEADLINE_EXCEEDED');
  });

  clientTest('GCLK1 the real client sends one direct click', async t => {
    const client = await throughClient(t, gclk1ClickFixture(), 'gclk1-client-reveal.json');
    const before = await client.request('getAXState', binding);
    const { token } = await client.request('personState', binding);
    await client.request('click', { ...binding, readId: before.readId, read: 'full',
      settleCapMs: 40, personToken: token, args: [{ label: gclk1Label }] });
    const receipt = await client.request('fixtureBrowserPosts');
    assert.equal(receipt.pointerPosts, 2);
  });

  clientTest('the real client carries the Safari select observation and option press', async t => {
    const data = popupFixture();
    const client = await throughClient(t, data, 'client-popup.json');
    const before = await client.request('getAXState', binding);
    const { token } = await client.request('personState', binding);
    const opened = await client.request('click', { ...binding, readId: before.readId, read: 'full',
      settleCapMs: 0, personToken: token, args: [{ label: 'Region' }] });
    assert.match(opened.text, /menu item .*Coast/);
    assert.ok(opened.notices?.includes('Glide pressed the Safari select via AXPress.'));
    assert.equal(Object.hasOwn(opened, 'popupOpening'), false);
    const nextPerson = await client.request('personState', binding);
    const chosen = await client.request('click', { ...binding, readId: opened.readId, read: 'full',
      settleCapMs: 0, personToken: nextPerson.token, args: [{ id: 'option' }] });
    assert.match(chosen.text, /Value: Coast/);
    assert.equal(chosen.notices?.includes('Glide pressed the Safari select via AXPress.') ?? false, false);
  });
});
