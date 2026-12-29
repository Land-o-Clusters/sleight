import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { decisions, worker, runtimeFixture } from './fixtures/operation-runtime.mjs';
import { MAC_GLIDE_DOCS, MAC_REPL_DOCS } from '../plugins/sleight/lib/repl/docs.mjs';
import { MAC_FIRST_GUIDE } from '../plugins/sleight/lib/repl/client.mjs';
import { surfaceAt } from '../scripts/pf3-surface-study.mjs';
import { openFileAcquisition } from '../plugins/sleight/lib/open-file-acquisition.mjs';
import { createOwnRuntime, ownRuntimeLedgerNotices, OWN_CONFIRMATION_POLICY } from '../plugins/sleight/lib/runtime-select.mjs';
import { macPartialTextReadNotice } from '../plugins/sleight/lib/mac-driver/text-receiver.mjs';
import { boundAXRecoveryRead } from '../plugins/sleight/lib/repl/cua.mjs';
const baseline = JSON.parse(readFileSync(new URL('./fixtures/prompt-default.json', import.meta.url), 'utf8'));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = result => result.content.map(item => item.text).join('\n');

test('Glide delivers the Window 2 reference within both first-call budgets', t => {
  const reference = readFileSync(new URL('../plugins/sleight/lib/repl/docs-mac.md', import.meta.url), 'utf8');
  assert.equal(MAC_GLIDE_DOCS, reference);
  assert.equal(hash(MAC_GLIDE_DOCS), baseline.personInputMacDocs);
  assert.equal(Buffer.byteLength(MAC_GLIDE_DOCS), 1482);
  const open = MAC_REPL_DOCS.match(/(let app = await cua\.openFile\([^)]+\))/)[1];
  const plan = openFileAcquisition(open);
  assert.ok(plan && !plan.fix);
  assert.match(MAC_REPL_DOCS, /with literals\. Read before editing/);
  assert.match(MAC_REPL_DOCS, /const s = await app\.getAXState\(\{emit:false\}\) .*string.*Last expression prints/);
  assert.equal(Buffer.byteLength(MAC_REPL_DOCS), 574);
  assert.ok(MAC_REPL_DOCS.split('\n').includes('After open_file, batch requested work.'));
  assert.match(MAC_REPL_DOCS, /^await app\.run\(\[\{click:\{label:.*expect:.*stopOn:/m);
  assert.match(MAC_REPL_DOCS, /await app\.waitFor\(\{ url \}\).*app\.waitFor\(\{ text \}\)/);
  const first = Buffer.byteLength([OWN_CONFIRMATION_POLICY, MAC_REPL_DOCS, MAC_FIRST_GUIDE].join('\n'));
  const request = surfaceAt('working').firstContentWithAddedTool.bytes;
  assert.ok(first < 1800, String(first));
  assert.ok(request <= 11736, String(request));
  t.diagnostic(`W2 reference ${Buffer.byteLength(MAC_REPL_DOCS)}, first call ${first}, first browser request ${request}`);
});

test('W2 read advice keeps the window and all four incomplete text reasons', () => {
  const ledger = ownRuntimeLedgerNotices();
  assert.equal(hash(ledger), baseline.ownRuntimeLedgerNotices);
  assert.match(ledger.join('\n'), /choice from app\.getAXState\(\)/);
  for (const reason of ['AX_READ_NOT_DELIVERED', 'AX_READ_STALE', 'AX_READ_TRUNCATED', 'AX_READ_HEADER']) {
    const notice = macPartialTextReadNotice(reason);
    assert.ok(notice.includes(reason));
    assert.match(notice, /complete AX read of the same window.*read-only call.*app\.getAXState\(\)/);
  }
  assert.equal(macPartialTextReadNotice('unknown'), undefined);
  assert.equal(boundAXRecoveryRead('101'), 'var recoveryApp = await cua.getApp({windowId: "101"}, {launch: false, emit: false}); await recoveryApp.getAXState();');
});

test('W2 worker reports each sent row and accepts a separate explicit read', worker, async t => {
  const tree = ['Window: "Shop", App: Safari.', '0 standard window Shop',
    '\t1 web area Description: Shop, URL: https://example.test/start',
    '\t\t2 checkbox Details, Value: 0', '\t\t3 checkbox Updates, Value: 0'].join('\n');
  const f = await runtimeFixture(t, { tree, result: () => ({ delivery: 'sent-unverified', requiresRead: true }) });
  assert.ok(f.acquired.content.some(item => item.text === MAC_REPL_DOCS));
  const reply = text(await f.js('await app.fillBatch([[2], [3]])'));
  assert.match(reply, /fillBatch -> 2=sent, 3=sent/);
  assert.doesNotMatch(reply, /disableDiffing/);
  const read = boundAXRecoveryRead('101');
  const result = await f.js(read);
  assert.equal(result.isError, false, text(result));
  assert.ok(decisions(result).some(answer => answer.choices.some(choice => choice.n === 3)) ||
    text(result).includes('3 checkbox Updates'), text(result));
  const full = await f.js('await recoveryApp.getAXState({disableDiffing: true});');
  assert.ok(full.content.some(item => item.text === tree), text(full));
  assert.deepEqual(f.posts, [['click', 2], ['click', 3]]);
});
