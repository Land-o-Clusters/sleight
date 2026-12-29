// `sleight-mcp allow add <app>...`: Always allow for apps by name, for hosts whose form can't offer it. After the launcher's
// terminal check, confirmAllowAdd resolves every name to one bundle ID, measures its signer, and only then asks for Touch
// ID or the password, on a sheet that names those IDs. saveConfirmed writes what was confirmed and nothing else.
import { resolveApp } from './remote-approvals.mjs';
import { forbiddenTargetWarning } from './blocked-apps.mjs';
import { protectedAppRefusal, terminalName } from './app-policy.mjs';
import { addPreapproved, preapprovedSignerName } from './preapproved.mjs';
import { allowSheets, highStakesChange } from './person-confirm.mjs';
import { measuredSigner } from './app-signer.mjs';
import { SETTINGS_BUILD_POLICY } from './settings-build-policy.mjs';

const plain = text => String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');
const named = apps => plain(apps.map(app => app.name).join(' and '));

/** { confirmed, left, refusal }: the apps to save as { id, name, launchTeam }, the ones that weren't confirmed, and why.
 *  confirm(args) shows one sheet and gives a refusal line or nothing. */
export async function confirmAllowAdd(names, { confirm, catalog, signer = measuredSigner, enforce = SETTINGS_BUILD_POLICY.enforce,
  notice = text => process.stderr.write(text) } = {}) {
  const refuse = text => ({ confirmed: [], left: [], refusal: `sleight: ${plain(text)} Nothing changed.` });
  if (enforce) return refuse("In this build only sleight's own card can always allow an app.");
  if (names.length > 9 || names.some(name => name.length > 100)) return refuse('Add at most 9 apps at a time.');
  const { apps = [] } = await catalog() ?? {};
  const find = name => {
    const byId = apps.filter(app => app.id.toLowerCase() === name.toLowerCase());
    return byId.length ? byId.length === 1 ? byId[0] : undefined : resolveApp(name, apps);
  };
  const found = names.map(find), unknown = names.filter((_, index) => !found[index]);
  if (unknown.length) return refuse(`No single installed app is called ${unknown.join(' or ')}.`);
  const chosen = [...new Map(found.map(app => [app.id, app])).values()];
  const refused = chosen.filter(app => forbiddenTargetWarning(app.id) || terminalName(app.id) || protectedAppRefusal(app.id));
  if (refused.length) return refuse(`${named(refused)} can't be always allowed.`);
  const left = await Promise.all(chosen.map(async app => ({ id: app.id, name: plain(app.name), launchTeam: await signer(app) })));
  const unsigned = left.filter(app => !app.launchTeam);
  if (unsigned.length) return refuse(`sleight couldn't verify who signed ${named(unsigned)}, or it's outside the Applications folders.`);
  // Another developer's copy can carry an Apple bundle ID, and the sheet shows only the ID.
  const posing = left.filter(app => app.id.toLowerCase().startsWith('com.apple.') && app.launchTeam !== 'apple');
  if (posing.length) return refuse(`${named(posing)} has an Apple bundle ID, but macOS didn't sign it as part of the system. Use Always allow on its card.`);
  const unshown = left.filter(app => highStakesChange(['allow', 'add', app.id])?.key !== 'allow-add');
  if (unshown.length) return refuse(`The confirmation can't show the bundle ID of ${named(unshown)}. Use Always allow on its card.`);
  notice(left.map(app => `sleight: ${app.name} (${app.id}) is signed by ${preapprovedSignerName(app.launchTeam)}.\n`).join(''));
  const confirmed = [];
  for (const ids of allowSheets(left.map(app => app.id))) {
    const refusal = confirm ? await confirm(['allow', 'add', ...ids]) : 'sleight: allow add needs a confirmation, so nothing changed.';
    if (refusal) return { confirmed, left, refusal };
    confirmed.push(...left.splice(0, ids.length));
  }
  return { confirmed, left };
}

/** Saves what the person confirmed, with the signer measured before the sheet. The exit code. */
export function saveConfirmed({ confirmed = [], left = [], refusal } = {}, { add = addPreapproved, out = text => process.stdout.write(text) } = {}) {
  for (const { id, name, launchTeam } of confirmed) out(add(id, 'high', { launchTeam })
    ? `Always allowed: ${name} (${id}), signed by ${preapprovedSignerName(launchTeam)}. Payments still ask.\n` : `${name} was already always allowed.\n`);
  if (!confirmed.length || left.length) {
    out(`${refusal ?? 'sleight: nothing was confirmed, so nothing changed.'}\n${left.length ? `Not added: ${named(left)}.\n` : ''}`);
    return 3;
  }
  return 0;
}
