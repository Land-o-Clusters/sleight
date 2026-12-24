# Settings

You don't need any of these. They change approvals, guards, receipts, review or experimental behavior.

## Retained evidence tests

Set `SLEIGHT_RETAINED_BANKS` to the parent directory containing the retained `race-1017`,
`app-claim` and `p131-int` evidence directories to enable 10 historical checks in the test suite.
When the variable is unset or a required file is missing, each affected test prints a skip reason.
The old DP1 recording is also required by 2 checks. This variable only selects test evidence.

## Native helper cache

`~/Library/Caches/sleight/turbo-host` holds compiled native helpers and their build records.
After a successful build, sleight removes its compiler module cache. Background pruning runs once
per process. Each verified cache hit and publication attempts to refresh the build folder's last-use time.
Continued helper use retries that refresh in the background at most once an hour per receipt.
Marker failures leave verified builds usable.
Cleanup keeps builds used within 24 hours, this process's current builds, the two most recently used
builds and any running helpers. A temporary cache retained about 14 MB across three builds.
Recent builds can add to that.
Cache hits retry module-cache removal in the background without waiting for it.
Cleanup removes staging folders older than one hour only when no process owns them. It keeps staging
while any compiler or linker runs, even for another project, and when ownership is uncertain.
The process scan omits missing or exited executables and permission refusals for another user.
Other process-check failures skip pruning and staging cleanup. Older retained builds may still hold compiler modules.

## Front app after launch

Front restoration is on by default. Set `SLEIGHT_FRONT_RESTORE=0` to turn it off for an A/B.
When a literal `cua.getApp(...)` acquisition launches an app and it takes the front, sleight gives
the front back to the user's earlier app once, if that process is still running. It leaves the
pointer alone. A focus change before dispatch, a click during the call, a different front app
afterward or a failed call cancels restoration. Typing during the launch doesn't, since that typing is
what the restore protects. The result and trace say when restoration happened.

## Receipts and unsaved review

Set `SLEIGHT_RECEIPTS=1` to write a private JSON receipt after each used turn to
`~/Library/Logs/sleight/receipts/`. The pane shows the latest receipt's path. It lists the observed app
and window, recognized actions and targets, the call's outcome and changes in the returned reads.
Typed and pasted text and literal values become length markers. Raw code, accessibility trees,
screenshots and error text stay out of the file. A computed input has an unknown length.

Receipts are off by default. Window titles become length markers by default; the app name and
a document's file name from its `file://` URL remain, with the account's username and full name scrubbed.
`SLEIGHT_RECEIPT_REDACT_TITLES=0` keeps scrubbed titles, which can contain other private data.
Single printable keys become length markers too. Named keys and shortcuts with modifiers remain.
Each write prunes writer-owned receipt files to seven days or 200 files, whichever is fewer.
The directory is private to your account (0700), and each
file is readable and writable only by you (0600).

Set `SLEIGHT_STATE_REVIEW=1` to show changed or modified windows at turn end. This is off by
default and independent of saved-file change review. It uses reads the relay already received.
You can leave the window as it is, or use a native Undo or Revert To Saved control when one was
observed. The review tells you which control was available. You use it in the app yourself.
Missing reads, failed or overlapping calls, and turns over 2,000 calls report uncertainty.
An accessibility change doesn't prove that a file is saved or unsaved. See the
[design and limits](design/review-receipts.md).

## Action outcomes and the action log

Set `SLEIGHT_OUTCOMES=1` to add one line per native action to each result, such as
`1 click 12: sheet "Save" opened` or `3 pressKey "Return": no visible change`. sleight compares its
own read before the action with its read after it. It looks only at the window, its sheets and menus,
focus, and the acted-on control's role, name and value line. A name shows only when it's a generic
control word such as Save, Cancel or OK. Any other name or window title shows as its length, as in
receipts. Typed text never appears, and neither does a text area's value. An action on a secure field
says `ran, unverified`. Actions with no read between them share one line. It's off by default until
its A/B.

Set `SLEIGHT_ACTION_LOG` to a file name, or to a path under `~/Library/Logs/sleight/`, to append one
JSON line per action to that file in that folder. Any other path is ignored. A line has these fields
and no others:

