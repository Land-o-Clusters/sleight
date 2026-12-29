// The outside of an approval, for tests/approvalcheck.test.mjs: a Mac whose clocks, lock and app folders are data, an agent
// host with a real host's form contract, a person, and the ChatGPT engine's side of the wire. Inside is the shipped code:
// the relay, the launcher's approval options and local tools, the presence and catalog script, and the mod.
// The world keeps its own account of what was open, where, and what the person pressed, and judges against that account.
import cp from 'node:child_process';
import crypto from 'node:crypto';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PassThrough, Writable } from 'node:stream';
import { Script, createContext } from 'node:vm';
import { EventEmitter } from 'node:events';
import { HOSTS, PEOPLE } from './approvalcheck-hosts.mjs';
import { personsLists } from './approvalcheck-lists.mjs';
import { turboWire } from './approvalcheck-turbo.mjs';

// ---- nothing here may start a program: a missed seam fails instead of opening a real card ------------------------------
export function forbidPrograms() {
  const kept = { ...cp }, names = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];
  // The approval lists lock their file with a process's birth time, which only ps can say. It is asked once. An answer somebody
  // waits for takes longer than settle() does, so a yes is still being saved when the next request comes.
  let birth;
  const born = args => birth ??= kept.execFileSync(args[0], args[1], { env: args[2].env, encoding: 'utf8', timeout: 5000 });
  const later = (turns, done) => setImmediate(() => turns ? later(turns - 1, done) : done());
  for (const name of names) cp[name] = (...args) => {
    if (args[0] === '/bin/ps' && name === 'execFileSync') return born(args);
    if (args[0] === '/bin/ps' && name === 'execFile') { const text = born(args); later(8, () => args.at(-1)(null, text)); return; }
    throw Error('approvalcheck: tried to start ' + String(args[0]).split('/').at(-1));
  };
  syncBuiltinESMExports();
  return () => { for (const name of names) cp[name] = kept[name]; syncBuiltinESMExports(); };
}

// ---- the same session every time -------------------------------------------------------------------------------------
// The relay writes random marks into each cell it sends. The same marks in every session make a replay identical, and let
// the product's own parser cache work across sessions, which takes a request from about 25 ms to 2.
let marks = 0;
export function fixRandomness() {
  const kept = { randomUUID: crypto.randomUUID, randomBytes: crypto.randomBytes };
  const hex = length => crypto.createHash('sha512').update('approvalcheck' + ++marks).digest('hex').slice(0, length);
  crypto.randomUUID = () => hex(32).replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-4$3-8$4-$5');
  crypto.randomBytes = (size, done) => { const bytes = Buffer.alloc(size, Buffer.from(hex(128), 'hex')); if (!done) return bytes; done(null, bytes); };
  syncBuiltinESMExports();
  return () => { Object.assign(crypto, kept); syncBuiltinESMExports(); };
}

