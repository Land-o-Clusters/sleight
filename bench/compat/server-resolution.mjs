// Exercise the user's launch path without starting any downloaded code. In particular, a PATH command such as
// "node" is not an engine, even if CI happens to have Node installed. All roots are private fixtures or the unpacked app.
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { engineLaunchPaths, resolveServer } from '../../plugins/sleight/lib/legacy-engine/engine-config.mjs';
import { HELPER_REL, MODULES_REL, NODE_REL, NODE_REPL_REL, REPL_REL, serverFromChatGPTApp } from '../../plugins/sleight/lib/setup.mjs';

// Source: owner's Mac, inspected 2026-11-11 after the 2026-11-10 22:36Z plugin update, also recorded in
// tests/eng1-codex-stub-config.test.mjs. Keep every recorded field, including env's array shape.
export const CODEX_DISABLED_STUB = {
  command: 'node', args: [], enabled: false, enabled_tools: ['js', 'js_reset', 'turn_ended'],
  omit_tools_from: ['code_mode', 'deferred'], startup_timeout_sec: 120, tools: { js: { output_token_limit: 25000 } }, env: [],
};
const CACHE = 'plugins/cache/openai-bundled/unified-computer-use/26.1103.41825';

// Refuse links and paths outside this download. Do not infer executability from the extraction host's mode bits:
// Linux archive tools can lose macOS permissions, and a Mach-O executable cannot be started on the CI host anyway.
function bundleEntry(app, path, directory = false) {
  if (typeof path !== 'string' || !isAbsolute(path)) return false;
  const rel = relative(app, path);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  try {
    let at = app;
    for (const part of ['', ...rel.split(sep)]) {
      at = join(at, part);
      if (lstatSync(at).isSymbolicLink()) return false;
    }
    const stat = lstatSync(path);
    return directory ? stat.isDirectory() : stat.isFile() && stat.size > 0;
  } catch { return false; }
}

function launchProblem(app, server) {
  if (server?.error) return 'server resolution failed';
  if (!server || typeof server.command !== 'string' || !isAbsolute(server.command)) return 'server runtime is not an absolute path';
  if (server.command !== join(app, NODE_REL) || !bundleEntry(app, server.command)) return 'server runtime is missing or outside the downloaded engine';
  if (!Array.isArray(server.args) || server.args.some(arg => typeof arg !== 'string')) return 'invalid engine arguments';
  const { script, optionFiles } = engineLaunchPaths(server.args);
  if (script !== join(app, REPL_REL) || !bundleEntry(app, script)) return 'engine script is missing or outside the downloaded engine';
  if (optionFiles.some(file => !bundleEntry(app, file))) return 'engine option file is missing or outside the downloaded engine';
  if (!bundleEntry(app, join(app, NODE_REPL_REL)) || !bundleEntry(app, join(app, MODULES_REL), true) ||
      !bundleEntry(app, join(app, HELPER_REL), true)) return 'engine dependencies are missing';
  if (server.env?.CUA_REPL_ENABLED_SURFACES !== 'computer') return 'computer surface is not enabled';
  return undefined;
}

export function checkServerResolution(app, { resolver = resolveServer } = {}) {
  app = resolve(app);
  const root = mkdtempSync(join(tmpdir(), 'sleight-compat-resolution-'));
  try {
    // The enabled shape uses the absolute app runtime and REPL, as the old cache entry did. Only the root is rebased.
    const { command, args, env } = serverFromChatGPTApp({ app, env: { CODEX_HOME: join(root, 'enabled') } });
    const enabled = { ...CODEX_DISABLED_STUB, enabled: true, command: command ?? join(app, NODE_REL), args: args ?? [join(app, REPL_REL)], env: env ?? {} };
    const shapes = [
      ['no-cache', undefined],
      ['enabled', enabled],
      ['disabled-stub', CODEX_DISABLED_STUB],
      ['bare-command', { ...CODEX_DISABLED_STUB, enabled: true }],
    ];
    return shapes.map(([shape, entry]) => {
      const codexHome = join(root, shape);
      mkdirSync(codexHome);
      if (entry) {
        const config = join(codexHome, CACHE, '.mcp.json');
        mkdirSync(dirname(config), { recursive: true });
        writeFileSync(config, JSON.stringify({ mcpServers: { cua_repl: entry } }), { mode: 0o600 });
      }
      let problem;
      try { problem = launchProblem(app, resolver({ CODEX_HOME: codexHome, SLEIGHT_CHATGPT_APP: app })); }
      catch { problem = 'server resolution threw'; }
      // Fixed wording only: an error from a downloaded file must not publish its contents or a home path.
      return { id: `server-resolution-${shape}`, status: problem ? 'fail' : 'pass', ...(problem ? { reason: problem } : {}) };
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
