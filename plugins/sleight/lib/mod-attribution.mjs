// The one test of the Claude Code mod's call attribution, and the only place a PersonPrompt is made (GCK1 C3).
// A PersonPrompt, or a yes on the resume card, is the proof mac-driver/stop.mjs lift() takes. Its constructor is private to this module, so no other
// code can make one, and each proof lifts at most once.

// Claude Code 2.1.309 stamps mod calls separately from API/model calls. Never
// coerce a value or accept a new prefix without a measured host contract.
export const modToolUseId = value => typeof value === 'string' && value.length === 45 && /^toolu_plugin_[0-9a-f]{32}$/.test(value);

// modHost is the relay's own host decision (Claude Code with the mod, not Grok). The id is the host's stamp.
export const modAttributed = (message, modHost) => modHost === true && modToolUseId(message?.params?._meta?.['claudecode/toolUseId']);

const PERSON_ORIGINS = ['composer', 'bridge'];
const prompts = new WeakSet();

// A person's message, as the mod reports it on prompt.submit: turn_ended with exactly { sleight_person_prompt: origin }.
// Mods that send no such frame report it in their turbo begin frame, which must carry the relay's current envelope.
export function verifyPersonPrompt(message, { modHost, envelope } = {}) {
  if (message?.method !== 'tools/call' || message.params?.name !== 'turn_ended' || message.id === undefined) return undefined;
  if (!modAttributed(message, modHost)) return undefined;
  const args = message.params.arguments;
  if (!args || typeof args !== 'object' || Object.keys(args).length !== 1) return undefined;
  let origin, retries;
  // The person's /sleight resume. The mod sends it only for a command Claude Code stamped as theirs.
  if (Object.hasOwn(args, 'sleight_person_resume')) origin = args.sleight_person_resume;
  else if (Object.hasOwn(args, 'sleight_person_prompt')) {
    const prompt = args.sleight_person_prompt;
    if (typeof prompt === 'string') origin = prompt;
    else if (prompt && Object.keys(prompt).sort().join() === 'origin,retries') {
      if (!Array.isArray(prompt.retries) || !prompt.retries.length || prompt.retries.length > 8 ||
          !prompt.retries.every(id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id))) return undefined;
      origin = prompt.origin;
      retries = Object.freeze([...prompt.retries]);
    } else {
      // Prior stamped frames still identify the origin, never the order.
      if (!prompt || Object.keys(prompt).sort().join() !== 'origin,startedUs' ||
          !Number.isSafeInteger(prompt.startedUs) || prompt.startedUs <= 0 ||
          prompt.startedUs > Number(process.hrtime.bigint() / 1000n)) return undefined;
      origin = prompt.origin;
    }
  }
  else if (Object.hasOwn(args, 'sleight_turbo')) {
    const frame = args.sleight_turbo;
    if (!envelope || !frame || frame.event !== 'begin' || frame.version !== envelope.version ||
        frame.session !== envelope.session || frame.nonce !== envelope.nonce) return undefined;
    origin = frame.origin;
  }
  if (!PERSON_ORIGINS.includes(origin)) return undefined;
  const proof = Object.freeze({ kind: 'person-prompt', origin, ...retries ? { retries } : {} });
  prompts.add(proof);
  return proof;
}

// The person's yes on the relay's own "Resume sleight?" form, in a host that puts Claude Code's forms in front of a person
// and lets no agent answer them (T3 Code). Only this exact answer counts: a bare accept proves nobody read the question.
export function verifyResumeCard(reply, { hostShowsForms } = {}) {
  if (hostShowsForms !== true || reply?.result?.action !== 'accept' || reply.result.content?.decision !== RESUME_YES) return undefined;
  const proof = Object.freeze({ kind: 'resume-card' });
  prompts.add(proof);
  return proof;
}
// T3 Code shows a form with a required field only if one choice is a plain "Allow", "Accept" or "Approve".
export const RESUME_YES = 'Allow';

// True once for each proof this module made, false for anything else.
export const takePersonPrompt = proof => prompts.delete(proof);