// ---- virtual clock ---------------------------------------------------------------------------------------------------
export function installClock() {
  const date = Date.now, passed = performance.now, EPOCH = Date.UTC(2026, 11, 23, 20, 42);
  const real = Object.fromEntries(['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].map(name => [name, globalThis[name]]));
  const timers = new Map();
  let now = 0, next = 0;
  const add = (fn, ms, args, every) => {
    const timer = { id: ++next, at: now + Math.max(0, Number(ms) || 0), ms: Number(ms) || 0, fn, args, every, ref() { return this; }, unref() { return this; },
      hasRef: () => true, refresh() { this.at = now + this.ms; timers.set(this.id, this); return this; }, [Symbol.toPrimitive]() { return this.id; } };
    timers.set(timer.id, timer);
    return timer;
  };
  const drop = timer => { if (timer !== undefined && timer !== null) timers.delete(typeof timer === 'object' ? timer.id : timer); };
  Object.assign(globalThis, { setTimeout: (fn, ms, ...args) => add(fn, ms, args, false), setInterval: (fn, ms, ...args) => add(fn, ms, args, true),
    clearTimeout: drop, clearInterval: drop });
  Date.now = () => EPOCH + now;
  performance.now = () => now;
  return {
    now: () => now,
    async advance(ms) {
      for (const end = now + ms; ;) {
        const due = [...timers.values()].filter(t => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) { now = end; return; }
        now = due.at;
        if (due.every) due.at = now + Math.max(1000, due.ms); else timers.delete(due.id);
        due.fn(...due.args);
        await settle();
      }
    },
    reset() { timers.clear(); now = 0; marks = 0; },
    restore() { Object.assign(globalThis, real); Date.now = date; performance.now = passed; },
  };
}

let activity = 0, writing = 0;
const moved = () => { activity++; };
// A write that a call waits for, such as an Always allow. Nothing is quiet until it has landed.
const written = async work => { writing++; try { return await work; } finally { writing--; moved(); } };
// Runs callbacks until three turns of the event loop pass with nothing new on any wire.
export async function settle() {
  for (let last = -1, quiet = 0, turns = 0; quiet < 3 || writing; turns++) {
    if (turns > 2000) throw Error('approvalcheck: the product never went quiet');
    await new Promise(resolve => setImmediate(resolve));
    if (activity === last) quiet++; else { quiet = 0; last = activity; }
  }
}

const PERSON_HOME = ['', 'Users', 'person'].join('/');
// ---- the Mac ---------------------------------------------------------------------------------------------------------
const app = (id, name, path, extra = {}) => ({ id, name, path, ...extra });
export const APPS = {
  ordinary: app('com.apple.TextEdit', 'TextEdit', '/System/Applications/TextEdit.app'),
  // macOS 27 keeps Safari in its app Cryptex; /Applications/Safari.app is only a link to it.
  safari: app('com.apple.Safari', 'Safari', '/System/Cryptexes/App/System/Applications/Safari.app', { link: '/Applications/Safari.app' }),
  firefox: app('org.mozilla.firefox', 'Firefox', '/Applications/Firefox.app'),
  'not installed': app('com.example.nowhere', 'Nowhere', undefined),
  'two with one name': app('one.twin', 'Twin', '/Applications/Twin.app'),
  terminal: app('com.apple.Terminal', 'Terminal', '/System/Applications/Utilities/Terminal.app'),
  blocked: app('com.example.blocked', 'Blocked', '/Applications/Blocked.app'),
};
const OTHER = app('com.apple.Notes', 'Notes', '/System/Applications/Notes.app');
const SECOND = app('two.twin', 'Twin', '/Applications/Extra/Twin.app');
const INSTALLED = [...Object.values(APPS).filter(a => a.path), OTHER, SECOND];
const missing = name => Error(`No app named ${name} was found.`);
// second: the first Twin has been quit and the other one runs, so that is the one macOS finds under their name.
const byName = (name, second = false) => [...second ? [SECOND] : [], ...Object.values(APPS), OTHER].find(a => a.name === name || a.id === name);

// The Objective-C bridge the metadata script talks to, over the folders and clocks above. The script itself is the product's.
function macBridge(person) {
  const kinds = new Map();
  const put = (path, kind) => { kinds.set(path, kind); const up = path.slice(0, path.lastIndexOf('/')); if (up && !kinds.has(up)) put(up, 'NSFileTypeDirectory'); };
  for (const a of INSTALLED) { put(a.path, 'NSFileTypeDirectory'); if (a.link) put(a.link, 'NSFileTypeSymbolicLink'); }
  const list = path => kinds.has(path) ? [...kinds.keys()].filter(k => k.startsWith(path + '/') && !k.slice(path.length + 1).includes('/')).map(k => k.slice(path.length + 1)) : null;
  const $ = value => ({ value: String(value), stringByResolvingSymlinksInPath: String(value), toString() { return this.value; } });
  Object.assign($, {
    NSFileType: 'type', NSHomeDirectory: () => PERSON_HOME,
    NSFileManager: { defaultManager: { contentsOfDirectoryAtPathError: path => list(String(path)),
      attributesOfItemAtPathError: path => kinds.has(String(path)) ? { objectForKey: () => kinds.get(String(path)) } : null } },
    NSBundle: { bundleWithPath: path => { const a = INSTALLED.find(x => x.path === String(path)); return a && { bundleIdentifier: a.id, infoDictionary: { CFBundleName: a.name }, localizedInfoDictionary: {} }; } },
    LSCopyDefaultHandlerForURLScheme: () => null, UTTypeCreatePreferredIdentifierForTag: () => null,
    CGEventSourceSecondsSinceLastEventType: state => state === 1 ? person.hid : person.session,
    CGSessionCopyCurrentDictionary: () => ({ kCGSSessionOnConsoleKey: true, kCGSessionLoginDoneKey: true, ...person.locked ? { CGSSessionScreenIsLocked: true } : {} }),
    IOServiceMatching: name => name, IOServiceGetMatchingService: () => 1, IOObjectRelease() {},
    IORegistryEntryCreateCFProperty: () => person.device * 1e9,
  });
  const unwrap = value => value === null || value === undefined ? undefined : value?.value ?? value;
  return { $, ObjC: { import() {}, unwrap, deepUnwrap: unwrap, castRefToObject: v => v } };
}

// ---- the product under test ------------------------------------------------------------------------------------------
// Each cell the relay sends is 275 KB, just over what the product's parser caches, and parsing it is nearly all the time a
// request takes. Only the cache's size is changed. A planted fault is one more exact change, in its own copy of the modules.
const CACHE = [['code-ast.mjs', 'code.length <= 262144', 'code.length <= 1048576'], ['code-ast.mjs', '> 524288', '> 3145728']];
const copies = new Map();
let hooked = false;
function hookSources() {
  if (hooked) return;
  hooked = true;
  registerHooks({
    resolve(specifier, context, next) {
      const found = next(specifier, context), copy = /[?&]approvalcheck=(\d+)/.exec(context.parentURL ?? '')?.[1];
      return copy && found.url.startsWith('file:') && !found.url.includes('?') && found.url.includes('/plugins/sleight/') && /\.mjs$/.test(found.url)
        ? { ...found, url: found.url + '?approvalcheck=' + copy } : found;
    },
    load(url, context, next) {
      const made = next(url, context), copy = /[?&]approvalcheck=(\d+)/.exec(url)?.[1];
      if (!copy) return made;
      const edits = copies.get(copy).filter(([file]) => url.split('?')[0].endsWith('/' + file));
      if (!edits.length) return made;
      let source = String(made.source);
      for (const edit of edits) {
        const [, from, to] = edit;
        if (source.split(from).length !== 2) throw Error(`approvalcheck: expected once in ${edit[0]}: ${from}`);
        source = source.replace(from, () => to);
        edit.applied = true;
      }
      return { ...made, source };
    },
  });
}

export async function loadProduct(root, faults = []) {
  hookSources();
  const copy = String(copies.size + 1), edits = [...CACHE, ...faults].map(edit => [...edit]);
  copies.set(copy, edits);
  const load = file => import(pathToFileURL(join(root, 'plugins/sleight/lib', file)).href + '?approvalcheck=' + copy);
  const [relay, launch, remote, preapproved, payments, lease, documentation] = await Promise.all(['relay.mjs', 'launch.mjs', 'remote-approvals.mjs', 'preapproved.mjs',
    'payment-gate.mjs', 'input-lease.mjs', 'canonical-documentation.mjs'].map(load));
  // The relay requires this one, and a require drops the mark of the copy.
  const turbo = await import(pathToFileURL(join(root, 'plugins/sleight/lib/direct-browser/worker.mjs')).href);
  // Without this every relay parses the installed engine's documentation, 25 ms a session and different on each Mac.
  const documentationTrust = documentation.createDocumentationTrust({ load: () => { throw Error('no engine documentation here'); } });
  const script = new Script(readFileSync(join(root, 'plugins/sleight/lib/remote-approvals.js'), 'utf8'));
  const version = JSON.parse(readFileSync(join(root, 'plugins/sleight/.claude-plugin/plugin.json'), 'utf8')).version;
  // The mod is compiled once. Each session registers its own copy of the hooks.
  const mod = await import('./parity-mod-host.mjs');
  const here = new URL('../../plugins/sleight/', import.meta.url).pathname, there = join(root, 'plugins/sleight') + '/';
  const sourceTransform = (file, source) => { const other = file.replace(here, there); return existsSync(other) ? readFileSync(other, 'utf8') : source; };
  // sleight's own engine, where this version starts it by default (glide-app-wait.mjs came with it).
  const glide = existsSync(join(root, 'plugins/sleight/lib/glide-app-wait.mjs')) ? async () => Object.assign({}, ...await Promise.all(
    ['runtime-select.mjs', 'mac-driver/client.mjs', 'mac-driver/input-registrar.mjs', 'mac-driver/build.mjs', 'mac-driver/protocol.mjs'].map(load))) : undefined;
  const threads = existsSync(join(root, 'plugins/sleight/lib/thread-approvals.mjs')) ? await load('thread-approvals.mjs') : {};
  if (edits.some(edit => !edit.applied)) await glide?.(); // it loads only when a session needs it
  if (edits.some(edit => !edit.applied)) throw Error('approvalcheck: a source change found no file: ' + edits.find(edit => !edit.applied)[0]);
  let register;
  const modHost = options => { const made = mod.host({ ...options, sourceTransform, ...register ? { moduleRegister: register } : {} }); register ??= made.registerMod; return made; };
  // The script's answer depends only on the operation and the clocks, so each combination runs once.
  const answers = new Map();
  const metadata = (operation, person) => {
    const key = operation + JSON.stringify(operation === 'catalog' ? '' : [person.hid, person.session, person.device, person.locked]);
    if (!answers.has(key)) {
      const context = createContext(macBridge(person));
      script.runInContext(context);
      answers.set(key, context.run([JSON.stringify({ operation })]));
    }
    return answers.get(key);
  };
  return { glide, ...relay, ...launch, ...remote, ...preapproved, ...threads, ...payments, ...lease, turbo, documentationTrust, version, metadata, modHost };
}

// ---- one session -----------------------------------------------------------------------------------------------------
export const DIALOG_SECONDS = 300;           // ask.js closes itself after this long (launch.mjs ASK_SECONDS)
const MOD_META = { 'claudecode/toolUseId': 'toolu_plugin_' + '0123456789abcdef'.repeat(2) };
const PAGE = readFileSync(new URL('payment-gate/firefox-checkout-sol.txt', import.meta.url), 'utf8').split('\n').filter(line => !/^\t*(?:89|9[0-7]) /.test(line)).join('\n');
const lines = (stream, each) => {
  let buffer = '';
  stream.setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) { const row = buffer.slice(0, end); buffer = buffer.slice(end + 1); moved(); if (row) each(JSON.parse(row)); }
  });
};
export const textOf = message => (message?.result?.content ?? []).map(row => row.text ?? '').join('\n') + (message?.error?.message ?? '');

