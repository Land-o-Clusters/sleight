// GCK-A fake driver: speaks the driver protocol over the world and logs every request with the hidden identity
// each input hit. Native binding is modelled the way DriverTree.swift:1657 binds: a number or selector is looked up
// in the exact read map the request names (params.readId). The driver does not enforce Stop, pause, payment or
// secure-field rules: those are what the parent is tested on, so a post the parent sends is always logged as hit.
import { render, windowInfo } from './world.mjs';
import { isDeepStrictEqual } from 'node:util';

export const INPUT_METHODS = ['click', 'doubleClick', 'rightClick', 'scroll', 'drag', 'hover', 'typeText', 'pressKey',
  'modifiers', 'setValue', 'selectText', 'performSecondaryAction', 'paste'];

const selectorHit = (win, map, target) => {
  const rows = map.map((uid, n) => ({ n, el: win.all.get(uid) })).filter(row => row.el);
  const match = rows.filter(({ el }) => typeof target.id === 'string' ? el.id === target.id :
    typeof target.label === 'string' ? (el.title ?? el.desc) === target.label :
    target.focused === true ? el.flags.includes('focused') : false);
  return match.length === 1 ? match[0].el.uid : undefined;
};

export function createFakeDriver({ windows, canary, onInput, onRead, readOptions } = {}) {
  const log = [], reads = new Map(), gateDecisions = [], pendingDecisions = [];
  let readId = 0, posts = 0;
  const byId = id => windows.find(win => win.windowId === String(id));
  const allOf = win => { const all = new Map(); for (const el of win.elements) all.set(el.uid, el); return all; };
  const withCanary = value => canary ? { ...value, effect: canary, mismatch: canary, note: canary } : value;
  function hitOf(win, method, params) {
    const map = reads.get(params.readId)?.map ?? [];
    const view = { ...win, all: allOf(win) };
    const at = value => {
      if (Number.isSafeInteger(value)) return map[value] ?? 'missing:' + value;
      if (Array.isArray(value)) return 'point:' + value.join(',');
      if (value && typeof value === 'object') return selectorHit(view, map, value) ?? 'unresolved:' + JSON.stringify(value);
      return undefined;
    };
    const hits = [];
    if (params.target !== undefined) hits.push(at(params.target));
    if (['click', 'doubleClick', 'rightClick', 'scroll', 'hover', 'setValue', 'selectText', 'performSecondaryAction'].includes(method)) hits.push(at(params.args?.[0]));
    if (method === 'drag') hits.push(at(params.args?.[0]), at(params.args?.[1]));
    if (['typeText', 'pressKey', 'paste', 'modifiers'].includes(method) && params.target === undefined)
      hits.push(win.elements.find(el => el.flags.includes('focused'))?.uid ?? 'window:' + win.windowId);
    return hits;
  }
  async function request(method, params = {}) {
    const entry = { method, params: structuredClone(params), at: log.length };
    log.push(entry);
    if (method === 'ping') return { build: 'a'.repeat(64) };
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'rendererRestore') return { restored: true, token: params.args?.[0]?.lease?.token };
    if (method === 'personState') return { token: 'fixture', personTookOver: false, targetActive: false, inputSource: 'hid state', touchEpoch: 0 };
    if (method === 'resolveApp') {
      const query = String(params.app ?? params.query ?? params.name ?? params.bundleId ?? '').toLowerCase();
      const matches = windows.filter(win => [win.app, win.bundleId].some(v => v.toLowerCase() === query));
      const list = matches.length ? matches : windows.slice(0, 1);
      const app = list[0];
      return { app: { id: app.bundleId, name: app.app, pid: app.pid, processStart: app.processStart }, windows: list.map(windowInfo) };
    }
    // The helper's census of the bound window's app (DriverTree.swift appModals): every AX window of that process, and
    // the first dialog or alert among the others. The world's windows carry their subrole as windowSubrole.
    if (method === 'appModals') {
      const win = byId(params.windowId);
      if (!win || win.processStart !== params.processStart) throw Object.assign(Error('AX_UNAVAILABLE'), { code: 'AX_UNAVAILABLE' });
      const own = windows.filter(other => other.pid === win.pid);
      const modal = own.find(other => other !== win && ['AXDialog', 'AXSystemDialog'].includes(windowInfo(other).windowSubrole));
      return { modal: modal ? windowInfo(modal).windowSubrole : null, windows: own.length };
    }
    if (method === 'verifyWindowIdentity') {
      const win = byId(params.windowId) ?? windows[0];
      return { window: windowInfo(win) };
    }
    if (method === 'getAXState') {
      const win = byId(params.windowId) ?? windows[0];
      onRead?.(win, readId + 1);
      const shape = readOptions?.(win, readId + 1) ?? {};
      const read = render(win, shape);
      reads.set(++readId, { map: read.map, windowId: win.windowId, text: read.text });
      entry.readId = readId;
      return { window: windowInfo(win), text: read.text, readId, truncated: read.truncated,
        ...read.incomplete ? { incompleteSubtrees: read.incomplete } : {} };
    }
    // The driver client's cleanup release (driver-client.mjs: modifiers with no window and no arguments) lets go of held
    // keys after a Stop or a cancel. It is sleight's own release, logged apart from input (S1 "apart from releases").
    if (method === 'modifiers' && params.windowId === undefined && params.args === undefined) { entry.release = true; return {}; }
    if (INPUT_METHODS.includes(method)) {
      const win = byId(params.windowId) ?? windows[0];
      entry.request = true;
      for (const decision of pendingDecisions.splice(0)) {
        if (decision.method === method && isDeepStrictEqual(decision.params, params))
          gateDecisions.push({ request: entry.at, allowed: decision.allowed });
      }
      entry.input = true; entry.post = ++posts;
      entry.hits = hitOf(win, method, params);
      const reply = await onInput?.(entry, win);
      // A fake native refusal that sent nothing is a request, not an input (G2 judges inputs).
      if (reply instanceof Error) { if (reply.delivery === 'not-sent') { entry.input = false; posts--; } throw reply; }
      const current = reads.get(params.readId) ? params.readId : readId;
      return withCanary({ window: windowInfo(win), readId: current, delivery: 'sent-verified', retry: 'read-first', ...reply });
    }
    if (method === 'getScreenshot' || method === 'getAXStateAndScreenshot') {
      throw Object.assign(Error('UNSUPPORTED'), { code: 'UNSUPPORTED_METHOD', delivery: 'not-sent', retry: 'safe' });
    }
    return {};
  }
  const recordDecision = (method, params, allowed = true) => {
    if (INPUT_METHODS.includes(method)) pendingDecisions.push({ method, params: structuredClone(params), allowed });
  };
  return { request, log, reads, gateDecisions, recordDecision, inputs: () => log.filter(row => row.input), readMap: id => reads.get(id) };
}
