// Inert MCP peer. The real client sends JS to an API with the engine's signatures.
// Its VM has no host handles, apps, capture or input implementation.
import { createInterface } from 'node:readline';
import { createContext, runInContext } from 'node:vm';
let clicks = 0, types = 0, reads = 0;
const log = [], context = createContext({ gcsApp: undefined, sitApp: undefined, console: { log: line => log.push(line) },
  cua: { getApp: async name => {
    if (name !== 'org.sleight.bench.rt25-witness') throw Error('WRONG_APP');
    return { getAXState: async () => { reads++; return '0 standard window\n\t7 button gcs3-click-1\n\t8 button gcs3-click-2\n\t9 button gcs3-click-3'; },
      click: async target => { if (!Number.isSafeInteger(target) || target < 7 || target > 9) throw Error('INVALID_ENGINE_CLICK_TARGET'); clicks++; },
      typeText: async text => { if (typeof text !== 'string' || !/^GCS3-[123]-/.test(text)) throw Error('INVALID_ENGINE_TEXT'); types++; },
    };
  } } });
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line); if (message.id === undefined) continue;
  let result = {};
  if (message.method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'inert-space-engine', version: '1' } };
  if (message.method === 'tools/call' && message.params.name === 'js') {
    const code = message.params.arguments.code;
    if (/Screenshot|pressKey|activate|open\(/.test(code)) throw Error('UNEXPECTED_SIDE_EFFECT');
    log.length = 0;
    try {
      // REPL variables persist between calls. Only this acquisition declaration is shared.
      await runInContext('(async () => {' + code.replace('var gcsApp =', 'gcsApp =').replace('var sitApp =', 'sitApp =') + '})()', context, { timeout: 1000 });
      result = { content: log.map(text => ({ type: 'text', text })), engineReceipt: { fixture: true, clicks, types, reads } };
    } catch (error) { result = { isError: true, content: [{ type: 'text', text: error.message }] }; }
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
}
