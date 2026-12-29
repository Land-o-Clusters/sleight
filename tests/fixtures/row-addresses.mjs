import assert from 'node:assert/strict';

// Object slots start at zero for the window. A fixture that moves or replaces
// objects supplies their original slots in new order, allocating past the end.
// Only the real driver client turns the wire vector into this parent-only symbol.
export const slots = text => Array.from(text.matchAll(/^\t*\d+ /gm), (_, i) => i);
export function addresses(text, order = slots(text)) {
  assert.equal(order.length, slots(text).length, 'one object per numbered line');
  assert.equal(order[0], 0, 'the window is first');
  assert.equal(new Set(order).size, order.length, 'distinct fixture objects');
  const keys = order.map(slot => slot + 1);
  return { [Symbol.for('sleight.rowKeys')]: () => [keys] };
}

// The editor fixtures have a status and a fixed bank of buttons. Neither a
// value change nor loss of a button's printed ID replaces the control.
export function editorAddresses(text) {
  const order = slots(text);
  const at = /^\t(\d+) button (?:Inserted|New), ID: (?:inserted|new)$/m.exec(text);
  if (at) order.splice(Number(at[1]), 0, order.pop());
  // Tail existed before New was inserted above it.
  if (text.includes('\t33 text New\n\t34 button Tail')) order.splice(33, 0, order.pop());
  return addresses(text, order);
}

// The score reveals four new nodes before the paragraph at 173. No moves
// during radio, focus, reference field or rating changes. No moves on readback.
export function surveySlots(text) {
  const order = slots(text);
  if (/^\t+176 text entry area \((?:focused, )?settable\) What do you like most\?/m.test(text))
    order.splice(173, 0, ...order.splice(-4));
  return order;
}
export function surveyRead(read) {
  return { ...read, ...addresses(read.text, surveySlots(read.text)) };
}

// Fixed banks in driver doubles keep their objects when values or flags change.
// Mocks that insert, remove or replace controls can supply an explicit order.
export const objectKeys = text => slots(text).map(i => i + 1);
export function keyedRead(read) {
  if (!read?.text || read[Symbol.for('sleight.rowKeys')] || !/^0 /m.test(read.text)) return read;
  return { ...read, ...addresses(read.text) };
}
export function printedRow(text, position) {
  return Number(text.match(/^\t*\d+ /gm)?.[position]) || position;
}

// Cache the printed numbers in the same REPL that will issue the actions.
export const readNumbers = String.raw`var nums = (await app.getAXState({emit:false,disableDiffing:true})).match(/^\t*\d+ /gm).map(Number);`;
