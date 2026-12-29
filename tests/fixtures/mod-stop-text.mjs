// What a person reads after a Stop or an Escape: the real mod (hooks/register.tsx) over a relay's replies. stopTexts
// gives one reply to /sleight stop and to the pane's Stop button. Needs the typescript package.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { plantInMod } from './resume-card-faults.mjs';

const register = fileURLToPath(new URL('../../plugins/sleight/hooks/register.tsx', import.meta.url));

// Claude Code drops _meta, and joins the blocks of a failed reply into one.
function hostReply(result) {
  const texts = result.content.map(block => block.text);
  return { isError: result.isError === true, content: (result.isError ? [texts.join('')] : texts).map(text => ({ type: 'text', text })) };
}

// relay(tool, args) answers the mod's own calls with a relay's result. env is what the mod reads of its host.
export async function loadMod(relay, { env = {}, after = () => {}, files = {} } = {}) {
  const { default: ts } = await import('typescript');
  const hooks = [], toasts = [], modules = new Map();
  function load(file) {
    if (modules.has(file)) return modules.get(file);
    const exports = {}; modules.set(file, exports);
    const { outputText } = ts.transpileModule(file === register ? plantInMod(readFileSync(file, 'utf8')) : readFileSync(file, 'utf8'), { fileName: file.replace(/\.mjs$/, '.ts'),
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, jsxFactory: 'h' } });
    runInNewContext(outputText, { exports, crypto: webcrypto, atob, h: (type, props, ...children) => ({ type, props, children }), require(name) {
      if (name === 'claude-code') return { atom: (_key, value) => ({ value }), read: async (_$, atom) => atom.value,
        update: async (_$, atom, change) => { atom.value = change(atom.value); } };
      const target = resolve(dirname(file), name);
      return load(existsSync(target) ? target : target + '.ts');
    } });
    return exports;
  }
  load(register).register((name, filter, handler = filter) => { hooks.push({ name, filter, handler }); return { catch() {} }; });
  const $ = { mcp: { connect: async () => ({ isConnected: true, server: 'computer' }), call: async (_server, tool, args) => hostReply(await relay(tool, args)) }, plugin: { name: 'sleight' },
    env: { get: async key => env[key] }, fs: { read: async path => files[path] }, clock: { after }, prompt: { submit: async () => {} }, ui: { status() {}, log() {}, open() {}, toast: text => toasts.push(text),
      resolve: () => Object.fromEntries(['Box', 'Text', 'Button', 'Input', 'Raster', 'Svg'].map(name => [name, name])) } };
  const emit = (name, event, next = async e => e) => hooks.find(hook => hook.name === name && (typeof hook.filter === 'function' ||
    Object.entries(hook.filter).every(([key, value]) => event[key] === value))).handler($, event, next);
  return { emit, toasts };
}

export async function stopTexts(result) {
  const { emit, toasts } = await loadMod(async () => result);
  const command = (await emit('command.run', { command: 'sleight', args: 'stop' })).text;
  return { command, pane: await pressPane({ emit, toasts }, 'stop') };
}

// Presses one of the pane's buttons and returns the toast that follows.
export async function pressPane({ emit, toasts }, key) {
  const pane = await emit('ui.render', { component: 'Pane', requestId: 'sleight', surface: 'desktop', props: { bodyColumns: 60 } });
  const find = node => Array.isArray(node) ? node.map(find).find(Boolean)
    : node && typeof node === 'object' ? node.type === 'Button' && node.props.key === key ? node : find(node.children) : undefined;
  toasts.length = 0;
  find(pane).props.onPress();
  for (let i = 0; i < 50 && !toasts.length; i++) await new Promise(done => setImmediate(done));
  return toasts[0];
}
