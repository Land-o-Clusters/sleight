import { callInventory, literalValue, memberCall, parseCell, UNKNOWN } from '../plugins/sleight/lib/code-ast.mjs';
import { createHash } from 'node:crypto';
import { agentEdges, relayCalls, relayEnvelope } from './predict-canary-clocks.mjs';

const READS = new Set(['getAXState', 'getState', 'getApp', 'getScreenshot', 'getAXStateAndScreenshot', 'waitFor']);
const WRITES = new Set(['fill', 'fillBatch', 'setValue', 'typeText', 'paste', 'selectText', 'choose', 'pickFromList']);
const CLICKS = new Set(['click', 'doubleClick', 'rightClick']);
const INVENTORY = new Set(['getApp', 'getState', 'listApps', 'listWindows']);
const QUERY = new Set(['waitFor', 'find', 'findAll']);
const SHOTS = new Set(['getScreenshot', 'getAXStateAndScreenshot']);
const INPUT = new Set(['pressKey', 'performSecondaryAction', 'drag', 'scroll', 'modifiers', 'hover']);
const APP = { 'native-haiku/textedit-edit': 'textedit', 'native-haiku/finder-rename': 'finder',
  'cc-haiku/cc-new-tab-safari': 'safari' };
const SETTLE_REASONS = new Set(['busy-cap', 'quiet', 'cap', 'matching-captures', 'skipped-budget',
  'skipped-surface', 'window-changed', 'person-took-over', 'person-active', 'other']);
const CLOSE_INSPECTION = new Set(['getAXState', 'getApp', 'getState']);
const CONTACT = ['Reference code', 'Full name', 'Email'];
const ms = value => Number.isFinite(value) && value >= 0 ? value : 0;
const sum = items => items.reduce((total, n) => total + n, 0);
const methodKey = (app, kind, task) => `${app}.${kind}.${task}`;
const combine = parts => Object.fromEntries([...new Set(parts.map(part => part.key))]
  .map(key => [key, sum(parts.filter(part => part.key === key).map(part => part.ms))]));
const responseText = content => typeof content === 'string' ? content :
  Array.isArray(content) ? content.filter(part => part.type === 'text').map(part => part.text).join('\n') : '';

function operation(call) {
  return {
    method: call.method === UNKNOWN ? null : call.method,
    receiver: call.receiver?.type === 'Identifier' ? call.receiver.name : null,
    arg: literalValue(call.args?.[0]),
    value: literalValue(call.args?.[1]),
    optional: call.optional,
  };
}

function cellOperations(code) {
  if (!code) return { operations: [], inventory: [], linear: false };
  const { ast } = parseCell(code);
  if (!ast) return { operations: [], inventory: [], linear: false };
  const direct = ast.body.flatMap(stmt => stmt.type === 'VariableDeclaration' ?
    stmt.declarations.map(declaration => declaration.init) : [stmt.expression]).map(memberCall).filter(Boolean);
  const operations = direct.map(operation);
  const all = callInventory(ast);
  const inventory = all.filter(call => call.method !== 'find' ||
    !['ArrowFunctionExpression', 'FunctionExpression'].includes(call.args[0]?.type))
    .map(operation).filter(op => operationKind(op.method) ||
    op.receiver === 'cua' || op.receiver && /^app\d*$/.test(op.receiver));
  const linear = all.length === operations.length && operations.every(op => op.method && !op.optional);
  return { operations, inventory, linear };
}

function transcriptCalls(events) {
  const calls = new Map();
  for (const event of events) {
    if (!Array.isArray(event.message?.content)) continue;
    for (const block of event.message.content) {
      if (block.type === 'tool_use' && event.type === 'assistant' && !event.parent_tool_use_id && !calls.has(block.id)) {
        calls.set(block.id, { start: Date.parse(event.timestamp), tool: block.name?.split('__').at(-1),
          ...cellOperations(block.input?.code ?? block.input?.command) });
      }
      if (block.type !== 'tool_result' || event.type !== 'user') continue;
      const call = calls.get(block.tool_use_id);
      if (!call || call.end !== undefined) continue;
      Object.assign(call, { end: Date.parse(event.timestamp), error: block.is_error === true, text: responseText(block.content) });
    }
  }
  return [...calls.values()].sort((a, b) => a.start - b.start);
}

