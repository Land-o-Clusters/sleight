import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { enginePayment } from '../plugins/sleight/lib/payment-gate.mjs';
import { engineConsent } from '../plugins/sleight/lib/consent-wall.mjs';
import { fillFormCode } from '../plugins/sleight/lib/fill-form.mjs';
import { siteConsentKey } from '../plugins/sleight/lib/engine-site-consent.mjs';
import { writeFields } from '../plugins/sleight/lib/write-effect.mjs';
import { typingReceiptTarget } from '../plugins/sleight/lib/typed-text-receipt.mjs';
import { GUARD_MARK, GUARD_END, createReadCompactor } from '../plugins/sleight/lib/compact-reads.mjs';
import { backgroundLinksCode } from '../plugins/sleight/lib/browser-background-links.mjs';
import { createBrowserStaleGuard } from '../plugins/sleight/lib/browser-stale.mjs';
import { plainFieldRemap } from '../plugins/sleight/lib/document-scope.mjs';
import { compareMacElement } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { FlowRules } from '../plugins/sleight/lib/flow-rules.mjs';
import { fieldObservation } from '../plugins/sleight/lib/unsaved-review.mjs';
import { openCode } from '../plugins/sleight/lib/engine-browser-open.mjs';
import { elementSpec } from '../plugins/sleight/lib/replay.mjs';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/giv1-recorded-trees.json', import.meta.url), 'utf8'));
const survey = fixtures['firefox-survey'].tree;
const checkout = readFileSync(new URL('./fixtures/payment-gate/firefox-checkout-sol.txt', import.meta.url), 'utf8');

test('payment display preserves literal Value text in the control title', () => {
  const tree = checkout.replace('button Pay now', 'button Pay now Value: Line\\titem');
  assert.notEqual(tree, checkout);
  const decision = enginePayment('click', [88], tree, { setting: 'always' });
  assert.match(decision?.display?.label, /Line\\titem/);
});

test('consent classifies real Value text but does not decode a literal Value in a title', () => {
  // The recorded survey's web area and text role, with a small dialog there in place of the survey content.
  const head = survey.split('\n').slice(0, 31).join('\n');
  const tree = row => `${head}\n\t\t\t\t\t\t30 dialog\n\t\t\t\t\t\t\t31 ${row}\n\t\t\t\t\t\t\t32 button Continue`;
  assert.equal(engineConsent('click', [32], tree('text Note, Value: We use\\tcookies'))?.blocked, true);
  assert.equal(engineConsent('click', [32], tree('text Note Value: We use\\tcookies')), undefined);
});

test('injected fillForm cannot resolve a numeric row through a literal ID in its name', async () => {
  const calls = [];
  let title;
  const tab = { getAXState: async () => survey.replace('48 text field (settable) Email', `48 text field (settable) ${title}`),
    playwright: { locator: () => ({ count: async () => 1, evaluate: async () => ({ tag: 'input' }),
      fill: async value => calls.push(value) }) } };
  for (title of ['Email ID: different', '(work) ID: different']) {
    const result = await runInNewContext(fillFormCode('sleight.fillForm(tab, [{ index: 48, value: "test" }])'), { tab });
    assert.match(result, /index has no stable ID or label/);
  }
  assert.deepEqual(calls, []);
});

test('site consent keys ignore URLs in literal Value markers on unbound rows', () => {
  const window = { app: 'Firefox' };
  const bare = survey.replace('47 text Email', '47 text Email Value: https://first.example');
  assert.equal(siteConsentKey(window, bare), siteConsentKey(window, bare.replace('first.example', 'second.example')));
  const value = survey.replace('47 text Email', '47 text Email, Value: https://first.example');
  assert.notEqual(siteConsentKey(window, value), siteConsentKey(window, value.replace('first.example', 'second.example')));
});

test('write identity retains the literal suffix of an editable field title', () => {
  const alpha = survey.replace('48 text field (settable) Email', '48 text field (settable) Email Value: alpha');
  const beta = alpha.replace('Value: alpha', 'Value: beta');
  const path = text => writeFields(text).find(field => field.number === 48).path;
  assert.notEqual(path(alpha), path(beta));
});

test('a typed-text receipt requires a real Value on the focused field', () => {
  const tree = value => survey.replace('48 text field (settable) Email', `48 text field (settable) Email${value}`)
    .replace(/^The focused UI element is .*$/m, 'The focused UI element is 48 text field (settable) Email');
  const target = value => typingReceiptTarget({ before: { lines: tree(value).split('\n') } });
  assert.equal(target(' Value: alpha'), undefined);
  assert.match(target(', Value: alpha'), /Email/);
});

test('compaction keeps full reads whose same-titled windows lack a real ID', () => {
  const root = survey.split('\n')[1];
  const first = survey.replace(root, '0 standard window Survey ID: fake');
  const second = first.replace('47 text Email', '47 text Another label');
  const third = first.replace('47 text Email', '47 text Third label');
  const compactor = createReadCompactor({ callTrees: true });
  const content = [first, second, third].map(tree => GUARD_MARK + tree + GUARD_END).join('');
  const out = compactor.process([{ type: 'text', text: content }], { code: 'await app.getAXState(); await other.getAXState();', explicitFull: true });
  assert.match(out.map(item => item.text).join('\n'), /47 text Email/);
});

