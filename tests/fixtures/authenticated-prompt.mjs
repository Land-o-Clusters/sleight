import assert from 'node:assert/strict';
import { MOD_META } from './mod-attribution.mjs';

export async function promptTurns(call) {
  const bootstrap = await call('turn_ended', { sleight_turbo: { event: 'bootstrap' } }, MOD_META);
  assert.equal(bootstrap.isError, false);
  const { sleightTurbo } = JSON.parse(bootstrap.content[0].text);
  let turn = 0;
  return {
    begin(text, { origin = 'composer', meta = MOD_META } = {}) {
      return call('turn_ended', { sleight_turbo: { ...sleightTurbo, event: 'begin',
        turn: 'fixture-' + ++turn, text, origin, turbo: false } }, meta);
    },
    end() {
      return call('turn_ended', { sleight_turbo: { ...sleightTurbo, event: 'end' } }, MOD_META);
    },
    personPrompt() {
      return call('turn_ended', { sleight_person_prompt: 'composer' }, MOD_META);
    },
  };
}
