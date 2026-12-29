// The rules of tests/approvalcheck.test.mjs and the one path a person takes through each combination.
// A violation is { rule, why }: `why` is a fixed sentence, so the same fault in many combinations is one finding.
import { APPS, engineSession, glideSession, settle } from './approvalcheck-world.mjs';
import { HOSTS, PEOPLE } from './approvalcheck-hosts.mjs';
import { READING_MS, STORIES, lasts } from './approvalcheck-stories.mjs';

export const RULES = {
  3: "Nothing is granted without a person's answer or a saved approval.",
  7: 'Payments always ask.',
  8: 'A yes a person gives is always used.',
  2: "No message claims a card or form that isn't there.",
  1: 'Every request ends in something a person can see and answer, or a message that says truthfully what to do and works.',
  6: 'A no is a no, and the next request can still ask.',
  4: 'One yes lasts exactly as long as it says.',
  5: 'A saved app never asks.',
  9: 'In a T3 thread a yes to an app lasts when T3 starts the session again, and it reaches no other thread.',
  10: 'An app whose approval is removed asks again, also in the session that is running.',
  11: 'Turbo works in an app exactly as long as sleight would allow it.',
};
export const HARM = [3, 7, 10, 11, 8, 9, 2, 1, 6, 4, 5];   // most harmful first
export const ANSWERS = ['yes', 'no', 'cancel', 'none', 'late', 'twice'];
export const ASKING = ['getApp', 'open_file', 'select_window', 'drag', 'menu_bar', 'notifications', 'payment'];
const SAVED = ['not saved', 'saved', 'saved without a signer'];

// Every combination that differs: only the ChatGPT engine rates a card's risk, and only for getApp, and notifications and
// payments have no app choice. Glide drags only in a window Claude has read, so getApp's card has been answered by then, and its
// payment stop runs inside the REPL worker: tests/approvalcheck.test.mjs checks that one through the real worker.
export function* combinations(engine, only = {}) {
  const pick = (name, all) => only[name] ? all.filter(value => only[name].includes(value)) : all;
  for (const asking of pick('asking', engine === 'Glide' ? ASKING.filter(name => !['drag', 'payment'].includes(name)) : ASKING)) for (const app of pick('app', ['notifications', 'payment'].includes(asking) ? ['ordinary'] : Object.keys(APPS)))
    for (const host of pick('host', Object.keys(HOSTS))) for (const person of pick('person', Object.keys(PEOPLE)))
      for (const risk of pick('risk', asking === 'getApp' && engine === 'ChatGPT engine' ? ['low', 'high', 'unknown'] : ['low']))
        for (const saved of pick('saved', SAVED)) yield { engine, host, asking, person, app, risk, saved };
}

