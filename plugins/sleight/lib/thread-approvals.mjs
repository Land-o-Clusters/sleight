// LAWS D211: in a T3 Code Claude thread one yes to an app covers it in that thread, also after T3 closed the idle Claude
// process and started it again with the same session ID. Each thread has a list of its own beside the Always list, in the same
// format and with the same lock, checks and write guard. The relay uses it only where a person answers the host's form.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { terminalSelector } from './app-policy.mjs';
import { measuredSigner } from './app-signer.mjs';
import { PreapprovedApps, addPreapprovedAsync, editOut, livePreapproved, loadPreapproved, revokedAt, threadsFolder } from './preapproved.mjs';
import { SETTINGS_BUILD_POLICY } from './settings-build-policy.mjs';

const THREAD = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const UNUSED_MS = 30 * 24 * 60 * 60 * 1000;
const appOf = entry => entry.split(' ').at(-1);

/** The approvals of this T3 thread, or undefined anywhere else. An entry is "<what> <bundle ID>": `app` for a yes on the
 *  ChatGPT engine, `glide` for one on Glide, or the tool that asked. Node never writes sealed settings, so there it's off. */
export function threadApprovals({ env = process.env, home, now = Date.now, signer = measuredSigner, enforce = SETTINGS_BUILD_POLICY.enforce, io = fs.promises } = {}) {
  const thread = env.CLAUDE_CODE_SESSION_ID;
  if (enforce || env.CLAUDE_CODE_ENTRYPOINT !== 't3-code' || !THREAD.test(thread ?? '')) return undefined;
  const root = threadsFolder(home), file = join(root, thread, 'preapproved.json'), load = () => loadPreapproved(fs, { file });
  let names = [];
  try { names = fs.readdirSync(root); } catch {}
  for (const name of names) if (THREAD.test(name) && name !== thread) try {
    // The newest file counts, so an old list never takes a fresh Stop with it. Only the files looked at go: a Stop saved
    // meanwhile keeps the folder.
    const folder = join(root, name), files = fs.lstatSync(folder).isDirectory() ? fs.readdirSync(folder).map(file => join(folder, file)) : [];
    const used = files.map(file => fs.lstatSync(file).mtimeMs);
    if (used.length && now() - Math.max(...used) > UNUSED_MS) { files.forEach(file => fs.unlinkSync(file)); fs.rmdirSync(folder); }
  } catch {}
  let first;
  try { first = load(); } catch { first = new PreapprovedApps({ version: 1, apps: [] }); } // an unreadable list allows nothing
  const list = livePreapproved(first, { file, load }), signers = new Map();
  const failed = error => { process.stderr.write(`sleight: this thread's approvals weren't updated: ${error.message}\n`); };
  let unsaved;
  let own, writes = Promise.resolve();
  const queue = write => { const done = writes.then(write); writes = done.catch(() => {}); return done; };
  const drop = app => { // under the lock, so that a list nobody can read right now isn't taken for an empty one
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return;
    own = app;
    try { editOut(entry => appOf(entry) === app, { file }); list.list(); } finally { own = undefined; }
  };
  // LAWS D209: only a yes on the resume card ends a Stop, so each one leaves an empty file that outlives the process T3
  // closes. Each has a name of its own, and a yes takes away the ones its card stood for. Any process of the thread can stop.
  const folder = join(root, thread);
  const unmarked = error => { process.stderr.write(`sleight: this thread's Stop wasn't updated: ${error.message}\n`); return false; };
  const threadList = {
    // The names of the Stops that hold. A folder that can't be read counts as one, by a name no file has.
    stops() { try { return fs.readdirSync(folder).filter(name => name.startsWith('stopped')); } catch (error) { return error.code === 'ENOENT' ? [] : ['unreadable']; } },
    // Both answer whether the disk did it. Creating a file is atomic, and wx follows no link.
    keepStop: () => io.mkdir(folder, { recursive: true, mode: 0o700 }).then(() => io.writeFile(join(folder, 'stopped-' + randomUUID()), '', { flag: 'wx', mode: 0o600 })).then(() => true, unmarked),
    endStops: names => Promise.all(names.map(name => io.rm(join(folder, name), { force: true }))).then(() => true, unmarked),
    source: '~/Library/Application Support/sleight/threads',
    // Hears a revoke from any process. The app this thread is taking out itself isn't one.
    onRemoved: listener => list.onRemoved(entries => { const apps = [...new Set(entries.map(appOf))].filter(app => app !== own); if (apps.length) listener(apps); }),
    refresh: () => { list.list(); },
    get size() { return list.size; },
    has: (what, app, risk) => !terminalSelector(app) && list.allows(`${what} ${app}`, risk),
    allows(what, app, risk, team) {
      if (!team || !threadList.has(what, app, risk) || list.launchTeam(`${what} ${app}`) !== team) return false;
      try { fs.utimesSync(file, now() / 1000, now() / 1000); } catch {} // using the list keeps it for another 30 days
      return true;
    },
    // The signer may still be on its way, and without one nothing is saved. Nor is a yes that no longer holds by then (still).
    // afresh: older entries of the app go first, once after a no. It is asked in the queue, so the next yes to that app finds it
    // done (saved) and leaves this one alone.
    save(what, app, risk, signer, { still = () => true, afresh = () => false, saved = () => {} } = {}) {
      try { fs.mkdirSync(root, { recursive: true, mode: 0o700 }); } catch {} // where a revoke leaves its mark
      const mark = revokedAt(root, app);
      return Promise.resolve(signer).then(team => queue(async () => {
        const entry = `${what} ${app}`, before = list.launchTeam(entry);
        if (!team || terminalSelector(app) || !still()) return;
        if (before && before !== team || afresh()) drop(app); // another signer starts at the risk the person saw now
        await addPreapprovedAsync(entry, risk, { file, launchTeam: team, thread: true });
        list.saved(entry);
        if (revokedAt(root, app) === mark) { if (still()) saved(); return; }
        editOut(row => appOf(row) === app, { file }); // a revoke came in since the yes, and the next read tells this session
      })).catch(failed);
    },
    // A "Don't allow" ends every yes to that app in this thread. When the file can't be written, the next reply to Claude says so.
    forget(app) {
      return queue(() => drop(app)).catch(error => { failed(error); unsaved = app; });
    },
    appendNotice(message) {
      if (!unsaved || !Array.isArray(message.result?.content)) return;
      message.result.content.push({ type: 'text', text: `The user's "Don't allow" for ${unsaved} holds for now, but sleight couldn't save it. If T3 Code restarts this thread, an earlier yes to that app may count again. Tell the user. \`sleight-mcp allow remove ${unsaved}\` ends it.` });
      unsaved = undefined;
    },
    // The ChatGPT engine names an app by its ID only, so its signer is measured where the app list found it, once.
    signer({ id, path }) {
      if (!signers.has(id)) signers.set(id, Promise.resolve().then(() => signer({ id, path })).catch(() => undefined));
      return signers.get(id);
    },
  };
  return threadList;
}
