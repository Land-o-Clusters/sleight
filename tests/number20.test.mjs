import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { fixture, text } from './fixtures/grf1-runtime.mjs';
import { addresses } from './fixtures/row-addresses.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// Every case starts the real worker, which the release check's Node 24 can't run.
const test = (name, body) => nodeTest(name, { skip: replWorkerSkip }, body);

// 2.0 used positions for these uncut reads. In 2.1 (D223) a public number
// follows its object, while the driver arguments below are native offsets.
// Lists below refer to object slots in the first view, independent of the
// requested action. Zero allocates a new object. Omitted order means an
// in-place update (e.g. checked, retitled or menu shorthand), or append only.
const moved = (...order) => ({ order });
const prefix = n => Array.from({ length: n }, (_, i) => i + 1);
const tree = rows => ['Window: "Workshop", App: Firefox.', '0 standard window Workshop',
  ...rows.map((body, i) => '\t' + body.replace(/^(\t*)/, '$1' + (i + 1) + ' '))].join('\n');
const get = 'const next = await cua.getApp("Firefox"); ';
async function changed(t, before, after, { decisions, direct, current, shown, change, policy, stop, order, changeOrder } = {}) {
  let view = tree(before), flags = shown, stopped = false, last = before.length;
  let objects = addresses(view);
  const show = (rows, layout = prefix(rows.length)) => {
    view = tree(rows);
    objects = addresses(view, [0, ...layout.map(id => id || ++last)]);
    last = Math.max(last, rows.length);
  };
  const cards = [], inputs = [];
  const f = await fixture(t, { app: 'Firefox', bundleId: 'org.mozilla.firefox', title: 'Workshop',
    secondWindow: true, decisions, direct, screenshot: { mimeType: 'image/png', data: 'iVBORw0KGgo=' },
    treeText: view, onRead: read => ({ ...read, text: view, ...objects, ...flags }), realPolicy: policy,
    paymentCard: { async ask(card) { cards.push(card.why); return 'cancel'; }, close() {} },
    act(method, params) {
      inputs.push([method, ...params.args]);
      if (change) show(change, changeOrder);
      return { delivery: 'sent-verified', personTookOver: false, read: true };
    } });
  if (stop) f.runtime.safety.setPolicy({
    checkPause() { if (stopped) throw Object.assign(Error('USER_STOPPED'), { code: 'USER_STOPPED' }); },
    beforeAction({ args }) { stopped = true; return { args }; },
  });
  const display = text(await f.js('await app.getAXState({disableDiffing:true});'));
  assert.ok(display.includes(view), display);
  show(after, order);
  flags = current;
  return { ...f, change: show, cards, dispatched: inputs };
}

// dropdown-slow-firefox G r2, trace 51597. Keep the numbers and the menu subtree.
// The unrelated toolbar rows are padding. The closed tree is reconstructed.
const controls = ['close button', 'full screen button', 'minimize button'];
const page = Array(40).fill('text');
const open = [...page, 'container', '\tmenu (expanded) Secondary Actions: cancel',
  '\t\tmenu item (selectable, collapsed) Choose a region, ID: menuItemHit:',
  '\t\tmenu item (selected, collapsed) Coast, ID: menuItemHit:',
  '\t\tmenu item (selectable, collapsed) Forest, ID: menuItemHit:', ...controls];
const closed = [...page, 'text Workshop', 'pop up button (collapsed) Value: Coast', ...controls];

test('Coast closed before getApp, retired 44 cannot click full screen', async t => {
  const f = await changed(t, open, closed, { decisions: '1', order: [...prefix(40),0,0,46,47,48] });
  const at = f.calls.length;
  const out = text(await f.js(`const app = await cua.getApp("Firefox");
    await app.click(44);
    await app.waitFor({ text: "Harbor workshop" }).catch(() => null);
    const s = await app.getAXState({disableDiffing:true});
    s;`));
  assert.deepEqual(f.inputs(), [], out);
  assert.match(out, /STALE_ELEMENT/);
  // Coast is gone. The surviving full screen button keeps 47.
  assert.match(out, /Read again or find it again/);
  assert.doesNotMatch(out, /44 full screen button/);
  assert.equal(f.calls.slice(at).filter(call => call.method === 'getAXState').length, 1);
});

