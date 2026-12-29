import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { escapeLabel } from './direct-browser/consent-ui.mjs';

import { cardText } from './card-text.mjs';

// Both host surfaces render this same observation text. Page figures never become
// an amount; shown remains private gate/accounting data.
export function paymentCardText({ site, siteKnown, display, named, why, control, shown }) {
  const facts = display ?? { strong: /\b(?:pay|buy|purchase)\b/i.test(control ?? ''), name: control ?? 'not named', role: 'Control',
    figures: shown === undefined ? [] : [{ text: shown, cur: '', value: NaN, chosen: false }] };
  const clean = (value, maxBytes = 512) => cardText(value, { maxBytes });
  const host = cardText(site ?? '', { maxBytes: Infinity });
  const question = facts.strong ? `Allow this payment${siteKnown && site ? ' at ' + host : ''}?` : 'This button may lead to a payment.';
  const lines = [siteKnown && site ? 'Site: ' + host : "Site: unknown. The browser did not give sleight this page's address. Check the address bar."];
  if (['over', 'mismatch'].includes(why) && named) lines.push('You named ' + clean(named) + '.');
  const figures = facts.figures ?? [], finite = figures.filter(f => Number.isFinite(f.value));
  const groups = new Map();
  for (const figure of finite) {
    const group = groups.get(figure.cur) ?? []; group.push(figure); groups.set(figure.cur, group);
  }
  const maxima = [...groups.values()].map(group => [...group].sort((a, b) => b.value - a.value)[0]);
  const selected = figures.filter(f => f.chosen);
  const button = facts.buttonFigures?.length > 0;
  const selection = facts.selectionObserved ? ' No option marked selected.' : '';
  if (button) lines.push('Button says: ' + clean(facts.name));
  else if (selected.length) lines.push('Selected on the page: ' + selected.map(f => Number.isFinite(f.value) ? clean(f.text) : 'a figure sleight could not read').join(', '));
  else if (groups.size > 1) lines.push('Prices on this page: ' + maxima.map(f => 'up to ' + clean(f.text)).join(', ') + '.' + selection);
  else if (finite.length) {
    const sorted = [...finite].sort((a, b) => a.value - b.value);
    lines.push(`Prices on this page: ${clean(sorted[0].text)} to ${clean(sorted.at(-1).text)} (${finite.length} figures).` + selection);
  } else if (!figures.length) lines.push(facts.unread ? "sleight can't read this page yet." : 'No price is shown on this page.');
  // A headline cannot hide the largest price in any currency. Keep these lines
  // before the bounded control/description, including when the user named a price.
  for (const max of maxima) {
    const covered = button ? facts.buttonFigures.includes(max.text) && clean(facts.name).includes(clean(max.text)) : selected.length ? selected.some(f => f.text === max.text && f.cur === max.cur) : true;
    if (!covered || ['over', 'mismatch'].includes(why)) lines.push('Largest price on the page: ' + clean(max.text));
  }
  if (figures.some(f => !Number.isFinite(f.value))) lines.push('The page shows a figure sleight could not read.');
  const role = (facts.label && facts.name && facts.label.endsWith(facts.name)
    ? facts.label.slice(0, -facts.name.length).replace(/ \([^)]*\)/g, '')
    : facts.role?.split(',')[0] ?? 'Control').trim();
  if (!button) lines.push((role === 'button' ? 'Button' : clean(role)) + ': ' + clean(facts.name));
  if (facts.description) {
    const chars = Array.from(facts.description);
    lines.push('The page describes it as: ' + clean(chars.slice(0, 120).join('') + (chars.length > 120 ? '…' : '')));
  }
  for (const attribute of facts.attributes ?? []) {
    const at = attribute.indexOf(': '), chars = Array.from(attribute.slice(at + 2));
    lines.push('The page gives its ' + clean(attribute.slice(0, at)) + ' as: ' +
      clean(chars.slice(0, 120).join('') + (chars.length > 120 ? '…' : '')));
  }
  lines.push(facts.strong ? 'sleight read this from the page and cannot confirm the charge. Allow this click once.'
    : 'sleight does not know what this click charges, if anything. Allow this click once?');
  return { question, detail: lines.join('\n') };
}

