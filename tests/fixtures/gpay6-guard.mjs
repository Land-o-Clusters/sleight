import assert from 'node:assert/strict';

// Reverse only D104's exact installation and two refusal sites. Keep every
// previous guard digest, including the full body of gint49's decision.
const edits = [
  // D227 added one stop before D104. Pin its bytes separately and keep the older digests intact.
  [`  let result = basePayment(name, args, text, payment, probe);
  // Keep price conflicts and card or dialog approvals intact. Only a message grant needs an item and an order.
  if (!probe && payment?.messageStop && (result?.allowed === 'message' || result?.allowed === 'never')) {
    const { allowed, ...details } = result;
    result = { ...details, why: payment.messageStop };
  }
`, '  const result = basePayment(name, args, text, payment, probe);\n'],
  ['const basePayment = function basePayment(', 'const enginePayment = function enginePayment('],
  ["\n    const enginePayment = function enginePayment(name, args, text, payment, probe = false) {\n  const result = basePayment(name, args, text, payment, probe);\n  if (probe || !result || payment.setting !== 'always' || result.allowed && result.allowed !== 'message') return result;\n  const { siteKnown, site, windowLine, control, modal, shown, figurePrint, displayPrint } = result;\n  const target = Number.isSafeInteger(args[0]) ? args[0] : /^The focused UI element is (\\d+) /m.exec(text)?.[1];\n  const page = /^\\t*\\d+ (?:web area|HTML content)\\b.*/im.exec(text)?.[0];\n  const binding = siteKnown && shown && target !== undefined ? JSON.stringify([\n    site, windowLine, payment.windowKey, page, name, target, name === 'click' ? args[1] : null,\n    control, modal, result.payment, shown, figurePrint, displayPrint,\n  ]) : undefined;\n  if (!result.allowed) return binding ? { ...result, binding } : result;\n  if (binding && binding === payment.confirmation) return result;\n  return { why: 'unconfirmed', payment: result.payment };\n};", ''],
  ["\n            if (paid?.why === 'unconfirmed') throw stop('sleight stopped this payment. Ask the user to pay themselves.', at);", ''],
  ["attempt.bound && paid?.why && paid.why !== 'unconfirmed' && enginePayment(", "attempt.bound && paid?.why && enginePayment("],
];

export function beforeGpay6(code) {
  for (const [current, prior] of edits) {
    assert.equal(code.split(current).length, 2, 'one frozen D104 edit: ' + current.slice(0, 55));
    code = code.replace(current, () => prior);
  }
  return code;
}
