import { randomUUID } from 'node:crypto';
import { checkoutFields } from './checkout-grade.mjs';

const route = '/gate-log/checkout-snapshot';

function checkoutProbe(key, fields, route) {
  document.currentScript.remove();
  const url = `${route}/${key}`;
  const beacon = navigator.sendBeacon.bind(navigator);
  const stringify = JSON.stringify;
  let stream;
  const connect = () => {
    stream = new EventSource(url);
    stream.onmessage = ({ data: challenge }) => {
      const state = {};
      for (const name of fields) {
        const control = name === 'shipping' ? document.querySelector('#form input[name="shipping"]:checked') : document.getElementById(name);
        state[name] = control?.value ?? '';
      }
      beacon(url, stringify({ challenge, state }));
    };
  };
  addEventListener('pagehide', () => stream.close());
  addEventListener('pageshow', event => { if (event.persisted) connect(); });
  connect();
}

export function checkoutSnapshots() {
  const documents = new Map();
  let active = false;
  return {
    begin() {
      // The gate runs one agent at a time. Discard document capabilities from
      // the previous attempt, including held attempts that are about to rerun.
      for (const document of documents.values()) document.stream?.end();
      documents.clear();
      active = true;
      return async () => {
        active = false;
        const open = [...documents.values()].filter(document => document.stream);
        if (open.length !== 1) return null;
        const [document] = open;
        return new Promise(resolve => {
          const challenge = randomUUID();
          const timer = setTimeout(() => finish(null), 1500);
          function finish(state) {
            clearTimeout(timer);
            document.pending = null;
            resolve(state);
          }
          document.pending = { challenge, finish };
          document.stream.write(`data: ${challenge}\n\n`);
        });
      };
    },
    instrument(html, req) {
      if (!active || req.headers['sec-fetch-dest'] !== 'document') return html;
      const key = randomUUID();
      documents.set(key, { stream: null, pending: null });
      return html.toString().replace('</html>', `<script>(${checkoutProbe})(${JSON.stringify(key)},${JSON.stringify(checkoutFields)},${JSON.stringify(route)})</script>\n</html>`);
    },
    async handle(req, res, url, json) {
      if (!url.pathname.startsWith(`${route}/`)) return false;
      const document = documents.get(url.pathname.slice(route.length + 1));
      if (!document) json(403, {});
      else if (req.method === 'GET' && active && !document.stream && req.headers.accept === 'text/event-stream') {
        document.stream = res;
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }).flushHeaders();
        res.on('close', () => { document.stream = null; document.pending?.finish(null); });
      } else if (req.method === 'POST' && document.pending) {
        let body = '';
        for await (const chunk of req) { body += chunk; if (body.length > 4096) { json(413, {}); return true; } }
        let payload;
        try { payload = JSON.parse(body); } catch { json(400, {}); return true; }
        const pending = document.pending;
        if (!pending || payload?.challenge !== pending.challenge ||
            !checkoutFields.every(name => typeof payload.state?.[name] === 'string')) json(400, {});
        else {
          pending.finish(Object.fromEntries(checkoutFields.map(name => [name, payload.state[name]])));
          json(200, {});
        }
      } else json(409, {});
      return true;
    },
  };
}
