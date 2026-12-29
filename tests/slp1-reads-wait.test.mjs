// slp1: Haiku wrote sleeps only on Glide (4.3, 5.5, 1.0 and 2.0 s in paired rounds int2pair to int5pair, none on the
// engine). In 8 of the 9 js calls that followed a one-row "sent, unverified" line it wrote a sleep (7) or a native
// waitFor (1). The line now says reads after input wait for the app, and the first-call text says not to sleep, within
// the same 554 bytes. Text only: nothing here checks or refuses anything (LAWS D157).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatActionLedger } from '../plugins/sleight/lib/repl/action-ledger.mjs';
import { MAC_REPL_DOCS } from '../plugins/sleight/lib/repl/docs.mjs';
import { MAC_FIRST_GUIDE } from '../plugins/sleight/lib/repl/client.mjs';
import { OWN_CONFIRMATION_POLICY } from '../plugins/sleight/lib/runtime-select.mjs';

// Literal, so the base fails here rather than on an import.
const READS_WAIT = "Reads after it wait for the app; don't sleep.";
const row = (method, args, disposition, extra = {}) => ({ method, args, disposition, requests: 1, ...extra });

test('a one-row unverified line says reads after it wait for the app', () => {
  assert.equal(formatActionLedger([row('pressKey', ['super+s'], 'sent-unverified')]),
    'pressKey("super+s") sent, unverified. ' + READS_WAIT);
  assert.equal(formatActionLedger([row('setValue', [2, 'alpha delta gamma\n'], 'sent-unverified')]),
    'setValue(2) sent, unverified. ' + READS_WAIT);
  assert.equal(formatActionLedger([row('click', [5], 'sent-unverified')]), 'click 5 sent, unverified. ' + READS_WAIT);
});

test('verified and multi-row ledgers keep their wording', () => {
  assert.equal(formatActionLedger([row('click', [5], 'sent-verified')]), 'click 5 sent, verified');
  const two = formatActionLedger([row('click', [5], 'sent-unverified'), row('pressKey', ['Return'], 'sent-unverified')],
    { requests: 2 });
  assert.match(two, /^sleight: action ledger\n/);
  assert.doesNotMatch(two, /don't sleep/);
});

test('the first-call text says not to sleep and stays within its bytes', () => {
  assert.match(MAC_REPL_DOCS, /^Wait with await app\.waitFor\(\{ url \}\) or app\.waitFor\(\{ text \}\)\. No sleeps\.$/m);
  assert.equal(Buffer.byteLength(MAC_REPL_DOCS), 574);
  const first = Buffer.byteLength([OWN_CONFIRMATION_POLICY, MAC_REPL_DOCS, MAC_FIRST_GUIDE].join('\n'));
  assert.ok(first <= 1799, String(first));
});
