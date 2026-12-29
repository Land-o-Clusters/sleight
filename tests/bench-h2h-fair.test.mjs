import test from 'node:test';
import assert from 'node:assert/strict';
import { benchmarkApprovalApps } from '../bench/arm-approvals.mjs';
import { approvalServerSelection } from '../bench/approval-server.mjs';
import { filter } from '../bench/h2h/filter.mjs';
import { checkKey } from '../bench/h2h/keys.mjs';
import { claudePlan, freefallArgs } from '../bench/h2h/drive.mjs';
import { setupChecks, verifySetup } from '../bench/h2h/qualification.mjs';
import { messagesEndpoint } from '../bench/h2h/messages.mjs';
import { nativePreparation } from '../bench/h2h/computer.mjs';
import { createServer } from 'node:net';
import { EventEmitter, once } from 'node:events';
import { fixtureSpawn, glide } from '../bench/h2h/glide.mjs';
import { createEvaluator } from '../plugins/sleight/lib/repl/worker.mjs';
import { windowAcquisition } from '../plugins/sleight/lib/window-acquisition.mjs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { batchCommand, sendBatch } from '../bench/h2h/batch.mjs';
import { toolsFor } from '../bench/h2h/tools.mjs';

const target = { pid: 42, windowId: 22, title: 'Sleight Gate 12345678', bounds: { x: 20, y: 50, width: 500, height: 300 } };

function bridge(arm, validate) {
  let id = 0, sent, reply;
  const proxy = filter(arm, 'Firefox', m => { sent = m; }, m => { reply = m; }, { ...target, validate });
  return (name, args = {}, result = {}) => {
    sent = reply = undefined;
    const list = name === 'tools/list';
    proxy.request({ id: ++id, method: list ? name : 'tools/call', params: { name, arguments: args } });
    if (!sent) {
      assert.equal(reply.result.isError, true);
      return null;
    }
    proxy.response({ id, result });
    return list ? reply.result.tools : sent.params.arguments;
  };
}

test('one prompt and host budget for every MCP arm, including Glide', () => {
  const prompt = 'fixture task\n\nRESULT: result';
  for (const arm of ['sleight', 'cua', 'axline', 'agent-desktop', 'peekaboo', 'fmu']) {
    const { args } = claudePlan(arm, 'Firefox', '/fixture', prompt, 'fake', target);
    assert.equal(args.at(-1), prompt);
    assert.equal(args[args.indexOf('--max-turns') + 1], '100');
    const spec = Object.values(JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers)[0];
    assert.ok(spec.args.includes('H2H_TARGET=' + JSON.stringify(target)));
    assert.ok(!spec.args.some(a => a.includes('cu.py') || a.includes('computer-use-fast')));
  }
});

test('Glide browser approvals exclude unrelated handoff apps while ordinary race approvals stay intact', () => {
  for (const [browser, app, id] of [['firefox', 'Firefox', 'org.mozilla.firefox'], ['safari', 'Safari', 'com.apple.Safari']]) {
    const plan = claudePlan('sleight', app, '/fixture', 'fixture', 'fake', target);
    const args = Object.values(JSON.parse(plan.args[plan.args.indexOf('--mcp-config') + 1]).mcpServers)[0].args;
    assert.deepEqual(benchmarkApprovalApps(approvalServerSelection(args.slice(-3))), [app, id]);
    assert.ok(benchmarkApprovalApps({ race: browser }).includes('Preview'));
  }
});

test('Cua pins direct and nested reads, keys, and actions to one window', () => {
  const call = bridge('cua');
  const lock = { pid: 42, window_id: 22 };
  assert.deepEqual(call('get_window_state'), { ...lock, tree_format: 'both' });
  const request = args => call('run_steps', { steps: [{ tool: 'click', args: { element_token: 's:1' } },
    { tool: 'hotkey', args }], observe: {} });
  const batch = request({ keys: ['cmd', 'l'] });
  assert.deepEqual(batch.observe, { ...lock, tree_format: 'both' });
  assert.deepEqual(batch.steps[0].args, { ...lock, element_token: 's:1' });
  for (const args of [{ keys: ['cmd', 'q'] }, { keys: ['cmd', 'l'], window_id: 3 },
    { keys: ['cmd', 'l'], target: { kind: 'desktop' } }]) assert.equal(request(args), null);
  assert.equal(call('run_steps', { steps: [{ tool: 'launch_app', args: {} }] }), null);
  assert.equal(call('get_window_state', { pid: 91 }), null);
  assert.ok(call('invoke_menu', { path: ['File', 'Save'] }));
  assert.equal(call('invoke_menu', { path: ['Apple', 'Shut Down'] }), null);
});

