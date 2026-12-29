import { DRIVER_ACTION_METHODS } from './protocol.mjs';

export const MAC_TICKET_METHODS = Object.freeze([...DRIVER_ACTION_METHODS, 'stuckMenuEscape', 'recoverMenuBelief']);
export const MAC_INPUT_TICKET_REFUSAL = 'This input did not pass the input gate. Nothing was sent.';

export const macInputTicketError = () => Object.assign(Error(MAC_INPUT_TICKET_REFUSAL), {
  code: 'MAC_SAFETY_UNAVAILABLE', parentSafety: true, delivery: 'not-sent', retry: 'safe', step: 'input-ticket',
});

// Known read operations are exempt. An unknown operation on an input script
// still needs a ticket so adding an operation cannot silently bypass the gate.
export function localToolChangesInput(params) {
  const [script, payload] = Array.isArray(params?.args) ? params.args : [];
  switch (script) {
    case 'select-window.js':
    case 'gxw1-text-move':
    case 'drag.js':
      return true;
    case 'stuck-escape.js': return payload?.op !== 'check';
    case 'open-file-window.js': return payload?.op !== undefined;
    case 'menubar.js': return !['apps', 'notifications'].includes(payload?.op);
    case 'front-restore.js': return !['begin', 'arm'].includes(payload?.action);
    case 'app-health.js':
    case 'keyboard-taps.js':
      return false;
    default: return true;
  }
}
