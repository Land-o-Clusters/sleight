// Turbo for tests/fixtures/approvalcheck-world.mjs: the relay's own bridge and the worker's own protocol, over a wire in
// memory. The app under test is one the operator opted in, and its debugger was allowed before. What only the native card and
// the app's own host can show stays out: tests/direct-browser-electron-*.test.mjs has that.
import { EventEmitter } from 'node:events';

// told: the apps the worker was last given. passed: how many calls the relay sent on to it.
export async function turboWire(product, app, { moved, reached, note }) {
  const seen = { told: undefined, passed: 0 }, child = new EventEmitter(), end = new EventEmitter();
  const wire = (from, to) => { from.connected = true; from.send = (frame, done) => {
    moved(); if (frame.method === 'call') seen.passed++;
    setImmediate(() => { done?.(); if (to.connected) to.emit('message', structuredClone(frame)); });
  }; };
  wire(child, end); wire(end, child);
  child.disconnect = () => { if (!child.connected) return; child.connected = end.connected = false; end.emit('disconnect'); child.emit('disconnect'); child.emit('exit', 0); child.emit('close', 0); };
  child.kill = () => { child.disconnect(); return true; };
  child.unref = () => {};
  const worker = product.turbo.serveV3Worker({ channel: end, browser: 'bfixture',
    async begin(_message, _binding, { apps }) {
      seen.told = [...apps];
      return { apps: apps.filter(id => id === app.id), delivered: () => true, end: async () => ({ revoked: true, cleanup: [] }), async call() {
        if (!seen.told.includes(app.id)) return { text: 'This app is not approved.', isError: true };
        reached.push(app.id); note(`Turbo acts in ${app.name}`);
        return { text: 'Done.', isError: false };
      } };
    }, approvals: apps => { seen.told = [...apps]; } });
  const bridge = await product.turbo.createV3Bridge({}, { readConfig: () => ({}), acceptPackage: () => ({ current: () => true }), shareConsent: () => undefined, tracePhase: () => {},
    forkWorker: () => { setImmediate(() => worker.ready()); return child; } });
  return { seen, options: { directHost: bridge, directBrowser: product.turbo.createV3Frontend(bridge) }, close: () => child.disconnect() };
}
