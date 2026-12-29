import test, { after, describe } from 'node:test';
import { localBackendSkip, localBackends, nativeLocal, nativeToolsClient, nativeToolsSkip } from './fixtures/mac-driver-tools.mjs';
import { createMacDriverToolFallback, createMacDriverTools } from '../plugins/sleight/lib/mac-driver/tools.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callLocalTool as scriptCall, localToolDefinitions, openDocument as scriptOpen } from '../plugins/sleight/lib/launch.mjs';
import { removeTemp, trackTemp } from '../scripts/temp-leftovers.mjs';

for (const backend of localBackends) describe(backend, { skip: localBackendSkip(backend) }, () => {
const dir = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-open-file-')));
after(() => removeTemp(dir));
const file = join(dir, 'note.txt');
writeFileSync(file, 'hello');
const recorder = () => { const calls = []; return { calls, exec: async (cmd, argv) => { calls.push([cmd, ...argv]); } }; };
const IDS = { TextEdit: 'com.apple.TextEdit', 'com.apple.TextEdit': 'com.apple.TextEdit', Terminal: 'com.apple.Terminal',
  'My Term': 'com.googlecode.iterm2', ChatGPT: 'com.openai.chat', 'Python Launcher': 'org.python.PythonLauncher' };
const resolve = async name => IDS[name] ?? '';
const message = result => result.content[0].text;
function adapter(options = {}) {
  return createMacDriverTools({ ...options, resolve, driver: { ping: async () => ({}), request: async (method, { args, selector }) => {
    if (method === 'resolveApp') return { app: { id: selector, identity: { bundleId: selector, codeIdentifier: selector, signingAuthority: 'developer-id', teamIdentifier: '2DC432GLL2' } } };
    assert.equal(method, 'localTool');
    const f = nativeLocal(args[0], args[1], {});
    if (f.result.ok && args[1].op === 'open') await options.exec?.('/usr/bin/open', ['-g', '-b', args[1].appId, args[1].path]);
    return f.result;
  } } });
}
const openDocument = backend === 'script' ? scriptOpen : (args, options) => adapter(options).openDocument(args, options);
const callLocalTool = backend === 'script' ? scriptCall : (name, args, approve) => adapter().call(name, args, approve);


test('open_file opens an existing file with the app left in the background', async () => {
  const { calls, exec } = recorder();
  const result = await openDocument({ app: 'TextEdit', path: file }, { exec, resolve });
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls, [['/usr/bin/open', '-g', '-b', 'com.apple.TextEdit', file]]);
  assert.equal(result._meta['sleight/openedApp'], 'com.apple.TextEdit');
  await openDocument({ app: 'com.apple.TextEdit', path: '~/note.txt' }, { exec, resolve, home: dir });
  assert.deepEqual(calls[1], ['/usr/bin/open', '-g', '-b', 'com.apple.TextEdit', file]);
});

test('OpenAI document handlers follow the selected engine policy', async () => {
  const { calls, exec } = recorder();
  const result = await openDocument({ app: 'ChatGPT', path: file }, { exec, resolve });
  assert.equal(result.isError === true, backend === 'script');
  assert.equal(calls.length, backend === 'script' ? 0 : 1);
  if (backend === 'driver') assert.deepEqual(calls, [['/usr/bin/open', '-g', '-b', 'com.openai.chat', file]]);
});

test('open_file describes its returned window and gives the relay the resolved app', async () => {
  const { exec } = recorder();
  const result = await openDocument({ app: 'TextEdit', path: file }, { exec, resolve });
  assert.equal(result._meta['sleight/openedApp'], 'com.apple.TextEdit');
  assert.doesNotMatch(message(result), /Next, send|getAXState/);
  const tool = localToolDefinitions({}).find(tool => tool.name === 'open_file');
  assert.match(tool.description, /result includes the window/);
  assert.match(tool.description, /app handle/);
});

test('open_file refuses terminals by resolved ID, launchers, runnable files and bad paths before running open', async () => {
  const { calls, exec } = recorder();
  mkdirSync(join(dir, 'folder'));
  symlinkSync(file, join(dir, 'link.txt'));
  writeFileSync(join(dir, 'run.sh'), 'echo hi');
  writeFileSync(join(dir, 'tool'), 'echo hi', { mode: 0o755 });
  for (const [args, pattern] of [
    [{ app: 'Terminal', path: file }, /isn't driven by sleight/],
    [{ app: 'My Term', path: file }, /isn't driven by sleight/],
    ...backend === 'script' ? [[{ app: 'ChatGPT', path: file }, /isn't driven by sleight/]] : [],
    [{ app: 'Python Launcher', path: file }, /runs or installs/],
    [{ app: 'No Such App', path: file }, /no app named/],
    [{ app: '/System/Applications/Utilities/Terminal.app', path: file }, /not a path/],
    [{ app: 'Terminal.app', path: file }, /not a path/],
    [{ app: 'TextEdit', path: join(dir, 'run.sh') }, /scripts, apps or installers/],
    [{ app: 'TextEdit', path: join(dir, 'tool') }, /executable files/],
    [{ app: 'TextEdit', path: 'note.txt' }, /absolute path/],
    [{ app: 'TextEdit', path: join(dir, 'folder') }, /regular file/],
    [{ app: 'TextEdit', path: join(dir, 'link.txt') }, /regular file/],
    [{ app: 'TextEdit', path: join(dir, 'missing.txt') }, /No file/],
  ]) {
    const result = await openDocument(args, { exec, resolve });
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(message(result), pattern);
  }
  assert.deepEqual(calls, []);
});

test('open_file asks once per app and stops when the user declines', async () => {
  const asked = [];
  const result = await callLocalTool('open_file', { app: 'TextEdit', path: file }, async (parts, text) => { asked.push([parts, text]); return false; });
  assert.equal(result.isError, true);
  assert.match(message(result), /didn't allow opening files in TextEdit/);
  assert.deepEqual(asked[0][0], ['open_file', 'TextEdit']);
  assert.match(asked[0][1], /^Allow Claude to open files in TextEdit\? /);
  assert.ok(localToolDefinitions({}).some(tool => tool.name === 'open_file'));
  assert.ok(!localToolDefinitions({ SLEIGHT_OPEN_FILE: '0' }).some(tool => tool.name === 'open_file'));
});

});

// On 2026-12-24 a clipboard stop read "macOS couldn't open ...", although the file may well have been open.
describe('a failed open says who ended it', () => {
  const dir = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-open-words-')));
  after(() => removeTemp(dir));
  const path = join(dir, 'note.txt');
  writeFileSync(path, 'hello');
  const words = async (request, { ping = async () => ({}), fallback, ...options } = {}) => {
    const tools = createMacDriverTools({ driver: { ping, request }, resolve: async () => 'com.apple.TextEdit', fallback });
    const result = await tools.openDocument({ app: 'TextEdit', path }, options);
    assert.equal(result.isError, true);
    return result.content[0].text;
  };
  const fault = (message, fields) => async () => { throw Object.assign(new Error(message), fields); };
  const start = (text, line) => assert.ok(text.startsWith(line), text);

  const maybe = `sleight couldn't confirm that ${path} opened in TextEdit, so it may be open: `;
  for (const delivery of ['sent-unverified', 'unknown', undefined]) test('a clipboard stop leaves the file possibly open, delivery ' + delivery, async () => {
    const text = await words(fault('The clipboard changed.', { code: 'CLIPBOARD_CHANGED', clipboardChanged: true, ...delivery ? { delivery } : {} }));
    start(text, maybe + 'The clipboard changed.');
    assert.doesNotMatch(text, /macOS/);
  });
  // The helper answers these as an ordinary failed result, not as an error.
  for (const [name, reply, line] of [
    ['a timeout after the open went out', { error: 'Local tool timed out.', timedOut: true, delivery: 'unknown' }, maybe + 'Local tool timed out.'],
    ['a refusal without evidence', { error: 'The document did not open' }, maybe + 'The document did not open'],
    ['a refusal before the open', { error: 'The target process changed', delivery: 'not-sent' }, `sleight didn't open ${path} in TextEdit: The target process changed`],
    ['a refusal after a launch took the document', { error: 'The target process changed', delivery: 'not-sent', documentSent: true }, maybe + 'The target process changed'],
  ]) test('the helper says what happened: ' + name, async () => assert.equal(await words(async () => ({ ok: false, ...reply })), line));
  test('a stop before the open says that nothing was opened', async () => {
    const text = await words(async () => assert.fail('nothing may be sent'), { current: (calls => () => { if (++calls > 2) throw new Error('This call was stopped.'); })(0) });
    assert.equal(text, `sleight didn't open ${path} in TextEdit: This call was stopped.`);
  });
  // `open` itself: it ran and refused, or it was stopped with the outcome unknown.
  for (const [name, fields, line] of [['refused', { code: 1, killed: false, signal: null }, `macOS couldn't open ${path} in com.apple.TextEdit: Command failed: open`],
    ['ran out of time', { code: null, killed: true, signal: 'SIGTERM' }, `sleight couldn't confirm that ${path} opened in com.apple.TextEdit, so it may be open: Command failed: open`]])
    test('without a helper, open ' + name, async () => {
      const text = await words(async () => assert.fail('the helper is unavailable'), { ping: fault('no helper', { code: 'DRIVER_UNAVAILABLE' }),
        fallback: createMacDriverToolFallback({ exec: fault('Command failed: open', fields) }) });
      assert.equal(text, line);
    });
  test('the real helper says that it refused before the open', { skip: nativeToolsSkip }, async t => {
    const client = nativeToolsClient({ localTools: { apps: [] } }); t.after(() => client.close());
    const reply = await client.request('localTool', { args: ['open-file-window.js', { op: 'open', appId: 'com.apple.TextEdit', path, boundProcess: { pid: 42, processStart: '1.5' } }] });
    assert.deepEqual([reply.ok, reply.error, reply.delivery], [false, 'The target process changed', 'not-sent']);
  });
});