function alignCalls(calls, native) {
  for (const call of calls) {
    // Claude and the relay use separate timestamps on the same host. Allow
    // framing jitter at both ends. An ambiguous match supplies no native credit.
    const matches = native.filter(row => row.tool === call.tool &&
      row.start >= call.start - 100 && Math.abs(row.end - call.end) <= 100 &&
      row.start <= call.end && row.end >= call.start);
    if (matches.length === 1) call.native = matches[0];
  }
  const seen = new Set();
  for (const call of calls) {
    if (!call.native) continue;
    if (seen.has(call.native)) {
      for (const ambiguous of calls.filter(other => other.native === call.native)) delete ambiguous.native;
    } else seen.add(call.native);
  }
}

function textRefusals(call) {
  const refusals = [];
  for (const line of call.text.split('\n')) {
    const match = /^(?:(?:sleight: )?(?:action \d+ (\w+): )?|\d+ (\w+)\(.*?\).*? (?:refused |stopped |-> (?:stop|stopped|not done) \())([A-Z][A-Z0-9_]{2,})(?=[:; )]|$)(.*)$/.exec(line);
    if (!match || ['SENSITIVE_RESULT_WITHHELD', 'READ_NOT_DELIVERED'].includes(match[3])) continue;
    const [, thrown, ledger, code, rest] = match;
    if (!thrown && !ledger && !code.includes('_') && !line.startsWith('sleight: ')) continue;
    const step = /\bstep=([\w-]+)/.exec(rest)?.[1];
    const entry = { code, step, method: thrown ?? ledger ?? null };
    const duplicate = refusals.findIndex(row => row.code === code && row.method === entry.method && (!row.step || !step || row.step === step));
    if (duplicate === -1) refusals.push(entry);
    else if (step) refusals[duplicate] = entry;
  }
  return refusals;
}

function refusalEvidence(call, app, task, actions, open, reveal) {
  const refusals = textRefusals(call);
  const envelope = call.native?.events.find(event => event.direction === 'verb-envelope-stop' && event.msg.verb === 'open');
  const openFailed = open && (envelope || /\b(?:not done|OPEN_[A-Z_]+|KEY_FOCUS_UNAVAILABLE)\b/i.test(call.text) || call.error);
  if (openFailed) {
    const code = envelope ? 'OPEN_ENVELOPE_BLOCKED' :
      /\b(OPEN_[A-Z_]+|KEY_FOCUS_UNAVAILABLE)\b/.exec(call.text)?.[1] ?? 'OPEN_NOT_DONE';
    const existing = refusals.find(refusal => refusal.code === code && (!refusal.method || refusal.method === 'open'));
    if (existing) Object.assign(existing, { method: 'open', step: envelope?.msg.rung ?? existing.step });
    else refusals.push({ code, step: envelope?.msg.rung, method: 'open' });
  }
  if (call.error && !refusals.length) refusals.push({ code: 'ERROR', method: null });
  return refusals.map(refusal => {
    const close = app === 'textedit' && refusal.code === 'IDENTITY_UNVERIFIED' && /close unconfirmed/i.test(call.text);
    const afterReveal = reveal && refusal.code === 'TARGET_CHANGED' &&
      (refusal.step === 'coordinate-object' || actions.some(action => action.failed && action.step === 'coordinate-object'));
    const write = call.contactWrite && refusal.code === 'KEY_FOCUS_UNAVAILABLE' &&
      refusal.step === 'semantic-focus' && WRITES.has(refusal.method);
    const kind = close ? 'close' : afterReveal ? 'reveal-click' : refusal.method === 'open' ? 'open' : write ? 'write.contact' : null;
    const step = afterReveal ? 'coordinate-object' : refusal.step;
    return { ...refusal, step, signature: step ? `${refusal.code}:${step}` : refusal.code,
      mechanism: kind ? methodKey(app, kind, task) : null, recovery: [] };
  });
}