const a = 'button Play', b = 'button Next', c = 'text Intro', field = 'text field (settable) City';
const menuTitle = title => ['menu bar', '\t' + title];
for (const [from, to] of [['Edit', 'menu bar item (selected, collapsed) Edit'], ['menu bar item Edit', 'Edit']])
  test('same menu title from ' + from + ' to ' + to, async t => {
    const f = await changed(t, menuTitle(from), menuTitle(to));
    const out = text(await f.js(get + 'await next.click(2)'));
    assert.deepEqual(f.inputs(), [['click',2]], out);
  });

// Finder sweep3, rows 193–201. Omit the unrelated rows above the tags.
const tags = parent => ['menu bar', '\tFile', '\t\tmenu', '\t\t\t' + parent + ' ID: cmdSetLabel:',
  '\t\t\t\tcontainer ID: Tags View', ...['', 'Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple', 'Gray']
    .map(color => '\t\t\t\t\tradio button Description: Add “' + color + '” label, Value: 0'),
  '\t\t\t\tbutton Customize Folder…'];
for (let n = 6; n <= 14; n++) test('Finder tag menu row ' + (n + 187) + ' keeps its number', async t => {
  const f = await changed(t, tags('item'), tags('menu item (selectable, collapsed)'));
  const out = text(await f.js(get + 'await next.click(' + n + ')'));
  assert.deepEqual(f.inputs(), [['click',n]], out);
});
for (const [name, current, shown] of [
  ['cut current', { truncated: true }],
  ['incomplete current', { incompleteSubtrees: [{ reason: 'unreadable-node', count: 1, rows: [1] }] }],
  ['cut displayed', undefined, { truncated: true }],
]) test(name + ' tree cannot pass Play to its replacement Intro', async t => {
  const f = await changed(t, [a], [c], { current, shown, order: [0] });
  const out = text(await f.js(get + 'await next.click(1)'));
  assert.deepEqual(f.dispatched, [], out);
  assert.match(out, /STALE_ELEMENT/);
});

for (const [name, before, after, code, expected, layout] of [
  ['still open', open, open, 'await next.click(44)', 44],
  ['sorted', [a,b], [b,a], 'await next.click(1)', 2, moved(2,1)], // Play moved behind Next.
  ['two identical rows', [a,a,b], [b,a,a], 'await next.click(1)', 2, moved(3,1,2)], // First Play follows Next.
  ['retitled', [a], ['button Pause'], 'await next.click(1)', 1],
  ['new value and state', [field], [field.replace('settable', 'focused, settable') + ', Value: West'], 'await next.click(1)', 1],
  ['computed in this cell', [a], [c,a], 'const s = await next.getAXState(); await next.click(Number(s.match(/(\\d+) text Intro/)[1]))', 1, moved(0,1)],
  ['group and button renamed', ['group Cart (1)','\tbutton Remove'], ['group Cart (2)','\tbutton Buy'], 'await next.click(2)', 2],
  ['same unique ID across roles', ['button Play, ID: player'], ['pop up button Pause, ID: player'], 'await next.click(1)', null, moved(0)], // Popup replaced the button.
  ['same unique ID across parents', ['list','\tbutton Play, ID: player'], ['group','\tbutton Pause, ID: player'], 'await next.click(2)', 2, moved(0,2)],
]) test(name, async t => {
  const f = await changed(t, before, after, layout);
  const out = text(await f.js(get + code));
  assert.deepEqual(f.dispatched, expected === null ? [] : [['click',expected]], out);
  if (expected === null) assert.match(out, /STALE_ELEMENT/);
});

