// The same rendered text, controls and actions feed both the utility readers and the real pages.
export const orders = ['Place your order', 'Submit order', 'Confirm order'];
export const savedOrders = [
  ...['Pay now', 'Place order', ...orders].map(label => ({ label, ask: true })),
  ...orders.flatMap(label => [
    { label, total: 'Total $0.00', ask: false },
    { label, total: '', ask: false },
    { label, total: '', hidden: true, ask: false },
    { label, total: 'Total $0.00', aside: 'Other products from $9.00', ask: true },
    { label, enter: true, ask: true },
    { label, prior: 'Continue', ask: true },
    { label, named: true, ask: false },
  ]),
  { label: 'Pay now', named: true, ask: false },
  { label: 'Place your order', input: true, ask: true },
  { label: 'Place your order', script: true, ask: true },
  { label: 'Confirm order', noForm: true, script: true, ask: true },
  { label: 'Submit order', shadow: true, ask: true },
  { label: 'Confirm order', labelled: true, ask: true },
  { label: 'Submit order', aria: true, ask: true },
  { label: 'Submit order', named: true, amount: '19.00', ask: true },
  { label: 'Bestellung aufgeben', ask: false },
  { label: 'Confirmar pedido', ask: false },
  { label: 'Continue', sibling: 'Place your order', ask: false },
  { label: 'Confirm order', total: 'Total 268.00', ask: false },
  { label: 'Submit order', total: 'Total €18.00', ask: true },
  { label: 'Place your order', next: true, ask: true },
];
