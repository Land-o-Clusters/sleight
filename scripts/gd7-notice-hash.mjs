// Print the hash used by tests/prompt-budget.test.mjs after a refusal-text change.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { noticeInventory, sharedNoticeInventory, taggedNoticeInventory, hookNoticeInventory } from '../bench/prompt-budget.mjs';
import { nativeArgumentError } from '../plugins/sleight/lib/native-arguments.mjs';
import { PREAPPROVED_PROBLEM_NOTICE, PREAPPROVED_DUPLICATE_NOTICE } from '../plugins/sleight/lib/preapproved.mjs';
import { shellGuardReason } from '../plugins/sleight/hooks/shell-guard.mjs';
import { siteConsentQuestion } from '../plugins/sleight/lib/engine-site-consent.mjs';
const recovery = ['pressKey', 'typeText'].flatMap(method => [nativeArgumentError(method, [52, 'fixture']), nativeArgumentError(method, [])]);
const appPolicy = Object.values(JSON.parse(readFileSync(new URL('../plugins/sleight/lib/app-policy/categories.json', import.meta.url))))
  .flatMap(({ sentence, overrideSentence, cardRisk }) => [sentence, ...overrideSentence ? [overrideSentence] : [], cardRisk]);
const texts = [...noticeInventory(), ...sharedNoticeInventory(), ...taggedNoticeInventory(), ...hookNoticeInventory()].map(row => row.text)
  .concat(recovery, appPolicy,
    [PREAPPROVED_PROBLEM_NOTICE, PREAPPROVED_DUPLICATE_NOTICE], shellGuardReason,
    siteConsentQuestion({ app: '<app>', title: '<title>' }));
console.log(createHash('sha256').update(JSON.stringify(texts)).digest('hex'));