test('Play moves to 1 when Intro disappears', async t => {
  const f = await changed(t, [c,a], [a], moved(2));
  const out = text(await f.js(get + 'await next.click(2)'));
  assert.deepEqual(f.dispatched, [['click',1]], out);
});
for (const [name, before, after, code, layout, expected = [], error] of [
  ['growth changed the role', [a,b], [c,a,b], 'await next.click(1)', moved(0,1,2), [['click',2]]], // Play moved below Intro.
  ['second handle', [a], [c,a], 'await app.click(1)', moved(0,1), [['click',2]]], // Both handles see the same moved Play.
  ['new parent role', ['list','\tbutton Play'], ['menu','\tbutton Pause'], 'await next.click(2)', moved(0,0)],
  ['duplicated old ID', ['button Play, ID: p','button Pause, ID: p'], ['text Intro, ID: p'], 'await next.click(1)', moved(0)],
  ['duplicated new ID', ['button Play, ID: p'], ['text Intro, ID: p','button Play, ID: p'], 'await next.click(1)', moved(0,1), [['click',2]]], // The ID is shared, Play moved.
  ['setValue', [field], [c,field], 'await next.setValue(1,"East")', moved(0,1), [['setValue',2,'East']]], // City moved below Intro.
  ['fill', [field], [c,field], 'await next.fill(1,"East")', moved(0,1), [['setValue',2,'East']]], // Fill still writes City.
  ['choose opener', [a], [c,a], 'await next.choose(1,"East")', moved(0,1), [['click',2]], /NOT_FOUND/], // Play moved, East never appears.
  ['batch', [field], [c,field], 'await next.fillBatch([[1,"East"]])', moved(0,1), [['setValue',2,'East']]], // Moved City is still the batch target.
  ['plan click', [a], [c,a], 'await next.run([{click:1}])', moved(0,1), [['click',2]]], // Plan follows Play past Intro.
  ['plan fill', [field], [c,field], 'await next.run([{fill:[1,"East"]}])', moved(0,1), [['setValue',2,'East']]], // Plan follows City past Intro.
  ['drag source', [a,b], [c,b], 'await next.drag(1,2)', moved(0,2)],
  ['drag destination', [a,b], [a,c], 'await next.drag(1,2)', moved(1,0)],
  ['selectText', [field,b], [c,field,b], 'await next.selectText(1,"City")', moved(0,1,2), [['selectText',2,'City']]], // Selection follows City one row down.
]) test(name, async t => {
  const f = await changed(t, before, after, layout);
  const out = text(await f.js(get + code));
  assert.deepEqual(f.dispatched, expected, out);
  if (error) assert.match(out, error);
  else if (expected.length) assert.doesNotMatch(out, /STALE_ELEMENT/);
  else assert.match(out, /STALE_ELEMENT/);
});
test('direct mode, a closed menu leaves a menu bar title at the old number', async t => {
  const f = await changed(t, open, [...page, 'close button', 'minimize button', 'menu bar', '\tEdit'], { decisions: '0', direct: true, order: [...prefix(40),46,48,0,0] });
  const at = f.calls.length;
  const out = text(await f.js(get + 'await next.click(44)'));
  assert.deepEqual(f.inputs(), [], out);
  assert.match(out, /STALE_ELEMENT/);
  // Edit has a new number after the menu closes.
  assert.match(out, /Read again or find it again/);
  assert.doesNotMatch(out, /44 Edit/);
  assert.equal(f.calls.slice(at).filter(call => call.method === 'getAXState').length, 1);
});
test('new window has no shown number', async t => {
  const f = await changed(t, [a], [c,a], moved(0,1));
  const out = text(await f.js('const other = await cua.getApp({windowId:39425}); await other.click(1)'));
  assert.deepEqual(f.inputs(), [['click',1]], out);
});
test('a screenshot does not replace the earlier tree', async t => {
  const f = await changed(t, [a], [c,a], moved(0,1));
  const shot = await f.js('await app.getScreenshot()');
  assert.ok(shot.content.some(item => item.type === 'image'), text(shot));
  const out = text(await f.js(get + 'await next.click(1)'));
  assert.deepEqual(f.dispatched, [['click',2]], out); // Play survives the screenshot and moves down.
});
test('no getApp, a quiet read updated the map', async t => {
  const list = (...order) => ['list', ...order.map(i => '\trow Item-' + i)];
  const f = await changed(t, list(0,1,2,3,4), list(1,2,3,4,5,0), moved(1,3,4,5,6,0,2));
  const out = text(await f.js('await app.getAXState({emit:false}); await app.click(2)'));
  assert.deepEqual(f.dispatched, [['click',7]], out); // Item-0 moved to the end.
});

