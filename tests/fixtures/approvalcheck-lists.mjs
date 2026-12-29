// The person's Always list for tests/fixtures/approvalcheck-world.mjs, in a file of its real kind under a temporary home.
// Versions before 2.0 could only read the list in the real home, so they get a plain object, and nobody else can edit it.
import * as fs from 'node:fs';
import { dirname } from 'node:path';

export function personsLists(product, { home, rows, fresh, written, onSave }) {
  const own = !!product.threadApprovals;
  if (!own) {
    let list = new product.PreapprovedApps({ version: 1, apps: rows });
    return { storage: { load: () => list, live: () => ({ list: () => list.list(), allows: (...a) => list.allows(...a), add: (...a) => list.add(...a), launchTeam: a => list.launchTeam(a),
      unbound: a => list.unbound?.(a), allowsNotifications: () => list.allowsNotifications?.() }), add: async (...entry) => { onSave(entry); list.add(...entry); },
    enroll: async (app, signer, { audit } = {}) => { audit?.('enrolled'); list = new product.PreapprovedApps({ version: 1, apps: rows.map(e => e.app === app ? { ...e, launchTeam: signer } : e) }); return 'enrolled'; } } };
  }
  const file = product.preapprovedFile(home), load = () => product.loadPreapproved(fs, { file });
  if (fresh) {
    fs.mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify({ version: 1, apps: rows }), { mode: 0o600 });
  }
  return {
    storage: { load, live: first => product.livePreapproved(first, { file, load }),
      add: async (app, risk, options) => { onSave([app, risk, options]); await written(product.addPreapprovedAsync(app, risk, { ...options, home })); },
      // Recording the signer of an app the person saved by hand is not a new approval, so onSave doesn't hear of it.
      enroll: (app, signer, options) => written(product.enrollPreapprovedTeamAsync(app, signer, { ...options, home })) },
    // What the person does in a terminal or in sleight's menu: another process writes the file, and nobody tells the relay.
    allow: (app, risk, launchTeam) => product.addPreapproved(app, risk, { launchTeam, home }),
    remove: app => app === undefined ? product.removeAllPreapproved({ home }) : product.removePreapproved(app, { home }),
  };
}
