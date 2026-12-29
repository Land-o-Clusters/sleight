const ms = value => Number.isFinite(value) && value > 0 ? value : 0;
const sum = values => values.reduce((total, value) => total + value, 0);
const blocks = event => Array.isArray(event.message?.content) ? event.message.content : [];

// Internal RPC ids belong to a single trace. Keep chronological evidence for
// the owning call, and admit anonymous events only while it was unambiguous.
export function relayCalls(traces) {
  return traces.flatMap(trace => {
    const pending = new Map();
    const calls = [];
    for (const { direction, msg, t } of trace) {
      const at = Date.parse(t);
      if (!msg || !Number.isFinite(at)) continue;
      const { id, method } = msg;
      if (direction === 'call-received') {
        if (!pending.has(id)) pending.set(id, { id, tool: msg.params?.name, start: at, events: [] });
      } else if (direction === 'to-client' && !method && pending.has(id)) {
        const call = pending.get(id);
        calls.push({ ...call, end: at, timing: msg.result?.timing });
        pending.delete(id);
      } else if (pending.size === 1 || pending.has(id)) {
        const call = pending.get(id) ?? pending.values().next().value;
        call.events.push({ direction, msg, t: at });
      }
    }
    return calls;
  });
}

function elapsed(events, direction, id) {
  return sum(events.filter(e => e.direction === direction && e.msg.id === id).map(e => ms(e.msg.ms)));
}

function approvals(events, start, end) {
  const requests = new Map();
  let total = 0;
  for (const { t, direction, msg } of events) {
    if (t < start || t > end) continue;
    if (['to-client', 'from-server'].includes(direction) && msg.method === 'elicitation/create') {
      if (!requests.has(msg.id)) requests.set(msg.id, t);
    } else if (['to-server', 'from-client'].includes(direction) && !msg.method && requests.has(msg.id)) {
      total += t - requests.get(msg.id);
      requests.delete(msg.id);
    } else if (direction === 'local-approval' && requests.size === 1) {
      total += t - requests.values().next().value;
      requests.clear();
    }
  }
  return total;
}

// Return the time in the child runtime. Relay partitions are charged before
// the runtime body, so a clock outside its own interval cannot claim time.
export function relayEnvelope(call, charge, side) {
  const native = call.native;
  if (!native || call.overlap) return null;
  const { start, end, events, id } = native;
  const direct = events.find(e => e.direction === 'to-server' && e.msg.id === id && e.msg.method === 'tools/call');
  const fileCalls = native.tool === 'open_file' ? events.filter(e => e.direction === 'to-server' &&
    e.msg.method === 'tools/call' && /^sleight-open-file-\d+$/.test(e.msg.id)) : [];
  const sent = direct ?? (fileCalls.length === 1 ? fileCalls[0] : null);
  const returned = sent && events.findLast(e => e.direction === 'from-server' && e.msg.id === sent.msg.id && !e.msg.method);
  if (!sent && native.timing?.cellMs > 0) return null;
  const duration = (from, to) => Math.max(0, Math.min(call.end, to) - Math.max(call.start, from));
  charge('client.ipc', duration(call.start, start) + duration(end, call.end));

  let pre = duration(start, sent?.t ?? end);
  pre -= charge('relay.admission-read', elapsed(events, 'native-window-admission', id), pre);
  const split = events.find(e => e.direction === 'window-acquisition-split' && e.msg.id === id);
  const selected = events.find(e => e.direction === 'window-acquisition' && e.msg.id === id);
  if (split && selected && selected.msg.select === split.msg.select)
    pre -= charge('relay.window-acquisition', duration(split.t, selected.t) -
      approvals(events, split.t, selected.t), pre);
  if (side === 'E') {
    const splitIds = events.filter(e => ['acquisition-split', 'browser-open-split', 'text-save-split'].includes(e.direction) &&
      e.msg.id === id).map(e => e.msg.acquisition ?? e.msg.prefix).filter(value => value !== undefined);
    for (const innerId of new Set(splitIds)) {
      const request = events.find(e => e.direction === 'to-server' && e.msg.id === innerId);
      const reply = events.find(e => e.direction === 'from-server' && e.msg.id === innerId && !e.msg.method);
      if (request && reply) pre -= charge('engine.acquire', duration(request.t, reply.t) -
        approvals(events, request.t, reply.t), pre);
    }
  }
  pre -= charge('relay.approval', approvals(events, start, sent?.t ?? end), pre);
  charge(sent ? 'relay.dispatch' : 'relay.local-tool', pre);
  if (!sent || !returned || returned.t < sent.t) return { bodyMs: 0, bounded: !sent };

  let post = duration(returned.t, end);
  post -= charge('relay.identity-read', elapsed(events, 'native-window-read-identity', id), post);
  post -= charge('relay.tab-landing', sum(events.filter(e => e.direction === 'tab-landing' && e.msg.id === id)
    .map(e => ms(e.msg.waitedMs))), post);
  charge('relay.result', post);
  let bodyMs = duration(sent.t, returned.t);
  bodyMs -= charge('relay.approval', approvals(events, sent.t, returned.t), bodyMs);
  if (side === 'E') bodyMs -= charge('engine.guard-read', elapsed(events, 'guard-read', id), bodyMs);
  return { bodyMs, bounded: true };
}

