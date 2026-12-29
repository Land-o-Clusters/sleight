import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileReplay } from './replay-build.mjs';
import { macDriverReplaySource, recordSemanticSelectionWrite, recordSemanticValueWrite } from './ggate-replay-source.mjs';
import { trackTemp } from '../../scripts/temp-leftovers.mjs';

const fault = code => ({ axError: code });
// Recorded shape: tmp-keep-20261115/gte1-selftest-textedit.json, field batch site
// 2004: description -25200, title -25205, help -25212. Values and setter
// responses below are inert controls, not a claim of a live delivery.
const field = extra => ({ AXRole: 'AXTextArea', AXDescription: fault(-25200), AXTitle: fault(-25205), AXHelp: fault(-25212), ...extra });
const frame = { x: 0, y: 0, width: 100, height: 100 };
const fixture = extra => ({
  apps: [{ id: 'test.fake', name: 'Fixture', pid: 42, processStart: 'start' }],
  windows: [{ windowId: '7', pid: 42, processStart: 'start', app: 'Fixture', title: 'Fixture', bounds: frame, onScreen: true, layer: 0, hidden: false }],
  trees: { 7: { AXRole: 'AXWindow', AXTitle: 'Fixture', AXMinimized: false, AXFullScreen: false, frame, children: [{ AXRole: 'AXGroup', frame, children: [
    { ...field(), frame, AXValue: 'abc old xyz', AXSelectedTextRange: [4, 3], AXFocused: true, AXEnabled: true, ...extra },
  ] }] } },
});
const names = ['AXRole', 'AXDescription'];
const batch = (extra = {}, options = {}) => ({ mode: 'batch', field: field(extra), names, optional: ['AXDescription'], ...options });
const semantic = (extra = {}, options = {}) => ({ fixture: fixture(extra), method: 'setValue', args: [2, 'new'], ...options });
const refuse = (row, code = 'AX_UNAVAILABLE') => { assert.equal(row.ok, false, JSON.stringify(row)); assert.equal(row.code, code); assert.deepEqual(row.sends, []); };


// A test-only source variant. Production has no policy flag or new setting.
export function setSemanticDescription(source, enabled) {
  const prefix = 'node.attributes(names, request: request, strict: true, optionalErrors: ';
  const on = prefix + '[kAXSubroleAttribute, kAXDescriptionAttribute])';
  const off = prefix + '[kAXSubroleAttribute])';
  assert.equal(source.split(on).length + source.split(off).length, 3, 'one semantic policy site');
  return source.replace(source.includes(on) ? on : off, enabled ? on : off);
}
export async function gdsHarness(t, { semanticOptional } = {}) {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gds1-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const entry = await readFile(new URL('../fixtures/gds1-label-fault.swift', import.meta.url), 'utf8');
  let source = recordSemanticSelectionWrite(recordSemanticValueWrite(macDriverReplaySource()));
  if (typeof semanticOptional === 'boolean') source = setSemanticDescription(source, semanticOptional);
  // Redirect only DriverNode's transport to a copy of the window AX wrapper.
  // The census keeps its own transport and slot decisions see real error boxes.
  const live = `
func gdsBatch(_ ax: AXUIElement, _ names: CFArray, _ options: AXCopyMultipleAttributeOptions, _ out: UnsafeMutablePointer<CFArray?>) -> AXError {
    if let raw = config["batchError"] as? Int { return AXError(rawValue: Int32(raw))! }
    let field = config["field"] as! DriverObject
    let values: [Any] = (names as! [String]).map { name in
        if let raw = (field[name] as? DriverObject)?["axError"] as? Int {
            var error = AXError(rawValue: Int32(raw))!; return AXValueCreate(.axError, &error)!
        }
        return field[name] ?? NSNull()
    }
    out.pointee = values as CFArray; return .success
}
`;
  const batchCall = 'let status = driverCopyWindowAX(ax, names, sample, &values)';
  const wrapper = /^func driverCopyWindowAX\([\s\S]*?^\}/gm;
  const wrappers = [...source.matchAll(wrapper)];
  assert.equal(wrappers.length, 1, 'one window AX wrapper');
  const transport = 'AXUIElementCopyMultipleAttributeValues(ax, names as CFArray,';
  assert.equal(wrappers[0][0].split(transport).length, 2, 'one system batch transport in the wrapper');
  const inertWrapper = wrappers[0][0].replace('driverCopyWindowAX', 'gdsCopyWindowAX').replace(transport, 'gdsBatch(ax, names as CFArray,');
  assert.equal(source.split(batchCall).length, 2, 'one DriverNode batch entry');
  source = source.replace(batchCall, 'let status = gdsCopyWindowAX(ax, names, sample, &values)');
  source = source.replace('\ndriverMain()\n', `\n${live}\n${inertWrapper}\n${entry}\n`);
  assert.ok(!source.includes('\ndriverMain()\n'));
  const compile = async (label, transform = s => s) => {
    const path = join(root, `${label}.swift`), binary = join(root, label);
    await writeFile(path, transform(source));
    compileReplay(path, binary);
    return config => {
      const out = spawnSync(binary, [], { input: JSON.stringify(config) + '\n', encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 65536 });
      assert.equal(out.status, 0, out.stderr);
      const row = JSON.parse(out.stdout);
      if (config.method === 'setValue' && row.ok && row.result?.valueReadback === 'matched') {
        assert.deepEqual(JSON.parse(out.stderr), {
          event: 'fill-readback', version: 1, call: 1, grant: 0, samples: [2], verdict: 1,
        });
      } else {
        assert.equal(out.stderr, '', 'caught faults must not report a refusal');
      }
      return row;
    };
  };
  const run = await compile('production');
  return { root, run, compile };
}
export { fault, field, batch, semantic, refuse, names };
