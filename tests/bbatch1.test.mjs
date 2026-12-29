import { runtimeFixture, worker } from "./fixtures/operation-runtime.mjs";
import { glideJsDescription } from '../plugins/sleight/lib/tool-description.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPlanRunner } from '../plugins/sleight/lib/repl/plan-runner.mjs';

const survey = JSON.parse(readFileSync(new URL('./fixtures/gspd6-p10-recording.json', import.meta.url)));
const before = survey.beforeScore.rows.join('\n'), after = survey.afterScore.rows.join('\n');
const form = { form: [['The app feels fast','Disagree'],['The design is easy to understand','Neutral'],
  ['Support answers quickly','Strongly agree'],['It is good value for money','Agree'],
  ['Overall, how would you rate Tidewell?', '2 stars'],['How likely are you to recommend Tidewell to a friend?', '9']] };
function fixture(screens, refusal) {
  const sent = [];
  const run = createPlanRunner({
    read: async () => ({ text: screens[sent.length] }), handles: async ns => ns.map(handle => ({ handle })),
    act: { async fillBatch(entries) {
      if (refusal) throw refusal;
      sent.push(entries);
      return { done: true, verified: entries.length, rows: entries.map(([row]) => ({ row, status: 'verified' })) };
    }, async click(target) { sent.push(target?.handle ?? target); }, async open(url) { sent.push(url); return { done: true }; } },
    write() {}, sleep: async () => {}, finishRead: async () => ({ text: screens[sent.length] }),
  });
  return { run, sent };
}
test('held answers resolve on either side of the score reveal, then submit once', async () => {
  const f = fixture([before, after, after.replace('186 radio button No, Value: 0', '186 radio button No, Value: 1'),
    '0 text Submission ID abc']);
  const result = await f.run([form, { form: [['What do you like most?', 'Sync'],
    ['Have you contacted our support team in the last 3 months?', 'No']] }, { click: { label: 'Send feedback' } }]);
  assert.deepEqual(f.sent, [[[149],[167]], [[176,'Sync'],[186]],194]);
  assert.match(result.state.text, /ID abc/);
});
test('no partial form or submit on missing, duplicate or ambiguous answer', async () => {
  for (const [page, step] of [[before, { form: [...form.form,['Missing','Neutral']] }],
    [before,{ form: [...form.form,form.form[0]] }], [before+'\n300 radio button The app feels fast: Disagree',form]]) {
    const f = fixture([page]);
    assert.equal((await f.run([step,{ click: 1 }], { waitMs: 0 })).status, 'stopped');
    assert.deepEqual(f.sent, []);
  }
});
test('form preserves parent refusal and validates before earlier inputs', async () => {
  const fault = Object.assign(Error('pause'), { parentSafety: true, code: 'STALE_READ', delivery: 'not-sent' });
  const f = fixture([before],fault);
  await assert.rejects(f.run([form,{click:1}]), e => e === fault);
  await assert.rejects(f.run([{click:1},{form:[['Email','x\n']]}]), {code:'SLEIGHT_API_MISUSE'});
  assert.deepEqual(f.sent, []);
});
const checkout = [{click:{label:'Fjord mug'},expect:{role:'heading',label:'Fjord mug'}},
  {click:{label:'Add to cart'},expect:{role:'heading',label:'Your cart'}},
  {click:{label:'Go to checkout'},expect:{role:'heading',label:'Checkout: delivery address'}},
  {click:{label:'Continue'},expect:{role:'heading',text:'Sign in'}}];
const shop = ['46 link Fjord mug','40 heading Fjord mug\n51 button Add to cart',
  '40 heading Your cart\n57 link Go to checkout','40 heading Checkout: delivery address\n63 button Continue',
  '40 heading Sign in to continue\n70 button Guest'];
test('one checkout stops at sign-in and never continues on unexpected state', async () => {
  const f = fixture(shop);
  assert.equal((await f.run([...checkout,{click:70}],{stopOn:'Sign in'})).stop.reason,'stopOn');
  assert.deepEqual(f.sent,[46,51,57,63]);
  const wrong = fixture([shop[0],shop[1].replace('Fjord','Harbor')]);
  assert.equal((await wrong.run(checkout,{waitMs:0})).stop.reason,'expect-missing');
  assert.deepEqual(wrong.sent,[46]);
});

test('a header sign-in link replaced by one sign-in heading still stops input', async () => {
  const f = fixture(['1 link Sign in\n2 button Continue', '1 heading Sign in\n2 button Guest']);
  const result = await f.run([{click:{label:'Continue'},expect:{role:'heading'}},{click:2}], {stopOn:'Sign in'});
  assert.equal(result.stop.reason,'stopOn');
  assert.deepEqual(f.sent,[2]);
});

