# How it works

sleight drives Mac apps with one of two engines. Glide is sleight's own. The ChatGPT engine is the computer-use
software bundled with the ChatGPT app. Turbo drives Chrome and Helium on a third path, the same under either engine.
Turbo compares the item and price in your order with the page. Watch checkout. It can miss
[payment buttons](known-problems.md#payments) such as "1-Click order" or a bare "Confirm".

```
Claude Code ──MCP──▶ bin/sleight-mcp ──▶ Glide: JavaScript worker ──▶ sleight's Swift helper ──▶ your apps
                                     └─▶ ChatGPT engine: ChatGPT.app's cua-repl server ──▶ its native helper ──▶ your apps
```

## Which engine runs

Glide drives every app by default. At startup, sleight checks for Apple's Xcode command-line tools. Without them,
Glide can still use a verified prebuilt helper or a cached copy that matches its source. If neither is available,
sleight uses the ChatGPT engine for the session if you have it installed. Otherwise Glide reports the missing tools.
Missing Accessibility or Screen Recording permissions never change the choice.
To use the ChatGPT engine for every app, set `SLEIGHT_RUNTIME=engine` and start a new session
([settings](settings.md#runtime)).

The doctor and setup each print the fallback notice once. The first tool reply also tells the model.
Both engines share the payment gate. Stop and Escape halt either one.

## Glide

Glide's tools are `js`, `js_reset` and `turn_ended`, with a `cua` API shaped like the ChatGPT engine's.
Claude Code loads `js`, `open_file` and, when available, `browser_open` up front.
[Other tools](known-problems.md#glide-in-200) can take a search turn.
A JavaScript worker runs the model's code. Glide's Swift helper reads the accessibility tree and sends input.
Setup builds a missing helper. If you skip setup, the first call may wait for the build.
The Stop control uses a separate hand host. Sessions wait for a build already in progress.
On 2026-12-21, compiling both hand helpers took 31.115 s. A cache check on build `927219502` took 18 ms.
Glide needs Node 25 or later when ChatGPT's bundled Node can't run its worker, and Accessibility and
Screen Recording for the app that hosts your coding agent.

Glide keeps eight protections:

1. Click the stop square in the menu bar or press Escape. If the icon is hidden, look in the upper right corner.
2. It pauses when you touch the app it's driving and carries on by itself.
3. Glide asks before payment in Codex. In Claude Code a [request with the item and the price](settings.md#payments-you-asked-for)
   can count instead.
4. By default, it asks once per app. Where offered, choose Always allow on [sleight's trusted
   card](settings.md#approval-scope), or run `sleight allow add` (or `bin/sleight-mcp allow add`) in your own terminal.
5. Glide hides secure fields but can read a plain field named Password. After a secure field, it hides editable values and selections
   in that window for the rest of the session, including the address bar. A new window reads normally. It can still type.
6. It never answers a macOS permission or password prompt.
7. It never reads or overwrites the clipboard.
8. It refuses terminals unless you turn them on ([settings](settings.md#driving-apps-the-engine-refuses)).

Input goes only to the app you approved. Before each action Glide checks that app's process. It doesn't check the
window's title, sheets, dialogs or focus, or whether its last read is still fresh, and the ChatGPT engine doesn't
either. An action that sent without an error counts as done, and the result shows the app's state after
it. Glide also refuses some whole apps for now, such as Passwords and System Settings.
[Known problems](known-problems.md#glide-in-200) lists those and the other gaps.

After an action, Glide listens for the app's accessibility notifications to go quiet.
`waitFor` checks for a match until it finds one or runs out of time.

`await app.run(steps, { stopOn, waitMs })` runs up to 32 steps in one `js` call, with no model turn between them.
Keep known steps together across page loads. Read before choosing based on new content.
A step is one of `open`, `click`, `fill`, `fillBatch`, `choose`, `pressKey`, `typeText`, `waitFor`, `read`, or
`ifVisible` with `then` and `else`. A target is an element number, a handle, a point (for a click) or a query such
as `{ role: "button", label: "Send" }`. The plan returns when it finishes, a target is missing or ambiguous, a
`stopOn` text appears, a dialog covers the target or a wait runs out. Each step goes through the same protections as a
`js` call. Stop or Escape ends the plan. A payment card pauses it while you decide.

`await app.fillBatch([[38, "text"], [42]])` fills fields and clicks choices in one call, using up to 16 distinct
numbers from the displayed form. Submit from the resulting form in a separate call.

## The ChatGPT engine path

The [architecture diagram](assets/architecture-light.svg) ([dark](assets/architecture-dark.svg)) also shows
turbo's path to Chrome and Helium beside the engine path.

1. The ChatGPT app writes its computer-use server config to
   `~/.codex/plugins/cache/openai-bundled/unified-computer-use/<version>/.mcp.json`, and replaces that
   folder on almost every update.
2. `bin/sleight-mcp` runs on the Node runtime bundled in ChatGPT.app, finds the newest version folder and
   starts the server described there. A hard-coded path would break within days.
3. The server has one main tool, `js`, a persistent JavaScript session. Its first call returns the API
   docs for whichever engine version is installed, so Claude always gets the current API. The relay
   adds sleight's skill to that result, so Claude learns sleight's rules in a turn it pays for anyway,
   and marks `js` to load at session start instead of behind Claude Code's tool search. Claude no
   longer invokes the skill itself; `/sleight:drive-mac-apps` still shows it.
4. Per-app approvals arrive as MCP form elicitations, which Claude Code shows as an ordinary prompt.
   The desktop app's Code tab gets sleight's own panel instead (`lib/ask.js`, see
   [Approval scope](settings.md#approval-scope)).
5. `lib/relay.mjs` sits between Claude Code and the server and fills in what Codex would have sent: a
   session and turn id on each call, session memory for approvals you accepted, the rewritten
   first-call description ([first-call batching](settings.md#first-call-batching)), and a `turn_ended`
   call after 30 idle seconds and when the session closes. It hides `js_add_node_module_dir` from
   Claude and marks `turn_ended` as internal. It also answers a protocol probe from newer Claude Code
   versions that would otherwise crash the server.
6. On Claude Code v2.1.287 or later, the mod (`hooks/register.tsx`) ends the engine's turn after each
   Claude turn that used it, the way Codex does, even when Claude Code's pane list fails, and refuses
   Claude's own calls to `turn_ended`.
7. Use `menu_bar` for icons in the menu bar. On Glide, `open` reads an ordinary menu and dismisses it.
   `choose` opens the menu and picks an item by its path of titles. If the icon opens a popover instead,
   `close` presses the same icon again while Glide can still identify the popover it opened.
   The ChatGPT engine uses System Events (`lib/menubar.js`). The `notifications` tool reads banners
   and presses their buttons. Glide asks separately to read and use notifications. Banners can show private messages
   and sign-in codes from any app. Allow this session lasts until the session ends. Only a physical press of
   Always allow on the Mac saves access across sessions. sleight asks for them only while you're at the Mac.
   Run `sleight allow remove sleight:notifications` to make Glide ask again. On either engine,
   `SLEIGHT_MENU_BAR=0` hides both tools.
8. Glide's `drag` tool can move selected text between windows of one app. On the ChatGPT engine, `drag`
   (`lib/drag.js`) tries a background drag first, with a 500 ms hold and window-local coordinates.
   TextEdit falls back to foreground only if its text is unchanged. If the private window-local
   API is unavailable, foreground runs directly. The result reports the path and fallback reason.
   Foreground brings the app forward, then restores the pointer and front app.
   On both engines, `SLEIGHT_DRAG=0` hides the tool.
9. On the ChatGPT engine the `hover` tool (`lib/hover.js`) moves the real pointer after the skill's background options
   fail. Glide doesn't move it ([hover limits](known-problems.md#glide-in-200)). The tool refuses covered points. The app comes forward for a 1500 ms default wait and a screenshot,
   then the pointer and front app go back. Each app needs approval once per session.
   `SLEIGHT_HOVER=0` leaves it out. [Design and checks](design/hover.md) lists its limits.

### Browser surface

Startup uses `computer` unless a cached discovery result less than six hours old reports a connected
extension. A negative result lasts 24 hours. An engine started from ChatGPT.app, when there's no
Codex plugin, stays `computer`-only: the browser API needs a Codex sign-in. After the engine's
first call answers (or 60 s without one), background discovery refreshes the cache for the next
session. `SLEIGHT_SURFACES` overrides this choice: use `computer` or `browser,computer`
([settings](settings.md#browser-surface)). Automatic mode excludes the in-app browser, which needs
ChatGPT host context. Doctor still probes extension availability separately.

Use `cua.listBrowsers()`, select by `metadata.extensionInstanceId`, then open the URL with
`cua.createBrowserTab(browser.browserId, url)`. Helium and Chrome can both report as Chrome.
Browser requests go through sleight's approval prompts. The relay never preapproves them.

In the final live run on 2026-10-04, engine 26.930.31730 opened Example Domain and clicked Learn more
in 2/2 trials, one in Chrome and one in Helium, and `turn_ended` removed both tabs.
[The attempts file](benchmarks/2026-10-04-browser-surface.json) records the detection and routing
failures before that run.
