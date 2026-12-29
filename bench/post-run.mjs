// Record only the owned window geometry, counts and reason codes. A change in
// geometry or load is diagnostic. Neither introduces a new disqualification.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { refusalCodes } from './release-ab/v200/scoreboard.mjs';

export async function observeFixture(ctx) {
  if (!ctx.audit) return null;
  const targets = ctx.browser ? [ctx.browser] : (ctx.fixtureDiagnostics ?? []).map(item => ({
    pid: item.pid, windowId: item.fixtureWindow?.windowNumber ?? item.createdWindowNumber,
  })).filter(item => Number.isSafeInteger(item.windowId) && item.windowId > 0);
  if (!targets.length) return null;
  return Promise.all(targets.map(async ({ pid, windowId }) => {
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;
    try { return (await ctx.audit.read(pid, { windowId, audit: true }))?.window ?? null; }
    catch { return null; }
  }));
}

function evidence(text, flags) {
  let selection, duplicate = false, denied = false;
  const retries = new Set();
  for (const line of text.split('\n')) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    // Only the duplicated browser catalog is known to lack the arm's grant.
    if (event?.type === 'system' && event.subtype === 'init' && Array.isArray(event.tools))
      duplicate = event.tools.includes('mcp__plugin_sleight_computer__browser_open') && event.tools.includes('mcp__sleight-turbo__browser_open');
    if (duplicate && event?.type === 'result' && Array.isArray(event.permission_denials) &&
        event.permission_denials.some(d => d?.tool_name === 'mcp__plugin_sleight_computer__browser_open'))
      denied = true;
    if (selection && event?.type === 'assistant' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content)
        if (block?.type === 'tool_use' && block.id && /(?:^|__)select_window$/.test(block.name)) retries.add(block.id);
    }
    if (event?.type !== 'user' || !Array.isArray(event.message?.content)) continue;
    for (const block of event.message.content) {
      if (block?.type !== 'tool_result') continue;
      if (retries.delete(block.tool_use_id) && !block.is_error && selection) {
        flags.push(selection);
        selection = undefined;
        retries.clear();
      }
      const parts = Array.isArray(block.content) ? block.content.map(p => p?.text) : [block.content];
      for (const part of parts) {
        if (typeof part !== 'string') continue;
        for (const code of refusalCodes(part, block.is_error)) {
          if (code === 'PERSON_TOOK_OVER') flags.push(code);
          if (code === 'BENCH_SELECT' || code === 'BENCHMARK_WINDOW_MISSING') {
            selection = code;
            retries.clear();
          }
        }
        if (/^sleight: (?:action \d+ \w+: )?PERSON_TOOK_OVER(?:[: ]|$)/m.test(part)) flags.push('PERSON_TOOK_OVER');
        for (const row of part.split('\n')) {
          if (!row.startsWith('{')) continue;
          let reply;
          try { reply = JSON.parse(row); } catch { continue; }
          if (reply?.v !== 1 || !reply.op) continue;
          if (reply.code === 'PERSON_TOOK_OVER') flags.push('PERSON_TOOK_OVER');
        }
      }
    }
  }
  return denied ? 'DUPLICATE_BROWSER_PERMISSION' : selection;
}

// A product refusal is not an independent observation of a person's input.
// Use the same decision for fresh events and stored audit records.
export function auditVerdict(audit, passed, personStops = 0) {
  const { voidReason: code, lossReason, flags = [], ...rest } = audit ?? {};
  const notes = new Set(flags);
  if (personStops || lossReason === 'PERSON_TOOK_OVER' || code === 'PERSON_TOOK_OVER') notes.add('PERSON_TOOK_OVER');
  const result = { ...rest, flags: [...notes] };
  if (code === 'BENCH_SELECT' || code === 'BENCHMARK_WINDOW_MISSING') {
    if (passed === true) return { ...result, flags: [...notes.add(code)] };
    return { ...result, voidReason: code };
  }
  if (code === 'DUPLICATE_BROWSER_PERMISSION') return { ...result, voidReason: code };
  return result;
}

export function postRun({ before = null, after = null, startTabs = null, endTabs = null,
  expectsTabs = false, events, file, passed }) {
  if (file) {
    try { events = readFileSync(file, 'utf8'); } catch { events = undefined; }
  }
  const flags = [];
  const windows = value => Array.isArray(value) ? value : [value];
  const ends = windows(after);
  windows(before).forEach((before, i) => {
    const after = ends[i];
    if (!before || !after) return;
    if (before.id !== after.id) flags.push('WINDOW_CHANGED');
    else {
      if (['x', 'y', 'width', 'height'].some(k => before.frame?.[k] !== after.frame?.[k])) flags.push('FRAME_CHANGED');
      if (typeof before.fullScreen === 'boolean' && typeof after.fullScreen === 'boolean' &&
          before.fullScreen !== after.fullScreen) flags.push('FULL_SCREEN_CHANGED');
    }
    if (Array.isArray(before.windows) && after.windows?.some(id => !before.windows.includes(id))) flags.push('EXTRA_WINDOWS');
  });
  if (!expectsTabs && Number.isInteger(startTabs) && endTabs > startTabs) flags.push('EXTRA_TABS');
  const voidReason = events && evidence(events, flags);
  return auditVerdict({ before, after, startTabs, endTabs, flags, eventsObserved: !!events, voidReason }, passed);
}

export function loadMark(values, limit) {
  const mean = values.length && values.every(Number.isFinite) ? values.reduce((sum, n) => sum + n, 0) / values.length : null;
  return { samples: values.length, mean, limit, above: mean === null ? null : mean > limit };
}

export function taskLoad(dir, task, limit) {
  if (!/^[a-z0-9_-]+$/i.test(task ?? '')) return loadMark([], limit);
  try {
    const rows = readFileSync(join(dir, 'observations', 'tasks', task, 'load.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    // A hold can start a fresh attempt in the same directory.
    const start = rows.findLastIndex(row => row.phase === 'start');
    if (start >= 0 && rows.at(-1).phase === 'end')
      return loadMark(rows.slice(start).map(row => row.loadAverage?.one), limit);
  } catch {}
  return loadMark([], limit);
}
