// A PersonPrompt as the relay makes one from the mod's prompt.submit frame (mod-attribution.mjs), for stop-state tests.
// Kept apart from mod-attribution.mjs so tests that mutate the attribution module can import MOD_META before their hook.
import { verifyPersonPrompt } from '../../plugins/sleight/lib/mod-attribution.mjs';
import { MOD_META } from './mod-attribution.mjs';

export const personPrompt = (origin = 'composer') => verifyPersonPrompt({ jsonrpc: '2.0', id: 'person', method: 'tools/call',
  params: { name: 'turn_ended', arguments: { sleight_person_prompt: origin }, _meta: MOD_META } }, { modHost: true });
