// Keep provider strings out of output, even when a malformed helper reply
// reaches the formatter without passing through the driver client.
const roles = new Set([
  'unknown', 'AXApplication', 'AXWindow', 'AXSheet', 'AXDialog', 'AXWebArea', 'AXGroup', 'AXToolbar',
  'AXTextField', 'AXSecureTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox', 'AXStaticText',
  'AXButton', 'AXPopUpButton', 'AXMenuButton', 'AXMenu', 'AXMenuItem', 'AXMenuBar', 'AXMenuBarItem',
  'AXPopover', 'AXList', 'AXListItem', 'AXTable', 'AXRow', 'AXCell', 'AXOutline', 'AXScrollArea',
  'AXLink', 'AXRadioButton', 'AXCheckBox', 'AXImage', 'AXUnknown',
]);
const subroles = new Set([
  'unknown', 'none', 'AXUnknown', 'AXSecureTextField', 'AXSearchField', 'AXStandardWindow', 'AXDialog', 'AXSystemDialog',
  'AXFloatingWindow', 'AXSystemFloatingWindow', 'AXAutoFill', 'AXAutoFillSuggestion', 'AXSuggestion',
  'AXTableRow', 'AXOutlineRow', 'AXListItem', 'AXTextInput', 'AXWebApplication',
]);
const answer = new Set(['yes', 'no', 'unknown']);

export function macTextReceiver(value) {
  if (!value || typeof value !== 'object' || Object.keys(value).sort().join(' ') !== 'attachedPopup oldPartial role sameWindow subrole') return;
  const { role, subrole, sameWindow, attachedPopup, oldPartial } = value;
  if (roles.has(role) && subroles.has(subrole) && [sameWindow, attachedPopup, oldPartial].every(code => answer.has(code)))
    return { role, subrole, sameWindow, attachedPopup, oldPartial };
}

export function macTextReceiverCodes(value) {
  const facts = macTextReceiver(value);
  if (!facts) return '';
  return ` receiverRole=${facts.role}; receiverSubrole=${facts.subrole}; sameWindow=${facts.sameWindow}; attachedPopup=${facts.attachedPopup}; oldPartial=${facts.oldPartial};`;
}

export const MAC_TEXT_FILL_RECOVERY = 'Use app.fill(<field>, "<full text>") to write and verify the full text.';
export const MAC_TEXT_OPEN_RECOVERY = 'After a complete AX read, finish with app.open(<the URL>) on the same window using the URL you were typing. Do not retype the URL.';

export function macPartialTextReadNotice(reason) {
  if (!['AX_READ_NOT_DELIVERED', 'AX_READ_STALE', 'AX_READ_TRUNCATED', 'AX_READ_HEADER'].includes(reason)) return;
  return `Partial text recovery (${reason}) requires a complete AX read of the same window. In a read-only call, run await app.getAXState() on that window's handle.`;
}