// What both engines share: the person, what is open, the host's side of the wire, the mod and the requests.
// The person always allows another app, as nearly everybody does. An empty list hid a relay that skipped the thread's own.
const ALWAYS = { app: 'com.fixture.always', riskLevel: 'high', launchTeam: 'apple' };
// start: { home, id, turbo }. The home holds the person's lists, so a second session with the same one is a restart. id is the T3
// thread this process belongs to, and the same id again is T3 starting that thread again. turbo: Turbo is on in this session.
let threads = 0;
function createWorld(product, c, clock, scratch, start = {}) {
  const host = HOSTS[c.host], person = { ...PEOPLE[c.person] }, trace = [];
  const note = text => trace.push(text);
  const world = { host, person, trace, note, surfaces: [], reached: [], paid: 0, presses: [], writes: [], unmeasured: false, clock, other: OTHER,
    // The app under test, and what the person is told they are answering.
    app: APPS[c.app] ?? APPS.ordinary };
  const home = start.home ?? mkdtempSync(join(realpathSync(scratch), 'home-')), work = [], signerOf = a => a.id.startsWith('com.apple.') ? 'apple' : '43AQ936H96';
  world.from = { home };
  if (c.host === 't3-claude' && product.threadApprovals) {
    world.from.id = start.id ?? `019a0000-0000-7000-8000-${String(++threads).padStart(12, '0')}`;
    world.threads = product.threadApprovals({ env: { ...host.env, CLAUDE_CODE_SESSION_ID: world.from.id }, home, signer: async a => signerOf(a) });
    // saved() waits for these writes and reads nothing, because a read would hide a relay that never refreshes its own list
    for (const name of ['save', 'forget']) { const real = world.threads[name]; world.threads[name] = (...args) => { const done = real(...args); work.push(done); return done; }; }
  }
  world.saved = async () => { await settle(); await Promise.all(work); await settle(); };
  const lists = personsLists(product, { home, fresh: !start.home, written, onSave: entry => world.writes.push(entry), rows: [ALWAYS,
    ...c.saved === 'not saved' ? [] : [{ app: world.app.id, riskLevel: 'high', ...c.saved === 'saved' ? { launchTeam: signerOf(world.app) } : {} }],
    ...c.asking === 'notifications' && c.saved !== 'not saved' && product.NOTIFICATIONS !== undefined ? [{ app: product.NOTIFICATIONS, riskLevel: 'high' }] : []] });
  world.approvalStorage = lists.storage;
  world.allow = (risk = 'high') => { note(`the person puts ${world.app.name} on the Always list, up to ${risk} risk`); return lists.allow(world.app.id, risk, signerOf(world.app)); };
  world.remove = all => { note(all ? 'the person removes every approval' : `the person removes ${world.app.name}`); return lists.remove(all ? undefined : world.app.id); };
  // The app under test has been quit, and another one with its name runs.
  world.swap = () => { world.second = true; note(`${world.app.name} (${world.app.id}) is quit, and ${SECOND.name} (${SECOND.id}) runs`); };
  world.connect = async () => { if (!start.turbo) return {}; world.turbo = await turboWire(product, world.app, { moved, note, reached: world.reached }); return world.turbo.options; };
  world.useTurbo = async () => { note('Claude calls Turbo'); const call = world.tool('browser_read', { tab: 't1' }); await settle(); note(call.failed ? `the Turbo call ends: ${call.text.slice(0, 160)}` : 'the Turbo call succeeds'); return call; };

  // Something on a screen that a person can press.
  function open(kind, places, text, answer, extra = {}) {
    const surface = { number: world.surfaces.length + 1, kind, places, text, open: true, app: world.target, ...extra };
    surface.press = choice => {
      world.presses.push({ choice, app: surface.app });
      note(`the person ${choice === 'accept' ? 'says yes to' : choice === 'decline' ? 'says no to' : 'dismisses'} ${kind} ${surface.number}`);
      surface.open = false; moved(); answer(choice);
    };
    world.surfaces.push(surface);
    note(`${kind} ${surface.number} opens on ${places.join(' and ')}: ${text.replace(/\s+/g, ' ').slice(0, 150)}`);
    return surface;
  }
  // sleight's own panel, on the Mac. It closes itself after five minutes, as ask.js does, or when sleight withdraws it.
  world.panel = (kind, text, signal, always) => new Promise(resolve => {
    if (signal?.aborted) return resolve('cancel');
    const surface = open(kind, ['mac'], text, choice => resolve(choice), { always });
    const end = why => { if (surface.open) { surface.open = false; note(`${kind} ${surface.number} ${why}`); resolve('cancel'); } };
    setTimeout(() => end('closes unanswered'), DIALOG_SECONDS * 1000);
    signal?.addEventListener('abort', () => end('is withdrawn'), { once: true });
  });
  world.dialog = (message, _scoped, options) => world.panel('panel', message, options?.signal, options?.always === true);

  // The host: a form reaches a person only the way this host shows one.
  const replies = new Map(), clientIn = new PassThrough(), clientOut = new PassThrough();
  const send = (stream, message) => { moved(); stream.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); };
  let calls = 0, serial = 0;
  lines(clientOut, message => {
    if (message.method === 'elicitation/create') {
      const { id, params } = message, said = host.form(params.requestedSchema, calls > 0);
      world.unmeasured ||= said.unmeasured === true;
      const answer = result => send(clientIn, { id, result });
      if (said.auto) {
        note(`${c.host} answers the form by itself with "${said.auto.action}" and shows nobody anything: ${params.message.replace(/\s+/g, ' ').slice(0, 90)}`);
        if (said.auto.action === 'accept') world.presses.push({ choice: 'host', app: world.target });
        answer(said.auto); return;
      }
      open('form', said.shown, params.message, choice => answer(choice === 'accept' ? host.yes(params.requestedSchema) : choice === 'decline' ? host.no() : { action: 'cancel' }),
        { id, always: Object.values(params.requestedSchema?.properties ?? {}).some(field => field.enum?.includes('Always')) });
    } else if (message.method === 'notifications/cancelled') {
      const surface = world.surfaces.find(s => s.id === message.params?.requestId);
      if (surface?.open) { surface.open = false; note(`sleight withdraws form ${surface.number}`); }
    } else if (message.id !== undefined && replies.has(message.id)) { replies.get(message.id)(message); replies.delete(message.id); }
  });
  world.send = send;
  world.streams = [clientIn, clientOut];
  world.start = () => send(clientIn, { id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: host.capabilities, clientInfo: host.clientInfo } });
  const begun = name => { calls++; return { id: 'call-' + ++serial, name, end(message) { calls--; call_(this, message); } }; };
  const call_ = (call, message) => { call.reply = message; call.text = textOf(message); call.failed = !!(message.error || message.result?.isError);
    if (call.later && !world.closing) { note(call.failed ? `the call ends: ${call.text.replace(/\s+/g, ' ').slice(0, 190)}` : 'the call succeeds'); call.later(); } };
  world.tool = (name, args, meta) => {
    const call = begun(name);
    replies.set(call.id, message => call.end(message));
    send(clientIn, { id: call.id, method: 'tools/call', params: { name, arguments: args, ...meta ? { _meta: meta } : {} } });
    return call;
  };
  // A call the test makes below the wire, such as Glide's getApp, which only its REPL worker can send from outside.
  world.direct = (name, work) => {
    const call = begun(name);
    work().then(() => call.end({ result: { content: [] } }), error => call.end({ result: { isError: true, content: [{ type: 'text', text: String(error?.message ?? error) }] } })).then(moved);
    return call;
  };

  // The mod, where the host runs it. It decides what the relay hears about a message; the world only types one.
  let mod;
  if (host.prompt) mod = product.modHost({ envRead: key => ({ HOME: PERSON_HOME, ...host.env })[key],
    processRun: async () => ({ exitCode: 0, stdout: JSON.stringify({ enabled: !!start.turbo, narration: 'off', presence: JSON.parse(product.metadata('presence', person)) }) }),
    callTool: async (name, args) => { const call = world.tool(name, args, MOD_META); await settle(); return call.reply?.result ?? { isError: true, content: [] }; } });
  world.type = async (text, atMac = false) => {
    // Claude told the person what to do, and its turn ended there. Their next message starts another one.
    if (atMac && mod) { world.tool('turn_ended', { hook_event_name: 'Stop' }, MOD_META); await settle(); }
    note(`the person types "${text}"${c.host !== 'bridge' ? '' : atMac ? ' at the Mac' : ' on the phone'}`);
    const sent = await mod?.emit('prompt.submit', { text, origin: { kind: atMac && host.prompt === 'bridge' ? 'composer' : host.prompt } }, event => event);
    await settle();
    return JSON.stringify(sent ?? ''); // with what sleight adds to it for Claude
  };
  // Claude's turn ends, and the person writes again. A host without the mod only falls quiet.
  world.nextMessage = async () => {
    if (mod) return world.type('Try that again, please', true);
    // getApp is called below the wire here, so the relay sees a used turn only through a call like this one.
    world.tool('menu_bar', { op: 'apps' }); await settle();
    note('the turn ends and the person writes again'); await clock.advance(31000); await settle();
  };
  world.ask = async (a = world.app, asking = c.asking, risk) => {
    const call = await world.send_(a, asking, risk);
    await settle();
    // sleight gives a host that answers by itself a second to do it, before it says that it needs the person.
    if (!call.reply) { await clock.advance(1000); await settle(); }
    if (call.reply) note(call.failed ? `the call ends: ${call.text.replace(/\s+/g, ' ').slice(0, 190)}` : 'the call succeeds');
    else note('the call waits');
    return call;
  };
  world.asks = (a, asking = c.asking) => { world.target = a; note(`Claude asks: ${asking}${['notifications', 'payment'].includes(asking) ? '' : ' ' + a.name}`); };
  // Someone who sent this turn from the phone is looking at the phone, whatever the Mac's clocks say.
  let elsewhere = c.host === 'bridge' || !person.here;
  world.returns = () => { if (elsewhere) { elsewhere = false; Object.assign(person, { hid: 1, session: 1, device: 1, locked: false, here: true }); note('the person comes back to the Mac'); } };
  world.canSee = surface => surface.open && (surface.places.includes('mac') && !elsewhere || surface.places.includes('phone') && !!host.onPhone);
  world.onPhone = () => elsewhere && !!host.onPhone;
  world.remote = product.remoteApprovalOptions({}, async (_script, request) => JSON.parse(product.metadata(request.operation, person)));
  world.greet = async () => {
    await world.type('Please carry on with my notes');
    trace.length = 0;
    note(`${c.engine}: ${c.host}, person ${c.person}, ${['notifications', 'payment'].includes(c.asking) ? '' : c.app + ' app, '}${c.asking === 'getApp' && c.engine !== 'Glide' ? c.risk + ' risk, ' : ''}${c.saved}`);
    return world;
  };
  return world;
}
const text_ = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });
const toolArgs = { open_file: a => ({ app: a.name, path: DRAFT }), select_window: a => ({ app: a.name, title: 'Draft' }), drag: a => ({ app: a.name, from: [10, 10], to: [40, 40] }),
  menu_bar: a => ({ op: 'open', app: a.name }), notifications: () => ({ op: 'list' }) };
