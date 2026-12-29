// Read-only account readiness for the three configs used by the release queue.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function armTargets(home = homedir(), native = join(home,'Library/Caches/sleight-bench')) {
  const browser = join(home,'.config/sleight-bench/world/arms');
  const command = join(browser,'fowlbrowser/node_modules/.bin/claude');
  return [
    {arm:'native and CC',config:join(native,'sleight-arm/claude'),command:join(native,'world-cli/node_modules/.bin/claude')},
    {arm:'Firefox and Safari',config:join(browser,'sleight/claude-config'),command:join(browser,'sleight/node_modules/.bin/claude')},
    {arm:'Chrome Haiku and Opus',config:join(browser,'sleight-turbo/claude-config'),command},
  ];
}
export function smokeLogins(rows, { home = homedir(), env = process.env, ...checks }) {
  const [native, browser, chrome] = armTargets(home, env.BENCH_ARM_HOME || undefined);
  const target = row => ['native-haiku', 'cc-haiku'].includes(row.kind) ? native :
    row.kind.startsWith('chrome-') ? chrome : browser;
  const selected = [...new Set(rows.map(target))];
  const results = checkLogins(selected, { home, env, ...checks });
  return new Map(rows.map(row => {
    const { arm, loggedIn, reason } = results[selected.indexOf(target(row))];
    return [row.id, { arm, loggedIn, reason }];
  }));
}
export function checkLogins(targets, { login, exists = existsSync, env = process.env, home = homedir() }) {
  const base = { HOME:home,...Object.fromEntries(['USER','LOGNAME','PATH','TMPDIR','LANG','TERM']
    .filter(key=>typeof env[key]==='string').map(key=>[key,env[key]])) };
  return targets.map(target=>{
    if (!exists(target.command)) return {...target,loggedIn:false,reason:'Claude CLI is absent'};
    try { login({command:target.command,env:{...base,CLAUDE_CONFIG_DIR:target.config}},{home}); return {...target,loggedIn:true}; }
    catch {return {...target,loggedIn:false,reason:'Account admission failed; inspect this isolated config'};}
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { assertLogin } = await import('../preflight.mjs');
  const rows = checkLogins(armTargets(),{login:assertLogin});
  console.log(JSON.stringify(rows,null,2)); process.exitCode = rows.every(row=>row.loggedIn) ? 0 : 1;
}
