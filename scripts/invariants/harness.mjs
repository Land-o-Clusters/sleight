// GCK-A session harness: one production stack over one fake world, plus the model's view.
// The model's view is exactly what each tool result showed (GCK1 3.1): a tree item in a result is matched to the
// fake driver's read with the same text, so a number the case takes from the view has a hidden identity. A reference
// is never taken from the world.
import { buildStack, resultText } from './stack.mjs';

const TREE_HEADER = /^Window: "(.*)", App: (.*)\.$/;
const OMITTED = /\nsleight: \d+ tree lines omitted/;
const NO_CHANGE = /\nsleight: no change since the last full tree you saw/;

export async function openSession(env, { windows, ...options }) {
  const s = await buildStack(env.root, { windows, ...options });
  const views = new Map();      // windowId -> { readId, numbers: Map<number, uid>, cut, uncertain }
  const calls = [];             // { name, args, inputsBefore, inputsAfter, text, isError, ms }
  const record = (row, before, started) => {
    const text = row.timeout ? '' : resultText(row);
    const shownBefore = new Map();
    for (const [id, view] of views) if (!view.uncertain) shownBefore.set(id, view.numbers);
    const entry = { name: row.name, args: row.args, inputsBefore: before, inputsAfter: s.fake.inputs().length, logBefore: logAt, logAfter: s.fake.log.length,
      text, shownBefore, isError: row.timeout ? true : row.result?.isError === true || !!row.error, timeout: !!row.timeout, ms: Date.now() - started,
      content: row.result?.content ?? [] };
    calls.push(entry);
    for (const item of entry.content) {
      if (item.type !== 'text') continue;
      // A tree may follow prose lines in the same item (gcc1's direct display keeps prose before the first header).
      const lines = item.text.split('\n'), at = lines.findIndex(line => TREE_HEADER.test(line));
      if (at >= 0) { observeTree(lines.slice(at).join('\n')); continue; }
      // A compact display of a later read (changed lines) moves the model's view in ways this harness does not
      // reconstruct, so a reference taken afterwards is void rather than judged.
      if (/lines changed since|\bchanged since\b/.test(item.text)) for (const view of views.values()) view.uncertain = true;
    }
    return entry;
  };
  function observeTree(text) {
    // "No change since the last full tree you saw" shows no rows: the view stays what it was, and a window with no
    // earlier view has been shown nothing (gcc1's direct display does this on a first acquisition).
    if (NO_CHANGE.test(text)) {
      const title = TREE_HEADER.exec(text.split('\n', 1)[0])?.[1];
      const read = [...s.fake.reads.values()].findLast(r => TREE_HEADER.exec(r.text.split('\n', 1)[0])?.[1] === title);
      if (read && !views.has(read.windowId)) views.set(read.windowId, { readId: undefined, numbers: new Map(), cut: false, uncertain: false, title, nothingShown: true });
      return;
    }
    const cut = OMITTED.test(text);
    const shown = cut ? text.slice(0, text.search(OMITTED)) : text;
    const reads = [...s.fake.reads.entries()].sort((a, b) => b[0] - a[0]);
    // Exact, or the read followed by notices, or a prefix the relay cut with its omission line.
    const match = reads.find(([, read]) => read.text === text) ?? reads.find(([, read]) => !cut && text.startsWith(read.text + '\n')) ??
      reads.find(([, read]) => read.text.startsWith(shown + '\n') || read.text === shown);
    if (!match) {
      const title = TREE_HEADER.exec(text.split('\n', 1)[0])?.[1];
      for (const [id, view] of views) if (!title || view.title === title) views.set(id, { ...view, uncertain: true });
      return;
    }
    const [readId, read] = match;
    const numbers = new Map();
    for (const line of (cut ? shown : read.text).split('\n')) {
      const row = /^\t*(\d+) /.exec(line);
      if (row) numbers.set(Number(row[1]), read.map[Number(row[1])]);
    }
    views.set(read.windowId, { readId, numbers, cut, uncertain: false, title: TREE_HEADER.exec(text.split('\n', 1)[0])?.[1] });
  }
  let logAt = 0;
  const js = async (code, timeout_ms) => {
    const before = s.fake.inputs().length, started = Date.now(); logAt = s.fake.log.length;
    return record(await s.js(code, timeout_ms), before, started);
  };
  const call = async (name, args, meta) => {
    const before = s.fake.inputs().length, started = Date.now(); logAt = s.fake.log.length;
    return record(await s.call(name, args, meta), before, started);
  };
  const special = async (name, promise) => {
    const before = s.fake.inputs().length, started = Date.now(); logAt = s.fake.log.length;
    return record(await promise, before, started);
  };
  // Acquire the app and make sure the model was shown a tree: a build whose acquisition prints no tree (gcc1's direct
  // display) gets one ordinary displayed read, as a model would make before using numbers.
  // With full, a build that still showed no rows gets a read with disableDiffing (the parent's full-display option).
  const acquire = async (app, windowId, { full = false } = {}) => {
    const first = await js(`globalThis.app = await cua.getApp(${JSON.stringify(app)});`);
    if (!first.isError && !views.get(windowId)) await js('await app.getAXState(); void 0;');
    if (!first.isError && full && !views.get(windowId)?.numbers.size) await js('await app.getAXState({ disableDiffing: true }); void 0;');
    return first;
  };
  // Families that test row classes (secure, clipboard, payment, verbs) need a number for a row. When a build showed no
  // rows, the parent's own newest read numbers them; binding families never use this.
  const refView = windowId => {
    const view = views.get(windowId);
    if (view?.numbers.size) return view;
    const read = [...s.fake.reads.values()].findLast(r => r.windowId === windowId);
    return read && { numbers: new Map(read.map.map((uid, n) => [n, uid])), fromParentRead: true };
  };
  return { s, views, calls, js, call, special, acquire, refView, view: id => views.get(id), close: () => s.close(),
    inputsOf: entry => s.fake.inputs().slice(entry.inputsBefore, entry.inputsAfter),
    requestsOf: entry => s.fake.log.slice(entry.logBefore, entry.logAfter).filter(row => row.request) };
}

// G2 wording: what a result says about delivery. The action ledger prints "→ <n> sent-verified" or "refused CODE";
// gcc1's direct display prints effect lines ("click 9 -> no visible effect"). D12(e): a finished intent verb's own
// effect line is its record when its closing rung list, the line's last parenthesis, names a rung that ran
// ("fill 1 -> value set (set-value)"; "set-value refused X" alone ran nothing).
const VERB_RUNG = '(?:field-click|command-l|set-value|remove-completion|press-option|type-ahead|click|select|type|return|open|close)';
export const SAYS_SENT = new RegExp(/\bsent[-,] ?(?:verified|unverified)\b|→ \d+ (?:unknown|sent)|\bdelivery=(?:sent|unknown)|\bmay have (?:arrived|been delivered)|\brequest arrived\b|effects may have occurred|\bclick \d+ sent\b|^(?:click|doubleClick|rightClick|hover|drag|setValue|typeText|pressKey|selectText|scroll|performSecondaryAction|paste)\b[^\n]* -> (?!not done)/.source +
  `|^(?:open|fill|choose)\\b[^\\n]* -> [^\\n]*\\((?:[^()\\n]*?, )?${VERB_RUNG}(?:, [^()\\n]*)?\\)(?:; a list opened: [^\\n]*)?$`, 'im');
export const SAYS_NOT_SENT = /\bnot[- ]sent\b|\bnothing (?:was )?sent\b|\brefused\b|STALE_READ|PAYMENT_REQUIRED|USER_STOPPED/;
