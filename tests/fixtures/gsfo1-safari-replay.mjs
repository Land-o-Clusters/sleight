import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTree, valueOf } from '../../plugins/sleight/lib/repl/intent-verbs.mjs';
import { fixture } from './gls2-runtime.mjs';
import { promptTurns } from './authenticated-prompt.mjs';

export const openStepToken = '00000000-0000-4000-8000-000000000001';

export function safariTrace(slot) {
  const { written, landed } = JSON.parse(readFileSync(new URL(`./gsfo1-safari-${slot}.json`, import.meta.url)));
  return { written: renumber(written.join('\n')), landed: renumber(landed.join('\n')) };
}

export function withSafariCompletionDestination(trace, destination) {
  return { ...trace, written: trace.written.replace(
    /^(\t+\d+ cell \(selected, collapsed\) Description: .+, )([^\n]+)(, ID: TopHit)(\n(?:\t{8,}[^\n]*\n)+)/m,
    (_line, prefix, old, suffix, children) => prefix + destination + suffix + children.replaceAll(old, destination),
  ) };
}

function renumber(tree) {
  const numbers = new Map();
  return tree.replace(/^(\t*|The focused UI element is )(\d+) /gm, (_, prefix, id) => {
    if (!numbers.has(id)) numbers.set(id, numbers.size);
    return `${prefix}${numbers.get(id)} `;
  });
}

export async function safariOpenReplay(t, { trace, url, requested = url, fieldValue = url, admissionValue, admissionTree,
  start = () => ({ modal: null, openStepToken }),
  publish = () => ({ modal: null, windows: 1 }), bundleId = 'com.apple.Safari',
  prepareTurn, beforeReturnAdmission, pageText, prompt = 'Open "' + requested + '".', writeAttached = false, returnAttached = false,
  initialFocused = true }) {
  const field = /^\t+\d+ text field .*smart search field.*$/m.exec(trace.written)[0];
  const initial = renumber(trace.written.replaceAll(field.trim(), field.trim().replace(`, Value: ${url}`, ''))
    .replace(/^\t{3}\d+ scroll area Secondary Actions:[^\n]*\n(?:^\t{4,}.+\n)*/m, '') +
    (pageText ? '\n\t91 web area Description: Fixture\n\t\t92 text ' + pageText : ''));
  const title = /^Window: "([^"]+)"/.exec(initial)[1];
  const landed = trace.landed.replace(/^Window: [^\n]+/, `Window: "${title}", App: Safari.`);
  const actions = [], censuses = [];
  let wrote = false, returned = false, writtenReads = 0, turns;
  const before = initialFocused ? initial : initial.replace('(focused, settable) Description: smart search field',
    '(settable) Description: smart search field').replace(/^The focused UI element is .+$/m, '');
  const h = await fixture(t, { initial: before, wireClient: true, realPolicy: true, sentVerified: true,
    desktopTurns: true,
    windowPatch: { app: 'Safari', bundleId, title, windowSubrole: 'AXStandardWindow' },
    async onRequest(method, params, { current, window, nextReadId }) {
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart, running: true }, windows: [window] };
      if (method === 'appModals') {
        censuses.push(params);
        if (params.openEnvelope?.phase === 'start') return start(params);
        if (params.openEnvelope?.phase === 'publish') return publish(params);
        return { modal: null, windows: 1 };
      }
      if (method === 'personState') return { token: 'fixture', personTookOver: false, targetActive: false,
        touchEpoch: 0, strictMode: false, inputSource: 'hid state' };
      // The first read after the write is the parent's action admission, not a verb rung.
      if (method === 'getAXState' && wrote && !returned && ++writtenReads === 1) {
        if (admissionValue) h.change(trace.written.replaceAll(url, admissionValue));
        if (admissionTree) h.change(admissionTree);
        if (beforeReturnAdmission) await beforeReturnAdmission(turns);
      }
      if (!['click', 'setValue', 'pressKey', 'typeText'].includes(method)) return;
      if (params.openStep?.stage === 'submit') {
        const tree = parseTree(current);
        if (valueOf(tree.focused) !== url) throw Object.assign(Error('OPEN_VALUE_MISMATCH'), {
          code: 'OPEN_VALUE_MISMATCH', delivery: 'not-sent', retry: 'safe',
        });
      }
      actions.push([method, ...params.args]);
      const observed = text => ({ window, text, readId: nextReadId(), settled: true, truncated: false,
        personTookOver: false, delivery: 'sent-verified' });
      if (method === 'pressKey' && params.openLocation && params.args[0] === 'super+l') {
        h.change(initial);
        return { ...observed(initial), keysDelivered: 1, requiresRead: true };
      }
      if (method === 'typeText' || method === 'setValue') {
        wrote = true;
        const written = trace.written.replaceAll(url, fieldValue);
        h.change(written);
        if (writeAttached) return observed(written);
      }
      if (method === 'pressKey' && params.args[0] === 'Return') {
        returned = true;
        h.change(landed);
        if (returnAttached) return observed(landed);
      }
      return { window, delivery: 'sent-verified' };
    },
  });
  if (prepareTurn || prompt !== null) {
    turns = await promptTurns(h.call);
    if (prepareTurn) await prepareTurn(turns);
    else assert.equal((await turns.begin(prompt)).isError, false);
  }
  const acquire = await h.js('let app = await cua.getApp({windowId: "101"});');
  assert.equal(acquire.isError, false, acquire.content.find(item => item.text?.startsWith('sleight:'))?.text);
  const result = await h.js(`await app.open(${JSON.stringify(requested)}, {timeoutMs: 0});`);
  return { h, result, actions, censuses, returned };
}
