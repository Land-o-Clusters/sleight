// gcell1 cell probe: Fable's four recorded cells, run verbatim against the live fixtures with no model. Each cell is
// one js call after a setup that leaves the window as the recording's shown tree did. Pass: each cell ends as
// `expect` says in one call: 'end' (no refused row, no not-done line) or the named stop. The recorded 8-action cell
// clicks 84, a bare table cell with identical siblings, so the cell rule stops it there by design; the 9-action
// cell from the same arm is the one that must run to its end. The live run goes through gprobe1's driver-probe kit (its window
// ownership, launch, load gate and cleanup); `--dry-run` checks the plan offline.
//
//   node bench/release-ab/v200/cell-probe.mjs --dry-run
import { isMainModule } from '../../../plugins/sleight/lib/main-module.mjs';
import { parseCell } from '../../../plugins/sleight/lib/code-ast.mjs';
import { VERB_NAMES } from '../../../plugins/sleight/lib/repl/intent-verbs.mjs';

const canary = '2026-11-19 canary ';
export const CELLS = Object.freeze([
  {
    id: 'survey-8-actions', app: 'org.mozilla.firefox', page: 'http://127.0.0.1:5413/survey',
    source: canary + 'gabl1-C-r3/as3-firefox-survey-p10-G-r1 transcript L16',
    // The survey page as first shown: open it, then one full read is the shown record.
    setup: url => `await probeApp.open(${JSON.stringify(url)});\nawait probeApp.getAXState({ disableDiffing: true });`,
    code: 'await app.fill(44, "p10");\nawait app.fill(48, "eli.vasquez-park@example.org");\nawait app.click(70);\nawait app.click(84);\n' +
      'await app.click(102);\nawait app.click(113);\nawait app.click(149);\nawait app.click(167);\nlet st = await app.getAXState();\nst;',
    inputs: 8, expect: { stop: 'click(84)' },
  },
  {
    id: 'survey-9-actions', app: 'org.mozilla.firefox', page: 'http://127.0.0.1:5413/survey',
    source: canary + 'gabl1-C-r1/as3-firefox-survey-p10-G-r1 transcript L16',
    setup: url => `await probeApp.open(${JSON.stringify(url)});\nawait probeApp.getAXState({ disableDiffing: true });`,
    code: 'await app.fill(44, "p10");\nawait app.fill(48, "eli.vasquez-park@example.org");\nawait app.click(70);\nawait app.click(85);\n' +
      'await app.click(102);\nawait app.click(113);\nawait app.click(149);\nawait app.click(167);\nawait app.click(182);\nawait app.getAXState();',
    inputs: 9, expect: 'end',
  },
  {
    id: 'fillbatch-two-clicks', app: 'org.mozilla.firefox', page: 'http://127.0.0.1:5413/survey',
    source: canary + 'gint34-glide-r1/as3-firefox-survey-p10-G-r1 transcript L16',
    setup: url => `await probeApp.open(${JSON.stringify(url)});\nawait probeApp.getAXState({ disableDiffing: true });`,
    code: 'await app.fillBatch([[44, "p10"], [48, "eli.vasquez-park@example.org"], [70], [85], [102], [113]]);\n' +
      'await app.click(149);\nawait app.click(167);\nawait app.getAXState();',
    inputs: 3, expect: 'end',
  },
  {
    id: 'setvalue-save-close', app: 'com.apple.TextEdit', page: null,
    source: canary + 'gabl1-C-r2/native-haiku-textedit-edit-G-r1 transcript L11, with the close Fable adds',
    // The kit's TextEdit path opens its own scratch document; one full read is the shown record.
    setup: () => 'await probeApp.getAXState({ disableDiffing: true });',
    code: 'await app.setValue(2, "alpha delta gamma\\n");\nawait app.pressKey("super+s");\nawait app.pressKey("super+w");',
    // Cmd+W after Cmd+S rides gtx2's confirmed-save observation, not the cell rule (a command key never continues).
    inputs: 3, expect: 'end',
  },
  {
    id: 'new-tab-chain', app: 'com.apple.Safari', page: 'http://127.0.0.1:5420/t/shipping-link/shop/',
    source: canary + 'gint34-glide-r1/cc-haiku-cc-new-tab-safari-G-r1 transcript L14 (address made local)',
    setup: url => `await probeApp.open(${JSON.stringify(url)});\nawait probeApp.getAXState({ disableDiffing: true });`,
    code: 'await app.pressKey("super+t");\nawait app.typeText("http://127.0.0.1:5413/survey");\nawait app.pressKey("Return");\n' +
      'await app.waitFor({ text: "Customer survey" });\nawait app.getAXState();',
    // D40 carries the type; Return's own admission read is its keyboard baseline (gsfx3 review 2).
    inputs: 3, expect: 'end',
  },
]);

