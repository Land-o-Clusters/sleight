import assert from 'node:assert/strict';

export const trials = ['wheel-menu', 'edge', 'panel', 'wheel-popover', 'popover', 'wheel-longmenu',
  'menu', 'tiled', 'maximized', 'untitled', 'helper', 'stacked', 'alert', 'sheet'];

function surface(sample, number, visible) {
  const row = sample.surfaces.find(row => row.number === number);
  assert.ok(row && number > 0, 'Missing fixture surface ' + number);
  if (visible !== undefined) assert.equal(row.visible, visible);
  return row;
}

function encloses(outer, inner) {
  const [x, y, w, h] = outer.frame, [a, b, c, d] = inner.frame;
  return c > 0 && d > 0 && outer.layer === inner.layer && x <= a && y <= b && x + w >= a + c && y + h >= b + d;
}

export function checkDocument(ready, initial) {
  assert.equal(initial.window?.windowId, String(ready.document));
  const doc = surface(ready, ready.document, true);
  assert.ok(doc.untitled && encloses(doc, surface(ready, ready.helper, false)));
  assert.match(initial.text, /Open grid/);
}

export function checkOpening({ kind, head, ready, capture, start, opened, dialogs }) {
  assert.ok(['sent-verified', 'sent-unverified'].includes(start.delivery));
  const child = surface(capture, capture.child);
  if (['sheet', 'edge', 'untitled', 'helper', 'stacked', 'alert'].includes(kind)) {
    const doc = surface(capture, ready.document, true);
    if (kind === 'untitled') assert.ok(doc.untitled && encloses(doc, child));
    const shells = capture.surfaces.filter(row => row.visible && row !== doc && row !== child && encloses(row, child));
    if (['untitled', 'helper', 'stacked'].includes(kind)) {
      assert.equal(child.visible, false, 'Expected the two-window layout');
      assert.ok(shells.length, 'Missing shell');
    }
    if (kind === 'helper') {
      assert.equal(capture.helper, ready.helper);
      surface(ready, ready.helper, false);
      const helper = surface(capture, capture.helper, false);
      assert.ok(shells.some(row => encloses(row, helper)), 'No helper under the sheet shell');
    }
    if (kind === 'stacked') {
      const sheet = surface(capture, capture.sheet, false);
      assert.ok(capture.child !== capture.sheet && shells.length >= 2 && shells.some(row => encloses(row, sheet)),
        'Missing overlapping sheet and alert');
    }
    if (!child.visible) {
      assert.ok(shells.length, 'Hidden child without a matching visible shell');
      assert.equal(opened.filter(id => id === capture.child).length, head ? 1 : 0, 'Hosted child notice');
    } else assert.equal(opened.filter(id => id === capture.child).length, 1);
    if (head) {
      assert.ok(dialogs.includes(capture.child), 'Missing dialog notice');
      assert.ok(!shells.some(row => opened.includes(row.number) || dialogs.includes(row.number)), 'Shell reported as a window');
    }
  }
}

export function edgeMatch(capture, opened, dialogs) {
  const child = surface(capture, capture.child);
  return { evenHost: child.evenHost ?? null, unevenHost: child.unevenHost ?? null,
    matchedOnlyByUnevenPass: !!child.unevenHost && !child.evenHost,
    announced: opened.includes(child.number) && dialogs.includes(child.number) };
}

export function checkWheel({ head, document, target, result, events }) {
  assert.ok(target > 0 && target !== document);
  assert.equal(result.delivery, 'sent-unverified');
  const expected = head ? target : document;
  // Menu tracking can consume the wheel before the view sees it. Require the actual NSEvent address.
  const wheels = events.filter(event => event.type === 22);
  assert.ok(wheels.some(row => row.window === expected && Number.isFinite(row.dy) && row.dy !== 0),
    'Missing wheel at window ' + expected);
  assert.ok(!wheels.some(row => row.window > 0 && row.window !== expected), 'Wheel reached the wrong window');
  assert.ok(!events.some(row => row.picked !== undefined || [1, 2].includes(row.type)), 'Unexpected click');
}

export function checkMiss(document, target, result, picked, events) {
  assert.ok(target > 0 && target !== document);
  assert.equal(result.delivery, 'sent-unverified');
  assert.equal(picked.length, 0, 'Baseline already picked the cell');
  assert.ok(events.some(row => row.type === 1 && row.window === document), 'Missing misaddressed down');
}
