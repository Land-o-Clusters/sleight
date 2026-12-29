// Source: gint11c-fresh-e5/<slot>-G-r1/transcript.jsonl. Screenshot dimensions,
// bounds and click points are verbatim from those recordings. AX roles/labels
// are the displayed rows, not inferred hit-test results. The recordings omit
// AX object identity and element frames: the tests assign a synthetic content
// frame and synthetic pid/window/process tokens. No AXWindowNumber is assumed.
export const recordedCoordinates = [
  { slot: 'native-haiku-word-memo', screenshotCall: 4, refusedCalls: [5, 7],
    bounds: { x: 72, y: 76, width: 1120, height: 720 }, pixels: [1120, 720], point: [300, 167],
    target: { AXRole: 'AXLayoutArea', AXDescription: 'Memo-9a6e0770  -  Compatibility Mode' } },
  { slot: 'firefox-haiku-form-settings', screenshotCall: 5, refusedCalls: [6, 8],
    bounds: { x: 180, y: 53, width: 1280, height: 854 }, pixels: [1280, 854], point: [690, 64],
    target: null }, // Only the window root was printed for the coordinate target.
  { slot: 'safari-haiku-wikipedia', screenshotCall: 25, refusedCalls: [30],
    bounds: { x: 180, y: 53, width: 1280, height: 900 }, pixels: [1278, 899], point: [676, 26],
    target: { AXRole: 'AXTextField', AXDescription: 'smart search field', AXIdentifier: 'WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD' } },
];
