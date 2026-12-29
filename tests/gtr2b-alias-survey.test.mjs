import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { nativeReadReceipt } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { aliasFixture, binding, locate, rowNumber, mutatedSource, tableFixture } from './gtr2b-alias-fixture.mjs';

test('GRR1 survey focus, reuse, menus and scroll through the native client',
  { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
    const { withClient, changeAliasParent } = await aliasFixture(t);
    function keepRepeats(data, aliases) {
      const [table] = locate(data.trees['7'], n => n.AXRole === 'AXTable');
      if (!aliases) {
        for (const node of table.children.filter(n => n.AXRole === 'AXColumn')) node.children = [];
      }
    }
    async function surveyOperation(method, { aliases, variant, flag = false, changeParent = false } = {}) {
      return withClient('firefox-survey', undefined, async (client, data) => {
        const read = await client.request('getAXState', binding);
        assert.equal(read.truncated, false);
        assert.equal(nativeReadReceipt(read.receipt).aliasCount ?? 0, aliases ? 30 : 0);
        const claim = await client.request('fixtureGBF1');
        if (!method) return claim;
        if (changeParent) await changeAliasParent(client, data);
        const { token } = await client.request('personState', binding);
        const args = method === 'setValue' ? [rowNumber(read, /^\d+ text field.*Reference code/), 'reviewed'] : ['cmd+t'];
        const [reply, error] = await client.request(method, {
          ...binding, readId: read.readId, personToken: token, args,
        }, { beforeInput() {} }).then(result => [result], error => [undefined, error]);
        const { writes } = await client.request('fixtureGBF1');
        const { events } = await client.request('fixtureState');
        return { code: error?.code, reason: error?.reason, reply, writes, keyDowns: events.filter(e => e.type === 'keyDown').length };
      }, { mutant: variant, change(data) {
        keepRepeats(data, aliases);
        const [field, path] = locate(data.trees['7'], node => node.AXRole === 'AXTextField' && node.AXTitle === 'Reference code');
        // The transcript has a settable Reference code with no rendered
        // value. The inert AX value provider returns an empty string.
        field.AXValue = '';
        if (flag) {
          // GBF1 case 5's flag-only reply over the recorded survey field.
          // Keep app, window and web focus relations unset before belief.
          field.AXFocused = true;
          data.control.flagOnly = path;
          delete data.control.before;
        }
      } });
    }
    // D157 (strip1a 8262056b6) removed the flag-only recipient claim, the key-parent recheck, setValue's read-back
    // and the scroll pointer receipt. The sends, the single write and the single wheel post stay asserted.
    await t.test('GBF1 Command+T sends on whole and alias-only reads', async () => {
      for (const aliases of [false, true]) {
        const sent = await surveyOperation('pressKey', { aliases, flag: true });
        assert.equal(sent.code, undefined, JSON.stringify(sent));
        assert.equal(sent.keyDowns, 1);
      }
    });
    await t.test('GBF1 setValue writes once on whole and alias-only survey reads', async () => {
      const oracle = out => {
        assert.equal(out.code, undefined, 'setValue reaches the retained field');
        assert.equal(out.writes, 1);
        assert.equal(out.reply.delivery, 'sent-unverified');
      };
      for (const aliases of [false, true]) oracle(await surveyOperation('setValue', { aliases }), aliases);
    });
    await t.test('T4 excludes a whole aliased read from reuse', async t => {
      async function readTwice(aliases, mutant) {
        return withClient('firefox-survey', undefined, async client => {
          const first = await client.request('getAXState', { ...binding, reuseIfUnchanged: 0 });
          assert.equal(first.truncated, false);
          assert.equal(nativeReadReceipt(first.receipt).aliasCount ?? 0, aliases ? 1 : 0);
          const seeded = (await client.request('fixtureAliasMap')).reuse;
          const second = await client.request('getAXState', { ...binding, reuseIfUnchanged: first.readId });
          assert.equal(second.truncated, false);
          assert.equal(second.readId === first.readId, second.reused);
          return { seeded, reused: second.reused };
        }, { mutant, change(data) {
          data.control.reuseProjection = true;
          // One recorded table edge keeps the reuse proof inside its IPC slice.
          const root = data.trees['7'];
          const [table] = locate(root, n => n.AXRole === 'AXTable');
          const row = table.children.find(n => n.AXRole === 'AXRow');
          const column = table.children.find(n => n.AXRole === 'AXColumn');
          const [alias] = column.children;
          root.children = [table];
          table.children = [row, column];
          row.children = [row.children[0]];
          column.children = aliases ? [{ ...alias, fixturePath: '7/0/0/0', fixtureParentPath: '7/0/0' }] : [];
          data.control.before = undefined;
        } });
      }
      function verifyExcluded(result) {
        assert.equal(result.seeded, false, 'aliased read keeps no reuse proof');
        assert.equal(result.reused, false);
      }
      assert.deepEqual(await readTwice(false), { seeded: true, reused: true });
      verifyExcluded(await readTwice(true));
      await t.test('kills the missing reuse exclusion', async () => {
        const result = await readTwice(true, 'seed-alias-reuse');
        assert.throws(() => verifyExcluded(result), /aliased read keeps no reuse proof/);
        assert.deepEqual(result, { seeded: true, reused: true });
      });
    });
    await t.test('T4 excludes a whole aliased read from the open menu cache', async t => {
      const text = await readFile(new URL('./fixtures/gmd1b-textedit-open.txt', import.meta.url), 'utf8');
      const { menu } = recordedFixture(text);
      async function readOpenMenu(aliases, mutant) {
        return withClient('firefox-survey', undefined, async client => {
          const read = await client.request('getAXState', binding);
          assert.equal(read.truncated, false);
          assert.equal(nativeReadReceipt(read.receipt).aliasCount ?? 0, aliases ? 30 : 0);
          assert.match(read.text, /menu bar item \(selected, collapsed\) Format/);
          assert.match(read.text, /menu \(expanded\).*_NS:950/);
          assert.match(read.text, /menu item.*Make Rich Text/);
          return (await client.request('fixtureAliasMap')).menuCache;
        }, { mutant, change(data) {
          keepRepeats(data, aliases);
          data.menu = menu;
        } });
      }
      function verifyExcluded(cached) {
        assert.equal(cached, false, 'aliased read keeps no menu cache');
      }
      assert.equal(await readOpenMenu(false), true);
      verifyExcluded(await readOpenMenu(true));
      await t.test('kills the missing menu cache exclusion', async () => {
        const cached = await readOpenMenu(true, 'cache-alias-menu');
        assert.throws(() => verifyExcluded(cached), /aliased read keeps no menu cache/);
        assert.equal(cached, true);
      });
    });
    await t.test('GSC1 scrolls an alias-only page', async () => {
      async function scroll() {
        return withClient('firefox-survey', undefined, async (client, data) => {
          const safety = createMacSafety({ driver: client, readReuse: false,
            inputRegistrar: await prepareMacInputRegistrar(client, (await client.ping()).build),
            lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} },
            approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
            ancestry: () => [{ pid: 90, path: '/fixture/host' }],
            permissions: { app() {}, page() {}, sitesLimited: () => false } });
          safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
          try {
            const read = await safety.request('getApp', { selector: 'Firefox' });
            assert.equal(read.truncated, false);
            assert.equal(nativeReadReceipt(read.receipt).aliasCount, 30);
            const number = rowNumber(read, /^\d+ scroll area/);
            const params = { ...binding, readId: read.readId, args: [number, 'down', 1] };
            const [result, error] = await safety.request('scroll', params).then(value => [value], fault => [undefined, fault]);
            return { result, code: error?.code, next: error?.next,
              posts: (await client.request('fixtureState')).pointerPosts };
          } finally { await safety.close(); }
        }, { change(data) {
          const [, web] = locate(data.trees['7'], node => node.AXRole === 'AXWebArea');
          data.control.hit = web;
        } });
      }
      const permits = out => {
        assert.equal(out.code, undefined, 'alias-only scroll is authorized');
        assert.equal(out.posts, 1, 'one native wheel');
      };
      permits(await scroll());
    });
  });
