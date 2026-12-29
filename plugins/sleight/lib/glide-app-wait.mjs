// One race per Glide session card. said() hands a person's answer to app-access.mjs at once, so an answer that comes after its
// call has ended counts for the next acquisition of the same process and signing identity, and nothing here remembers it.
export function createGlideAppWait() {
  const waiting = new Map();
  const withdraw = (app, reason = 'unanswered') => waiting.get(app)?.finish(reason);
  const clear = (theirs = () => true) => { for (const app of waiting.keys()) if (theirs(app)) withdraw(app); };
  function start({ card, question, askMac, saveAlways, typed, said, thread }, key, route) {
    const controller = new AbortController();
    const entry = { key, callers: 0, canType: typed && !card.warning };
    const { promise, resolve, reject } = Promise.withResolvers();
    entry.result = promise;
    waiting.set(card.app, entry);
    // A detached caller has already returned when a late write fails.
    promise.catch(() => {});
    function forget() {
      if (waiting.get(card.app) === entry) waiting.delete(card.app);
    }
    entry.finish = answer => {
      if (controller.signal.aborted) return;
      controller.abort();
      if (answer === 'always') { entry.saving = true; return resolve(saveAlways().finally(forget)); } // the next try waits for it too
      forget();
      const kept = typeof answer === 'boolean' ? said?.(answer) : undefined; // the person's own yes or no
      resolve(kept ? kept.then(() => answer) : answer);
    };
    // Keep listening after a dismissal or a broken surface. Only an explicit
    // decision can close the other side. Only the Mac can supply Always.
    let remaining = route.form ? 2 : 1, failure;
    async function listen(ask, mac) {
      try {
        const answer = await ask();
        if (answer === 'accept' || answer === 'decline') return entry.finish(answer === 'accept');
        if (mac && answer === 'always') return entry.finish(answer);
      } catch (error) { if (mac) failure = error; }
      if (--remaining || controller.signal.aborted) return;
      if (!failure) return entry.finish('unanswered');
      controller.abort();
      forget();
      reject(failure);
    }
    void listen(() => askMac(controller.signal), true);
    if (route.form) void listen(() => route.form(question, controller.signal, thread), false);
    return entry;
  }
  async function wait(options) {
    const { card, signal, queued, relay, typed, always, known } = options;
    if (signal?.aborted) return 'unanswered';
    const key = JSON.stringify([card.runningApp, card.identity, card.warning]);
    const route = await relay.glideAppRoute(card, typed, always);
    if (signal?.aborted || route.closed) return 'unanswered';
    // Look up after the asynchronous presence check so concurrent starts join.
    let entry = waiting.get(card.app);
    if (entry && entry.key !== key) { withdraw(card.app); entry = undefined; }
    // An answer to the card from before may have come in while the route was looked up.
    const { yes, no } = !entry && known?.() || {};
    if (yes || no) return !!yes;
    entry ??= start(options, key, route);
    if (route.notice && !entry.saving) {
      throw Object.assign(Error(route.notice), { code: 'APPROVAL_UNANSWERED',
        approval: card.app, parentSafety: true, delivery: 'not-sent', retry: 'safe' });
    }
    entry.callers++;
    const cancelled = Promise.withResolvers();
    const cancel = () => cancelled.resolve('unanswered');
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
    try { return await Promise.race([cancelled.promise, entry.result]); }
    finally {
      signal?.removeEventListener('abort', cancel);
      entry.callers--;
      const release = () => {
        if (!entry.callers && waiting.get(card.app) === entry) withdraw(card.app);
      };
      if (signal?.aborted && queued && !queued.aborted) queued.addEventListener('abort', release, { once: true });
      else release();
    }
  }
  function grant(app) {
    if (waiting.get(app)?.canType) withdraw(app, 'typed');
  }
  return { wait, grant, clear };
}