// sleight's own payment card for the engine-path payment gate (payment-gate.mjs): the consent host's operation sheet, the one
// turbo's payment confirmations use (direct-browser/consent-ui.mjs and host.mjs). LAWS: trusted confirmations use sleight's own
// window, outside the page. Only the person's click in that window answers it: the host's reply carries the channel's nonce and
// only an event the channel authenticates counts, so neither the page nor a tool can answer it.
//
// ask({ session, site, shown, control }) resolves 'once' (Allow once), 'cancel' (Cancel, closed or timed out) or undefined when
// no card can be shown (no helper build, no window server, the host lost). open() gives the channel or undefined; tests pass one.
export function createPaymentCard({ env = process.env, open = openConsentHost, prepare = open === openConsentHost ? prepareConsentHost : undefined,
  probe = open === openConsentHost && prepare === prepareConsentHost ? probeConsentHost : undefined,
  now = Date.now, timeoutMs = 120000, prepareTimeoutMs = 20000, presentation, requestContext,
  onStatus, clock = { setTimeout, clearTimeout } } = {}) {
  const scheduled = env.SLEIGHT_SCHEDULED === '1';
  let channel, building, prepared, closing, closed = false;
  const controller = new AbortController(), requests = new Set();
  // This promise owns only compilation. Request expiry never turns its eventual
  // completion into permission to launch a host or present an old request.
  const warm = () => {
    if (closed) return Promise.resolve();
    if (!prepare) return Promise.resolve({ status: 'ready' });
    return building ??= Promise.resolve().then(() => {
      if (!closed) return prepare({ signal: controller.signal });
    }).then(value => {
      if (!closed && value?.status === 'ready') prepared = value;
      else building = undefined;
      return prepared;
    }, () => { building = undefined; });
  };
  // A host that exits or never starts leaves no channel, and the next payment opens one again.
  // A lost host is also closed, so a late answer doesn't leave one running beside the next (review F15).
  const forget = connection => {
    if (!connection || channel !== connection) return;
    channel = undefined;
    for (const request of requests) if (request.connection === connection) request.unavailable();
    void connection.then(ui => ui?.close?.()).catch(() => {});
  };
  const connect = (built, current) => {
    if (channel) return channel;
    const connection = Promise.resolve().then(() => {
      if (current()) return open({ prepared: built, onLoss: () => forget(connection), isCurrent: current });
    }).then(value => {
      if (!current() || channel !== connection || !value) {
        if (channel === connection) channel = undefined;
        value?.close?.();
        return;
      }
      return value;
    }, () => { if (channel === connection) channel = undefined; });
    return channel = connection;
  };
  // This layer has no trusted logical request identity. Every ask gets a separate decision, even with equal terms.
  // The relay joins repeated pending engine request IDs; the socket bridge joins retries of its active call.
  return {
    scheduled,
    logsPresentation: true,
    // With a signal, aborting it takes the card down, and a card nobody answered resolves 'unanswered' instead of 'cancel'.
    ask: (payment, { signal } = {}) => scheduled ? Promise.resolve('cancel') : show(payment, undefined, signal),
    askNotifications: ({ host, question, signal }) => show({ app: 'notifications' }, {
      signal, data: { kind: 'glide-app', notifications: true, host, question: cardText(question) },
    }),
    // Separate entry point. Payment terms, page text and shell presentation
    // fields can never select the app frame or add a persistent choice.
    // thread: a yes lasts for the T3 Code thread, so the card says that instead of the session.
    askApp: ({ bundleId, team, host, question, signal, thread }) => show({ app: bundleId }, {
      signal, data: { kind: 'glide-app', bundleId, team, host, question: cardText(question), ...thread ? { thread: true } : {} },
    }),
    // The change-review question, on the plain Allow once card. 'once' is the person's yes.
    askReview: ({ question, detail }) => show({ session: 'sleight', site: 'this Mac', words: { question, detail } }),
    prepare: warm,
    close() {
      return closing ??= (async () => {
        closed = true;
        controller.abort();
        const build = building, host = channel;
        for (const request of requests) request.cancel();
        // prepareNativeHelpers settles only after its compiler closes, retaining
        // its source bank and build lock until then.
        const ui = await host?.catch(() => undefined);
        channel = undefined;
        await ui?.close?.();
        await build;
      })();
    },
  };
  async function show({ session, site, request, scoped, app, presentation: cardPresentation, words: given, ...payment }, approval, signal) {
    if (closed) return;
    const found = approval ?? requestContext?.();
    const context = signal ? { ...found, signal: AbortSignal.any([signal, found?.signal].filter(Boolean)) } : found;
    const unanswered = signal ? 'unanswered' : 'cancel';
    if (requestContext && (!context || !Number.isFinite(context.deadline))) return;
    const prepareDeadline = Math.min(now() + (approval ? 45000 : prepareTimeoutMs),
      (context?.deadline ?? Infinity) - timeoutMs - 5000);
    if (prepareDeadline <= now() || context?.signal?.aborted) return;
    return new Promise(resolve => {
      const id = (approval ? 'app-' : 'payment-') + randomUUID();
      let settled = false, timer, deadline = prepareDeadline, presented = false;
      // These observations grant nothing. The channel still authenticates every answer.
      const status = state => { try { onStatus?.({ id, state, app: app || site || 'this Mac', deadline }); } catch {} };
      const done = (choice, state = 'answered') => {
        if (settled) return;
        settled = true; clock.clearTimeout(timer);
        context?.signal?.removeEventListener('abort', cancel);
        requests.delete(pending); status(state); resolve(choice);
      };
      // A fallback session dialog is safe only before a card could have appeared.
      const unavailable = () => done(approval && presented ? 'lost' : undefined, 'unavailable');
      const cancel = () => {
        unavailable();
        if (!presented || closed) return;
        if (approval || signal) void pending.connection.then(ui => ui.dismiss(id)).catch(() => forget(pending.connection));
        else forget(pending.connection);
      };
      const pending = { cancel, unavailable };
      requests.add(pending);
      context?.signal?.addEventListener('abort', cancel, { once: true });
      const current = () => !closed && !settled && !context?.signal?.aborted && now() < prepareDeadline;
      timer = clock.setTimeout(() => done(undefined, 'unavailable'), prepareDeadline - now());
      timer?.unref?.();
      void (async () => {
        // Positive evidence of a missing GUI session skips the compiler wait.
        // An unknown probe keeps the ordinary host preparation and card flow.
        if (!channel && probe && await Promise.resolve().then(probe).catch(() => undefined) === false && !channel) {
          unavailable();
          return;
        }
        if (!current()) { unavailable(); return; }
        if (prepare && !prepared) status('preparing');
        // App and payment requests share the launch build, never a decision.
        const built = prepared ?? await warm();
        if (!current()) { done(undefined, 'unavailable'); return; }
        if (built?.status !== 'ready') { done(undefined, 'unavailable'); return; }
        prepared = built;
        pending.connection = connect(built, current);
        const ui = await pending.connection;
        if (!current() || !ui) { done(undefined, 'unavailable'); return; }
        if (approval) {
          // Match ask.js's five minutes. The private channel binds the nonce,
          // deadline, id and offered choices before authenticating one event.
          deadline = now() + 300000;
          clock.clearTimeout(timer);
          timer = clock.setTimeout(() => done('cancel', 'unanswered'), 300000);
          timer?.unref?.();
          // Mark the card presented before sending it: once the frame may be on screen, a loss is lost, never a dialog.
          presented = true;
          const kind = approval.data.notifications ? 'notifications' : 'glide-app';
          process.stderr.write(`sleight: card kind=${kind} route=native buttons=Don't allow|${approval.data.thread ? 'Allow in this thread' : 'Allow this session'}|Always allow\n`);
          ui.present(id, approval.data, ['session', 'always', 'cancel'], event => {
            if (closed || settled || context.signal?.aborted || event?.id !== id || ui.authenticate(event) !== true) return;
            if (event.choice === 'expired' || now() >= deadline) return done('cancel', 'unanswered');
            if (event.choice === 'cancel') return done('decline');
            if (event.choice === 'session') return done('accept');
            if (event.choice === 'always') done('always');
          }, { deadline });
          if (!settled) status('waiting');
          return;
        }
        const scope = !scoped ? 'Allow this action once' : session === 'sleight-browser'
          ? 'Allow for this browser worker session only' : 'Allow for this Grok Bot session only';
        // Bound untrusted engine text by UTF-8 bytes, with an explicit truncation marker.
        const bounded = request === undefined ? undefined : cardText(request);
        // Shell engine-payment stops use the same styled surface as shell elicitations.
        const words = request === undefined ? given ?? paymentCardText({ site, ...payment }) : undefined;
        const styled = cardPresentation ?? (presentation && { style: 'ask', host: session || 'Grok Bot', kind: 'action',
          icon: presentation.icon, question: words?.question, detail: words?.detail });
        // Recheck after preparation and host creation, immediately before UI.
        if (!current()) { done(undefined, 'unavailable'); return; }
        deadline = now() + timeoutMs;
        clock.clearTimeout(timer);
        timer = clock.setTimeout(() => done(unanswered, 'unanswered'), timeoutMs);
        timer?.unref?.();
        presented = true;
        if (request === undefined) process.stderr.write(`sleight: card kind=${given ? 'review' : 'payment'} route=` +
          (presentation ? 'shell' : 'native') + " buttons=Don't allow|Allow once\n");
        ui.present(id,
          { view: { clientSession: escapeLabel(session), origin: escapeLabel(site || 'this page'), ...(request === undefined ? {} : { scope }) },
            ...(styled ? { presentation: { ...styled, question: cardText(styled.question), detail: words ? styled.detail : cardText(styled.detail) } } : {}),
            operation: request === undefined
              ? { payment: words }
              : { request: bounded, scope } },
          ['once', 'cancel'], event => {
            if (closed || context?.signal?.aborted) { cancel(); return; }
            if (now() >= deadline) { done(unanswered, 'unanswered'); return; }
            if (ui.authenticate(event) === true) done(event.choice === 'once' ? 'once' : 'cancel');
          },
          { deadline });
        if (!settled) status('waiting');
      })().catch(unavailable);
    });
  }
}

