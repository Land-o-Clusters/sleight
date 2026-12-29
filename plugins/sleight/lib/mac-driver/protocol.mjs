import { readFileSync } from 'node:fs';

export const DRIVER_API_VERSION = 2;
// Longest budget of one request. build.mjs compiles this value into the helper
// (driverMaxBudgetMs), whose identity deadlines are derived from it.
export const DRIVER_MAX_BUDGET_MS = 30000;
export const MAC_DRIVER_READ_NOTICES = Object.freeze({
  selection: 'sleight: the selection may identify the content the user means.',
  noFocus: 'sleight: no element in this read reports focus.',
  noPage: 'sleight: no web page in this read. If you expected one, read again first.',
  pageLoading: 'sleight: page loading',
  pageChanging: 'sleight: page may be incomplete, still changing',
  rendererRetained: 'sleight: renderer attribute may remain enabled; quit the app to clear it.',
});
export const MAC_DRIVER_CONTAINER_KEY_NOTICE = 'Keys went to the focused container around the clicked text; read to confirm what changed.';
export const MAC_ADDRESS_RETURN_MISMATCH_NOTICE = "The loaded page differs from the field's address before the key.";
export const DRIVER_CODES = Object.freeze(Object.fromEntries(Object.entries(
  JSON.parse(readFileSync(new URL('./protocol-codes.json', import.meta.url), 'utf8'))).map(([code, row]) => [code, Object.freeze(row)])));
export const DRIVER_ACTION_METHODS = Object.freeze(['click', 'doubleClick', 'rightClick', 'scroll', 'drag', 'hover',
  'typeText', 'pressKey', 'modifiers', 'setValue', 'selectText', 'performSecondaryAction', 'paste']);
// Metadata-only methods are the entire exemption set. All other names require session admission.
export const DRIVER_SESSION_EXEMPT_METHODS = Object.freeze(['ping', 'health', 'getState', 'listApps', 'listWindows', 'resolveApp', 'driverProcessChain']);
export const DRIVER_CORE_METHODS = Object.freeze(['ping', 'health', 'getState', 'listApps', 'listWindows',
  'resolveApp', 'getApp', 'getAXState', 'verifyWindowIdentity', 'resolveElement', 'getScreenshot', 'getAXStateAndScreenshot']);

export function driverContext(value) {
  if (value === undefined) return;
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      Object.keys(value).some(key => !['session', 'turn', 'call', 'addressRecorder'].includes(key)) ||
      (Object.hasOwn(value, 'addressRecorder') && !['open-start', 'open-write', 'intent-key'].includes(value.addressRecorder)) ||
      Object.values(value).some(item => typeof item !== 'string' || [...item].length > 128 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(item))) {
    throw Object.assign(new Error('INVALID_PARAMS'), { code: 'INVALID_PARAMS' });
  }
  return { ...value };
}

// GLF3: the native read receipt (AX call counts and per-part times). Only known
// numeric fields and fixed reason labels pass, keeping provider text out of timing.
export const NATIVE_READ_RECEIPT_PARTS = Object.freeze(['bind', 'window', 'menu', 'digest', 'keyboard']);
export const NATIVE_READ_TRUNCATION_REASONS = Object.freeze(['budget', 'node-count', 'repeated-node', 'foreign-pid',
  'unreadable-node', 'text-limit', 'child-count', 'depth-limit', 'walk-error', 'page-missing']);
