import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { decisionText, inlineChoice, foldChrome, fallbackTree } from '../plugins/sleight/lib/repl/cell-contract.mjs';
import { parseDecision } from './fixtures/decision-wire.mjs';
import { runtimeFixture, worker } from './fixtures/operation-runtime.mjs';

// The private bank stays outside git. Count the same text blocks as lanes160/blocks.py,
// including the Finder tree and ledger appended to a JSON line.
const root = new URL('../../ledger/vc/night/int9pair-20261218T041357Z/r1/', import.meta.url);
test('round 8 Glide results', { skip: !existsSync(root) && 'requires the local round 8 bank' }, t => {
  const original = [], rendered = [];
  let controls = 0, links = 0, defaults = 0, chrome = 0, largest = 0;
  const slots = readdirSync(root).filter(name => name.endsWith('-G-r1') && existsSync(new URL(name + '/transcript.jsonl', root)));
  assert.equal(slots.length, 9);
  for (const slot of slots) {
    let previous, lastChrome;
    for (const line of readFileSync(new URL(slot + '/transcript.jsonl', root), 'utf8').split('\n')) {
      if (!line) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      const { type, message } = entry;
      if (type !== 'user' || !Array.isArray(message?.content)) continue;
      for (const block of message.content) {
        if (block.type !== 'tool_result') continue;
        const parts = typeof block.content === 'string' ? [{ type: 'text', text: block.content }] : block.content;
        for (const item of parts.filter(item => item.type === 'text')) {
          const raw = item.text;
          original.push(raw);
          let out = raw;
          if (raw.startsWith('{"v":1,')) {
            const first = raw.split('\n', 1)[0], result = JSON.parse(first);
            assert.equal(JSON.stringify(result), first);
            const controlsBefore = structuredClone(result.choices);
            if (result.state) {
              // The recording omits AX row numbers in facts. Pair duplicates in
              // display order. The live formatter uses the parent's exact n.
              const { text, window } = result.state;
              const facts = [], positions = new Set();
              const destinations = text.filter(body => body.startsWith('link ') && body.includes(', URL: '))
                .map(body => body.split(', URL: ').at(-1));
              let menu = false;
              for (const body of text) {
                if (/^(?:link|radio button) /.test(body)) {
                  let line;
                  for (const choice of result.choices) {
                    if (!choice.inlineSource && (line = inlineChoice(choice, body))) break;
                  }
                  if (line) { facts.push(line); continue; }
                }
                if (/^menu bar \(collapsed\)/.test(body)) menu = true;
                if (/^(sleight:|The focused UI element)/.test(body)) menu = false;
                if (/firefox|safari/.test(slot) && (menu || /^(toolbar |close button|full screen button|minimize button)/.test(body)))
                  positions.add(facts.length);
                facts.push(body);
              }
              const folded = foldChrome(facts, positions, previous?.window === window ? lastChrome : undefined);
              result.state.text = folded.text;
              assert.deepEqual(folded.text.filter(line => /^\d+ click link: .*\t(?:\(collapsed\) )?https?:/.test(line))
                .map(line => line.split('\t').at(-1).replace(/^\(collapsed\) /, '')), destinations);
              lastChrome = folded.chrome;
            }
            const wire = decisionText(result);
            assert.deepEqual(parseDecision(wire).choices, controlsBefore);
            const parsed = JSON.parse(wire);
            controls += parsed.choices?.filter(c => typeof c === 'object').length ?? 0;
            if (parsed.status === 'done' && parsed.code === null) defaults++;
            if (parsed.state) {
              const facts = parsed.state.text;
              links += facts.filter(f => /^link .*URL: /.test(f)).length;
              if (previous?.window === parsed.state.window && previous.text.includes('toolbar Description: Navigation') &&
                  facts.includes('toolbar Description: Navigation')) chrome++;
              previous = parsed.state;
            }
            out = wire + raw.slice(first.length);
          }
          out = out.replace(/^Window: [^]*$/m, tree => {
            const cut = fallbackTree(tree);
            const capped = cut?.text ?? tree;
            if (cut) {
              assert.deepEqual(cut.extra, []);
              assert.match(capped, /app\.getAXState\(\{disableDiffing:true\}\)/);
              for (const [, n, role] of tree.matchAll(/^\t*(\d+) (link|button|tab|combo box)\b/gm))
                assert.ok(capped.includes('\n' + n + ' ' + role), n + ' ' + role);
            }
            largest = Math.max(largest, Buffer.byteLength(capped));
            return capped;
          });
          rendered.push(out);
        }
      }
    }
  }
  const size = parts => ({ chars: [...parts.join('')].length, bytes: Buffer.byteLength(parts.join('')) });
  assert.equal(size(original).chars, 205288);
  t.diagnostic('round 8 ' + JSON.stringify({ original: size(original), rendered: size(rendered),
    controls, links, chrome, defaults, largest }));
  assert.deepEqual({ controls, links, chrome, defaults, capped: largest <= 12000 },
    { controls: 0, links: 0, chrome: 0, defaults: 0, capped: true });
});

