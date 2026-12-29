// Hosts and sessions for tests/self-answering-hosts*.test.mjs. Each session is wired the way the launcher does it (approvalOptions), never by a test flag.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createRelay } from '../../plugins/sleight/lib/relay.mjs';
import { approvalOptions } from '../../plugins/sleight/lib/launch.mjs';
import { InputLease } from '../../plugins/sleight/lib/input-lease.mjs';
import { MOD_META } from './mod-attribution.mjs';
import { removeTemp } from '../../scripts/temp-leftovers.mjs';

const CLAUDE = { name: 'claude-code', title: 'Claude Code', version: '2.1.357' };
const CODEX = { name: 'codex-mcp-client', title: 'Codex', version: '0.160.0' };
// [host, clientInfo, environment]
export const SELF = [
  ['Codex', CODEX, {}],
  ['Codex started from a T3 shell', CODEX, { CLAUDE_CODE_ENTRYPOINT: 't3-code' }],
  ['T3 Code, a Claude thread', CLAUDE, { CLAUDE_CODE_ENTRYPOINT: 't3-code' }],
  ['a program on the Agent SDK', CLAUDE, { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' }],
  ['the same in Python', CLAUDE, { CLAUDE_CODE_ENTRYPOINT: 'sdk-py' }],
  ['Grok', { name: 'grok-shell-computer', version: '1.0.13' }, {}],
  ['Cursor', { name: 'cursor-vscode', version: '1.0.0' }, {}],
  ['an unknown client', { name: 'something', version: '1' }, {}],
  ['a client with no name', undefined, {}],
  ['the VS Code extension', CLAUDE, { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode', CLAUDE_AGENT_SDK_VERSION: '0.3.248' }],
  ['an app that gives Claude Code its own name', CLAUDE, { CLAUDE_CODE_ENTRYPOINT: 't3-code-x' }],
  ['an Agent SDK program started from a terminal session', CLAUDE, { CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_AGENT_SDK_VERSION: '0.3.248' }],
];
export const PERSON = [
  ['the terminal', CLAUDE, { CLAUDE_CODE_ENTRYPOINT: 'cli' }],
  ['Claude Code with no entrypoint', CLAUDE, {}],
  ['Claude Code over SSH', CLAUDE, { CLAUDE_CODE_ENTRYPOINT: 'ssh-remote' }],
  ['a headless or remote child', CLAUDE, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }],
  ['a remote session', CLAUDE, { CLAUDE_CODE_ENTRYPOINT: 'remote_mobile' }],
  ['the desktop app', CLAUDE, { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }],
];
export const SHORT = [SELF[0], SELF[2]]; // one that shows forms to whoever is at the Mac, one that shows them on the phone too

export const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };
export const APP = 'com.apple.TextEdit';
const apps = [{ id: APP, name: 'TextEdit', names: ['TextEdit'] }, { id: 'com.apple.Terminal', name: 'Terminal', names: ['Terminal'] }];
export const consent = asks => ({ tools: [{ name: 'fixture', inputSchema: { type: 'object' } }],
  call: async (_name, args, approve) => ({ content: [{ type: 'text', text: await approve(...asks[args.n ?? 0]) ? 'sent' : 'declined' }] }) });

// panel: what the person does on sleight's own panel. 'wait' leaves it open until h.press(answer).
export function session(t, [, clientInfo, env], { panel = 'accept', away = false, prompt, remote = true, lease = false, forms = true, ...options } = {}) {
  const streams = Array.from({ length: 4 }, () => new PassThrough());
  const [clientIn, clientOut, serverIn, serverOut] = streams, client = [], server = [], panels = [], waiting = [];
  clientOut.on('data', d => client.push(...String(d).trim().split('\n').map(JSON.parse)));
  serverIn.on('data', d => server.push(...String(d).trim().split('\n').map(JSON.parse)));
  const dialog = async (message, scoped, extra) => {
    panels.push({ message, scoped, extra });
    return panel === 'wait' ? new Promise(resolve => waiting.push(resolve)) : panel;
  };
  const where = { away };
  const { wording, ...approval } = approvalOptions({ ...env, ...prompt ? { SLEIGHT_APPROVAL_PROMPT: prompt } : {} }, dialog);
  const directory = lease && mkdtempSync(join(tmpdir(), 'sleight-self-answering-'));
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, changeReview: false, stderr: { write() {} },
    ...lease ? { inputLease: new InputLease({ directory, holder: 'self-answering' }) } : {}, modHost: () => wording().claudeCode,
    alwaysAllow: (...entry) => writes.push(entry), idleTurnEndMs: 0, warmRepl: false, warmEngine: false,
    ...remote ? { remoteApprovals: { presence: async () => ({ idleSeconds: where.away ? 600 : 0, locked: false }), catalog: async () => ({ apps, defaults: {} }) } } : {},
    ...approval, ...options });
  const writes = [];
  t.after(() => { relay.dispose(); streams.forEach(s => s.destroy()); if (directory) removeTemp(directory); });
  const call = message => clientIn.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const tool = (id, name, args = {}) => call({ id, method: 'tools/call', params: { name, arguments: args, ...name === 'turn_ended' ? { _meta: MOD_META } : {} } });
  call({ id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: forms ? { elicitation: { form: {}, url: {} } } : {}, clientInfo } });
  const h = { relay, client, server, panels, writes, where, call, tool, js: (id, code) => tool(id, 'js', { code }),
    engine: message => serverOut.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'),
    forms: () => client.filter(row => row.method === 'elicitation/create'),
    yes: (form, content = {}) => call({ id: form.id, result: { action: 'accept', content } }),
    press: async answer => { waiting.shift()(answer); await settle(); },
    said: id => client.find(row => row.id === id && row.result)?.result.content?.map(c => c.text).join('\n'),
    // A host that may answer a form by itself gets a second to do it before Claude is told to fetch the person.
    told: async id => { for (let n = 0; h.said(id) === undefined && n < 150; n++) await new Promise(resolve => setTimeout(resolve, 10)); return h.said(id); },
    engineGot: id => server.find(row => row.id === id && row.result)?.result };
  return h;
}
export const card = (id, { message = 'Allow Computer Use to use "TextEdit"?', app = APP, does, risk = 'low', connector = 'computer-use', persist = ['session', 'always'], schema } = {}) =>
  ({ id, method: 'elicitation/create', params: { message, mode: 'form', requestedSchema: schema ?? { type: 'object', properties: {} },
    _meta: { connector_id: connector, ...does ? { tool_name: does } : {}, tool_params: { app }, persist, riskLevel: risk } } });
