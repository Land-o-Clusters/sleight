import { runCost } from '../api-auth.mjs';
import { GLIDE_MODEL as model } from '../freefall-arm.mjs';

const fields = { input_tokens: 'inputTokens', output_tokens: 'outputTokens',
  cache_read_input_tokens: 'cacheReadInputTokens', cache_creation_input_tokens: 'cacheCreationInputTokens' };
export function streamUsage(messages) {
  // stream-json can repeat the same message for several content blocks.
  const turns = new Map();
  for (const { type, message } of messages) {
    if (type !== 'assistant' || !message?.usage) continue;
    const turn = turns.get(message.id) ?? {};
    for (const [field, token] of Object.entries(fields)) {
      const count = message.usage[field];
      if (Number.isSafeInteger(count) && count >= 0) turn[token] = Math.max(count, turn[token] ?? 0);
    }
    if (Object.keys(turn).length) turns.set(message.id ?? Symbol(), turn);
  }
  if (!turns.size) return;
  const total = { inputTokens: 0, outputTokens: 0 };
  for (const turn of turns.values())
    for (const [key, count] of Object.entries(turn)) total[key] = (total[key] ?? 0) + count;
  return { [model]: total };
}
export function price(result, stream) {
  if (result.freefall?.costUsd > 0) return { usd: result.freefall.costUsd, source: result.freefall.costSource };
  const usage = result.out?.modelUsage;
  const priced = usage && Object.keys(usage).length && Object.values(usage).every(u =>
    Number.isFinite(u.inputTokens) && u.inputTokens >= 0 && Number.isFinite(u.outputTokens) && u.outputTokens >= 0);
  if (priced && runCost(result.out) > 0) return { usd: runCost(result.out), source: 'modelUsage' };
  const usd = Math.max(result.providerUsd ?? 0, stream ? runCost({ modelUsage: stream }) : 0);
  if (usd > 0) return { usd, source: 'stream' };
  // A verified tool call can precede the first usage event. Keep the loss
  // resumable, but never use this zero as a calibration sample.
  if (result.timedOut && result.reason === 'timeout' && result.code === 1 && !result.harnessFault && !result.safetyStop)
    return { usd: 0, source: 'timeout-no-reported-usage' };
  if (stream) return { usd, source: 'stream' };
  if (result.code !== 0 && result.harnessFault && !result.safetyStop)
    return { usd: 0, source: result.preSubmit ? 'pre-submit' : 'no-reported-usage' };
  return { usd: null, source: 'unpriced' };
}

// Keep a cost-only checkpoint while the CLI is still alive. A crash of the
// outer harness must not discard complete messages already in its pipe.
export function runningUsage(report) {
  let pending = '';
  const messages = [];
  return data => {
    const lines = (pending + data).split('\n');
    pending = lines.pop();
    for (const line of lines) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event.type === 'assistant' && event.message?.usage) {
        const { id, usage } = event.message;
        messages.push({ type: 'assistant', message: { id, usage } });
        const modelUsage = streamUsage(messages);
        if (modelUsage) report(runCost({ modelUsage }));
      }
    }
  };
}