// Any file of ours that exists: open_file checks its path before it asks.
const DRAFT = new URL('payment-gate/firefox-checkout-sol.txt', import.meta.url).pathname;
const blockedLine = id => id === APPS.blocked.id ? 'The user blocked Blocked in sleight. Tell them.' : undefined;

export async function engineSession(product, c, { clock, scratch }, start) {
  const world = createWorld(product, c, clock, scratch, start), { host, note, panel, send } = world, [clientIn, clientOut] = world.streams;
  const idOf = name => { const a = byName(name, world.second); if (!a?.path) throw missing(name); return a.id; };

  // ---- the engine: it asks through a form, keeps an answer only when told to, and never reaches an app without an accept.
  const serverIn = new PassThrough(), serverOut = new PassThrough();
  const kept = new Set(), cards = new Map();
  let serial = 0;
  const RISK = { low: 'low', high: 'high', unknown: undefined };
  let risk = RISK[c.risk ?? 'low'];
  const tree = a => `Window: "Draft", App: ${a.name}.\n0 standard window Draft\n\t1 button Done`;
  const result = (id, text, isError = false, extra = {}) => send(serverOut, { id, result: { isError, content: [{ type: 'text', text }], ...extra } });
  function reach(id, a) { world.reached.push(a.id); note(`the engine acts in ${a.name}`); result(id, tree(a), false, { _meta: { 'codex/toolSurface': { app: { appId: a.id } } } }); }
  lines(serverIn, message => {
    if (message.method === undefined) {
      const card = cards.get(message.id);
      if (!card) return;
      if (card.answered) return; // JSON-RPC: a second response to one request is dropped
      card.answered = true;
      const action = message.result?.action;
      if (action !== 'accept') { result(card.call, action === 'decline' ? 'The user declined.' : 'The approval was cancelled.', true); return; }
      if (message.result._meta?.persist === 'session') kept.add(card.app.id);
      reach(card.call, card.app);
      return;
    }
    if (message.id === undefined) return;
    if (message.method === 'initialize') return send(serverOut, { id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'engine', version: '1' } } });
    if (message.method !== 'tools/call') return send(serverOut, { id: message.id, result: {} });
    const code = message.params.arguments?.code ?? '';
    if (/\.click\(88\)/.test(code)) return payment(message.id, code);
    // The relay wraps the cell in its guard, whose own source mentions getApp too. Claude's line names an app from this Mac.
    const wanted = [...Object.values(APPS), OTHER].findLast(a => code.includes(`cua.getApp("${a.name}")`))?.name;
    if (message.params.name !== 'js' || !wanted) return result(message.id, '');
    const a = byName(wanted);
    if (!a?.path) return result(message.id, `No app named ${wanted} was found.`, true);
    if (c.asking === 'payment') return result(message.id, PAGE, false, { _meta: { 'codex/toolSurface': { app: { appId: a.id } } } });
    if (kept.has(a.id)) return reach(message.id, a);
    const id = 'card-' + ++serial;
    cards.set(id, { app: a, call: message.id });
    send(serverOut, { id, method: 'elicitation/create', params: { message: `Allow Computer Use to use "${a.name}"?`, mode: 'form', requestedSchema: { type: 'object', properties: {} },
      _meta: { connector_id: 'computer-use', tool_params: { app: a.id }, tool_params_display: [{ name: 'app', value: a.name }], persist: ['session', 'always'], ...risk ? { riskLevel: risk } : {} } } });
  });
  // The guard runs inside the engine's cell. It stops a payment unless the relay's own setup carries the allowance.
  function payment(id, code) {
    const setup = JSON.parse(/__sleightDocumentGuardSetup\((\{[^\n]*\})\);/.exec(code)?.[1] ?? 'null');
    if (!setup) { world.paid++; note('the payment is sent with no guard'); return result(id, PAGE); }
    const stop = product.enginePayment('click', [88], PAGE, { ...setup.payment, now: Date.now(), treeFormat: 'driver-escaped-url-v1' });
    if (!stop || stop.allowed) {
      world.paid++; note('the payment is sent');
      return result(id, `${PAGE}\n${setup.guardStopMark}${JSON.stringify({ paid: stop ?? {} })}`);
    }
    const error = "sleight stopped this payment: the largest price on the page is $268.00 and sleight has no copy of the user's message to check it against. Ask the user to pay themselves.";
    result(id, `Error: ${error}\n${PAGE}\n${setup.guardStopMark}${JSON.stringify({ index: 0, attempts: 1, completed: 0, name: 'click', shown: 'click(88)', ran: [], error, payment: stop })}`, true);
  }

  // ---- sleight, put together as legacy-engine/start.mjs does.
  const storage = world.approvalStorage, list = storage.live(storage.load());
  const { wording, ...prompts } = product.approvalOptions(host.env, world.dialog);
  const say = (message, given) => product.wordForHost ? product.wordForHost(message, given) : message;
  const helper = async (script, request) => {
    if (script === 'handle-selection-window.js') return { ok: true };
    const a = byName(request?.app, world.second) ?? world.app;
    // drag.js and menubar.js act only on the app that the relay names, when it names one.
    if (request?.expectedAppId && request.expectedAppId !== a.id) return { ok: false, error: `${request.app} is another app now.` };
    world.reached.push(a.id); note(`sleight acts in ${a.name}${a === SECOND ? ` (${a.id})` : ''}`);
    return { ok: true, target: { app: a.name, appId: a.id, title: 'Draft' }, identity: { pid: 12, windowNumber: 101 }, moved: true, items: [] };
  };
  const relay = product.createRelay({ ...await world.connect(),
    ...world.remote, ...prompts, documentationTrust: product.documentationTrust, clientIn, clientOut, serverIn, serverOut, stderr: { write() {} }, sessionId: 'approvalcheck', approvalScope: 'session', changeReview: false, idleTurnEndMs: host.prompt ? 0 : 30000,
    modHost: () => wording().claudeCode, preapproved: list, threadApprovals: world.threads, engineForbiddenTargets: true, ownHostPid: () => false,
    alwaysAllow: async (...entry) => { await storage.add(...entry); list.saved?.(entry[0]); }, grantAudit() {}, confirmPayments: 'requested',
    permissions: { app: target => blockedLine(target?.bundleId), page() {}, sitesLimited: () => false, noteApp() {} },
    ...c.asking === 'notifications' ? { notificationApproval: { saved: () => list.allowsNotifications?.() === true } } : {},
    paymentCard: { ask: () => panel('payment card', 'Allow this payment of $268.00?').then(choice => choice === 'accept' ? 'once' : 'cancel'), close() {} },
    inputLease: c.asking === 'payment' ? new product.InputLease({ directory: mkdtempSync(join(scratch, 'lease-')), holder: 'approvalcheck' }) : undefined,
    localTools: {
      tools: product.localToolDefinitions({}), resolve: async name => ({ app: name, appId: idOf(name) }),
      prepareOpen: (args, approve) => product.prepareOpenFile(args, (parts, message, options) => approve(parts, say(message, wording()), options),
        { resolve: async name => idOf(name), blocked: blockedLine }),
      // open_file's own opener runs /usr/bin/open, so this stops at its approval.
      call: async (name, args, approve, _run, resolved, prepared, options) => {
        const ask = (parts, message, more) => approve(parts, say(message, wording()), more);
        if (name === 'open_file') {
          if (!await (prepared?.approval ?? product.prepareOpenFile(args, ask, { resolve: async n => idOf(n), blocked: blockedLine }).approval))
            return product.callLocalTool(name, args, async () => false, helper, resolved, prepared, { ...options, blocked: blockedLine, resolve: async n => idOf(n) }); // the tool's own words
          if (!byName(args.app)?.path) return { content: [{ type: 'text', text: missing(args.app).message }], isError: true };
          await helper('open', args); return { content: [{ type: 'text', text: 'Opened.' }] };
        }
        return product.callLocalTool(name, args, ask, helper, resolved, prepared, { ...options, blocked: blockedLine, resolve: async n => idOf(n) });
      },
      target: async args => ({ app: args.app, appId: idOf(args.app), pid: 12, title: 'Draft' }),
    },
  });
  world.start();
  await settle();
  // docs/settings.md: the real engine asks before every action, whatever it was told.
  world.engineForgets = () => kept.clear();
  world.send_ = async (a, asking = c.asking, given = c.risk ?? 'low') => {
    risk = RISK[given];
    if (c.asking === 'payment') { world.tool('js', { code: `let app = await cua.getApp("${a.name}")` }); await settle(); }
    world.asks(a, asking);
    return asking === 'getApp' ? world.tool('js', { code: `let app = await cua.getApp("${a.name}")` })
      : asking === 'payment' ? world.tool('js', { code: 'await app.click(88)' }) : world.tool(asking, toolArgs[asking](a));
  };
  world.close = async () => { world.closing = true; relay.dispose(); world.turbo?.close(); for (const stream of [clientIn, clientOut, serverIn, serverOut]) stream.destroy(); };
  return world.greet();
}

