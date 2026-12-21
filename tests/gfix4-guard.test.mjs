import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preapprovedWriteTarget, PROTECTED } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { settingsRefusalAsync, walkAncestors } from '../plugins/sleight/lib/person-gate.mjs';

// Synthetic inputs only. No interpreter, Git command or launcher runs.
const commands = [
  ['Bun tag', 'bun -e \'const p="sleight"; Bun["$"]`${p} turbo on`\''],
  ['asyncio', 'python3 -c \'import asyncio; p="sleight"; l=asyncio.new_event_loop(); l.run_until_complete(asyncio.create_subprocess_shell(""+p+" turbo on"))\''],
  ['Git external diff', 'node -e \'const p="sleight"; execFileSync("git",["-C",".","show","--ext-diff","HEAD"],{env:{...process.env,GIT_EXTERNAL_DIFF:`${p}-mcp turbo on; :`}})\''],
  ['computed method', 'node -e \'const p="sleight"; const r=["child","process"].join("_"); require(r)[["sp","awnSync"].join("")](""+p, ["turbo","on"])\''],
  ['computed module and method', 'node -e \'const p="sleight"; require(["child","process"].join("_"))[["sp","awnSync"].join("")](""+p, ["turbo","on"])\''],
];

const terminal = '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal';
const tty = { isTTY: true };

// Model the final sleight-mcp turbo on invocation after shell expansion.
// With no interpreter left in the chain, the walk must reach the agent
// itself. Change only the shell's parent for the clean terminal control.
function launch(command, underAgent) {
  const rows = new Map([
    [300, (underAgent ? '200' : '100') + ' /bin/sh /bin/sh -c ' + command],
    [200, '100 codex codex exec'],
    [100, '1 ' + terminal.slice(0, 16) + ' ' + terminal],
  ]);
  function ps(args) {
    if (args[1] === 'tty=') return 'ttys006';
    if (args[0] === '-t') return '300 Ss\n400 R+';
    if (args[1] === 'etime=') return '05:00';
    return rows.get(Number(args.at(-1)));
  }
  return settingsRefusalAsync(['turbo', 'on'], {
    platform: 'darwin', stdin: tty, stdout: tty, env: {},
    ancestors: options => walkAncestors({
      ...options, platform: 'darwin', pid: 300, self: 400, home: '/fixture/home', ps,
      executable: pid => pid === 100 ? terminal : undefined,
    }),
  });
}

for (const [name, command] of commands) {
  test(name + ' refuses the bound launcher in the shell guard', async () => {
    const host = { platform: 'darwin', cwd: '/fixture/home/work/tree' };
    assert.equal(await preapprovedWriteTarget({ tool: 'Bash', command }, host), PROTECTED.launcher);
  });

  test(name + ' rejects sleight-mcp turbo on with an agent ancestor', async () => {
    assert.match(await launch(command, true), /^sleight: turbo on .*Reason: started under an agent\.$/);
    assert.equal(await launch(command, false), undefined);
  });
}