test('axline forwards supported window selector, menu, screenshot fallback and safe points only', () => {
  const points = [], call = bridge('axline', xy => points.push(xy));
  call('tools/list', {}, { tools: [{ name: 'observe', inputSchema: { properties: { window_id: {} } } }] });
  assert.deepEqual(call('observe'), { app: 'Firefox', window_id: 22 });
  assert.ok(call('screenshot'));
  assert.ok(call('act', { action: 'click_at', x: 20, y: 50 }));
  assert.deepEqual(points, [[20, 50]]);
  for (const [x, y] of [[19, 50], [21, 350], [520, 100], [Infinity, 250]])
    assert.equal(call('act', { action: 'wait', then: [{ action: 'click_at', x, y }] }), null);
  assert.ok(call('act', { action: 'menu', path: ['View', 'Zoom Out'] }));
  assert.equal(call('act', { action: 'menu', path: ['File', 'Move to Trash'] }), null);
  assert.equal(call('act', { action: 'wait', then: [{ action: 'press', app: 'Mail' }] }), null);
});

test('Peekaboo foreground and editing require a fixture snapshot, coordinates require a live hit', () => {
  const call = bridge('peekaboo', ([x]) => { if (x === 30) throw Error('covered'); });
  const read = () => call('see', {}, { _meta: { snapshot_id: 's' } });
  assert.equal(read().window_id, 22);
  assert.equal(call('set_value', { foreground: true, value: 'url' }).foreground, true);
  assert.ok(call('hotkey', { keys: 'cmd,l' }));
  assert.ok(call('menu', { path: 'File > New Tab' }));
  assert.equal(call('click', { coords: '100,200' }).snapshot, 's');
  assert.ok(call('click', { coords: '20,50' }));
  assert.equal(call('click', { coords: '0,0' }), null);
  assert.equal(call('click', { coords: '30,200' }), null);
  assert.equal(call('click', { coords: '520,100' }), null);
  call('tools/list', {}, { tools: [{ name: 'hotkey', inputSchema: { properties: { keys: {} } } }] });
  assert.deepEqual(call('hotkey', { keys: 'cmd,l' }), { keys: 'cmd,l' });
  assert.equal(call('click', { coords: '-1,200' }), null);
  assert.equal(call('hotkey', { keys: 'cmd,tab' }), null);
  assert.equal(call('menu', { path: 'File > Save > Quit' }), null);
});

test('headed desktop skills precede observation and named surfaces retain window-scoped references', () => {
  const call = bridge('agent-desktop');
  assert.ok(call('desktop_skills_get', { name: 'platform' }));
  for (const surface of ['menu', 'popover', 'sheet', 'menubar']) {
    assert.deepEqual(call('desktop_snapshot', { surface }, { content: [{ text: '@s:e4' }] }),
      { app: 'Firefox', window_id: 'w-22', surface });
    assert.ok(call('desktop_double_click', { ref_id: '@s:e4' }));
  }
  assert.ok(call('desktop_mouse_click', { window_xy: [2, 3] }));
  assert.equal(call('desktop_mouse_click', { window_xy: [502, 3] }), null);
  assert.equal(call('desktop_snapshot', { surface: 'desktop' }), null);
  for (const op of ['wait', 'find', 'get', 'list_surfaces', 'right_click', 'scroll_to', 'toggle', 'clear', 'screenshot'])
    assert.ok(toolsFor('agent-desktop').includes('desktop_' + op));
});

test('Mac URL and X11 chords work, global and clipboard chords stay unavailable', () => {
  for (const key of [':', '/', '-', 'forwarddelete', 'cmd+o', 'cmd+alt+f', 'super_l+l', 'Super_R+a', 'ctrl+l',
    'colon', 'slash', 'minus', 'prior', 'next']) assert.doesNotThrow(() => checkKey(key));
  for (const key of ['cmd+tab', 'cmd+q', 'cmd+space', 'ctrl+left', 'cmd+c', 'cmd+v', 'cmd+x', 'ctrl+super_l+q'])
    assert.throws(() => checkKey(key));
});

