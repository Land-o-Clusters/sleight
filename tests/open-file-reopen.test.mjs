import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { callLocalTool, prepareOpenFile, reopenDocument } from '../plugins/sleight/lib/launch.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { removeTemp } from '../scripts/temp-leftovers.mjs';

const app = 'TextEdit', appId = 'com.apple.TextEdit';

// Window header, standard-window role and URL placement come from the recorded
// gfx3-live/native-haiku-textedit-two-windows-G-r1 TextEdit trace-18127.jsonl.
// Only the temporary directory and the Source/Target file names are substituted.
const shows = path => `Window: "${path.split('/').at(-1)}", App: ${app}.\n` +
  `0 standard window ${path.split('/').at(-1)}, URL: ${pathToFileURL(path).href}`;

for (const target of [undefined, { appId: 'org.example.other', app: 'Other Editor' }]) {
  for (const mode of ['other-window', 'already-shown', 'changed-file']) {
    test(`real launcher and relay reopen a present document: ${mode}, target=${target?.appId ?? 'none'}`, { timeout: 5000 }, async t => {
      const root = mkdtempSync(join(tmpdir(), 'sleight-open-reopen-'));
      t.after(() => removeTemp(root));
      const path = join(root, 'Source.txt'), other = join(root, 'Target.txt');
      writeFileSync(path, 'source');
      utimesSync(path, 10, 10);
      const openedFiles = new Map([[JSON.stringify([appId, path]), mode === 'changed-file' ? 5000 : 20000]]);
      const events = [], traces = [], reads = [], received = [];
      let shown = mode === 'already-shown' ? path : other;
      const exec = async (file, argv) => {
        events.push('open');
        assert.equal(file, '/usr/bin/open');
        assert.deepEqual(argv, ['-g', '-b', appId, path]);
        shown = path;
      };
      const [clientIn, clientOut, serverIn, serverOut] = Array.from({ length: 4 }, () => new PassThrough());
      clientOut.on('data', bytes => received.push(...bytes.toString().trim().split('\n').map(JSON.parse)));
      serverIn.on('data', bytes => {
        for (const msg of bytes.toString().trim().split('\n').map(JSON.parse)) {
          assert.equal(msg.method, 'tools/call');
          assert.equal(msg.params.name, 'js');
          events.push('read');
          reads.push(msg.id);
          serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id,
            result: { content: [{ type: 'text', text: shows(shown) }] } }) + '\n');
        }
      });
      const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, openFast: true, changeReview: false,
        ask: async () => 'accept', trace: (kind, data) => traces.push({ kind, ...data }),
        inputLease: { acquire: () => 'lease', renew() {}, release() {}, close() {} },
        localTools: { tools: [{ name: 'open_file', inputSchema: { type: 'object' } }],
          target: async () => target,
          prepareOpen: (args, approve) => ({
            ...prepareOpenFile(args, approve, { resolve: async () => appId, openedFiles }),
            hasDocument: async (id, file) => {
              events.push('probe');
              assert.equal(id, appId);
              assert.equal(file, path);
              return true;
            }, exec,
          }),
          call: callLocalTool,
          reopen: (id, file) => reopenDocument(id, file, { exec, openedFiles }),
        },
      });
      t.after(async () => { await relay.close(); for (const stream of [clientIn, clientOut, serverIn, serverOut]) stream.destroy(); });
      const reply = new Promise(resolve => clientOut.on('data', bytes => {
        for (const msg of bytes.toString().trim().split('\n').map(JSON.parse)) if (msg.id === 1) resolve(msg.result);
      }));
      clientIn.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'open_file', arguments: { app, path } } }) + '\n');
      const result = await reply;
      assert.deepEqual(events, mode === 'other-window' ? ['probe', 'read', 'open', 'read'] :
        mode === 'changed-file' ? ['probe', 'open', 'read'] : ['probe', 'read']);
      assert.equal(new Set(reads).size, mode === 'other-window' ? 2 : 1);
      const reopens = traces.filter(row => row.kind === 'open-reopen');
      assert.equal(reopens.length, mode === 'other-window' ? 1 : 0);
      if (reopens.length) assert.equal(reopens[0].ok, true);
      assert.notEqual(result.isError, true);
      const text = result.content.map(item => item.text ?? '').join('\n');
      assert.match(text, /Opened .*Source\.txt in TextEdit in the background/);
      assert.ok(text.includes(shows(path)));
      assert.match(text, /Window handle:.*already acquired/);
      assert.doesNotMatch(text, /can't confirm|Target\.txt/);
      assert.equal(received.filter(msg => msg.id === 1).length, 1);
    });
  }
}
