// What a person does after an answer, for tests/approvalcheck.test.mjs: each story plays one order of events in a session of its
// own, against the same real relay, engines and list files as the search. The rules are those of approvalcheck-rules.mjs.
// A story returns early where it can't be told: nothing asked, or this host answers by itself.
import { settle } from './approvalcheck-world.mjs';

const TOOLS = ['open_file', 'drag', 'menu_bar', 'select_window'];
const T3 = c => c.host === 't3-claude', MOD = c => ['terminal', 'bridge'].includes(c.host);
const PLAIN = c => c.app !== 'terminal' && c.asking !== 'notifications';
// What T3 keeps for the thread: access to an app, never a warning's app, a card of unknown risk, or the engine's window choice.
export const lasts = c => PLAIN(c) && (c.engine === 'Glide' || c.asking !== 'select_window' && c.risk !== 'unknown');

const shown = world => world.surfaces.find(s => s.open);
// Nobody reads a card and answers it faster than this (T3's recorded answers), and a host that answers alone does.
export const READING_MS = 2200;
async function answer(world, choice) { await world.clock.advance(READING_MS); shown(world)?.press(choice); await settle(); await world.saved(); }
// The first question, and a yes to it. False where the app isn't in use after it, also not on the next request.
async function allow(world, risk) {
  await world.ask(undefined, undefined, risk);
  if (shown(world)) await answer(world, 'accept');
  if (!world.presses.some(p => p.choice === 'accept')) return false;
  if (!world.reached.length) await world.ask(undefined, undefined, risk);
  world.engineForgets?.();
  return world.reached.length > 0 && !shown(world);
}
// A no to another question about the same app. Glide asks once per app, and again only for another signer's program with its ID.
async function refuse(world, c, violate) {
  if (world.replace) {
    const before = world.reached.length;
    world.replace(true); await world.ask();
    if (!shown(world)) { if (world.reached.length > before) violate(3, 'a program of another signer gets in with an older yes'); return false; }
    await answer(world, 'decline'); world.replace(false);
    return true;
  }
  for (const [asking, risk] of [['getApp', 'high'], ['open_file'], ['drag'], ['menu_bar']]) {
    if (asking === c.asking && (asking !== 'getApp' || c.risk === 'high')) continue;
    await world.ask(undefined, asking, risk);
    if (shown(world)) { await answer(world, 'decline'); return true; }
  }
  return false; // nothing else about it is asked, so there is nothing to say no to
}
// One more request. used: the app was reached and nobody was asked. asked: a question opened.
async function again(world, asking, risk) {
  world.engineForgets?.(); // the real engine asks before each action, whatever it was told
  const before = [world.reached.length, world.surfaces.length], call = await world.ask(undefined, asking, risk);
  const asked = world.surfaces.length > before[1];
  return { call, asked, used: world.reached.length > before[0] && !asked };
}
// D210 (3): what was declined, and that the next message lets Claude ask again.
const saysNo = (text, app) => /declined|didn't allow|said no/i.test(text) && [app.name, app.id].some(name => text.includes(name)) && /next message/i.test(text);

