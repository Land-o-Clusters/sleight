import test from 'node:test';
import assert from 'node:assert/strict';
import { cardText } from '../plugins/sleight/lib/card-text.mjs';
import { approvalCardText } from '../plugins/sleight/lib/launch.mjs';
import { launchApprovalQuestion } from '../plugins/sleight/lib/mac-driver/launch-approval.mjs';

for (const [name, codes] of [
  ['DEL', [0x7f]],
  ['C1', Array.from({ length: 32 }, (_, i) => 0x80 + i)],
  ['direction marks', [0x200e, 0x200f]],
  ['invisible controls', [0x061c, 0xfeff, 0x200b, 0x200d, 0x2060]],
]) test(`SA2K card text escapes ${name} before capping and indenting`, () => {
  const input = codes.map(code => String.fromCharCode(code)).join('');
  const escaped = codes.map(code => `\\u${code.toString(16).padStart(4, '0')}`).join('');
  assert.equal(cardText(input), escaped);
  assert.equal(cardText(input, { indent: true }), '  ' + escaped);
  const capped = cardText(input.repeat(100), { indent: true, maxBytes: 256 });
  assert.ok(Buffer.byteLength(capped) <= 256);
  assert.doesNotMatch(capped, /[\x7f-\x9f\u061c\u200b\u200d-\u200f\u2060\ufeff]/);
  assert.ok(capped.startsWith('  ' + escaped.slice(0, 6)));
});

test('native review card describes Undo independently of the capped preview', () => {
  const { detail } = approvalCardText('Review edits?', true, { kind: 'review', detail: '[diff truncated, 10 lines not shown]' });
  assert.match(detail, /Undo restores the saved copy\. A capped preview is shown above\./);
  assert.doesNotMatch(detail, /saved copy shown above/);
});

test('SA2K 4000 control-free strings preserve the original payment sanitizer bytes', () => {
  const original = value => {
    const text = String(value).replace(/[\u202a-\u202e\u2066-\u2069]/g, char => `\\u${char.charCodeAt(0).toString(16)}`);
    return Buffer.byteLength(text) <= 2048 ? text
      : Buffer.from(text).subarray(0, 2020).toString('utf8').replace(/\uFFFD$/, '') + '\n[request truncated]';
  };
  const alphabet = ['x', 'é', '€', '😀', '\n', '\t', '\u202e', '\u2066'];
  let state = 0x5a2;
  for (let i = 0; i < 4000; i++) {
    let input = '';
    const length = 1900 + i % 200;
    while (input.length < length) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      input += alphabet[state >>> 29];
    }
    // Never manufacture a lone surrogate at the length boundary.
    if (input.length > length) input = input.slice(0, -2);
    assert.equal(cardText(input), original(input), `fixture ${i}`);
  }
});

// Seen live in T3 on 2026-12-24: Allow Claude to use Dictionary" at "/System/Applications/Dictionary.app?
const idle = { app: 'com.apple.Dictionary', name: 'Dictionary', identity: { path: '/System/Applications/Dictionary.app' } };
for (const [name, card, question] of [
  ['an app that is not running', idle, 'Allow Claude to use Dictionary?\nApp: /System/Applications/Dictionary.app'],
  ['a running app', { ...idle, runningApp: { pid: 1 } }, 'Allow Claude to use Dictionary?'],
  ['a file in a running app', { ...idle, runningApp: { pid: 1 }, openFile: '/tmp/Bracket 6".txt' },
    'Allow Claude to open a file in Dictionary?\nFile: Bracket 6".txt'],
  ['a file in an app that is not running', { ...idle, openFile: '/tmp/a.txt' },
    'Allow Claude to open a file in Dictionary?\nApp: /System/Applications/Dictionary.app\nFile: a.txt'],
  ['a name that imitates a folder', { ...idle, name: 'Safari?\nApp: /Applications/Safari.app' },
    'Allow Claude to use Safari?\\nApp: /Applications/Safari.app?\nApp: /System/Applications/Dictionary.app'],
  ['a name that imitates a file', { ...idle, name: 'Dictionary?\nFile: Plan.txt', runningApp: { pid: 1 } },
    'Allow Claude to use Dictionary?\\nFile: Plan.txt?'],
  ['a file that imitates the sentence', { ...idle, runningApp: { pid: 1 }, openFile: '/tmp/a”? Allow Claude to use Notes' },
    'Allow Claude to open a file in Dictionary?\nFile: a”? Allow Claude to use Notes'],
  ['a name with a direction mark', { ...idle, name: 'Good\u202eexe', runningApp: { pid: 1 } }, 'Allow Claude to use Good\\u202eexe?'],
]) test(`the card names ${name} and each other fact on its own line`, () => {
  const text = approvalCardText(launchApprovalQuestion(card, ['', 'Users', 'someone'].join('/')), true);
  assert.equal(text.question, question);
  assert.doesNotMatch(text.question.replaceAll('\n', '') + text.detail.split('\n')[0], /[\p{Cc}\p{Cf}]/u);
  assert.match(text.detail, /^Claude can then click and type in .+ in the background\./);
});

test('the ChatGPT engine\'s question still reads the same, a quote in the name included', () => {
  assert.equal(approvalCardText('Allow Computer Use to use "Notes"?', true).question, 'Allow Claude to use Notes?');
  assert.equal(approvalCardText('Allow Computer Use to use "My "best" app"?', true).question, 'Allow Claude to use My "best" app?');
});
