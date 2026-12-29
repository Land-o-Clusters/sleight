// Native-docs-replay twin through the production relay, REPL and driver client.
// Only the wire peer is synthetic. No host app or helper executable starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { MAC_CHANGED_LINES_NOTICE, MAC_FIRST_GUIDE } from '../plugins/sleight/lib/repl/client.mjs';
import { skillRules } from '../plugins/sleight/lib/skill-rules.mjs';
import { MAC_GLIDE_DOCS, MAC_REPL_DOCS } from '../plugins/sleight/lib/repl/docs.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

test('reference absence preserves empty output, result order and ordinary text trust', { skip: replWorkerSkip }, async t => {
  const empty = JSON.parse(readFileSync(new URL('./fixtures/gabl1c2-empty-item.json', import.meta.url), 'utf8'));
  const reference = '## Computer Use\n\nGlide reference fixture.\n';
  const run = async replOptions => {
    const f = await fixture(t, { wireClient: true, replOptions });
    const result = await f.js(`nodeRepl.write('before'); nodeRepl.write(${JSON.stringify(empty.text)});
      nodeRepl.write('after'); let app = await cua.getApp("Calculator");`);
    assert.equal(result.isError, false);
    const trust = f.runtime.documentationTrust;
    const marked = result.content.flatMap(trust.split);
    const at = result.content.findIndex(item => item.text === 'before');
    assert.ok(at >= 0);
    assert.deepEqual(result.content.slice(at, at + 3), [{ type: 'text', text: 'before' }, empty, { type: 'text', text: 'after' }]);
    assert.equal(marked.some(item => item.text === '' && trust.trusted(item)), false);
    assert.equal(trust.trusted(trust.mark(empty)), false);
    return { result, marked, trust, f };
  };
  const absent = await run({ documentation: null });
  assert.ok(!absent.result.content.some(item => item.text?.startsWith('## Computer Use\n')));
  const present = await run({ documentation: reference });
  const { result, marked, trust } = present;
  const at = result.content.findIndex(item => item.text === reference);
  assert.ok(at >= 0);
  assert.equal(result.content[at + 1].text, MAC_FIRST_GUIDE);
  assert.deepEqual(marked.filter(trust.trusted).map(item => item.text), [reference]);
  const { timing: absentTiming, ...withoutReference } = absent.result;
  const { timing: presentTiming, ...withReference } = result;
  assert.deepEqual(Object.keys(absentTiming), Object.keys(presentTiming));
  assert.equal(JSON.stringify(withoutReference), JSON.stringify({ ...withReference,
    content: withReference.content.filter(item => item.text !== reference) }));
  const guide = { type: 'text', text: skillRules(undefined, { SLEIGHT_RUNTIME: 'own' }) };
  assert.deepEqual((await absent.f.js('await cua.rewriteDocumentation()')).content, [guide]);
  assert.deepEqual((await absent.f.js('nodeRepl.write((await cua.rewriteDocumentation()) === null)')).content,
    [guide, { type: 'text', text: 'true' }]);
  assert.deepEqual((await present.f.js('await cua.rewriteDocumentation()')).content, [{ type: 'text', text: reference }, guide]);
  const compact = await run({ documentation: null, fullDocumentation: false });
  assert.ok(!compact.result.content.some(item => item.text?.includes(MAC_CHANGED_LINES_NOTICE)));
});

test('Glide keeps the complete confirmation policy and serves the full skill on demand', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { wireClient: true });
  const rules = skillRules(undefined, { SLEIGHT_RUNTIME: 'own' });
  const results = [];
  for (const code of ['let app = await cua.getApp("Calculator");', 'await app.getAXState();',
    'await cua.rewriteDocumentation(); void 0;']) results.push(await f.js(code));
  for (const result of results) assert.equal(result.isError, false, JSON.stringify(result));
  const first = results[0].content.map(item => item.text ?? '').join('\n');
  assert.ok(results[0].content.every(item => item.text !== ''));
  // The shipped reference shows once, before the short guide. The direct arm ships none.
  assert.equal(results[0].content.filter(item => /^## Computer Use$/m.test(item.text)).length, MAC_REPL_DOCS === null ? 0 : 1);
  if (MAC_REPL_DOCS !== null) assert.ok(first.indexOf(MAC_REPL_DOCS) >= 0 && first.indexOf(MAC_REPL_DOCS) < first.indexOf(MAC_FIRST_GUIDE));
  assert.ok(first.includes(MAC_FIRST_GUIDE) && !first.includes(rules));
  assert.equal(first.split(MAC_CHANGED_LINES_NOTICE).length - 1, 1);
  assert.ok(!results[1].content.some(item => item.text?.includes(MAC_CHANGED_LINES_NOTICE)));
  assert.ok(!results[2].content.some(item => item.text?.includes(MAC_CHANGED_LINES_NOTICE)));
  const policy = results[0].content.find(item => item.text?.startsWith('# sleight confirmations policy'))?.text;
  assert.ok(policy);
  assert.match(policy, /Only the person's click may answer sleight's consent or payment cards or set Always allow\./);
  assert.ok(!results[1].content.some(item => /^## Computer Use$/m.test(item.text) || item.text === rules));
  assert.deepEqual(results[2].content, [MAC_REPL_DOCS && MAC_GLIDE_DOCS, rules].filter(Boolean).map(text => ({ type: 'text', text })));
  assert.doesNotMatch(first, /getApp\(\{ windowId|\{ launch: false \}|app\.paste|menu compound/);
  t.diagnostic(`reference ${Buffer.byteLength(MAC_REPL_DOCS ?? '')} bytes; skill ${Buffer.byteLength(rules)} bytes; first ${Buffer.byteLength(first)} bytes; policy ${Buffer.byteLength(policy)} bytes`);
});

test('four misuses before the first good call show refusal guidance and any reference once', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, {wireClient:true});
  const rules = skillRules(undefined,{SLEIGHT_RUNTIME:'own'});
  let misuse;
  for (let i=0;i<4;i++) misuse=await f.js('await app.click();');
  assert.equal(misuse.isError, true);
  assert.ok(misuse.content.every(item => item.text));
  assert.equal(misuse.content.filter(item => /^## Computer Use$/m.test(item.text)).length, MAC_REPL_DOCS === null ? 0 : 1);
  if (MAC_REPL_DOCS !== null) assert.ok(misuse.content.some(item => item.text === MAC_REPL_DOCS));
  const first=await f.js('let app=await cua.getApp("Calculator");');
  assert.equal(first.isError,false,JSON.stringify(first));
  assert.ok(!first.content.some(item=>item.text?.includes(rules) || item.text === MAC_FIRST_GUIDE));
});
