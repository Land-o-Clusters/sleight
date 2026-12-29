// Whether sleight may use an app now. Every other place asks this one. Who is right when two sources disagree:
//   1. The block list comes first.
//   2. A no holds for the whole app and its tools until the person's next message, over every older yes and the Always list
//      (LAWS D210).
//   3. Removing an app ends its older yeses.
//   4. Otherwise a yes counts if the app's ID, risk, warning and (where measured) program fit.
// The session's answers are in memory here. The Always list and a T3 thread's own list stay in their files, which are read
// again for each question, so what another process removed counts at once. Asking a person is the caller's part.
import { onlyAName } from './remote-approvals.mjs';

// THE OWNER'S OPEN QUESTION (2026-12-24): does a no also beat a yes that comes after it, before the person's next message? Two
// cards are open, one gets a no and the other a yes. Or "allow <app>" was typed while the app list was still loading. Until the
// owner answers it is as in 2.0: that yes counts for what it is about, and Glide keeps no no where every action asks.
// This is no setting. With the answer, the constant and the losing branch go.
export const NO_BEATS_LATER_YES = false;

// An engine action or payment can have the same connector, target, risk and persistence as app access.
// Only the app question names an app whose answer may be remembered. The relay can append a warning.
export function appQuestion(msg, { plain = false } = {}) {
  const meta = msg.params?._meta, app = meta?.tool_params?.app;
  if (msg.method !== 'elicitation/create' || meta?.connector_id !== 'computer-use' || typeof app !== 'string' || !app) return;
  const match = /^Allow Computer Use to use "([^"\r\n]+)"\?( This app could be dangerous\b[^\r\n]*)?$/.exec(msg.params.message ?? '');
  if (match && !(plain && match[2])) return match[1];
}

const RISKS = ['low', 'medium', 'high'];
// A yes at high risk covers a low one. An unknown risk covers only itself.
const covers = (given, asked) => asked === undefined || given === asked || RISKS.includes(asked) && RISKS.indexOf(given) > RISKS.indexOf(asked);

/** Whether one of these words is one of the apps that a removal ended. */
export const appsNamed = apps => { const ended = new Set(apps.map(app => app.toLowerCase())); return (...words) => words.some(word => ended.has(word?.toLowerCase?.())); };

