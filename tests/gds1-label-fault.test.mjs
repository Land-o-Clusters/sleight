import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CORE_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { fault, field, batch, semantic, refuse, names, gdsHarness } from './helpers/gds1-native.mjs';
import { replaceOnce } from './helpers/replace-once.mjs';

// Only the separate broken build reads this selector. Each invocation gets a
// fresh process and one mutation. Keep both edits of case 6 on the same switch.
function labelMutants(source) {
  const edit = (before, after) => { source = replaceOnce(source, before, after); };
  const rule = 'name == "AXDescription" && role as? String == "AXTextArea" && code == -25200';
  edit(rule, `switch gdsMutation {
    case "revert": return false
    case "role": return name == "AXDescription" && code == -25200
    case "code": return name == "AXDescription" && role as? String == "AXTextArea"
    case "retained": return name == "AXDescription" && (role as? String ?? "AXTextArea") == "AXTextArea" && code == -25200
    default: return ${rule}
    }`);
  const optional = 'guard optionalErrors.contains(name) else { return false }';
  edit(optional, 'if gdsMutation == "retained" && name == kAXRoleAttribute { return true }; ' + optional);
  edit('permitsFailure(name, role: result[kAXRoleAttribute],',
    'permitsFailure(name, role: result[kAXRoleAttribute] ?? (gdsMutation == "caller" ? fake[kAXRoleAttribute] : nil),');
  edit('strict: checkLabels && element.role == kAXButtonRole', 'strict: gdsMutation != "button" && checkLabels && element.role == kAXButtonRole');
  const labels = 'target.attributes([kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute], request: request, strict: true, optionalErrors: [kAXDescriptionAttribute])';
  const strict = 'target.attributes([kAXTitleAttribute, kAXDescriptionAttribute], request: request, strict: true)';
  for (const [selector, loop] of [['menu', 'menuLineage ?? [node]'], ['lineage', 'lineage.dropLast()']]) {
    const anchor = new RegExp('(' + RegExp.escape(`for target in ${loop} {`) + '\\s+let labels = try )' + RegExp.escape(labels));
    edit(anchor, `$1gdsMutation == "${selector}" ? ${strict} : ${labels}`);
  }
  return source + '\nvar gdsMutation: String { config["gdsMutation"] as! String }\n';
}

