// The "Resume sleight?" card (LAWS D209): what it asks, and what Claude is told when it isn't a yes. relay.mjs decides
// when it shows and what a yes does.
import { quoted } from './checked-stop.mjs';
import { isLeaseRead } from './input-lease.mjs';

// inFlight holds a Stop's "tool: title" rows. Claude wrote a js title, so it stays inside one pair of quotes.
export function stoppedStep(inFlight, app) {
  const title = inFlight.filter(row => row.startsWith('js: ')).map(row => row.slice(4).replaceAll('"', "'")).at(0);
  const used = quoted(app, 60).replaceAll('"', "'");
  return title ? ` during "${title}"` : used ? ` while Claude was using ${used}` : '';
}
export const RESTARTED = 'sleight restarted, so it can\'t tell whether you had stopped it.';
export const resumeQuestion = (step, unconfirmed, restarted = false) => 'Resume sleight?\n' + (restarted ? RESTARTED : `sleight was stopped${step}.`) +
  (unconfirmed ? " It couldn't confirm that every key and mouse button was released." : '') +
  ' Allow lets Claude keep using your Mac in this thread. Any other answer keeps sleight stopped.';

export const RESUME_DECLINED = "The user didn't agree to resume sleight, so Stop still holds and this call didn't run. " +
  'Go on without sleight or end your turn. A sleight call in a later turn asks them again.';
export const RESUME_STILL_STOPPED = 'sleight is still stopped, and this call didn\'t run.';
// why: what the relay couldn't prove about the engine that was stopped.
export const RESUME_UNFINISHED = why => `The user agreed to resume, but ${why}, so Stop still holds and this call didn't run. ` +
  'Tell them. A sleight call in a later turn asks them again, or they can start a new thread.';
export const ENGINE_RUNNING = "sleight couldn't confirm that the old engine ended";
export const INPUT_HELD = "sleight couldn't confirm that every key, button and window was released";
export const NEWER_STOP = 'sleight was stopped again in this thread';
export const STOP_LEFT = "sleight: Tell the user that their Stop's file couldn't be removed, so this thread asks \"Resume sleight?\" again after T3 restarts it.";
export const RESUME_READ_FIRST = "The user resumed sleight. This call could act on what you read before the Stop, so it didn't run. " +
  'Read the window again, then act on what it shows now.';

// The card can wait 5 minutes, and an element number or a key press fits only the window Claude last read. So after a yes
// only a call that names all it needs goes on by itself.
export function fitsAfterWait(name, args = {}) {
  if (name === 'js') return isLeaseRead(typeof args.code === 'string' ? args.code : '');
  if (name === 'menu_bar') return args.op === 'apps';
  if (name === 'notifications') return args.op === 'list';
  return ['js_reset', 'select_window', 'open_file'].includes(name);
}
