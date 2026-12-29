// app.run(steps, { stopOn }): one js call runs a plan of the existing verbs with no host turn between steps.
// Each step calls the same verb or primitive a single call uses, so the parent and driver admit every input
// as they would on its own (Stop, a person's touch, payment, approval, secure fields, OS prompts, clipboard,
// terminals). The runner adds no check. It resolves query targets against a fresh read of the window, with no
// model call, and returns when the plan ends, when a step's target is missing or ambiguous, when a stopOn text
// appears, or when a sheet or dialog covers the target. Those returns are flow control. Stop, a person's
// touch and every refusal leave the plan the way they leave a single call, after one progress line.
import { parseTree, findRows, covered, valueOf, webArea, fallbackRefusal, openTarget, batchRating, BATCH_CHOICE_ROLES, FILL_BATCH_LIMIT,
  TEXT_ROLES, OPENER_ROLES } from './intent-verbs.mjs';

export const PLAN_STEP_LIMIT = 32;
export const PLAN_VERBS = Object.freeze(['open', 'click', 'fill', 'fillBatch', 'form', 'choose', 'pressKey', 'typeText', 'waitFor',
  'read', 'ifVisible']);
const TARGETED = new Set(['click', 'fill', 'choose', 'read']);
const INPUT = new Set(['open', 'click', 'fill', 'fillBatch', 'form', 'choose', 'pressKey', 'typeText']);
const QUERY_KEYS = ['role', 'label', 'text', 'id', 'near'];
const HANDLE = /^h[0-9a-f]{32}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
export const PLAN_WAIT_MS = 1500;
const POLL_MS = 150;
const MAX_STOP_ON = 8;
const READ_ROWS = 5;
// Rows that only show a control's words. A query that names no role takes the nearest row above them that isn't
// one of these, if the verb can use it. Every other match stays a target of its own.
const WORD_ROLES = new Set(['text', 'heading', 'image', 'container']);
const CLICKABLE = /^(?:link|(?:.* )?button|checkbox|switch|tab|menu item|disclosure triangle|combo box)$/;
const USABLE = { click: role => CLICKABLE.test(role), expect: role => CLICKABLE.test(role),
  fill: role => TEXT_ROLES.has(role), choose: role => OPENER_ROLES.has(role) };

const USAGE = 'sleight: Use app.run([{ click: { role: "button", label: "Send" } }, { fill: [{ label: "Email" }, "a@b.c"] }, ' +
  '{ pressKey: "Return" }], { stopOn: ["Sign in"] }). A step has one verb: open, click, fill, fillBatch, form, choose, pressKey, ' +
  `typeText, waitFor, read or ifVisible (with then and else). At most ${PLAN_STEP_LIMIT} steps. Operation not sent.`;
const misuse = detail => Object.assign(Error(USAGE + (detail ? ' ' + detail : '')),
  { code: 'SLEIGHT_API_MISUSE', delivery: 'not-sent', retry: 'safe' });
// Cell values come from the REPL's own realm, so a plain object is checked by shape, not by prototype identity.
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.prototype.toString.call(value) === '[object Object]';
const word = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 1024 && !CONTROL.test(value);

function query(value, where, nested = false) {
  if (typeof value === 'string' && word(value)) return { text: value };
  if (!plain(value)) throw misuse(`${where}: a target is a number, a handle or { role, label, text, id, near }.`);
  const keys = Object.keys(value);
  if (!keys.length || keys.some(key => !QUERY_KEYS.includes(key)) || nested && keys.includes('near') ||
      !keys.some(key => key !== 'near'))
    throw misuse(`${where}: a query names role, label, text or id${nested ? '' : ', and near another query'}.`);
  const out = {};
  for (const key of keys) {
    if (key === 'near') out.near = query(value.near, where + '.near', true);
    else if (word(value[key])) out[key] = value[key];
    else throw misuse(`${where}: ${key} is a non-empty string without control characters.`);
  }
  return out;
}
function target(value, where, point = false) {
  if (Number.isSafeInteger(value) && value >= 0) return { number: value };
  if (plain(value) && Object.keys(value).length === 1 && typeof value.handle === 'string' && HANDLE.test(value.handle))
    return { handle: value };
  if (point && Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)) return { point: value };
  return { query: query(value, where) };
}
const waitOf = (value, where) => {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < 0 || value > 10000) throw misuse(`${where}: wait is 0 to 10000 ms.`);
  return value;
};

