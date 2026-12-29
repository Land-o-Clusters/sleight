// The relay with one app card or local ask, for the approval tests: a host's form, or sleight's own card on the Mac (panel).
import { PassThrough } from 'node:stream';
import { MOD_META } from './mod-attribution.mjs';
import { createRelay } from '../../plugins/sleight/lib/relay.mjs';

export const catalog = [{ id: 'com.apple.TextEdit', name: 'TextEdit' }, { id: 'com.apple.Terminal', name: 'Terminal' },
  { id: 'one.twin', name: 'Twin' }, { id: 'two.twin', name: 'Twin' }];
export const tick = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
export const consent = args => ({ tools: [{ name: 'fixture', inputSchema: { type: 'object' } }],
  call: async (_name, given, approve) => ({ content: [{ type: 'text', text: await approve(...(typeof args === 'function' ? args(given) : args)) ? 'sent' : 'declined' }] }) });
// panel: sleight's own card on the Mac. Without it the host gets a form.
export function session(t, { panel = false, idleSeconds = 600, capabilities = { elicitation: {} }, client: name = 'claude-code', version = '1', apps = catalog, ...options } = {}) {
  const streams = Array.from({ length: 4 }, () => new PassThrough());
  const [clientIn, clientOut, serverIn, serverOut] = streams, client = [], server = [], cards = [];
  clientOut.on('data', d => client.push(...String(d).trim().split('\n').map(JSON.parse)));
  serverIn.on('data', d => server.push(...String(d).trim().split('\n').map(JSON.parse)));
  const state = { idleSeconds };
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, changeReview: false, stderr: { write() {} },
    stopGraceMs: 1, stopEngine: async () => ({ collected: true }), restartEngine: async () => ({ serverIn, serverOut }), inspectInput: async () => ({ ok: true }),
    ...panel ? { ask: (...args) => new Promise(answer => cards.push({ args, answer })) } : {},
    remoteApprovals: { presence: async () => ({ idleSeconds: state.idleSeconds, locked: false }), catalog: async () => ({ apps, defaults: {} }) }, ...options });
  t.after(() => { relay.dispose(); streams.forEach(s => s.destroy()); });
  const send = message => clientIn.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  send({ id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities, clientInfo: { name, version } } });
  const forms = () => client.filter(row => row.method === 'elicitation/create');
  return { relay, client, server, cards, forms, send, state, engine: message => serverOut.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'),
    js: id => send({ id, method: 'tools/call', params: { name: 'js', arguments: { code: 'let app = await cua.getApp("X")' } } }),
    tool: (id, name = 'fixture', args = {}) => send({ id, method: 'tools/call', params: { name, arguments: args } }),
    text: id => client.find(row => row.id === id && row.result)?.result.content[0].text,
    action: id => server.find(row => row.id === id && row.result)?.result.action,
    // The person's answer to card or form number n.
    async answer(n, action = 'accept') {
      if (panel) cards[n].answer(action); else send({ id: forms()[n].id, result: { action, ...action === 'accept' ? { content: {} } : {} } });
      await tick();
    } };
}
export const card = (id, { app = 'com.fixture.Unlisted', name = 'Unlisted', message = `Allow Computer Use to use "${name}"?`, risk = 'low', persist = ['session', 'always'], tool, target } = {}) =>
  ({ id, method: 'elicitation/create', params: { message, mode: 'form', requestedSchema: { type: 'object', properties: {} },
    _meta: { connector_id: 'computer-use', ...tool ? { tool_name: tool } : {}, tool_params: { app, ...target }, persist, riskLevel: risk } } });
export const offered = h => h.cards.length + h.forms().length;
// How each kind of host says that the next turn starts. The first call prepares it, and the function it gives does it.
export const modMessage = async h => {
  const turn = (id, sleight_turbo) => h.send({ id, method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META, arguments: { sleight_turbo } } });
  turn('boot', { event: 'bootstrap' }); await tick();
  const { sleightTurbo } = JSON.parse(h.text('boot'));
  return async () => { turn('begin', { ...sleightTurbo, event: 'begin', turn: 'two', text: 'go on', origin: 'composer', turbo: false }); await tick(); };
};
export const codexMessage = async h => async () => { h.send({ id: 'prompt', method: 'tools/call', params: { name: 'turn_started',
  arguments: { hook_event_name: 'UserPromptSubmit', session_id: '019a0000-0000-7000-8000-000000000001', turn_id: '019a0000-0000-7000-8000-000000000002', prompt: 'go on' },
  _meta: { threadId: '019a0000-0000-7000-8000-000000000001' } } }); await tick(); };
export const idleTurn = async () => () => new Promise(resolve => setTimeout(resolve, 120));
