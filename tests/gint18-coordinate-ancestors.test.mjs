import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CORE_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { fault, semantic, refuse, gdsHarness } from './helpers/gds1-native.mjs';

// The leaf retains GTE1's recorded TextEdit description error. Faulting the
// group or scroll ancestor is an adversarial perturbation, not a live finding.
test('GINT18 a: coordinate drag refuses unavailable descriptions on non-text ancestors',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const { root, run, compile } = await gdsHarness(t);
    const config = role => semantic({}, { coordinate: true, method: 'drag', args: [[10, 10], [90, 90]],
      actionParent: { AXRole: role, AXDescription: fault(-25200) } });
    const oracle = row => {
      refuse(row);
      assert.equal(row.coordinateAccepted, undefined);
    };
    for (const role of ['AXScrollArea', 'AXGroup']) {
      await t.test(role + ' direct guard', () => oracle(run(config(role))));
      await t.test(role + ' through the real native client', async () => {
        const path = join(root, role + '.json');
        await writeFile(path, JSON.stringify({ ...config(role), mode: 'rpc', coreMethods: DRIVER_CORE_METHODS }));
        const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState', 'fixtureCoordinateCheck'],
          prepare: async () => ({ status: 'ready', spawn: ({ nonce }) => spawn(join(root, 'production'), [path],
            { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] }) }) });
        try {
          const identity = { windowId: '7', processStart: 'start' };
          const tree = await client.request('getAXState', identity);
          await assert.rejects(client.request('fixtureCoordinateCheck', {
            ...identity, readId: tree.readId, args: [[10, 10], [90, 90]],
          }), { code: 'AX_UNAVAILABLE', delivery: 'not-sent' });
        } finally { await client.close(); }
      });
    }
    const broadened = await compile('gint18-role-mutant', source => {
      const before = 'role as? String == "AXTextArea" && code == -25200';
      assert.equal(source.split(before).length, 2);
      return source.replace(before, 'code == -25200');
    });
    for (const role of ['AXScrollArea', 'AXGroup']) await t.test(role + ' role-free mutant fails the refusal oracle', () => {
      const row = broadened(config(role));
      assert.equal(row.ok, true); assert.equal(row.coordinateAccepted, true);
      assert.deepEqual(row.sends, [], 'only admission runs, without pointer posts');
      assert.throws(() => oracle(row), assert.AssertionError);
      t.diagnostic('role-free mutant=' + role + ' oracle=FAIL production=PASS');
    });
  });