// Normalizes the plan before anything runs, so a malformed plan sends nothing.
export function validatePlan(steps, options) {
  if (options !== undefined && !plain(options)) throw misuse('The second argument is { stopOn, waitMs }.');
  const opts = options ?? {};
  if (Object.keys(opts).some(key => !['stopOn', 'waitMs'].includes(key))) throw misuse('Options are stopOn and waitMs.');
  const waitMs = waitOf(opts.waitMs, 'waitMs') ?? PLAN_WAIT_MS;
  const stops = opts.stopOn === undefined ? [] : Array.isArray(opts.stopOn) ? opts.stopOn : [opts.stopOn];
  if (stops.length > MAX_STOP_ON) throw misuse(`stopOn takes at most ${MAX_STOP_ON} texts or queries.`);
  const stopOn = stops.map((item, i) => query(item, `stopOn[${i}]`));
  let count = 0;
  const list = (items, prefix, depth) => {
    if (!Array.isArray(items) || !items.length) throw misuse(`${prefix || 'steps'}: a plan is a non-empty array of steps.`);
    return items.map((raw, i) => {
      const id = prefix ? `${prefix}.${i + 1}` : i + 1;
      if (++count > PLAN_STEP_LIMIT) throw misuse();
      if (!plain(raw)) throw misuse(`Step ${id} is an object with one verb.`);
      const verbs = Object.keys(raw).filter(key => PLAN_VERBS.includes(key));
      if (verbs.length !== 1) throw misuse(`Step ${id} names ${verbs.length ? 'more than one verb' : 'no verb'}.`);
      const [verb] = verbs, arg = raw[verb], where = `Step ${id} (${verb})`;
      const extra = Object.keys(raw).filter(key => key !== verb);
      const allowed = verb === 'ifVisible' ? ['then', 'else'] : verb === 'click' ? ['wait', 'expect'] :
        TARGETED.has(verb) || verb === 'form' ? ['wait'] : [];
      if (extra.some(key => !allowed.includes(key))) throw misuse(`${where}: unknown key ${extra.find(key => !allowed.includes(key))}.`);
      const step = { id, verb, wait: waitOf(raw.wait, where) };
      switch (verb) {
        case 'open': {
          const [url, more] = Array.isArray(arg) ? arg : [arg];
          if (openTarget(url) === undefined || Array.isArray(arg) && (arg.length !== 2 || !plain(more)))
            throw misuse(`${where}: open takes "https://..." or ["https://...", { newTab: true }].`);
          step.args = more === undefined ? [url] : [url, more];
          break;
        }
        case 'click':
          step.target = target(arg, where, true);
          if (extra.includes('expect')) step.expect = query(raw.expect, where + '.expect');
          break;
        case 'form':
          if (!Array.isArray(arg) || !arg.length || arg.length > FILL_BATCH_LIMIT)
            throw misuse(where + ': use 1-16 [question, answer] pairs.');
          step.fields = Array.from(arg, pair => {
            if (!Array.isArray(pair) || pair.length !== 2 || !word(pair[0]) ||
                typeof pair[1] !== 'string' || CONTROL.test(pair[1]))
              throw misuse(where + ': use [question, answer] strings without control characters.');
            return [pair[0], pair[1]];
          });
          break;
        case 'read': step.target = { query: query(arg, where) }; break;
        case 'fill': case 'choose': {
          if (!Array.isArray(arg) || arg.length !== 2) throw misuse(`${where}: ${verb} takes [target, "${verb === 'fill' ? 'text' : 'option'}"].`);
          step.target = target(arg[0], where);
          if (verb === 'fill' ? !(typeof arg[1] === 'string' || Number.isFinite(arg[1])) : !word(arg[1]))
            throw misuse(`${where}: the ${verb === 'fill' ? 'text is a string' : 'option is a label without control characters'}.`);
          step.args = [arg[1]];
          break;
        }
        case 'fillBatch':
          if (!Array.isArray(arg) || !arg.length || arg.length > FILL_BATCH_LIMIT || arg.some(entry => !Array.isArray(entry) ||
              !Number.isSafeInteger(entry[0]) || entry[0] < 0 || entry.length > 2 || entry.length === 2 && typeof entry[1] !== 'string'))
            throw misuse(`${where}: fillBatch takes [[row, "text"], [row]] with 1 to ${FILL_BATCH_LIMIT} rows.`);
          step.args = [arg];
          break;
        case 'pressKey':
          if (typeof arg !== 'string' || !arg.length || arg.length > 256 || /\s|[\x00-\x1f\x7f]/u.test(arg))
            throw misuse(`${where}: pressKey takes one chord such as "super+s" or "Return".`);
          step.args = [arg];
          break;
        case 'typeText':
          if (typeof arg !== 'string' || !arg.length || arg.length > 16384 || /[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]/.test(arg))
            throw misuse(`${where}: typeText takes text up to 16384 characters.`);
          step.args = [arg];
          break;
        case 'waitFor': {
          const [q, ms] = Array.isArray(arg) ? arg : [arg];
          if (Array.isArray(arg) && arg.length !== 2) throw misuse(`${where}: waitFor takes a query or [query, ms].`);
          step.args = plain(q) && Object.hasOwn(q, 'url') ? [q] : [query(q, where)];
          if (step.args[0].url !== undefined && (!word(step.args[0].url) || Object.keys(step.args[0]).length !== 1))
            throw misuse(`${where}: a page wait is { url: "<address>" } alone.`);
          if (ms !== undefined && (!Number.isInteger(ms) || ms < 0 || ms > 30000)) throw misuse(`${where}: waitFor waits 0 to 30000 ms.`);
          if (ms !== undefined) step.args.push(ms);
          break;
        }
        case 'ifVisible':
          if (depth >= 2) throw misuse(`${where}: ifVisible nests at most two deep.`);
          step.target = { query: query(arg, where) };
          step.then = list(raw.then, `${id}`, depth + 1);
          step.else = raw.else === undefined ? [] : list(raw.else, `${id}e`, depth + 1);
          break;
      }
      return step;
    });
  };
  return { steps: list(steps, '', 0), stopOn, waitMs };
}

