import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pages } from './driver-probe.mjs';

const origin = new URL(pages.handoff).origin;
const shopPath = new URL(pages.handoff).pathname;
const productPath = shopPath + 'product/fjord';
const logPath = new URL('../api/log', pages.handoff).pathname;
const upstreamPort = 5422;

export function handoffWitnessScript(endpoint) {
  return `(() => {
    const visible = (node, text) => {
      if (!node || node.textContent.trim() !== text || getComputedStyle(node).visibility !== 'visible') return false;
      const { width, height } = node.getBoundingClientRect();
      return width > 0 && height > 0;
    };
    const check = () => {
      const heading = document.querySelector('main h1');
      const button = document.querySelector('form.buybar button');
      if (!visible(heading, 'Fjord mug') || !visible(button, 'Add to cart') || button.disabled) {
        requestAnimationFrame(check);
        return;
      }
      fetch(${JSON.stringify(endpoint)}, { method: 'POST', body: String(performance.timeOrigin + performance.now()),
        keepalive: true }).catch(() => {});
    };
    requestAnimationFrame(check);
  })();`;
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
}

const close = server => new Promise(resolve => {
  server.close(resolve);
  server.closeAllConnections();
});

async function boundedBody(request, limit) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > limit) return null;
  }
  return body;
}

// Use the bank's shop content, with a browser-side observation appended only
// to the requested product page. The fixture never clicks or changes state.
export async function startHandoffWitness(mcpRoot) {
  const { startServer } = await import(pathToFileURL(join(mcpRoot, 'test/demo/server.mjs')));
  let shop, active;
  const server = createServer((request, response) => {
    async function handle() {
      const current = active;
      if (current && request.method === 'POST' && request.url === current.endpoint) {
        const body = await boundedBody(request, 32);
        if (body === null) { response.writeHead(400).end(); return; }
        const receivedEpochMs = Date.now(), usableEpochMs = Number(body);
        if (current === active && current.productRequests === 1 && /^\d+(\.\d+)?$/.test(body) &&
            usableEpochMs >= current.armedEpochMs && usableEpochMs <= receivedEpochMs + 2) {
          current.messages.push({ usableEpochMs, receivedEpochMs });
        }
        response.writeHead(204).end();
        return;
      }
      const fixtureLog = request.method === 'POST' && request.url === logPath;
      if (!fixtureLog && (request.method !== 'GET' || ![shopPath, productPath].includes(request.url))) {
        response.writeHead(404).end();
        return;
      }
      const postBody = fixtureLog ? await boundedBody(request, 1024) : undefined;
      if (postBody === null) { response.writeHead(400).end(); return; }
      if (current && request.url === productPath) current.productRequests += 1;
      const upstream = await fetch(`http://127.0.0.1:${upstreamPort}${request.url}`, {
        method: request.method, body: postBody, redirect: 'error', signal: AbortSignal.timeout(2000),
      });
      let body = await upstream.text();
      if (upstream.ok && current && request.url === productPath) {
        body += '<script>' + handoffWitnessScript(current.endpoint) + '</script>';
      }
      response.writeHead(upstream.status, {
        'content-type': upstream.headers.get('content-type') ?? 'text/plain', 'cache-control': 'no-store',
      }).end(body);
    }
    handle().catch(() => response.writeHead(502).end());
  });
  await listen(server, Number(new URL(origin).port));
  try {
    for (const port of [upstreamPort, upstreamPort + 1]) {
      const check = createServer();
      await listen(check, port);
      await close(check);
    }
    shop = startServer({ port: upstreamPort });
  } catch (error) {
    await close(server);
    throw error;
  }
  return {
    arm() {
      const current = { endpoint: '/gbusy2/' + randomUUID(), armedEpochMs: Date.now(), productRequests: 0, messages: [] };
      active = current;
      return () => {
        active = undefined;
        return {
          productRequests: current.productRequests, beaconCount: current.messages.length,
          ...(current.productRequests === 1 && current.messages.length === 1 ? current.messages[0] : {}),
        };
      };
    },
    close: () => Promise.all([close(server), shop.close()]),
  };
}
