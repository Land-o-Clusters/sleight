import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture } from '../bench/real-fixture.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

test('the fixture prepares its Word notice host before quit can start the ten-second window', async t => {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'glh3-word-quit-')));
  const ctx = { dir, ownerAway: true, fixtureOwnerAwayFile: join(dir, 'owner-away') };
  const identity = { pid: 42, bundle: 'com.microsoft.Word', processStartedAtMs: Date.parse('2026-11-19T08:07:00Z') };
  const forcedAtMs = Date.parse('2026-11-19T08:07:51Z'); // gint23-e5 word-brief, recorded in glh2.prompt
  const host = join(dir, 'notice-host');
  const requested = [];
  const done = { groupClean: true, exit: { code: 0 } };

  const lease = await openFixture(ctx, { app: 'Microsoft Word', bundle: identity.bundle, mode: 'document', target: join(dir, 'Word.docx') }, {
    launch: async begin => begin(true),
    exited: async () => true,
    async wordNoticeHost(source) {
      assert.ok(source.endsWith('/bench/live-jobs/host.swift'));
      await new Promise(resolve => setImmediate(resolve));
      requested.push('host ready');
      return host;
    },
    async run(command, args, options) {
      if (args[0] === '--request' || args.at(-1) === '--request') {
        let input = '';
        for await (const chunk of options.input) input += chunk;
        requested.push(command);
        assert.deepEqual(JSON.parse(input), { ...identity, ownerAwayFile: ctx.fixtureOwnerAwayFile, operation: 'word-notice', forcedAtMs });
        return { ...done, stdout: '{"wordForceQuitNoticeClosed":true}' };
      }
      const request = JSON.parse(args.at(-1));
      if (request.mode === 'quit') {
        requested.push('force');
        options.onStdout(JSON.stringify({ stage: 'quit', quitWait: { wordForceQuitAtMs: forcedAtMs } }) + '\n');
        return done;
      }
      options.onStdout(JSON.stringify({ stage: 'identified', running: false, setupCase: 'cold-launch', ...identity }) + '\n');
      options.onStdout('{"stage":"armed"}\n');
      await new Promise(resolve => setImmediate(resolve));
      options.onStdout('{"stage":"ready"}\n');
      await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
      return done;
    },
  });

  await lease.quit();
  assert.deepEqual(requested, ['host ready', 'force', host]);
  assert.equal(lease.diagnostics.wordForceQuitNoticeClosed, true);
});