// Proximity: the candidate with the shortest path through the tree to the one anchor row. A tie is ambiguous.
const ancestry = row => { const list = []; for (let at = row; at; at = at.parent) list.push(at); return list; };
function distance(a, b) {
  const up = ancestry(a), seen = new Map(up.map((row, i) => [row, i]));
  let j = 0;
  for (let at = b; at; at = at.parent, j++) if (seen.has(at)) return seen.get(at) + j;
  return Infinity;
}
export function locateRows(tree, q) {
  const { near, ...rest } = q;
  const hits = findRows(tree, rest);
  if (!near) return { rows: hits };
  const anchors = findRows(tree, near);
  if (anchors.length !== 1) return { rows: [], anchor: anchors.length };
  const [anchor] = anchors, ranked = hits.filter(row => row !== anchor).map(row => [row, distance(anchor, row)])
    .filter(([, d]) => Number.isFinite(d)).sort((a, b) => a[1] - b[1]);
  if (!ranked.length) return { rows: [] };
  return { rows: ranked.filter(([, d]) => d === ranked[0][1]).map(([row]) => row) };
}
const describe = q => Object.entries(q).map(([key, value]) => key === 'near' ? `near (${describe(value)})` :
  `${key} ${JSON.stringify(value.length > 40 ? value.slice(0, 37) + '...' : value)}`).join(', ');
const nameOf = row => (row.label || row.attrs.Description || '').replace(/\s+/g, ' ').trim();
function controlFor(row, usable) {
  const owner = WORD_ROLES.has(row.role) ? ancestry(row.parent).find(at => !WORD_ROLES.has(at.role)) : undefined;
  return owner && usable(owner.role) ? owner : row;
}

// Index the current form once. A repeated option alone is never a match. Firefox
// exposes either a combined accessible name or a named group above the choice.
function selected(row) {
  if (row.role === 'image') {
    const rating = batchRating(row);
    if (rating && (rating.text === 'No rating yet.' || /^You rated \d+ out of \d+\.$/.test(rating.text)))
      return rating.text === rating.expected;
    return;
  }
  const value = valueOf(row);
  if (value === '1' || !value && row.flags.includes('checked')) return true;
  if (value === '0' && !row.flags.includes('checked')) return false;
}