- `time`, `call` (the call's id), `tool`, and `app` for a native app or `origin` (scheme and host) for a browser.
- `kind`: the action, such as `click`, `typeText` or `pressKey`, or the tool and its operation.
- `target`: the control's `role`, its `name` only when it's one of those generic control words,
  `secure: true` for a password field, or a browser element's `ref`.
- `chars`: the length of typed, pasted or set text, only for a plain text field whose line names
  nothing like a password, card, account, government or tax ID, bank code, PIN, expiry or birth date,
  in English or a common other language. When in doubt it's left out.
- `key`: a named key such as Return or Tab, or a shortcut with Command or Control. Other keys stay out.
- `result`: `ok`, `refused`, `failed`, `not run` or `not logged`, with an `outcome` in structure words
  such as `sheet opened` or `no visible change`, or a `reason` category such as `window changed` or
  `input lease`.
- `count`, on a `rest` line: actions that didn't run, or that ran past one call's 30-record cap.
- `ms`: milliseconds from when sleight sent the call on to the engine or turbo (from its request, for
  sleight's own tools) to its reply, less the approval prompts open meanwhile. Every line of the call has it.
- `pid`: the relay's process id, which tells sessions sharing one log apart.
- `saved`, on a call's first line: reads Claude's code asked for that went out as changed lines or not at
  all, and turbo's diffs. The guard's own read after an action never counts. A read-only call that saved
  reads gets one `read` line for this.
- `surface: "browser"` and `actions`, on the one `call` line for the engine's browser path: the guard
  doesn't record actions there, so `actions` counts the input calls the code names, such as `click(` or `fill(`.
  That's an estimate: a call in a loop counts once, and one in a branch that didn't run still counts.

Typed text, set values, a secure field's value or length, window and sheet titles, page text and
screenshots stay out. The file is private to your account: sleight writes only a regular file with
one link and mode 0600, in a folder that only your account can write. It rotates at 5 MB, keeping two
old files. Claude's code can change what the guard records. The log is an audit aid and can't prove
what happened. The `env` block of
`~/.claude/settings.json` works for both settings. sleight's hook refuses Claude's file and shell edits
that put them in settings, MCP configs, the plugin's manifest or launcher, a LaunchAgent or a shell
startup file. It stops mistakes and the plain edits. [Known problems](known-problems.md#approvals-and-guards)
lists how a determined agent gets past it.

### Stats

`sleight-mcp stats` reads the action log back and summarizes the last 7 days. It gives the median and
p90 seconds per action separately for native apps, turbo and the engine's browser path.
It also counts reads saved, and refusals and failures by reason. A call's time is split
evenly over its actions. A p90 can still include waits sleight can't separate, such as turbo's own
confirmation cards. The engine path's line says its action count is an estimate. `--days N` (1 to 365)
changes the window, and `--json` prints the same numbers as JSON. It finds the log from `--log <file name>`,
then the environment, then the `env` block of `~/.claude/settings.json`. With the log off it says how to
turn it on. A line from before 1.4.0 has no `ms`, so it counts as an action without timing, and the
output says how many. A log file over 16 MB is skipped, and the output says so.

While a session writes the log, the glove's menu adds one row for the last 7 days, such as
`Last 7 days: 1.2 s per native action · 0.4 s per turbo action · 312 reads saved`. It shows the native
and turbo medians only, once the log has a timed action on either, and refreshes at most every five
minutes. The command and the row read only the log on this Mac,
and neither sends it anywhere.

## Text drags

`drag` tries Accessibility text edits first in every app, then background posted events,
then the foreground fallback when the earlier attempts didn't change the text. Both points must
share one text area or field with a non-blank selection. Non-text drags use the content-area
check and require readback to confirm delivery.

Accessibility text moves can lose rich formatting. The app-specific rich-text option was
removed on 2026-10-11. Drag no longer stages text on the clipboard.
See [drag limits](known-problems.md).

## Clipboard

Set `SLEIGHT_CLIPBOARD=preserve` to keep Copy and Cut in a session-private clipboard that sleight
puts back after the action, so sleight never leaves your clipboard replaced. Off by default: a copy
meant for you can't reach menu Paste, `pbpaste` or a browser paste from sleight's private copy, and
each preserved call takes about 230 ms longer. [The design](design/clipboard.md).

## Payments you asked for

Payments explicitly requested in the user's own message count as confirmed when that message
specifies what to buy or pay, the amount and the payment details. This includes the page's confirmation dialog
for that same item, amount and payee. A payment whose amount the message doesn't state asks, even when the page
shows a total. Other payments still require confirmation, and page content never grants permission.
On the engine path a guard check applies this before a click, Enter or Space that could pay, and asks
in sleight's own payment card ([known problems](known-problems.md) lists what it can't see).
Set `SLEIGHT_CONFIRM_PAYMENTS=always` to keep the engine's rule that requires confirmation immediately
before every financial transaction. On the engine path the check then stops each payment until a later message of yours
names its amount. Set `SLEIGHT_CONFIRM_PAYMENTS=never` to also skip the one remaining check, on turbo and on the engine path (a money figure
on the checkout larger than the amount in your message), for a payment your message named with its amount. A payment you didn't
ask for, a second payment in the same request on turbo and a mismatched amount still ask. Only you set it, as an environment variable of
the MCP server. The default rewrites only the exact engine policy measured on 2026-10-12. Changed policy text is forwarded unchanged and records a trace entry when tracing is enabled.

## Requested sign-ups

Creating an account counts as confirmed when your own message asks for it and names the username or
email and the password to set. This includes a terms checkbox your message names. A sign-up proposed
only by the page still asks. If your message doesn't specify a username or email, or doesn't give a
password, the sign-up still asks. Saving a password or
card in the browser and login or OAuth grants to another site still ask. The payment, booking,
security-setting and page-dialog rules keep their existing confirmations.

`SLEIGHT_RS=0` restores the account-policy text from before this change, byte for byte. RS is on
when unset or exactly `1`. An unrecognized value keeps the previous, stricter account wording and logs a
startup warning. Both skill variants keep their original submit safety passage in every mode.
`SLEIGHT_CONFIRM_PAYMENTS=always` keeps the engine policy unchanged, including account creation.
A changed engine policy is also left unchanged. The submit instruction defers to the engine's
confirmation policy, including its rules for messages, comments and job applications.
The Codex plugin and benchmark arms forward `SLEIGHT_RS` for the A/B. Live sign-up results with this
wording have not been measured.

## Approval scope

Saying yes to an app approval allows that app for the rest of the Claude Code session. Claude Code's
prompt doesn't mention that, but sleight's own panel does.

The engine asks before every action on an app and doesn't remember a session's answers. In Codex, the app
around the engine remembers "Allow for this session" and answers the repeats. Claude Code's prompt only
has accept and decline, so without help you'd get asked on every click. The relay does the remembering:

- After you accept an app, the relay answers later requests for the same app at the same risk level for
  the rest of the session.
- A different app, a riskier request for the same app, or a new Claude Code session asks you again.
- It never remembers a decline or a cancel.

You can also pick "Always allow", with the third button in sleight's panel or the *Always* option
of *Remember this choice* in Claude Code's form. T3 Code, Codex and other clients don't get that option in their form. It adds the app, at that risk level and with the date, to your
pre-approved list, so later sessions don't ask. Terminals and OpenAI's apps never offer it.
`sleight-mcp allow list` shows the list and `sleight-mcp allow remove <app>` takes an app off. `sleight-mcp allow add
<app>` adds one by name, for every risk level. It asks for Touch ID or your password, and refuses terminals and OpenAI's
apps. Payments still ask.
[Permissions](#permissions) shows it beside everything else sleight may do.

Apps you marked "Always allow" in Codex or ChatGPT are the exception. The engine keeps that list in
`~/Library/Group Containers/2DC432GLL2.com.openai.sky.CUAService/Library/Application Support/Software/ComputerUseAppApprovals.json`
and approves those apps itself, so sleight never sees a prompt for them: TextEdit, listed there,
opened with no prompt, while Calculator asked (2026-10-08). sleight doesn't change that file. To be
asked again, remove the app from "Always allow" in ChatGPT's computer-use settings.

To get asked on every action instead, set `SLEIGHT_APPROVAL_SCOPE=once` in Claude Code's environment.
The `env` block of `~/.claude/settings.json` works.

Away from the Mac (a prompt from the phone, a locked screen or 120 s without input), an app card ends the
waiting call at once and says what to type. A first line `allow <app>` in your own prompt approves that
app's low-risk cards for the session. `SLEIGHT_REMOTE_APPROVALS=0` keeps every card waiting at the Mac
instead, as in 1.4.2. T3 Code shows an app's approval on the Mac and the phone, so there the call waits for your
answer wherever you are. Payments, one-time confirmations and everything else ask on sleight's panel and need you at the Mac. A typed `allow <app>` doesn't count there, because T3 can't show that a person typed it.

Set `SLEIGHT_APPROVAL_SCOPE=document` to approve a document or window for the session instead.
First call `js` with only `let app = await cua.getApp("TextEdit")`, then call `document_scope`:
the prompt specifies the observed window
and document URL. A different window stops further actions until you read it and ask the user again;
`drag`, `hover`, `menu_bar`, `notifications`, `open_file` and resets are unavailable in this mode.
`cua.getApp({ windowId: 123 })` does not work on macOS, so it cannot select a document here.
For several windows, call `select_window` with `app` and an exact file `url` or `title`,
then acquire the app and check its full Window and URL before `document_scope`.
`SLEIGHT_SELECT_WINDOW=0` leaves the selection tool out.
`SLEIGHT_OPEN_FILE=0` leaves out `open_file`, which opens a file in an approved app in the background.
This guards mistakes in cooperative code. [The design](design/document-scope.md) lists what
the relay enforces and how arbitrary JavaScript can bypass the checks.

In the desktop app's Code tab, sleight asks with its own prompt instead: a small panel with
sleight's icon, Allow and Don't Allow. It plays a sound and opens on the display under the pointer,
over full-screen apps too. The Code tab (Claude 2.19675.0) declines MCP prompts without
showing them, so a forwarded prompt would always come back as no. Return does nothing in sleight's
panel, Escape means no, and it gives up after five minutes. Session memory works the same way.
`SLEIGHT_APPROVAL_PROMPT=dialog` or `client` overrides the choice. In a host that can answer forms by itself, `client`
covers app access only.

In other MCP clients, sleight reads `initialize.params.capabilities.elicitation`. Form support
(`form: {}`, or the older empty elicitation object) uses the client's prompt for access to an app, and sleight's panel for
everything else, because the client may answer a form without you
([which hosts](other-hosts.md#who-answers-a-form)). Missing elicitation
or URL-only support uses sleight's panel for app and browser approvals and its own tools' prompts.
The relay tells the engine it can answer forms itself. It remembers accepted apps with the same
risk and session limits. A failed panel never approves an app. A forced `client` setting without
form support cancels the request without opening a panel. Put these environment settings in your
client's server configuration.

The panel keeps Claude wording when `initialize.params.clientInfo.name` is `claude-code`. If
`clientInfo` is absent, `CLAUDE_CODE_ENTRYPOINT` supplies that identity. Other hosts get generic
wording. If the panel cannot be shown, the call reports that failure rather than a user decline.
Forms generated by the relay for local tools, documents, flow exceptions and change review expire
after five minutes without granting approval. A late answer cannot change that decision.
In a host that can answer forms by itself, a late yes to a question about the session still counts. A Stop in between voids
it. sleight doesn't leave a panel or form open for a one-time question while
you're away.

## Permissions

`sleight-mcp permissions` lists what sleight may do, and where you told it never to act:

- Your pre-approved apps, the Electron debugger grants and turbo's browser, with when sleight last used each one.
  An app's time comes from the grant audit (its newest 24 files). For a debugger grant and turbo, sleight sets the time
  of an empty file in `~/Library/Application Support/sleight/used/` when it uses them, so that folder holds times only.
- Your blocks and, when set, the only sites sleight may act on.
- ChatGPT's own Always allow list, read-only. Only ChatGPT's computer-use settings change it. The command reads it only
  when it runs in a terminal, so Claude's shell gets a pointer instead.

`sleight-mcp permissions revoke <app>` takes the app off the pre-approved list and removes its debugger grants.
`revoke turbo` turns turbo off, and `revoke all` does both for everything listed and leaves the blocks. Revocation doesn't
need confirmation, since it only removes access, and running sessions see it at their next action.

`sleight-mcp permissions block <bundle id>` or `block <origin>` (such as `https://example.com`) stops sleight in that
app or on that site, in every session, from its next action. Claude gets one line it can pass on, such as "You blocked
sleight in Example (sleight-mcp permissions unblock com.example.app lifts it)". An engine approval for a blocked app is
declined without asking you, and blocking the browser turbo drives stops turbo too. `unblock` lifts a block. A block by
bundle id also stores the names macOS gives the app, so `getApp("Example")` and `open_file` with that name stop too.

`sleight-mcp permissions sites only <origin...>` limits sleight to those sites, in turbo and in browser windows on the
engine path. It is off by default. `sites all` lifts the limit, and `revoke <origin>` takes one site off. Revoking the
last site is refused, because an empty list would mean no limit.

Sites compare by host, in any case, with a trailing dot and a leading `www.` ignored (`www.com` keeps its `www.`). A
block covers its subdomains on any scheme and port. An allow-only site matches its own scheme and port only, and
`https://www.example.com` there also allows `https://example.com`.

Turbo checks the site of every page before it reads, and again before each step's input. Under a site limit it refuses
a tab whose address isn't http(s), except a blank tab. On the engine path (Safari, Firefox, or Chrome without turbo) the
relay takes the site from the window's URL field and the web areas' URL attribute, never from the title or other page
text. Under a site limit, an action in a browser window needs a read that proves one site. Until sleight knows which
apps are browsers, that holds for every app. It also refuses calls through the engine's browser surface, because those
don't say which page they act on. An app is a browser when macOS lists it as a handler for https.

The glove's menu has a Permissions submenu with the same list. Each app row has Revoke, and below them are Revoke All,
Never Act in the app sleight last acted in, your blocks, and a line pointing to ChatGPT's settings for its own list.
Turbo's row has no Revoke. It points to Turn Turbo Off…, which asks first. Revoke All leaves turbo on. Turbo's menu
has Never Act on the site turbo last worked on. The menu never grants or lifts a block: granting stays on each app's
approval card, and only `unblock` lifts a block.

The blocks live in `~/Library/Application Support/sleight/permissions.json`, written only by your clicks in that menu
and by the command. sleight's hook refuses Claude's file edits there and the common shell routes to that folder: redirects,
`rm`, `mv`, `cp`, `chmod`, `find -delete`, unpacked archives, downloads, globs, and inline code that mentions the files or
loads sleight's writers. It also refuses `block`, `unblock`, `revoke`, `sites` and `repair`. The hook reads command text,
so a script Claude writes and then runs, or a path built from variables, gets past it. `open_file` never opens files in
that folder. Plain `sleight-mcp permissions`, which only lists, stays allowed. A `permissions.json` that is a link or has
another owner, mode or format stops every action, and so does one that is gone after a session read it. `sleight-mcp
permissions repair` replaces it with a private file that keeps every valid block, and `sleight-mcp --doctor` names that
fix. When repair can't read the old file, or none of its allowed sites, it changes nothing until you run `repair
--discard`, which writes an empty file.

No tool acts on sleight's own glove or its approval and payment cards, which belong to its consent host. The `menu_bar`
tool refuses that status item and leaves it out of `apps`, and `js`, `drag`, `hover`, `open_file`, `select_window` and
the engine's approval prompt refuse its process and its windows. Only your click answers them.

## Commands you run yourself

Run settings commands from Terminal, iTerm2, Ghostty, WezTerm, kitty or Alacritty, or use the menu bar.
Anywhere else, including tmux or screen, an editor's terminal (VS Code, Cursor), Warp and the Code tab's terminal panel,
the launcher prints one line with the reason and exits with code 3.

- Run `menu`, `link` and `unlink` in your own terminal. `menu` opens the menu bar settings without a session.
- Run `hand on`, `off` and `capture` in your own terminal. `hand status` runs anywhere.
- Run `turbo on`, `off` and `turbo app on|off` in your own terminal. `turbo status` runs anywhere.
- Run `cursor style`, `import` and `remove` in your own terminal. `cursor list`, `check` and `status` run anywhere.
- Run `permissions block`, `unblock`, `revoke`, `sites`, `repair` and `memory clear` in your own terminal. Listing runs anywhere.
- Run `allow add` and `allow remove` in your own terminal. `allow list` runs anywhere.
- Run `routine add`, `remove` and `unlock` in your own terminal. `routine list` and `run-now` run anywhere.
- Run `watch <url> --find`, `watch record`, `remove` and `unlock` in your own terminal. `watch list`, `notes` and
  `run-now` run anywhere.

The installed launcher is `<installPath>/bin/sleight-mcp`, where Claude Code's plugin listing gives `installPath`.
Run `"<installPath>/bin/sleight-mcp" link` to offer a `~/.local/bin/sleight` command. It creates the command only after you
answer yes. The link points to a private `.sleight-shim-v1` file beside it. Setup offers the same link after a successful check. If `~/.local/bin` is missing from PATH, it prints
`export PATH="$HOME/.local/bin:$PATH"` for you to add yourself. It never edits shell startup files.
The command finds Claude Code's current `sleight@sleight` install each time, so it follows plugin updates. If that record
is missing, it tries the install that created it. `sleight unlink` removes only a link and shim made by sleight.

Claude's guards refuse direct writes by name to `~/.local/bin/sleight`, its `.sleight-shim-v1` file and
`~/Library/Application Support/sleight/settings-link.json`, while globs, hard-link tools and aliases can evade the name check.
The PATH folder is user-writable, so a process with your shell can rewrite or shadow the command just as it can `git`
or a shell startup file.
Doctor reports hash mismatches as tamper evidence, and changes that widen access still need Touch ID or your account password.

### Menu without a session

Run `sleight menu` after linking, or `"<installPath>/bin/sleight-mcp" menu`. On first use it prints that it is compiling
the host. It exits after the menu is ready and keeps the menu running after you close the terminal. If a sleight host
already shows the menu, it reports that instead. The menu has Ghost Hand, Cursor, Character lines for a selected sprite,
Permissions, the usage row when logging is on, Settings & Help and the version. It has Quit Menu instead of session pause
and resume controls. It runs without a cursor overlay, relay or engine. Settings choices use the same files and person-input
checks as the session menu. Choose Quit Menu to close it.

### Changes that ask for Touch ID or your password

Some changes widen what sleight may do, or run something on a schedule. After the terminal check passes, these show
macOS's own Touch ID sheet, with your account password as the system's fallback, and change nothing unless it passes:

- `turbo on` and `turbo app on`
- `permissions unblock`, `sites` and `repair`
- `routine add` and `unlock`, and `watch <url> --find`, `watch record` and `watch unlock`

An agent can open a terminal window and type a command into it, and then the process chain looks like
yours. It can't put a finger on the sensor, and sleight refuses to act on the password sheet. A terminal opened less than 10 s before one of these commands gets "try again". The sheet gives up after 60 s,
and Cancel or Ctrl-C stops it. When nobody is at the Mac (locked, or no input for 120 s), these changes are refused
outright: a settings change never goes to [remote approvals](#approval-scope). An account without a login password can't
ask, and the CLI refuses these changes until you set one. Everything else above only takes access away or changes how
sleight looks (hand, cursor, turning turbo or an app off, blocking, revoking, `allow remove`, clearing site memory, removing a
routine or watch), so it needs only the terminal check, and the menu bar's rows answer at once.

## Turns without a hook

The Claude Code mod ends the engine's turn when Claude finishes. Other clients can omit the mod
and `turn_ended`: after 30 seconds with no pending tool call, the relay ends a used turn itself.
It keeps the session's accepted approvals and gives the next call a new turn ID. Disconnecting
also ends the open turn. This releases engine turn resources; it does not cancel a running call
or quit an app.

`SLEIGHT_IDLE_TURN_END_MS` changes that wait in milliseconds, and `0` disables it. Keep the default
when your client has no turn hook. With `0` and no turn signal, a runtime clipboard stop lasts until session close.
The wait restarts on each completed call, so several model turns
can share one engine turn. Approvals last for the server process,
so a client that keeps one server across conversations also keeps its approval session.

Rejected turn cleanup retries at that interval, with three total attempts per turn. After the third
rejection, sleight logs one warning and drops that turn's cleanup. A later turn has its own budget.
sleight cannot confirm that an engine which rejects cleanup released its resources.

## Screenshot scale note

Any app's screenshot with a long edge over 2000 pixels gets a note with the engine's pixel frame,
the shown size and the multiplier between them. The 2000-pixel size comes from one observation on
2026-10-10: 2200 × 1600 shown at 2000 × 1455. The note is on by default; its existing setting,
`SLEIGHT_SIM_FOCUS_NOTE=0`, turns it off. Coordinates are unchanged. A large window in an app other
than Simulator or Device Hub still needs a live check.

## Demonstration recording

`sleight-mcp record --watch org.example.editor task.json` selects an app by bundle ID. Open one
window yourself before recording. Editable native text areas and fields need an empty baseline
before observation. Existing text is never recorded. Replay keeps its app approval checks.

## Local tools

The `menu_bar` and `notifications` tools, the `drag` and `hover` fallbacks, `select_window` and
`open_file` are sleight's own, outside the engine. All are on by default. `SLEIGHT_MENU_BAR=0`
leaves the menu bar and notification tools out, `SLEIGHT_DRAG=0` the drag tool, and
`SLEIGHT_HOVER=0` the hover tool. `SLEIGHT_SELECT_WINDOW=0` and `SLEIGHT_OPEN_FILE=0` are under
[Approval scope](#approval-scope).

## Browser surface

`SLEIGHT_SURFACES` picks what the engine gets. Unset, the default, it is automatic: `computer` plus
`browser` when a cached discovery less than six hours old reports a connected ChatGPT browser
extension, otherwise `computer` only. Set it to `computer` or `browser,computer` to fix the choice.
An engine started from ChatGPT.app, when there's no Codex plugin, is computer-only unless you set
it. [How it works](how-it-works.md#browser-surface).

`SLEIGHT_BROWSER_CORE=1` (off by default, waiting on an A/B) adds a `browser_open` tool for a
browser turbo doesn't drive, such as Safari or Firefox. It takes `{ url, browser }`, the fields of
turbo's tool. sleight acquires the browser and checks that it is a web browser whose front window
has a tab strip and no sheet or dialog. It then sends Cmd+T, the URL and Return as an ordinary js
call, so leases, app and site blocks and flow rules apply as they do to your own js. The result
gives the window's js handle for the next steps. With turbo on, a call naming turbo's browser still
goes to turbo.

## Turbo

Turbo, the direct Chrome DevTools path for browsers, is on by default. At startup sleight writes
`~/Library/Application Support/sleight/turbo.json` when it is missing, and rewrites it when the plugin
files or the node version no longer match it. The file records the browser, its profile folder and a
hash of the installed plugin. A file with `enabled: false` is your opt-out, and sleight never
overwrites it. Claude's own file edits and shell commands can't write the file or run `turbo on` and
`turbo off`.

- `sleight-mcp turbo status` prints whether turbo is on, the browser, its profile folder and whether
  remote debugging is on (the profile's `DevToolsActivePort` file exists while the browser runs with it).
- `sleight-mcp turbo off` writes the opt-out. Turbo stays off until you run `turbo on`.
- sleight's glove stays in the menu bar for any session with a host, including when Ghost Hand is off.
  The menu shows the state and browser beside a coloured dot, the host the session runs in with its version (as
  the MCP client introduced itself, and never a model, since no host reports one), how the payment check is set, Pause (or how a pause
  ends), Disconnect, Never Act on the site turbo last worked on, Turn Turbo Off…, Settings & Help… and the version. Turn Turbo Off asks once, then writes the same
  opt-out as `turbo off`, and every session's turbo stops within a minute. When turbo connects, the glove's dabs flow into place (0.8 s).
- `SLEIGHT_TURBO=0` in the MCP server's environment keeps that one server on the engine path without touching the file.
  It can only turn turbo off. The Firefox and Safari benchmark arms set it.
- `sleight-mcp turbo on` turns turbo on. `--browser chrome` or `--browser helium` picks the browser.
  Without it, Google Chrome is first and Helium second. A browser whose executable others can write is
  skipped, because the connection refuses it. The exception is Chrome or Helium with a group-writable
  executable (mode 775, the result of a drag install), which turbo accepts when its code signature
  checks out as Google's or imput's. Mode 777 is always refused.
- Without a supported browser the launcher doesn't write the file and prints one line with the reason.
- Remote debugging stays your step: turn it on at `chrome://inspect/#remote-debugging`. The browser
  asks you to allow each connection.

`sleight-mcp --doctor` starts with a turbo section. It reports the config state, the browser and whether
the receipt is current, then whether the native helpers are compiled and whether remote debugging is on,
each with the one fix. It only reads.

## Ghost hand

When sleight acts in a background window, a translucent glove glides to the spot, flourishes and fades. It draws only over
the window sleight is driving. It doesn't receive input or move the pointer. It never takes focus. It is off
by default in 1.3.1. With no saved setting, sleight doesn't start a hand host or install hand hooks.
The host compiles in the background on its first use after you enable it. That session has no hand.

- `sleight-mcp hand on` writes `enabled: true` to `~/Library/Application Support/sleight/hand.json`. A saved on setting
  keeps working. You can also edit that file yourself (`version: 1`, a boolean `enabled`, mode `0600`).
  Start a new sleight session if it started with the hand off. `sleight-mcp hand off` hides the hand in running sessions at once.
- The glove's menu has a Ghost Hand row with a checkmark, which writes the same setting. The glove stays in the menu bar
  for the session host's lifetime, including when the hand is off. Without turbo its menu lists
  the Ghost Hand row, [Permissions](#permissions), the [usage row](#stats) when the action log is on, Cursor, Settings & Help
  and the version. Cursor offers the rings, glove, installed characters and imports from your Codex pets.
- `sleight-mcp hand capture hidden|visible` sets whether captures show the hand. `hidden`, the default, keeps it out of
  every capture, your own screenshots and recordings included. `visible` lets your screenshots and recordings show it,
  at every character size. The screenshots sleight takes for Claude can then show it too, and a medium or stage
  character can cover part of the app there.
  `SLEIGHT_HAND_CAPTURE=hidden|visible` in the server's environment takes precedence over the file.
- `sleight-mcp hand status` prints the state, the capture mode and whether the host is compiled. `sleight-mcp --doctor`
  prints the same after its turbo section.
- `SLEIGHT_HAND=0` in the MCP server's environment turns that server's hand off. `SLEIGHT_HAND=1` forces it on for benchmarks, even with a saved off setting.
- Without `SLEIGHT_HAND=1`, a `hand.json` that is a link or has another owner, mode or format keeps the hand off until you delete it.

Claude's own file edits and shell commands can't write `hand.json` or run `hand on`, `hand off` or `hand capture`.
A shell command that names `sleight`, `sleight-mcp` or `launch.mjs` next to `hand`, `turbo`, `permissions`, `cursor`, `menu`, `link` or `unlink` passes only as
a direct read-only form with literal arguments: `hand status`, `turbo status`, `permissions`, `permissions list`,
`cursor list`, `cursor check <id>`, `cursor status`, `runs list` or `runs open <id>`. A variable, substitution, glob, brace, redirection, heredoc,
subshell, `xargs`, `parallel` or `eval` anywhere in that command refuses it. A variable or substitution as the command word
refuses a command with one of those settings words too, even without the launcher's name. An interpreter or shell next to one
of those words passes only when it runs a read-only form. A pipe into a shell always refuses. Read-only tools (`grep`, `rg`,
`cat`, `head`, `tail`, `wc`, `ls`, `file`, `stat`, `diff`, and `git log`, `show`, `diff`, `grep`, `blame` or `status`)
can read the launcher's files and mention those words, as long as the command has no output redirection, `-exec` or
substitution.

## Agent cursor

When the cursor is on, click the character to pause this sleight session. Ring styles have a small pause chip beside the
target. The glove uses the menu bar only. Click again to resume, or choose Pause sleight and Resume sleight in the menu bar.
The ring lets clicks pass through to the app. Only opaque sprite pixels accept clicks. The chip and sprite control stay away
from the target point and disappear before foreground pointer actions. After a clear, waiting statuses keep the controls
hidden until the action reports done. The menu accepts your mouse click or
Space, Return or Enter on its highlighted row. Synthetic input and screen-reader presses are refused, as with consent cards.
Claude has no pause or resume command. Pause is held in memory for this session without a saved setting. Controls start only
when the hand is enabled, in any style. `SLEIGHT_HAND=0` disables the cursor host and its controls for headless runs and bench arms.

While a control waits for the relay's acknowledgment, sleight keeps running. A successful exchange shows paused. After
500 ms without confirmation, the chip shows a retry mark and the menu says the pause was not confirmed. An unconfirmed pause leaves admission running. Before a foreground
drag, hover or menu-bar action, sleight waits up to 100 ms for the host to confirm that its panel is hidden, including pipe
backpressure. If that wait expires, sleight sends a direct hide frame and proceeds. It keeps the host and shared consent
channel alive. A stalled host may process that hide after pointer input. This timing still needs a live check under load.

A confirmed pause refuses new engine, turbo and local calls on the next pipe read. An action already sent may finish. Turbo
and Electron batches stop before their next step or field. A native call stops at its next engine approval or relay
continuation. An opaque call may finish all its actions. Only a call cut short gets a pause note, with the completed and
unsent actions when the engine provides a receipt. After you resume, fresh calls run without replaying a dropped batch.
A prompt submitted during pause reaches Claude immediately, with turbo binding in the background. Calls stay refused until
you resume. An older paused native call must return before new calls run,
so its approval cannot be mistaken for theirs. The cursor stream reports `paused` until you resume.

If the cursor host exits during pause, sleight starts one replacement in the paused state. It never resumes because the host
died. If that replacement fails or exits too, the tool result says: "Resume from the sleight menu bar, or start a new session."
A new session is the recovery path when no menu remains. On a control-channel fault, the old host hides its status item
before reporting the fault. The relay tells it to exit before starting a replacement.

The same private `hand.json` version 1 file accepts `style` (`glove`, `ring`, `seam` or `sprite`), `character` (an installed
character id), `stream` (boolean) and `labels` (`off`, `role` or `title`). Without `style`, the current glove behavior stays.
The hand stays off until you turn it on. `stream` defaults to false. `labels` defaults to `off`. Only your user can own
the file. Its mode must be `600`, and symlinks are refused. Invalid fields make it unsafe.

The plugin includes 13 MIT characters. Mabel, Biscuit, Rudy, Mo, Dennis, Nana and Hal appear in Everyday. Tsugi, Shizu,
Bit, Kit, Yori and Tab appear in Anime. `sleight-mcp cursor list` and the picker mark them as built-in. Pick one, or run
`sleight-mcp cursor style sprite tsugi`. The plugin leaves your cursor settings unchanged until you pick a style.
Built-ins stay inside the plugin, never in your characters folder, and cannot be removed. Imports must use a different
ID. A built-in whose hash fails is skipped by the picker, with a `PROBLEM` line in doctor. Both built-ins and imports
pass the same validator and sandboxed image decoder. Without a saved style, the glove remains the default. Sprites are
hidden until selected.

Use `sleight-mcp cursor style ring` for the branded ring, `style seam` for plain Split Seam, or `style glove` for the hand.
`sleight-mcp cursor style sprite <character-id>` selects a character only after its installed files pass validation.
The sprite style draws the character beside the ring. Without a valid installed character the ring draws alone, and the
relay's trace says why (`hand-sprite-fallback`, or `hand-character-refused` with the host's reason). Importing a character
leaves its sprite hidden. Once the host is compiled, `cursor check <id>` also runs the hand host's own image checks.
Every style draws only while the hand is on (`sleight-mcp hand on`). Style changes take effect in a new sleight session
and keep the hand's on/off setting. `sleight-mcp cursor status` prints whether the hand is on (and why not, such as an
unsafe file), the style, selected character, stream, labels and host compilation state.
Claude's shell can run `cursor status`, `list` and `check`; it cannot run `style`, `size`, `lines`, `import` or `remove`.

Choose Character Size in the Cursor submenu, or run `sleight-mcp cursor size small|medium|stage`. Medium is the default.
Small uses a 96 by 104 pt character box. Medium uses 192 by 208 pt. Stage uses 36% of the display's usable height, clamped to
288 to 480 pt. `sleight-mcp cursor size 315` saves a custom height in points; numbers from 104 to 560 are accepted,
including decimals. The same `size` field in `hand.json` accepts these three names or a JSON number.
Size choices keep the selected style and the hand's on/off setting. They affect sprites in running sessions after the
settings recheck. A saved size takes precedence over the default. `cursor status` prints the effective size.

Medium and stage use seats on the target window even when `perch` is false. Small follows the saved `perch` choice.
Medium tries every seat, including screen edges, before falling back to small. Stage tries every seat at each rung,
starting at full stage, then three-quarter stage, medium and small. A built-in selected at stage or numeric size keeps
medium art while its stage strips render on first use, without a download. Later sessions reuse the validated private
cache. A render failure keeps medium art. Imported packs without stage strips, including Codex pets, show at medium.
The Stage menu row says so.
With `stageAttention: true` (the default), stage shrinks to medium while you work in another window and returns after
8 seconds without input. Set it to false in `hand.json` to keep the requested size, subject to placement
limits. Front-sit is off, with no saved setting to enable it. These sizes, the attention rule, first-use rendering and
import fallback are current defaults pending owner decisions. Stage performance and capture exclusion still need live
qualification.

A missing pack contributes no picker row, and other imports appear as individual rows. Selecting a character still requires
a validated installed pack. An older import with one of the 13 reserved
built-in IDs stays on disk, but the built-in takes precedence. Rename the import's ID before importing it again.

`cast` in `hand.json` is a list of up to 32 different character IDs, such as
`"cast": ["tsugi", "biscuit"]`. Each ID has 1 to 48 lowercase letters, digits or hyphens. An empty list or an omitted
`cast` keeps the selected `character`. Install the packs before listing them in a cast. `cursor status` prints the list.
With a nonempty cast, each new session takes the character used by the fewest live sessions, breaking ties in list
order. It keeps that choice through cursor-host restarts. A picker choice updates that session's allocation. Sessions
sharing a character receive different one-letter badges. This rotation is the current default pending owner review.

One session per display may draw at stage size. Others draw at medium or smaller where placement requires it. A hidden
or ended owner releases its display slot. Session receipts bind the allocation to the relay's PID and process start time
in UTC. They are private files swept when their owner is gone. Coordination files stay on disk. Process exit releases
their kernel locks. Legacy receipts remain blocked while a live process could own them. A dead PID, or a process that
started more than 2 seconds after the receipt was written, permits recovery.

Size, cast and attention fields follow the file's owner, mode and symlink checks. An invalid value makes the file unsafe.

The sprite style reads `perch` and `lines` from the same file. With `perch: true` (default false) the character is drawn
on the target window's top edge instead of beside the ring: `sleight-mcp cursor style sprite <character-id> --perch`
turns it on, and the same command without `--perch` turns it off. `lines` (`on` or `off`, default `on`) lets a character
with a lines block say a short line of its own at a few moments of a task. `sleight-mcp cursor lines off` turns them off,
and so does the Character lines row in the menu's Cursor submenu, shown while a sprite is selected. Lines show in both
sprite modes, by the trailing sprite or over the perched one. They are the character's own canned text and never reach
Claude's context, a tool result or the cursor stream. With `hand capture visible`, a screenshot Claude takes can show a
bubble. A click on the bubble dismisses it.

`SLEIGHT_CURSOR_STYLE` in the MCP server's environment takes precedence over the file. An invalid nonempty value selects
the glove. `SLEIGHT_HAND=0` disables both the built-in cursor and its public stream. Set `stream: true` to send the open
[cursor protocol](design/cursor-protocol.md) to local renderers. Ring aim and status frames work without that stream.
`labels: role` uses generic nouns. `labels: title` opts into element names, truncated to 40 characters and filtered for
URLs and file paths. Names can still contain page content. Secure input has no label or character count.

### Pointing and window chips

Drag the character's 16 pt badge to point at a window. sleight pauses while you drag and resumes after the drop,
preserving an existing pause. A window drop adds one hint to Claude's next tool result with the app owner and
window number, plus the point. Window titles are excluded. Hints expire after 60 s, with at least 2 s between delivered
hints and at most one per result. A corrected drop replaces pending advice during that cooldown. A failed mouse-up cancels the drag and keeps any
committed pause. An unfinished drag cancels after 30 s. App access and consent still need their usual approvals.
The hint behavior is implemented pending the owner's decision on UI input to Claude.

Sprite mode shows approval, payment and page-wait cues, a retry mark for repeated planning, and a carry prop for a
copy or cut followed by paste in another window within 30 s. These cues contain no clipboard or page text.

A 22 pt chip above a changed window counts completed action records, up to 999 actions on each of 32 windows. It hides
when there is no safe space outside the content. Chips expire 10 minutes after turn end. With `record_runs` on, your
hardware click opens the local replay in your default browser at that window's first recorded event. With recording
off, clicks pass through. Capture holds, screen lock and display sleep hide the chips. They refresh after the hold ends,
unlock or wake, subject to the same placement checks. Appearance, physical dragging and capture exclusion need live checks.

### Narration

`narration` in `hand.json` is `off` (the default), `bubbles` or `voice`. With the ring or sprite enabled,
`bubbles` shows Claude's latest sentence before its sleight call, limited to 90 characters and two lines.
It uses the text Claude already wrote, with no model request or added prompt tokens. A call without suitable
assistant text doesn't show a bubble. The mod caches assistant message events without fetching a transcript
and gets its mode from the existing prompt settings reply. It ignores message content while off.
Code, quoted values, URLs, file paths, email addresses, tokens with API-key prefixes, long base64 or hex runs,
and Luhn-valid card numbers of 13 to 19 digits are stripped. Echo checks suppress whole user-value words of
at least four characters, excluding enums and labels. Text-entry calls omit narration because their values may
be computed. Native calls also need a recognized app acquisition. Unknown JavaScript or assignments clear that
context until Claude acquires the app again. Secure input hides the bubble and stops voice.

These filters cannot identify every secret. Claude's prose can paraphrase screen text, including personal names
and short secrets that the filters don't recognize. Tool-result blocks are excluded from the source, but
Claude can repeat their contents in its own sentence. Turn narration off for sensitive work.

`voice` shows the same bubble and speaks it with an installed macOS system voice. An optional `voice` object
sets `id` (the system voice identifier) and optional `rate` (0.1 to 0.6, default 0.5). An object with only `id` is valid.
Without that object, sleight prefers an installed voice matching the system language, then quality.
The compiled host's `--narration-voices` mode lists installed IDs without a window. `sleight-mcp cursor status`
shows the requested ID and rate. The host uses installed voices other than Personal Voice without downloading
any, and skips speech when the requested ID is unavailable. It plays one utterance at a time, keeps one replaceable
queued line and ignores repeats of the same line for 10 seconds. A missing finish callback times out after 15 seconds and clears speech and its watcher.

Voice skips muted or zero-volume output, unreadable audio state and any process using audio input.
Microphone use is a conservative call check that also silences narration during recording and may miss a call
that has stopped input. The host checks audio metadata off the main thread at most once per 500 ms, with
per-channel mute and volume as a fallback. Unreadable metadata produces one trace explanation and skips speech.
While a bubble or utterance exists, the host checks secure input every 100 ms and uses cached audio safety.
It doesn't start a narration timer while idle. One text layer fades with the ring and shares a stack with the
label chip, separated by 4 pt. The pair moves below the target when it doesn't fit above. These settings have the same owner, mode and symlink rules as the rest of `hand.json`.
Claude's guard protects the entire file.

Add `"narration":"bubbles"` to an existing ring configuration. Set it to `"voice"` for local speech,
or `"off"` to stop both. A running host reads changes through the existing settings watcher.
With `stream: true`, the opted-in sentence can also appear as `say` on cursor action and status events for local renderers.
The relay omits it unless the native host confirms that secure input is off. A missing host or a check taking over 100 ms
omits the line without holding up the tool. A stream-only session with no native host has no narration.
Because the stream does not report secure-input transitions, external renderers must suppress parked lines themselves.

### Run recording and replay

Recording is off by default. To opt in, add `"record_runs": true` to your private `hand.json` and start a new sleight
session. Recording works with the hand and public stream off. `SLEIGHT_HAND=0` disables recording too. Keep the file's
other fields and its mode `600`. Claude cannot change this setting.

Recordings contain the privacy-filtered cursor events and small JPEG copies of screenshots delivered to Claude, after
every refusal, replacement and image filter. Blocked apps, blocked sites, sleight's confirmation windows, authentication
sheets and private helper probes supply no recorded pixels. Recording never takes another screenshot. With the ring and
public stream off, it doesn't request geometry. It records a point only when already known.
Screenshots can contain private content, including document text and account
details. Label settings still apply to events. Recorded narration appears as text when an event includes `say`.

Conversion writes a full-size copy to a private temporary folder (mode `700`, source file `600`) for the system image
converter. A `finally` block removes that folder on success or failure. A process crash or forced exit can leave the copy.

Each session writes `~/Library/Application Support/sleight/runs/<date>-<session>.jsonl`, mode `600`, up to 5 MiB including
images. Each JPEG is at most 960 pixels on its longest side and 192 KiB. At most two images can wait for conversion;
excess images are skipped. The event queue holds at most 256 records. A full file stops recording that session.
Retention runs at relay start, when `hand.json` changes (including switching recording off), when a recording starts,
during appends, and on `runs list` and `runs open`. It removes recordings older than 30 days and caps safe recording files
at 200 MiB, oldest first. Unsafe entries are skipped and reported. Their bytes fall outside this managed cap.

`sleight-mcp runs list` opens a local recording index. `sleight-mcp runs open <id>` opens a replay with a timeline scrubber,
screenshots, labels and cursor points. Both commands write a private HTML file in a temporary folder and open it in your
default browser. The HTML contains only the selected recording's data, or the index's IDs and byte counts. It has no network
access or external scripts. Treat exported HTML as private too. Any process running as you, including Claude's file tools,
can read the recordings and the printed replay HTML path.

Cursor points draw over a native window screenshot only when the recording has matching screen geometry. Other images
remain visible with a geometry notice. Scheduled points are predictions. The viewer replaces each screenshot when the next
one arrives. It does not infer what changed between captures. The viewer reports a file size stop and missing session end.
When the writer can finish, it also reports dropped queue records and skipped screenshots. A hard exit can lose queued
records and their final loss notice.

`sleight-mcp runs list` names entries it skipped because of their mode, links or size. `sleight-mcp runs clear` deletes safe
recordings and reports the rest. Run clear yourself in a terminal. It doesn't ask for Touch ID confirmation.
Existing sessions stop writing if their recording file was removed. Temporary HTML copies remain until you remove them
or the system clears its temporary folder. Claude may run list and open, but cannot run clear.

## Preapproved apps

Write `~/Library/Application Support/sleight/preapproved.json` yourself to allow selected apps without
an approval prompt. This applies to interactive sessions too, including the desktop app's Code tab.
Sample file:

```json
{
  "version": 1,
  "apps": [
    { "app": "com.apple.calculator", "riskLevel": "low" },
    { "app": "Calculator", "riskLevel": "low" }
  ]
}
```

Create the parent folder first and set the file's permissions to `600`. sleight refuses symlinks,
files owned by someone else, and group- or world-writable files. Invalid files stop startup.
It reads this fixed path at startup and again whenever the file changes, so running sessions apply a revoke or an edit
at their next approval. A file that turns invalid mid-session allows nothing from the list. No environment variable,
project `settings.json` or plugin setting can select another file or add apps.

App identifiers match exactly, including case. List the bundle ID in the engine's prompt and the name
or path you use with local tools separately. There are no wildcards or inferred aliases.
`riskLevel` is a ceiling: `low`, `medium`, then `high`. Higher, missing or unknown request levels still
ask. `high` accepts every engine approval request for that app at a known risk level.
Local `drag` and `menu_bar` approvals require `high`, since they can move the real
pointer. This list does not approve notifications, document scope, change reviews or flow exceptions,
and it cannot override the engine's app blocks.

The list also applies with `SLEIGHT_APPROVAL_SCOPE=once`. Each grant goes to stderr and a grant audit,
and the tool result tells Claude that the app was pre-approved by the user's list, even if the action
fails. Each relay's audit at `~/Library/Logs/sleight/preapproved-<pid>.jsonl` contains grant fields only.
It rotates at 64 KiB and keeps one prior file per process.
Full relay tracing is separate and off by default: set `SLEIGHT_TRACE` to `1` (which writes
`trace-<pid>.jsonl` under `~/Library/Logs/sleight/`) or to a directory path. It cuts long strings to
300 characters; `SLEIGHT_TRACE_CUT` changes that length, and `SLEIGHT_TRACE_CODE=1` adds Claude's
code, up to 4,000 characters.
An audit write failure falls back to asking. List grants never send an engine persistence setting.

## Review changes

Set `SLEIGHT_CHANGE_REVIEW=1` to turn this on. It's off by default: with it on, both benchmark tasks that open a
TextEdit file through the Open dialog were refused before editing (0/2 on 2026-10-03 and again on 2026-10-04).
Read the intended window with a standalone `let app = await cua.getApp("TextEdit")` before editing.
For a document with a `file://` URL, sleight saves a private copy before the first possible edit.
Open dialogs and same-app sheets can proceed without a copy. If a file was first seen after an
action, a fresh standalone read takes a later copy, and review shows where undo starts.
Keep and Undo decisions use Claude Code's form. If the client cannot show that form, the review remains pending.
The JXA panel does not offer Keep or Undo, except in a host that can answer forms by itself. There it offers
Undo for each file, and any other answer leaves the change pending. A native guarded review card is not available in 1.6.0.
Call `review_changes` with `op: "list"` to see text diffs or size/date summaries, or `op: "review"`
to choose Keep, Undo or Later for each document in sleight's prompt. Only your prompt response can
decide. Undo restores the saved copy if the file still matches the last agent action, then you
must reopen it in the app. Snapshots last until the session ends.

## Careful guard

The native guard skips the first read for keys, text and coordinates, lets typing follow edit shortcuts or field clicks without
another read, and uses one capture's element numbers until an opener or explicit read replaces it. It still reads for the first
element lookup, after actions that can open a panel, and at the end of an acting call. In the 2026-10-14 A/B this default passed
15/15 against 14/15, with tool time 35% less and guard-read time 5.7 s against 17.3 s.
Set `SLEIGHT_GUARD=careful` to read before every action. Document scope (`SLEIGHT_APPROVAL_SCOPE=document`) and change review keep
their reads.

Set `SLEIGHT_GUARD_LIGHT_RETURN=1` to replace the full read before typing right after Return, Enter, Tab, Escape or Space with
a native check of the leased window (see [guard reads](design/guard-reads.md#light-check-after-return-2026-10-17)). It is off by
default and hasn't run live: we haven't measured how late alerts and sheets appear after Return.

`SLEIGHT_TAB_CONTINUATION=0` (A/B baseline) stops a call at a tab its own Cmd+T opened as before, instead of typing the
rest there ([input leases](design/input-lease.md#windows-a-call-opens-itself)).

The checkout guard switches are on by default. Each `0` setting restores its earlier behavior:

- `SLEIGHT_CK1=0` leaves setValue binding decisions out of the trace. Binding after another setValue still reads;
  native AX metadata cannot prove what the engine's element number currently targets.
- `SLEIGHT_CK2=0` keeps the earlier plain-line remap rules. With CK2 on, a moved plain line can also match by its exact
  text and parent when unique in both captures. After setValue, the added recovery accepts only a plain text field,
  with unchanged ancestors and the same settable-field inventory in a fresh engine read. Card fields and payment-worded
  targets keep their stops on this path, as do sheets, duplicate parents and new settable fields.
- `SLEIGHT_CK3=0` keeps the earlier reads around Cmd+T and inside tab continuations. With CK3 on, an awaited Cmd+T,
  literal HTTP(S) URL and Return chain can use native tab-strip certificates. Each certificate checks the retained window
  and process, tab membership, selected tab, editable address-field focus and absence of chrome transients. The address
  field must have a recognized `AXIdentifier`, or `AXDOMIdentifier` when `AXIdentifier` is empty, and sit in a browser
  toolbar outside page content. Firefox address fields and Safari tab strips use this same proof. Unknown identifiers,
  partial metadata, a changed field or a failed probe take the full engine read. The final read and page-landing reads
  remain. Careful mode, document scope and change review keep their earlier paths.

CK3 requests each native sample by opening a relay-owned FIFO for reading. The engine doesn't write files or use sockets
for this channel. Each call has eight private, single-use FIFOs; both ends reject symlinks and check that the
opened descriptor is a FIFO. The relay publishes observations and removes the channel at call end. A missing or failed
sample keeps the full-read fallback. Traces record FIFO creation time and failed operations with their errno codes;
an observation file that has not arrived is ordinary polling, so a plain timeout has no failure step.

The supplied live Firefox smoke passed. Broader native browser coverage and post-input timing still need live A/B
qualification. CK1 read elimination needs an engine-owned element mapping.

`SLEIGHT_POPOVER_CONTINUATION=0` (A/B baseline) restores the earlier behavior. When the call closes a dialog, sheet, palette,
gallery or floating window, the rest of the call still goes to the window under it. A popover stops it, and an untitled
palette closed by a button isn't refused. `SLEIGHT_PARENT_LEASE=0` (A/B baseline) keeps the "window changed
since the last call" refusal when a dialog closed between calls ([input leases](design/input-lease.md#dialogs-and-palettes)).

When two results in a row show a menu-bar item selected with no menu open, sleight posts one Escape to the leased app's
process to close it. It does this once per stuck menu, only after half a second with no key or mouse input, and the result says
so. `SLEIGHT_STUCK_ESCAPE=0` turns it off.

## First-call batching

The engine's tool description tells Claude to send only the app's acquisition in its first call.
sleight rewrites that sentence so Claude can put the first actions after the acquisition in the
same call, since the guard checks the window before they run. It also names `cua.getApp` for an app
Claude can name, which took the first-call `getState` from 8 of 11 runs to 0 of 12 (2026-10-11). Set
`SLEIGHT_FIRST_CALL_BATCH=0` to keep the engine's wording. `SLEIGHT_FIRST_CALL_BATCH=merge` also
asks Claude to chain later calls such as save and close into one, which happened in 0 of 24 runs.
`SLEIGHT_FIRST_CALL_BATCH=nosavestop` (for an A/B, not yet run) drops the instruction to end a call
after Cmd+S and says sleight waits for the sheet a shortcut opens.

`SLEIGHT_FS=1` (under A/B, off by default) replaces the engine's current js description with sleight's shorter text and
says `cua.getState()` doesn't list windows. Every engine session reads it. On 10 native held-out tasks, three runs a side
(2026-10-19), it passed 24 of 27 against 25 of 27 (word-memo 2/3, textedit-notes-table 1/3 against 2/3; textedit-window-drag, 0 of 6, left out) and word-brief went from 67.2 to
100.2 s, so it stays off. The browser's keyboard new-tab sentence, once behind the same switch, is on for everyone.

## Result size

`SLEIGHT_GLIDE_COMPACT_READS=1` opts the Glide engine into changed lines on repeat reads. It is off by default.
Evaluated code receives full trees. Use `disableDiffing:true` to request a full display for one read.
Model turn counts and live latency with this switch remain unmeasured.

`SLEIGHT_RESULT_TRIM=1` (under A/B) leaves a split acquisition's tree out of a result when the same
call returned a newer full one. It tied the default (24.8 s against 23.8 s a run, 2026-10-11). It
also drops runs of 20 or more sibling rows from a result over 25,000 characters, keeping selected
rows, folders and rows matching the window title or file name (unit-tested, not yet measured live).

A call that reads one window more than twice shows only its last read of that window, plus a line
saying how many were left out. The code still gets every read, and errors, notices and other windows'
trees stay. Travel's 40-read airport search in Firefox (2026-10-17) returned 140,778 characters and
spilled to a file; replayed, it is 3,620. `SLEIGHT_CALL_TREES=all` (A/B baseline) shows every read.
A sheet, dialog or menu read under the same title stays. When three calls in a row scroll the same list
the same way and none uses a loop, a note suggests searching it in one call with a capped
loop that checks for progress and verifies the selection. In a live probe without a model, one such call
found and selected the airport in 33 s, against 88.7 s over 15 calls. `SLEIGHT_SCROLL_NOTE=0` (A/B baseline) leaves the note out.
We haven't measured either end to end yet.

`SLEIGHT_COMPACT_REACQUIRE=1` (opt-in) compacts the tree of a window Claude acquires again after
seeing it whole, sending "no change" or the changed lines as a read does. It cut
prompt tokens 9% but lost its 2026-10-17 A/B on excel-edit and word-edit (156.3 s against 149.4 s
over 5 rounds, 9/10 against 10/10 passes).

`SLEIGHT_RULES_FIRST=0` (A/B baseline) puts the skill's rules after the first window tree in a
result instead of before it. `SLEIGHT_TEXTLESS_HINT=0` (A/B baseline) leaves out the note that a
document area doesn't show text values and should be read with a screenshot.

When the engine runs with `CUA_REPL_ENABLED_SURFACES=computer`, its Workflow lines that ask for a
`getAXState()` after actions say instead that the result already shows the window header and changed lines.
A call that ends on its action also shows renumbered elements on `+` lines with their current numbers,
as a call that ends on a read does. Both forms make the same engine reads (3 operations for a one-action
call in the race-1017 traces). The docs get 120 characters shorter, and the effect on time isn't
measured yet. `SLEIGHT_WORKFLOW_DOCS=0` (A/B baseline) keeps the engine's lines and the old numbering.

When the window `open_file` opened is such a document (a sheet with no cell values, a page with no
body text, from a file that isn't empty), its result includes the window's screenshot in place of that note. When the open-shot A/B
switch leaves the initial screenshot out, the fallback takes one more engine read. It comes only where the note would, and only when the
window's URL is the opened file, so `SLEIGHT_TEXTLESS_HINT=0` leaves it out too. In 10 of 10 excel-edit and word-edit runs (2026-10-17),
Claude spent two turns on a second read and a screenshot before its first edit.
`open_file` includes a screenshot by default. Its held-out A/B totaled 60.0 s against 65.8 s without
(SE 5.2 s), with no lost pass. `SLEIGHT_OPEN_SHOT=0` is the A/B off switch; it leaves the textless
fallback above active. `SLEIGHT_OPEN_AUTO_SHOT=0` disables that fallback for A/Bs.

The default skill includes the measured screenshot sentence. The lean skill keeps its previous text.
On word-memo and word-brief, the screenshot A/B totaled 162.0 s against 196.2 s without
(34.2 s faster, SE 22.7 s), with no lost pass. `SLEIGHT_SCREENSHOT_READS=0` removes that sentence
and disables standalone screenshot reads for A/Bs. The relay's textless hint stays on unless
`SLEIGHT_TEXTLESS_HINT=0`, as in the measured baseline. `SLEIGHT_SKILL=none` omits the skill for A/Bs.

`SLEIGHT_COMPACT_TOOLBARS=1` stays opt-in. Textedit-replace-all took 26.9 s against 23.2 s
(+16.2%, SE 2.4 s), despite the gain on Word. The full confirmation policy remains unchanged.
See the [four flag A/Bs](benchmarks/2026-10-19-flag-ab.md) for the method and every task.

`SLEIGHT_OPEN_RULES=short` (for an A/B, off by default) gives an `open_file` result the skill's rules
without the lines about acquiring an app, choosing a window, tap coordinates, the drag, hover and
banner tools, and the doctor (4,897 characters down to 3,605). It keeps every safety passage word for
word. The whole skill comes with Claude's first `js` result. Haiku thought before its answer in 18/18
sleight preview-read runs, each given the whole skill in its first result, against 2/5 Peekaboo runs (2026-10-17).
That is a correlation, and the A/B has not run.

## Launch re-read

`SLEIGHT_LAUNCH_REREAD=1` is for an A/B that has not run yet. When an acquisition launched the app and its
tree has 1 to 19 elements, sleight waits 2.5 s, reads once more and keeps the fuller tree if it shows
the same window. Electron apps build their tree seconds after launch. This setting is off by default.

## Doctor app reads

`sleight-mcp --doctor` checks the helper's inventory. Add a running app name or bundle ID, such as
`sleight-mcp --doctor Calculator`, to check that app's accessibility read too. Doctor reports elapsed
milliseconds and whether it received a window header. It skips missing or ambiguous apps and declines
approval requests without showing a prompt, except when the user's pre-approved list covers that
app and risk. It uses the same fixed list and grant audit as a session, without engine persistence.
Doctor only reads. A failed app read exits 1; a skipped
app read leaves a successful inventory check at exit 0.

## Flow rules

Write `~/Library/Application Support/sleight/flow-rules.json` yourself, outside the project, then set
`SLEIGHT_FLOW_RULES=1` in Claude Code's environment. An absolute path selects another user-owned file.
The relay reads it once before starting. Edits take effect in the next session. A sample file:

```json
{
  "version": 1,
  "rules": [
    { "id": "contacts-mail", "kind": "source", "sources": ["Contacts"], "destinations": ["Mail"] },
    { "id": "private-site", "kind": "source", "sources": ["site:*.internal.example.com"], "destinations": ["site:public.example.com"] },
    { "id": "ssns", "kind": "pattern", "pattern": "\\b\\d{3}-\\d{2}-\\d{4}\\b", "destinations": ["*"], "except": ["1Password"] },
    { "id": "cards", "kind": "pattern", "pattern": "\\b(?:\\d[ -]?){13,19}\\b", "destinations": ["*"], "except": ["1Password"] }
  ]
}
```

Rules stop matching literal transfers before forwarding and tell Claude which rule matched.
`flow_exception` shows the exact stopped call for your decision. Allow Once permits one identical
retry. Another call cancels it. Claude cannot grant an exception through tool arguments. Pattern
rules accept optional regex `flags` (i/m/s/u). App names and observed bundle IDs ignore case.
Source rules remember text fields and emitted values, then match exact substrings sent later.
Use `site:example.com` in `sources`, `destinations` or `except` to select one HTTP or HTTPS host,
across schemes and ports. `site:*.example.com` selects subdomains, excluding the bare host. Site
names ignore case and use ASCII DNS labels (or punycode) or canonical IPv4 addresses. Other wildcard
forms, URLs, paths and ports in selectors are refused. App names, bundle IDs, `browser` and `*` keep
their existing meaning.

Sites come from the engine's window or tab URL header. Saved tab handles keep separate observations,
and source text keeps the host where it was read. Unknown browser sites remain subject to site
destination rules and cannot use a site exception. Missing or conflicting headers clear the current
site. A navigation call clears its earlier site until the next header arrives. Native browsers share
one observed window per app. A person's navigation between reads can leave an observation stale.
At startup, enabled flow rules read LaunchServices registrations for both HTTP and HTTPS. The
registered bundle IDs and app names identify browsers even before a URL header arrives. The
existing browser list is the fallback when registration lookup fails. Registrations are read once
per session. Relaunch sleight after installing a browser.
[The design](design/flow-rules.md) explains the gaps in literal checks and source attribution.

## Driving apps the engine refuses

The engine's helper refuses terminals (Terminal, iTerm2) and OpenAI's own apps (ChatGPT, Codex,
Atlas, and their beta builds) before any approval prompt. That refusal is OpenAI's code, and sleight
never modifies or wraps it. When Claude reaches one of these apps, the result says so and names the
one setting that lifts the refusal. Only you can turn it on, and sleight never sets it:

```bash
defaults write -g ComputerUseAllowForbiddenTargets -bool YES
```

The setting belongs to OpenAI's helper, so Codex loses the refusal too. The helper reads it when it
starts (it quits after about 20 seconds idle), and `--doctor` shows whether it's on. Then these apps
get the same approval card as any other app (Always allow, Allow, Decline), with one added line
saying the app could be dangerous: a terminal runs commands, and another AI app has its own approval
buttons Claude could press.

sleight still refuses actions in these apps' settings windows. The relay checks the title of the
window Claude last read against Terminal's pane names (General, Profiles and others) and the words
Settings and Preferences. Like the other window guards, this check runs in cooperative code
and is not a security boundary. To turn the setting back off:

```bash
defaults delete -g ComputerUseAllowForbiddenTargets
```

We tested it live on 2026-10-05 with engine 26.930.31730. Terminal ran an `echo` in the background
2/2 and never came to the front. The prompt included the warning above. An action in Terminal's
settings window was refused 1/1. OpenAI's apps reached the engine's approval prompt instead of its
refusal, but driving them this way is untested. The setting is undocumented, so an engine update
can remove it.

## Benchmark and development settings

`SLEIGHT_MC1=0` disables turbo's own-label click handling and settled click retry. Both are on by default.
A retry needs the signed page hook to confirm that it cancelled every press, release and click, then the same node must
settle with its original classification and a clear centre. Submit and payment targets never retry.
Removed, replaced or covered targets still refuse. Clipped controls can also fail the clear-centre check.
The retry runs the trusted rules again, and the action result includes a retry notice. The race harness and
Codex plugin pass `SLEIGHT_MC1` through. Use `1` and `0` for the two A/B arms.

`SLEIGHT_BENCH_API_CAP_USD` caps a benchmark pass's model spend for the month in dollars; the pass
refuses to start at the cap (default 200). `SLEIGHT_ARM_DIR` moves the benchmark's sleight arm
folder (default `~/Library/Caches/sleight-bench/sleight-arm`). `SLEIGHT_STUB_OSASCRIPT=1` stubs
`osascript` and `open` in the startup-cost measurement scripts. A measurement then doesn't run a
real app. `SLEIGHT_CHATGPT_APP` points `bin/sleight-mcp` and `sleight-mcp setup` at another ChatGPT copy
(default `/Applications/ChatGPT.app`).

## Model-time A/B switch

`SLEIGHT_MT=0` restores the earlier turbo wording and 33-character tab handles for an A/B.
The default uses shorter popup and refusal lines, explains field values, batch boundaries and tab actions,
and explains viewport markers. Browser and Electron tab handles use nine random base32 characters after `t` (45 random bits),
with collision checks against registered handles. Payments, confirmations and approvals follow the same rules.
## Drag A/B switches

`SLEIGHT_DP7=0` restores the previous drop-index and cross-window posting behavior. By default,
text drops can use an empty final line when AX geometry proves its row. A failed cross-window
Accessibility move refuses with its reason, since posted drags between documents can copy text.

`SLEIGHT_DP2=0` restores the raise and settle wait before an Accessibility move, which otherwise
runs first. Same-app overlap still requires a raise and another exposure check, and
posted presses keep the raise and settle wait.

`SLEIGHT_DP4=0` leaves the drag result alone. By default, a changed-text result gets one engine
read of its leased native window and appends the compactor's changed lines when a prior tree exists.
The read waits up to 5 s. A failed read leaves the drag result alone. These switches are on by default
and have not had live A/B qualification.

## Close-read and handle API A/B switches

`SLEIGHT_DP1=0` keeps the guard's final read after a close shortcut. By default, the guard can skip
that read after Cmd+W, Cmd+Shift+W or Cmd+Q when a fresh native observation matches the leased bundle ID,
PID and process start. Both the window count and modal count must be 0. Missing identity, unknown metadata,
remaining windows or modal children keep the read. The native relay must supply the call's private mark.
This switch is on by default and needs live checks of unsaved TextEdit and Word close dialogs before release.

`SLEIGHT_DP3=0` omits the engine app API list from confirmed `open_file` results. The list is on
by default. Use sleight's `drag` tool for selected text moves.