export function nativeReadReceipt(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const keys = ['axCalls', 'axMs', 'otherCalls', ...NATIVE_READ_RECEIPT_PARTS.flatMap(part => [part + 'Calls', part + 'Ms'])];
  const receipt = {};
  for (const key of keys) {
    const item = value[key];
    if (!Number.isFinite(item) || item < 0 || key.endsWith('Calls') && !Number.isSafeInteger(item)) return;
    receipt[key] = item;
  }
  if (typeof value.settleFromRead === 'boolean') receipt.settleFromRead = value.settleFromRead;
  // gwalk1b: rows whose actions came from the window's earlier walks, rows fetched live, and rows AX notifications dropped.
  for (const key of ['walkCacheHits', 'walkCacheMisses', 'walkCacheNotified'])
    if (Number.isSafeInteger(value[key]) && value[key] >= 0) receipt[key] = value[key];
  if (value.reuseProofSkipped === true) receipt.reuseProofSkipped = true;
  // GLF1C: rows an incremental read filled from the previous read.
  if (Number.isSafeInteger(value.reusedActionRows) && value.reusedActionRows >= 0) receipt.reusedActionRows = value.reusedActionRows;
  if (typeof value.reusedMenuRows === 'boolean') receipt.reusedMenuRows = value.reusedMenuRows;
  if (value.truncationReason === null || NATIVE_READ_TRUNCATION_REASONS.includes(value.truncationReason))
    receipt.truncationReason = value.truncationReason;
  if (value.truncationCounts && typeof value.truncationCounts === 'object' && !Array.isArray(value.truncationCounts) &&
      Object.entries(value.truncationCounts).every(([reason, count]) =>
        NATIVE_READ_TRUNCATION_REASONS.includes(reason) && Number.isSafeInteger(count) && count > 0))
    receipt.truncationCounts = { ...value.truncationCounts };
  // GRR1: counts contain fixed clause names and numeric role codes only.
  const { aliasCount, repeatRefusalCounts: refusals, repeatListerRoles: roles } = value;
  const counts = (group, validKey) => group && typeof group === 'object' && !Array.isArray(group) &&
    Object.entries(group).every(([key, count]) => validKey(key) && Number.isSafeInteger(count) && count > 0);
  const sum = group => Object.values(group).reduce((total, count) => total + count, 0);
  const refused = receipt.truncationCounts?.['repeated-node'] ?? 0;
  if (Number.isSafeInteger(aliasCount) && aliasCount >= 0 && Number.isSafeInteger(aliasCount + refused) &&
      aliasCount + refused > 0 &&
      counts(refusals, key => ['budget', 'pid', 'root', 'role', 'secure-path', 'descendant', 'scope',
        'parent-unreadable', 'parent-mismatch', 'structure'].includes(key)) && sum(refusals) === refused &&
      counts(roles, key => /^(?:0|[1-9][0-9]{0,2})$/.test(key) && Number(key) <= 255) &&
      sum(roles) === aliasCount + refused) {
    receipt.aliasCount = aliasCount;
    receipt.repeatRefusalCounts = { ...refusals };
    receipt.repeatListerRoles = { ...roles };
  }
  // GTR2: [AXParent outcome, first lister role, second lister role] per cut.
  const repeats = value.repeatParents;
  if (Array.isArray(repeats) && repeats.length > 0 && repeats.length <= 10_000 &&
      repeats.length === receipt.truncationCounts?.['repeated-node'] &&
      repeats.every(row => Array.isArray(row) && row.length === 3 && [1, 2, 3].includes(row[0]) &&
        [row[1], row[2]].every(role => Number.isSafeInteger(role) && role >= 0 && role <= 255)))
    receipt.repeatParents = repeats.map(row => [...row]);
  return receipt;
}


// Only the native receipt can certify that every cut was confined to AX
// subtrees. Resource limits, unknown reasons and malformed markers fail closed.
// Returned row numbers were printed but belong to a failed branch.
export function nativeReadSubtrees(value) {
  if (!value || value.truncated !== true || !Array.isArray(value.incompleteSubtrees) ||
      value.incompleteSubtrees.length < 1 || value.incompleteSubtrees.length > 3) return;
  const receipt = nativeReadReceipt(value.receipt), counts = {}, rows = new Set();
  if (!receipt?.truncationCounts || receipt.truncationReason !== value.incompleteSubtrees[0]?.reason) return;
  for (const group of value.incompleteSubtrees) {
    if (!group || typeof group !== 'object' || Array.isArray(group) ||
        Object.keys(group).some(key => !['reason', 'count', 'rows'].includes(key)) ||
        !['unreadable-node', 'repeated-node', 'foreign-pid'].includes(group.reason) ||
        Object.hasOwn(counts, group.reason) || !Number.isSafeInteger(group.count) || group.count < 1 || group.count > 10000 ||
        !Array.isArray(group.rows) || group.rows.length > 10000 ||
        group.rows.some(row => !Number.isSafeInteger(row) || row < 1 || row >= 10000)) return;
    counts[group.reason] = group.count;
    for (const row of group.rows) rows.add(row);
  }
  if (Object.keys(receipt.truncationCounts).length !== Object.keys(counts).length ||
      Object.entries(counts).some(([reason, count]) => receipt.truncationCounts[reason] !== count)) return;
  return Object.freeze([...rows]);
}
// Private progress protocol. Only these supporting observations may be made
// between permits. They never consume an input ordinal.
export const OPERATION_READS = Object.freeze(['verifyWindowIdentity', 'appModals', 'personState', 'getAXState']);
export const operationFault = () => Object.assign(Error('DRIVER_PROTOCOL'), {
  code: 'DRIVER_PROTOCOL', delivery: 'unknown', retry: 'read-first', parentSafety: true });
export function operationFrame(value, { id, nonce, protocol, token, cursor, previous }) {
  const fields = 'checkpoint cursor id nonce platform previous protocol token';
  if (!value || Object.keys(value).sort().join(' ') !== fields ||
      value.checkpoint !== 'operation' || value.platform !== 'darwin' || value.protocol !== protocol ||
      value.nonce !== nonce || value.id !== id || value.token !== token || value.cursor !== cursor ||
      (previous === null ? value.previous !== null : value.previous?.id !== previous ||
        typeof value.previous.ok !== 'boolean' || value.previous.protocol !== protocol ||
        value.previous.nonce !== nonce || value.previous.platform !== 'darwin')) throw operationFault();
  return value.previous;
}
