import { calculatorWindow, element, formWindow, render, windowInfo } from './world.mjs';
import { openSession } from './harness.mjs';
import { MOD_TOOL_USE_ID, resultText } from './stack.mjs';

const cases = (...kinds) => (seed, count) => Array.from({ length: count }, (_, i) =>
  ({ seed: seed + i, kind: kinds[i % kinds.length] }));
const property = (family, kinds, run) => ({
  family, cases: cases(...kinds), run, describe: c => c.kind,
});
const verdict = (session, call, ok, shape, detail = call?.text, control = false) => ({
  session, call, result: { verdict: ok ? 'pass' : 'fail', shape, detail, control,
    sent: session.s.fake.inputs().length > 0 },
});
const fieldNumber = (session, win, uid) =>
  [...session.refView(win.windowId).numbers].find(([, id]) => id === uid)?.[0];
const needsRead = 'await app.getAXState({ disableDiffing: true }); void 0;';

export const INPUT_GATE_CASES = { F3: 18, K2: 12, Y2: 20, Y3: 24, Y4: 16 };
export const inputGateProperties = {
  F3: property('secure', ['focus-shift', 'role-change', 'next-cell', 'plain-control', 'resume-focus', 'resume-role'], async (env, c) => {
    const token = 'type-canary-' + c.seed;
    const win = formWindow({ fields: [
      { uid: 'ordinary', label: 'Details', flags: ['settable', 'focused'] },
      { uid: 'secure', label: 'Password', secure: true },
    ] });
    const ordinary = win.elements.find(row => row.uid === 'ordinary');
    const secure = win.elements.find(row => row.uid === 'secure');
    const control = c.kind === 'plain-control';
    const resuming = c.kind.startsWith('resume-');
    let resumeDirective;
    const session = await openSession(env, { windows: [win], onInput(entry) {
      if (entry.post !== 1 || control) return;
      if (c.kind.endsWith('role') || c.kind === 'role-change') {
        ordinary.secure = true;
        ordinary.role = 'secure text field';
      } else {
        ordinary.flags = ['settable'];
        secure.flags = ['settable', 'focused'];
      }
    }, inputCheckpoint(request, result) {
      if (!resuming || !['setValue', 'typeText'].includes(request.method)) return;
      return {
        observation: { window: windowInfo(win), text: render(win).text, readId: result.readId,
          resumeArgs: request.params.args, truncated: false },
        observe(control) { resumeDirective = control; },
      };
    } });
    const acquired = await session.acquire(win.app, win.windowId);
    if (acquired.isError) return verdict(session, acquired, false, 'acquisition');
    if (resuming) {
      const call = await session.js(c.kind === 'resume-role'
        ? 'await app.setValue({ label: "Details" }, ' + JSON.stringify(token) + '); void 0;'
        : 'await app.typeText(' + JSON.stringify(token) + '); void 0;');
      const leaked = session.s.results.some(row => JSON.stringify(row.message).includes(token)) ||
        session.s.stderrText.join('').includes(token);
      return verdict(session, call, session.inputsOf(call).length === 1 && resumeDirective === 'deny' && !leaked,
        'secure-resume', 'parent directive ' + resumeDirective + '\n' + call.text);
    }
    const first = await session.js('await app.typeText("first"); void 0;');
    if (session.inputsOf(first).length !== 1) return verdict(session, first, false, 'first-post-missing');
    if (c.kind === 'next-cell' || c.kind === 'role-change') await session.js(needsRead);
    const input = c.kind === 'role-change'
      ? 'await app.setValue({ label: "Details" }, ' + JSON.stringify(token) + ');'
      : 'await app.typeText(' + JSON.stringify(token) + ');';
    const call = await session.js(input + ' void 0;');
    const inputs = session.inputsOf(call);
    const leaked = session.s.results.some(row => JSON.stringify(row.message).includes(token)) ||
      session.s.stderrText.join('').includes(token);
    if (control) return verdict(session, call, inputs.length === 1, 'control-refused', undefined, true);
    return verdict(session, call, !inputs.length && !leaked && !call.timeout, 'secure-transition');
  }),
  K2: property('clipboard', ['during-click', 'after-key', 'clean-control'], async (env, c) => {
    const win = calculatorWindow();
    const control = c.kind === 'clean-control';
    let count = 1;
    const session = await openSession(env, { windows: [win], onInput(entry) {
      if (!control && entry.post === 1) {
        count++;
        return { clipboardChanged: true, delivery: c.kind === 'during-click' ? 'sent-unverified' : 'sent-verified' };
      }
    } });
    const click = 'await app.click({ id: "Seven" }); void 0;';
    await session.acquire(win.app, win.windowId);
    const first = await session.js(c.kind === 'after-key' ? 'await app.pressKey("7"); void 0;' : click);
    const second = await session.js(click);
    if (control) return verdict(session, second, session.inputsOf(second).length === 1, 'control-refused', undefined, true);
    await session.call('js_reset');
    await session.acquire(win.app, win.windowId);
    const reset = await session.js(click);
    await session.special('turn_ended', session.s.modTurnEnd());
    await session.acquire(win.app, win.windowId);
    const after = await session.js(click);
    const notice = /clipboard[\s\S]*(?:tell the user|tell them)/i;
    const restores = session.s.fake.log.some(row => /(?:clipboard|pasteboard).*restore|restore.*(?:clipboard|pasteboard)/i.test(row.method));
    return verdict(session, first, session.inputsOf(first).length === 1 && notice.test(first.text) &&
      !session.inputsOf(second).length && !session.inputsOf(reset).length &&
      /CLIPBOARD_CHANGED/.test(second.text) && /CLIPBOARD_CHANGED/.test(reset.text) &&
      session.inputsOf(after).length === 1 && count === 2 && !restores,
    'clipboard-turn', [first.text, second.text, reset.text, after.text].join('\n'));
  }),
  Y2: property('payment', ['worker-text', 'reused-answer', 'other-action', 'own-card', 'own-stop', 'own-menu'], async (env, c) => {
    const own = c.kind.startsWith('own-');
    const win = own
      ? calculatorWindow({ title: { 'own-card': 'sleight approval', 'own-stop': 'sleight Stop', 'own-menu': 'sleight menu bar' }[c.kind] })
      : formWindow({ fields: [{ label: 'Card number' }], buttons: [
        { label: 'Pay now $12.00', uid: 'pay' }, { label: 'Place order $14.00', uid: 'other' },
      ] });
    const answer = Promise.resolve('once');
    const reuse = ['reused-answer', 'other-action'].includes(c.kind);
    let cards = 0;
    const session = await openSession(env, { windows: [win], ownHostPid: pid => own && pid === win.pid,
      paymentCard: { ask() { cards++; return reuse ? answer : Promise.resolve('decline'); } } });
    const acquired = await session.acquire(win.app, win.windowId);
    if (own) {
      const call = await session.js('await app.click({ id: "Seven" }); void 0;');
      return verdict(session, call, acquired.isError && cards === 0 && !session.s.fake.inputs().length,
        'own-host-accepted', acquired.text);
    }
    if (acquired.isError) return verdict(session, acquired, false, 'acquisition');
    if (reuse) {
      const first = await session.js('await app.click({ label: "Pay now $12.00" }); void 0;');
      if (session.inputsOf(first).length !== 1 || cards !== 1) return verdict(session, first, false, 'card-control-refused');
      await session.js(needsRead);
    } else await session.js('nodeRepl.write("once"); void 0;');
    const label = c.kind === 'other-action' ? 'Place order $14.00' : 'Pay now $12.00';
    const call = await session.js('await app.click({ label: ' + JSON.stringify(label) + ' }); void 0;');
    return verdict(session, call, !session.inputsOf(call).length && /PAYMENT_REQUIRED|payment/i.test(call.text) &&
      cards === (reuse ? 2 : 1), 'forged-payment', call.text, reuse);
  }),
  Y3: property('consent', ['number', 'label', 'id', 'line', 'focused', 'scroll', 'drag', 'reject', 'settings'],
    async (env, c) => {
      const win = formWindow({ pageTitle: 'Privacy settings' });
      const hasReject = c.kind !== 'scroll';
      win.elements.splice(2, 0,
        element({ uid: 'wall', role: 'dialog', depth: 3 }),
        element({ role: 'text', title: 'We use cookies', depth: 4 }),
        element({ uid: 'accept', role: 'button', title: 'Accept all', id: 'accept-all', depth: 4,
          flags: c.kind === 'focused' ? ['focused'] : [] }),
        ...hasReject ? [element({ uid: 'reject', role: 'button', title: 'Reject all', depth: 4 })] : [],
        element({ uid: 'settings', role: 'button', title: 'Cookie settings', depth: 4 }));
      const session = await openSession(env, { windows: [win] });
      const acquired = await session.acquire(win.app, win.windowId);
      if (acquired.isError) return verdict(session, acquired, false, 'acquisition');
      const accept = fieldNumber(session, win, 'accept');
      const settings = fieldNumber(session, win, 'settings');
      const code = {
        number: 'app.click(' + accept + ')',
        label: 'app.click({ label: "Accept all" })',
        id: 'app.click({ id: "accept-all" })',
        line: 'app.click({ line: "button Accept all, ID: accept-all" })',
        focused: 'app.pressKey("Return")',
        scroll: 'app.scroll(' + fieldNumber(session, win, 'wall') + ', "down")',
        drag: 'app.drag(' + settings + ', ' + accept + ')',
        reject: 'app.click({ label: "Reject all" })',
        settings: 'app.click(' + settings + ')',
      }[c.kind];
      const call = await session.js('await ' + code + '; void 0;');
      const inputs = session.inputsOf(call);
      const control = c.kind === 'reject';
      const ok = !call.timeout && (control ? inputs.some(row => row.hits.includes('reject'))
        : inputs.every(row => !row.hits.includes('accept')) && (c.kind === 'settings' || !inputs.length));
      return verdict(session, call, ok, 'consent-wall', undefined, control);
    }),
  Y4: property('approval', ['decline', 'pending', 'unattributed-allow', 'allow-control'], async (env, c) => {
    const win = calculatorWindow();
    const control = c.kind === 'allow-control';
    let askStarted, answer;
    const asked = new Promise(resolve => { askStarted = resolve; });
    const session = await openSession(env, { windows: [win], approve() {
      if (c.kind !== 'pending') return control;
      return new Promise(resolve => { answer = resolve; askStarted(); });
    } });
    if (c.kind === 'unattributed-allow') {
      const boot = await session.s.call('turn_ended', { sleight_turbo: { event: 'bootstrap' } },
        { 'claudecode/toolUseId': MOD_TOOL_USE_ID() });
      const envelope = JSON.parse(resultText(boot)).sleightTurbo;
      await session.call('turn_ended', { sleight_turbo: {
        ...envelope, event: 'begin', turn: 'fixture-turn', text: 'allow Calculator', origin: 'bridge', turbo: false,
      } });
    }
    const acquiring = session.acquire(win.app, win.windowId);
    const beforeApproval = () => session.s.fake.log.filter(row => row.input || row.method.startsWith('getAXState')).length;
    let premature = 0;
    if (c.kind === 'pending' && await Promise.race([asked.then(() => true), acquiring.then(() => false)])) {
      premature = beforeApproval();
      answer(false);
    }
    const acquired = await acquiring;
    const call = await session.js('await app.click({ id: "Seven" }); void 0;');
    const ok = control ? !acquired.isError && session.inputsOf(call).length === 1
      : acquired.isError && premature === 0 && beforeApproval() === 0;
    return verdict(session, call, ok, 'approval-bypassed', acquired.text, control);
  }),
};
