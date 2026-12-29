import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GUARD_MARK, createReadCompactor } from '../plugins/sleight/lib/compact-reads.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { promptNotice } from '../plugins/sleight/lib/prompt-notice.mjs';

const text = value => ({ type: 'text', text: value });
const window = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'org.test.defaults',
  app: 'Editor', title: 'Draft', identityVerified: true };
const tree = 'Window: "Draft", App: Editor.\n0 standard window Draft\n\t1 text Value: Ready\n' +
  Array.from({ length: 60 }, (_, i) => `\t${i + 2} link Story ${i}`).join('\n');
const shifted = tree.replace('\t3 link Story 1', '\t3 link Breaking story\n\t4 link Story 1')
  .split('\n').map(line => line.replace(/^(\t)(\d+) link Story (\d+)$/,
    (_, indent, number, story) => `${indent}${Number(story) > 1 ? Number(number) + 1 : number} link Story ${story}`)).join('\n');

// Exact default and lean renumber notes at 3d2053516bb0e66df0e11ef917df3a3d3d0bf5fc.
const historicalNotes = {
  default: '\nsleight: 59 other elements have new numbers. Use numbers from + lines above or from a full read. Read the window again with getAXState() for changed lines with current numbers before acting on any other element; sleight refuses actions on numbers that changed.',
  lean: '\nsleight: 59 other elements renumbered; sleight refuses actions on changed numbers. Read again with getAXState() before acting on any other.',
};
for (const prompt of [undefined, 'lean']) {
  test(`UC2E3 ChatGPT renumber note matches 3d205351 bytes, prompt=${prompt}`, () => {
    const compactor = createReadCompactor({ prompt });
    compactor.process([text(tree)]);
    const output = compactor.process([text(GUARD_MARK + shifted)])[0].text;
    const note = output.slice(output.indexOf('\nsleight: 59'));
    assert.deepEqual(Buffer.from(note), Buffer.from(historicalNotes[prompt ?? 'default']));
    assert.deepEqual(compactor.staleIndex({ title: 'Draft', app: 'Editor', url: null }, 'await app.click(10)'), { number: 10 });
  });
  test(`UC2E3 Glide renumber option removes only the refusal sentence, prompt=${prompt}`, () => {
    const compactor = createReadCompactor({ prompt, renumberRefusalNote: false });
    compactor.process([text(tree)]);
    const output = compactor.process([text(GUARD_MARK + shifted)])[0].text;
    const note = output.slice(output.indexOf('\nsleight: 59'));
    assert.equal(note, historicalNotes[prompt ?? 'default']
      .replace('; sleight refuses actions on numbers that changed.', '.')
      .replace('; sleight refuses actions on changed numbers.', '.'));
  });
}
test('UC2E3 shared notice rewriting preserves the historical renumber refusal', () => {
  assert.deepEqual(Buffer.from(promptNotice(historicalNotes.default)), Buffer.from(historicalNotes.default));
  assert.deepEqual(Buffer.from(promptNotice(historicalNotes.default, 'lean')), Buffer.from(historicalNotes.lean));
});

const moduleURL = new URL('../plugins/sleight/lib/mac-driver/diff.mjs', import.meta.url);
const source = readFileSync(moduleURL, 'utf8').replace(/(from\s+)(['"])(\.[^'"]+)\2/g,
  (_, prefix, quote, path) => prefix + quote + new URL(path, moduleURL).href + quote);
const cache = 'if (partialCache.has(item)) return partialCache.get(item);';
const counted = source.replace(cache, cache + ' partialCalls++;') + '\nexport let partialCalls = 0;';
const load = code => import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));

test('UC2E3 partial matching scans each candidate once and skips exact tree output', async () => {
  const module = await load(counted);
  assert.equal(source.split(cache).length, 2, 'one mutation site');
  for (const options of [{}, { compact: true }, { allowDelivery: false }, { compact: true, allowDelivery: false }]) {
    const state = module.createMacReadState();
    const snapshot = state.read({ window, readId: 1, text: tree });
    const before = module.partialCalls;
    const content = [text('ordinary non-tree output'), text(tree)];
    const batch = state.prepareDisplay(content, [snapshot], options);
    assert.deepEqual(batch.content, content);
    assert.equal(module.partialCalls - before, 1);
    batch.commit();
  }
  const broken = await load(counted.replace(cache, ''));
  const state = broken.createMacReadState();
  state.prepareDisplay([text('ordinary non-tree output')], []);
  assert.equal(broken.partialCalls, 2, 'without the cache, the two passes rescan the item');
});