function answers(tree, fields, verify = false) {
  const key = text => text.trim().replace(/\s+/g, ' ').toLowerCase();
  const index = new Map();
  function add(name, row) {
    const id = key(name);
    if (!index.has(id)) index.set(id, new Set());
    index.get(id).add(row);
  }
  for (const row of tree.rows) {
    const name = nameOf(row);
    if (!name) continue;
    if (['text field', 'text entry area'].includes(row.role)) add('field ' + name, row);
    else if (BATCH_CHOICE_ROLES.includes(row.role) || row.role === 'image') {
      add('choice ' + name, row);
      const group = ancestry(row.parent).find(at => ['container', 'row'].includes(at.role) && nameOf(at));
      if (group) add('choice ' + nameOf(group) + ': ' + name, row);
    }
  }
  const entries = [], targets = [], checks = [], seen = new Set(), radios = new Set();
  for (const [question, answer] of fields) {
    const text = index.get('field ' + key(question));
    const choices = index.get('choice ' + key(question + ': ' + answer));
    const count = (text?.size ?? 0) + (choices?.size ?? 0);
    // Report the supplied field name, never its potentially private value.
    const fail = reason => ({ reason, target: question, count, matched: seen.size });
    if (count !== 1) return fail(count ? 'ambiguous' : 'missing');
    const [row] = text ?? choices;
    if (covered(tree, row)) return fail('modal');
    if (seen.has(row.number)) return fail('ambiguous');
    if (row.role === 'radio button') {
      if (radios.has(key(question))) return fail('ambiguous');
      radios.add(key(question));
    }
    if (verify && (!choices || row.role !== verify[seen.size].role)) return fail('changed');
    seen.add(row.number);
    if (choices) {
      const on = selected(row);
      if (on === undefined) return fail('unknown-state');
      if (verify && !on) return fail('unchecked');
      checks.push({ question, answer, role: row.role });
      if (on) continue;
    }
    targets.push(question);
    entries.push(text ? [row.number, answer] : [row.number]);
  }
  return { entries, checks, targets };
}

// receipt -> the res1 step vocabulary: verified, sent, sent-partial, refused.
const receiptOutcome = receipt => receipt?.delivery === 'sent-verified' ? 'verified' :
  receipt?.delivery === 'not-sent' ? (receipt.charactersDelivered > 0 ? 'sent-partial' : 'refused') : 'sent';