test('every owner attestation is required and helper drift invalidates qualification', () => {
  const expected = { name: 'fmu', checks: setupChecks('fmu'), helper: 'installed' };
  verifySetup(structuredClone(expected), expected);
  for (const k of ['doctor-native', 'doctor-capture', 'preview-off']) {
    assert.throws(() => verifySetup({ ...expected, checks: expected.checks.filter(c => c !== k) }, expected), /STALE/);
  }
  assert.throws(() => verifySetup({ ...expected, helper: 'changed' }, expected), /STALE/);
  assert.ok(setupChecks('freefall').includes('unattended-close'));
  for (const serveArgs of [['--no-confirm'], ['--port', '8775', '--no-confirm']])
    assert.equal(freefallArgs({ serveArgs, port: 8775 }), true);
  for (const serveArgs of [[], ['--no-confirm', '--config', 'foreign'], ['--no-confirm', '--port', '8765']])
    assert.equal(freefallArgs({ serveArgs, port: 8775 }), false);
});

test('CC Safari uses its browser pid even without a native lease', async () => {
  const ctx = { browser: { pid: 55, acquisitionPage: { title: 'Held-out new-tab fixture' } } };
  const prepare = nativePreparation('sleight', { app: 'Safari' }, ctx, null, async (call, app, signal, pid) => {
    assert.equal(pid, 55);
  });
  assert.equal(await prepare(), undefined);
  assert.equal(ctx.h2hTarget.title, 'Held-out new-tab fixture');
});

test('FMU rejects out-of-bounds points and private screenshot path overrides', () => {
  const batch = step => batchCommand('fmu', '/arm/dist', 'Firefox', [step], target);
  assert.ok(batch({ op: 'click', x: 45, y: 80 }));
  assert.throws(() => batch({ op: 'click', x: 0, y: 0 }));
  assert.throws(() => batch({ op: 'screenshot', value: '/unowned' }));
  assert.throws(() => batch({ op: 'key', key: 'cmd+v' }));
});

test('two FMU requests reuse a trial socket with newline framing and no CLI fallback', async t => {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'fmu-')));
  const path = join(dir, 'ax.sock');
  let n = 0;
  const server = createServer(client => client.once('data', data => {
    assert.equal(data.toString(), '{"steps":[]}\n');
    client.end(String(++n));
  }));
  server.listen(path);
  await once(server, 'listening');
  t.after(() => server.close());
  for (const stdout of ['1', '2']) assert.deepEqual(await sendBatch(path, '{"steps":[]}'), { stdout });
});

test('ten screenshot requests preserve prior message bytes and cache control', async t => {
  let previous = [];
  const endpoint = await messagesEndpoint('fake', { request: async (_, options) => {
    const body = JSON.parse(options.body);
    assert.equal(JSON.stringify(body.messages.slice(0, previous.length)), JSON.stringify(previous));
    assert.deepEqual(body.cache_control, { type: 'ephemeral' });
    previous = body.messages;
    return new Response('ok');
  } });
  t.after(() => endpoint.close());
  const messages = [];
  for (let i = 0; i < 10; i++) {
    messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: String(i),
      content: [{ type: 'image', data: String(i) }] }] });
    const response = await fetch(endpoint.url + '/v1/messages', { method: 'POST', headers: { 'x-api-key': endpoint.token },
      body: JSON.stringify({ model: 'claude-haiku-5-5', messages }) });
    assert.equal(await response.text(), 'ok');
  }
  assert.deepEqual(previous, messages);
});

