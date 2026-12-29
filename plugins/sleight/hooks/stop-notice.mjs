// Unknown prompt provenance gets session recovery. Only the pane addresses the person.
const personRecovery = "Stop holds until the person's /sleight resume or two messages.";
const paneRecovery = 'Type /sleight resume, or send two messages.';
const sessionRecovery = 'Start a new session to continue.';
const refusal = 'The user stopped sleight.';
// Before the person's first message the relay can't tell the terminal from a host whose messages it can't attribute.
export const stopRecoveryUnknown = 'In a terminal, type /sleight resume or send two messages. In any other app, start a new session.';
export const stopRecovery = (person, pane = false) => person ? (pane ? paneRecovery : personRecovery) : sessionRecovery;
export const stopRefusal = person => `${refusal} ${stopRecovery(person)}`;
// Codex, Cursor and other hosts without sleight's mod: no message, command or card ends a Stop there.
export const stopRecoveryNoMod = 'Stop lasts for this thread; start a new session (a new thread or chat) to continue.';
// T3 Code stamps no message as the person's, so its own form ends a Stop there (LAWS D209).
export const stopRecoveryCard = 'The next time Claude needs sleight, this thread asks "Resume sleight?".';
export const stopRecoveryUnsaved = 'The next time Claude needs sleight, this thread asks "Resume sleight?". This Stop couldn\'t be saved: it ends when T3 closes the thread.';
// This T3 session can't show the card, and an earlier process of the thread was stopped.
export const stopRecoveryThread = 'Stop lasts for this thread; start a new thread to continue.';
export const resumeByCardOnly = `Only a yes on the "Resume sleight?" card ends a Stop here. ${stopRecoveryCard}`;
// The relay didn't answer the mod. A call sent now could start a new relay that knows of no Stop.
export const relaySilent = "sleight didn't answer, so this call didn't run. Send it once more.";
// A replay the person starts runs outside a turn, where T3 can't show the card.
export const replayStopped = 'sleight is stopped, so the replay didn\'t start: ask Claude to use an app, then answer the "Resume sleight?" card in this thread.';
export const stopNoticeInventory = () => [personRecovery, paneRecovery, sessionRecovery, refusal];