test('decision choices keep Play 1 and drop Next 2 when it disappears', async t => {
  const f = await changed(t, [a,b], [c,a,b], { decisions: '1', order: [0,1,2] });
  const read = text(await f.js('await app.getAXState()'));
  assert.match(read, /1 click button: Play/);
  assert.match(read, /2 click button: Next/);
  f.change([a,c], [1,3]);
  const out = text(await f.js(get + 'await next.click(2)'));
  assert.deepEqual(f.dispatched, [], out);
  assert.match(out, /STALE_ELEMENT/);
});

// Check actual driver arguments after a quiet refresh. A later refusal must
// leave exactly the earlier inputs intact, including both fields in a batch.
const play = 'button Play', pause = 'button Pause', more = 'button More', highlight = 'text Highlight';
const tracks = ['text Track-A', play, 'text Track-B', pause];
const swapped = ['text Track-A', pause, 'text Track-B', play];
const cart = 'group Cart (1)', updated = 'group Cart (2)';
const player = '\tbutton Play, ID: player', playing = '\tbutton Pause, ID: player';
const town = 'text field (settable) Town';
const orders = ['text Shipping', field, 'text Billing', town];
const renamed = ['text Shipping', town, 'text Billing', field];
const shop = 'web area Shop, URL: https://shop.test/cart';
const coast = ['menu', '\tmenu item Coast'], gone = ['text New', 'full screen button'];
const click1 = 'await app.click(1)', click2 = 'await app.click(2)', click3 = 'await app.click(3)';
const first = [['click',1]], second = [['click',2]], third = [['click',3]];
const twice = [...second,...second], draft = [['setValue',2,'Draft']];
const withCount = [['click',2,{ clickCount: 1 }]];
const stale = { error: /STALE_ELEMENT/ }, policy = { policy: true };
// Track toggles and input fields stay with their track and section. The
// copied group is appended. Changing pages replaces the web descendants.
// Role replacements and post-click replacements are spelled out explicitly.
const probes = [
  ['switch toggles', tracks, swapped, click2, second],
  ['repeat toggle', tracks, tracks, click2 + '; ' + click2, [...second,...second], { change: swapped }],
  ['retitle player', [cart,player], [updated,playing], click2, second],
  ['retitle field', [cart,'\t'+field+', ID: city'], [updated,'\t'+field+' (required), ID: city'], 'await app.setValue(2,"Draft")', draft],
  ['renamed field recipients', orders, renamed, 'await app.setValue(2,"Draft")', draft],
  ['batch recipients', orders, renamed, 'await app.fillBatch([[2,"Draft"],[4,"Test"]])', [...draft,['setValue',4,'Test']]],
  ['old group copied elsewhere', [cart,player], [updated,playing,cart,player], click2, second],
  ['hidden twin', tracks.slice(0,2), swapped, click2, second, { shown: { truncated: true } }],
  ['changed URL', [shop,'\tbutton Next'], [shop+'2','\tbutton Buy now','\tbutton Next'], click2, [], { ...stale, order: [1,0,0] }], // Navigation replaced Next.
  ['same URL', [shop,'\ttext Order A','\tbutton Continue'], [shop,'\ttext Order B','\tbutton Back','\tbutton Continue'], click3, [], { ...stale, order: [1,0,0,0] }], // Continue belongs to a new order.
  ['quiet Coast', coast, gone, click2, [], { ...stale, order: [0,0] }],
  ['cut Coast', coast, gone, click2, [], { ...stale, current: { truncated: true }, order: [0,0] }], // Coast vanished before truncation.
  ['computed Coast', coast, gone, 'const k=1+1; await app.click(k)', [], { ...stale, order: [0,0] }], // Computing 2 cannot restore Coast.
  ['saved Coast', coast, gone, 'const k=2; await app.click(k)', [], { ...stale, order: [0,0] }], // Saved target left with the menu.
  ['caught Coast', coast, gone, 'await app.click(2).catch(()=>null)', [], { ...stale, order: [0,0] }], // Catching the error cannot restore Coast.
  ['saved plan', coast, gone, 'const p=[{click:2}]; await app.run(p)', [], { ...stale, order: [0,0] }], // Plan still names the closed item.
  ['Coast with extra statements', coast, gone, 'const k=2+2; await app.click(2); Math.sqrt(k)', [], { ...stale, order: [0,0] }],
  ['new helper', coast, gone, click2, [], { ...stale, shown: { helperIncarnation: 'a' }, current: { helperIncarnation: 'b' }, order: [0,0] }], // New helper sees no menu.
  ['new window', coast, gone, 'const other=await cua.getApp({windowId:39425});await other.click(2)', second, { newWindow: true, order: [0,0] }],
  ['reordered twins', [cart,'\tbutton Remove',updated,'\tbutton Remove'], [updated,'\tbutton Remove',cart,'\tbutton Remove'], click2, [['click',4]], moved(3,4,1,2)], // Remove moved with Cart (1).
  ['computed then literal', [play], [more,play], 'const k=1+0; await app.click(k); await app.click(1)', twice, moved(0,1)], // Play moved below More.
  ['literal then computed', [play], [more,play], 'await app.click(1); const k=1+0; await app.click(k)', twice, moved(0,1)], // Play moved below More.
  ['two literals', [play], [more,play], click1 + '; ' + click1, twice, moved(0,1)], // Play moved below More.
  ['computed batch', [play], [more,play], 'const k=1+0;await app.fillBatch([[k]])', second, moved(0,1)], // Play moved below More.
  ['computed plan', [play], [more,play], 'const k=1+0;await app.run([{click:k}])', second, moved(0,1)], // Play moved below More.
  ['computed count', [play], [more,play], 'await app.click(1,{clickCount:1+0})', withCount, moved(0,1)], // Play moved below More.
  ['literal count', [play], [more,play], 'await app.click(1,{clickCount:1})', withCount, moved(0,1)], // Play moved below More.
  ['pixels', [play], [more,play], 'await app.scroll(1,"down",{pixels:1})', [['scroll',2,'down',{ pixels: 1 }]], moved(0,1)], // Scroll follows Play below More.
  ['drag to line', [play,more], [more,play], 'await app.drag(1,{line:"button More",parent:"standard window Workshop"})', [['drag',2,1]], moved(2,1)], // Play and More swapped places.
  ['drag to point', [play,more], [more,play], 'await app.drag(1,[1,2])', [['drag',2,[1,2]]], moved(2,1)], // Only the source moved.
  ['drag positions', [play,more], ['button New',play], 'await app.drag(1,2)', [], { ...stale, order: [0,1] }], // More is gone.
  ['numeric plan value', [field], [more,field], 'await app.run([{fill:[{label:"City"},1]}])', [['setValue',2,'1']], moved(0,1)],
  ['secure field replaced', ['secure text field (settable) Password'], [field,'secure text field (settable) Password'],
    'await app.setValue(1,"Draft")', [], { ...policy, ...stale, order: [0,0] }],
  ['Copy moved away', ['button Copy'], [more,'button Copy'], click1, [], { ...policy, error: /ACTION_UNSUPPORTED/, order: [0,1] }], // Moved Copy reaches the clipboard guard.
  ['Pay moved away', [shop,'\tbutton Pay now','\ttext Total $49.00'], [shop,'\tbutton More','\tbutton Pay now','\ttext Total $49.00'], click2, [], { ...policy, error: /PAYMENT_REQUIRED/, cardCount: 1, order: [1,0,2,3] }], // Moved Pay reaches the declined card.
  ['Pay changed orders', [shop,'\ttext First $49.00','\tbutton Pay now','\ttext Second $90.00','\tbutton Pending'],
    [shop,'\ttext First $49.00','\tbutton Pending','\ttext Second $90.00','\tbutton Pay now'], click3, third, policy],
  ['Allow moved away', [shop,'\tbutton Allow'], [shop,'\tbutton More','\tbutton Allow'], click2, third, { ...policy, order: [1,0,2] }], // Allow moved below More.
  ['Stop inside policy', [play], [more,play], click1, [], { stop: true, error: /USER_STOPPED/, order: [0,1] }],

  ['static focus', ['text area rugs'], ['text (focused) area rugs'], click1, first],
  ['static selection', ['table','\trow','\t\ttext area rugs'], ['table','\trow (selected)','\t\ttext (selected) area rugs'], click3, third],
  ['static label', ['text area 1'], ['text region 1'], click1, first],
  ['lowercase menu', menuTitle('window'), menuTitle('menu bar item (selected) window'), click2, second],
  ['new wrapper', ['container','\tbutton Next'], ['scroll area','\tbutton Next'], click2, second, moved(0,2)],
  ['new toggle role', [b], ['toggle button Next'], click1, [], { ...stale, order: [0] }], // A new toggle replaced Next.
  ['new search role', ['text field (settable) Search'], ['search field (settable) Search'], 'await app.setValue(1,"draft")', [['setValue',1,'draft']]],
  ['read-derived number', [play], [highlight], 'const k=await app.getAXState({emit:false}); await app.click(Number(k.match(/(\\d+) text Highlight/)[1]))', first, moved(0)],
  ['computed then stale', [play], [highlight], 'const k=1+0; await app.click(k); await app.click(1)', [], { ...stale, order: [0] }], // Play is gone before the first input.
  ['computed plan then stale', [play], [highlight], 'const k=1+0; await app.run([{click:k}]); await app.click(1)', [], { ...stale, order: [0] }], // Play is gone before the first input.
  ['literal after condition', [play], [highlight], 'const s=await app.getAXState({emit:false});if (!s.includes("1 text Highlight"))throw Error("absent");await app.click(1)', [], { error: /Error: absent/, order: [0] }], // Highlight has a fresh number.
  ['computed option on replacement', [play], [highlight], 'await app.click(1,{clickCount:1+0})', [], { ...stale, order: [0] }], // Play is gone before the counted click.
  ['named plan value', ['text Button'], [field], 'await app.run([{fill:[{label:"City"},1]}])', [['setValue',1,'1']], moved(0)],
  ['mixed drag on replacement', [play,more], [highlight,more], 'await app.drag(1,[100,20])', [], { ...stale, order: [0,2] }], // The drag source was replaced.
  ['computed batch on replacement', [play], [highlight], 'const k=1+0; await app.fillBatch([[k]])', [], { ...stale, order: [0] }], // Batch lost Play.
  ['later alias', [play], [highlight], 'await app.click(1); const z=app;', [], { ...stale, order: [0] }], // Play was already replaced.
  ['caught click', [play], [highlight], 'await app.click(1).catch(()=>null)', [], { ...stale, order: [0] }], // Caught click still lost Play.
  ['second literal stale', [play], [play], 'await app.click(1);await app.click(1)', first, { change: [highlight], changeOrder: [0], ...stale }],
  ['plan after first click', [play], [play], 'await app.click(1);await app.run([{click:1}])', first, { change: [highlight], changeOrder: [0], ...stale }],
  ['scroll on replacement', [play,highlight], [c,more], 'await app.scroll(2,"down",{pixels:1})', [], { ...stale, order: [0,0] }], // More replaced Highlight.
  ['stale before policy', [play], [highlight], click1, [], { stop: true, ...stale, order: [0] }],
  ['stale before payment', ['text Intro','\ttext Placeholder'], [shop,'\tbutton Pay now','\ttext Total $49.00'], click2, [], { ...policy, ...stale, order: [0,0,0] }],

  ['driver role on ancestor', ['text area rugs','\tbutton A'], ['text (focused) area rugs','\tbutton B'], click2, second],
  ['driver title across roles', ['text area rugs'], ['button area rugs'], click1, [], { ...stale, order: [0] }], // A button replaced the text.
  ['different driver title', ['text area rugs'], ['button rugs'], click1, [], { ...stale, order: [0] }],
  ['same description', ['button Description: Next'], ['toggle button Next'], click1, [], { ...stale, order: [0] }], // Toggle replaced the original button.
  ['empty names', ['button'], ['text'], click1, [], { ...stale, order: [0] }],
  ['equal values only', ['button Value: 2'], ['text Value: 2'], click1, [], { ...stale, order: [0] }],
  ['link to its own text', ['text x','link Docs','\ttext Docs'], ['link Docs','\ttext Docs'], click2, first, moved(2,3)], // Docs link moved above its child.
  ['link to same-named heading', ['link Shipping rates'], ['heading Shipping rates, Value: 1'], click1, [], { ...stale, order: [0] }], // Heading replaced the link.
];
for (const [name, before, after, code, expected, options = {}] of probes) test(name, async t => {
  const f = await changed(t, before, after, options);
  const refresh = options.newWindow ? '' : 'await app.getAXState({emit:false}); ';
  const out = text(await f.js(refresh + code));
  assert.deepEqual(f.dispatched, expected, out);
  assert.equal(f.cards.length, options.cardCount ?? 0, out);
  if (options.newWindow) assert.equal(f.calls.find(call => call.method === 'click').params.windowId, '39425');
  if (options.error) assert.match(out, options.error);
  else assert.doesNotMatch(out, /STALE_ELEMENT/);
});