test('Glide checks the relay title before selection and the serialized selector before acquisition', async t => {
  const sent = [], refused = [], hits = [];
  let moved = false;
  const fixture = { ...target, app: 'Firefox', bundle: 'org.mozilla.firefox', runtimeGuard: true,
    validate(xy) { hits.push(xy); if (moved) throw Error('changed fixture'); } };
  const child = fixtureSpawn(fixture, () => new EventEmitter())();
  child.connected = true;
  child.send = reply => refused.push(reply);
  child.on('message', m => sent.push(m.params));
  let id = 0;
  const evaluator = createEvaluator({ platform: 'darwin', request: async (method, params) => {
    child.emit('message', structuredClone({ type: 'driver', method, params, id: ++id }));
    if (refused.at(-1)?.id === id) throw Error('fixture');
    return { window: { app: fixture.app, title: target.title, windowId: '22', processStart: '1.2',
      pid: 42, bundleId: fixture.bundle, identityVerified: true }, text: 'standard window Fixture', readId: id };
  } });
  t.after(() => evaluator.close());
  const acquire = async code => {
    glide('js', { code }, fixture);
    await evaluator.evaluate(windowAcquisition(code)?.code ?? code);
  };
  const title = 'await cua.getApp("Firefox", {window:"Sleight Gate 12345678"})';
  for (const code of [title.replace('Firefox', 'Safari'), title.replace('12345678', 'wrong'),
    title.replace('"Sleight Gate 12345678"', 'name'), 'cua.getApp({windowId:23})',
    'cua.getApp({app:"Safari",windowId:22})'])
    assert.throws(() => glide('js', { code }, fixture), undefined, code);
  await acquire(title);
  await acquire('await cua.getApp({app:"org.mozilla.firefox", windowId:22})');
  await acquire('await cua.getApp({windowId:String(20+2)})');
  assert.deepEqual(sent, [{ selector: 'Firefox' }, { selector: { windowId: '22' }, expectedApp: fixture.bundle },
    { selector: { windowId: '22' } }]);
  await acquire('let pick={windowId:22}; pick.windowId++; await cua.getApp(pick)');
  await acquire('await cua.getApp({app:"Saf"+"ari",windowId:22})');
  moved = true;
  await acquire(title);
  assert.equal(sent.length, 3);
  assert.deepEqual(refused.map(r => r.error.delivery), ['not-sent', 'not-sent', 'not-sent']);
  assert.deepEqual(hits, Array(4).fill([270, 200]));
});

test('Review 3 gates actual Glide worker values after mutation, indexing and reassignment', async t => {
  const sent = [], refused = [], hits = [];
  const child = fixtureSpawn({ ...target, app: 'Firefox', validate: xy => hits.push(xy) }, () => new EventEmitter())();
  child.connected = true;
  child.send = reply => refused.push(reply);
  child.on('message', m => sent.push(m.method));
  const window = { app: 'Firefox', title: target.title, windowId: '22', processStart: '1.2', pid: 42,
    bundleId: 'org.mozilla.firefox', identityVerified: true };
  let id = 0;
  const evaluator = createEvaluator({ platform: 'darwin', request: async (method, params) => {
    child.emit('message', structuredClone({ type: 'driver', method, params, id: ++id }));
    if (refused.at(-1)?.id === id) throw Error('fixture');
    return { window, text: 'standard window Fixture', readId: id, truncated: false };
  } });
  t.after(() => evaluator.close());
  await evaluator.evaluate('let app = await cua.getApp("Firefox")');
  for (const code of ['const p=[1,2]; p[0]=9999; await app.click(p)',
    'let q=[1,2]; q=[9999,2]; await app.hover(q)', 'await app.scroll(JSON.parse("[9999,1]"),"down",1)',
    'const i=1; await app.drag([1,2],[[1,2],[9999,1]][i])', 'await app.pressKey("cmd+q")']) {
    const before = refused.length;
    if (!code.includes('cmd+q')) assert.ok(glide('js', { code }, { ...target, runtimeGuard: true }));
    await evaluator.evaluate(code);
    assert.equal(refused.length, before + 1, code);
    assert.equal(refused.at(-1).error.delivery, 'not-sent');
  }
  await evaluator.evaluate('await app.click([3,4])');
  assert.deepEqual(sent.filter(m => !m.startsWith('get')), ['click']);
  assert.deepEqual(hits, [[270,200],[21,52],[23,54]]);
});