export function createPlanRunner({ look = operation => operation(), read: readNow, handles: handlesNow, act, write, done = () => {},
  postRead = () => undefined, finishRead, project = text => text, sleep, now = () => Date.now() }) {
  const read = () => look(readNow), handles = rows => look(() => handlesNow(rows));
  return async function run(steps, options) {
    const plan = validatePlan(steps, options);
    const rows = [], values = [];
    let tree, baseline, stop = null;
    const observe = reply => {
      const text = reply.text ?? '';
      tree = { ...parseTree(text), text, closedLastWindow: reply.closedLastWindow === true,
        truncated: reply.truncated === true || Boolean(reply.incompleteSubtrees?.length) };
    };
    const fresh = async (until, ms = 0) => {
      const deadline = now() + ms;
      for (;;) {
        observe(await read());
        if (tree.closedLastWindow || !until || until(tree) || now() >= deadline) return tree;
        await sleep(POLL_MS);
      }
    };
    // A warning can replace another match in place. Ignore numbers and focus changes.
    const rowKey = row => {
      const status = ['text', 'value indicator', 'progress indicator'].includes(row.role) &&
        !row.flags.some(flag => flag === 'settable' || flag === 'selectable');
      return JSON.stringify([row.role, row.label, row.attrs.Description, status ? row.attrs.Value : undefined]);
    };
    const counts = matches => {
      const seen = new Map();
      for (const row of matches) seen.set(rowKey(row), (seen.get(rowKey(row)) ?? 0) + 1);
      return seen;
    };
    // What can count for an expect that already matched before the click: any match once the address or
    // title has changed, else only a row that wasn't there.
    const changed = (before, at, matches) => {
      const moved = (was, is) => was !== undefined && is !== undefined && was !== is;
      if (moved(before.url, webArea(at)?.attrs.URL) || moved(before.title, at.title)) return matches;
      if (before.truncated) return [];
      const now = counts(matches);
      return matches.filter(row => now.get(rowKey(row)) > (before.shown.get(rowKey(row)) ?? 0));
    };
    const stopHit = at => plan.stopOn.findIndex((q, i) => {
      const current = counts(locateRows(at, q).rows);
      for (const [key, n] of current) if (n > (baseline[i].get(key) ?? 0)) return true;
      return false;
    });
    const halt = (step, reason, detail = {}) => { stop = { step: step?.id ?? null, reason, ...detail }; };
    if (plan.stopOn.length) {
      await fresh();
      baseline = plan.stopOn.map(q => counts(locateRows(tree, q).rows));
    }

    // A query target resolves on the newest read, waiting up to `wait` ms for it to appear.
    async function resolve(step) {
      const q = step.target.query, ms = step.wait ?? plan.waitMs;
      const before = step.verb === 'expect' ? step.before : undefined;
      const found = at => {
        const { rows: matches } = locateRows(at, q);
        return (before ? changed(before, at, matches) : matches).length > 0 || stopHit(at) >= 0;
      };
      if (!tree || !tree.closedLastWindow && !found(tree)) await fresh(found, ms);
      if (tree.closedLastWindow) return halt(step, 'window-closed');
      const hit = stopHit(tree);
      if (hit >= 0) return halt(step, 'stopOn', { seen: describe(plan.stopOn[hit]) });
      const { rows: hits, anchor } = locateRows(tree, q);
      if (anchor !== undefined) return halt(step, anchor ? 'ambiguous' : 'missing', { target: describe(q.near), count: anchor });
      let matches = hits;
      if (before && hits.length) {
        const news = changed(before, tree, hits);
        if (!news.length) return halt(step, 'unconfirmed');
        matches = [news.find(row => !covered(tree, row)) ?? news[0]];
      } else if (!q.role && USABLE[step.verb] && hits.length > 1)
        matches = [...new Set(hits.map(row => controlFor(row, USABLE[step.verb])))];
      if (!matches.length) return halt(step, 'missing', { target: describe(q) });
      // A read sends nothing, so it can answer with several rows.
      if (matches.length > 1 && step.verb !== 'read') return halt(step, 'ambiguous', { target: describe(q), count: matches.length });
      const under = matches.slice(0, READ_ROWS).find(row => covered(tree, row));
      if (under) {
        const modal = tree.rows.find(at => ['sheet', 'dialog', 'alert'].includes(at.role) && !ancestry(under).includes(at));
        return halt(step, 'modal', { target: describe(q), modal: `${modal.role} ${JSON.stringify(nameOf(modal))}` });
      }
      return matches;
    }

    async function execute(step) {
      if (step.verb === 'ifVisible') {
        const q = step.target.query;
        if (!tree) await fresh();
        if (tree.closedLastWindow) return halt(step, 'window-closed');
        const hit = stopHit(tree);
        if (hit >= 0) return halt(step, 'stopOn', { seen: describe(plan.stopOn[hit]) });
        const seen = locateRows(tree, q).rows.length > 0;
        rows.push([step.id, step.verb, seen ? 'then' : 'else']);
        return runList(seen ? step.then : step.else);
      }
      if (plan.stopOn.length && !step.target?.query) {
        if (!tree) await fresh();
        if (tree.closedLastWindow) return halt(step, 'window-closed');
        const hit = stopHit(tree);
        if (hit >= 0) return halt(step, 'stopOn', { seen: describe(plan.stopOn[hit]) });
      }
      let batch = step.args, form;
      if (step.verb === 'form') {
        let match;
        const ready = at => {
          match = answers(at, step.fields);
          return match.reason !== 'missing' || stopHit(at) >= 0;
        };
        if (!tree || !ready(tree)) await fresh(ready, step.wait ?? plan.waitMs);
        if (tree.closedLastWindow) return halt(step, 'window-closed');
        const hit = stopHit(tree);
        if (hit >= 0) return halt(step, 'stopOn', { seen: describe(plan.stopOn[hit]) });
        if (match.reason) {
          rows.push([step.id, step.verb, 'refused']);
          return halt(step, match.reason, { ...match, filled: 0 });
        }
        if (!match.entries.length) {
          rows.push([step.id, step.verb, 'verified']);
          return;
        }
        form = match;
        batch = [match.entries];
      }
      let to;
      if (step.target?.query) {
        const matches = await resolve(step);
        if (!matches) return;
        const [row] = matches;
        if (step.verb === 'read') {
          const shown = matches.slice(0, READ_ROWS);
          const named = await handles(shown.map(at => at.number));
          shown.forEach((at, i) => {
            const open = Boolean(named[i]) && named[i].sensitive !== true && named[i].secure !== true;
            values.push({ step: step.id, role: at.role, ...open ? { name: nameOf(at), value: valueOf(at) } : { hidden: true },
              ...matches.length > 1 && { matches: matches.length } });
          });
          rows.push([step.id, step.verb, 'read']);
          return;
        }
        const [named] = await handles([row.number]);
        if (!named?.handle) return halt(step, 'missing', { target: describe(step.target.query), detail: 'no handle in the newest read' });
        to = { handle: named.handle };
      } else if (step.target) to = step.target.number ?? step.target.handle ?? step.target.point;
      if (step.expect) {
        if (!tree) await fresh();
        if (tree.closedLastWindow) return halt(step, 'window-closed');
        // Text that is already there never counts by itself. Keep what was there to judge the screen after.
        const shown = counts(locateRows(tree, step.expect).rows);
        // A cut-off read may have hidden a match, so it is kept even with none.
        step.before = shown.size || tree.truncated ?
          { shown, url: webArea(tree)?.attrs.URL, title: tree.title, truncated: tree.truncated } : undefined;
      }
      tree = undefined;
      let outcome;
      switch (step.verb) {
        case 'open': {
          const result = await act.open(...step.args);
          // Turbo confirms an owned tab directly. Glide address entry can
          // take several posts, but only Return navigates.
          if (result?.openedOwnedTab === true && result.done === true) outcome = 'verified';
          else if (result?.returnSent !== true) outcome = 'refused';
          else if (result.done === true) outcome = 'verified';
          else {
            outcome = 'sent-unconfirmed';
            halt(step, outcome);
          }
          break;
        }
        case 'click': case 'pressKey': case 'typeText': {
          const receipt = await act[step.verb](...step.verb === 'click' ? [to] : step.args);
          outcome = receiptOutcome(receipt);
          if (outcome === 'refused' || outcome === 'sent-partial') {
            rows.push([step.id, step.verb, outcome]);
            return halt(step, 'not-sent', { code: typeof receipt?.code === 'string' ? receipt.code : null });
          }
          break;
        }
        case 'fill': case 'choose': {
          const result = await act[step.verb](to, ...step.args);
          outcome = result?.done === true ? 'sent' : 'refused';
          break;
        }
        case 'form': case 'fillBatch': {
          const result = await act.fillBatch(...batch);
          const sent = result?.rows?.filter(row => row.status !== 'not-sent').length ?? 0;
          outcome = result?.done === true ? (result.verified === result.rows.length ? 'verified' : 'sent') :
            sent ? 'sent-partial' : 'refused';
          if (outcome === 'sent-partial' || outcome === 'refused') {
            rows.push([step.id, step.verb, outcome]);
            return halt(step, 'not-sent', {
              ...form ? { target: form.targets[sent], matched: step.fields.length, filled: sent } : {},
              rows: result?.rows?.filter(row => row.status === 'not-sent').map(row => row.row) ?? [] });
          }
          if (form?.checks.length) {
            // Resolve by name again after reveals. A driver receipt alone cannot
            // prove that a checkbox stayed on. Never retry a click here.
            rows.push([step.id, step.verb, 'sent']);
            await fresh();
            if (tree.closedLastWindow) return halt(step, 'window-closed');
            const hit = stopHit(tree);
            if (hit >= 0) return halt(step, 'stopOn', { seen: describe(plan.stopOn[hit]) });
            const checked = answers(tree, form.checks.map(({ question, answer }) => [question, answer]), form.checks);
            if (checked.reason) return halt(step, 'choice-unverified', {
              target: checked.target, count: checked.count, matched: step.fields.length, filled: sent,
              detail: 'Input sent. Choice not confirmed. Do not repeat before a fresh read.',
            });
            rows.at(-1)[2] = outcome;
            return;
          }
          break;
        }
        case 'waitFor': {
          const found = await act.waitFor(...step.args);
          if (!found) { rows.push([step.id, step.verb, 'no-match']); return halt(step, 'not-found'); }
          outcome = 'matched';
          break;
        }
      }
      rows.push([step.id, step.verb, outcome]);
      if (outcome === 'refused') halt(step, 'not-sent');
    }

    let failure;
    async function runList(list) {
      for (const [i, step] of list.entries()) {
        try {
          await execute(step);
          if (!stop && step.expect) {
            // Only a met expect keeps the receipt's word. A stopOn, a Stop or a missing text leaves the click as sent.
            const row = rows.at(-1), delivered = row[2];
            row[2] = 'sent';
            const reply = postRead();
            if (reply) observe(reply);
            await resolve({ ...step, verb: 'expect', target: { query: step.expect } });
            if (stop && ['missing', 'ambiguous', 'unconfirmed', 'modal', 'window-closed'].includes(stop.reason)) {
              const { query, number, point } = step.target;
              halt(step, 'expect-' + stop.reason, {
                target: query ? describe(query) : String(number ?? point ?? 'handle'),
                expected: describe(step.expect), count: stop.count,
                detail: 'Click sent. Expected change not confirmed. Do not repeat before a fresh read.',
              });
            }
            if (!stop) row[2] = delivered;
          }
        } catch (error) {
          if (error !== failure) {
            // Only input that sent nothing for a reason of this rung (a stale number, a missing option) becomes a stop
            // the plan returns. Stop, a person's touch and every safety refusal leave the plan as they leave a call.
            const rung = fallbackRefusal(error) || error?.code === 'ELEMENT_NOT_FOUND' && error.parentSafety !== true &&
              error.personTookOver !== true;
            const outcome = error?.delivery === 'not-sent' && !(error.charactersDelivered > 0) ? 'refused' :
              rung ? 'sent-partial' : 'unknown';
            if (rows.at(-1)?.[0] !== step.id) rows.push([step.id, step.verb, outcome]);
            if (rung) halt(step, error.code === 'ELEMENT_NOT_FOUND' ? 'missing' : 'failed', { code: error.code });
            else { halt(step, 'error', { code: typeof error?.code === 'string' ? error.code : null }); failure = error; }
          }
          if (error === failure) { untouched(list.slice(i + 1)); throw error; }
        }
        if (!tree && (INPUT.has(step.verb) || step.verb === 'waitFor')) {
          const reply = postRead();
          if (reply) observe(reply);
        }
        if (stop) { untouched(list.slice(i + 1)); return; }
      }
    }
    const untouched = list => { for (const step of list) rows.push([step.id, step.verb, 'untouched']); };
    const result = state => {
      const unfinished = rows.find(row => row[0] === stop?.step);
      return { status: stop ? 'stopped' : 'done', steps: rows.map(row => [...row]),
        unresolved: stop ? unfinished?.[0] ?? stop.step : 0,
        untouchedFrom: rows.find(row => row[2] === 'untouched')?.[0] ?? null,
        stop, ...values.length ? { values } : {},
        state };
    };
    const report = (final, state = null) => {
      const value = Object.freeze(result(state));
      // The normal display owns the tree. Keep progress compact even for a large page.
      write('run -> ' + JSON.stringify({ ...value, state: state && { title: state.title, url: state.url } }));
      if (final) done(value);
      return value;
    };

    try {
      await runList(plan.steps);
      // A textless last input queues a closing read. Consume that read here so JS can use it immediately.
      if (!stop && !tree && finishRead) {
        const reply = await finishRead();
        if (reply) observe(reply);
      }
      if (!stop && plan.stopOn.length) {
        if (!tree) await fresh();
        const hit = tree.closedLastWindow ? -1 : stopHit(tree);
        if (hit >= 0) halt(null, 'stopOn', { seen: describe(plan.stopOn[hit]) });
      }
      if (tree && !tree.closedLastWindow) {
        const text = await look(() => project(tree.text));
        if (text) {
          const visible = text === tree.text ? tree : parseTree(text);
          return report(true, { title: visible.title ?? null, url: webArea(visible)?.attrs.URL ?? null, text });
        }
      }
    } catch (error) {
      if (error !== failure && rows.length) halt(null, 'error', { code: typeof error?.code === 'string' ? error.code : null });
      if (error === failure || rows.length) report(false);
      throw error;
    }
    return report(true);
  };
}