function descriptionChars(description) {
  const clipped = /…\((\d+)\)$/.exec(description);
  return clipped && Number(clipped[1]) > description.length ? Number(clipped[1]) : description.length;
}

export function agentEdges(receipt, transcript, traces, native, firstCall, lastResult, remainingMs) {
  const phase = receipt.phases?.phases?.find(row => row.name === 'agent');
  const phaseStart = Date.parse(phase?.startedAt);
  const phaseEnd = Date.parse(phase?.endedAt);
  const frames = transcript.filter(event => event.type === 'assistant' && !event.parent_tool_use_id && blocks(event).length)
    .map(event => ({ event, at: Date.parse(event.timestamp) })).filter(frame => Number.isFinite(frame.at))
    .sort((a, b) => a.at - b.at);
  const first = frames.find(frame => frame.at >= phaseStart && frame.at <= firstCall);
  const last = frames.findLast(frame => frame.at >= lastResult && frame.at <= phaseEnd &&
    blocks(frame.event).some(block => block.type === 'text'));
  const catalog = traces.flat().filter(row => row.direction === 'to-client' && Array.isArray(row.msg?.result?.tools))
    .map(row => ({ at: Date.parse(row.t), tools: row.msg.result.tools })).sort((a, b) => a.at - b.at);
  const ready = catalog.find(row => row.at >= phaseStart && row.at <= (first?.at ?? firstCall));
  const final = transcript.findLast(event => event.type === 'result');
  const usage = frames[0]?.event.message?.usage;
  const tokenKeys = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];
  const descriptionTotal = catalog[0] ? sum(catalog[0].tools.map(tool => descriptionChars(tool.description ?? ''))) : null;
  const evidence = {
    promptInputTokens: tokenKeys.some(key => Number.isFinite(usage?.[key])) ? sum(tokenKeys.map(key => ms(usage?.[key]))) : null,
    toolDescriptionChars: descriptionTotal,
    toolDescriptionTokensEstimate: descriptionTotal === null ? null : Math.ceil(descriptionTotal / 4),
    sdkFirstFrameMs: final?.ttft_stream_ms ?? final?.first_content_frame_ms ?? null,
    sdkTimeToRequestMs: final?.time_to_request_ms ?? null,
  };
  if (!(phaseStart <= firstCall && phaseEnd >= lastResult))
    return { ...evidence, source: 'receipt-remainder', totalMs: remainingMs };
  const finalFrames = last ? frames.filter(frame => frame.at >= lastResult &&
    (frame === last || last.event.message.id && frame.event.message.id === last.event.message.id)) : [];
  const finalStart = finalFrames[0]?.at;
  const endCalls = last ? native.filter(call => call.tool === 'turn_ended' &&
    call.start >= last.at && call.end <= phaseEnd) : [];
  return {
    ...evidence,
    source: 'agent-phase',
    totalMs: firstCall - phaseStart + phaseEnd - lastResult,
    startMs: firstCall - phaseStart,
    endMs: phaseEnd - lastResult,
    startupMs: ready ? ready.at - phaseStart : null,
    toFirstFrameMs: first && ready ? first.at - ready.at : null,
    firstResponseMs: first ? firstCall - first.at : null,
    finalThinkMs: last ? finalStart - lastResult : null,
    finalResponseMs: last ? last.at - finalStart : null,
    toFinalTextMs: last ? last.at - lastResult : null,
    tailMs: last ? phaseEnd - last.at : null,
    turnEndedMs: endCalls.length === 1 ? endCalls[0].end - endCalls[0].start : null,
  };
}
