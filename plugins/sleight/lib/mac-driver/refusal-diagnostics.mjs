import registry from './refusal-sites.json' with { type: 'json' };
import { decodeRefusalSite } from './refusal-site-ids.mjs';
import { imageRevealDiagnostic } from './pointer-result.mjs';

const rawErrors = new Set([1, 0, -25200, -25201, -25202, -25203, -25204, -25205, -25206,
  -25207, -25208, -25209, -25210, -25211, -25212, -25213, -25214, -25220, -25221]);
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
export const safariPopupProofReason = value => integer(value, 1, 8);

// Private records are rebuilt, never spread. The checked-in site census binds
// each number to an exact source call in this build, without exposing text.
export function refusalDiagnostic(line) {
  try {
    const r = JSON.parse(line);
    if (r?.event === 'renderer-cleanup') {
      const { event, version, call, attribute, web, stage, failure, cleanup } = r;
      const valid = a => Array.isArray(a) && a.length === 4 && integer(a[0], 0, 999999) &&
        (!a[0] || decodeRefusalSite(a[0])) && integer(a[1], 0, 99999) && rawErrors.has(a[2]) && integer(a[3], 0, 2);
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || ![25, 26].includes(attribute) ||
          typeof web !== 'boolean' || !integer(stage, 1, 7) || !valid(failure) || !valid(cleanup)) return;
      return { event, version, call, attribute, web, stage, failure, cleanup };
    }
    if (r?.event === 'driver-internal') {
      const { event, version, call, site } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(site, 1, 999999)) return;
      const origin = decodeRefusalSite(site);
      if (origin) return { event, version, call, site, siteName: origin.name };
      return;
    }
    if (r?.event === 'person-proof') {
      const { event, version, call, refused, cause, stage, delivery, upBaseline, generationChanged,
        eventDelta, hidDelta, queueMs, pumpMs, callerWakeMs, totalMs } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(refused, 0, 1) ||
          !integer(cause, refused, 5) || !integer(stage, 0, 4) || !integer(delivery, 0, 4) ||
          ![upBaseline, generationChanged].every(n => integer(n, -1, 1)) ||
          ![eventDelta, hidDelta].every(n => integer(n, -1, Number.MAX_SAFE_INTEGER)) ||
          ![queueMs, pumpMs, callerWakeMs, totalMs].every(n => n === -1 || Number.isFinite(n) && n >= 0 && n <= 600000)) return;
      return { event, version, call, refused, cause, stage, delivery, upBaseline, generationChanged,
        eventDelta, hidDelta, queueMs, pumpMs, callerWakeMs, totalMs };
    }
    if (r?.event === 'gnat1-compare') {
      const { event, version, call, stage, number, attribute, status, expired } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(stage, 0, 16) ||
          !integer(number, 0, 1000000) || !rawErrors.has(status) || status > 0 || typeof expired !== 'boolean') return;
      // DriverFinderComparison uses key order plus AXChildren (10), or the
      // action list (0) and description (1) at stage 4. -1 means no slot.
      const slots = { 2: [-1, 10], 3: [0, 9], 4: [-1, 1], 13: [0, 10], 14: [3, 3] };
      const [low, high] = slots[stage] ?? [-1, -1];
      if (!integer(attribute, low, high) || (status !== 0 && ![2, 4, 11].includes(stage))) return;
      return { event, version, call, stage, number, attribute, status, expired };
    }
    if (r?.event === 'launch-proof') {
      const { event, version, call, app, error, ended, pid, start, bundle, waitedMs } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || ![app, ended, pid, start].every(n => integer(n, 0, 1)) ||
          !Number.isSafeInteger(error) || !integer(bundle, 0, 2) || !integer(waitedMs, 0, 600000)) return;
      return { event, version, call, app, error, ended, pid, start, bundle, waitedMs };
    }
    if (r?.event === 'close-proof') {
      const { event, version, call, ax, children, bound, owned, result } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) ||
          !integer(ax, -1, Number.MAX_SAFE_INTEGER) || !integer(children, -1, 64) ||
          ![bound, owned].every(n => integer(n, -1, 3)) || !integer(result, 0, 4)) return;
      return { event, version, call, ax, children, bound, owned, result };
    }
    if (r?.event === 'image-reveal') return imageRevealDiagnostic(r);
    if (r?.event === 'web-reveal-retry') {
      const { event, version, call, samePid, hitRole, equal } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) ||
          !integer(samePid, -1, 1) || !integer(hitRole, 0, 25) ||
          !integer(equal, samePid === -1 ? -1 : 0, samePid) || (samePid < 1 && hitRole !== 0)) return;
      return { event, version, call, samePid, hitRole, equal };
    }
    if (r?.event === 'web-reveal') {
      const { event, version, call, phase, targetRole, hitRole, verdict, movement, posts, afterMs } = r;
      const hit = phase === 4, read = phase === 2 || phase === 3;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(phase, 1, 6) ||
          ![5, 8, 16, 19, 24, 25].includes(targetRole) || !integer(hitRole, 0, hit ? 23 : 0) ||
          !integer(verdict, 0, hit ? 4 : read ? 1 : 0) || !integer(movement, 0, hit || read && verdict === 1 ? 2 : 0) ||
          (verdict === 4 && (targetRole !== 16 || hitRole !== 6 || posts !== 1 || movement !== 0)) ||
          !integer(posts, -1, 255) || posts === 0 || !integer(afterMs, -1, 600000) ||
          (posts === -1) !== (afterMs === -1)) return;
      return { event, version, call, phase, targetRole, hitRole, verdict, movement, posts, afterMs };
    }
    if (r?.event === 'ax-window-census') {
      const { event, version, call, operation, windowId, postCall, afterMs, onScreen, windowsAX,
        total, exact, fallback, outcome, site, counts, rows } = r;
      const status = n => integer(n, -2147483648, 2147483647);
      const vector = (value, width, valid) => Array.isArray(value) && value.length === width && value.every(valid);
      const predicate = n => integer(n, -1, 1);
      const age = n => integer(n, -1, 600000);
      const desktop = r.desktop;
      if (desktop !== undefined && (onScreen !== 0 || !Array.isArray(desktop) || desktop.length !== 4 ||
          !integer(desktop[0], 0, total) || !integer(desktop[1], 0, 5) || !integer(desktop[2], 0, 4) ||
          !integer(desktop[3], 0, 1))) return;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(operation, 0, 9) ||
          !integer(windowId, 1, 4294967295) || !integer(postCall, 0, call) || !age(afterMs) ||
          (postCall === 0) !== (afterMs === -1) || !predicate(onScreen) || !vector(windowsAX, 2, status) ||
          !integer(total, -1, Number.MAX_SAFE_INTEGER) || !integer(exact, 0, Math.max(total, 0)) ||
          !integer(fallback, 0, Math.max(total - exact, 0)) || !integer(outcome, 0, desktop ? 4 : 3) ||
          !integer(site, 0, 999999) || (site !== 0 && !Object.hasOwn(registry.sites, site)) ||
          !Array.isArray(rows) || rows.length > Math.min(32, Math.max(total, 0)) ||
          !vector(counts, 10, n => integer(n, 0, rows.length))) return;
      const safe = [];
      for (const row of rows) {
        if (!row || typeof row !== 'object') return;
        const { route, afterMs, probeMs, predicates, probeMask, ax, probeAX } = row;
        if (!integer(route, 0, 6) || !age(afterMs) || (postCall === 0) !== (afterMs === -1) ||
            !age(probeMs) || !vector(predicates, 10, predicate) || !integer(probeMask, 0, 1023) ||
            !vector(ax, 9, status) || !vector(probeAX, 9, status)) return;
        safe.push({ route, afterMs, probeMs, predicates, probeMask, ax, probeAX });
      }
      if (counts.some((count, i) => safe.filter(row => row.predicates[i] === 1).length !== count)) return;
      return { event, version, call, operation, windowId, postCall, afterMs, onScreen, windowsAX,
        total, exact, fallback, outcome, site, counts, rows: safe, ...desktop && { desktop } };
    }
    if (r?.event === 'fill-readback') {
      const { event, version, call, grant, samples, verdict } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(grant, 0, 1) ||
          !Array.isArray(samples) || !integer(samples.length, 1, grant ? 4 : 2) ||
          !samples.every(sample => integer(sample, 1, 4)) || !integer(verdict, 0, 8)) return;
      return { event, version, call, grant, samples, verdict };
    }
    if (r?.event === 'safari-value-focus') {
      const { event, version, call, phase, original, role, probe } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(phase, 1, 2) ||
          !integer(original, 1, 3) || !integer(role, 0, 23) || !integer(probe, 0, 4) ||
          (original !== 2 && role !== 0)) return;
      return { event, version, call, phase, original, role, probe };
    }
    // gsaf2 (D43): which D39 census clause decided, and what a present focus relation named (numbers only).
    if (r?.event === 'safari-value-census') {
      // D51: fieldRelations counts the relations that pointed at the field itself (at most 9).
      const { event, version, call, phase, clause, source, target, fieldRelations = 0 } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(phase, 1, 2) ||
          !integer(clause, 0, 10) || !integer(source, 0, 4) || !integer(target, 0, 4) || !integer(fieldRelations, 0, 9) ||
          (source === 0) !== (target === 0) || (clause === 5) !== (source !== 0) || target === 1) return;
      return { event, version, call, phase, clause, source, target, fieldRelations };
    }
    if (r?.event === 'text-epoch-proof') {
      const { event, version, call, route, read, admissionRead, result } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(route, 1, 2) ||
          ![read, admissionRead].every(id => integer(id, 0, Number.MAX_SAFE_INTEGER)) ||
          !integer(result, 0, 5) || (result !== 0 && read === 0)) return;
      return { event, version, call, route, read, admissionRead, result };
    }
    if (r?.event === 'text-belief-focus') {
      const { event, version, call, sentinel, sample } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) ||
          !integer(sentinel, 0, 1) || !integer(sample, 1, 3)) return;
      return { event, version, call, sentinel, sample };
    }
    if (r?.event === 'safari-popup-proof') {
      const { event, version, call, reason } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !safariPopupProofReason(reason)) return;
      return { event, version, call, reason };
    }
    if (r?.event === 'safari-popup-read') {
      const { event, version, call, stage, read, firstRead, complete, expandedMenus, expandedOpeners, liveProved } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(stage, 1, 3) ||
          !integer(read, 1, Number.MAX_SAFE_INTEGER) || !(stage === 3 ? integer(firstRead, 1, read) : firstRead === 0) ||
          ![complete, liveProved].every(n => integer(n, 0, 1)) ||
          ![expandedMenus, expandedOpeners].every(n => integer(n, 0, 10000))) return;
      return { event, version, call, stage, read, firstRead, complete, expandedMenus, expandedOpeners, liveProved };
    }
    if (r?.event === 'safari-popup-candidates') {
      const { event, version, call, before, read, beforeChild, afterChild, sameChild, menus, openers } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(read, 2, Number.MAX_SAFE_INTEGER) ||
          !integer(before, 1, read - 1) || ![beforeChild, afterChild].every(n => integer(n, 0, 6)) ||
          !integer(sameChild, -1, 2) || ![menus, openers].every(n => integer(n, 0, 10000))) return;
      const row = { event, version, call, before, read, beforeChild, afterChild, sameChild, menus, openers };
      const { beforeRaw, afterRaw, beforeProjected, afterProjected } = r;
      if ([beforeRaw, afterRaw, beforeProjected, afterProjected].every(n => n === undefined)) return row;
      if (![beforeRaw, afterRaw].every(n => integer(n, 0, 7)) ||
          ![beforeProjected, afterProjected].every(n => integer(n, 0, 4))) return;
      return { ...row, beforeRaw, afterRaw, beforeProjected, afterProjected };
    }
    if (r?.event === 'safari-popup-check') {
      const { event, version, call, read, firstRead, step, result } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(read, 1, Number.MAX_SAFE_INTEGER) ||
          !integer(step, 1, 32) || !integer(firstRead, 0, step === 7 ? Number.MAX_SAFE_INTEGER : read) ||
          !integer(result, 0, 2)) return;
      const row = { event, version, call, read, firstRead, step, result };
      if (r.detail === undefined) return row;
      if (step !== 6 || result !== 1 || !integer(r.detail, 1, 9)) return;
      return { ...row, detail: r.detail };
    }
    if (r?.event === 'safari-popup-links') {
      const { event, version, call, read, firstRead, stage, checkMs, menu, opener, option, itemCount,
        menuParent, itemParents, links } = r;
      const index = n => integer(n, 1, 10000);
      const age = n => integer(n, checkMs, Number.MAX_SAFE_INTEGER);
      const parent = ([ax, match, ms]) => rawErrors.has(ax) && integer(match, -1, ax === 0 ? 1 : -1) && age(ms);
      const tuple = (row, size) => Array.isArray(row) && row.length === size;
      const link = row => {
        if (!tuple(row, 5)) return false;
        const [ax, shape, count, matches, ms] = row;
        return rawErrors.has(ax) && age(ms) && integer(shape, 0, ax === 0 ? 3 : 0) &&
          integer(count, shape === 1 ? 1 : 0, shape === 2 ? 256 : shape === 1 ? 1 : 0) &&
          integer(matches, 0, count);
      };
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(read, 1, Number.MAX_SAFE_INTEGER) ||
          !integer(firstRead, 1, read) || ![1, 2].includes(stage) ||
          !integer(checkMs, 0, Number.MAX_SAFE_INTEGER) || !index(menu) || !index(opener) ||
          !(option === 0 || stage === 2 && index(option)) || (stage === 1 && (read !== firstRead || checkMs !== 0)) ||
          !integer(itemCount, 1, 10000) || !tuple(menuParent, 3) || !parent(menuParent) ||
          !Array.isArray(itemParents) || itemParents.length > Math.min(256, itemCount) ||
          !itemParents.every(row => tuple(row, 4) && index(row[0]) && parent(row.slice(1))) ||
          !tuple(links, 4) || !links.every(link)) return;
      return { event, version, call, read, firstRead, stage, checkMs, menu, opener, option, itemCount,
        menuParent, itemParents, links };
    }
    if (r?.event === 'recorded-input') {
      const { version, call, readId, key, hit, claim, hitPID } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(readId, 0, Number.MAX_SAFE_INTEGER) ||
          ![key, hit, claim].every(value => integer(value, -1, 10000)) || !integer(hitPID, 0, 2147483647)) return;
      return { event: r.event, version, call, readId, key, hit, claim, hitPID };
    }
    if (r?.event === 'checkout-link') {
      if (r.version !== 1 || !integer(r.call, 1, Number.MAX_SAFE_INTEGER) || r.clause !== 2 || !integer(r.count, 0, 1)) return;
      return { event: r.event, version: 1, call: r.call, clause: 2, count: r.count };
    }
    if (r?.event === 'settings-selection') {
      const counts = row => Array.isArray(row) && row.length === 3 &&
        (row.every(value => value === -1) || integer(row[0], 0, 1) && row.slice(1).every(value => integer(value, 0, 256)));
      if (r.version !== 1 || !integer(r.call, 1, Number.MAX_SAFE_INTEGER) || ![1, 2].includes(r.route) ||
          !integer(r.admitted, 0, 1) || !integer(r.stage, 1, 7) || !integer(r.beforeCount, 0, 256) || !counts(r.first) || !counts(r.second)) return;
      return { event: r.event, version: 1, call: r.call, route: r.route, admitted: r.admitted, stage: r.stage,
        beforeCount: r.beforeCount, first: r.first.slice(), second: r.second.slice() };
    }
    if (r?.event === 'person-evidence') {
      // GPX2: what a person pause rests on. Onset types and small codes only,
      // never a key code, character or position.
      const onsets = [10, 12, 1, 3, 25, 6, 7, 27, 22, 23, 24, 18, 19, 20, 29, 30, 31];
      const { version, types, held, tap, reset, strict, effect, front, pointer } = r;
      if (version !== 1 || !Array.isArray(types) || types.length > onsets.length ||
          !types.every(type => onsets.includes(type)) || ![held, tap, reset].every(n => integer(n, 0, 1)) ||
          !integer(strict, 0, 6) || !integer(effect, 0, 2) || !integer(front, 0, 2) || !integer(pointer, 0, 2)) return;
      return { event: r.event, version, types: types.slice(), held, tap, reset, strict, effect, front, pointer };
    }
    if (r?.event === 'guarded-text-stop') {
      const { event, version, call, basis } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(basis, 1, 7)) return;
      return { event, version, call, basis };
    }
    if (r?.event === 'guarded-text') {
      const { version, call, personInput, receiverChanged, valueChanged, selectionChanged } = r;
      if (![1, 2].includes(version) || !integer(call, 1, Number.MAX_SAFE_INTEGER) ||
          ![personInput, receiverChanged, valueChanged, selectionChanged].every(n => integer(n, 0, 1))) return;
      const row = { event: r.event, version, call, personInput, receiverChanged, valueChanged, selectionChanged };
      if (version === 1) return row;
      const { inputSource, charactersDelivered } = r;
      if (!integer(inputSource, 0, 3) || !integer(charactersDelivered, 0, 65536) ||
          personInput !== Number(inputSource === 1 || inputSource === 2)) return;
      return { ...row, inputSource, charactersDelivered };
    }
    if (r?.event === 'dialog-wait') {
      const { event, version, call, tries, ms, end } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) || !integer(tries, 0, 12) ||
          !Number.isFinite(ms) || ms < 0 || ms > 600000 || !['identified', 'gone', 'limit', 'stop', 'person', 'unavailable'].includes(end)) return;
      return { event, version, call, tries, ms, end };
    }
    if (r?.event === 'browser-input-window') {
      if (r.version !== 1 || !integer(r.call, 1, Number.MAX_SAFE_INTEGER) || ![2, 3, 4, 7, 8, 9].includes(r.operation) ||
          !integer(r.posted, 1, 65536) || !integer(r.windowId, 0, 4294967295) ||
          !Number.isFinite(r.afterMs) || r.afterMs < 0 || r.afterMs > 600000) return;
      return { event: r.event, version: 1, call: r.call, operation: r.operation,
        posted: r.posted, windowId: r.windowId, afterMs: r.afterMs };
    }
    if (r?.event === 'click-identity-resample') {
      const { event, version, call, startMs, finishMs, posts, resamplePosts, admitted } = r;
      if (version !== 1 || !integer(call, 1, Number.MAX_SAFE_INTEGER) ||
          !Number.isFinite(startMs) || startMs < 0 || startMs > 100 ||
          !Number.isFinite(finishMs) || finishMs < startMs || finishMs > 600000 ||
          !integer(posts, 2, 65536) || !integer(resamplePosts, 0, 65536) || !integer(admitted, 0, 1) ||
          (admitted === 1 && (finishMs > 100 || resamplePosts !== 0))) return;
      return { event, version, call, startMs, finishMs, posts, resamplePosts, admitted };
    }
    if (r?.event === 'click-focus-fault') {
      if (r.version !== 1 || !integer(r.call, 1, Number.MAX_SAFE_INTEGER) ||
          ![r.failureSite, r.cleanupSite].every(site => integer(site, 0, 999999) &&
            (site === 0 || Object.hasOwn(registry.sites, site))) || !(r.failureSite || r.cleanupSite) ||
          !Number.isFinite(r.elapsedMs) || r.elapsedMs < 0 || r.elapsedMs > 600000) return;
      return { event: r.event, version: 1, call: r.call, failureSite: r.failureSite, cleanupSite: r.cleanupSite,
        elapsedMs: r.elapsedMs };
    }
    if (r?.event === 'browser-click-send') {
      if (r.version !== 1 || !integer(r.call, 1, Number.MAX_SAFE_INTEGER) || !integer(r.phase, 1, 8) ||
          !Number.isFinite(r.elapsedMs) || r.elapsedMs < 0 || r.elapsedMs > 600000) return;
      return { event: r.event, version: 1, call: r.call, phase: r.phase, elapsedMs: r.elapsedMs };
    }
    if (r?.event === 'click-phase-a') {
      if (r.version !== 1 || !integer(r.call, 1, Number.MAX_SAFE_INTEGER) ||
          !integer(r.activationAttempted, 0, 1) || !Number.isFinite(r.oldestStartedMs) ||
          r.oldestStartedMs < 0 || !Number.isFinite(r.activationAgeMs) ||
          r.activationAgeMs < -1 || r.activationAgeMs > 600000) return;
      const safe = { event: r.event, version: 1, call: r.call, oldestStartedMs: r.oldestStartedMs,
        activationAgeMs: r.activationAgeMs, activationAttempted: r.activationAttempted };
      for (const name of ['session', 'boundWindow', 'person', 'securePreflight', 'identity', 'plan', 'h1', 'f1', 'scale']) {
        const ms = r[name + 'Ms'], calls = r[name + 'AXCalls'];
        if (!Number.isFinite(ms) || ms < 0 || ms > 600000 || !integer(calls, 0, 1000000)) return;
        safe[name + 'Ms'] = ms;
        safe[name + 'AXCalls'] = calls;
      }
      return safe;
    }
    if (r?.event === 'pointer-scroll-drag') {
      if (r.version !== 1 || !integer(r.call, 1, Number.MAX_SAFE_INTEGER) ||
          ![1, 2].includes(r.kind) || !integer(r.scroller, -1, 10000) ||
          !integer(r.posted, 0, 32) || !integer(r.writes ?? 0, 0, 1) ||
          !integer(r.barChanged, -1, 1) || !integer(r.readChanged, -1, 1)) return;
      const safe = { event: r.event, version: 1, call: r.call, kind: r.kind, scroller: r.scroller,
        posted: r.posted, writes: r.writes ?? 0, barChanged: r.barChanged, readChanged: r.readChanged };
      for (const [key, width, limit] of [['frames', 4, 2], ['visible', 4, 2], ['points', 2, 8]]) {
        if (!Array.isArray(r[key]) || r[key].length > limit || r[key].some(row =>
          !Array.isArray(row) || row.length !== 0 && row.length !== width ||
          row.some(n => !Number.isFinite(n) || Math.abs(n) > 1e9))) return;
        safe[key] = r[key];
      }
      for (const [key, limit] of [['roles', 66], ['failures', 8]]) {
        if (!Array.isArray(r[key]) || r[key].length > limit || r[key].some(n => !integer(n, 0, 128))) return;
        safe[key] = r[key];
      }
      if (r.shadowHits !== undefined) {
        if (!Array.isArray(r.shadowHits) || ![0, 2].includes(r.shadowHits.length) ||
            r.shadowHits.some(n => !integer(n, 0, 3))) return;
        safe.shadowHits = r.shadowHits;
      }
      return safe;
    }
    if (r?.event === 'coordinate-witness') {
      if (r.version !== 1 || !integer(r.call, 1, Number.MAX_SAFE_INTEGER) || ![1, 2].includes(r.kind) ||
          !integer(r.expectedPID, 0, 2147483647) || !integer(r.actualPID, 0, 2147483647) || ![0, 1].includes(r.beliefActive)) return;
      const base = { event: r.event, version: 1, call: r.call, kind: r.kind,
        expectedPID: r.expectedPID, actualPID: r.actualPID, beliefActive: r.beliefActive };
      if (r.kind === 2) return rawErrors.has(r.axError) ? { ...base, axError: r.axError } : undefined;
      if (![0, 1].includes(r.available) || !integer(r.checkIndex, 1, 1024)) return;
      if (r.available === 0) return { ...base, available: 0, checkIndex: r.checkIndex };
      if (!integer(r.regionWidth, 1, 16384) || !integer(r.regionHeight, 1, 16384) ||
          r.regionWidth * r.regionHeight > 16777216 || ![0, 1].includes(r.formatEqual)) return;
      const detail = {};
      for (const [key, min, max] of [['changedPixels', -1, r.regionWidth * r.regionHeight],
        ['maxByteDelta', -1, 255], ['minChangedX', -1, r.regionWidth - 1], ['maxChangedX', -1, r.regionWidth - 1],
        ['minChangedY', -1, r.regionHeight - 1], ['maxChangedY', -1, r.regionHeight - 1]]) {
        if (!integer(r[key], min, max)) return;
        detail[key] = r[key];
      }
      for (const [key, min, max] of [['ageMs', 0, Number.MAX_SAFE_INTEGER], ['captureMs', 0, 600000],
        ['nearestChangedPx', -1, 32768]]) {
        if (!Number.isFinite(r[key]) || r[key] < min || r[key] > max) return;
        detail[key] = r[key];
      }
      for (const [key, max] of [['changedToolbarPixels', r.regionWidth * r.regionHeight],
        ['changedContentPixels', r.regionWidth * r.regionHeight], ['maxToolbarDelta', 255], ['maxContentDelta', 255]]) {
        if (r[key] === undefined) continue;
        if (!integer(r[key], -1, max)) return;
        detail[key] = r[key];
      }
      for (const [key, max] of [['mapTruncated', 1], ['listedToolbars', 10000], ['listedWebAreas', 10000]]) {
        if (r[key] === undefined) continue;
        if (!integer(r[key], 0, max)) return;
        detail[key] = r[key];
      }
      for (const key of ['f1ToF2Ms', 'f2ToDownMs']) {
        if (r[key] === undefined) continue;
        if (!Number.isFinite(r[key]) || r[key] < 0 || r[key] > 600000) return;
        detail[key] = r[key];
      }
      return { ...base, available: 1, checkIndex: r.checkIndex, regionWidth: r.regionWidth, regionHeight: r.regionHeight,
        formatEqual: r.formatEqual, ...detail };
    }
    if (r?.event === 'coordinate-recapture') {
      // GPW1: kind 2 is the in-belief re-capture, kind 3 re-witnesses a capture.
      // Cause: 0 admitted, 1 another window or bounds, 2 another scale, 3 pixels moved
      // (kind 2: a byte in the region moved by more than 8 from F1, GPW2). Kind 2 only
      // (GPW3): 4 not comparable (not 8-bit BGRA, another layout or colour space,
      // unreadable), 5 a changed pixel outside the top chrome band.
      if (r.version !== 1 || !integer(r.call, 1, Number.MAX_SAFE_INTEGER) || ![2, 3].includes(r.kind) ||
          ![0, 1].includes(r.admitted) || !integer(r.cause, 0, r.kind === 2 ? 5 : 3)) return;
      const row = { event: r.event, version: 1, call: r.call, kind: r.kind, admitted: r.admitted, cause: r.cause };
      for (const [key, min, max] of [['settledPixels', -1, 16777216], ['settledMaxDelta', -1, 255],
        ['regionWidth', 1, 16384], ['regionHeight', 1, 16384], ['formatEqual', 0, 1],
        ['changedPixels', -1, 16777216], ['maxByteDelta', -1, 255],
        // GPW3, kind 2: the changed box in window points, pixels outside the band,
        // the largest neighbour-difference change, the band and the re-capture's format.
        ['outsideBandPixels', -1, 16777216], ['maxGradientDelta', -1, 510], ['changedMinX', -1, 16384],
        ['changedMinY', -1, 16384], ['changedMaxX', -1, 16384], ['changedMaxY', -1, 16384],
        ['chromeBand', 0, 16384], ['bandFromToolbars', 0, 1], ['pixelFormat', 0, 4294967295], ['bitsPerPixel', 0, 128]]) {
        if (r[key] === undefined) continue;
        if (!integer(r[key], min, max)) return;
        row[key] = r[key];
      }
      return row;
    }
    if (r?.event === 'ax-compare') {
      if (r.version !== 1 || !integer(r.call, 1, Number.MAX_SAFE_INTEGER) || !integer(r.operation, 0, 9) ||
          !Object.hasOwn(registry.sites, r.site) || !integer(r.site, 1, 999999) ||
          ![1, 2, 3, 4, 10, 11, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33].includes(r.compare) ||
          !integer(r.mismatch, 0, 22) || !integer(r.index, 0, 63) || !integer(r.relation, 0, 5) ||
          !integer(r.expectedRole, 0, 23) || !integer(r.sampledRole, 0, 23) ||
          !integer(r.expectedSubrole, 0, 8) || !integer(r.sampledSubrole, 0, 8)) return;
      const detail = {};
      for (const [key, max] of [['censusNodes', 64], ['walkStage', 4], ['walkFailure', 5], ['walkLink', 66]]) {
        if (r[key] === undefined) continue;
        if (!integer(r[key], 0, max)) return;
        detail[key] = r[key];
      }
      for (const [key, max] of [['focusFailure', 3], ['focusSource', 3], ['focusAttribute', 33],
        ['focusAppState', 3], ['focusWindowState', 3], ['focusWebState', 3],
        ['focusAppRole', 23], ['focusWindowRole', 23], ['focusWebRole', 23], ['focusActive', 1],
        ['focusClaim', 2], ['focusClaimFlag', 1]]) {
        if (r[key] === undefined) continue;
        if (!integer(r[key], 0, max)) return;
        detail[key] = r[key];
      }
      if (r.focusAX !== undefined) {
        if (!rawErrors.has(r.focusAX) || typeof r.focusAX !== 'number') return;
        detail.focusAX = r.focusAX;
      }
      if (r.focusMs !== undefined) {
        if (!Number.isFinite(r.focusMs) || r.focusMs < 0 || r.focusMs > 600000) return;
        detail.focusMs = r.focusMs;
      }
      if (r.censusMs !== undefined) {
        if (!Number.isFinite(r.censusMs) || r.censusMs < 0 || r.censusMs > 600000) return;
        detail.censusMs = r.censusMs;
      }
      return { event: 'ax-compare', version: 1, call: r.call, operation: r.operation, site: r.site,
        compare: r.compare, mismatch: r.mismatch, index: r.index, relation: r.relation,
        expectedRole: r.expectedRole, sampledRole: r.sampledRole,
        expectedSubrole: r.expectedSubrole, sampledSubrole: r.sampledSubrole, ...detail };
    }
    if (r?.event !== 'ax-refusal' || r.version !== 1 || !integer(r.call, 1, Number.MAX_SAFE_INTEGER) ||
        !integer(r.operation, 0, 9) || ![1, 2].includes(r.kind) || !integer(r.site, 1, 999999) ||
        !Object.hasOwn(registry.sites, r.site) || !rawErrors.has(r.ax) || !integer(r.attribute, 0, 33)) return;
    return { event: 'ax-refusal', version: 1, call: r.call, operation: r.operation,
      kind: r.kind, site: r.site, ax: r.ax, attribute: r.attribute };
  } catch {}
}

export function createRefusalDiagnosticBudget() {
  let count = 0;
  const generations = new WeakMap(), fallback = {};
  return (record, generation = fallback) => {
    let calls = generations.get(generation);
    if (!calls) { calls = new Map(); generations.set(generation, calls); }
    if (count >= 4096 || (calls.get(record.call) ?? 0) >= 32) return false;
    // At most 4096 retained keys, bounded by the same lifetime allowance.
    calls.set(record.call, (calls.get(record.call) ?? 0) + 1); count++;
    return true;
  };
}
