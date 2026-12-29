import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { realGatePlan, runGateAgent } from '../bench/fowl/real-gate.mjs';
import { H2H_BROWSER_ARMS } from '../bench/fowl/support.mjs';

for (const surface of H2H_BROWSER_ARMS) test(surface + ' uses the six real gate fixtures with their own window and clocks', async t => {
  let now = 100;
  t.mock.method(Date, 'now', () => ++now);
  for (const [browser, tasks] of [['firefox', ['survey-p10', 'handoff', 'mdn', 'smoke-red']], ['safari', ['shipping-link', 'smoke-red']]]) {
    for (const only of tasks) {
      const file = ['survey-p10', 'smoke-red'].includes(only) ? 'browser-open-heldout' : 'fowlbrowser';
      const fixtures = JSON.parse(readFileSync(new URL('../bench/world/tasks/' + file + '.json', import.meta.url)));
      const out = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-h2h-gate-')));
      const args = { out, only, surface, 'real-browser': browser, model: 'claude-haiku-5-5', effort: 'high', auth: 'api' };
      const realBrowser = { browser, profileRoot: '/fixture', pid: 42, windowId: 52, marker: 'Sleight Gate Test' };
      const [arm] = realGatePlan({ args, tasks: fixtures, realBrowser }).arms;
      assert.equal(arm.task.name, only);
      assert.ok(arm.prompt.includes(realBrowser.marker) && arm.prompt.includes('RESULT:'));
      assert.ok(!arm.prompt.includes('{browser}'));
      let prepared;
      const receipt = await runGateAgent(arm, { prepareH2H: async (app, pid) => {
        assert.equal(pid, 42);
        assert.equal(app.toLowerCase(), browser);
        await Promise.resolve();
        prepared = Date.now();
      }, runH2H: async (name, prompt, { events, pid, windowId, title }) => {
        assert.ok(prepared);
        assert.deepEqual({ pid, windowId, title }, { pid: 42, windowId: 52, title: realBrowser.marker });
        assert.equal(prompt, realGatePlan({ args: { ...args, surface: 'h2h-sleight' }, tasks: fixtures, realBrowser }).arms[0].prompt);
        assert.equal(name, surface.slice(4));
        assert.equal(prompt, arm.prompt);
        writeFileSync(events, JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', status: 'completed' } }));
        return { code: 0, out: { result: 'RESULT: fixture' }, h2h: { name, usd: 0.01 }, groupClean: true, agentSeconds: 9 };
      } });
      if (prepared) assert.ok(receipt.started > prepared);
      assert.equal(receipt.evidence.successfulCalls, 1);
      assert.equal(receipt.h2h.usd, 0.01);
      assert.ok(receipt.finished >= receipt.started && receipt.secondsTiming.startupIncluded);
      assert.throws(() => realGatePlan({ args: { ...args, auth: 'login' }, tasks: fixtures, realBrowser }), /H2H_API_ONLY/);
    }
  }
});
