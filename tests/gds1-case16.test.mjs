import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CORE_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { fault, field, semantic, refuse, gdsHarness, setSemanticDescription } from './helpers/gds1-native.mjs';

// The owner's NO changes this expectation and reverses 7e83faf1's one-line
// DriverSemantic opt-in in the same commit. Case 1 and case 16 share that path.
const ACCEPT_CASE_16 = true;
const allowed = (row, enabled) => {
  if (!enabled) return refuse(row);
  assert.equal(row.ok, true, JSON.stringify(row)); assert.equal(row.sends.length, 1); assert.equal(row.pauses, 0);
};

test('GINT17 d: case 16 semantic policy, TextEdit case 1 and both owner choices',
  { skip: process.platform !== 'darwin', timeout: 1200000 }, async t => {
    const { root, run, compile } = await gdsHarness(t);
    const strict = await compile('strict', source => setSemanticDescription(source, false));
    const accepted = ACCEPT_CASE_16 ? run : await compile('accepted', source => setSemanticDescription(source, true));
    for (const [label, attempt, enabled] of [['production', run, ACCEPT_CASE_16], ['strict counterfactual', strict, false], ['accepted counterfactual', accepted, true]]) {
      await t.test(label + ': cases 1 and 16 share the same unavailable description', () => {
        for (const [method, args] of [['setValue', [2, 'new']], ['selectText', [2, 'old']]]) allowed(attempt(semantic({}, { method, args })), enabled);
      });
      // D157 (strip2 F5): password, PIN, passcode and secret names are not a secure signal. A secure role or subrole is.
      await t.test(label + ': cases 4-5 write named fields and refuse a secure subrole when the description is optional', () => {
        for (const extra of [{ AXPlaceholderValue: 'Enter your secret' }, { AXTitle: 'Password' }, { AXHelp: 'PIN' }, { AXIdentifier: 'passcode' }]) {
          allowed(attempt(semantic({}, { actionField: extra })), enabled);
          allowed(attempt(semantic({ AXDescription: '' }, { actionField: extra })), true);
        }
        const secure = { AXSubrole: 'AXSecureTextField' };
        refuse(attempt(semantic({}, { actionField: secure })), enabled ? 'SECURE_FIELD' : 'AX_UNAVAILABLE');
        // A readable description reaches the guard under either policy.
        refuse(attempt(semantic({ AXDescription: '' }, { actionField: secure })), 'SECURE_FIELD');
        refuse(attempt(semantic({ AXRole: 'AXSecureTextField' })), 'SECURE_FIELD');
      });
      // D157 (strip1a) deleted the label, role and other-slot identity rereads (cases 9 to 11) and their mutants.
      await t.test(label + ': case 8 keeps ancestor checks', () => {
        // D157 (strip2 F5): an ancestor's Password title is a name, not a secure marker.
        allowed(attempt(semantic({}, { actionParent: { AXTitle: 'Password' } })), enabled);
        allowed(attempt(semantic({ AXDescription: '' }, { actionParent: { AXTitle: 'Password' } })), true);
        for (const AXRole of ['AXGroup', 'AXScrollArea']) refuse(attempt(semantic({}, { actionParent: { AXRole, AXDescription: fault(-25200) } })));
      });
    }
    await t.test('real client and native JSON protocol enforce production and both semantic policies', async () => {
      for (const [binaryName, enabled] of [['production', ACCEPT_CASE_16], ['strict', false], [ACCEPT_CASE_16 ? 'production' : 'accepted', true]]) for (const secure of [false, true]) {
        const path = join(root, `rpc-${binaryName}-${enabled}-${secure}.json`);
        // D157 (strip2 F5): a secure role, not a passcode name, makes the field secure.
        await writeFile(path, JSON.stringify({ ...semantic(secure ? { AXRole: 'AXSecureTextField' } : {}), mode: 'rpc', coreMethods: DRIVER_CORE_METHODS }));
        const client = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', spawn: ({ nonce }) =>
          spawn(join(root, binaryName), [path], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] }) }) });
        try {
          const identity = { windowId: '7', processStart: 'start' };
          const tree = await client.request('getAXState', identity), bound = { ...identity, readId: tree.readId };
          if (secure || !enabled) {
            for (const [method, args] of [['setValue', [2, 'new']], ['selectText', [2, 'old']]])
              await assert.rejects(client[method](bound, args, { read: 'none' }), { code: secure ? 'SECURE_FIELD' : 'AX_UNAVAILABLE', delivery: 'not-sent' });
          } else {
            // D157 (strip1a): setValue sends once with no readback.
            assert.equal((await client.setValue(bound, [2, 'new'], { read: 'none' })).delivery, 'sent-unverified');
            assert.match((await client.selectText(bound, [2, 'new'], { read: 'none' })).delivery, /^sent-/);
          }
        } finally { await client.close(); }
      }
    });
    await t.test('opposite-policy mutant fails the production case 16 oracle', async () => {
      const broken = await compile('opposite-policy', source => setSemanticDescription(source, !ACCEPT_CASE_16));
      for (const method of ['setValue', 'selectText']) {
        const config = semantic({}, { method, args: [2, method === 'setValue' ? 'new' : 'old'] });
        allowed(run(config), ACCEPT_CASE_16);
        assert.throws(() => allowed(broken(config), ACCEPT_CASE_16), assert.AssertionError);
      }
      t.diagnostic('opposite semantic policy mutant: both original case-16 oracles FAIL, production PASS');
    });
  });