test('a preexisting expectation is not confirmed and conflicting radio answers send nothing', async () => {
  const f = fixture([before, before]);
  const result = await f.run([{click:1,expect:{role:'heading'}}],{waitMs:0});
  assert.equal(result.stop.reason,'expect-unconfirmed');
  assert.deepEqual(result.steps,[[1,'click','sent']]);
  assert.deepEqual(f.sent,[1]);
  const conflict = fixture([before]);
  assert.equal((await conflict.run([{form:[form.form[0],['The app feels fast','Neutral']]}])).stop.reason,'ambiguous');
  assert.deepEqual(conflict.sent,[]);
});

test('conditional form can skip an absent optional field', async () => {
  const f = fixture([before, after]);
  const result = await f.run([{ifVisible:{label:'What do you like most?'},then:[{form:[['What do you like most?', 'Sync']]}]},form]);
  assert.equal(result.status,'done');
  assert.equal(f.sent.length,1);
});

test('first call gets Firefox, opens the known URL and reads the redirected heading', worker, async t => {
  const url = 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/418';
  const final = url.replace('/Status/', '/Reference/Status/');
  const landing = [
    'Window: "Shop — Mozilla Firefox", App: Firefox.',
    '0 standard window Shop — Mozilla Firefox',
    '\t1 toolbar Description: Navigation',
    '\t\t2 combo box (settable) Description: Search with Google or enter address, Value: ' + final,
    '\t\t3 button Description: Reload',
    '\t4 web area Description: HTTP reference, URL: ' + final,
    "\t\t5 heading 418 I'm a teapot, Value: 1",
    '\t\t6 heading Status, Value: 2',
    'The focused UI element is 4 web area',
  ].join('\n');
  const prompt = glideJsDescription();
  const example = /^getApp: let app = await cua\.getApp\("Safari",\{window:"<exact current title>"\}\)(; await app\.run\(.*?\))\./m.exec(prompt);
  assert.ok(example, 'the delivered first call must acquire, open and read together');
  // This standalone runtime has no selection adapter. Use the same prompt's unnamed-window form.
  const plain = /No title\? (cua\.getApp\("Safari"\))/.exec(prompt);
  const cell = ('let app = await ' + plain[1] + example[1]).replace('"Safari"', '"Firefox"').replace('open:url', 'open:' + JSON.stringify(url))
    .replace('text:topic', 'text:"418"').replace('await app.run', 'let lookup = await app.run');
  const f = await runtimeFixture(t, { firefox: true, landing,
    cell: () => cell + '; nodeRepl.write([lookup.values[0].name, lookup.state.url]);' });
  assert.deepEqual(f.posts, [['pressKey','super+l'],['typeText',url],['pressKey','Return']]);
  const output = f.acquired.content.map(item => item.text).join('\n');
  assert.match(output, /418 I'm a teapot/);
  assert.ok(output.includes(final));
});

for (const role of ['checkbox', 'switch', 'toggle button', 'radio button']) {
  test(role + ' sets once and verifies, never toggles on replay', async () => {
    const page = value => '9 container Features\n\t1 ' + role + ' Calendar, Value: ' + value;
    const plan = [{ form: [['Features', 'Calendar']] }];
    const f = fixture([page(0), page(1)]);
    for (let i = 0; i < 2; i++) assert.equal((await f.run(plan)).status, 'done');
    assert.deepEqual(f.sent, [[[1]]]);
    const missed = fixture([page(0), page(0)]);
    const result = await missed.run([...plan, {click:2}], { waitMs: 0 });
    assert.equal(result.stop.reason, 'choice-unverified');
    assert.deepEqual(missed.sent, [[[1]]]);
    const mixed = fixture([page(2)]);
    assert.equal((await mixed.run(plan)).stop.reason, 'unknown-state');
    assert.deepEqual(mixed.sent, []);
  });
}

test('form diagnostics identify the failing field without revealing the value', async () => {
  for (const count of [0,2]) {
    const f = fixture(['1 text field First\n' + (count ? '2 text field Email\n3 text field Email' : '')]);
    const result = await f.run([{form:[['First','Ada'],['Email','private']]}], {waitMs:0});
    assert.deepEqual(result.steps, [[1,'form','refused']]);
    assert.equal(result.stop.target,'Email');
    assert.equal(result.stop.count,count);
    assert.equal(result.stop.matched,1);
    assert.equal(result.stop.filled,0);
    assert.ok(!JSON.stringify(result).includes('private'));
    assert.deepEqual(f.sent,[]);
  }
});

test('a missing or ambiguous transition never invites repeating a sent click', async () => {
  for (const [reason,page] of [['expect-missing',''],['expect-ambiguous','1 heading Your cart\n2 heading Your cart']]) {
    const f = fixture([shop[1],page]);
    const result = await f.run([checkout[1],{click:2}],{waitMs:0});
    assert.equal(result.stop.reason,reason);
    assert.match(result.stop.target,/Add to cart/);
    assert.match(result.stop.detail,/sent.*do not repeat.*fresh read/i);
    assert.deepEqual(result.steps[0],[1,'click','sent']);
    assert.deepEqual(f.sent,[51]);
  }
});