/** saved: the Always list. threads: this T3 thread's list, used while inThread(). idOf: the bundle ID of an installed app. */
export function createAppAccess({ saved, threads, inThread = () => true, blocked = () => false, idOf = () => undefined } = {}) {
  const apps = new Map(), listeners = new Set();
  // The ID comes first: a yes kept under a name, from before the app list was there, never hides a later no to the app itself.
  const idFor = app => idOf(app) ?? app, find = app => apps.get(idFor(app).toLowerCase()) ?? apps.get(app.toLowerCase());
  const entry = app => {
    const id = idFor(app), key = id.toLowerCase();
    if (!apps.has(key)) apps.set(key, { id, no: false, ended: false, era: 0, yes: [] }), apps.get(key).mark = markOf(apps.get(key));
    return apps.get(key);
  };
  // What the last removal of this app left beside the lists. It has the ID, however the removed row was spelled, and an answer
  // from before the app list was there can stand under a name.
  const markOf = mine => [mine.id, idFor(mine.id)].map(id => saved?.revokedAt?.(id)).join();
  const end = mine => { mine.yes = []; mine.era++; mine.mark = markOf(mine); };
  const refresh = () => { try { saved?.list?.(); } catch {} threads?.refresh(); };
  const tell = (ids, removed) => { for (const listener of listeners) listener(ids, removed); };
  // Rows that went, in any process. An older list can hold an app under its name. Where a command took the row, the marks tell
  // which app it meant (marked). A name that nobody can tell may be any. Listeners hear IDs too: a window is known by its app's.
  function removed(names, marked = () => false) {
    const gone = new Set(names.flatMap(name => [name, idFor(name)]));
    for (const name of names) {
      const id = idFor(name).toLowerCase(), any = onlyAName(name) && idOf(name) === undefined && !marked(name);
      for (const mine of apps.values()) if (any || idFor(mine.id).toLowerCase() === id) { end(mine); gone.add(mine.id); }
    }
    tell([...gone], true);
  }
  // The list changed. An app whose row this session never saw is told by its mark.
  const changed = () => {
    const gone = [...apps.values()].filter(mine => mine.mark !== markOf(mine));
    gone.forEach(end); if (gone.length) tell(gone.map(mine => mine.id), true);
  };
  for (const list of [saved, threads]) list?.onRemoved?.(removed);
  saved?.onChange?.(changed);

  return {
    refresh,
    /** Nothing to find: no answer in this session, and no list with a row. */
    get empty() { return ![...apps.values()].some(app => app.no || app.yes.length) && !(saved && saved.size !== 0) && !(inThread() && threads?.size); },
    onEnded: listener => { listeners.add(listener); },
    /** Whether this is a T3 thread that can keep a yes, so that a card may say so. */
    get keeps() { return !!threads && inThread(); },
    /** { yes, by }, { no, blocked }, { signer } (a yes, if this is the signer it was for: measure it and ask again with team), or {}: ask.
     *  what: the app itself, or the tool that asks. rows: how the Always list may name it. row says which of them was there.
     *  used({ app, source }): writes down that a list's yes was used. It may throw, and without it no list counts.
     *  program: the process and signer it is about, where Glide measured them.
     *  session, thread: whether it may rest on this session's yes, and on what the person allowed earlier in the T3 thread. */
    may(app, { what = 'app', risk, warning, program, team, rows, once, session = true, thread = true, used } = {}) {
      refresh();
      const found = find(app), id = found?.id ?? idFor(app);
      const line = blocked(id); // nobody was asked, so the reply has the block list's words
      if (line) return { no: true, blocked: line };
      // Who said yes to a warned app said yes to the app.
      const yeses = session && found?.yes.filter(y => y.once === undefined && y.what === what && covers(y.risk, risk)) || [];
      const given = yeses.find(y => (!warning || y.warning === warning) && (program === undefined || y.programs?.includes(program)));
      const single = once === undefined ? undefined : found?.yes.find(y => y.once === once);
      // A no empties the yeses, so one that is there came later. If that one was for a process that is gone, a person is asked.
      if (found?.no && !given && !single) return yeses.length ? {} : { no: true };
      if (used && !warning) for (const row of rows ?? new Set([id, app])) if (saved?.allows(row, risk) && (team === undefined || saved.launchTeam?.(row) === team)) {
        used({ app: row, source: '~/Library/Application Support/sleight/preapproved.json' });
        return { yes: true, by: 'list', row };
      }
      if (given?.typed) return { yes: true, by: 'typed', signer: given.signer };
      if (given) return { yes: true, by: 'session', ...given.programs && { program: given.programs[0] } };
      if (used && !warning && thread && !found?.ended && inThread() && threads?.has(what, id, risk)) {
        if (team === undefined) return { signer: true };
        if (threads.allows(what, id, risk, team)) {
          used({ app: id, source: threads.source });
          if (session) entry(id).yes.push({ what, risk });
          return { yes: true, by: 'thread' };
        }
      }
      if (!single) return {};
      found.yes = found.yes.filter(y => y !== single);
      return { yes: true, by: 'once' };
    },
    /** A person's yes, for this session. team: the signer, or a promise of it, saves it for the T3 thread too. once: it covers
     *  the one request with this key, until the turn ends. programs: it covers these and none from before. typed: from the
     *  person's message, with the signer the app had then. */
    yes(app, { what = 'app', risk, warning, typed, signer, once, programs, team } = {}) {
      refresh(); changed(); // an older removal is heard first, so it can't end this yes
      const mine = entry(app), { era } = mine;
      if (NO_BEATS_LATER_YES && mine.no) return;
      if (typed) mine.no = false; // it names the whole app
      mine.yes = [...mine.yes.filter(y => !(programs && y.programs)), { what, risk, warning, typed, signer, once, programs }];
      // Saving takes as long as measuring the signer does. A no or a removal that comes meanwhile wins.
      if (team !== undefined && !warning && inThread()) void (threads?.save(what, mine.id, risk, team,
        { still: () => mine.era === era, afresh: () => mine.ended, saved: () => { mine.ended = false; } }));
    },
    /** For an action that was just allowed: whether nobody has said no, removed the app or blocked it since. Ask it right before each step. */
    hold(app) { const mine = entry(app), { era } = mine; return () => { refresh(); return mine.era === era && !blocked(mine.id); }; },
    /** Glide's yes can't be used after all: the launch failed, or the program changed. */
    drop(app) { const mine = find(app); if (mine) mine.yes = mine.yes.filter(y => !y.programs); },
    /** A person's no. In a T3 thread it resolves once the thread's own yeses are gone from the disk too. Until a newer yes is
     *  saved, nothing from that file counts here, also when it couldn't be written. */
    no(app) {
      const mine = entry(app);
      Object.assign(mine, { no: true, ended: true, era: mine.era + 1, yes: [] });
      tell([mine.id], false);
      return inThread() ? threads?.forget(mine.id) : undefined;
    },
    /** An Always row from before signers were written down. Its first use that Glide can verify adds one. */
    unsigned: app => saved?.unbound?.(app) === true && saved.allows(app, 'low'),
    /** The person wrote again. */
    nextMessage() { for (const app of apps.values()) app.no = false; },
    turnOver() { for (const app of apps.values()) app.yes = app.yes.filter(y => y.once === undefined); },
    /** The apps that need no question now, for Turbo and for what Claude is told up front. A tool's yes isn't one to the app. */
    allowed() {
      refresh();
      const ids = [...apps.values()].filter(app => app.yes.some(y => ['app', 'glide'].includes(y.what) && y.once === undefined)).map(app => app.id);
      let rows = [];
      try { rows = (saved?.list?.() ?? []).filter(row => saved.allows(row, 'low')); } catch {} // not a terminal's or the notifications' row
      return [...new Set([...ids, ...rows.map(idFor).filter(id => !find(id)?.no)])].filter(id => !blocked(id));
    },
  };
}
