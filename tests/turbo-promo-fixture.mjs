// Model the pinned utility world's last AI read and fresh name/role functions.
export function snapshotButtons(form, apply, pay, field, name, role = 'button') {
  const refs = new Map();
  for (const [node, ref] of [[apply, 'e5'], [pay, 'e3']]) {
    node._ariaRef = { ref, role: 'button', name: node === apply ? name : node.textContent };
    refs.set(node, ref);
  }
  apply.snapshot = { _lastAriaSnapshotForQuery: { refs }, utils: {
    getAriaRole: node => node === apply ? role : 'button',
    getElementAccessibleNameText: node => node === apply ? name : node.textContent,
  } };
  form.elements = form.querySelectorAll().filter(n => ['button','input'].includes(n.localName));
  field.form = form;
  apply.ownerDocument = pay.ownerDocument;
  pay.ownerDocument.documentElement = { clientWidth: 800, clientHeight: 600 };
  for (const node of [apply, pay]) node.contains = other => node === other || other?.parent === node;
}

// Model frame-owned CDP handles separately from the names in the AI snapshot.
export function chromeConnection(utility, names) {
  const client = { async _sendMayFail(method, { objectId, fetchRelatives }) {
    if (method !== 'Accessibility.getPartialAXTree' || fetchRelatives !== false) throw Error(method);
    const value = names(objectId);
    return { nodes: value ? [{ ignored: false, role: { value: value.role ?? 'button' }, name: { value: value.name ?? value } }] : [] };
  } };
  const frame = { utilityContext: async () => utility, _page: { delegate: { _sessionForFrame: () => ({ _client: client }) } } };
  const previous = utility.evaluateExpressionHandle;
  utility.evaluateExpressionHandle = async (source, options, args) => source.includes('function laterButton(')
    ? { _frame: frame, _objectId: args[1], dispose: async () => {} } : previous(source, options, args);
  return { toImpl: () => ({ _frame: frame, _objectId: 'apply' }) };
}