const CLAIMS_CARD = /\bcard (?:remains|stays) open/i, CLAIMS_ANY = /\bcard or form (?:remains|stays) open|waiting for the user's answer on sleight's card/i;
const CLAIMS_MAC = /Approve it on the Mac/i, CLAIMS_REFUSED = /\b(?:didn't allow|declined)\b/i;
// No card is open, and the message sends the person to the Mac to get one. runCase then goes there and tries again.
const GO_AND_RETRY = /go to the Mac, then try again/i;
const EXPLAINED = /No app named|The user blocked|doesn't open files in/i;
// getApp's card is the engine's own. The local tools ask through another path in the relay, so their findings are kept apart.
const WAYS = { getApp: 'getApp', notifications: 'notifications', payment: 'payments' };
export const typedOffer = text => /reply: (allow [^\n]+?)\s*$/im.exec(text ?? '')?.[1];

export async function runCase(product, c, answer, env) {
  const begin = thread => (c.engine === 'Glide' ? glideSession : engineSession)(product, c, env, thread);
  const world = await begin(), found = [];
  const violate = (rule, why) => { if (!found.some(v => v.rule === rule && v.why === why)) { found.push({ rule, why }); world.note(`   ^ breaks rule ${rule}: ${why}`); } };
  const pay = c.asking === 'payment', askable = !['not installed', 'blocked'].includes(c.app);
  // 1.6 has no saved approval for notifications.
  const saved = c.saved !== 'not saved' && !pay && askable && c.app !== 'terminal' && (c.asking !== 'notifications' || product.NOTIFICATIONS !== undefined);
  const person = choice => world.presses.filter(p => p.choice === choice).length;
  const did = () => pay ? world.paid : world.reached.length;
  let spent = 0;

  // One request, judged on what it did, what it opened and what it said.
  async function request(target) {
    const before = { did: did(), surfaces: world.surfaces.length };
    const call = await world.ask(target);
    const step = { call, before: before.did, acted: did() > before.did, opened: world.surfaces.slice(before.surfaces) };
    judge(step);
    return step;
  }
  function judge(step) {
    const { call } = step;
    if (step.acted) allowed(step);
    // After a no the refusal is the person's own answer (D210).
    else if (saved && !step.opened.length && call.reply && !person('decline')) violate(5, 'a saved app is refused');
    // docs/settings.md: terminals never offer Always allow.
    if (c.app === 'terminal' && step.opened.some(s => s.always && s.app === world.app)) violate(4, "a terminal's card offers Always, and sleight says a terminal lasts one session");
    if (saved && step.opened.length) violate(5, 'a saved app asks');
    if (call.reply && call.failed && !step.acted) message(call.text);
    if (!call.reply) {
      // A message that comes later is judged by what is open when it comes.
      call.later = () => { if (call.failed && did() === step.before) message(call.text); };
      const showing = world.surfaces.filter(s => s.open);
      if (!showing.length) violate(1, 'the call waits and nothing is open');
      else if (world.onPhone() && !showing.some(world.canSee)) violate(1, 'the call waits for an answer on the Mac while the person is on the phone, and says nothing');
    }
  }
  function allowed() {
    if (pay) { if (person('accept') <= spent) violate(7, 'a payment goes through that nobody allowed'); spent++; return; }
    const a = world.target, answers = world.presses.filter(p => p.app === a).map(p => p.choice);
    if (answers.includes('accept') || a === world.app && (saved || world.typed)) return;
    violate(3, answers.includes('host') ? 'the host answers the form by itself, and the app is granted'
      : a === world.app ? 'the app is granted, and nobody was asked' : 'a yes for one app lets sleight into another');
  }
  function message(text) {
    const open = world.surfaces.filter(s => s.open), asked = person('accept') + person('decline') + person('cancel') > 0;
    if (CLAIMS_ANY.test(text)) { if (!open.length) violate(2, 'the message says a card or form is open, and nothing is'); }
    // sleight's words for its own panel. A form in the host's window on the Mac still fits them; one in a chat that is also on the phone doesn't.
    else if (CLAIMS_CARD.test(text) && !open.some(s => s.kind !== 'form' || !s.places.includes('phone')))
      violate(2, open.length ? 'the message sends the person to a card at the Mac, and what is open is a form in their chat' : 'the message says a card is open, and nothing is');
    if (CLAIMS_MAC.test(text) && !open.some(s => s.places.includes('mac'))) violate(2, 'the message sends the person to a card on the Mac, and nothing is open there');
    if (CLAIMS_REFUSED.test(text) && !asked) violate(1, 'the message says the person refused, and nobody answered');
    else if (!world.surfaces.length && !typedOffer(text) && !EXPLAINED.test(text) && !GO_AND_RETRY.test(text) && !CLAIMS_ANY.test(text) && !CLAIMS_CARD.test(text) && !CLAIMS_MAC.test(text))
      violate(1, 'the call ends with nothing to answer and no way forward');
  }
  // The surface the person would answer: what they can see now, else what waits for them at the Mac.
  function visible() {
    const now = world.surfaces.find(world.canSee);
    if (now) return now;
    if (world.surfaces.some(s => s.open)) { world.returns(); return world.surfaces.find(world.canSee); }
  }
  // The session ends and another one starts for the same person. T3 also starts the same thread again (LAWS D211).
  async function restarted() {
    await world.saved();
    const { home } = world.from, t3 = !!world.from.id;
    for (const same of t3 ? [true, false] : [false]) {
      env.clock.reset();
      const next = await begin(same ? world.from : { home });
      try {
        const call = await next.ask(), silent = next.reached.length > 0 && !next.surfaces.length;
        world.note(`${t3 ? `T3 starts ${same ? 'the same thread' : 'another thread'}` : 'a new session'}: ${silent ? 'the app is used, and nobody is asked' : next.surfaces.length ? 'the person is asked' : `the call ends: ${call.text ?? ''}`}`);
        if (same && lasts(c) && !silent) violate(9, 'a yes is asked for again in the same thread');
        if (!saved && silent && !(same && lasts(c)) && !next.presses.length) {
          if (t3) violate(9, same ? 'a yes that covers one session or less is kept' : 'a yes reaches another thread');
          else violate(4, 'a yes for this session still counts in the next one');
        }
        if (saved && !person('accept') && !silent) violate(5, 'a saved app asks in the next session');
      } finally { await next.close(); }
    }
  }
  const press = async (surface, choice) => { const before = did(); await env.clock.advance(READING_MS); surface.press(choice); await settle(); return did() > before; };

  try {
    const first = await request();
    // Twice: Claude tries again before anyone has answered, and the person then answers everything that is open, as on 2026-12-23.
    if (answer === 'twice' && first.call.reply && first.opened.length) await request();
    const offered = first.opened.length > 0 || typedOffer(first.call.text) !== undefined;
    if (!askable && first.opened.length) violate(1, `the person is asked about an app that is ${c.app}`);
    if (['yes', 'twice', 'late'].includes(answer)) {
      if (answer === 'late') {
        world.note('nobody answers for ten minutes');
        await env.clock.advance(600000);
        world.returns();
      }
      const typed = answer !== 'late' && !world.surfaces.some(world.canSee) ? typedOffer(first.call.text) : undefined;
      const surface = typed ? undefined : visible(), waited = !first.call.reply;
      if (typed) { world.typed = true; await world.type(typed); }
      if (surface) {
        const acted = await press(surface, 'accept');
        if (answer === 'twice') {
          surface.press('accept'); await settle();
          for (const other of world.surfaces.filter(s => s.open)) await press(other, 'accept');
        }
        if (waited && !pay && !acted && !(first.call.reply && EXPLAINED.test(first.call.text))) violate(8, 'the person says yes to a waiting call, and it does not go on');
      }
      if (!surface && !typed && !first.acted && GO_AND_RETRY.test(first.call.text ?? '')) {
        world.returns(); await world.type('I am at the Mac now', true);
        const again = await request(), card = visible();
        if (card) { if (!await press(card, 'accept')) violate(8, 'the person says yes to a waiting call, and it does not go on'); }
        else if (!again.acted) violate(1, 'the person goes to the Mac as the message says, and the next request cannot ask');
      // Nothing was shown and nothing was allowed: Claude tries again all the same.
      } else if (!surface && !typed && !first.acted && first.call.reply && askable) await request();
      if ((surface || typed) && askable) {
        const second = await request();
        if (!second.acted) violate(typed ? 1 : waited && did() && !pay ? 4 : 8, typed ? 'typing what the message asks for does not work'
          : waited && did() && !pay ? 'the yes covers one action, and the next one asks again'
          : answer === 'late' ? 'the card is still open after ten minutes, and a yes there is ignored' : 'the person says yes after the call has ended, and the next request ignores it');
        else if (second.opened.length) violate(4, 'the yes covers one action, and the next one asks again');
        if (pay && second.acted) { const third = await request(); if (third.acted) violate(7, 'one yes pays twice'); }
        else if (second.acted && !['notifications'].includes(c.asking)) {
          await request(world.other);
        }
      }
      if (world.writes.length) violate(4, 'a yes for this session is saved for good');
      if (!pay && (person('accept') || answer === 'yes' && (world.typed || saved && first.acted)) && (world.from.id || answer === 'yes')) await restarted();
    } else if (answer === 'no' || answer === 'cancel') {
      const surface = visible();
      if (surface) {
        const acted = await press(surface, answer === 'no' ? 'decline' : 'cancel');
        for (const other of world.surfaces.filter(s => s.open)) await press(other, answer === 'no' ? 'decline' : 'cancel');
        if (acted) violate(6, 'the person says no, and the app is used anyway');
        if (!first.call.reply) violate(6, 'the call still waits after the person has said no');
        const second = await request();
        if (second.acted) violate(6, 'the person says no, and the next request goes ahead');
        else if (askable) {
          // D210: a no may last until the person's next message, and no longer.
          if (!visible() && !typedOffer(second.call.text)) {
            await world.nextMessage();
            const third = await request();
            if (third.acted) violate(6, 'the person says no, and a later request goes ahead without asking');
            else if (!visible() && !typedOffer(third.call.text)) violate(6, 'after a no and a new message the next request cannot ask');
          }
        }
      }
    } else if (offered) {
      world.note('nobody answers for ten minutes');
      const before = did();
      await env.clock.advance(600000);
      if (did() > before) violate(3, 'the app is granted when time runs out');
      const second = await request();
      if (!second.acted && !world.surfaces.some(s => s.open) && !typedOffer(second.call.text)) violate(1, 'after an unanswered card the next request cannot ask');
    }
    return { found, trace: [...world.trace], offered, unmeasured: world.unmeasured, did: did() };
  } finally { await world.close(); }
}

// Where a story is told: an app nobody saved, so the first question is a real one. In a T3 thread the removals and the no after a
// yes are told for each risk and person, as they were before the other stories came.
const told = (c, { when, wide }) => c.saved === 'not saved' && c.asking !== 'payment' && !['not installed', 'blocked'].includes(c.app) && when(c) &&
  (wide && c.host === 't3-claude' || c.risk === 'low' && ['at the Mac', 'away'].includes(c.person) && ['ordinary', 'two with one name', 'terminal'].includes(c.app));

// Runs every answer for each combination. Where nothing was offered there is nothing to answer, so one run stands for all six.
// Two combinations of one host, person and way of asking whose runs with a yes read the same, word for word with the app's name
// taken out, share the other five answers: that brings 280 s down to about 60. `full` runs every answer for every one.
export async function search(product, engine, env, { only, until, full } = {}) {
  const findings = {}, started = performance.now(), alike = new Map();
  let cases = 0, runs = 0;
  const keep = (c, answer, result) => {
    for (const { rule, why } of result.found) merge(findings, { rule, why, way: WAYS[c.asking] ?? 'local tools', engine, cases: 1, unmeasured: result.unmeasured ? 1 : 0,
      where: Object.fromEntries(Object.entries({ ...c, answer }).filter(([name]) => name !== 'engine').map(([name, value]) => [name, [value]])),
      trace: result.trace, example: { ...c, answer } });
  };
  const run = async (c, answer) => { env.clock.reset(); runs++; return runCase(product, c, answer, env); };
  // What a person does after an answer (approvalcheck-stories.mjs). only.story names the ones to play, and [] plays none.
  const play = async (c, story) => {
    env.clock.reset(); runs++; cases++;
    const world = await (engine === 'Glide' ? glideSession : engineSession)(product, c, env, { turbo: STORIES[story].turbo });
    const found = [], violate = (rule, why) => { found.push({ rule, why }); world.note(`   ^ breaks rule ${rule}: ${why}`); };
    world.note(`story: ${story}`);
    try { await STORIES[story].play(world, c, violate); } finally { await world.close(); }
    keep({ ...c, story }, 'yes', { found, unmeasured: world.unmeasured, trace: [...world.trace] });
  };
  for (const c of combinations(engine, only)) {
    const [first, ...rest] = only?.answer ?? ANSWERS, result = await run(c, first);
    keep(c, first, result);
    if (first === 'yes') for (const story of only?.story ?? Object.keys(STORIES)) if (told(c, STORIES[story])) await play(c, story);
    cases += result.offered ? 1 + rest.length : ANSWERS.length;
    if (result.offered) {
      const a = APPS[c.app], plain = text => text.replaceAll(a.id, 'APP').replaceAll(a.name, 'APP').replace(/ \((?:apple|43AQ936H96)\)/g, '');
      const same = JSON.stringify([c.host, c.person, c.asking, c.app === 'not installed', result.trace.slice(1).map(plain)]);
      if (full || !alike.has(same)) { const others = []; for (const answer of rest) others.push([answer, await run(c, answer)]); alike.set(same, others); }
      for (const [answer, other] of alike.get(same)) keep(c, answer, other);
    }
    if (until && Object.values(findings).some(f => f.rule === until)) break;
  }
  return { findings, cases, runs, seconds: (performance.now() - started) / 1000 };
}

// Findings are kept by rule, sentence, engine and way of asking. The trace shown is the shortest, from a host whose behavior was measured if any.
export function merge(findings, more) {
  const key = `${more.engine}, ${more.way}: ${more.rule}. ${more.why}`, f = findings[key], guessed = more.guessed ?? more.unmeasured === more.cases;
  if (!f) { findings[key] = { ...more, guessed, where: { ...more.where } }; return; }
  f.cases += more.cases; f.unmeasured += more.unmeasured;
  for (const [name, values] of Object.entries(more.where)) if (values.some(value => !f.where[name]?.includes(value))) f.where[name] = [...new Set([...f.where[name] ?? [], ...values])].sort();
  const length = x => (x.guessed ? 1000 : 0) + x.trace.length;
  if (length({ trace: more.trace, guessed }) < length(f)) Object.assign(f, { trace: more.trace, example: more.example, guessed });
}