test('a background link resolves the exact label when its title contains a literal ID', async () => {
  const decisions = [];
  const tab = { id: '1', getAXState: async () => checkout.replace('button Pay now', 'link Next ID: example'),
    click: async () => decisions.push('original'), playwright: {
      locator: selector => { decisions.push(selector); return { count: async () => 0 }; },
      getByRole: (role, { name }) => { decisions.push([role, name]); return { count: async () => 0 }; },
    } };
  const cua = { getBrowser: async () => ({}), getTab: async () => tab };
  await runInNewContext(`(async () => {${backgroundLinksCode('await (await cua.getTab("1", { browser: "b" })).click(88);')}})()`, { cua });
  assert.deepEqual(decisions, [['link', 'Next ID: example'], 'original']);
});

test('a fake ID cannot give two shifted browser targets independence from anonymous parents', async () => {
  const guard = createBrowserStaleGuard(), actions = [];
  const tree = rows => 'Browser tab: 1, Title: "Survey", URL: "https://example.com".\n0 AXWebArea Survey\n' + rows.join('\n');
  const from = tree(['\t1 group', '\t\t2 text field Label ID: a', '\t\t3 text field Name, ID: name']);
  const next = tree(['\t1 group', '\t\t2 text Hint', '\t\t3 text field Label ID: a', '\t\t4 text field Name, ID: name']);
  guard.observe([{ type: 'text', text: from }]);
  const tab = { id: '1', getAXState: async () => next, click: async n => actions.push(n) };
  const code = guard.code('const tab = await cua.getTab("1"); await tab.click(2); await tab.click(3);');
  await assert.rejects(runInNewContext(`(async () => {${code}})()`, {
    cua: { getTab: async () => tab }, setTimeout, clearTimeout, nodeRepl: { write() {} },
  }), /sleight stopped before/);
  assert.deepEqual(actions, []);
});

test('a literal ID in an ordinary field title does not disable its exact parent remap', () => {
  const title = 'text field (settable) Email ID: help';
  const lines = survey.split('\n').slice(0, 2);
  const before = [...lines, '\t1 container Survey', `\t\t2 ${title}`].join('\n');
  const after = [...lines, '\t1 container Survey', '\t\t2 text Hint', `\t\t3 ${title}`].join('\n');
  assert.deepEqual(plainFieldRemap(before, 2, after, title, 'container Survey'), [[3, title]]);
});

test('Glide cannot use a literal ID in a target title to remap it under an anonymous parent', () => {
  const lines = survey.split('\n').slice(0, 2);
  const row = 'text field (settable) Email ID: help';
  const before = [...lines, '\t1 container', `\t\t2 ${row}`].join('\n');
  const after = [...lines, '\t1 container', '\t\t2 text Hint', `\t\t3 ${row}`].join('\n');
  assert.equal(compareMacElement(before, after, 2).to, undefined);
});

test('flow rules protect the entire static title and the actual Value before metadata', () => {
  const flow = new FlowRules({ version: 1, rules: [{ id: 'survey', kind: 'source', sources: ['Firefox'], destinations: ['Mail'] }] }, { browsers: [] });
  const tree = survey.replace('47 text Email', '47 text confidential title Value: suffix')
    .replace('48 text field (settable) Email', '48 text field (settable) Email, Value: confidential value, ID: sample');
  const plan = flow.analyze('js', { code: 'let app = await cua.getApp("Firefox")' }, { app: 'Firefox' });
  flow.observe({ content: [{ type: 'text', text: tree }] }, plan);
  for (const value of ['confidential title Value: suffix', 'confidential value']) {
    const code = `await app.typeText(${JSON.stringify(value)})`;
    assert.equal(flow.analyze('js', { code }, { app: 'Mail' }).violations.length, 1, value);
  }
});

test('an unsaved-review receipt treats continuation blank lines as Value content only with an actual field', () => {
  const fixed = survey.replace('48 text field (settable) Email\n', '48 text field (settable) Email Value: literal\nContinuation\n');
  const blank = fixed.replace('\nContinuation', '\n\nContinuation');
  assert.deepEqual(fieldObservation(fixed, false), fieldObservation(blank, false));
});

test('browser open keeps trusted toolbar chrome after a title containing literal Value text', () => {
  const tree = 'Window: "Survey", App: Safari.\n0 standard window Survey\n\t1 toolbar Display Value: classification\n' +
    '\t\t2 button New tab, ID: NewTabButton\n\t\t3 text field Description: Search, ID: WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD';
  assert.match(openCode('app', 'https://example.test', tree), /click\(\{ id: "NewTabButton"/);
  assert.throws(() => openCode('app', 'https://example.test', tree.replace('Display Value:', 'Display, Value:')), /no safe new-tab route/);
});

test('replay preserves a literal Description marker in the title that Glide matches', () => {
  const line = 'button lowercase title Description: literal, Description: Next, with detail';
  assert.deepEqual(elementSpec({ line, text: `0 ${line}` }), { label: 'lowercase title Description: literal' });
});
