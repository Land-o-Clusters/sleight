// Offline relay transport and OS-call fakes. No native helper process is started.
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelay } from '../../plugins/sleight/lib/relay.mjs';
import { InputLease } from '../../plugins/sleight/lib/input-lease.mjs';
import { registerTemp } from '../../scripts/temp-leftovers.mjs';
import { inspect } from './window-identity-fixture.mjs';

export const settle = () => new Promise(resolve => setImmediate(resolve));
export const appId = 'com.apple.TextEdit';
export function identityRelay(t, { relayFactory = createRelay, sources, health = true, tree = true, ...options } = {}) {
  const directory = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-ad3y-')));
  const state = { number: 11, pid: 123, processStart: 1, status: 'ok', numbers: undefined, unavailable: false };
  const requests = [], observations = [], events = [], forwarded = [], received = [];
  const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
  for (const [stream, output] of [[serverIn, forwarded], [clientOut, received]]) {
    stream.setEncoding('utf8').on('data', data => data.split('\n').filter(Boolean).forEach(line => output.push(JSON.parse(line))));
  }
  const inputLease = new InputLease({ directory, holder: 'ad3y' });
  const relay = relayFactory({ clientIn, clientOut, serverIn, serverOut, inputLease, changeReview: false,
    runningProbe: () => ({ status: 'responding' }),
    ...(health ? { spaceProbe: () => ({ status: 'responding', pid: state.pid, processStart: state.processStart,
      windows: 1, allWindows: 1, windowNumbers: [state.number], ...state.health }) } : {}),
    trace: (direction, msg) => { if (direction.startsWith('native-window-')) events.push({ direction, ...msg }); },
    windowIdentity: request => {
      requests.push(structuredClone(request));
      const observed = inspect(request, state.numbers ?? [null], state.focused ?? 0, true, [], (_app, windows, _list, runtime) => {
        windows.forEach(window => { window.missing = ['AXWindowNumber', 'AXDocument']; });
        runtime.cgNumber = state.numbers ? undefined : state.number;
        runtime.running.processIdentifier = state.pid;
        runtime.running.launchDate.timeIntervalSince1970 = state.processStart;
        runtime.cgUnavailable = state.status === 'unknown' || state.unavailable;
        if (state.numbers) runtime.cgWindows = windows.map((window, i) => ({ kCGWindowOwnerPID: state.pid,
          kCGWindowLayer: 0, kCGWindowNumber: state.numbers[i], kCGWindowName: window.AXTitle,
          kCGWindowBounds: { X: window.AXPosition.x, Y: window.AXPosition.y, Width: window.AXSize.width, Height: window.AXSize.height } }));
      }, sources);
      observations.push(observed);
      state.afterInspect?.(request, observed);
      return observed;
    }, ...options });
  t.after(() => relay.close());
  const call = (id, name, args) => clientIn.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call',
    params: { name, arguments: args } }) + '\n');
  const send = (id, code) => call(id, 'js', { code });
  const reply = (id, text = 'Window: "Untitled", App: TextEdit.' + (tree ? '\n0 standard window Untitled\n1 button Next' : '')) =>
    serverOut.write(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }],
      _meta: { 'codex/toolSurface': { app: { appId } } } } }) + '\n');
  const read = async (id, code = 'await app.getAXState()', text) => {
    send(id, code); await settle();
    assert.equal(forwarded.at(-1).id, id);
    reply(id, text); await settle();
    assert.equal(received.at(-1).id, id);
  };
  return { state, requests, observations, events, forwarded, received, relay, call, send, reply, read };
}

// Peer factory for engine-path semantic cases run over Glide's real driver client.
export async function glideIdentityRelay(t, options = {}) {
  const { fixture } = await import('../fixtures/gls2-runtime.mjs');
  return fixture(t, { wireClient: true, ...options });
}

// Same tree/action contract as an in-realm native fixture. The peer uses the
// production relay, own runtime, worker and real protocol client. Only AX and
// the event sink are replaced. A test supplies the same snapshots to both peers.
export function glideTreePeer(t, { before, snapshots, code, clicked, output }) {
  return { async run() {
    // Adapt the engine fixture's app header to this peer's native identity.
    const nativeHeader = value => {
      const lines = value.split('\n'), rows = new Map(lines.slice(1).filter(line => /^\t*\d+ /.test(line)).map(line => [Number(line.trim().split(' ')[0]), line]));
      const max = Math.max(...rows.keys());
      // Native trees number densely. Inert gap rows adapt the engine fixture's
      // sparse IDs without changing any target number or requested action.
      return 'Window: "Calculator", App: Calculator.\n' + Array.from({length:max + 1}, (_, n) =>
        rows.get(n) ?? '\t' + n + ' text Adapter gap ' + n).join('\n') + '\n' + lines.filter(line => /^The focused UI element/.test(line)).join('\n');
    };
    before = nativeHeader(before); snapshots = snapshots.map(nativeHeader);
    let read = -1, readId = 0, current = before;
    const header = /^Window: "(.*)", App: (.*)\.$/.exec(before.split('\n')[0]);
    const f = await glideIdentityRelay(t, {initial: before, windowPatch:{title:header[1], app:header[2]}, plainAction: true, freshAdmission: true, onRequest(method, params, state) {
      if (method === 'getAXState') {
        current = read < 0 ? before : snapshots[Math.min(read, snapshots.length - 1)]; read++;
        return {window:state.window, text:current, readId:++readId, truncated:false};
      }
      if (method === 'click') {
        let target = params.args[0];
        if (target && typeof target === 'object' && target.line) {
          const row = current.split('\n').find(line => line.trim().replace(/^\d+ /, '') === target.line);
          assert.ok(row, 'remapped line exists in native map'); target = Number(row.trim().split(' ')[0]);
        }
        clicked.push(target);
        return {window:state.window, readId, delivery:'sent-verified'};
      }
    }});
    const acquired = await f.js('let app=await cua.getApp("Calculator");');
    assert.equal(acquired.isError, false, JSON.stringify(acquired));
    const result = await f.js(code);
    output.push(...result.content.map(item => item.text ?? ''));
    if (result.isError) throw Error('sleight stopped before: ' + output.join('\n'));
  }};
}
