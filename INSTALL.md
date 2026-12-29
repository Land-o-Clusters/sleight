# Installing sleight

Coding agents: [read Agent notes first](#agent-notes).

## Installing it yourself

Check the [requirements](#requirements), then follow the section for your coding agent. On a Mac, run the doctor
using the path in that section. It tells you which engine sleight chose and why.
Follow the [setup steps for that engine](#computer-use), then start a new agent session.

Stay at the Mac to approve permissions. The ChatGPT helper installer may ask for an administrator's password or
Touch ID. Chrome's browser connection needs its debugging switch and your consent.
See the [install validation limits](README.md#install-validation).

sleight is MIT-licensed and uses your coding agent's account or API access. It doesn't need a ChatGPT account or separate
Codex sign-in. Typical task cost, install disk use, background CPU and operation with ChatGPT's UI quit remain unmeasured.

## Agent notes

If you're installing for someone else, follow the host's commands below and stop for these user steps:

- typing an administrator's password or Touch ID, which only the ChatGPT engine's installer asks for,
- allowing Accessibility and Screen Recording in System Settings for the app the doctor names,
- choosing whether to allow each app for the session or, where offered, for later sessions too,
- turning on Chrome's remote debugging at `chrome://inspect/#remote-debugging` and allowing Chrome's prompt, for turbo.

At each step, tell the user what to do and wait. End with the steps that remain for the user, the first approval card for
each app included. Don't run `sudo` or `sleight-mcp setup`, and don't script System Settings
or work around a prompt or approval card. Run each command below on its own. You may inspect setup with `--dry-run`.

Always allow, payment and sleight consent buttons accept only a person's click or key press. VoiceOver, Switch Control,
Voice Control and screen-sharing users need a physical keyboard or pointer for these cards.
See [accessibility limits and the planned alternative](docs/known-problems.md#protected-consent-input).

## Requirements

- macOS on Apple Silicon. We've tested on macOS 27 and haven't measured a minimum version. Intel builds are untested.
- To build the helper for Glide, sleight's own engine, install Apple's Xcode command-line tools.
- For Glide, install Node 25 or later unless the [ChatGPT desktop app](https://chatgpt.com/download/) in `/Applications`
  provides Node with `--permission` and `--allow-net`. Put it first on PATH. sleight skips copies that can't load SQLite, but an older copy with SQLite can still run first.
- Claude Code 2.1.288 or later, Codex CLI (tested on 0.160.0), Cursor, Grok CLI or another stdio MCP client.
- Grok Bot uses its local shell on this Mac, through the route below, and needs Apple's clang from Xcode Command Line Tools.

The launcher looks for ChatGPT's copy of Node first. You don't need npm.
Glide is the default. If you lack the tools and sleight can't find a matching helper, it uses the ChatGPT engine
when you have Computer Use in ChatGPT or Codex. Otherwise setup reports `APPLE_TOOLS_MISSING`. Install the tools and run
setup again for Glide. To keep the ChatGPT engine without the notice, set `SLEIGHT_RUNTIME=engine` before
setup and in your [host settings](docs/settings.md#runtime).
The launcher looks for Node in nvm, mise, Volta and fnm installations under your home folder.
On 2026-12-21, a [separate build of the two hand helpers](docs/how-it-works.md#glide) took 31.115 s.
We haven't timed a full install under a fresh macOS user without ChatGPT.

## Claude Code

```bash
claude --version
claude plugin marketplace add Land-o-Clusters/sleight
claude plugin install sleight@sleight
```

The version must be 2.1.288 or later. Print the installed plugin listing:

```bash
claude plugin list --json
```

Copy the `sleight@sleight` entry's `installPath` without surrounding quotes, then append `/bin/sleight-mcp`.
Replace the sample path below with yours.

```bash
"/Users/you/.claude/plugins/cache/sleight/sleight/2.0.0/bin/sleight-mcp" --doctor
```

To put `sleight` on PATH, run this in your own terminal and answer yes:

```bash
"<installPath>/bin/sleight-mcp" link
```

It creates `~/.local/bin/sleight`, linked to a private `.sleight-shim-v1` file beside it. If that folder is missing from PATH,
the command prints the line to add and leaves your shell files alone. Links created by setup follow plugin updates.
Running `link` by hand selects that exact copy while it remains usable. Setup preserves your choice.
`sleight unlink` removes only the shim sleight made.
Run `sleight menu` for settings without a session, then choose Quit Menu to close it. The first use compiles the menu host.
The menu runs without a computer-use engine or cursor overlay. See [settings commands](docs/settings.md#commands-you-run-yourself).

Start a new Claude Code session so the plugin loads.

## Codex

```bash
codex plugin marketplace add Land-o-Clusters/sleight
codex plugin add sleight@sleight
```

In `codex plugin list --json`, use `version` from the `installed` entry whose `pluginId` is `sleight@sleight`.
Codex keeps the plugin under its home folder, `$CODEX_HOME`
(`~/.codex` when the variable isn't set). Run the doctor from there, with the version filled in:

```bash
codex plugin list --json
"${CODEX_HOME:-$HOME/.codex}/plugins/cache/sleight/sleight/<version>/bin/sleight-mcp" --doctor
```

Start a new Codex session from a project folder and trust sleight's three hooks when Codex asks.
See [other hosts](docs/other-hosts.md#codex) for the differences in Codex.

If you linked `sleight` from Codex 1.6.8, run the updated copy’s command above once with `link` in place of `--doctor`, without unlinking first.

For routines and watches, also install sleight for your user in [Claude Code](#claude-code).
The install preview shows which Claude Code copy will run. Without a user install in the default
Claude Code registry, sleight stops before installing the schedule.

## Cursor

The Cursor plugin needs a signed-in cursor-agent 2026.09.10 or later. Its marketplace install has not run live.

```bash
cursor-agent plugin marketplace add https://github.com/Land-o-Clusters/sleight
```

Install sleight from `/plugins` in cursor-agent, or from Customize in the Cursor app, and start a new chat.
Check it from Cursor's plugin cache, where the last folder is the commit Cursor installed. The doctor's Cursor section
lists each route it finds and warns when Cursor would start sleight twice ([Cursor](docs/other-hosts.md#cursor)):

```bash
ls -d ~/.cursor/plugins/cache/sleight/sleight/*/
~/.cursor/plugins/cache/sleight/sleight/<commit>/bin/sleight-mcp --doctor
```

Use the commit folder for the active sleight entry in `/plugins` if the listing contains several copies.

Cursor can also import Claude Code's installed plugin. Keep one route. Cursor has no action pane, status line,
`/sleight` or turbo. The relay ends a used turn after 30 idle seconds or on disconnect.

## Grok CLI

Grok CLI runs sleight from a local clone through a stdio MCP entry. If you already have a clone, use its path below.

```bash
git clone --branch v2.0.0 https://github.com/Land-o-Clusters/sleight.git ~/sleight
~/sleight/plugins/sleight/bin/sleight-mcp --doctor
```

Replace `/absolute/path/to/sleight` with that clone's full path. The add command below is untested.
`grok mcp doctor sleight` passed a configured direct entry on Grok 1.0.13 (10 tools, 2026-10-20).

```bash
grok mcp add sleight -- /absolute/path/to/sleight/plugins/sleight/bin/sleight-mcp
grok mcp doctor sleight
```

Keep one route. Grok may already import sleight from Claude Code's marketplace checkout, which can differ from
Claude Code's cached version. The doctor lists these copies. In a throwaway Grok 1.0.13 home,
marketplace add and `plugin install sleight --trust` succeeded, but `grok inspect --json` still selected the Claude
import. Check its `mcpServers` target before relying on the marketplace install.

Turbo is off in Grok because its calls have no trusted binding to the user's message. Use the engine path.
See [Grok CLI](docs/other-hosts.md#grok-cli) for approval and result limits.

## Grok Bot

Clone the `v2.0.0` tag with the command under [Grok CLI](#grok-cli) and follow [Computer Use](#computer-use) on the Mac
where Grok Bot's local daemon runs. Give the bot the [Grok Bot skill](docs/grokbot-skill.md) with the clone's full
executable path and add the [profile pointer](docs/other-hosts.md#grok-bot). Through its local shell, the bot runs
`plugins/sleight/bin/sleight-mcp js '<code>'` from that clone. The first call starts a detached session on demand.
Grok Bot's hosted MCP box cannot drive your Mac.

The session needs Apple's clang from Xcode Command Line Tools. It collects its engine and cache images after ten idle
minutes. The next call starts it again and reports the reset. Its optional `session --install-agent` command prints
a plist and command for the owner to save and run. It doesn't write or load the plist.

Turn Grok Bot's own computer-use helper off. sleight shows its own approval panels, turbo stays off, and payments,
bookings, settings changes and submits ask each time. Screenshot paths point to private cache files for the bot's local file tool.
Run `~/sleight/plugins/sleight/bin/sleight-mcp --doctor` to check the live session's native helper
Accessibility grant without a prompt. Without a live session the result is unknown. One live read passed in October.
The 2.0 shell route still needs a live check.

## Other MCP clients

Check the [requirements](#requirements), then clone sleight and run the doctor.

```bash
git clone --branch v2.0.0 https://github.com/Land-o-Clusters/sleight.git ~/sleight
~/sleight/plugins/sleight/bin/sleight-mcp --doctor
```

Add this server to the client's config, with the clone's absolute path (JSON doesn't expand `~`):

```json
{
  "mcpServers": {
    "sleight": {
      "command": "/absolute/path/to/sleight/plugins/sleight/bin/sleight-mcp"
    }
  }
}
```

## Computer Use

Read the doctor's runtime section and tell the user which engine sleight chose and why. If setup or the first tool
reply reports a switch to the ChatGPT engine, pass that notice on once. The host may hide tool replies.
The doctor checks for Glide's helper without building it. Follow the next step it prints, skipping optional Turbo notes.
If setup is needed, the person at the Mac runs it. To preview the steps,
add `--dry-run`. Use the same executable as for `--doctor`.
Give the user this setup command to run from the same plugin folder:

```text
"<installPath>/bin/sleight-mcp" setup
```

### Glide

Setup checks Node, builds the helper if needed and checks permissions without opening System Settings.
If Accessibility or Screen Recording is missing with the helper ready, setup exits 2 and the doctor exits 1.
Run the doctor inside the host you'll use. Look for the host app's name in the permission message. Give that app the
missing permissions under Privacy & Security in System Settings. Restart the host and run setup again.

### ChatGPT engine

If the doctor exits 0 and prints `live read ok (helper inventory)`, you can skip setup. With ChatGPT installed,
setup checks OpenAI's helper and runs the installer if needed. Allow Codex Computer Use in the Accessibility
and Screen Recording panes that open. Setup runs the doctor again. If only Codex's Computer Use plugin is
installed, setup checks that engine with the doctor.

### Turbo

For turbo in Claude Code or Codex, the user turns on remote debugging once at `chrome://inspect/#remote-debugging`. Chrome then asks
them to allow each connection. The doctor's turbo section says whether turbo is ready ([settings](docs/settings.md#turbo)).
Turbo compares the item and price in the user's order with the page. On ordinary shops a detected mismatch stops the
purchase without a card. Watch checkout. Turbo missed [6 of 671 cases it should have stopped](docs/known-problems.md#payments)
on test pages (build `0de6a2952`) and can miss "1-Click order" and a bare "Confirm".
Cursor, Grok CLI and generic MCP clients use the engine path. Codex turbo also needs its three trusted hooks.
Grok Bot uses the engine path too.

## Check it works

In the new session, ask:

```text
Use sleight to open Calculator in the background and work out 12 times 12 by clicking its buttons.
```

If Calculator asks, choose Allow this session (T3 Code's form says Allow). On Glide, Always allow covers the [whole app](docs/settings.md#approval-scope).
Calculator should show 144 while your window stays in front. One Codex run on 2026-10-19 took 22.5 s.

## Update and uninstall

Update with your host's line in the table below. Since 2.0, sleight drives Mac apps with Glide, which needs Accessibility
and Screen Recording for the app that hosts your agent. Permissions you gave the ChatGPT engine don't cover it.
Run the new copy's `--doctor` inside that host and follow [Computer Use](#computer-use). Restart the host after you change
a permission, then [check Calculator](#check-it-works) in a new session.

To stay on the ChatGPT engine, set `SLEIGHT_RUNTIME=engine` in your [host settings](docs/settings.md#runtime), and in the
terminal where you run the doctor or setup. [Backups and Undo](CHANGELOG.md#v200) need that engine.

If you have routines or watches, update sleight in Claude Code and start a new session there.
Existing jobs keep their old launcher until you install a routine or watch again. The 1.6.8 launcher
can delete a watch after three failed lookups during an update.
Let sleight finish setup before the next scheduled run. If a watch paused, check that Turbo is on,
then run `sleight watch run-now ID` with the ID from `sleight watch list`. A successful run clears the pause.
For these commands, use `sleight` or the full path to Claude Code's copy of `bin/sleight-mcp`.

Before uninstalling your scheduled copy on a Mac, back up scripts you want to keep.
The host's uninstall command cannot unload your scheduled jobs. Use the updated copy for these steps.
Stop if a command fails or you cancel a removal. Type `remove` to confirm each job.

1. Run `sleight routine remove all`.
2. Once that succeeds, run `sleight watch remove all`.
3. Once both succeed, run `sleight unlink` if you linked the command.

For versions before 2.0, use `sleight routine list` and `sleight watch list`, remove each ID with
`sleight routine remove ID` or `sleight watch remove ID`, then run `sleight unlink`.

| Host | Update | Uninstall |
| --- | --- | --- |
| Claude Code | `claude plugin marketplace update sleight`, then `claude plugin update sleight@sleight` | `claude plugin uninstall sleight@sleight && claude plugin marketplace remove sleight` |
| Codex | `codex plugin marketplace upgrade sleight`, then `codex plugin add sleight@sleight`. [Check the link and scheduled runs](#codex). | `codex plugin remove sleight@sleight && codex plugin marketplace remove sleight` |
| Cursor | Update sleight in `/plugins` or Customize, then start a new chat | Remove sleight there and check for an imported Claude Code copy |
| Grok CLI | Fetch tags and check out the next release tag in the clone, then reconnect | Remove the direct MCP entry and check imports with `grok inspect --json` |
| Grok Bot | Fetch tags and check out the next release tag after its idle session exits | Remove the bot's sleight instructions after its idle session exits |
| Other MCP clients | Fetch tags and check out the next release tag in the clone, then reconnect | Remove the `mcpServers` entry and the clone |

We've checked the Codex update against a local marketplace only. After removing the plugin,
you can [delete the remaining files](docs/privacy.md#deleting-everything).

## Changes in 2.0.0

See the [changelog](CHANGELOG.md).

## Windows with Claude Code

Windows support is in development. The preview offers `js`, `js_reset` and `turn_ended`. All five browser tools refuse.
Plugin loading, rendering and native app control on this build still need a VM check. Skip Mac setup and the Calculator test.
See [Windows setup and limits](docs/windows.md), [registration](docs/design/windows.md#windows-plugin-registration-and-settings)
and [settings confirmation](docs/known-problems.md#windows-settings-confirmation).