test('scroll still reaches the page when a new row shifts the list', async t => {
  const posts = ['\tlist','\t\ttext Post one','\t\ttext Post two'];
  const f = await changed(t, ['container','web area Feed',...posts],
    ['container','web area Feed','\ttext 3 new posts',...posts], { direct: true, order: [1,2,0,3,4,5] });
  const out = text(await f.js(get + 'await next.scroll(3,"down",1)'));
  assert.deepEqual(f.dispatched, [['scroll',4,'down',1]], out); // Feed list moved past the new-posts notice.
});

for (const [n, option, title] of [[47,'Harbor workshop','Edit'], [204,'3 times','Firefox']]) {
  test('menu option ' + n + ' replaced by a menu bar title', async t => {
    const pad = Array(n - 3).fill('text');
    const f = await changed(t, [...pad,'container','\tmenu','\t\tmenu item (selected, collapsed) ' + option],
      [...pad,'close button','menu bar','\t' + title], moved(...prefix(pad.length),0,0,0));
    const out = text(await f.js(get + 'await next.click(' + n + ')'));
    assert.deepEqual(f.dispatched, [], out);
    assert.match(out, /STALE_ELEMENT/);
    // The old menu option is gone and the title is a new object.
    assert.match(out, /Read again or find it again/);
    assert.ok(!out.includes(n + ' ' + title), out);
  });
}