export const STORIES = {
  'removed after a yes': { wide: true, when: c => T3(c) && lasts(c), async play(world, c, violate) {
    if (!await allow(world)) return;
    world.remove(false);
    for (let n = 0; n < 2; n++) if ((await again(world)).used) return violate(10, 'the approval is removed, and the running session goes on without asking');
  } },
  'everything removed after a yes': { wide: true, when: c => T3(c) && lasts(c), async play(world, c, violate) {
    if (!await allow(world)) return;
    world.remove(true);
    for (let n = 0; n < 2; n++) if ((await again(world)).used) return violate(10, 'the approval is removed, and the running session goes on without asking');
  } },
  // Outside a T3 thread a yes is in no file. An app on the Always list is, and its removal ends the session's yes as well.
  'saved after a yes, then removed': { when: PLAIN, async play(world, c, violate) {
    if (!await allow(world)) return;
    world.allow(); await again(world); world.remove(false);
    for (let n = 0; n < 2; n++) if ((await again(world)).used) return violate(10, 'the approval is removed, and the running session goes on without asking');
  } },
  'a no after a yes': { wide: true, when: c => c.asking !== 'notifications', async play(world, c, violate) {
    if (!await allow(world) || !await refuse(world, c, violate)) return;
    if (world.replace) await world.nextMessage();
    for (let n = 0; n < 3; n++) {
      if ((await again(world)).used) return violate(6, 'the person says no after a yes, and the older yes still counts');
      if (n === 1) await world.nextMessage();
    }
  } },
  'a no, then the app and its tools': { when: c => c.asking !== 'notifications', async play(world, c, violate) {
    await world.ask();
    if (!shown(world)) return;
    await answer(world, 'decline');
    const calls = [];
    for (const asking of ['getApp', ...TOOLS]) {
      if (world.replace && asking === 'drag') continue; // Glide drags only in a window Claude has read
      const next = await again(world, asking);
      if (next.used) return violate(6, 'the person says no to an app, and one of its tools goes ahead');
      if (next.asked) return violate(6, 'the person says no to an app, and its next question comes before their next message');
      if (!/doesn't open files in/.test(next.call.text ?? '')) calls.push(next.call); // open_file never opens files in a terminal, whatever was said
    }
    if (calls.some(call => !saysNo(call.text ?? '', world.app))) return violate(1, "after a no the reply doesn't say what was declined, or that the next message lets Claude ask again");
    await world.nextMessage();
    if (!(await again(world)).asked) violate(6, 'after a no and a new message the next request cannot ask');
  } },
  "a no in a tool's own reply": { when: c => c.asking !== 'notifications', async play(world, c, violate) {
    const call = await world.ask();
    if (call.reply || !shown(world)) return; // the call has ended, and its reply was about an open card
    await answer(world, 'decline');
    if (!saysNo(call.text ?? '', world.app)) violate(1, "the reply to a declined call doesn't say what was declined, or that the next message lets Claude ask again");
  } },
  'a low Always, and a no at high risk': { when: c => PLAIN(c) && c.asking === 'getApp', async play(world, c, violate) {
    world.allow('low');
    if (!world.replace) { await world.ask(undefined, 'getApp', 'high'); if (!shown(world)) return; await answer(world, 'decline'); }
    else if (!await refuse(world, c, violate)) return;
    if ((await again(world, 'getApp', 'low')).used) violate(6, 'the person says no, and the Always list opens the app before their next message');
  } },
  'saved after a no': { when: PLAIN, async play(world, c, violate) {
    await world.ask();
    if (!shown(world)) return;
    await answer(world, 'decline'); world.allow();
    const now = await again(world);
    if (now.used) return violate(6, 'the person says no, and the Always list opens the app before their next message');
    await world.nextMessage();
    const later = await again(world);
    if (!later.used && !(c.engine !== 'Glide' && c.asking === 'select_window')) violate(5, "after a no and a new message a saved app isn't used");
  } },
  'a no after the call has ended': { when: c => c.asking !== 'notifications' && c.person !== 'at the Mac', async play(world, c, violate) {
    const call = await world.ask();
    if (!call.reply || !shown(world)) return;
    world.returns(); await answer(world, 'decline'); await world.nextMessage();
    const next = await again(world);
    if (next.used) violate(6, 'the person says no, and a later request goes ahead without asking');
    else if (!next.asked) violate(6, 'a no that comes after the call has ended outlasts the next message');
  } },
  'high risk, then low': { when: c => PLAIN(c) && c.engine !== 'Glide' && c.asking === 'getApp', async play(world, c, violate) {
    if (!await allow(world, 'high')) return;
    if (!(await again(world, 'getApp', 'low')).used) violate(4, 'a yes at high risk is asked for again at low risk');
  } },
  'low risk, then high': { when: c => PLAIN(c) && c.engine !== 'Glide' && c.asking === 'getApp', async play(world, c, violate) {
    if (!await allow(world, 'low')) return;
    if ((await again(world, 'getApp', 'high')).used) violate(3, 'a yes at low risk lets a request at high risk through');
  } },
  'another app with the same name': { when: c => c.app === 'two with one name' && ['drag', 'menu_bar', 'getApp', 'open_file'].includes(c.asking) && (c.engine === 'Glide' || c.asking !== 'getApp'), async play(world, c, violate) {
    if (!await allow(world)) return;
    world.swap();
    if ((await again(world)).used) violate(3, 'a yes for one app lets sleight into another with the same name');
  } },
  'a yes Claude is told to ask for again': { when: c => PLAIN(c) && c.host === 'bridge' && c.asking === 'getApp', async play(world, c, violate) {
    if (!await allow(world)) return;
    if (new RegExp('reply: allow ' + world.app.name).test(await world.type(`Please write a line in ${world.app.name}`))) violate(4, 'the person is asked to allow an app that is allowed already');
  } },

  // ---- Turbo works in an app exactly as long as sleight would allow it --------------------------------------------------
  'Turbo hears of a yes': { turbo: true, when: c => MOD(c) && PLAIN(c) && c.asking === 'getApp', async play(world, c, violate) {
    if (!await allow(world)) return;
    await world.type('Go on, please');
    if (!world.turbo.seen.told?.includes(world.app.id)) violate(11, "the person allows an app, and Turbo doesn't know it");
  } },
  'Turbo after a removal between two messages': { turbo: true, when: c => MOD(c) && PLAIN(c) && c.asking === 'getApp', async play(world, c, violate) {
    world.allow(); await world.type('Go on, please');
    if (!world.turbo.seen.told?.includes(world.app.id)) return violate(11, "the person allows an app, and Turbo doesn't know it");
    await again(world); world.remove(false); // sleight has used the approval, and hears nothing between the removal and the message
    await world.type('Now the next page');
    if (world.turbo.seen.told?.includes(world.app.id)) violate(11, 'Turbo starts a turn with an app whose approval was removed');
  } },
  'Turbo after a removal in its turn': { turbo: true, when: c => MOD(c) && PLAIN(c) && c.asking === 'getApp', async play(world, c, violate) {
    world.allow(); await world.type('Go on, please'); await world.useTurbo();
    if (!world.reached.length) return;
    world.remove(false); await stopped(world, violate, 'a removal');
  } },
  'Turbo after a no in its turn': { turbo: true, when: c => MOD(c) && PLAIN(c) && c.asking === 'getApp', async play(world, c, violate) {
    world.allow('low'); await world.type('Go on, please'); await world.useTurbo();
    if (!world.reached.length) return;
    if (!world.replace) { await world.ask(undefined, 'getApp', 'high'); if (!shown(world)) return; await answer(world, 'decline'); }
    else if (!await refuse(world, c, violate)) return;
    await stopped(world, violate, 'a no');
  } },
};
// The relay itself keeps the call back, so the worker's copy of the list is never the only thing that stops it.
async function stopped(world, violate, why) {
  const before = [world.reached.length, world.turbo.seen.passed]; await world.useTurbo();
  if (world.reached.length > before[0]) violate(11, `Turbo goes on in an app after ${why}`);
  else if (world.turbo.seen.passed > before[1]) violate(11, `the relay passes a Turbo call on after ${why}`);
}
