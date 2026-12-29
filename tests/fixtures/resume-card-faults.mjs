// Loaded with --import: breaks one condition of the resume card (RESUME_CARD_FAULT), for tests/resume-card-faults.test.mjs.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// name: [file, before, after, the test that must fail, or a stopcheck sequence and the rule it must break]
export const FAULTS = {
  'any host': ['relay.mjs', 'const resumeCardHost = () => hostShowsForms &&', 'const resumeCardHost = () =>', 'every other host is as before'],
  'no form support': ['relay.mjs', "clientCanElicit === true && clientName === 'claude-code' &&", "clientName === 'claude-code' &&", 'T3 without form support says to start a new session'],
  'any client name': ['relay.mjs', "clientCanElicit === true && clientName === 'claude-code' &&", 'clientCanElicit === true &&', 'a client that is not Claude Code gets no card'],
  'no mod': ['relay.mjs', 'const asksToResume = () => modHere && resumeCardHost();', 'const asksToResume = () => resumeCardHost();', "without sleight's mod no card comes"],
  'routed': ['relay.mjs', " && !routedStopNotice;\n  // Never in Codex", ";\n  // Never in Codex", 'a routed session keeps its older way'],
  'bare accept': ['mod-attribution.mjs', ' || reply.result.content?.decision !== RESUME_YES', '', 'an accept that names no choice lifts nothing'],
  'no turn limit': ['relay.mjs', 'if (resumeAsked === resumeAskKey()) {', 'if (false) {', 'a no is told once'],
  'never again': ['relay.mjs', 'JSON.stringify([stopSerial, resumeTurn ?? null])', "''", 'a no is told once'],
  'a card each': ['relay.mjs', '    if (!resumeCard) {\n      if (resumeAsked', '    if (true) {\n      if (resumeAsked', 'two calls at once share one card'],
  'form left open': ['relay.mjs', "if (card.form !== undefined) cancelElicitation(card.form, 'sleight no longer needs this answer.');", '', 'a Stop pressed while the card is open wins'],
  'cancelled call': ['relay.mjs', "if (!resumeCard.calls.size) withdrawResumeCard({ unanswered: true });", '', 'a card whose call was cancelled goes away'],
  'pane asks': ['relay.mjs', '&& !modAttributed(msg)) { askToResume', ') { askToResume', "the pane's own read brings no card"],
  'silent cleanup': ['relay.mjs', 'resumeQuestion(stoppedWork, stopUncertain, ', 'resumeQuestion(stoppedWork, false, ', 'an unconfirmed cleanup is on the card'],
  'lost Stop': ['relay.mjs', 'if (!held && !closing) {', 'if (false) {', 'a Stop from before a relay restart still holds'],
  'engine press': ['relay.mjs', 'if (!nativeRuntime) { stopOwed = asksToResume(); keepStop(); stopSerial++; relayReplaced = false; withdrawResumeCard(); }', '', 'on the ChatGPT engine a Stop pressed while the card is open wins'],
  'engine gate': ['relay.mjs', "!!closing && stopFinished && gate === 'stop')", 'false)', 'a restart that failed after a yes'],
  'Stop during an Escape': ['relay.mjs', "if (!held && closing && nativeRuntime) latchStop('mod-esc');", '', 'a Stop the relay first hears of during an Escape'],
  'Stop not kept': ['relay.mjs', 'stopOwed = asksToResume(); keepStop(); ', '', 'a Stop pressed while the engine is failing'],
  'mod denies': ['register.tsx', 'if (await resumesByCard($, state)) return await syncStop', 'if (false) return await syncStop', 'the mod lets a stopped call through to the card'],
  'mod forgets': ['register.tsx', 'return held ? stopRefusal(false) : undefined', 'return undefined', "a T3 session that can't show the card"],
  // The review's points (Astra, 2026-12-23).
  'message lifts': ['relay.mjs', 'const onlyCardResumes = hostShowsForms;', 'const onlyCardResumes = false;', 'in T3 no message, resume or old resume frame'],
  'mod reports a message': ['register.tsx', "decision.origin === 'bridge') && !await resumesByCard($, state)", "decision.origin === 'bridge')", 'in T3 the mod reports no message'],
  'replaced relay': ['register.tsx', 'answer.relay !== state.relayName', 'false', 'one mod, two relays'],
  'silent relay': ['register.tsx', "if (!answer || answer === 'no card') return relaySilent\n  if (!held", "if (!answer || answer === 'no card') return undefined\n  if (!held", 'a malformed reply to the check'],
  'check that throws': ['register.tsx', 'syncStop($, state).catch(() => relaySilent)', 'syncStop($, state)', 'a check that throws refuses the call'],
  'slow start asks': ['register.tsx', 'if (!held && state.relayName !== undefined && answer', 'if (!held && answer', 'a slow start asks nothing'],
  'unchecked replay': ['register.tsx', 'await resumesByCard($, state) ? await syncStop($, state, replayStopped).catch(() => relaySilent) : undefined', 'undefined','a glove Stop at a replay, then a replaced relay'],
  'replay on a stopped relay': ['register.tsx', 'answer.sleightStopped ? ifStopped : undefined', 'undefined', 'a replay runs on a running relay'],
  'replay without a reply': ['register.tsx', 'if (denial || await read($, stopped)', 'if (denial && denial !== relaySilent || await read($, stopped)', 'a replay whose check gets no reply'],
  'replay after the yes': ['register.tsx', 'if (!await resumesByCard($, state) && await read($, stopped)', 'if (await read($, stopped)', 'a replay runs on a running relay'],
  'replay checked everywhere': ['register.tsx', 'const denial = await resumesByCard($, state) ? await', 'const denial = true ? await', 'in other hosts a replay is as before'],
  'unchecked reply': ['register.tsx', "typeof sleightStopped === 'boolean' && typeof relay === 'string' && relay ?", 'true ?', 'a malformed reply to the check'],
  'endless check': ['register.tsx', '{ restarted } : {}) } }, true)', '{ restarted } : {}) } })', 'a check that never gets a reply'],
  'refusal as silence': ['register.tsx', "if (answer === 'no card' && state.relayName === undefined)", 'if (false)', "a T3 session that can't show the card"],
  'tools left out': ['register.tsx', "['js_reset', 'document_scope', 'review_changes', 'flow_exception']", '[]', 'js_reset and the optional tools'],
  'tools everywhere': ['register.tsx', "'sleight' || !await resumesByCard($, state)) return next(e)", "'sleight') return next(e)", 'js_reset and the optional tools'],
  'tools leave the turn open': ['register.tsx', 'if (denial) return { deny: denial }\n    state.usedThisTurn = true\n    return next(e)', 'if (denial) return { deny: denial }\n    return next(e)', 'js_reset and the optional tools'],
  'no reason': ['relay.mjs', 'relayReplaced = frame.restarted === true;', '', 'one mod, two relays'],
  'yes without proof': ['relay.mjs', 'if (resumeCard === card && stopHeld() && !stopProven) card.end', 'if (false) card.end', 'on the ChatGPT engine a yes without'],
  'proof without leases': ['relay.mjs', 'stopProven = nativeRuntime ? stopSafe : stopReleased;', 'stopProven = stopCollected;', 'without the release of its windows'],
  'proof kept too long': ['relay.mjs', 'resumeRequested = false; stopProven = false;', 'resumeRequested = false;', 'a Stop that no cleanup followed'],
  'fault as a Stop': ['relay.mjs', "if (!closing) gate = 'fault';", '', 'a fault after a resume is no Stop'],
  'late frame': ['relay.mjs', 'const current = frame.order > resumeOrder;', 'const current = true;', 'frames that arrive late'],
  'one name only': ['relay.mjs', '      modStops.add(frame.held);', '      modStops.clear(); modStops.add(frame.held);', 'a Stop is not pressed twice'],
  'old arguments': ['relay.mjs', 'else if (fitsAfterWait(call.params.name, call.params.arguments)) clientLine', 'else if (true) clientLine', 'after a yes, when another window is selected'],
  'open turn': ['register.tsx', 'if (state.cardHost) state.usedThisTurn = true; ', '', 'in T3 a turn that used only an app tool'],
  // A Stop outlives the process that T3 closes (stopkeep1).
  'Stop not marked': ['relay.mjs', "if (after.mode === 'stopped' && after.by !== 'thread') keepStop();", '', 'outlives the process that T3 closes'],
  'second Stop not marked': ['relay.mjs', "if (again && by !== 'thread') keepStop(); };", '};', '30 days count from the last Stop'],
  'engine Stop not marked': ['relay.mjs', 'stopOwed = asksToResume(); keepStop();', 'stopOwed = asksToResume();', 'on the ChatGPT engine a Stop outlives its process'],
  "mod's Stop not marked": ['relay.mjs', '{ stopOwed = true; keepStop(); }', 'stopOwed = true;', 'a Stop only the mod knew'],
  'lost panel not marked': ['relay.mjs', "after.by !== 'thread') keepStop();", "!['thread', 'control-lost'].includes(after.by)) keepStop();", 'a Stop only the mod knew'],
  'a start counts as a Stop': ['relay.mjs', "after.by !== 'thread') keepStop();", 'true) keepStop();', 'a decline, a dismissed card'],
  'unreadable means running': ['thread-approvals.mjs', "['unreadable']", '[]', 'a mark that cannot be read'],
  'unreadable asks every time': ['thread-approvals.mjs', "['unreadable']", "['stopped-' + Math.random()]", 'a folder that becomes unreadable'],
  'mark left after the yes': ['relay.mjs', 'if (running) void clearStops(marks);', '', 'outlives the process that T3 closes'],
  'files gone too early': ['relay.mjs', 'for (const name of marks ?? []) answeredStops.add(name);', 'for (const name of marks ?? []) answeredStops.add(name); await clearStops(marks);', 'the files go only once'],
  'mark gone after a no': ['relay.mjs', 'if (!proof) { card.end(false); return; }', 'if (!proof) { await threadApprovals?.endStops(marks); card.end(false); return; }', 'a decline, a dismissed card'],
  'a yes ends every Stop': ['relay.mjs', 'answeredStops.add(name);\n', 'answeredStops.add(name);\n    for (const name of threadStops()?.stops() ?? []) answeredStops.add(name);\n', 'from another process while the card is open'],
  'newer Stop not seen': ['relay.mjs', 'if (newerStop()) card.end(false, NEWER_STOP);', '', 'on Glide too a yes leaves a Stop'],
  'newer Stop not seen at the start': ['relay.mjs', 'disposed || newerStop())', 'disposed)', 'from another process while the fresh engine starts'],
  'running process not told': ['relay.mjs', '(stopHeld() || newerStop() && adoptStop()) && !mod', 'stopHeld() && !mod', 'a process that was already running'],
  'replay not told': ['relay.mjs', 'sleightStopped: stopHeld() || newerStop() && adoptStop()', 'sleightStopped: stopHeld()', 'a process that was already running'],
  'card before the write': ['relay.mjs', '    await saving;\n', '', 'a card that opens before'],
  'reply before the write': ['relay.mjs', 'if (saving) void saving.then(send); else send();', 'send();', "Only the Stop's reply waits"],
  'silent about an unsaved Stop': ['relay.mjs', '{ stopSaved = saved; }', '{ stopSaved = true; }', 'a Stop that cannot be saved'],
  'a failed write counts': ['thread-approvals.mjs', "mode: 0o600 })).then(() => true, unmarked)", "mode: 0o600 })).then(() => true, error => { unmarked(error); return true; })", 'a Stop that cannot be saved'],
  'silent second Stop': ['relay.mjs', 'asksToResume() ? stopSaved ? stopRecoveryCard : stopRecoveryUnsaved : namedNoMod()', 'asksToResume() ? stopRecoveryCard : namedNoMod()', 'a Stop that cannot be saved'],
  'left mark blocks': ['relay.mjs', 'for (const name of marks ?? []) answeredStops.add(name);', '', 'a mark that a yes cannot remove'],
  'silent about a left mark': ['relay.mjs', 'stopLeft = !await threadApprovals', 'await threadApprovals', 'a mark that a yes cannot remove'],
  'tells it every time': ['relay.mjs', '      stopLeft = false;\n', '', 'a mark that a yes cannot remove'],
  'open mark': ['thread-approvals.mjs', "{ flag: 'wx', mode: 0o600 }", "{ flag: 'wx' }", 'outlives the process that T3 closes'],
  'old list takes the Stop': ['thread-approvals.mjs', 'Math.max(...used)', 'Math.min(...used)', '30 days count from the last Stop'],
  'cleanup takes the whole folder': ['thread-approvals.mjs', 'fs.rmdirSync(folder)', 'fs.rmSync(folder, { recursive: true })', 'clearing an old thread'],
  'cleanup follows a link': ['thread-approvals.mjs', 'fs.lstatSync(folder).isDirectory()', 'true', 'clearing an old thread'],
  'shutdown leaves a write': ['relay.mjs', 'recordingClosed, saving]', 'recordingClosed]', 'waits until every Stop is on the disk'],
  'only the last write': ['relay.mjs', '[threadApprovals.keepStop(), saving]', '[threadApprovals.keepStop()]', 'waits until every Stop is on the disk'],
  'card after the last write only': ['relay.mjs', '[threadApprovals.keepStop(), saving]', '[threadApprovals.keepStop()]', 'a card after two presses'],
  'runs without a card': ['relay.mjs', '(markHeld || newerStop() && adoptStop())) {', 'false) {', 'finds a Stop and cannot show the card'],
  'running without a card, not told': ['relay.mjs', '(markHeld || newerStop() && adoptStop())) {', 'markHeld) {', 'finds a Stop and cannot show the card'],
  'Codex takes the Stop': ['relay.mjs', "clientName === 'claude-code' ? threadApprovals : undefined", 'threadApprovals', 'finds a Stop and cannot show the card'],
  // Races only stopcheck reaches.
  'T3 starts the thread again': ['thread-approvals.mjs', "filter(name => name.startsWith('stopped'))", 'filter(() => false)', 'card: stop, answer:stopped, thread:restart', 'action-while-stopped'],
  'another process stops': ['relay.mjs', 'name => !answeredStops.has(name)', '() => false', 'card: stop, answer:stopped, call, card:yes, peer:stop', 'action-while-stopped'],
  'old yes': ['relay.mjs', "cleanupFailedAgain = false; stopSerial++; relayReplaced = false; withdrawResumeCard(); ", 'cleanupFailedAgain = false; stopSerial++; ', 'card: stop, answer:stopped, call, stop', 'stale-card'],
  'press after withdrawal': ['relay.mjs', 'if (args.sleight_stop === true) { if (!nativeRuntime)', 'if (false) { if (!nativeRuntime)', 'card: stop, answer:stopped, call, stop, call', 'second-card'],
  'expired form': ['relay.mjs', "const timer = setTimeout(() => cancelElicitation(id, 'No answer came within 5 minutes.')", "const timer = setTimeout(() => finish({ result: { action: 'cancel' } })", 'card: stop, answer:stopped, call, card:expire', 'stale-card'],
  'Codex card': ['relay.mjs', 'const asksToResume = () => modHere && resumeCardHost();', 'const asksToResume = () => hostShowsForms && clientCanElicit === true;', 'codex: call, glove, call', 'card-outside-claude'],
  'Codex text': ['relay.mjs', 'stopRecoveryUnsaved : namedNoMod() ? stopRecoveryNoMod : modPersonPromptAttributable &&', 'stopRecoveryUnsaved : modPersonPromptAttributable &&', 'codex: call, glove', 'wrong-way-out'],
};
const planted = process.env.RESUME_CARD_FAULT;
if (planted) {
  const [file, before, after] = FAULTS[planted];
  registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith('/plugins/sleight/' + (file === 'register.tsx' ? 'hooks/' : 'lib/') + file)) return loaded;
    return { ...loaded, source: plant(String(loaded.source), before, after) };
  } });
}
function plant(source, before, after) {
  assert.ok(source.includes(before), 'planted fault anchor: ' + planted);
  return source.replace(before, () => after);
}
// The mod is read as text and transpiled (mod-stop-text.mjs), so the loader never sees it.
export const plantInMod = source => planted && FAULTS[planted][0] === 'register.tsx' ? plant(source, FAULTS[planted][1], FAULTS[planted][2]) : source;
