// Canonicalize engine spellings before the existing Glide admission checks.
const commandNames = new Set(['super', 'cmd', 'command']);
const numberText = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const windowNumber = value => typeof value === 'string' && /^[1-9]\d*$/.test(value) ||
  Number.isSafeInteger(value) && value > 0;

export function engineSurface(method, args, deliveredLine) {
  const [target, value] = args;
  const object = target && typeof target === 'object' && !Array.isArray(target);
  if (method === 'pressKey' && args.length === 1 && typeof target === 'string') {
    const chord = target.replace(/(^|\+)opt(?=\+)/gi, '$1alt');
    // Shortcut letters name keys. Looking up the capital in the layout would add Shift.
    if (!/(?:^|\+)(?:cmd|command|super|meta|ctrl|control|alt|option)(?:_[lr])?\+/i.test(chord)) return [chord];
    return [chord.replace(/\+(\p{Lu})$/u, (suffix, letter) => {
      const lower = letter.toLowerCase();
      return [...lower].length === 1 ? '+' + lower : suffix; // The driver takes one scalar.
    })];
  }
  if (method === 'getApp' && object) {
    const keys = Object.keys(target);
    if (keys.length === 1 && keys[0] === 'windowId') return args;
    const windowKeys = keys.filter(key => key === 'windowNumber' || key === 'windowId');
    if (windowKeys.length === 1 && keys.every(key => ['app', 'windowId', 'windowNumber'].includes(key)) &&
        (!Object.hasOwn(target, 'app') || typeof target.app === 'string' && target.app.trim()) &&
        windowNumber(target[windowKeys[0]])) {
      return [{ windowId: String(target[windowKeys[0]]), ...Object.hasOwn(target, 'app') ? { app: target.app } : {} }, ...args.slice(1)];
    }
  }
  if (method === 'setValue' && args.length === 2 && Number.isSafeInteger(target) &&
      typeof value === 'string' && value.length <= 64 && numberText.test(value) &&
      typeof deliveredLine === 'string' && /^slider \((?:[^)]*?, )?float(?:, [^)]*)?\)(?:[ ,]|$)/.test(deliveredLine) &&
      Number.isFinite(Number(value))) return [target, Number(value)];
  if (method === 'performSecondaryAction' && args.length === 2 && Number.isSafeInteger(target) && value === 'Cancel' &&
      typeof deliveredLine === 'string') {
    const menu = /^menu \((?:[^)]*?, )?expanded(?:, [^)]*)?\)(?:,? |$)/.exec(deliveredLine);
    const advertised = menu && /(?:^|, )Secondary Actions: (.*)$/.exec(deliveredLine.slice(menu[0].length))?.[1]
      .split(', ').filter(label => label.toLowerCase() === 'cancel');
    if (advertised?.length === 1) return [target, advertised[0]];
  }
  if (method === 'click' && args.length === 2 && Number.isSafeInteger(target) &&
      value && typeof value === 'object' && Object.keys(value).length === 1 &&
      (commandNames.has(value.key) || Array.isArray(value.modifiers) && value.modifiers.length === 1 && value.modifiers[0] === 'command')) {
    return [target, { key: 'super' }];
  }
  return args;
}