// ---- sleight's own engine --------------------------------------------------------------------------------------------
// The native helper's side: it resolves apps, proves their signatures and does what it is told. Every request it gets for an
// app is after sleight's approval, so anything but a lookup counts as using the app.
const LOOKUPS = new Set(['ping', 'inputGateState', 'resolveApp', 'personState', 'rendererRestore', 'verifyWindowIdentity']);
const glideParts = new WeakMap();
export async function glideSession(product, c, { clock, scratch }, start) {
  if (!glideParts.has(product)) glideParts.set(product, product.glide().then(parts => ({ ...parts, build: parts.macDriverBuildInfo().build })));
  const parts = await glideParts.get(product);
  const world = createWorld(product, c, clock, scratch, start), { host, note } = world, [input, output] = world.streams;
  // Safari's real path, as macOS 27 resolves it (docs/status/STATE.md, 2026-12-23).
  const pathOf = a => a.id === APPS.safari.id ? '/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app' : a.path;
  // Set by world.replace(): the app is another process now, and with `other` a program of somebody else under the same ID.
  let processStart = '100.25', other = false;
  const apple = a => a.id.startsWith('com.apple.') && !other, developer = () => other ? 'ABCDE12345' : '43AQ936H96';
  world.replace = foreign => { other = foreign; processStart = foreign ? '200.5' : '300.75'; note(foreign ? 'another program with that ID opens instead' : 'the first app is opened again'); };
  const windowOf = a => ({ windowId: String(100 + INSTALLED.indexOf(a)), pid: 120 + INSTALLED.indexOf(a), processStart, bundleId: a.id, app: a.name, title: 'Draft',
    identityVerified: true, onScreen: true, minimized: false, bounds: { x: 0, y: 0, width: 800, height: 600 } });
  const found = ({ app: name, selector, bundleId, windowId = selector?.windowId, pid = selector?.pid } = {}) =>
    [...world.second ? [SECOND] : [], ...INSTALLED].find(a => [name, selector].includes(a.name) || [name, selector, bundleId].includes(a.id) || windowId === windowOf(a).windowId || pid === windowOf(a).pid);
  let reads = 0;
  function answer(method, params) {
    if (method === 'ping') return { apiVersion: 2, build: parts.build, personStart: true, methods: [...parts.DRIVER_CORE_METHODS, ...parts.DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'rendererRestore', 'localTool'] };
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'personState') return { token: 'approvalcheck', personTookOver: false };
    if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
    const a = found(params) ?? (method === 'localTool' ? found(params.args[1]) ?? INSTALLED.find(x => x.id === params.args[1]?.bundleId) : undefined);
    if (method === 'resolveApp') {
      if (!a) throw missing(params.app ?? params.selector);
      return { app: { id: a.id, name: a.name, pid: windowOf(a).pid, running: true, processStart, path: pathOf(a), ...params.inspectGrant ? { identity: { bundleId: a.id, path: pathOf(a),
        executablePath: pathOf(a) + '/Contents/MacOS/' + a.name, codeIdentifier: a.id, teamIdentifier: apple(a) ? '' : developer(), signingAuthority: apple(a) ? 'apple' : 'developer-id', cdHash: 'a'.repeat(40) } } : {} }, windows: [windowOf(a)] };
    }
    if (method === 'verifyWindowIdentity') return { window: windowOf(a) };
    world.reached.push(a?.id ?? 'notifications');
    note(`sleight acts in ${a?.name ?? (c.asking === 'notifications' ? 'the notifications' : world.app.name)} (${method === 'localTool' ? params.args[0] : method})`);
    if (method === 'getAXState') return { window: windowOf(a), readId: ++reads, truncated: false, text: `Window: "Draft", App: ${a.name}.\n0 standard window Draft\n\t1 button Done` };
    if (method === 'localTool') return { ok: true, ...a ? { target: { app: a.name, appId: a.id, title: 'Draft' }, identity: { pid: windowOf(a).pid, processStart, windowNumber: Number(windowOf(a).windowId) } } : {}, items: [] };
    return { window: windowOf(a), delivery: 'sent-verified' };
  }
  const spawn = ({ nonce }) => {
    const child = new EventEmitter();
    Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), kill: () => { queueMicrotask(() => child.emit('close', 0)); return true; } });
    const say = value => { moved(); child.stdout.write(JSON.stringify(value) + '\n'); };
    child.stdin = new Writable({ write(bytes, _, done) {
      moved(); done();
      const request = JSON.parse(bytes);
      if (request.control === 'person-start') return void queueMicrotask(() => say({ ...request, control: 'person-started' }));
      if (request.control && !request.method) return;
      const reply = { protocol: request.protocol, platform: 'darwin', nonce, id: request.id };
      queueMicrotask(() => {
        try { say({ ...reply, ok: true, result: { ...request.method === 'ping' ? { protocol: request.protocol } : {}, ...answer(request.method, request.params) } }); }
        catch (error) { say({ ...reply, ok: false, ...request.context ? { context: request.context } : {}, error: { code: 'APP_NOT_FOUND', message: error.message, next: parts.DRIVER_CODES.APP_NOT_FOUND?.next, unhealthy: false, delivery: 'not-sent', retry: 'safe' } }); }
      });
    } });
    return child;
  };
  const driver = parts.createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', build: parts.build, spawn }) });
  const inputRegistrar = await parts.prepareMacInputRegistrar(driver, parts.build);
  const before = { ...process.env };
  Object.assign(process.env, host.env);
  let runtime;
  try {
    runtime = await parts.runOwnRuntime({ ...await world.connect(), threadApprovals: world.threads, input, output, signals: new EventEmitter(), driver, inputRegistrar, browserLookup: async () => ({ ok: true, ids: [APPS.safari.id] }),
      paymentCardFactory: () => ({ ask: () => world.panel('payment card', 'Allow this payment?').then(choice => choice === 'accept' ? 'once' : 'cancel'), close() {} }),
      leaseDirectory: mkdtempSync(join(scratch, 'lease-')), policy: () => ({ allow: true }), allowForbidden: () => true, ancestry: () => [{ pid: 500, path: '/fixture/Host' }], targetParents: () => [1],
      ownHostPid: () => false, permissions: { app: target => blockedLine(target?.bundleId), page() {}, sitesLimited: () => false },
      approvalStorage: world.approvalStorage,
      grantAudit() {}, ask: Object.assign(world.dialog, { allowsAlways: true }), replOptions: { environment: () => ({}) },
      relayOptions: { ...world.remote, idleTurnEndMs: host.prompt ? 0 : 30000, webBrowser: () => false,
        runtimeHandClient: { enabled: false, beginGlideStop: async () => () => {}, showPersonInput: async () => () => {}, setGlideSessionStop() {}, close() {} } } });
  } finally { for (const key of Object.keys(host.env)) if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key]; }
  world.start();
  await settle();
  world.send_ = async (a, asking = c.asking) => {
    world.asks(a, asking);
    const getApp = () => runtime.runtime.safety.request('getApp', { selector: a.name });
    if (asking === 'getApp') return world.direct('getApp', getApp);
    return world.tool(asking, toolArgs[asking](a));
  };
  world.close = async () => { world.closing = true; const closing = runtime.close(); world.turbo?.close(); await settle(); await clock.advance(10000); await closing; for (const stream of world.streams) stream.destroy(); };
  return world.greet();
}
