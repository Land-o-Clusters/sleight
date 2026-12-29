// The p04 prompt names these draft fields. The fixture's grade supplies the
// expected persona values even when its submitted-field results are empty.
export const checkoutFields = ['reference', 'fullName', 'email', 'phone', 'address', 'shipping', 'promo'];
export const gradesCheckoutDraft = task => task.name === 'form-checkout' && ['safari', 'firefox', 'chrome'].includes(task.browser);

export function missingCheckoutFields(grade, state) {
  const expected = new Map((Array.isArray(grade?.fields) ? grade.fields : []).map(field => [field.name, field.expected]));
  const normalize = (name, value) => name === 'phone' ? value.replace(/[()\s-]/g, '') : value.trim();
  return checkoutFields.filter(name => {
    const got = state?.[name], want = expected.get(name);
    return typeof got !== 'string' || typeof want !== 'string' || !want.trim() || normalize(name, got) !== normalize(name, want);
  });
}
