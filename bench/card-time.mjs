// The card owns its presentation and decision. Observe only its waiting
// interval, without logging a question, answer, target or application name.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { intervalUnion } from './timing.mjs';

export function timedCards(create, dir, logging, now = Date.now) {
  const calls = new Set(), waiting = new Map();
  function end(id) {
    const card = waiting.get(id);
    if (!card) return;
    waiting.delete(id);
    try { appendFileSync(join(dir, 'card-waits.jsonl'), JSON.stringify([card.start, now()]) + '\n', { mode: 0o600 }); }
    catch { /* Timing must not affect card delivery. */ }
  }
  return {
    logging(...args) {
      const log = logging(...args);
      return { ...log, trace(direction, msg) {
        if (direction === 'call-received') calls.add(msg.id);
        if (direction === 'to-client' && msg.method === undefined && calls.delete(msg.id)) {
          for (const [id, card] of waiting) if (card.call === msg.id) end(id);
        }
        log.trace?.(direction, msg);
      } };
    },
    paymentCardFactory(options = {}) {
      return create({ ...options, onStatus(event) {
        const { id, state } = event;
        // The card has its own ID. Bind only to an unambiguous in-flight call.
        if (state === 'waiting' && calls.size === 1) waiting.set(id, { start: now(), call: calls.values().next().value });
        else if (['answered', 'unanswered', 'unavailable'].includes(state)) end(id);
        options.onStatus?.(event);
      } });
    },
  };
}

export function cardTime(dir, seconds, range) {
  let intervals = [];
  try {
    intervals = readFileSync(join(dir, 'card-waits.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
      .filter(pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite));
  } catch {}
  // Exclude setup and cleanup even when a call spans a run boundary.
  if (Number.isFinite(range?.started) && Number.isFinite(range?.finished))
    intervals = intervals.map(([a, b]) => [Math.max(a, range.started), Math.min(b, range.finished)]);
  const waitMs = intervalUnion(intervals);
  const elapsedMs = seconds * 1000;
  const counted = Number.isFinite(seconds) ? Math.min(waitMs, elapsedMs) : 0;
  return { cardWaitSeconds: counted / 1000, adjustedSeconds: Number.isFinite(seconds) ? (elapsedMs - counted) / 1000 : null };
}