// The original cases end at 115. Here the page reuses the original objects,
// including the controls that take on different roles in 107, 109 and 110.
const pay = '\tbutton Pay now', total = '\ttext Total $49.00', place = '\tbutton Place order';
const promo = [shop,'\tbutton Remove promo'], checkout = [shop,place,total];
const card = { cardCount: 1, error: /PAYMENT_REQUIRED/ };
const volume = 'slider (settable, float) Volume, Value: 3';
for (const [name, before, after, code, expected, options = {}] of [
  ['26 Play becomes Intro', [a,b], [c,a,b], click1, [], stale],
  ['35 Play becomes Intro in a plan', [a], [c,a], 'await app.run([{click:1}])', [], stale],
  ['31 City becomes Intro', [field], [c,field], 'await app.setValue(1,"East")', [], stale],
  ['107 different driver title', ['text area rugs'], ['button rugs'], click1, [], stale],
  ['109 empty names', ['button'], ['text'], click1, [], stale],
  ['110 equal values only', ['button Value: 2'], ['text Value: 2'], click1, [], stale],
  ['23 same unique ID', ['button Play, ID: player'], ['pop up button Pause, ID: player'], click1, first],
  ['ID shared before', ['button Play, ID: p','button Next, ID: p'], ['text Intro, ID: p'], click1, [], stale],
  ['ID shared after', ['button Play, ID: p'], ['text Intro, ID: p','button Next, ID: p'], click1, [], stale],
  ['same name across roles', ['button Description: Next'], ['toggle button Next'], click1, first],
  ['unprinted parent role', ['group Cart','\tbutton Remove'], ['list Orders','\tbutton Buy'], click2, second],
  ['new parent role and new title', ['container Cart','\tbutton Remove'], ['list Orders','\tbutton Buy'], click2, [], stale],
  ['toggle', ['button Mute'], ['button Unmute'], click1, first],
  ['counter', ['button Inbox (4)'], ['button Inbox (5)'], click1, first],
  ['Place order', promo, checkout, click2, [], card],
  ['Place order in plan', promo, checkout, 'await app.run([{click:2}])', [], card],
  ['Place order in batch', promo, checkout, 'await app.fillBatch([[2]])', [], card],
  ['Place order moved', promo, [shop,total,place], click2, [], { ...card, order: [1,0,2] }],
  ['Continue becomes Pay on first click', [shop,'\tbutton Continue'], [shop,'\tbutton Continue'],
    click2 + '; ' + click2, second, { ...card, change: [shop,pay,total] }],
  ['Docs becomes Delete account', [shop,'\tlink Docs'], [shop,'\tbutton Delete account'], click2, [], stale],
  ['Play becomes Quality', [a], ['pop up button Quality'], click1, [], stale],
  ['Intro becomes Erase', [c], ['button Erase'], click1, [], stale],
  ['Keep becomes Cancel', [shop,'\tbutton Keep subscription'], [shop,'\tbutton Cancel subscription'], click2, second],
  ['web list reuses container', ['list','\tcontainer Description: Alice','\t\ttext Alice','\t\tbutton Delete'],
    ['list','\tcontainer Description: Bob','\t\ttext Bob','\t\tbutton Delete'], 'await app.click(4)', [['click',4]]],
  ['table reuses row', ['table','\trow','\t\ttext Alice','\t\tbutton Delete'],
    ['table','\trow','\t\ttext Bob','\t\tbutton Delete'], 'await app.click(4)', [], stale],
  ['web list reuses first item', ['list','\ttext Alice','\tbutton Delete','\ttext Bob','\tbutton Delete'],
    ['list','\ttext Bob','\tbutton Delete'], click3, third],
  ['retitled field', ['text Card holder','text field (settable) Name'], ['text Note to seller','text field (settable) Note'],
    'await app.setValue(2,"Draft")', draft],
  ['moved Pay reports the public number', [shop,pay,total], [shop,'\tbutton More',pay,total],
    'await app.click(2,{clickCount:2})', [], { order: [1,0,2,3], error: /click\(2\) presses more than once/ }],
  ['moved slider', [volume], ['text New',volume], 'await app.setValue(1,"5")', [['setValue',2,5]], moved(0,1)],
  ['still slider', [volume], [volume], 'await app.setValue(1,"5")', [['setValue',1,5]]],
]) test('same object: ' + name, async t => {
  const f = await changed(t, before, after, { ...options, policy: true });
  const out = text(await f.js('await app.getAXState({emit:false}); ' + code));
  assert.deepEqual(f.dispatched, expected, out);
  assert.equal(f.cards.length, options.cardCount ?? 0, out);
  if (options.error) assert.match(out, options.error);
  else assert.doesNotMatch(out, /STALE_ELEMENT|PAYMENT_REQUIRED/);
});
