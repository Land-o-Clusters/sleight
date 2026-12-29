// FMU's public native JSON protocol. One daemon and private socket per trial.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createConnection } from 'node:net';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkKey, checkMenu } from './keys.mjs';
import { liveTarget, point } from './target.mjs';

const operations = ['snapshot', 'click', 'type', 'key', 'set', 'wait', 'scroll', 'diff', 'settle', 'ocr',
  'menu', 'screenshot', 'move', 'longPress', 'drag'];
const fields = (type, keys) => Object.fromEntries(keys.split(' ').map(key => [key, { type }]));
const properties = { op: { enum: operations }, ...fields('string', 'uid ref target selector role name label text key value direction dir'),
  ...fields('integer', 'index ms durationMs x y dx dy toX toY count'), ...fields('number', 'rx ry toRx toRy distance'),
  ...fields('boolean', 'optional diff'), path: { type: 'array', items: { type: 'string' } } };
export function batchTool(name) {
  if (name !== 'fmu') throw Error('Not a batch arm');
  return { name: 'cua', description: 'Faster Mac Use native AX batch. Use snapshot and @uid references, menu path arrays, screen points x/y or fractional rx/ry, and key chords. Browser snapshots include web areas.',
    inputSchema: { type: 'object', required: ['steps'], additionalProperties: false,
      properties: { query: { type: 'string' }, diff: { type: 'boolean' }, settle: { type: 'boolean' },
        steps: { type: 'array', minItems: 1, items: { type: 'object', required: ['op'], additionalProperties: false, properties } } } } };
}
function checkPoint(step, target, x, y, rx, ry) {
  if (x in step || y in step) point([step[x], step[y]], target);
  if (rx in step || ry in step) {
    const b = target.bounds;
    if (![step[rx], step[ry]].every(Number.isFinite)) throw Error('Invalid relative point');
    point([Math.round(b.x + step[rx] * b.width), Math.round(b.y + step[ry] * b.height)], target);
  }
}
export function batchCommand(name, dist, app, steps, target = {}, { query, diff, settle } = {}) {
  if (name !== 'fmu' || !['TextEdit', 'Finder', 'Firefox', 'Safari'].includes(app) ||
      !Array.isArray(steps) || !steps.length) throw Error('Invalid native batch');
  const browser = ['Firefox', 'Safari'].includes(app);
  const prepared = steps.map(step => {
    if (!operations.includes(step?.op) || Object.keys(step).some(k => !Object.hasOwn(properties, k)))
      throw Error('Invalid native step');
    if (step.op === 'key') checkKey(step.key);
    if (step.op === 'menu') step = { ...step, path: checkMenu(step.path ?? step.target ?? step.name) };
    else if ('path' in step) throw Error('File access disabled');
    if (step.op === 'screenshot') {
      if (step.value || step.target || !target.socket) throw Error('Use a fixture screenshot without a path');
      return { op: 'screenshot', value: join(dirname(target.socket), randomUUID() + '.png') };
    }
    checkPoint(step, target, 'x', 'y', 'rx', 'ry');
    checkPoint(step, target, 'toX', 'toY', 'toRx', 'toRy');
    if (step.op === 'drag' && (!('x' in step || 'rx' in step) || !('toX' in step || 'toRx' in step)))
      throw Error('Both drag endpoints required');
    return step.dir ? { ...step, direction: step.dir } : step;
  });
  // The browser is a fresh, single-window process. Its window title changes on
  // navigation, so only bind persistent document/folder names on native apps.
  return [join(dist, '../fmu-ax'), JSON.stringify({ app, ...(browser ? { includeWebArea: true } : { window: target.title }),
    query, diff: diff ?? steps.find(s => s.diff)?.diff, settle, steps: prepared })];
}

export async function answer(message, options, run, target = {}) {
  const [name, dist, app] = options;
  const { id, method, params } = message;
  if (id === undefined) return;
  const reply = { jsonrpc: '2.0', id }, tool = batchTool(name);
  if (method === 'initialize') reply.result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
    serverInfo: { name, version: '1' } };
  else if (method === 'tools/list') reply.result = { tools: [tool] };
  else if (method === 'ping') reply.result = {};
  else if (method === 'tools/call' && params.name === tool.name) {
    const shots = [];
    try {
      const [command, payload] = batchCommand(name, dist, app, params.arguments.steps, target, params.arguments);
      for (const step of JSON.parse(payload).steps) if (step.op === 'screenshot') shots.push(step.value);
      const { stdout } = await run(command, [payload]);
      const content = [{ type: 'text', text: stdout }];
      for (const path of shots) if (existsSync(path))
        content.push({ type: 'image', data: readFileSync(path).toString('base64'), mimeType: 'image/png' });
      reply.result = { content, isError: /^Error:/m.test(stdout) };
    } catch (e) { reply.result = { isError: true, content: [{ type: 'text', text: e.message }] }; }
    finally { for (const path of shots) rmSync(path, { force: true }); }
  } else reply.error = { code: -32601, message: 'unknown method or tool' };
  return reply;
}

export async function sendBatch(socket, payload) {
  const client = createConnection(socket);
  const deadline = setTimeout(() => client.destroy(Error('FMU timeout')), 60000);
  try {
    await once(client, 'connect');
    client.write(payload + '\n');
    let stdout = '';
    client.setEncoding('utf8');
    for await (const chunk of client) {
      stdout += chunk;
      if (stdout.length > 2 ** 22) throw Error('FMU reply too large');
    }
    if (!stdout) throw Error('Empty FMU reply');
    return { stdout };
  } finally { clearTimeout(deadline); client.destroy(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = process.argv.slice(2), socket = process.env.FMU_AX_SOCK;
  const target = { ...liveTarget(options[2]), socket };
  if (!socket || Buffer.byteLength(socket) >= 104 || existsSync(socket)) throw Error('Invalid FMU socket');
  const daemon = spawn(join(options[1], '../fmu-ax'), ['--daemon', socket], { stdio: ['ignore', 'ignore', 'inherit'] });
  const closed = once(daemon, 'close');
  try {
    const end = Date.now() + 5000;
    while (!existsSync(socket)) {
      if (!daemon.pid || daemon.exitCode !== null || Date.now() >= end) throw Error('FMU startup failed');
      await sleep(20);
    }
    for await (const line of createInterface({ input: process.stdin })) {
      const reply = await answer(JSON.parse(line), options, (_, [payload]) => sendBatch(socket, payload), target);
      if (reply) console.log(JSON.stringify(reply));
    }
  } finally {
    daemon.kill('SIGTERM');
    const timer = setTimeout(() => daemon.kill('SIGKILL'), 2000);
    try { await closed; } finally { clearTimeout(timer); }
  }
}