function* snapshots(bank, task, prefix) {
  const transcript = readFileSync(new URL(task + '-G-r1/transcript.jsonl', bank), 'utf8');
  for (const row of transcript.split('\n').filter(Boolean)) {
    const { type, message } = JSON.parse(row);
    if (type !== 'user' || !Array.isArray(message?.content)) continue;
    for (const block of message.content) {
      if (block.type !== 'tool_result') continue;
      const parts = typeof block.content === 'string' ? [{ text: block.content }] : block.content;
      for (const { text } of parts) {
        if (!text?.startsWith('{"v":1,')) continue;
        const raw = text.split('\n', 1)[0], wire = JSON.parse(raw);
        if (wire.state?.text.some(line => line.startsWith(prefix))) yield { raw, wire };
      }
    }
  }
}

// The saved envelopes have lost the positions of shop links. Use the
// Firefox recording to restore sibling prices, retaining this round's
// numbers, names, URLs and values. Pad unrelated AX rows with empty groups.
async function replay(t, raw, wire, survey) {
  const role = survey ? 'radio button' : 'link';
  const choices = parseDecision(raw).choices.filter(c => c.role === role);
  const facts = wire.state.text;
  const rows = new Map();
  const affected = survey ? /^radio button / : /^text .+ · \$/;
  const siblings = facts.filter(line => affected.test(line));
  if (survey) {
    assert.equal(choices.length, 22);
    assert.equal(siblings.length, choices.length);
    choices.forEach(({ n }, i) => rows.set(n, siblings[i]));
  } else {
    const { landed } = JSON.parse(readFileSync(new URL('./fixtures/browser-open-firefox-smoke.json', import.meta.url)));
    const products = [...landed.matchAll(/link (.+? mug), Value: .+\n\s*\d+ (text .+ · \$[\d.]+)/g)];
    assert.equal(products.length, 12);
    assert.equal(choices.length, 16);
    assert.deepEqual(siblings, products.map(match => match[2]));
    for (const { n, label } of choices) {
      const url = wire.choices.find(line => line.startsWith(n + ' ')).split('\t')[1];
      rows.set(n, 'link ' + label + ', URL: ' + url);
    }
    for (const [, label, price] of products) rows.set(choices.find(c => c.label === label).n + 1, price);
  }
  const tree = ['Window: "Shop", App: Firefox.', '0 standard window Shop',
    '\t1 web area Description: Shop, URL: ' + wire.state.url];
  for (let n = 2; n <= Math.max(...rows.keys()); n++) tree.push('\t\t' + n + ' ' + (rows.get(n) ?? 'group'));
  const f = await runtimeFixture(t, { firefox: true, title: 'Shop', tree: tree.join('\n') });
  const output = f.acquired.content.find(item => item.text?.startsWith('{"v":1,')).text;
  const result = JSON.parse(output);
  assert.deepEqual(parseDecision(output).choices, choices);
  assert.equal(result.choices, undefined);
  const lines = result.state.text.filter(line => /^\d+ click /.test(line));
  assert.equal(lines.length, choices.length);
  for (const [i, { n }] of choices.entries()) {
    const original = wire.choices.find(line => line.startsWith(n + ' '));
    if (survey) {
      const [, flags = '', value] = /^radio button (\([^)]+\) )?.*, (Value: .*)$/.exec(siblings[i]);
      assert.equal(lines[i], original + '\t' + flags + value);
    } else {
      assert.equal(lines[i], original);
      if (rows.has(n + 1) && affected.test(rows.get(n + 1)))
        assert.equal(result.state.text[result.state.text.indexOf(lines[i]) + 1], rows.get(n + 1));
    }
  }
  // Substitute only the replayed rows. Other controls and receipts keep
  // their original bytes. Both arrays remain nonempty in these snapshots.
  wire.choices = wire.choices.filter(line => !choices.some(c => line.startsWith(c.n + ' ')));
  if (survey) wire.state.text = facts.map(line => affected.test(line) ? lines.shift() : line);
  else {
    const start = facts.indexOf(siblings[0]);
    facts.splice(start, siblings.length, ...result.state.text.filter(line => /^\d+ click /.test(line) || affected.test(line)));
  }
  return JSON.stringify(wire);
}

for (const [round, run, surveys] of [[11, 'int13pair-20261220T011433Z', 3], [12, 'int14pair-20261220T024623Z', 5]]) {
  const bank = new URL('../../ledger/vc/night/' + run + '/r1/', import.meta.url);
  test('round ' + round + ' Firefox shop and survey decisions',
    { ...worker, skip: worker.skip || !existsSync(bank) && 'requires local transcripts' }, async t => {
      for (const task of ['as3-firefox-smoke-red', 'firefox-haiku-handoff', 'as3-firefox-survey-p10']) {
        const survey = task.endsWith('p10');
        let before = 0, after = 0, count = 0;
        for (const { raw, wire } of snapshots(bank, task, survey ? 'radio button ' : 'heading Mugs,')) {
          const rendered = await replay(t, raw, wire, survey);
          assert.deepEqual(parseDecision(rendered).choices, parseDecision(raw).choices);
          before += [...raw].length;
          after += [...rendered].length;
          count++;
        }
        assert.equal(count, survey ? surveys : 1);
        assert.ok(survey ? after < before : after === before);
        t.diagnostic('round ' + round + ' ' + task + ' ' + count + ' snapshots ' + before + ' -> ' + after);
      }
    });
}
