import assert from 'node:assert/strict';

// Decode the display independently. Every original byte, including depth,
// number, role, flags, label, value, ID and secondary actions, must survive.
export function assertMenuTree(result, expected) {
  const legend = '\nsleight: "item" means a selectable, collapsed menu item. "disabled item" is also disabled.';
  const text = result.content.map(item => item.text ?? '').join('\n');
  assert.equal((text.match(/Window: /g) ?? []).length, 1);
  assert.equal(text.split(legend).length, 2);
  const trees = result.content.filter(item => item.text?.startsWith('Window: '));
  assert.equal(trees.length, 1);
  const shown = trees[0].text;
  assert.ok(shown.endsWith(legend));
  assert.ok(Buffer.byteLength(shown) <= 12000);
  const decoded = shown.slice(0, -legend.length)
    .replace(/^(\t*\d+) disabled item\b/gm, '$1 menu item (disabled, selectable, collapsed)')
    .replace(/^(\t*\d+) item\b/gm, '$1 menu item (selectable, collapsed)');
  assert.equal(decoded, expected);
  return Buffer.byteLength(shown);
}