async function probeConsentHost() {
  if (process.platform !== 'darwin') return false;
  const { runScript } = await import('./launch.mjs');
  const result = await runScript('remote-approvals.js', { operation: 'consent-host' });
  return result?.available;
}

// Compile this plugin's accepted helper sources without starting a UI process.
export async function prepareConsentHost({ signal, cacheOnly = false, platform = process.platform,
  loadHost = () => import('./direct-browser/host.mjs') } = {}) {
  if (platform !== 'darwin') return;
  const host = await loadHost();
  if (signal?.aborted) return;
  const native = fileURLToPath(new URL('./direct-browser/native/', import.meta.url));
  // Use setup's exact source bank, including its optional sealed-settings input.
  const { handInventory } = await import('./direct-browser/host-cache.mjs');
  const inventory = handInventory(native);
  if (!host.nativeHelpersBuilt({ inventory }) && (cacheOnly || !await host.appleToolsPresent())) return;
  if (signal?.aborted) return;
  return host.prepareNativeHelpers({ inventory, signal, cacheOnly, waitForBuild: true });
}
async function openConsentHost({ prepared, onLoss, isCurrent } = {}) {
  if (prepared?.status !== 'ready' || !isCurrent()) return;
  const host = await import('./direct-browser/host.mjs');
  if (!isCurrent()) return;
  return host.createNativeUi(prepared.receipt, onLoss);
}