function toolParts(call, app, task) {
  const timing = call.native?.timing;
  const actions = timing?.actions ?? [];
  const reads = call.operations.filter(op => op.method === 'getAXState');
  const opens = call.operations.filter(op => op.method === 'open');
  const other = call.operations.filter(op => !['getAXState', 'getApp', 'open'].includes(op.method));
  const openEvents = call.native?.events.filter(event => event.direction === 'firefox-open') ?? [];
  const reveal = call.native?.events.some(event => event.direction === 'native-input' && event.msg.event === 'web-reveal');
  const openObserved = opens.length === 1 && (openEvents.length > 0 || actions.length > 0 ||
    call.native?.events.some(event => event.direction === 'verb-envelope-stop') || /\b(?:not done|OPEN_[A-Z_]+)\b/.test(call.text));
  const open = openObserved && other.length === 0;
  const parts = [];
  let budget = call.toolMs;
  // Disjoint clocks. Bound embedded timings by their container to preserve the
  // wall partition when trace clocks have sub-millisecond jitter.
  function charge(key, elapsed, limit = budget, details = {}) {
    const used = Math.min(budget, ms(elapsed), limit);
    if (used > 0) parts.push({ key: methodKey(app, key, task), ms: used, ...details });
    budget -= used;
    return used;
  }
  const cellMs = Math.min(budget, ms(timing?.cellMs));
  if (open && cellMs > 0) {
    const first = openEvents[0];
    const stop = call.native.events.find(event => event.direction === 'verb-envelope-stop' && event.msg.verb === 'open');
    const openStart = first?.msg.phase === 'read' ? first.t - ms(first.msg.elapsedMs) : call.native.end - cellMs;
    // Firefox's verb-read trace excludes the caller's display refresh. The
    // last marked read bounds the open proof or poll. Safari stops mark their
    // own boundary. Other successful opens only expose a cell envelope.
    const last = openEvents.at(-1);
    const end = stop?.t ?? (last?.msg.phase === 'read' ? last.t : call.native.end);
    const variant = app === 'firefox' && task === 'mdn' &&
      /^https:\/\/developer\.mozilla\.org\/.*\/418(?:[/?#]|$)/.test(String(opens[0].arg)) ? 'mdn-418' : null;
    const opened = charge('open', end - openStart, cellMs, variant ? { variant } : {});
    if (end < call.native.end && reads.length === 1 && !call.error && deliveredRead(call))
      charge('read.full', call.native.end - end, cellMs - opened);
  } else if (timing && call.toolMs > 0) {
    const actionKeys = actions.filter(action => action.method === 'pressKey');
    const sourceKeys = call.operations.filter(op => op.method === 'pressKey');
    let keyIndex = 0;
    for (const [index, action] of actions.entries()) {
      const details = { action: index };
      let left = Math.min(budget, ms(action.totalMs));
      const actionReads = action.postReads ?? [];
      for (const read of actionReads) {
        const reason = SETTLE_REASONS.has(read.nativeSettle?.reason) ? read.nativeSettle.reason : 'other';
        left -= charge(`settle.${reason}`, read.nativeSettleMs, left, details);
        left -= charge('read.post-input', read.fullReadMs, left, details);
      }
      const settleOutsideReads = ms(action.settleMs) - sum(actionReads.map(read => ms(read.nativeSettleMs)));
      const reason = SETTLE_REASONS.has(action.nativeSettle?.reason) ? action.nativeSettle.reason : 'other';
      left -= charge(`settle.${reason}`, settleOutsideReads, left, details);
      const arg = action.method === 'pressKey' && actionKeys.length === sourceKeys.length ? sourceKeys[keyIndex++].arg : null;
      const key = typeof arg === 'string' ? arg.toLowerCase() : '';
      const kind = app === 'textedit' && action.method === 'pressKey' && /^(super|cmd|meta)\+[sw]$/.test(key) ?
        (key.endsWith('s') ? 'save' : 'close') :
        CLICKS.has(action.method) ? (reveal && actions.filter(row => CLICKS.has(row.method)).length === 1 ? 'reveal-click' : 'click') :
        WRITES.has(action.method) ? (call.contactWrite && actions.length === 1 ? 'write.contact' : 'write') : 'input';
      charge(kind, left, left, details);
    }
    // Mixed cells sometimes report an explicit AX read inside the preceding
    // action. Only count a separate read when there is a standalone read clock.
    if (!actions.length && reads.length === 1 && call.operations.length === 1 && !call.error && /(?:^|\n)Window: "/.test(call.text)) {
      const depth = reads[0].arg;
      const full = depth === UNKNOWN || !depth || typeof depth !== 'object' || depth.depth === undefined;
      charge(full ? 'read.full' : 'read.partial', cellMs, cellMs);
    } else if (!actions.length && call.operations.length === 1 && READS.has(call.operations[0].method)) {
      charge(call.operations[0].method === 'waitFor' ? 'wait' : 'read.other', cellMs, cellMs);
    }
  }
  const refusals = refusalEvidence(call, app, task, actions, openObserved, reveal);
  charge('other', budget);
  const stoppedFirstClick = actions.length === 1 && actions[0].failed && CLICKS.has(actions[0].method) &&
    /(?:^|\n)1 request arrived; no later action request reached sleight\./.test(call.text);
  return { parts, refusals, stoppedFirstClick };
}

const deliveredRead = call => /(?:^|\n)Window: "/.test(call.text);
function operationKind(method) {
  if (INVENTORY.has(method)) return 'acquire';
  if (QUERY.has(method)) return 'query';
  if (SHOTS.has(method)) return 'capture';
  if (method === 'getAXState') return 'read';
  if (method === 'open') return 'open';
  if (WRITES.has(method)) return 'write';
  if (CLICKS.has(method)) return 'click';
  if (INPUT.has(method)) return 'input';
}

function engineKind(call) {
  if (call.tool !== 'js') return call.tool;
  const kinds = [...new Set(call.inventory.map(op => operationKind(op.method) ?? 'unknown'))];
  return kinds.sort().join('+') || 'js';
}

const phaseFields = [
  ['admissionReadMs', 'action.admission-read'],
  ['admissionMs', 'action.admission'],
  ['personMs', 'action.person'],
  ['policyMs', 'action.policy'],
  ['observeMs', 'action.observe'],
];
const VERBS_WITH_UNTIMED_READS = new Set(['fillBatch', 'fill', 'choose']);

function glideCell(call, primary, cellBudget, charge, app, task) {
  let left = cellBudget;
  const take = (key, value) => { left -= charge(key, value, left); };
  const { timing, events, end } = call.native ?? {};
  const { inventory } = call;
  const kinds = new Set(inventory.map(op => operationKind(op.method)));
  const waits = inventory.filter(op => op.method === 'waitFor');
  const waitClocks = [...call.text.matchAll(/^waitFor -> (no match|\d+ match(?:es)?) after (\d+) ms(?:\b|$)/gm)];
  const openParts = primary.filter(p => p.key === methodKey(app, 'open', task));
  const opens = inventory.filter(op => op.method === 'open');
  const openEvents = events?.filter(event => event.direction === 'firefox-open') ?? [];
  const openStop = events?.find(event => event.direction === 'verb-envelope-stop' && event.msg.verb === 'open');
  const nativeOpen = opens.length === 1 && (openParts.length > 0 || openStop || openEvents.length > 0) &&
    !['input', 'write', 'click'].some(kind => kinds.has(kind));

  if (nativeOpen) {
    if (openParts.length) take('open', sum(openParts.map(part => part.ms)));
    else {
      const first = openEvents.find(event => event.msg.phase === 'read');
      const final = openEvents.findLast(event => event.msg.phase === 'read');
      const started = first ? first.t - ms(first.msg.elapsedMs) : end - cellBudget;
      take('open', (openStop?.t ?? final?.t ?? started) - started);
    }
  } else {
    for (const part of primary.filter(row => row.action !== undefined)) {
      const kind = part.key.slice(app.length + 1, -(task.length + 1));
      const action = timing.actions[part.action];
      let own = Math.min(left, part.ms);
      if (['click', 'reveal-click', 'write', 'write.contact', 'input', 'save', 'close'].includes(kind)) {
        for (const [field, bucket] of phaseFields) {
          const measured = charge(bucket, action[field], own);
          own -= measured;
          left -= measured;
        }
      }
      take(kind, own);
    }
  }
  if (waits.length && waitClocks.length <= waits.length)
    for (const [, outcome, elapsed] of waitClocks)
      take(outcome === 'no match' ? 'wait.timeout' : 'wait.match', Number(elapsed));

  if (nativeOpen) {
    const explicit = primary.find(row => row.key === methodKey(app, 'read.full', task));
    if (explicit) take('read.full', explicit.ms);
    if ([...kinds].every(kind => ['open', 'acquire'].includes(kind))) {
      take('open.cell-remainder', left);
      return;
    }
  }
  // A source-only argument list does not time individual operations. Pure
  // observations can be named as a group. Keep mixed input-cell residue visible.
  if (!nativeOpen && !timing?.actions?.length && inventory.length &&
      [...kinds].every(kind => ['read', 'capture', 'query', 'acquire'].includes(kind))) {
    const dedicated = primary.find(part => ['read.full', 'read.partial'].some(kind => part.key === methodKey(app, kind, task)));
    const kind = dedicated?.key.slice(app.length + 1, -(task.length + 1)) ??
      (kinds.size === 1 ? ({ read: 'read.ax', capture: 'read.capture', acquire: 'read.inventory', query: 'read.query' })[[...kinds][0]] : 'read.mixed');
    take(kind, left);
  }
  const verbs = [...new Set(inventory.filter(op => VERBS_WITH_UNTIMED_READS.has(op.method)).map(op => op.method))];
  if (verbs.length && (timing?.actions?.length || verbs.some(verb => call.text.includes(`${verb} ->`)))) {
    const otherInput = inventory.some(op => ['open', 'input', 'write', 'click'].includes(operationKind(op.method)) &&
      !VERBS_WITH_UNTIMED_READS.has(op.method));
    take(`verb.${verbs.sort().join('+')}${otherInput ? '+input' : ''}.cell-remainder`, left);
  }
  if (call.tool !== 'js') take(`local.${call.tool}.cell`, left);
  take('cell.unprofiled', left);
}

function breakdown(call, primary, app, task, side) {
  let left = call.toolMs;
  const parts = [];
  const charge = (bucket, value, limit = left) => {
    const duration = Math.min(left, ms(value), Math.max(0, limit));
    if (duration > 0) parts.push({ key: methodKey(app, bucket, task), ms: duration });
    left -= duration;
    return duration;
  };
  const relay = relayEnvelope(call, charge, side);
  if (side === 'E') {
    if (relay?.bounded) charge(`engine.${engineKind(call)}`, relay.bodyMs);
    charge('unmatched', left);
    return parts;
  }
  const timing = call.native?.timing;
  if (relay?.bounded && ms(timing?.cellMs) > 0) {
    const body = Math.min(left, relay.bodyMs);
    const cell = Math.min(body, timing.cellMs);
    const wait = charge('helper.wait', timing.preparation?.waitMs, body - cell);
    charge('worker.envelope', body - cell - wait);
    glideCell(call, primary, cell, charge, app, task);
  } else if (!relay && timing) {
    // Historical excerpts can have a cell clock without dispatch/return marks.
    glideCell(call, primary, Math.min(left, ms(timing.cellMs)), charge, app, task);
  } else if (relay?.bounded) {
    const wait = charge('helper.wait', timing?.preparation?.waitMs, relay.bodyMs);
    charge('cell.unprofiled', relay.bodyMs - wait);
  }
  charge('unmatched', left);
  return parts;
}

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
function openRoute(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (['127.0.0.1', 'localhost'].includes(url.hostname)) url.port = '';
    return url.href;
  } catch { return value; }
}

const numberedRow = (text, number) => text?.match(new RegExp(`^\\s*(?:\\+\\s+)?${number} ([^\\n]+)`, 'm'))?.[1];
const webRoute = text => openRoute(text?.match(/^\s*(?:\+\s+)?\d+ web area [^\n]*?[, ]URL: (\S+)/m)?.[1]);

function operationPath({ method, arg, value }, basis) {
  const options = arg && arg !== UNKNOWN && typeof arg === 'object' ? arg : {};
  if (method === 'open') return [method, openRoute(arg), value?.newTab === true];
  if (method === 'getApp') return [method, value?.window ? 'title' : options.windowId !== undefined ? 'window-id' : 'app'];
  if (method === 'getAXState' || SHOTS.has(method)) return [method, options.depth ?? null, options.disableDiffing === true,
    ...Object.keys(options).filter(key => !['depth', 'disableDiffing'].includes(key)).sort()];
  if (method === 'waitFor') return [method, arg === UNKNOWN || arg == null ? null : digest(arg),
    typeof value === 'number' ? value : 3000];
  if (method === 'pressKey') return [method, typeof arg === 'string' ? arg.toLowerCase() : null];
  if (method === 'fillBatch') return [method, Array.isArray(arg) ?
    arg.map(entry => Array.isArray(entry) ? entry.length : null) : null];
  if (CLICKS.has(method) || WRITES.has(method)) return [method,
    Array.isArray(arg) ? 'array' : Number.isSafeInteger(arg) ? 'row' : options.label ? 'label' : typeof arg,
    Number.isSafeInteger(arg) ? digest([arg, numberedRow(basis, arg)?.split(/, (?:Value|ID|URL|Help|Secondary Actions):/)[0] ?? null]) :
      typeof options.label === 'string' ? digest(options.label) : null];
  return [method];
}

function calibrationPath(call, previous) {
  const operations = call.inventory.map(op => operationPath(op, previous?.text));
  if (call.tool === 'js' && (!operations.length || operations.some(path => !operationKind(path[0])))) return null;
  const actions = (call.native?.timing?.actions ?? []).map(action => [
    action.method, action.step ?? null, action.failed === true,
    action.nativeSettle?.reason === 'busy-cap' || action.postReads?.some(read => read.nativeSettle?.reason === 'busy-cap'),
  ]);
  const waits = [...call.text.matchAll(/^waitFor -> (no match|\d+ match(?:es)?) after \d+ ms/gm)].map(match => match[1] !== 'no match');
  return digest([call.tool, operations, webRoute(previous?.text), call.error,
    [...new Set(call.refusals.map(row => row.signature))].sort(), actions, waits]);
}

function revealPath(call, previous) {
  const [click, ...rest] = call.inventory.filter(op => CLICKS.has(op.method));
  if (!click || rest.length && !call.stoppedFirstClick) return null;
  if (!Number.isSafeInteger(click.arg)) return null;
  const row = numberedRow(previous?.text, click.arg);
  const url = webRoute(previous?.text);
  if (!row || !url) return null;
  return digest([url, row]);
}

function resolutionEvidence(call, previous, slot) {
  if (call.overlap || !call.native) return [];
  const events = call.native.events.filter(event => event.direction === 'native-input').map(event => event.msg);
  const path = revealPath(call, previous);
  for (const refusal of call.refusals) {
    if (refusal.signature === 'TARGET_CHANGED:coordinate-object' && path &&
        events.some(event => event.event === 'web-reveal' && event.phase === 4 && event.verdict === 1))
      refusal.path = path;
  }
  // The original post-scroll hit must fail, the same request's in-call
  // re-hit must match, and that request must record both posts and succeed.
  if (!path || call.error || call.refusals.length || call.native.timing?.actions?.filter(action => CLICKS.has(action.method)).length !== 1)
    return [];
  const miss = events.find(event => event.event === 'web-reveal' && event.phase === 4 && event.verdict === 1);
  if (!miss) return [];
  const retry = events.findIndex(event => event.event === 'web-reveal-retry' && event.call === miss.call &&
    event.samePid === 1 && event.equal === 1);
  const proof = events.slice(retry + 1).filter(event => event.event === 'web-reveal' && event.call === miss.call);
  if (retry <= events.indexOf(miss) || !proof.some(event => event.phase === 5) || !proof.some(event => event.phase === 6)) return [];
  return [{ slot, code: 'TARGET_CHANGED', step: 'coordinate-object', path, call: call.ordinal }];
}

const nextMethods = call => call.operations.filter(op => !READS.has(op.method));
const diagnosticOnly = (call, allowed) => !call.error && call.linear && call.operations.length > 0 &&
  call.operations.every(op => allowed.has(op.method));
const keyIs = (op, key) => op?.method === 'pressKey' && typeof op.arg === 'string' && op.arg.toLowerCase() === key;
const sameTarget = (left, right) => left?.receiver && left.receiver === right?.receiver &&
  left.arg !== UNKNOWN && left.arg !== undefined &&
  right?.arg !== UNKNOWN && JSON.stringify(left.arg) === JSON.stringify(right?.arg);

function sameReadTarget(before, after, target, retry) {
  if (!Number.isSafeInteger(target)) return false;
  const row = new RegExp(`^\\s*${target} ([^\\n]+)`, 'm');
  const window = /^Window: "[^\n]+/m;
  const readBefore = before?.text.match(row)?.[1];
  const windowBefore = before?.text.match(window)?.[0];
  if (!readBefore || !windowBefore || readBefore !== after?.text.match(row)?.[1] ||
      windowBefore !== after?.text.match(window)?.[0]) return false;
  return retry === target || typeof retry?.label === 'string' && readBefore.endsWith(`Description: ${retry.label}`);
}

function openedPage(call, url) {
  if (typeof url !== 'string') return false;
  const urls = [...call.text.matchAll(/^\s*\d+ web area [^\n]*?[, ]URL: (\S+)/gm)];
  return urls.some(([, observed]) => observed.replace(/\/$/, '') === url.replace(/\/$/, ''));
}

function checkedTextEditWindows(call) {
  for (const line of call.text.split('\n')) {
    if (!line.startsWith('{"apps":')) continue;
    try {
      const state = JSON.parse(line);
      const app = state.apps.find(row => row.id === 'com.apple.TextEdit');
      if (app?.running === true && Array.isArray(state.windows) && state.windows.length === 0) return true;
    } catch {}
  }
  return false;
}

function isCloseDiagnostic(call) {
  return call.linear && call.operations.length > 0 && call.operations.every(op => CLOSE_INSPECTION.has(op.method)) &&
    (!call.error || /\bIDENTITY_CHANGED\b/.test(call.text) && call.refusals.every(row => row.code === 'IDENTITY_CHANGED'));
}

function isContactWrite(call, prior) {
  const [op, ...rest] = nextMethods(call);
  if (!call.linear || rest.length || !['fill', 'setValue'].includes(op?.method)) return false;
  if (op.arg && typeof op.arg === 'object' && CONTACT.includes(op.arg.label)) return true;
  if (!Number.isSafeInteger(op.arg) || !prior || !deliveredRead(prior)) return false;
  return [...prior.text.matchAll(/^\s*(\d+) text field .*?Field Label: ([^,\r\n]+)\s*$/gm)]
    .some(([, id, label]) => Number(id) === op.arg && CONTACT.includes(label.trim()));
}

function linkRecovery(calls) {
  for (const [i, call] of calls.entries()) {
    for (const refusal of call.refusals) {
      const later = calls.slice(i + 1);
      const diagnostics = [];
      const kind = refusal.mechanism?.split('.').slice(1, -1).join('.');
      const readMethods = kind === 'close' ? CLOSE_INSPECTION : kind === 'open' ? READS : new Set(['getAXState']);
      for (const next of later) {
        if (next.overlap || !(kind === 'close' ? isCloseDiagnostic(next) : diagnosticOnly(next, readMethods))) break;
        if (kind === 'reveal-click' && !deliveredRead(next)) break;
        diagnostics.push(next);
      }
      const retry = later[diagnostics.length];
      const [before] = nextMethods(call);
      const [after] = retry ? nextMethods(retry) : [];
      const retryIsolated = retry?.linear && !retry.overlap && !retry.error && !retry.refusals.length &&
        nextMethods(retry).length === 1;
      const canReplaceClick = kind === 'reveal-click' && call.linear &&
        (nextMethods(call).length === 1 || call.stoppedFirstClick) &&
        diagnostics.length > 0 && retryIsolated && before?.method === 'click' && before.method === after?.method &&
        before.receiver && before.receiver === after.receiver &&
        sameReadTarget(calls[i - 1], diagnostics.at(-1), before.arg, after.arg) &&
        new RegExp(`^click(?: ${before.arg}|\\(.*\\) → ${before.arg}) sent,`, 'm').test(retry.text);
      const canReplaceOpen = kind === 'open' && retryIsolated && before?.method === 'open' &&
        call.linear && call.operations.slice(call.operations.indexOf(before) + 1).some(op =>
          op.receiver === before.receiver && ['getAXState', 'getAXStateAndScreenshot'].includes(op.method)) &&
        (keyIs(after, 'return') || after?.method === 'open' && sameTarget(before, after)) &&
        openedPage(retry, before.arg) && !diagnostics.some(next => openedPage(next, before.arg));
      const retryWrite = kind === 'write.contact' && retryIsolated && retry.contactWrite &&
        before?.method === after?.method && sameTarget(before, after) && typeof before.value === 'string' &&
        before.value === after.value && /\b(?:sent-verified|verified write)\b/i.test(retry.text);
      const canReplaceClose = kind === 'close' && diagnostics.length > 0 && !retry && diagnostics.some(checkedTextEditWindows);
      const removable = !call.overlap && (canReplaceClick || canReplaceOpen || canReplaceClose || retryWrite);
      refusal.recovery = diagnostics.map(next => ({ call: next.ordinal, role: 'diagnostic', removable }));
      if (canReplaceClick || canReplaceOpen || retryWrite) refusal.recovery.push({ call: retry.ordinal, role: 'retry', removable,
        replace: canReplaceClick ? ['click', 'reveal-click'] : retryWrite ? ['write.contact'] :
          keyIs(after, 'return') ? ['input'] : ['open'] });
      else if (!refusal.recovery.length && later[0] && !later[0].overlap) {
        // Show the observed next model turn when the purpose is ambiguous.
        // A mixed follow-up or an unrelated target supplies no recovery credit.
        refusal.recovery.push({ call: later[0].ordinal, role: 'unconfirmed', removable: false });
      }
      refusal.recovery = refusal.recovery.map(step => ({ ...step, modelMs: calls[step.call - 1].modelMs }));
    }
  }
}

export function decomposeRun(slot, receipt, transcript, traces, { side = 'G' } = {}) {
  if (!Number.isFinite(receipt.seconds) || receipt.seconds <= 0) throw Error(`${slot}: missing positive wall time`);
  const [group, task] = slot.split('/');
  const app = APP[slot] ?? group.split('-').find(part => part === 'firefox' || part === 'safari');
  if (!app) throw Error(`Unrecognized canary task ${slot}`);
  const calls = transcriptCalls(transcript);
  if (!calls.length || calls.some(call => !Number.isFinite(call.start) || !Number.isFinite(call.end) || call.start > call.end))
    throw Error(`${slot}: incomplete tool timestamps`);
  const native = relayCalls(traces);
  alignCalls(calls, native);
  let end = calls[0].start;
  for (const [index, call] of calls.entries()) {
    call.ordinal = index + 1;
    call.modelMs = Math.max(0, call.start - end);
    call.toolMs = Math.max(0, call.end - Math.max(call.start, end));
    call.overlap = call.start < end || (calls[index + 1]?.start ?? Infinity) < call.end;
    end = Math.max(end, call.end);
    if (side === 'G') {
      call.contactWrite = app === 'safari' && task === 'form-checkout' && isContactWrite(call, calls[index - 1]);
      Object.assign(call, toolParts(call, app, task));
    } else Object.assign(call, { parts: [], refusals: textRefusals(call) });
    call.breakdown = breakdown(call, call.parts, app, task, side);
    if (side === 'G') {
      call.path = calibrationPath(call, calls[index - 1]);
      call.resolutions = resolutionEvidence(call, calls[index - 1], slot);
    }
  }
  if (side === 'G') linkRecovery(calls);
  const toolMs = sum(calls.map(call => call.toolMs));
  const modelMs = sum(calls.map(call => call.modelMs));
  const recordedMs = receipt.seconds * 1000;
  const edges = agentEdges(receipt, transcript, traces, native, calls[0].start, end, recordedMs - modelMs - toolMs);
  const edgesMs = edges.totalMs;
  if (edgesMs < 0) throw Error(`${slot}: transcript exceeds recorded run wall time`);
  return { slot, passed: receipt.passed === true, recordedMs, modelMs, toolMs, edgesMs, edges,
    turns: receipt.turns ?? transcript.findLast(event => event.type === 'result')?.num_turns ?? null,
    edgeSource: edges.source,
    mechanisms: combine(calls.flatMap(call => call.breakdown)),
    calls: calls.map(({ ordinal, tool, modelMs, toolMs, overlap, parts, breakdown, refusals, native, path, resolutions }) =>
      ({ ordinal, tool, modelMs, toolMs, overlap, parts, breakdown, refusals, path, resolutions, nativeMatched: Boolean(native) })) };
}
