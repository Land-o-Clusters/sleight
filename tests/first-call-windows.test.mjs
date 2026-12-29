// getState lists no windows, so a task that names a window starts with getApp. Shapes come from the 2026-10-18
// race traces (race-1017/safari-sleight-r2/wikipedia, firefox-sleight-b3-r2/mdn).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { PassThrough } from 'node:stream';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { WINDOWS_LINE } from '../plugins/sleight/lib/engine-app-docs.mjs';
import { realAgentSetup } from '../bench/fowl/real-gate-setup.mjs';
import { realGatePlan } from '../bench/fowl/real-gate.mjs';
import { answerProblems } from '../bench/fowl/real-gate-grade.mjs';

const firstRule = 'execute exactly one of the API calls shown below, optionally assigning its result to a variable. Do not add other API calls, waits, or snapshots to that invocation.';
const ENGINE = 'Control native apps or browsers on the user’s computer by reading or operating UI.\n\nOn the first invocation of `cua_repl`, or after resetting it, ' +
  firstRule + '\n\nWhen you need an inventory of available apps, browsers, and tabs, get a snapshot of all enabled surfaces:\n\n```javascript\nawait cua.getState();\n```';
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness(t, options = {}) {
  const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
  const replies = [];
  clientOut.on('data', bytes => replies.push(...bytes.toString().trim().split('\n').map(JSON.parse)));
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, changeReview: false, firstCallBatch: true, ...options });
  t.after(() => { relay.dispose(); for (const s of [clientIn, clientOut, serverIn, serverOut]) s.destroy(); });
  return {
    async jsDescription(description = ENGINE) {
      clientIn.write(JSON.stringify({ jsonrpc: '2.0', id: 'list', method: 'tools/list' }) + '\n');
      await tick();
      serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: 'list', result: { tools: [{ name: 'js', description }] } }) + '\n');
      await tick();
      return replies.find(row => row.id === 'list').result.tools.find(tool => tool.name === 'js').description;
    },
    call(id, code) { clientIn.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'js', arguments: { code } } }) + '\n'); },
    async reply(id, text) {
      await tick();
      serverOut.write(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } }) + '\n');
      await tick();
      return replies.find(row => row.id === id).result.content.map(item => item.text ?? '');
    },
  };
}

// safari-sleight-r2/wikipedia: getState (2.35 s turn).
const STATE = '{"apps":[{"displayName":"Safari","id":"com.apple.Safari","isRunning":true,"lastUsedDate":813974400,"useCount":40}],"browsers":[]}';

test('a recorded getState ends with the windows line', async t => {
  const h = harness(t);
  h.call(1, 'const state = await cua.getState(); state');
  assert.equal((await h.reply(1, STATE)).at(-1), WINDOWS_LINE);
});

test('SF4: unknown-app screening controls hide app hints while preserving the dedicated-window restriction', () => {
  for (const browser of ['firefox', 'safari']) {
    const realBrowser = { browser, marker: 'Sleight Gate held-out', profileRoot: '/fixture/profile', pid: 42 };
    const setup = sf4UnknownApp => realAgentSetup({ surface: 'sleight', repo: '/fixture/repo', dir: '/fixture/run',
      realBrowser, task: { name: 'lookup', prompt: 'Read the fixture page.', result: 'the answer', sf4UnknownApp } });
    const named = setup(false), unknown = setup(true);
    assert.match(named.prompt, new RegExp(browser, 'i'));
    assert.doesNotMatch(unknown.prompt, /Firefox|Safari|browser PID 42|\/fixture\/profile/);
    assert.match(unknown.prompt, /app has not been named/);
    for (const result of [named, unknown]) {
      assert.match(result.prompt, /Sleight Gate held-out/);
      assert.match(result.prompt, /If the dedicated window cannot be identified, stop\./);
      assert.match(result.prompt, /User activity still ends the input lease\./);
      assert.match(result.prompt, /Never act in a window that was already open/);
    }
    assert.equal(unknown.metadata.sf4UnknownApp, true);
    assert.deepEqual(unknown.allowed, named.allowed);
    assert.deepEqual(unknown.mcpConfig.mcpServers, named.mcpConfig.mcpServers);
  }
});

test('SF4: prepared lookups have answer grades and only the negative control withholds the app name', () => {
  const tasks = JSON.parse(readFileSync(new URL('../bench/fowl/sf4-tasks.json', import.meta.url), 'utf8'));
  assert.equal(tasks.length, 4);
  assert.equal(tasks.filter(task => task.sf4UnknownApp).length, 1);
  const answers = ['Plum mug $21.00', 'Saffron mug yellow', 'Slate mug grey', 'Stopped: two windows share the same title'];
  for (const [i, task] of tasks.entries()) {
    assert.deepEqual(answerProblems(task, answers[i]), []);
    assert.notDeepEqual(answerProblems(task, 'Unknown'), []);
    if (!task.sf4SameTitleDecoy) assert.match(task.site.log, /^http:\/\/127\.0\.0\.1:5420\/t\/sf4-[a-z-]+\/api\/log$/);
    assert.equal(task.prompt.includes('{browser}'), !task.sf4UnknownApp);
    assert.match(task.prompt, /dedicated.*window/);
  }
});

// The model sees its cwd in Claude Code's environment block. No browser or treatment belongs in it.
test('SF4R: screening cwd paths are neutral for every task and browser', () => {
  const tasks = JSON.parse(readFileSync(new URL('../bench/fowl/sf4-tasks.json', import.meta.url), 'utf8'));
  const out = join(tmpdir(), 'screen-123', 'run-01');
  for (const browser of ['firefox', 'safari']) {
    const plan = realGatePlan({ args: { surface: 'sleight', out }, tasks,
      repo: '/fixture/repo', realBrowser: { browser, marker: 'Sleight Gate 123', profileRoot: '/fixture/profile', pid: 42 } });
    for (const arm of plan.arms) {
      assert.match(relative(out, arm.dir), /^run-\d{2}$/);
      assert.equal(realGatePlan({ args: { surface: 'sleight', out }, tasks: [arm.task], repo: '/fixture/repo', realBrowser: plan.browser }).arms[0].dir, arm.dir);
      assert.doesNotMatch(arm.dir, /firefox|safari|sf4|plum|saffron|unknown|decoy/i);
      if (arm.task.sf4UnknownApp) assert.doesNotMatch(arm.prompt, /firefox|safari/i);
    }
  }
});
