import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { PRICES, runCost } from '../api-auth.mjs';
import { reportUsage } from './ownership.mjs';
import { streamUsage } from './usage.mjs';
import { GLIDE_MODEL as model } from '../freefall-arm.mjs';

export const turnLimit = 100;
function hasCacheBoundary(body) {
  const marked = value => Array.isArray(value) && value.some(block => block?.cache_control);
  return body.cache_control || marked(body.tools) || marked(body.system) ||
    body.messages?.some(message => marked(message.content));
}

// One authenticated loopback endpoint per trial. Never accept a destination,
// credentials, redirects or arbitrary headers from a client.
export async function messagesEndpoint(key, { request = fetch, signal, credit = Infinity } = {}) {
  let usd = 0, reserved = 0, capped = false, providerFault;
  const price = PRICES[model];
  const token = randomBytes(32).toString('hex');
  const stop = new AbortController();
  const server = createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    if (req.method !== 'POST' || req.headers['x-api-key'] !== token ||
        !['/v1/messages', '/v1/messages/count_tokens'].includes(path)) return res.writeHead(403).end();
    let reservation = 0, measured = 0;
    const disconnected = new AbortController();
    res.once('close', () => disconnected.abort());
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      if (body.model !== model) {
        providerFault = 'H2H_PROVIDER_MODEL';
        return res.writeHead(400).end();
      }
      // Preserve Claude Code's explicit breakpoints. Freefall sends none.
      if (path === '/v1/messages') {
        body.output_config = { ...body.output_config, effort: 'high' };
        if (!hasCacheBoundary(body)) body.cache_control = { type: 'ephemeral' };
      }
      // Freefall sends SSE requests. Reserve conservatively for
      // concurrent planner and decision calls, including framing overhead.
      if (Number.isFinite(credit)) {
        if (!body.stream || !Number.isSafeInteger(body.max_tokens) || body.max_tokens <= 0) return res.writeHead(400).end();
        const estimate = ((Buffer.byteLength(JSON.stringify(body)) + 4096) * price.input * 2 + body.max_tokens * price.output) / 1e6;
        if (capped || usd + reserved + estimate > credit) {
          capped = true;
          return res.writeHead(402).end();
        }
        reserved += estimate;
        reservation = estimate;
      }
      const headers = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': key };
      if (req.headers['anthropic-beta']) headers['anthropic-beta'] = req.headers['anthropic-beta'];
      const response = await request('https://api.anthropic.com' + path, { method: 'POST', redirect: 'error',
        headers, signal: AbortSignal.any([stop.signal, disconnected.signal, signal].filter(Boolean)), body: JSON.stringify(body) });
      if (path === '/v1/messages') providerFault = response.ok ? undefined : 'Messages HTTP ' + response.status;
      const forwarded = {};
      for (const name of ['content-type', 'request-id', 'retry-after'])
        if (response.headers.has(name)) forwarded[name] = response.headers.get(name);
      res.writeHead(response.status, forwarded);
      const usage = {}, decoder = new TextDecoder();
      let pending = '';
      for await (const chunk of response.body) {
        if (response.ok && body.stream) {
          const lines = (pending + decoder.decode(chunk, { stream: true })).split('\n');
          pending = lines.pop();
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            let event;
            try { event = JSON.parse(line.slice(5)); } catch { continue; }
            if (event.type === 'error') providerFault = 'Messages stream error';
            if (!['message_start', 'message_delta'].includes(event.type)) continue;
            Object.assign(usage, event.message?.usage ?? event.usage);
            const modelUsage = streamUsage([{ type: 'assistant', message: { usage } }]);
            if (!modelUsage) continue;
            const amount = runCost({ modelUsage });
            usd += Math.max(0, amount - measured);
            measured = Math.max(amount, measured);
            reportUsage(Math.round(usd * 1e7) / 1e7);
            if (usd >= credit) capped = true;
          }
        }
        res.write(chunk);
      }
      res.end();
    } catch {
      // A timed-out CLI closes its own connection. That cancellation is
      // distinct from the provider dropping an active request.
      if (path === '/v1/messages' && !disconnected.signal.aborted) providerFault = 'Messages interrupted';
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    } finally { reserved -= reservation; }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { url: 'http://127.0.0.1:' + server.address().port, token,
    get costUsd() { return Math.round(usd * 1e7) / 1e7; },
    get providerFault() { return providerFault; },
    get capped() { return capped; },
    close() {
      stop.abort();
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      return closed;
    } };
}