test('Review 3 checks both branches recursively and rejects malformed plans before dispatch', () => {
  const hits = [], call = bridge('sleight', xy => hits.push(xy));
  const run = step => call('js', { code: 'await app.run([' + step + '])' });
  const branch = (yes, no = '{pressKey:"Return"}') =>
    '{ifVisible:{text:"x"},then:[' + yes + '],else:[' + no + ']}';
  for (const step of [branch('{pressKey:"cmd+v"}'), branch('{click:1}', '{pressKey:"super+v"}'),
    branch('{click:[9999,9999]}'), branch(branch('{click:2}', '{pressKey:"cmd+v"}')),
    branch('{click:1}', branch('{click:[500,4]}')), branch('{unknown:1}'), '{click:1,extra:0}',
    '{click:1,then:[]}', '{click:1,pressKey:"Return"}', '{ifVisible:"x",then:{click:1}}',
    '{ifVisible:"x",then:[{click:1}],else:[]}', '{fill:1}', '{}', 'null', '[]'])
    assert.equal(run(step), null, step);
  assert.ok(run(branch(branch('{click:[1,2]}'), '{click:[3,4]}')));
  assert.deepEqual(hits, [[21,52],[23,54]]);
});

test('R2 documented Glide plans and semantic click targets need no point validation', () => {
  const call = bridge('sleight', assert.fail);
  for (const code of [
    'await app.run([{ click: { text: "a.txt" } }, { pressKey: "Return" }, { fill: [{ role: "text field" }, "b.txt"] }])',
    'const {a} = obj; new Set([a]); await app.click({role:"button"})',
    'const el = app.find({label:"x"}); await app.click(el)', 'await app.click(38+1)', 'await app.click({text:"a.txt"})',
  ]) assert.deepEqual(call('js', { code }), { code }, code);
  for (const code of ['const {pressKey:p} = app; p("cmd+v")', 'app.pressKey.call(app,"cmd+v")',
    'app.click([x,9999])', 'app.click({x:9999,y:1})', 'const pt=[9999,2]; app.click(pt)'])
    assert.equal(call('js', { code }), null, code);
});

test('R3 Glide JS opens only the leased file and app', () => {
  const sent = [];
  const proxy = filter('sleight', 'TextEdit', m => sent.push(m.id), () => {}, { document: '/owned.txt' });
  for (const [id, code] of ['await cua.openFile("/owned.txt","TextEdit")', 'await cua.getApp("TextEdit")',
    'cua.openFile("/other.txt","TextEdit")', 'cua.getApp("Messages")', 'cua.getApp("TextEdit",{window:"Other"})',
    'cua.openFile("/owned.txt","Messages")'].entries())
    proxy.request({ method: 'tools/call', id, params: { name: 'js', arguments: { code } } });
  assert.deepEqual(sent, [0, 1]);
});

test('F1 Glide keys, plan steps and aliases use the same literal key policy as the native bridges', () => {
  const call = bridge('sleight');
  for (const code of [
    'app.pressKey("cmd+v")', 'app.press("meta+v")', 'app.key("super+v")', 'app.key("command+v")',
    'app.pressKey(`cmd+v`)', 'app.run([{pressKey:"cmd+v"}])', 'app["key"]("cmd+v")',
    'app.key("cmd + v")', 'app.key(["cmd","v"])', 'app.pressKey("Command+Shift+V")', 'app.key("⌘V")',
    'app.press(`super+${letter}`)', 'app.pressKey("cmd+q")', 'app.key("ctrl+left")', 'app.key("cmd+space")',
    'app["pressKey"]("cmd+x")', 'let key = app.key; key("cmd+v")', 'app.run([{ pressKey: "cmd+c" }])',
    'app.pressKey(chord)', 'app.paste("fixture")', 'app.clipboard.read()', 'app.run(steps)',
  ]) assert.equal(call('js', { code }), null, code);
  for (const code of ['await app.key("super_l+l")', 'await app.pressKey("cmd+s")', 'app.run([{pressKey:"Return"}])',
    'await app.typeText("cmd+v is text")', 'await app.getAXState()']) assert.deepEqual(call('js', { code }), { code });
});

