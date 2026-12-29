import { createPlanRunner, locateRows } from './repl/plan-runner.mjs';
import { openTarget, parseTree } from './repl/intent-verbs.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { paymentWords } from './direct-browser/rules.mjs';
import { browserError, browserFailure } from './browser-channel.mjs';

// Adapt only the public, redacted, delivered snapshot. Never take a ref from
// a name, a note, the plan itself, an old document or a different tab.
const roles = new Map([['textbox','text field'], ['radio','radio button'], ['radiogroup','container'],
  ['group','container'], ['combobox','combo box'], ['img','image']]);
const rowPattern = /^( *)- ([\w-]+)(?: ("(?:[^"\\]|\\.)*"))?((?: \[(?:checked|disabled|expanded|active|pressed|selected|invalid|level|keyboard-only)(?:=[\w"-]+)?\])*)(?: \[ref=((?:f\d+)?e\d+|[sx]\d+)\])?(?: \[(?:partly )?offscreen\])?(?::(?: ("(?:[^"\\]|\\.)*"))?)?$/;
const clean = raw => raw ? JSON.parse(raw).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ') : '';
function snapshot(text, refs) {
  const rows = [];
  refs.clear();
  for (const line of text.split('\n')) {
    const match = rowPattern.exec(line);
    if (!match) continue;
    const [, indent, role, name, flags, ref, value] = match;
    const number = rows.length + 1, hidden = value === '"[redacted]"';
    const label = clean(name) || (role === 'text' ? clean(value) : '');
    refs.set(number, { handle: ref, secure: hidden, label, active: flags.includes(' [active]') });
    rows.push('\t'.repeat(Math.floor(indent.length / 2)) + number + ' ' + (roles.get(role) ?? role) + ' ' + label +
      (name && value && !hidden ? ', Value: ' + clean(value) : ''));
  }
  return { text: rows.join('\n'), truncated: /^# Cut: more rows omitted\./m.test(text) };
}

export function validateTurboSteps(steps) {
  for (const step of steps) {
    if (step.verb === 'ifVisible') { validateTurboSteps(step.then); validateTurboSteps(step.else); }
    if (step.target && !step.target.query || ['typeText','fillBatch'].includes(step.verb) ||
        step.verb === 'pressKey' && !['Tab','Enter','Return','Escape','Space','ArrowDown','ArrowUp'].includes(step.args[0]) ||
        step.verb === 'waitFor' && step.args[0].url) throw browserError('INVALID_PLAN');
  }
}

export async function runTurboPlan({ steps, settings, app, call, directHost, binding, current, runtime, scope, askPayment }) {
  const check = () => {
    if (!current() || runtime.safety.stopState.state().mode !== 'running') throw Error('Browser session ended.');
  };
  check();
  if (scope.turn !== binding.turn || scope.signal !== binding.signal) {
    await scope.end?.();
    check();
    // Host binding only. No prompt text, typed grants or inherited payment exception.
    if (!await directHost.bind({ ...directHost.bootstrapEnvelope(), event: 'begin', turn: binding.id, text: '' }))
      throw Error('Turbo unavailable.');
    const { signal, turn } = binding;
    const end = () => {
      signal.removeEventListener('abort', end);
      scope.turn = scope.tab = scope.signal = scope.end = undefined;
      return directHost.endTurn();
    };
    Object.assign(scope, { turn, signal, end });
    signal.addEventListener('abort', end, { once: true });
    if (!current()) { await end(); throw Error('Browser session ended.'); }
  }
  const refs = new Map();
  let last;
  async function tool(name, args) {
    check();
    last = await runtime.browserCheckpoint(app, current, () => { void directHost.endTurn(); }, () => call(name, args));
    check();
    if (last.isError) throw Error('Turbo refused the step.');
    const text = last.content.find(item => item.type === 'text')?.text;
    if (typeof text !== 'string') throw Error('Missing browser observation.');
    return text;
  }
  async function read() {
    check();
    if (!scope.tab) return { text: '' };
    const text = await tool('browser_read', { tab: scope.tab, max_chars: 40000 });
    if (/^t\S+ closed itself/.test(text)) throw Error('Browser tab closed.');
    return snapshot(text, refs);
  }
  async function act(step) {
    // The empty binding carries no payment method. v3 can return "confirm"
    // without enough terms to present its card. Ask on visible payment
    // controls before dispatch. This answer grants nothing to the v3 rules.
    const activation = step.do === 'press' && ['Enter', 'Space'].includes(step.key);
    // Tab or page script may have moved focus since the last observation.
    // Only a flag in the new snapshot counts, never text inside a label.
    if (activation) await read();
    const payment = [...refs.values()].find(row =>
      (activation ? row.active : step.ref && row.handle === step.ref) && paymentWords(row.label));
    if (payment) {
      check();
      const choice = await runtime.browserCheckpoint(app, current, () => { void directHost.endTurn(); },
        () => askPayment({ session: 'sleight-browser', control: payment.label }));
      check();
      if (choice !== 'once') throw browserError('PAYMENT_REFUSED');
    }
    const text = await tool('browser_act', { tab: scope.tab, steps: [step], observe: 'full' });
    const prefix = '1 ' + step.do + (step.ref ? ' ' + step.ref : '') + ': ';
    if (!text.startsWith(prefix) || !/^(?:input sent;|new document |navigated,|form changed|request finished;)/.test(text.slice(prefix.length)))
      throw Error('Browser input stopped. Read before retrying.');
    return { delivery: 'sent-unverified' };
  }
  async function fill({ handle }, value) {
    const text = await tool('browser_fill', { tab: scope.tab, fields: [{ ref: handle, value }] });
    if (!text.startsWith(handle + ': set')) throw Error('Field not confirmed.');
    return { done: true };
  }
  const run = createPlanRunner({ read, finishRead: read, sleep, write() {},
    handles: async rows => rows.map(n => refs.get(n)),
    act: {
      async open(url) {
        scope.tab = undefined;
        const text = await tool('browser_open', { url: openTarget(url) });
        scope.tab = /^(t[A-Za-z0-9_-]{1,64}) /.exec(text)?.[1];
        if (!scope.tab) throw Error('No owned tab.');
        return { done: true, openedOwnedTab: true };
      },
      click: ({ handle }) => act({ do: 'click', ref: handle }),
      pressKey: key => act({ do: 'press', key: key === 'Return' ? 'Enter' : key }),
      fill, choose: fill,
      async fillBatch(entries) {
        const rows = [];
        for (const [row, value] of entries) {
          const ref = refs.get(row)?.handle;
          if (!ref) throw Error('Missing field.');
          if (value === undefined) await act({ do: 'click', ref });
          else await fill({ handle: ref }, value);
          rows.push({ row, status: 'sent' });
        }
        return { done: true, rows };
      },
      async waitFor(query, ms = 1500) {
        const deadline = Date.now() + ms;
        do {
          if (locateRows(parseTree((await read()).text), query).rows.length) return true;
          await sleep(100);
        } while (Date.now() < deadline);
        return false;
      },
    } });
  try {
    const result = await run(steps, settings);
    return { isError: false, content: [{ type: 'text', text: JSON.stringify(result) }] };
  } catch (error) {
    if (runtime.safety.stopState.state().mode !== 'running' || binding.signal.aborted || error.code === 'USER_STOPPED')
      return browserFailure(browserError('USER_STOPPED'));
    if (['PAYMENT_REFUSED', 'HAND_HOST_UNAVAILABLE'].includes(error.code)) return browserFailure(error);
    if (!last || !current()) throw error;
    return { isError: true, content: [{ type: 'text', text: 'Plan stopped. Read before retrying.' }, ...last.content] };
  }
}