// Core batch, keyboard, sampler and pointer rules remain green under either
// semantic policy. Mutants run once, under the accepted counterfactual.
for (const semanticOptional of [false, true]) test('GDS1 core rules with semantic opt-in ' + semanticOptional,
  { skip: process.platform !== 'darwin', timeout: 1200000 }, async t => {
  const { root, run, compile } = await gdsHarness(t, { semanticOptional });

  await t.test('caught fault emits no diagnostic', () => assert.equal(run({ mode: 'caught' }).ok, true));
  await t.test('case 1 slot rule: measured TextEdit description is absent in opted-in batches', () => {
    const rows = [false, true].map(live => {
      const { ok, attributes, code, ax, attribute } = run(batch({}, { live }));
      return ok ? { live, ok, attributes } : { live, ok, code, ax, attribute };
    });
    assert.deepEqual(rows, [false, true].map(live => ({ live, ok: true, attributes: { AXRole: 'AXTextArea' } })));
  });
  await t.test('case 2: all single-line roles refuse', () => {
    for (const AXRole of ['AXTextField', 'AXComboBox', 'AXSearchField']) {
      refuse(run(semantic({ AXRole })));
      for (const live of [false, true]) refuse(run(batch({ AXRole }, { live })));
    }
  });
  // D157 (strip1a) deleted the cannot-complete reread pause, so every code refuses without one.
  await t.test('case 3: other AXDescription errors stay strict', () => {
    for (const code of [-25204, -25201, -25211]) {
      const row = run(semantic({ AXDescription: fault(code) })); refuse(row);
      assert.equal(row.pauses, 0);
      for (const live of [false, true]) refuse(run(batch({ AXDescription: fault(code) }, { live })));
    }
  });
  await t.test('case 6: faulting AXRole cannot borrow retained role', () => {
    for (const live of [false, true]) refuse(run(batch({ AXRole: fault(-25200), retainedRole: 'AXTextArea' }, { live })));
  });
  await t.test('case 7 and rule 3: no same-batch role or no opt-in stays strict', () => {
    for (const live of [false, true]) {
      refuse(run(batch({}, { live, names: ['AXTitle', 'AXDescription'] })));
      refuse(run(batch({}, { live, optional: [] })));
    }
  });
  await t.test('case 11: every other strict slot refuses', () => {
    for (const name of ['AXTitle', 'AXHelp', 'AXPlaceholderValue', 'AXIdentifier', 'AXValue', 'AXSelectedTextRange', 'AXParent', 'AXEnabled']) {
      for (const live of [false, true]) refuse(run(batch({ [name]: fault(-25200) }, { live, names: [...names, name] })));
    }
  });
  await t.test('case 12: whole batch failure stays strict', () => {
    for (const AXRole of ['AXTextArea', 'AXTextField', 'AXButton']) refuse(run(batch({ AXRole }, { live: true, batchError: -25200 })));
  });
  // D157 (strip2 F5): typing reads no field names, so a PIN name or a name fault neither refuses nor stops the send.
  await t.test('case 13 and rule 7: keyboard typing reads no names and types despite name faults', () => {
    const slots = ['AXTitle', 'AXDescription', 'AXIdentifier', 'AXHelp', 'AXPlaceholderValue'];
    const typed = row => { assert.equal(row.ok, true, JSON.stringify(row)); assert.deepEqual(row.sends, ['typeText']); };
    typed(run({ mode: 'keyboard', field: field() }));
    typed(run({ mode: 'keyboard', field: field({ AXHelp: 'PIN' }) }));
    typed(run({ mode: 'keyboard', field: field({ AXRole: 'AXTextField' }) }));
    for (const name of slots) {
      const other = name === 'AXPlaceholderValue' ? 'AXHelp' : 'AXPlaceholderValue';
      typed(run({ mode: 'keyboard', field: field({ [name]: fault(-25204), [other]: 'PIN' }) }));
    }
    for (const code of [-25200, -25204, -25211]) typed(run({ mode: 'keyboard', field: field({ AXDescription: fault(code) }) }));
  });
  await t.test('case 14: the sampler treats password labels and name faults as plain fields', () => {
    assert.equal(run({ mode: 'sampler', field: field({ AXPlaceholderValue: 'passcode' }) }).secure, false);
    assert.equal(run({ mode: 'sampler', field: field({ AXRole: 'AXTextField' }) }).secure, false);
    assert.equal(run({ mode: 'sampler', field: field() }).secure, false);
  });
  await t.test('case 15: button description fault cannot hide Copy', () => {
    for (const live of [false, true]) refuse(run(batch({ AXRole: 'AXButton' }, { live })));
    refuse(run(semantic({ AXRole: 'AXButton' }, { method: 'click', args: [2] })));
    assert.equal(run(semantic({}, { method: 'click', args: [2] })).ok, true, 'multiline pointer reads keep their existing policy');
  });
  await t.test('GINT17 b: coordinate drag accepts the recorded TextEdit description fault and keeps other slots strict', () => {
    const attempt = extra => semantic(extra, { coordinate: true, method: 'drag', args: [[10, 10], [90, 90]] });
    const row = run(attempt({})); assert.equal(row.ok, true, JSON.stringify(row)); assert.equal(row.coordinateAccepted, true);
    assert.deepEqual(row.sends, [], 'only the coordinate admission guard ran');
    for (const extra of [{ AXRole: 'AXButton' }, { AXRole: 'AXTextField' }, { AXDescription: fault(-25204) }, { AXTitle: fault(-25200) }])
      refuse(run(attempt(extra)));
  });
  // D157 (strip1a) deleted the capture guard that used to refuse after this label check.
  await t.test('GINT17 b: coordinate menu lineage passes the TextEdit label check', () => {
    const row = run(semantic({}, { coordinate: true, method: 'click', args: [[10, 10]], actionParent: { AXRole: 'AXMenu' } }));
    assert.equal(row.ok, true, JSON.stringify(row)); assert.equal(row.coordinateAccepted, true); assert.deepEqual(row.sends, []);
  });
  await t.test('GINT17 b: coordinate admission uses the real native client and production context', async () => {
    for (const [index, extra] of [{}, { AXRole: 'AXButton' }, { AXDescription: fault(-25204) }].entries()) {
      const path = join(root, `rpc-coordinate-${index}.json`);
      await writeFile(path, JSON.stringify({ ...semantic(extra, { method: 'drag', args: [[10, 10], [90, 90]] }), mode: 'rpc', coreMethods: DRIVER_CORE_METHODS }));
      const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState', 'fixtureCoordinateCheck'],
        prepare: async () => ({ status: 'ready', spawn: ({ nonce }) => spawn(join(root, 'production'), [path],
          { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] }) }) });
      try {
        const identity = { windowId: '7', processStart: 'start' }, tree = await client.request('getAXState', identity);
        const attempt = () => client.request('fixtureCoordinateCheck', { ...identity, readId: tree.readId, args: [[10, 10], [90, 90]] });
        if (index === 0) assert.equal((await attempt()).coordinateAccepted, true);
        else await assert.rejects(attempt, { code: 'AX_UNAVAILABLE', delivery: 'not-sent' });
      } finally { await client.close(); }
    }
  });
  await t.test('case 16 keyboard limit predates the semantic opt-in', () => {
    assert.equal(run({ mode: 'keyboard', field: field() }).ok, true);
  });
  if (!semanticOptional) return;
  const broken = await compile('label-mutants', labelMutants);
  const mutants = [
    ['GINT17 c mutant restores permissive numbered-button labels', 'button', () => semantic({ AXRole: 'AXButton' }, { method: 'click', args: [2] }), row => { try { refuse(row); return true; } catch (error) { if (!(error instanceof assert.AssertionError)) throw error; return false; } }],
    ['GINT17 b mutant restores strict role-free coordinate menu labels', 'menu', () => semantic({}, { coordinate: true, method: 'click', args: [[10, 10]], actionParent: { AXRole: 'AXMenu' } }), row => row.ok === true && row.coordinateAccepted === true],
    ['GINT17 b mutant restores strict role-free coordinate lineage labels', 'lineage', () => semantic({}, { coordinate: true, method: 'drag', args: [[10, 10], [90, 90]] }), row => row.ok === true && row.coordinateAccepted === true],
    ['case 1 mutant reverts rule 1', 'revert', () => batch(), row => row.ok === true],
    ['case 2 mutant drops role condition', 'role', () => batch({ AXRole: 'AXTextField' }), row => row.ok === false],
    ['case 3 mutant permits any code', 'code', () => batch({ AXDescription: fault(-25204) }), row => row.ok === false],
    ['case 6 mutant borrows retained role after AXRole fault', 'retained', () => batch({ AXRole: fault(-25200), retainedRole: 'AXTextArea' }), row => row.ok === false],
    ['case 7 mutant accepts caller role without batch role', 'caller', () => batch({}, { names: ['AXTitle', 'AXDescription'] }), row => row.ok === false],
  ];
  for (const [name, gdsMutation, config, invariant] of mutants) await t.test(name, () => {
    assert.equal(invariant(run(config())), true, 'production control');
    assert.equal(invariant(broken({ ...config(), gdsMutation: 'none' })), true, 'disabled selector control');
    const changed = broken({ ...config(), gdsMutation });
    assert.equal(invariant(changed), false, 'mutant must violate the case');
    if (['menu', 'lineage', 'revert'].includes(gdsMutation)) refuse(changed);
    else assert.equal(changed.ok, true, JSON.stringify(changed));
    if (gdsMutation === 'button') assert.deepEqual(changed.sends, ['click']);
  });
});