// A recorded cell names its handle `app`; the kit's bound handle is `probeApp`. The alias runs as its own call, so
// the cell itself stays verbatim and its literal numbers keep their D13 proof (a leading declaration would void it).
export const ALIAS = 'var app = probeApp;';
export const probeCode = cell => cell.code;

// One sample from the cell's js reply text: finished in one call when no ledger row was refused or stopped and no
// verb reported not done. `inputs` counts ledger rows that sent.
export function cellSample(text, ms, expect = 'end') {
  const body = typeof text === 'string' ? text : '';
  const refused = body.match(/^\d+ \w+\(.*\) (?:→ \d+ )?(?:refused|stopped) [A-Z_]+/gm) ?? [];
  const notDone = body.match(/^\w+ .* -> not done/gm)?.filter(line => !/^waitFor/.test(line)) ?? [];
  const ended = refused.length === 0 && notDone.length === 0 && !/call failed/.test(body);
  const stopped = expect !== 'end' && refused.length === 1 && refused[0].includes(expect.stop);
  return { done: expect === 'end' ? ended : stopped,
    refused: refused.map(line => line.slice(0, 160)), notDone: notDone.map(line => line.slice(0, 160)),
    ms: Number.isFinite(ms) && ms >= 0 ? ms : null };
}

// Offline: each cell parses as straight-line awaited calls on the app handle, calls only public methods, and has
// a page the kit serves (or the kit's TextEdit scratch document).
export function dryRun(print = console.log) {
  const methods = new Set(['click', 'setValue', 'pressKey', 'typeText', 'getAXState', ...VERB_NAMES]);
  const problems = [];
  for (const cell of CELLS) {
    const { ast, error } = parseCell(probeCode(cell));
    if (error) { problems.push(`${cell.id}: parse ${error}`); continue; }
    const calls = [...probeCode(cell).matchAll(/\bapp\.(\w+)\(/g)].map(match => match[1]);
    for (const method of calls) if (!methods.has(method)) problems.push(`${cell.id}: ${method} is not a public method`);
    if (!ast.body.length) problems.push(`${cell.id}: empty`);
    if (cell.page !== null && !/^http:\/\/127\.0\.0\.1:54(?:13|20)\//.test(cell.page)) problems.push(`${cell.id}: page ${cell.page}`);
    print(`${cell.id.padEnd(22)} ${cell.app.padEnd(20)} ${calls.length} calls, ${cell.inputs} inputs · ${cell.source}`);
  }
  for (const problem of problems) print('PROBLEM ' + problem);
  print(problems.length ? 'dry run: problems' : `dry run: ${CELLS.length} cells ready; live: see lanes160/gcell1-REPORT.md "Probe step"`);
  return problems.length === 0;
}

if (isMainModule(import.meta.url)) {
  if (process.argv.includes('--dry-run')) process.exitCode = dryRun() ? 0 : 1;
  else {
    console.error('cell-probe: --dry-run only. The live run is a mechanism set in the gprobe1 kit (gcell1 REPORT).');
    process.exitCode = 2;
  }
}
