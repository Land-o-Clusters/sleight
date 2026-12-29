import { macDriverRole } from './roles.mjs';

export const FIELD_RECEIVER_METHODS = Object.freeze(['setValue', 'typeText', 'pressKey', 'paste']);
const nameKeys = ['title', 'fieldLabel', 'identifier'];
const descriptiveKeys = ['description', 'placeholder', 'help'];
const validLabels = (labels, limit, role) => Array.isArray(labels) && labels.length <= limit &&
  labels.every(row => typeof row === 'string' && row.length <= 16384 && !/[\r\n\t]/.test(row) && role(row));

export function validFieldReceiver(receiver) {
  if (!receiver || typeof receiver !== 'object' || Array.isArray(receiver)) return false;
  if (typeof receiver.sameReceiver !== 'boolean') return false;
  const keys = Object.keys(receiver);
  if (receiver.kind === 'other') return keys.length === 2;
  return receiver.kind === 'field' && validLabels(receiver.precedingLabels, 3, row => /^text(?: |$)/.test(row)) &&
    validLabels(receiver.ancestorLabels, 12, macDriverRole) &&
    keys.every(key => ['kind', 'sameReceiver', 'precedingLabels', 'ancestorLabels'].includes(key) ||
      (nameKeys.includes(key) || descriptiveKeys.includes(key)) &&
        typeof receiver[key] === 'string' && receiver[key].length <= 16384);
}

