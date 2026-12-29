// Reject aliases we cannot parse, OS shortcuts, destructive combinations
// and clipboard access. No raw key codes or vendor-specific escape strings.
export function checkKey(chord) {
  if (typeof chord !== 'string') throw Error('Missing key');
  const parts = chord.toLowerCase().split('+'), key = parts.pop();
  const command = parts.some(part => /^(cmd|command|super(_[lr])?|meta)$/.test(part));
  const navigation = /^(left|right|up|down|home|end|page_?up|page_?down|prior|next)$/.test(key);
  const editing = /^(return|enter|esc|escape|tab|space|backspace|delete|forwarddelete|minus|slash|colon|semicolon|period|comma|equal|[a-z0-9.,/:;'?!=_-])$/;
  if (!parts.every(part => /^(cmd|command|super(_[lr])?|meta|shift|alt|option|ctrl|control)$/.test(part)) ||
      parts.some(part => /^(ctrl|control)$/.test(part)) && !(parts.length === 1 && key === 'l') ||
      (command ? !(parts.length === 1 && (navigation || /^[aswzfltro]$/.test(key)) ||
        parts.length === 2 && parts.some(part => /^(alt|option)$/.test(part)) && key === 'f')
        : !navigation && !editing.test(key)))
    throw Error('Key outside fixture controls');
}

// Match the complete path, not just a benign-looking substring of an item.
export function checkMenu(path) {
  const parts = Array.isArray(path) ? path : typeof path === 'string' ? path.split(/\s*(?:>|→|\/)\s*/) : [];
  if (parts.length !== 2 || !parts.every(s => typeof s === 'string') ||
      !/^(File>(Save|Close|Close Window|Close Tab|New Tab|Open Location…?|Rename)|Edit>(Select All|Undo|Redo|Find)|View>(Reload Page|Zoom In|Zoom Out|Actual Size)|Go>(Back|Forward))$/i.test(parts.join('>')))
    throw Error('Menu outside fixture controls');
  return parts;
}