test('F4 Glide MCP and JS point actions synchronously pay the same live hit checks as Cua', () => {
  const hits = [], validate = xy => hits.push(xy);
  const glide = bridge('sleight', validate), cua = bridge('cua', validate);
  assert.ok(cua('drag', { from_x: 7, from_y: 8, to_x: 30, to_y: 40 }));
  const expected = hits.splice(0);
  assert.deepEqual(expected, [[27, 58], [50, 90]]);
  assert.ok(glide('drag', { from: [7, 8], to: [30, 40] }));
  assert.deepEqual(hits.splice(0), expected);
  assert.ok(glide('js', { code: 'await app.drag([7,8], [30,40])' }));
  assert.deepEqual(hits.splice(0), expected);
  assert.ok(glide('hover', { at: [7, 8] }));
  assert.ok(glide('js', { code: 'await app.hover([30,40])' }));
  assert.deepEqual(hits.splice(0), expected);
  assert.ok(glide('js', { code: 'await app.run([{click:[7,8]}]); await app.scroll([30,40],"down",1)' }));
  assert.deepEqual(hits.splice(0), expected);
  assert.ok(glide('js', { code: 'await app.click(38); await app.drag(38,40)' }));
  assert.deepEqual(hits, []);
  for (const [name, args] of [['hover', { at: [500, 50] }], ['drag', { from: [1,2], to: [2,300] }],
    ['drag', { from: [1,2], to: [2,3], toWindowId: 94 }], ['js', { code: 'app.click([0,-1])' }],
    ['js', { code: 'app.drag([3,3],[500,4])' }], ['js', { code: 'app.hover(point)' }]])
    assert.equal(glide(name, args), null);
  const covered = bridge('sleight', () => { throw Error('fixture covered'); });
  assert.equal(covered('hover', { at: [10,20] }), null);
  assert.equal(covered('js', { code: 'app.click([30,40])' }), null);
});

test('Glide refuses clipboard and pasteboard methods independently of casing and nested expression form', () => {
  const call = bridge('sleight');
  for (const code of ['app.readClipboard()', 'app["writePasteboard"]("x")', 'await app.Paste("x")'])
    assert.equal(call('js', { code }), null);
});

test('F3 fixture gestures, text actions and references stay usable without granting unbounded coordinates', () => {
  const points = [], peek = bridge('peekaboo', xy => points.push(xy));
  peek('see', {}, { _meta: { snapshot_id: 'mine' } });
  assert.ok(peek('select_text', { on: 'B1', text: 'alpha' }));
  assert.ok(peek('action', { on: 'B1', action: 'AXPress' }));
  assert.ok(peek('drag', { from_coords: '25,55', to_coords: '35,65' }));
  assert.deepEqual(points.splice(0), [[25,55],[35,65]]);
  assert.equal(peek('drag', { from_coords: '25,55', to_coords: '4,4' }), null);
  assert.equal(peek('swipe', { from: '25,55', to: '35,65', to_app: 'Mail' }), null);
  assert.equal(peek('type', { coords: '1,2', text: 'a' }), null);
  assert.ok(peek('move', { coords: '25,55' }));
  const desktop = bridge('agent-desktop');
  desktop('desktop_snapshot', {}, { content: [{ text: '@s:e4' }] });
  assert.ok(desktop('desktop_drag', { from: '@s:e4', to_xy: '30,60' }));
  assert.equal(desktop('desktop_drag', { from: '@other:e1', to_xy: '30,60' }), null);
  assert.equal(desktop('desktop_mouse_move', { xy: [-1,0] }), null);
  assert.ok(desktop('desktop_hover', { ref_id: '@s:e4' }));
  assert.ok(desktop('desktop_triple_click', { ref_id: '@s:e4' }));
  assert.equal(desktop('desktop_mouse_down', { xy: '30,60' }), null);
});

test('Glide open_file admits only the exact TextEdit document from the native lease', async () => {
  const ctx = { document: '/fixture/owned.txt', windowLeases: [{ pid: 42 }] };
  await nativePreparation('sleight', { app: 'TextEdit', id: 'textedit-edit' }, ctx, null, async () => {})();
  const sent = [];
  const proxy = filter('sleight', 'TextEdit', m => sent.push(m), () => {}, ctx.h2hTarget);
  for (const [id, path] of ['/owner.txt', '/fixture/owned.txt', '/fixture/other.txt'].entries())
    proxy.request({ method: 'tools/call', id, params: { name: 'open_file', arguments: { app: 'TextEdit', path } } });
  assert.deepEqual(sent.map(m => m.id), [1]);
});
