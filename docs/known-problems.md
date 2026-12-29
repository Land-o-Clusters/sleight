# Known problems

What doesn't work in sleight 2.0, or works only partly, and what to do instead. 2.0 drives apps with Glide, sleight's
own engine. Limits of the [ChatGPT engine](#only-on-the-chatgpt-engine) (`SLEIGHT_RUNTIME=engine`) and of
[Windows](#only-on-windows) are at the end. Numbers from before 2026-12-28 were measured on earlier builds. `sleight` here
is the command setup offers to add (or `bin/sleight-mcp`).

| What went wrong? | Where to look |
| --- | --- |
| Setup or permissions | [First checks](#before-you-start) · [Glide](#glide-in-200) |
| Stop, Resume or an approval | [Stop and Resume](#stop-and-resume) · [Cards](#cards-and-yes-or-no) · [Physical input](#cards-and-who-can-press-them) |
| Unexpected charge or refused order | [Payments](#payments) |
| Passwords, hidden text or copying | [Protected fields](#glide-in-200) · [Typing](#keys-typing-and-reading) · [Clipboard](#clipboard) |
| Browser pages or connections | [Browsers](#browsers) · [Turbo](#turbo-on-by-default) |
| Mac apps, menus or dragging | [Windows and focus](#apps-and-windows) · [Lists and menus](#forms-lists-and-menus-with-glide) · [Scrolling and dragging](#scrolling-and-dragging-with-glide) |
| Cursor missing or misplaced | [Characters](#characters) · [Placement](#character-placement) |
| Another coding agent | [Hosts and platform](#hosts-and-platform) |
| ChatGPT engine | [Engine limits](#only-on-the-chatgpt-engine) |
| Windows PC | [Windows limits](#only-on-windows) |

## Before you start

The ones you're most likely to meet:

- sleight asks for Accessibility or Screen Recording. Allow the app it names under Privacy & Security in System
  Settings. An approval card can't grant these, and restarting that app ends its threads.
- If a call stalls, check the Mac or your phone for an app approval form. It can wait up to 5 minutes.
  Glide's payment cards expire after 2 minutes. Before an unattended run, [pre-approve the apps](settings.md#preapproved-apps).
- A shell command is refused with "Only the user changes..." although it doesn't change anything. Leave sleight's
  launcher name and settings file names out of the command or inline script, or run it in your own terminal
  ([why](#approvals-and-guards)).
- A long reply is missing its middle, most often after a refusal. Have Claude read the window again.
- Text fields read as hidden after a password field appeared. Do the next part of the task in a new window.
- An app ignores quit or close after Claude used one of its menus. Press Escape in that app.
- A click or shortcut is refused for a window on another desktop. Bring the window here. Glide can sometimes still press
  a button or type plain text there ([details](#glide-in-200)).
- To stop, hold Escape for a moment or click the stop square on the glove. To resume, type `/sleight resume` in Claude
  Code, or say yes on the "Resume sleight?" card in a T3 Code Claude thread. In a T3 Code Codex thread or the Claude
  desktop app, start a new thread.
- sleight refuses everything after you held Escape while another app was in front, and `/sleight resume` says that it isn't
  stopped. In Claude Code, type `/sleight stop`, then `/sleight resume`. Anywhere else, start a new thread.
- A modifier key seems stuck after a Stop. Press and release it once.
- A payment stops, also on an honest checkout. On Glide, click Allow once on the card, or pay by hand. After Allow once the
  click goes through at once if the page hasn't changed, so don't also pay by hand. In Chrome and Helium with turbo, and
  on the ChatGPT engine, pay by hand ([payments](#payments)).
- Glide can't move the pointer over an element. Ask for keys, or for a right-click in a browser or Finder.

New apps need an approval card, and `claude -p` cannot answer it. The [install validation limits](../README.md#install-validation) apply. Glide drives ChatGPT, Codex and Atlas behind the per-app card. The ChatGPT engine path refuses those apps. Terminals stay refused on both engines unless you [turn them on](settings.md#driving-apps-the-engine-refuses), which also lifts the ChatGPT engine's refusal of those three. See [approvals and guards](#approvals-and-guards) before an unattended session.

## Glide in 2.0.0

Glide keeps [eight protections](how-it-works.md#glide).

Our full release bank ran on earlier builds of 2.0 and hasn't been repeated. Those builds couldn't drag a list into a new
order, and row numbers didn't stay with their controls. In that bank (December 2026, three runs per task outside Chrome),
Glide failed more browser tasks than the ChatGPT engine. The engine passed 72 of 72 runs in Firefox and Glide 63 of 71. One
more Glide run couldn't be graded. In Safari it was 69 of 72 against 60 of 72, and in native apps without Word 22 of 27
against 23 of 27. Of Glide's 20 failures in the two browsers, 12 are one step, dragging a list into a new order. In Chrome,
turbo drives the browser instead of Glide (75 of 78, and 78 of 78 in 1.6.8). Safari and the native apps ran on `f62639c05`
with engine 26.1218.42203, Firefox and Chrome on `99df505dc` with engine 26.1218.51550.

On time the two were about level. Over the 51 tasks that both passed at least once in the bank, the median passed runs add
up to 1,266.6 s for Glide and 1,318.6 s for the engine (0.96x), with 337 tool calls against 395. Glide was faster in 30 of
them. We left out two minutes in Safari's checkout, where Glide waited for an answer to its payment card and nobody was there.

These smaller sets used Haiku 5.5 and engine 26.1218.51550. We picked the tasks to measure specific changes.

- On 2026-12-28 both sides passed 9 of 9 tasks picked for speed (one alternating round, `e5ebe5671`). Glide took
  101.4 s in 35 turns against 173.3 s in 65 turns (0.59x). Glide took less time on eight. On MDN in Firefox it took
  15.6 s against 12.2 s.
- On 2026-12-27 both passed 8 of 8 dropdown tasks (`518606d73`, one round). Glide took 238.7 s against 415.3 s
  (0.57x) and took less time on seven.

In Word on 2026-12-28, Glide (`e5ebe5671`) and the engine (`ca7871466`) each passed 6 of 6 in separate runs.
The memo took Glide 114.4 s (80.2 to 128.6) and the engine 156.9 s (111.3 to 234.3). The brief took 94.1 s
(83.2 to 97.8) and 107.7 s (95.2 to 122.4), respectively. These are medians and ranges for three runs each.
On 2026-12-27 (`848735378`) the memo went the other way, 127.5 s against 71.7 s. With three runs per task,
we can't tell which engine usually takes less time in Word.

- Each window has its own row numbers. If Claude reads row 2 in one window and clicks 2 in another, Glide clicks row 2 in the
  second window. It can be a different button. After switching windows, read the new window and use the number shown there.
- A row number stays with its control when rows move. Glide stops when that control is gone, or has become a different kind
  of control with another name. If only the name changed ("Play" now says "Pause"), Glide still clicks it. If an app
  rebuilds a whole list, two entries that look the same can trade numbers, so check the result there.
  A wait that times out inside `app.run` or in the first call with `getApp` can leave changed rows out of the reply.
- `app.run` doesn't hold a click back because its `expect` text is already on the page. A missing or
  ambiguous target and safety refusals still do. Already-visible text is confirmed only by a new address, a new window
  title or a new matching row, and otherwise the plan stops with `expect-unconfirmed`. A title that changes on its own
  (a counter, a clock) also counts, so old text can pass. A row where only a field's value changed isn't new. After a
  first read that was cut off, nothing but a new address or title counts. Turbo plans from `sleight-browser` don't see either, so
  there a cut-off first read is never confirmed. If the text wasn't on a complete first read and two new things match,
  the plan still stops with `expect-ambiguous`.
- A long window tree comes back shortened, with a note. Claude reads the rest with
  `app.getAXState({disableDiffing:true})`. Extra controls can appear separately, and a full read can still exceed what
  your host shows. Claude Code cuts the text of an error at about 10,000 characters, so a refusal with a window can lose
  its middle: read the window again. Glide caps the automatic fallback tree at 12 KB (a recorded MDN tree went from
  31,737 to 11,993 bytes).
- When Glide shortens a long field value, it gives the full length, but Claude can't read the rest through the window
  tree. Glide still shortens long static text without warning.
- Once Glide sees a password or other protected field, it hides the value and selected text of every editable field in
  that window's text reads, the address bar included. It can still type. A new window reads normally. A new tab in the
  same window is covered too, and closing the field doesn't undo it. From the code, a new window hasn't been tried live.
- On another desktop or Space, Glide can sometimes press an element, set a field or send plain keys and text to a
  background window it can verify. Coordinate clicks, drags, scrolling and shortcuts with Command or another modifier
  are refused there, so bring the window to your desktop for those. Full-screen and minimized windows on another desktop
  can be read but take no input. Keys also need that window to have focus inside its app, and Glide stops if the app is
  frontmost on your desktop or it can't verify the window. This path still needs an attended check. It depends on three
  undocumented macOS queries (`CGSMainConnectionID`, `CGSCopySpacesForWindows` and `CGSCopyManagedDisplaySpaces`), and
  if a macOS update changes them, sleight refuses the input.
- After a resize, a click from an old screenshot can miss a button fixed to the right edge, so take a new screenshot.
- In an open menu, a click, scroll or drag by screenshot position still goes to the document behind it. Use an item's
  number. If the menu has closed or changed, Glide stops, and Claude reads the window again.
- On macOS 27, Glide sends a click in a sheet or a popover to that sheet or popover. That part has run only in tests.
- When you click, type or scroll in the app Glide is driving, it pauses and carries on by itself about 0.5 s after
  you stop. It doesn't read the window again before carrying on, and it doesn't ask about a payment again, because each
  action's payment check runs once, when the action starts. Glide aims for the same window when typing resumes, but
  the rest of the text can go to the field where the cursor is now. If you keep working in the app, the call returns
  "Still paused". The next call checks payments and the app's policy again.
- A close with Command-W answers `AX_UNAVAILABLE` although the window closed, about 1 in 12 plain closes (9 of 112 in
  TextEdit, 2026-12-23). The error says when the window has left the screen. Read the app again to see what is open. TextEdit
  can keep a closed window's record for seconds, and sleight can't yet tell it from an open document on another desktop.
- Escape may not dismiss a save sheet. TextEdit's "Do you want to keep this new document?" closed in 0 of 4 trials on
  Glide (4 of 4 on the ChatGPT engine, 2026-12-23). Click Cancel to keep editing.
- "saved" after Cmd+S can be wrong. Glide says it only if the file changed after the key, and never while the document
  still reads as edited. A sync or autosave write after the key still counts, including one for a document that typing
  switched away from, and a file server whose clock runs ahead of this Mac could make an earlier change look later.
  Closing an app's only window read as closed in 16 of 16 live calls (2026-12-23).
- If `cua.getApp` or the first input after `open_file` returns `IDENTITY_CHANGED` with `step=bounds` or
  `step=window-bounds`, have Claude read the window again. A fresh read needs two matching
  window frames, and the first input can take up to two more samples while the window settles. A stable move or resize
  is fine if the window, document and owner still match. Seen in TextEdit and Safari on 2026-12-20.
- With several windows of one app, a read can show the other one. Without a window number from the app, Glide takes the
  window within 8 points of the same frame or with the same title, and the main or front one when several match, so two
  such windows can swap. With none left it reports the window closed, and an app whose window list goes empty for a
  moment would read as closed too. Neither case has run live. Use `select_window`.
- If `open_file` returns without a window handle, check whether the file opened before retrying. Glide waits up to 1.2 s for a window
  that has the file's name but no document address, and up to 2.4 s for a window to appear.
- After a failed `open_file`, "it may be open" can also mean that macOS refused the file. Check whether it is open before
  retrying. Glide's helper doesn't tell a refusal by macOS from a launch it couldn't confirm.
- The first call waits a long time. Run [setup](../INSTALL.md#computer-use) first, which builds Glide's Swift helper. A
  separate [hand host build](how-it-works.md#glide) took 31.115 s on December 21, and a fresh install without ChatGPT
  hasn't been timed.
- The helper is unsigned until a 2.0.x release. Until then, sealed settings only report, and the setting that turns
  terminals on (`ComputerUseAllowForbiddenTargets`) is an ordinary user default that any process running as you can
  write ([settings](settings.md#driving-apps-the-engine-refuses)).
- A call returns `LAUNCH_FAILED` although the app opened. Check what is open before you try again. Glide keeps looking
  for the app macOS just launched until the request's time runs out, and when it gives up it says the delivery is
  unknown. Seen on a cold start of Calculator (2026-12-22) and 4 times with TextEdit at load 17 and more (2026-12-24).
  We don't know what was missing at the first look.
- Glide can't hover over an element. Read Help text and secondary actions, or use right-click or keys
  ([hover limits](#the-pointer-drags-and-hover)).
- A web page's checkbox, switch or radio button can't be set by value. Click it.
- Glide refuses `app.paste`. Use `typeText` or `setValue`. Chrome web pages ignore the `drag` tool's text move, and
  the reply says the move isn't confirmed.
- Glide refuses password managers (Passwords, 1Password, Bitwarden, Dashlane, LastPass, KeePassXC, Enpass and
  Proton Pass) and Keychain Access. It leaves System Settings and macOS permission and password prompts to you (the
  processes SecurityAgent, coreautha, UserNotificationCenter, loginwindow, CoreServicesUIAgent and
  UniversalAccessControl). It refuses Terminal, iTerm2, Ghostty, Warp, WezTerm, kitty, Alacritty, Hyper and Tabby by
  default. Agent hosts and ordinary settings windows use the app's approval card.
- A field named PIN or Password is typed into like any other when the app marks it as plain text. Glide refuses only
  fields the app marks as secure (the secure text field role or subrole), and it never reads a secure field or a masked
  value.
- A click goes to the element without scrolling to it first when Glide can't read a web page's clip frames. Input still
  goes only to the approved app.
- Glide's payment check misses a pay control whose payment words sit only on a checkbox inside it. Read the page before
  such a click. Found by code review, not seen live.
- "nothing changed in this window" can appear although something did. It compares the bound window's tree at the start
  and end of the whole call, so `fill` then Return doesn't get the line when the fill changed the field, and a click that
  opens another window or a menu reads as nothing changed: look for a new window. The repeat line compares the call's
  input calls as written, so the same click written another way isn't a repeat. Neither line has run live.
- An app reacts to a Shift press with no other key. Glide sends one Shift press and release after each text write
  through Accessibility, because without it TextEdit's save can hang (12 of 12 saves with it, 7 of 12 without,
  2026-12-15).
- In a background Firefox, `open` in a new tab types the address after Command+T without checking where Firefox put
  keyboard focus. Check the page afterwards.
- Web reads can be much larger than the ChatGPT engine's (81 KB against 20 KB on the MDN task, cut at the 45,000-character
  result limit, on 2026-12-15). 2.0 leaves out a web text row that repeats the label of the control above it, which took
  the recorded page from 38,041 to 29,427 bytes. Its effect on a live run is unmeasured.
- Claude Code spends one search turn the first time it needs a deferred tool, such as `drag`, `select_window` or
  Chrome's `browser_*` tools after `browser_open` (3 of 3 trials, 2026-10-08).
- Glide needs to see the menu open under the icon it pressed. If it loses track of the menu, check what opened
  before trying again. Glide can't press numbered buttons in a popover. If the popover is still open, click its icon.
- A few specialized routes check more than the eight protections, such as where keyboard focus sits before typing into a
  document after a click ([keys sent to a document container](#glide-keys-sent-to-a-document-container)).

### Pages in Chrome and other Chromium apps

- A read says `sleight: no web page in this read. If you expected one, read again first.` Read again. The page arrives a
  moment late, and Glide waits up to 2 s for it, once per window. It waits again after a full read has seen a page
  there. A window that never has a page pays that wait once. The line comes only when the whole tree was read in an
  ordinary or unknown window (a smaller `depth` included, which never waits), and a default read then also counts as
  cut.
- After a click that opens a page, Glide waits until Chrome says that the page itself is there, for up to 5 s. Pictures may
  still be loading then. What a page fetches after it has loaded can be missing from the reply. Read again.
- A page that forwards you to another by script about 0.3 s or more after it has loaded can be answered with the first page.
  At 0.2 s the reply had the second one. The reply has the title of the page it shows, so read again if it's the wrong one.
- A web app that changes its own address without loading a page gives Chrome no such sign. Glide can answer with the old
  rows (6 of 6 when the new ones came after 0.6 s), and on a long page it can wait the full 5 s. A page with more than 3,000
  elements can still take 5 s as well.
- A heavy page in a browser that has run for days may need a second read, and Chrome's Task Manager may not count as a
  standard window. Both are unmeasured.
- Before Return, Space, a typed line break, or a click or drag at a point, Glide looks for a missing page again, for up to
  2 s of the call's time. If the page still isn't there, the payment card asks, without a price. This is only for web
  browsers. A click at a point in the browser's own toolbar asks too. Its numbered buttons don't.
- A browser window that never has a page, such as Chrome's Task Manager, can ask as well when you press Return there. It
  doesn't when the read shows the focus on one of its own rows or buttons.
- A space inside typed words doesn't ask, although it could press a button that has the focus.
- A website installed as an app (Chrome's "Install page as app") may not show its page at all. It runs in a small
  program that Glide doesn't recognize as Chromium.
- Chrome does some extra work until you quit it. Chromium apps leave their pages out of Accessibility until their role
  is read once, and after Glide reads it they build Accessibility for each page. Glide can't turn that off.
- Only Chrome 159 has been measured (2026-12-24). Helium, Edge, Brave, Arc and Electron apps have the same code in their
  source, and none has been tried.

### Forms, lists and menus with Glide

Measured on 2026-12-25 with the app in the background, in Safari and Chrome 159 where no app is named. Each failure came
at least twice.

- A right-click in TextEdit doesn't open its menu (0 of 8). By point it leaves the word under it selected, so typing next
  replaces that word. Use a shortcut such as Command+S. A right-click on a file in Finder doesn't open its menu while another
  app is in front (0 of 2).
- Rename a file in Finder with `fill` or `setValue` in list view. With another app in front, 79 of 79 files and folders got
  exactly the name asked for, two of them in a folder of 300. With Finder in front it was 3 of 3. If the list moves
  meanwhile, Glide types nothing or ends the edit with Escape, and asks for a new read. A selected file that is scrolled
  out of view is refused until it is visible again. If a person opens another name in Finder at the very moment Glide
  types, some letters can end up in that name. In icon view `fill` refuses.
- A click, Return, `super+a` and the new name one by one don't rename a file while another app is in front (0 of 1). The
  file can keep its old name or become ripe.txt.txt. With Finder in front it worked (1 of 1).
- `setValue` refuses date and time fields. We haven't found a way that works. In Safari, one click and typing
  12312026 gave December 2, 2026 (2 of 2), so check the field afterwards.
- `setValue` leaves a Chrome slider where it was and says so. Use the slider's increment action or drag it.
- Command-click on an entry of a list with several choices is refused in Chrome. It works in Safari.
- `selectText` refuses the ordinary text of a page. A triple click selects the whole paragraph.
- Chrome ignores a click on a page's own question (`confirm()`, `prompt()`) in the first half second after it appears. If
  nothing changed, click again (3 of 6 at once, 6 of 6 after 700 ms, 2026-12-25).
- If such a question is about a payment, its buttons, Return and Space get the payment card first. sleight knows only the
  English words for Cancel, so Cancel in another language can ask too.
- In Chrome, a click on an entry that is scrolled out of view inside a list, a menu or a frame misses it, and can press the
  control that shows in its place. Scroll the list, menu or frame first, then read and click.
- If a page has two lists without a name and swaps them while `choose` runs, the option can be picked in the other list.
  Check what was picked.

### Scrolling and dragging with Glide

- A scroll says "sent" although nothing moved. Read the window to see where it is.
- A second scroll by element from the same read can move a list instead of the page, because the first may have moved
  the list under the chosen spot. Read between scrolls.
- Dragging a slider works in the background (2 of 2 each in Safari and Chrome 159, 2026-12-25). So does dragging a box that
  follows the pointer (2 of 2 each), unless the page looks at the mouse button. The page sees the moves with no
  button pressed, so boxes and cards that look at it stay where they are. The ChatGPT engine's drag has the same limit
  (0 of 1 in Chrome). We haven't measured these slider and box drags in Firefox since the last change.
- In a background TextEdit window, `app.drag` selects text (2 of 2, 2026-12-25). It didn't move the scroll bar (0 of 2) and
  selected text there instead, probably because macOS hides the bar while nobody scrolls. In Finder it doesn't move a file
  onto a folder (0 of 2), although the reply says "sent".
- To reorder a web list, Claude uses `app.drag(from,to,{reorder:true})` or sets `reorder:true` in the `drag` tool. Both
  element centers or screenshot points must hit the same web page area. Check the order afterward. On 2026-12-27 (macOS
  27.3), Firefox put 5 of 5 items in the right place and Safari 4 of 5. In 3 of 3 Safari runs, the first drag in a new
  window stopped one row short because the page moved 54 points at the press. A second drag was right.
- Reordering a list doesn't work with Glide in Chrome and other Chromium browsers. A plain drag there says "sent" and moves
  nothing (0 of 2 on 2026-12-25). The repair we tried brought Chrome to the front on every drop (23 of 23), so it's off.
  Use the page's own buttons for moving a row if it has them.
- If something interrupts a reorder, Glide lets go at the starting point. Check the list then. If the page scrolled or an
  overlay appeared, something else can be there. A list that reorders while you drag can keep the change, and a row can
  take the release as a drop or a click.
- Scrolling was measured on 2026-12-24 in Chrome 159 (2 of 2), Safari (4 of 4) and TextEdit (3 of 3). No Electron app,
  sideways scroll or scroll at a point in Firefox has been tried.

### Firefox's enhanced accessibility

- A background Firefox keeps enhanced accessibility on for the whole task. Without it, it lists only its title bar, and
  the page collapses again within 0.3 s of turning it off (2026-12-11).
- Firefox keeps the setting on after sleight is done if the Glide helper crashed while holding it. Quit Firefox. A new
  helper keeps the undo record but can't restore the setting from it.
- With two Firefox windows bound at once, an action in the second can fail with `STALE_ELEMENT` after the first is
  released, which turns the setting off for the whole app. Have Claude read the window again. Found by review
  (2026-12-14), and no live run has had two bound Firefox windows.

## More Glide limits

### Stop and Resume

- After a held Escape outside Claude Code, Glide refuses all input for the rest of the session, and sleight doesn't know
  why. A new message, the end of the turn and 5.5 idle minutes didn't lift it (cloud Mac, 2026-12-26). `/sleight stop`,
  then `/sleight resume` did, and so did Escape in Claude Code itself.
- Stop's mod attribution reads `claudecode/toolUseId` `toolu_plugin_` ids, measured under `claude -p` on Claude Code 2.1.309 (2026-11-01). Glide Stop lasts the session in the Claude desktop app and on hosts without the mod. In Claude Code, `/sleight resume` or your second message after a Stop clears it once the stopped call has let go of its keys and buttons. `/sleight <text>` does not. The desktop app is unmeasured.
- In a T3 Code Claude thread, only a yes on the "Resume sleight?" card ends a Stop. It comes up the next time Claude
  calls sleight. No message or `/sleight resume` ends it. After a no, or 5 minutes without an answer, sleight stays
  stopped and asks again in Claude's next turn, not after a message you add to the running one. The card needs sleight's
  mod, and T3 can show it only while a turn runs. It passed live on 2026-12-24, from an iPhone and left unanswered.
  - A Claude Code `Elicitation` hook in your settings could answer the card. sleight can't tell a hook's answer from yours.
  - After a yes, a waiting read, window pick or file open goes on. A call that clicks or types is told to read again
    first, because the card can wait 5 minutes and the window may have changed.
  - If sleight's server is replaced during a thread, the next call asks once, because a Stop from the glove may have been
    lost with the old server.
  - T3 closes an idle thread's Claude process after 2 minutes and starts another for your next message. The new
    process finds the Stop in the thread's folder and asks too. If the Stop couldn't be saved, the reply to `/sleight stop`
    says that it ends when T3 closes the thread. After the glove or the corner Stop only the server's log says so.
    After 30 unused days the Stop is cleared with the folder.
    - If two processes of one thread overlap, a Stop in one also stops the other at its next call. An action that is
      already running there finishes.
    - If such a thread can't show the card, sleight refuses every call there. Start a new thread.
  - The write guard refuses plain removals of a Stop's file. Some indirect ones, such as `echo <path> | xargs rm`, get
    through, and an agent that used one would lift the Stop for a process started later.
  - A stopped sleight refuses a replay you start, because T3 can't show the card for one. Ask Claude to use an app and
    answer the card first.
  - If sleight can't confirm that the stopped engine ended and let go of its windows, a yes doesn't lift the Stop. When
    only Glide's key release went unconfirmed, the card says so and your yes counts.
  - After an Escape that couldn't confirm its release, later Stop reports repeat the warning until you answer yes.
- A Codex thread has no Resume card, since T3 can answer its forms by itself with full access. Start a new thread there.
  Escape on Windows, and sessions split across both engines, also need a new thread.
- An older message can clear a Stop. The second of a pair clears it when you sent both before the Stop and both reach
  sleight after it (typed messages and phone ones). Claude Code can hold a typed message back (0.4 to 16.5 s in `!`
  shell mode, during `/compact` and for a queued slash command, on 2.1.357) and doesn't say when a phone message was
  sent. With one older message, sleight kept the Stop in every order tested. A `/sleight resume` that arrives late
  clears whatever Stop holds then. If you queued messages, check that sleight is still stopped.
- A Stop pressed after a turn ends can stop your next request too. Send it again.
- The corner Stop button doesn't appear if macOS reports a hidden menu item as visible. That could happen behind the
  camera notch, in menu bar overflow and on a full-screen Space with an auto-hidden menu bar. Use Escape there. These
  cases haven't been checked, including with focus on an external display. During an action the menu bar item's position
  is checked every 0.1 s, so for that long after the menu bar hides there may be neither button. With `SLEIGHT_TRACE`
  set, the menu bar host writes where it thinks its glove and Stop are (`stop-report`). "Square" means AppKit puts the
  item on the bar, and "Corner" means the panel was ordered in, with nothing checking that it can be seen.
- If the glove is hidden in the menu bar, look below the menu bar at the upper right of the primary display for Stop.
  You can also press Escape, or right-click the glove and choose Stop sleight.
- Outside Claude Code, a very short tap on Escape can be missed without permission to listen for keyboard events. Hold it
  a moment or use the Stop button. Glide doesn't ask for Input Monitoring. It checks whether Escape is held, so a tap that
  starts and ends between two checks is missed when the keyboard doesn't report the event or reports it too late.
- A Stop from the glove or the corner button doesn't warn when nothing confirms that it let go of its keys, and an Escape
  can miss the warning if its turn ends first. `/sleight stop` and most Escapes warn. If a key seems stuck, press and
  release it once.
- A Stop warns about an unconfirmed release although nothing was held, when a read longer than about 0.45 s is running:
  the Stop ends the helper before it can answer (seen with a scripted 1.5 s read). `/sleight resume` or two messages
  resume sleight, and in T3 Code the card does.
- How long a physical Stop takes is unmeasured. Tests time the handling of the event and the cancel of the driver
  separately, not a mouse-down through the last keystroke. The 500 ms bound needs checking during long typing with both
  the menu bar button and Escape.

### Sharing apps between sessions

- A second session is refused with the holder's name. Wait, or end the other session. Glide keeps a window while a call
  uses it, and no other session can take it for up to 30 s after the last read and at least 10 s after the last input.
  If the other session has finished by then, your session gets the window back, and Claude can type there without having
  read what changed, so have it read first. Tested offline (`tests/leasecheck.test.mjs`, `tests/call-lease.test.mjs`),
  not live.
- `select_window`, `open_file` and text drags are refused while another session uses any window of that app. A selection
  or an open can raise a window and move the other session's keys. A drag stays in its own window, so for drags this is
  stricter than it needs to be.
- A `menu_bar` or notification call that worked keeps every app reserved for up to 30 s, so its menu can take the next step.
- "another session is updating sleight's leases at this moment": try again. A second session waits about 20 ms for the
  lease files. How often this happens under load is unmeasured.
- Another session can take a window if the Mac falls asleep after an input went to the helper and before it was sent.
  The first session cancels within 20 ms of waking, and some input may be out by then.
- A typing call that ran into its 30 s limit was followed by "Input lease: ownership lost or expired" on the next
  `open_file` and a refusal after it (seen once, 2026-12-23). The missing renewal that gives this message offline is
  fixed, and we haven't confirmed it was the live cause.
- Running Glide and the ChatGPT engine in one session isn't part of 2.0. If it were on, `/sleight resume` could say resumed
  while the other engine was still stopped, and Stop needs work: if the engine that answers for both never replies, the
  other's warning is lost, a reply without a readable Stop report counts as clean or crashes the router, and when both
  fail their texts run together.

### Keys, typing and reading

- Glide's semantic field input (`setValue` and `selectText`) ignores AXDescription -25200 (an unavailable accessibility description) only when the same batch reports AXTextArea (a multiline text area). A custom or web textarea can receive input when the unavailable slot contains its password label and the other checks don't identify secure input. Keyboard input keeps its existing multiline label tolerance.
- TextEdit key failures remain unexplained: three retained edit rounds contain 4 active-interval and 1 target-budget refusal. Live key delivery after the AXDescription fix on macOS 27.2.1 remains unverified.
- A reused PID (process ID) keeps a dead holder's input lease until it expires, up to 30 s.
- `typeText` can post a space or Return to a focused button. It doesn't require a text role.
- After a shortcut, Glide waits up to a second for a busy app before typing. If it says the app didn't answer
  and nothing was typed, check which field has focus and retry just the text.
- Before Glide types, clicks, drags or picks a menu item, it makes the bound window the app's active one, once for
  each call. That window comes forward over the app's other windows. If the last input through the same handle opened a
  window (`super+n`, a link), keys go to that new window until Claude clicks in the old one, also after a read of the
  old one. The reply says so. `open()` through the old handle types its address into the new window too. A window that
  someone else's slow document opened in that gap gets them too. Before Return, Enter, Space or text goes there, the
  payment and password rules check that window. A page that changes later, while Glide waits for you to stop using the
  app, isn't checked again before the key. If the app switches windows on its own during a long `typeText`, the rest
  of the text goes to the new one. On the ChatGPT engine a handle stands for the whole app, so keys go to whichever
  window is active. Click in the right window first.
- To choose a menu item in an app that isn't in front, Glide opens its menu for a moment, because apps decide only then
  which items work. The menu was on screen for 15 to 21 ms, and 72 ms with a submenu. The click takes about 0.25 s longer
  than before (TextEdit, 2026-12-25).
- A closed menu can show an old title, such as "Wrap to Page" where the app would now say "Wrap to Window". Clicking that
  row runs what the item does now, and the reply shows what changed. The next read has the title from the moment the menu
  opened, so after an item that switches back and forth it is old again.
- TextEdit and some other apps build a menu such as Window anew when it opens. If two of its rows have the same title, or it
  has more than 256 rows, clicking one of them by its number does nothing.
- In a background Safari page whose own script holds a key for 2.5 s, `super+a` selects nothing and the next `typeText`
  is added to the old text. At 1.5 s it still worked. `setValue` replaces a whole field without the shortcut. `super+z`
  worked at 80 ms and did nothing at 200 ms, so read the field after an undo (2026-12-25).
- A modifier such as Command stays down after a narrow race: the helper finishes pressing it just before the deadline,
  and exits before releasing it. Press and release it. The fix is planned for after 2.0.
- Glide misses your scroll of the field being typed into, or of a scroll area around it, for about one typed character
  pair or until its delayed Accessibility text update arrives, when it has no listen permission. The permission behind
  the silent listen check is unverified, physical input at the event tap is unmeasured, and a witness that tripped stays
  down until the helper restarts.
- `setValue` with text returns `ACTION_UNSUPPORTED` on a combo box or anything that isn't a plain text, text area or
  search field, even when a read marks it settable. Click it, type and pick instead. It refuses secure roles on the
  field and every ancestor, not by name, and a value that reads back masked and different gives `ACTION_UNCONFIRMED`
  (delivery unknown).
- Glide's pause when you use the app has headless coverage only. Its callback lag, input release under load, the pause
  indicator and the per-character read cost are unmeasured.
- A window raised by a selection isn't lowered again when the selection is refused.
- Quit, Log Out and Shut Down are not classified as consequential menu labels.
- `choose` opens a web page's select and clicks the option. A payment option gets the payment card first, with your
  message's exemption. The clicks ran live in Chrome and Safari (2026-12-25). The card for an option has run only in tests.
- In Safari, use `choose` or click the numbered row to open a list. If a click by coordinates opens the list, the next
  read can still stall. We haven't tested that path live. With the menu open, Claude can get only part of the page behind
  it (5 of 12 openings, 2026-12-27). The menu itself was complete each time.
- Firefox can hide all the options in a closed list. If two options have the same name, Firefox picks the first one.
  On a page without a purchase button or link, sleight may miss an option that places an order. Typing another option's
  name can briefly select it. Choose by hand if the list can place an order.
- Glide refuses a select's option named like a clipboard command, such as Copy or Paste, and closes the menu.
- With a select's menu open, Down and Return pick an option that the payment rule hasn't judged.
- A call that ends between opening a select and clicking its option leaves the menu on the screen (4 of 4 timeouts in
  Chrome and Safari, 2026-12-25). The next `choose` on that select uses the open menu. In Firefox it can fail to find the
  option of a select that is already open, by reading. We haven't tried Stop at that point.
- Coordinate clicks, scrolls, right-clicks or drags return `AX_UNAVAILABLE` in a hung app, `ACTION_UNSUPPORTED` when the
  target can't be read as a plain control, or `STALE_ELEMENT` when its process changed. Use another element or keys.
  The hit test runs for 100 ms, and nonsecure hits need readable roles and window or app ancestry within 66 nodes.
- A click or drag by coordinates returns `CAPTURE_SCALE_INVALID` on a window over 6,272 pt on the long edge, or a thin wide
  window such as 5,000 by 3 pt. Use element numbers there. Screenshots are JPEG at one pixel per point, shrunk to fit
  1,568 px and 1.15 MP, and nobody has measured how well small text reads at that scale.
- A coordinate diagnostic identifies a process by PID and bundle id, not the window or text that covered the point. No
  overlay exception has been qualified, and the cause of a recorded Word refusal is unknown.
- Glide shows a hidden app again only after its own Cmd+H hid it, and only if you pressed and clicked nothing from one
  second before that key on. Glide leaves alone an app you hid, or one hidden by another key or a click on a Hide menu
  item, until you show it. Each case ran live once (2026-12-27). We don't know what the ChatGPT engine does with a hidden app.
- A malformed or duplicate `Screenshot frame:` marker, even in document text, drops the screenshot's coordinate
  association. Pixel size remains.
- A structured text block can be left out or fail the read with `DRIVER_PROTOCOL`, even after input was delivered. It
  follows the unchanged tree only for added style, table, cursor or selection information, capped at 4,000 UTF-16 units,
  with secure values redacted. Headings can repeat about 4 KB, also on unchanged reads.
- A `setValue` result reads `sent-unverified` when the target disappears or the readback is over 1 MiB. Read the window
  again. Text reads are capped at 1 MiB of UTF-8. The helper's internal paste needs a readable, nonsecure focused field with a selection
  range. HTML, Markdown and rich private paste are unsupported.
- `ACTION_UNCONFIRMED` after a press that may have acted is never retried: read before you retry. Read first also after
  a menu bar press followed by an unverified-Space refusal. If both frontmost reads fail, restoring focus checks the
  target PID without its kernel start, and a focus change with no physical input (Mission Control) can be pulled back.
- A failed shortcut with no key sent reports `PERSON_TOOK_OVER` or `KEY_FOCUS_UNAVAILABLE`, both meaning not sent.
- The cursor hand can disappear while input continues. Feed records can drop under load. A reply without a final record
  is marked incomplete, and closed channels aren't reopened. Enabling the cursor needs a helper restart.
- Local tools fall back to JXA only when preparation is unavailable, never after a refusal or uncertain input. A hard
  timeout restarts the helper and expires bindings, and a cooperative one can turn a completed result into an unknown
  delivery. Read again before retrying. A failed cleanup prevents another Escape in that episode.

### Apps and windows

- Glide can launch a closed app, and may ask for approval before it finds out that the app has no window.
- Menu activation can time out in a background app. In 3 of 3 TextEdit table trials (2026-11-14) native sends took 489
  to 634 ms under a 200 ms limit. The limits are now 1,200 ms, 600 ms for cleanup and 1,800 ms for belief, which need
  live validation. Neither a cleared timeout nor a failed cleanup stops that app's input, and an app left believing it
  is active, or with a menu open, can take the next request's input: check the app and close the menu. Full-screen or
  unknown metadata refuses with `MENU_BELIEF_UNAVAILABLE`, frontmost apps skip this step, visible menu effects are
  unmeasured and a watchdog exit can prevent deactivation. See [menu
  belief](design/mac-driver.md#background-input-belief). After a failed keyboard activation the app isn't
  deactivated until the next helper, and a missing menu bar after deactivation counts as recovered even if a transient
  failure left a menu open. Neither has been run live.
- Menu rows carry over between reads with no age limit after a disclosure, rechecked against the last read, your input,
  the process start and the window root. The Find submenu has 7 opaque child entries, and selecting them or using the
  Table sheet is unverified live. Enabled destructive and payment menu rows are untested on this path.
- A selected-window notice can point to the wrong window when two share a title and URL. It includes the full title,
  with no length bound, and a failed native selection can leave the old header until the next acquisition.
- `open_file` raises an existing document after checking at most 64 windows. A fallback background open can leave another
  window visible, and without a matching document URL it reports an unconfirmed open with no window handle. Case and
  Unicode normalization of document paths have no dedicated test. Live focus, Space preservation, relaunch recovery and the
  two-window TextEdit tasks are unverified.
- Read the intended window again before using numbers after an unknown handle, a capped result or another window's
  delayed read, because none of these refresh Claude's numbers.
- After input, Glide checks each reply for new dialogs. It can miss a window that appears after the first read or
  was already open. Read the app again.
- Word came to the front 119 ms after clicking Replace All by number and 124 ms by position (2026-12-28).
  It stayed there through both 2 s checks. Glide can report the message one reply later if opening takes over 0.6 s.
  Before the fix, Word crashed in 3 of 46 runs. If the click is unconfirmed, check Word before clicking again.
  Earlier builds passed 4 of 6 and 8 of 12 that night (Claude missed the message in the other runs), then Glide
  passed 12 of 12 with the new check (six at 0.4 s and six at 0.6 s).
- On macOS 26, a sheet the app omits from its window list appears only in its parent's tree, without a separate notice.
- The line that says a window is gone can keep a read that would have been skipped, and live skip frequency is unmeasured.
- `SLEIGHT_RUNTIME` is read when the server starts. Start a new session to switch engines
  ([settings](settings.md#runtime)). Whether the shell route (Grok Bot) follows the 2.0 choice is
  unverified live.
- 2.0 supports only the bundled `runtime-groups.json`, which picks Glide for all five groups. Set `SLEIGHT_RUNTIME=engine`
  for the ChatGPT engine. A custom table that splits groups between engines is unsupported, and with Accessibility or
  Screen Recording missing, setup on a split table exits 2 after building the Glide helper and skipping the engine setup.
- The doctor never builds Glide's helper. If the helper and the Xcode command-line tools are missing, sleight uses the
  ChatGPT engine when it has one, and your host may hide the notice in the first tool reply. Run `sleight --doctor` for
  the engine and the next step. A Terminal permission grant covers other scripts that Terminal launches. The pin covers
  the helper's source and protocol, not the compiler flags, and doesn't authenticate the binary.
- A locked screen whose session omits `CGSSessionScreenIsLocked` could read as unlocked (two samples 100 ms apart). There
  have been 0 live locked trials.
- Discord, Slack and VS Code may show an almost empty tree. sleight turns on app-level accessibility
  (`AXManualAccessibility` or `AXEnhancedUserInterface`), which can race another session and stays on until the app exits.
  It has 0 live trials on those apps. Voice Control and Full Keyboard Access aren't detected as other users of the setting,
  and a third party that turns it on in between is indistinguishable. Store failure or an unreadable process start disables
  activation and keeps plain reads.
- Each MCP server has its own helper and worker. 4 sessions ran 30 rounds offline in one Node process. We haven't proved
  several servers at once, cross-process lease locking or parallel Excel sessions. Shutdown waits 5 s before signaling
  children, and a failed lease close isn't retried.

- An app owned by another user is refused.

### Glide keys sent to a document container

Keys sent after a click in a document container go where the app put the caret, whichever descendant that is. Read the
document afterwards. Not checked live.

### Internals that can cost a read

- Glide reuses its helper between turns. After a crash or restart, state tied to the old helper is cleared, so read again.
- A read part checks the session at its edges and every 64 checks or 250 ms. A lock without a notification, or leaving the
  console, ends the read within 64 AX calls (52 on a recorded Calculator tree).
- Keyboard target samples cover the focused responder chain and AXSheets. A dialog outside both, including one exposed only
  as a direct child of the window, is not seen.
- The replay tool can hide a dialog warning that Glide won't repeat, so check the app's windows before continuing.
- Between two quiet actions in one call, a sheet, dialog or popover can open without another read. The first read is what
  policy sees. A shortcut a background app silently ignores is not retried through the menu.
- Four wrong API calls before the first good Glide call deliver the reference early, and the adapted skill is then missing
  from the first good result.
- Glide teaches `drag` for a Finder move and read plus typing for a TextEdit calculation. Neither has run live on Glide.
- The read receipt counts the tree walker's element calls only. Live calls per row are unmeasured.

## Approvals and guards

### Cards and yes or no

- `claude -p` can't answer approval prompts. List the apps in your [preapproval file](settings.md#preapproved-apps) first.
- A call waits for the Mac card and the phone says nothing, in a T3 Code Codex thread (T3 can't fill in the form) or over
  Remote Control (nobody has seen it show one there). Go to the Mac.
- A call waits up to 5 minutes when your host closes the approval form without an answer and nobody is at the Mac.
- A form declined within 1 s is taken as the host's own answer, so the card on the Mac still waits for yours. Picking
  "Don't allow" inside the form counts at once. With the ChatGPT engine or `SLEIGHT_APPROVAL_PROMPT=client`,
  an automatic decline can count as your no.
- With `SLEIGHT_APPROVAL_PROMPT=client`, Claude hears "declined" if you close Glide's form without an answer. sleight keeps
  no refusal then. The next call asks again.
- With `SLEIGHT_APPROVAL_PROMPT=client` or `dialog`, waiting uses up the call's time, and the message says the approval was
  withdrawn. Answer sooner or use the default.
- T3 Code's form passed live on 2026-12-24 on 2.0, at the Mac and from an iPhone, including a card left unanswered for
  5 minutes. Safari's Always allow and `allow add` have run only in tests, and no Touch ID sheet has been seen on 2.0.
- Glide skips [change review](settings.md#review-changes). To get backups and Undo, use the ChatGPT engine.
  In Claude Code's terminal, one-time confirmations and Undo appear as forms. If a review form closes without
  an answer within 1 s, sleight tries its Mac card. Away from the Mac, a yes on a remote form for a one-time engine request
  can have no effect. Try that step at the Mac.
- In the Claude desktop app, T3 Code and Codex, change review starts on the Mac card. It shows up to 16 KiB
  of the preview and offers Undo only. Declining or leaving it unanswered keeps the change pending.
  We haven't tested this card live.
- A no lasts until your next message. T3 Code, the Agent SDK and hosts without a prompt hook don't tell sleight when you
  write, so there it ends with the turn.
- A typed `allow <app>` doesn't count, and an away user is told to approve on the card, if the mod loaded but the relay
  never got its first message of the session. Use the card. Without that message sleight also clears its clipboard turn
  state at every plain turn end, as it does in Cursor. After a relay restart mid-session, a stale turn end leaves that state
  set until the next turn binds.
- A typed `allow <app>` covers only low-risk cards. Medium and high-risk cards need the Mac. On the ChatGPT engine that
  includes Terminal, iTerm2 and OpenAI's apps. Typed grants and the up-front ask work only in the session scope
  (`SLEIGHT_APPROVAL_SCOPE=once` and `document` ask at the Mac). The up-front ask picks apps by the words of your prompt
  and missed 12 phrasings in a review, such as "email Sam" and "turn this into slides". Whether `@file` content or a
  transcript-link click is added to the typed first line, and whether the engine can drive apps while the Mac is locked,
  haven't been checked.
- On a Mac whose HID-state counter is stuck, sleight goes by the older of the device clock and the session's event age.
  If sleight sends input and another program posts input within the window a check uses, sleight can mistake
  the two for a person at the Mac. For approvals, both inputs can be up to 120 seconds old.
- With `SLEIGHT_APPROVAL_SCOPE=once`, sleight asks for every operation, even reads through an existing handle. Native steps
  ask at inspection and at dispatch (4 asks for 2 steps in an offline run). Pickers refuse rows that weren't in the last
  delivered tree and may run out of 64 retained tokens. Only `document_scope` follows the engine's host selection. Restart
  after changing the scope. Consent close times out at 5 s, and the first panel has 175 s.
- With `SLEIGHT_APPROVAL_SCOPE=document`, a yes to a document lasts after `permissions revoke`, until sleight's server for
  the session ends. End the session.

### Shell and file guards

The guards read command text. They catch mistakes and plain edits, and a script written to evade them can get through.

- An ordinary command is refused. Common cases: an inline Python or Node program, a `console.log`, a `printf --exec`, a
  comment holding `>!|` or `>|&`, a heredoc or `perl -ne` that mentions the launcher or a protected file, `eval "$(dircolors
  -b ...)"`, `$((...))` with quotes, an `eval` with variables or backticks, any `osascript` or `launchctl
  submit/load/bootstrap/kickstart`, and `sleight_` or `SLEIGHT_` text near a startup-file write. A script that writes
  to the protected path is refused even behind a command that would fail first. Reword it, keep the launcher's name and
  settings file names out, or run it yourself. A plain listing such as `sleight-mcp runs list > index.txt` is allowed, while
  redirected reads for `allow`, `routine` and `watch` are refused. An inline interpreter can also refuse over input it never
  uses, or over a data file it reads (`perl -ne 'print if /usage/' README.md`). Writing a long text with the editor instead of
  a heredoc avoids most of these.
- The guard misses some writes. These include ones through `bzip2`, `xz`, `sponge`, `patch`, `find -fprint` or
  `git checkout` inside the installed copy, through `python`, `node`, `osascript`, `awk` or `plistlib` programs that
  build the path, through wildcards, braces, loop variables, function arguments, `xargs`, `read` or aliases, encoded
  payloads (`base64 | sh`), ssh, scripts on disk, `ex`, `claude mcp add -e`, files the list leaves out
  (`~/.zshrc.local`, dotfile repos, LaunchAgents), and per-host preferences (`ByHost/.GlobalPreferences.*`). A second
  link to a symlinked settings folder isn't recognized, and Windows shell destinations aren't resolved.
  `echo menu | xargs sleight`, `S=sleight; $S menu on`, `$(echo sleight) menu on` and `printf` text piped to `sh` also
  pass, and so do hard launcher arguments after a shell script operand, relative `launch.mjs` spellings, `sleight`
  followed by a settings word in a script's arguments, literal `source` and init-tool `eval` forms, `python3 -m` entry
  points, `deno eval`, the `tclsh` here-string form, and a staged script built with one-argument `printf`, `echo -e`,
  `mv`, `cp`, `sed -i` or `cat file | sh`, or in a startup file named through a variable or `$(...)`, with `+=`, or
  across two commands. A module planted in the working folder (`csv.py`) runs under any Python command there. The
  launcher's own check that a person started it is the remaining layer, and it covers only commands that go through the
  launcher.
- `turbo.json` and `hand.json` are open behind a folder the guard can't name (`D=$(cd linkdir && pwd); echo x >
  "$D/turbo.json"`), since `turbo.json` is Turborepo's file name too. A settings file name written there refuses otherwise,
  and so does a move or copy of a folder that holds one.
- A write is refused as `unresolved path` through a dangling link, or when a path can't be checked within 750 ms (a slow
  network or iCloud mount, or `touch f0 ... f2999` ahead of it). Run it again after the slow step, or split the command.
  Past a 2.5 s decision deadline, or after a permission error such as a folder macOS guards, every later write in that
  command is refused. Missing or relative `HOME` or `CLAUDE_CONFIG_DIR` values refuse writes that need them.
- A command can still open an app and take focus by storing `open` in an exported variable, using a default such as
  `${o:-x}`, or passing it through `sh -c`, `env`, `command` or `nohup`.
- The guard covers Bash, PowerShell and Monitor, not MCP terminal tools such as `run_in_terminal`. Once any loop uses
  sleight, it fences launchers for every caller in that mod registration. Codex, Cursor and Grok have no such hook.
  Claude Code's write guard also covers sealed settings, routines, watches and bundled engine caches.
- A headless browser launch is refused unless Chromium gets `--user-data-dir <path>` or Firefox gets `--no-remote --profile
  <path>`, with a new empty directory. Default profile folders, unresolved paths and `-P` profile names are refused.
- Trace files (`SLEIGHT_TRACE`) are readable only by you (0600, in a 0700 folder). `SLEIGHT_TRACE_CODE=1` adds Claude's
  code with strings and comments masked. Read a trace before you share it. Tracing turns off with one stderr line when
  its folder is a symlink, isn't yours, or is a custom folder that isn't 0700.
- Claude Code refuses literal `replay` and `record` launcher commands. Use the replay tool in the current session.
- Copies that link to protected files (`cp -l`, `-s`, `pax -rw -l`, rsync `-H`, `-L`, `--copy-links`, `--link-dest`) are
  checked. `cpio -pdl` checks only visible source paths. Preapproval and permission readers refuse hard-linked files.
- If Claude Code can't report the session's working folder, the guard applies its Windows rules on a Mac too, so a command
  whose text mentions sleight or AppData can be refused. Claude Code always reported a folder in tests.
- Claude Code's own settings remain editable. Setting `disableAllHooks` to `true` in `~/.claude/settings.json` also disables
  sleight's guards.
- The hook that keeps `SLEIGHT_OUTCOMES` and `SLEIGHT_ACTION_LOG` your choice matches text, so a script Claude writes and
  runs, a symlinked config file, a name built at run time, a config file it doesn't list or another MCP server's shell tool
  get past it. It sees only Claude Code's Write, Edit, MultiEdit, NotebookEdit and Bash.
- The launcher's low-stakes settings commands (`hand`, `cursor`, `turbo off`, `permissions block` and the other ones that
  only narrow what sleight does) check only that a person started them from a terminal app. A terminal an agent opens through
  `open`, AppleScript or a `.command` file looks the same, and computer use typing into it passes. High-stakes changes refuse a
  session under 10 s old and need Touch ID or the password. A script an agent starts in a terminal it opened can write the
  settings files directly. No real Touch ID or password sheet has been shown from sleight's helper.
- The optional PATH command is in a user-writable folder, so a process with your shell can rewrite or shadow it.
  `--doctor` reports a changed hash, and changes that widen access still need Touch ID or your password.
- The engine launch command comes from the host's bundled-plugin configuration. sleight doesn't bind it to a signed path.

### What a yes, a no and a revoke cover

- sleight's card on the Mac says the yes lasts "until this session ends". In a T3 Code Claude thread it lasts for the thread.
- `allow remove` and `permissions revoke` take a bundle ID or an exact saved entry. For debugger access,
  use `permissions revoke` with the bundle ID.
- `allow list` and `permissions` don't show a T3 thread's approvals.
- If two cards about one app are open and you decline one, an Allow on the other still counts for what that card asks.
- If turbo works in several apps in one turn and you decline or remove one, turbo stops in all of them until your next message.
  By reading, not run with two apps.
- An older Always list can hold an app by its name. If you remove such a row from the menu, every app asks once more. The
  menu has no list of installed apps to match the name with.
- If you type `allow <app>` in a session's first second or so and another window takes any app off the list before sleight has
  read your installed apps, your line is dropped. That app asks once more.
- A yes that is still being saved in a T3 thread can survive if you take the app off the list with a text editor. Use
  `sleight allow remove <bundle ID>`.
- Turbo's running call doesn't notice when you block the app it works in. It goes on to its end, and an Allow on turbo's
  debugger card still counts for it. The next call is refused.
- If you block an app while the ChatGPT engine's card for it is open and then press Allow, one action goes out. The next is refused.
- If you remove an app in a terminal between your yes and the moment Glide opens a file, drags or uses the menu bar there, that
  one action still happens. A removal from the menu is heard at once.
- If macOS can't find the app of a menu bar item, your yes counts for that name, and lasts for the session.
- After a warning about removal, check `sleight allow list` for other spellings of the app.
- If a Don't allow can't be written to a thread's file, the old yes counts again after that thread's Claude session restarts.
  The reply to that call tells Claude, with the command to run.
- For an app that lives only in the menu bar, Glide checks that the same app is still running without a window.
  If a window appears before the press, ask again so Glide can check that window.
- Glide can refuse a menu bar app that keeps an ordinary window open but hidden, such as a settings window.
- If a menu choice quits the app or removes its icon, Glide may report the result as unconfirmed even when the choice worked.
- On macOS 26, we still need to verify that Glide can read a menu bar menu and choose items in it and in a submenu.
- On macOS 27, Glide can miss a menu with a custom control in the middle and leave it open.
- On macOS 27, `menu_bar apps` can miss icons that macOS hosts for other apps even when Glide can open them by app name.
- An offline check of every host, person, app and way of asking against the approval code lists 8 kinds of result that 2.0
  leaves as they are, each with its reason (`tests/fixtures/approvalcheck-known.json`). Three of its nine hosts include
  behavior nobody has seen run.
- In Codex, an Allow lasts while Codex keeps sleight's server running, which can span more than one thread. We haven't
  checked how Codex shares a server across threads.

### Saved and always-allowed apps

- A grant for an app with no recorded signing team records the team on its first verified use, with no card, and that result
  says so once. A different app signed by another team and installed under the same ID before then records its own team, and
  the real app then asks. `sleight allow list` names the team. Only apps in /Applications, /System/Applications and
  ~/Applications record one this way, and an ID starting `com.apple.` records only Apple's platform signer. Enforcing builds
  skip this, and their teamless grants ask until an Always click records the team the helper measured.
- A saved or typed grant skips the card only for an app in the standard app folders or ~/Applications with a valid
  Apple, App Store or Developer ID signature matching the recorded team. Other bundles get a path card with session
  approval only, an unsigned app gets a session card and can't reuse a grant, and a bundle ID with `_` gets its team
  only from your click on Always allow. IDs with other characters outside `[A-Za-z0-9.-]` ask every session.
- Signature checks can be fooled by a write through shared memory that leaves file timestamps alone, and validation
  isn't atomic with later code loading. A check that expires (a stamp walk of 6 s, a nested signature check of 20 s,
  within a shared 2 s margin before the 30 s budget) doesn't give an identity for a saved grant, so you're asked. A
  check still running after 30 s marks the helper unhealthy and it restarts.
- Very large apps are rechecked in full on each call: bundles over 250,000 entries, and bundles on HFS+, FAT, exFAT, NFS or
  SMB (Xcode, 166,836 entries, 2.6 to 3.7 s a walk). Alternating two large apps walks each again.
- A launch can start an executable swapped during NSWorkspace's open before the running check refuses input. A refusal
  says why when a launch returns no window or times out. A launched app that takes focus is reported.
- The preapproval loader proves file ownership, not who wrote it. The mod refuses Claude's file edits and common shell
  writes to it (unit-tested, 2026-10-12), but any other process running as you can write it, and a path built at run time
  gets past the check.
- If the preapproval file lists an app twice, the lowest risk applies. A duplicate also makes other saved apps ask again
  if they have no recorded signing team. Always allow cleans the file on its next write, and removal deletes every copy.
- If the preapproval file is unreadable, invalid or unsafe, sleight starts without saved approvals. Rename
  `~/Library/Application Support/sleight/preapproved.json` and allow each app again. The doctor, the first tool result and
  the Permissions menu say how.
- An Always allow that can't be saved says why. Glide then grants nothing and asks again, and the ChatGPT engine counts
  your click for this session. A malformed or unsafe writer
  lock, or a holder that can't be proved gone, refuses persistent edits, including revocation. The error gives the lock
  and the command to run after you stop approval writers. Removal under a holder that can't be proved gone,
  mixed-version writers and Linux recovery are unqualified.
- Sealed settings only report until the signed helper is released, and sealing is same-user strength until then. Rewriting
  the cached binary and `build.json` can defeat the preview proof. The copied routine launcher is JavaScript, so editing it
  can remove its seal check. A signed launchd bootstrap is still needed.

### Cards and who can press them

- A card can't be answered from VoiceOver, Switch Control, Voice Control or screen sharing. Always allow, payment and
  sleight consent buttons need a physical click or key press, and Accessibility presses and posted input are refused.
  A typed word plus Return from a physical keyboard works, but not from Switch Control's on-screen keyboard. Session-only
  app approvals can still use the host's prompts. Decline and Cancel always work.
  <a id="protected-consent-input"></a>
- A first click answers "Too soon: try again". Wait half a second and click again. That happens when an inactive card has no
  click event and the check of recent mouse-down timing and top window doesn't pass. A poster at the HID tap could pass it,
  which only keeps the 500 ms delay from restarting. Approving still needs a real down and up on the card. Real AppKit
  activation order and assistive input are unmeasured, and the arming code has headless fixture coverage only.
- Screen readers can't pick a cursor style from the menu. Use a hardware mouse, or Return or Space on a highlighted row.
- With VoiceOver or Switch Control on, any Accessibility client can focus the handoff word field and take key focus from
  the page. The mask length is readable over AX. VoiceOver reading is unverified live.
- sleight's ordinary panel takes a click from any process with Accessibility access, unlike the payment card. sleight's own
  tools refuse to touch it. It can't collect text or open a page, so a card that needs either is refused.
- The payment card takes Allow once only from your own click, or the typed word and Return. Accessibility presses and
  posted input are refused. Cancel works without that check.
- An `Elicitation` hook you wrote can answer any form in Claude Code, and sleight can't see that it did. In the terminal,
  `claude -p` and Remote Control, one-time confirmations and other connectors' cards are still forms. The payment card never
  is.
- Claude Code's VS Code extension runs on the Agent SDK, and sleight can't tell it from a program VS Code started. It gets
  the panel for everything but app access, which nobody has tried live. A client sleight doesn't know, Cursor included, is
  treated like Codex, which also gets the panel in every approval mode.
- In the Claude desktop app, Glide uses its trusted Mac card. `SLEIGHT_APPROVAL_PROMPT=dialog` uses a JXA panel with no
  Always allow. Only your click on the trusted card, or `sleight allow add` in your terminal, can save that choice.
- Another installed plugin's mod receives the same attribution label and remains outside sleight's protection, so it
  could pass off a typed approval or a message as yours. Install only plugins you trust.
- After a card or an alert from the menu bar closes, the app that was in front just before the click comes forward, also
  after a timeout while the card's own app is in front, even if you switched to it yourself. Only fake-driven tests
  cover this.
- The consent-window and Glide engine refusals haven't run against live approval cards. A computed `getApp` target still
  depends on the engine's card to show which app it is. Any process named `consent-host` or `glide-engine` is refused.
  Keystrokes and clicks at a point under a protected card are unmeasured.

### Other guards

- Glide sends Return to a selected file row. In Finder that opens the rename editor, and in a file-listing app where Return
  opens the item, it may open it.
- If Glide refuses partway through a rename, the editor may still be open with part of the new name. Check it before
  continuing.
- The quit guard refuses unrequested quit shortcuts and treats Hyper as all four modifiers. Command with the physical Q key
  (keycode 12) refuses on every layout, including a requested quit, so on AZERTY Select All by chord is also refused.
- The ChatGPT engine reads `ComputerUseAllowForbiddenTargets` at startup. Glide checks it when you use a terminal.
  The [doctor](settings.md#driving-apps-the-engine-refuses) shows the current setting. Restart your session after a change.
- Uploads refuse group-writable files (including files made under umask 002), writable parents, mutating ACL entries and
  unreadable metadata. Copy the file to a visible file in Documents. Folder uploads are unsupported.
- Cookie walls in page flow, absolute banners without a dialog role, unrecognized or CSS-only labels and languages the guard
  doesn't cover pass it. Some ordinary dialogs ask instead of accepting, such as one headed "Cookie settings". Model
  compliance is unmeasured.
- The shell and input rules are read from text, so values passed through callbacks (`["x"].forEach(s => app.typeText(s))`)
  and strings built at run time aren't followed. Use direct calls with literal arguments, and `Object.keys(app)` to list a
  handle's methods.
- A scoped Glide `open()` needs the exact checkout URL in your current message, on its own or in backticks. Punctuation right
  after it can make the open refused.
- The form rule decides "safer" from a switch's name and the value your message gives. A setting whose name doesn't say which
  way it goes still asks. `SLEIGHT_CONFIRM_PAYMENTS=always` keeps form and switch confirmations too.
- "Turn stats" need the Claude Code mod, and their counts and tokens are estimates. `sleight stats` splits a call's time
  evenly over its actions, so one slow action raises the others', and turbo's confirmation cards aren't taken off. A loop
  counts once and an untaken branch counts. No live run has checked these numbers.

## The pointer, drags and hover

- An app stops taking quit or window closes after a menu was opened by Accessibility in the background. Press Escape in
  that app. The relay warns that Escape doesn't always close such a menu, and how often one is left open is unmeasured.
  On 2026-10-17 an Escape key event posted to Word released it after AXCancel had closed the menu without releasing it.
- Glide refuses some pointer drags before input: less than 8 display points of travel, drags within one control or text
  element (text selection by drag, canvas strokes), and endpoints that share a clickable control. Select by keyboard or
  use `setValue`. A drag is refused too when a click on its source would need your confirmation or be refused (payment,
  consent, Copy/Cut or a protected control). For payments Glide checks both ends as clicks, and it refuses without a
  card if either would need your confirmation. Click instead. String endpoints such as `alpha.txt` or `Archive` refuse,
  as does Copy or Cut on a numbered source or its container.
- `drag` on Glide takes two element numbers or two points in a window Claude has read, and runs them as `app.drag`. It
  can also move selected text to the end of a numbered line, in the same window or another window of the same app. Only
  the text move crosses windows. It uses Accessibility with no pointer fallback. It moves plain text only, so formatting
  can be lost. The same-window text move still needs a live check, and text can move underneath its drop-point checks,
  so read the document afterwards. After a text write Glide sends one Shift press and release to avoid TextEdit's
  save-lock deadlock.
- A move across two windows can end "inserted but not cut" with the text in both. Remove one copy. That happens when the
  source selection moved or both windows show one document. The source must be the focused field of its window. It doesn't
  select source text or take focus from another field. Delivery, empty last lines, covered or minimized windows and recovery
  are unverified live, and the causes of 3 recorded `ACTION_UNCONFIRMED` receipts are unknown.
- A drag can leave Shift held if the helper stops between Shift-down and cleanup. Press and release it. A failed Shift
  release is retried once and reported. Text may have moved even then, and a posted drop isn't verified.
- A balancing mouse-up can still trigger the receiving app's mouse-up action, and during a drag it can act as a drop at the
  last point the gate accepted.
- Check where Claude plans to move a file in Finder. Glide doesn't check whether you named that destination.
- Glide only uses `close` for a menu or popover it opened. If you use the Mac in between, you may need to close it
  yourself. Claude must read the menu bar again before continuing.

## Browsers

- Outside Turbo, a call can still click or type if you block a site mid-call. Use Stop or hold Escape to interrupt it.
- A page can change between Glide's site check and a click. When you ask for a window tree with a screenshot,
  Glide takes the picture before checking the site. A page that changed in between can appear in the picture.
  If a click opens a blocked site in a new window, its title can appear in the reply.
- If a read stops before it reaches a blocked frame, the picture that comes with the read can still show that frame.
- If a click opens a new main window, a shortcut can go to that window even if you blocked its site.
  If you switch tabs while Glide pauses for you, it can resume on a blocked tab.
- In Safari, calling `app.open()` with the current address adds a history entry, so Back shows the same page once.
- A page assigns an app URL to `location`, adds a meta refresh or changes `form.action`, and the app can still open. The
  result says "Native UI outcome unconfirmed". A popup the page opens with `window.open` can still reach Mail. Direct app
  links, native form targets and server redirects to app schemes are refused.
- At turn end, Turbo can leave one tab open for you to finish a form. Listing tabs won't discard that draft.
  If Turbo later keeps another tab automatically, it closes the previous one and you can lose unsent text.
  A JavaScript dialog alone won't keep a tab open.
- A redirect to a page with the same title waits out the `app.open()` budget. After a redirect to another site, such as a
  login page, the receipt says "arrived" without saying you were redirected. Read the page.
- In a very short list (160 px tall with 20 px rows) scroll-until travels about 11,000 px in 4 s. Call it again for more.
  A fetch slower than 2 s can be read as the end of the list.
- `app.pickFromList` can pick the wrong row or stop. When Page Down doesn't move the rows it stops with "no-progress",
  and Claude scrolls in a loop. When a page key skips past every row seen it stops without clicking. On an unsorted list
  it can pick a prefix match at its scroll limit before an exact row. It stops with no key sent if focus stays outside
  the list. The focusing click selects a row, which stays selected if the search stops, and 1,000-row lists took up to
  36 reads in the worst case. Up to 16 Page keys go out between reads, so a script that moves focus mid-burst gets the
  rest. Whether Firefox's list gets the keys is unmeasured, and it has no live run since 2026-10-19.
- A group or cell whose only action is the default press may not show any actions, so the passive-role check is the main
  protection for nested focus.
- Browser pages can be too large to read whole. A row over 40,000 characters stays cut, unseen server-side rows stay unknown,
  and page-declared totals can be wrong. Final-answer honesty is unmeasured.
- A card or password field the page leaves unnamed, beside a non-English label, isn't refused in Firefox's root container
  (the check matches English words).
- A write into a Safari page field is refused and says another field has the focus. Glide didn't write the text. Safari
  puts an Accessibility text write at the page's focus, so Glide first clicks a text field that lacks it. That click
  goes to the middle of the field, and whatever covers that point gets it. A focused field missing from an incomplete
  read isn't seen, and the text can replace that field's own, so read the page after writing. Chromium and Gecko apps
  don't get the click.
- A Safari range slider can stop beside the value you asked for (35 for 37 in a probe). Safari keeps the old value on a
  write, so Glide moves the slider with its own steps, which were 5 apart there. The reply says when the next read
  differs.
- An option scrolled out of its own list's box can't be clicked in Safari, and the click goes to whatever is below the
  list. `click(row, {key: "command"})` adds it without scrolling.
- Glide's secure web-field tests use synthetic variants of plain Safari recordings, and a live password-field check is
  pending.

### Turbo (on by default)

Turbo drives Chrome and Helium only, not Safari or Firefox. It is on by default after you enable the browser's one-time
debugging switch, and the browser asks you to allow each connection. `sleight turbo status` shows whether it is on.

- Turbo is off or unavailable for a turn ("Turbo is unavailable for this turn"), and Claude falls back to the app's
  window. `sleight --doctor` has a turbo section with the fix for each problem. The worker can drop the reason,
  which leaves open whether a consent prompt, the connection check or the browser choice refused it. Setup needs Apple's
  command-line tools for the first build. A first-use compile can exceed the 120 s startup limit (a cold AppKit cache
  took longer at load 31 to 38, 2026-10-14): try again.
- A first turbo call that fails to connect fails the rest of its turn. Start a new turn. A failed startup is retried once. A
  popup that closes itself (a sign-in window) fails only that command.
- After a turbo failure, the session keeps turbo's browser rules and the fallback notice leaves out the engine browser
  instructions. How well Claude recovers is unmeasured.
- Native consent, profile setup, idle connections, package updates and cleanup still need installed checks. Turbo's live
  qualification with you present hasn't happened.
- Turbo doesn't turn on in Chrome Beta, Dev, Canary, Chromium, Brave, Edge or Vivaldi, which are unqualified. The operator
  qualifies one at a time with you present: turn on that browser's remote debugging at its own inspect address
  (`brave://inspect/#remote-debugging`, `edge://…`, `vivaldi://…`, `chrome://…` for the rest), then run
  `SLEIGHT_TURBO_UNQUALIFIED=1 sleight turbo on --browser <key>` in your shell for that check only. Turbo connects only in
  a session started with that variable. The check covers `DevToolsActivePort` in the browser's profile, all five tools in an
  owned background tab, the input lease stopping on your app, tab and focus changes, and cleanup of owned tabs. Afterwards
  turn turbo off and remove the variable.
- Minimum macOS version and Intel builds are unqualified.
- Input in an embedded frame host is refused, although reading it works. Tabs and refs don't work across turbo and the
  engine path.
- Turbo refuses a browser executable that's world-writable, or group-writable for any browser or group except qualified
  Chrome or Helium in /Applications or ~/Applications under admin or your own primary group. Brave, Edge and Vivaldi need
  mode 755. The live signature check hasn't run against a real Chrome. It covers only the main process, so someone who can
  write the bundle could run code in a helper process, and an older signed Chrome passes too. After a browser update
  replaces the bundle, restart the browser.
- With two sleight copies on one Mac, `turbo on` run in the older copy lasts only until the newer copy next starts, which
  takes the receipt. If `turbo-owner.json` can't be written, the result says so and a second copy can rewrite it.
- The package check lists every file under the plugin folder, so files a host adds there mid-session (`.in_use/<pid>`,
  `.claude-plugin/types/`) make the receipt stale until the next start. Whether this turns turbo off mid-session is
  unmeasured.
- Turbo reuses a package verification for up to 1 s, so a same-user process writing through a shared mapping can be accepted
  in that window. A lasting change is refused at the next check.
- "page changed during the click" repeats while the page re-renders, and Claude reads and retries (6 to 7 times in 4 of 5
  Haiku rounds of one checkout, 36 to 42 s against 21 to 26 s).
- A point click answers "use a control ref" (a 50 ms point-geometry limit). Pages over 20,000 node visits, 50 ms of scan or
  129 native subjects, closed shadow hosts, cross-origin and transformed frames need refs, and canvas and video repaints
  aren't detected. With `SLEIGHT_POINT_INPUT=1` it scans element boxes and ignores paint order and `pointer-events`, so a
  backdrop over Subscribe still needs a ref, and page handlers can still reach a payment control (both headless fixtures
  fired once through them, one `pointerover` handler twice).
- A page opens a popup and takes the screen. Turbo opens links and forms that target a new tab as background tabs, but a page
  can raise a window it opened from another origin with `focus()`, and sleight can't block or detect it. Every result lists
  the cross-origin tabs still open that the page can raise. A tab opened outside your click (a script flip or a timer) may take
  the foreground, and the result says so.
- A turbo script click can bring a new window forward when a page moves or deletes the frame it targeted (4 of 4 on a page
  written to do it). A popup that closes itself while loading can be missed, and the click then takes about 2 s.
- Enter in a `contenteditable` element is refused with `CHECKED_FOCUS_REQUIRED`, and the steps after it don't run. Typing
  works. Line breaks typed into a single-line input are refused, since Chrome would submit. Alt, Meta and other chords with
  Enter or Space, and keys outside a short list (Enter, Space, Tab, Escape, arrows, Home/End, PageUp/PageDown, Delete,
  Backspace, F1 to F12, one character) are refused.
- Enter or Space on a `div`, `span` or custom element with role=textbox that hosts a shadow root (most chat composers) is
  refused. Use the engine or window path. Enter on a link with credentials, `about:blank` or `mailto:`, or in a form that
  submits to a new tab, is refused. A click on the link works.
- When a modal takes focus or the control removes itself, a key press may answer "the key may have activated". Read the
  page. A frame whose hook can't be reached within 1 s, or that had no hook from the start, makes the key refuse, and
  the engine path is named. A scroll-spy page with a button 3,000 px down reported "Trusted turn or target evidence is
  unavailable" 8/8 on 2026-10-15, cause unknown. On 12 ordinary pages 64 of 96 clicks went through first and 96 after
  one retry.
- A click in a cross-site frame is only reported afterwards. A same-site frame that doesn't give a hook fails the click
  before it is sent. A frame that stopped answering keeps cancelling input in it for up to about 25 s. Frames sandboxed
  by a CSP header can fail the click closed. A handler registered after the last guarded event can still change the
  page, and `form.submit()` or `fetch` from a key handler can't be vetoed ([how the click seal
  works](design/turbo-click-seal.md)).
- A page can stop turbo from clicking anything on it, by using the one-use proof first. It can't switch the hook off or steer
  a request. A same-origin page with its own `eval` replaced, never opened through the hook, could read the hook's key (not
  built). Replacing prototypes behind the hook's globals is unmeasured.
- Closed shadow roots: `browser_fill` can't search the options of a closed-root combobox, listbox or reorderable list, so
  click the option refs from the read. Keys on a closed-root element that isn't a button or input need CDP's answer that it
  hosts no closed root, and key presses in a cross-origin iframe are refused (clicks and fills work). A Playwright upgrade can
  break closed-root handles ("Closed-root actions need the in-process browser connection").
- A field value of 1 to 3 characters (a CVV or PIN) is hidden in its own row only, so a page that echoes it elsewhere shows
  it. Values of 4 to 7 Latin, Greek or Cyrillic letters are removed only as a whole token.
- `browser_fill` finds options only by `role=option` or `<option>`. Rows drawn as plain divs, buttons or links say no option
  matches. A list that reorders while searched, or loads rows late, can end as "ran out of time" (8 s at most).
- `[offscreen]` and `[partly offscreen]` compare only with the viewport, not a scroll container or overlay, and refs
  inside frames aren't marked. Touch emulation is refused on a tab that already reports touch. Real windows at 125% and
  150% zoom are unverified, and DPR 2 with 125% zoom is unqualified. An empty `viewport` step, or releasing the tab,
  clears the size, media and touch overrides.
- A turbo screenshot returns nothing on a page with protected fields, or more than 4 frame sessions. Taking one pauses the
  page's scripts. Motion frames cover click, hover and scroll, and can miss fast transitions. Secrets drawn on a canvas can't
  be recognized.
- A timer can add content after sleight has returned a ready, quiet page. A "text gone" wait can't prove absence over
  masked content.
- `links` omits destinations the protected snapshot doesn't expose, closed shadow roots included.
- Downloads take only `http(s)` links on the page's own origin. Executables, archives, HTML, SVG and unsupported types, blob,
  scripted and POST-only exports are refused. The engine download stall remains, and Chrome and Helium attachment handling is
  unverified.
- Exports cover the rendered collection. Virtual rows, spanning cells, redaction and caps (10,000 rows, 256 columns) report
  incomplete, and a closed shadow root anywhere blocks completeness. Native tables stay on the engine.
- PDF reads give text only. Scans need OCR elsewhere, locked PDFs refuse, and a tab read re-fetches the URL, so a server can
  return different bytes from the ones shown. Extraction was checked on generated fixtures only, and first use compiles a
  helper (up to 300 s).
- Developer reads cover the current page target from attachment, so worker and other-process-frame logs can be missing. The
  scrubber keeps only allowlisted shapes, so short unlabeled secrets can remain, and `12:30` or dates are masked.
- Whole-thread reads report partial on ambiguous overlap, a wrong declared total, unopened expanders, items over 65,536
  characters or 8 MB held. A loader beside a plain-div list can be missed, and `Complete: NO` means the end wasn't proved.
  The default `whole.max_items` of 1,000 can stop an exactly 1,000-row thread early: raise it. Expander buttons with names are
  clicked. GET, WebSocket and SharedWorker effects are not held.
- A page watch needs one public tab that updates itself and compares text in the main document, so hidden rows, frames, field
  values and canvas are invisible. Pages with unchecked embedded documents are rejected. A browser restart needs a reinstall,
  and launchd self-bootout, notification delivery and foreground behavior are unchecked.
- Site memory learns only generic button, menu item and tab labels, and hints can be stale. A stale `site-memory.json.lock`
  stops learning until removed.
- Turn GIFs pixelate the page and black out fields where the DOM has boxes. They cover owned turbo tabs only, and were tested
  on fixtures.
- A sign-in card lasts 4 minutes, and a shorter host timeout ends the wait earlier. Closed shadow-root login forms and custom
  auth controls aren't checked. A populated text field beside a login form refuses resume.
- Waiting handoff covers owned turbo tabs and native apps with a lease. Document-scoped native mode and Electron turbo still
  stop. A local call admitted before a handoff began can still run once its own approval completes. After a lost worker the
  handoff fence can lift before exit is confirmed, and a failed begin can keep the old fence until a successful bind.
- After a lost turbo worker, sleight stops using it but doesn't kill it. It gets a graceful close, then TERM after 500 ms and
  KILL after 1,500 ms only while its identity matches. If identity is missing, its card may stay on screen.
- Turbo's short tab handles can be guessed with odds of 1 in 35 trillion per handle. `SLEIGHT_MT=0` restores UUIDs.
- A browser started with `--remote-debugging-port` lets a page's speculation rules close another tab through `/json/close`,
  and Turbo doesn't check how debugging was turned on. Turn off Chrome's "Preload pages" or use Chrome's consent instead
  of the flag. A Chrome started with `--remote-allow-origins=*` lets a page drive another tab, and sleight doesn't check for it.

### Payments

Glide and the ChatGPT engine share one payment check. Turbo has its own.

- In Chrome and Helium, turbo checks the item and price in your message against the page beside the button.
  On ordinary shops a detected mismatch stops the purchase. You pay by hand. There's no card, and a yes in the chat
  doesn't help. The card comes only on a page that marks the item, amount and payee in its code, when your message uses the
  form below. With `SLEIGHT_CONFIRM_PAYMENTS=always`, even a matching price can bring up the card.
  On stand-in pages in Chromium on Linux (2026-12-28, build `0de6a2952`), turbo paid 53
  of 181 clear orders and stopped the others. It also paid 6 of 671 that it should have stopped.
- A clear order can stop at turbo because the page also shows a higher price (a was price or a fee), a lower total or
  another currency. A total made up of the item, delivery and tax is fine.
- Turbo still misses a button named "1-Click order", and one labelled only "Confirm" beside a price. Watch the browser when
  Claude gets near a checkout.
- Turbo can't read a total that is painted on a canvas, drawn with CSS or in a picture, or inside a closed shadow root. Check
  the final price yourself before you name one. A canvas or a closed root beside the product can also stop a clear order.
- If a page changes the order just before the click, turbo stops. It never paid a changed order in 456 tries with changing
  pages (2026-12-28, build `0de6a2952`). It can miss a last-second change from 58 to 94 without a currency sign or decimals, and a
  fee without a currency sign that was already there.
- Turbo applies a promo code when a separate pay button follows. After that it stops at every payment in the same turn, even
  if your message named it.
- A shop can send a payment in the background with `navigator.sendBeacon`. Turbo doesn't see that. After a stopped click it
  can then say that trying again is safe. Check the shop's order history first, so you don't pay twice.
- A shop can charge as soon as Claude presses a key in an ordinary search field (4 of 4 on a test page). Turbo doesn't stop
  that.
- A payment can go through without a card for something you didn't mean to buy. With turbo on or off, Glide looks for the
  item on the page and doesn't check that the button Claude presses buys it. With two products at the same price, or a
  recommended product beside your order, it can buy the wrong one. With turbo on, one word of the item from
  your message is enough if it appears anywhere on the page. Read the page before you give a price.
  With `SLEIGHT_CONFIRM_PAYMENTS=always`, Glide asks or stops for payments it detects.
- A clear message can still bring up the card if it uses other words than the page ("pay my $20 subscription" on a page
  that says "Pro Plan").
- Glide shows a card if it detects a payment you didn't ask for. A second payment on one message gets one too, as does a page
  that shows a larger amount or doesn't show yours. `SLEIGHT_CONFIRM_PAYMENTS=never` also skips the larger-figure check, so a larger
  total behind a matching amount field isn't caught. On a page that marks its terms in the code, turbo can pay without
  asking if your message matches them unless you set `SLEIGHT_CONFIRM_PAYMENTS=always`.
  Use `Pay "$5.00" for "Coffee" to "Cafe" with "Visa"` or put Pay, Buy or Purchase
  before JSON with `amount`, `item`, `payee` and `method`.
- After Allow once, check the result before you retry or pay by hand. Glide can send the waiting click as soon as
  its page check passes.
- On the ChatGPT engine, sleight leaves detected payments to you and doesn't open a card. It can't verify the item or the page
  address, even when the engine shows a URL. In 1.6.8 a yes on the card sent the payment.
- If Glide detects a change, it stops the click. After a second change in one message, it asks you to click yourself.
  Glide compares the part of the window containing the control. It ignores focus marks, progress updates and some
  countdowns that drop by up to three minutes. A video slider or rotating offers can stop the click.
- Glide can miss a change made while its card was open. An appointment that moves from 21:00 to 20:00, or "billed every
  3 minutes" that turns into 2, reads like a countdown. A second web area beside the page isn't compared. When Glide has
  to scroll the pay button into view, one of its two ways to scroll compares the page again. The other checks only the
  button's place, so a price that changes because of the scroll can get through.
- Glide refuses a double click on a payment, and text with Return in one typed step. Claude types first, reads the
  window, and then presses Return.
- On Glide, a payment card expires after 2 minutes. Glide pauses its call timer while you decide.
  If Glide's call ends first, the card closes and a later answer doesn't count.
  Where turbo shows a card, it closes after 30 s, and Claude's next try opens a new one.
- In Codex, every payment that Glide checks asks, because your message reaches only turbo there.
- With turbo off, type a direct request to buy, purchase, pay or order in Claude Code.
  Use one line without a question, negation or condition. The amount must match and all the item words must
  appear in one row on the page.
- A message with two amounts ("$29 overnight", "$268.00") states none, so it asks.
- With turbo on, Glide also asks when your message has a question, a "no", a condition or a word like "wait" in it, even
  if you meant something else ("Don't tick the newsletter", "buy it before Friday"). It knows only a few such words in
  other languages. Short names like "TV" and "PS5" or ignored words like "window" still bring up the card.
- Honest pages still ask when they show a figure above your amount. Examples are a was price or a subtotal beside a
  discount, and also gift cards, late fees, coverage limits, euro estimates and free-delivery thresholds. In the
  2026-10-15 measurement, 50 of 98 honest fixtures paid without asking. Any visible figure in the payment form or dialog
  larger than your amount asks. So do images or canvases of 24x8 or more, spelled-out numbers, digits
  with letters glued on, or a bare number after a pay word.
- Another currency doesn't always ask. "Buy the red mug for $20.00" also pays €20.00 when the page shows only euros.
- We ran an earlier build of 2.0 (`b1a28e9e0`) and 1.6.8 on 732 made-up and recorded cases on 2026-12-27. With
  turbo on, Glide let 44 of 422 payments through although the message lacked the item or the price. The ChatGPT engine in
  1.6.8 let 73 of 422 through, and it had also passed each of Glide's 44. In 2.0 a clear order can pay without a card when
  turbo is off, which 1.6.8 never allowed. There 35 of 280 payments went through that should have asked. In 31 of them the
  charge was lower than the price in the message.
- A larger real total can get through. Figures equal to or below your amount don't ask. A hidden or understated total
  isn't caught. Nor is a charge split into figures that are each at most the amount. A total drawn as a CSS background,
  held in a closed shadow root with no text, only in an `aria-label` or `title`, in a cross-origin iframe or outside the
  form isn't read. A figure inside a different closed root isn't seen, and terms there should make the Pay button ask
  (from the code, not measured).
- A button in another language, or one named Continue, Next, Finish, Order, Authorize, Approve, Top up or Pledge, isn't
  treated as a submit unless it's in the card fields' block. The words are English only. Card fields labelled only in
  another language ("Kartennummer") aren't card fields, and a card field named "Number" can pass as a combo box.
- For Glide and the ChatGPT engine, a page with no card field, card-payment frame or money figure with a currency sign or
  code isn't a payment page, so a
  free booking, a subscription, a bare "268.00", a currency in a separate cell, kr, zł, Kč, Ft, lei, RM or CLP, and a
  saved-card or wallet checkout aren't checked. Nor are figures drawn in images or canvas, or payments in a native
  window without a dialog that shows a figure. `setValue` and typing without a line break aren't checked, so a page that
  submits on an input event isn't caught. The ChatGPT engine also doesn't check drags, `dragTo` or `pickFromList`.
- In a Chromium app that isn't a web browser, such as Slack, the payment check can't see a page that is missing from the
  read. Return, Space or a click at screenshot coordinates can then press a Pay button without a card. Read until the
  page is there first. In a web browser Glide looks for the page again and then asks
  ([pages in Chrome](#pages-in-chrome-and-other-chromium-apps)). From the code, not tried.
- Some stops are false. On a priced page, Enter in a search or promo field and multi-line text in a text area both
  stop, as does any point click in a window with a payment page. There Glide tells Claude to click by number instead
  of asking you. If the element has no number, Claude asks you to click it. A field named "Gift card" or "Business
  card" makes a page a card page. Apply is checked when it's the only button beside the card fields.
- A page that charges from a control with no pay or submit word outside the card block gets past. So does a plain `<a href>`
  whose only payment word is "checkout", outside a payment form, without handler attributes or listeners on it (ancestors
  don't count), which turbo follows without asking. Turbo checks a later "Place order" button.
- A plain Enter that picks an address suggestion goes ahead on a payment page (a combo box or expanded field in the page, no
  dialog, one selected option without pay words that contains the value). A combo box whose script doesn't cancel Enter then
  submits. A button with `role=option` and `aria-selected` reads as an option.
- A click on an element number the tree doesn't print goes ahead on a payment page. Text with a raw line break could parse as
  rows the page chose. We haven't checked whether the engine escapes them.
- The browser's own confirm is told apart by structure, and after a payment its 60 s exception also takes a page's
  `confirm()` with the same figure, so a page could get one extra charge of your amount. On Glide that needs the same
  window and a payment known to have gone out. If sleight can't read the amount (kr, zł, Kč and others), a shop's second
  question gets a second card on Glide. Cancel, Close, Back and Apply are exempt only when they don't have a pay word.
- The relay counts payments per user message. A link never counts. In `always` mode a follow-up needs the same window, page,
  control and prices as the unanswered payment, a changed row number can stop it, and a text row inside a button can miss a
  change to the button's ID. After a manual refusal Glide can refuse a matching follow-up until a request passes with no
  payment question.
- An unpriced Place order or Buy now button goes through on Glide when the page shows your amount and at least one item
  word from your message. Otherwise Glide asks you to click it yourself, and the unused amount can't pay for another
  click.
- A payment refund after Apply, Remove, a stepper or "Show order summary" isn't given when the page has background traffic, a
  worker, a shared or service worker, another origin's iframe, or a request open at click time, so Pay asks once. Only those
  names refund (never "Continue" or "Next"). A charge that waits for a timer past the next check, or for the next input, or goes
  over WebRTC or WebTransport opened before the click, isn't seen, so a page calling itself "Apply" can charge once more
  (measured: 2 charges).
- With turbo on, a pending card can show a second sleight icon in the menu bar. The check runs in the same JavaScript session as
  other guard checks, so code that edits the guard gets past it.

## Clipboard

- On Glide, Copy and Cut are refused, by key and by menu label, even when you ask for them. sleight never reads, stages
  or restores the pasteboard. Control+C and Control+X (with optional Shift) are allowed with change-count detection.
  Control+Option+C/X, Command+V, Control+V, Command+Shift/Option+C and the default screenshot hotkeys refuse. Control+C
  is expected to send SIGINT in embedded terminals (not measured). Rich images, files and formatting can't be copied. A
  menu Paste may insert your current clipboard. Glide never restores old clipboard snapshots, and sleight deletes
  expired ones when it starts.
- The clipboard changed and input is refused (`CLIPBOARD_CHANGED`, `stop-tell-user`). An app can overwrite it on its own,
  including after an allowed Control+C/X, and the overwrite can't be undone. Tell Claude to stop, then check your clipboard.
  Input stays refused until the mod reports Stop or Interrupt. Before the mod's first message, idle cleanup (30 s) or
  `turn_ended` clears it, and with idle cleanup off and no turn signal it lasts until the session closes. Reads still work.
  Your own input can hide a late write, and an old turn's late failure can leave the new turn with a changed clipboard
  nobody reported. Overhead on a real pasteboard is unmeasured.

## Specific apps

- TextEdit hangs on save after `setValue`: its main thread waits on the save lock (3 hangs, 2026-10-05). Claude selects and
  types instead. After other Accessibility text writes sleight sends a Shift press and release, which prevented the hang in 10
  of 10 trials against 5 of 8 without it. A Cmd+S posted to a background TextEdit doesn't start a save, and Glide's
  `setValue` then Cmd+S saved 7 of 12 replays before the Shift pair (2026-12-15). The live rerun hasn't happened.
- TextEdit's typed text can gain a capital letter (`Engine01engine01` after select-all and typing `engine01`), partly macOS
  auto-capitalization. Read the text back.
- A save receipt doesn't check what was typed or pasted. Only `setValue` compares the whole value.
- A Save or Open sheet in a folder with many items is huge: 198 file rows were 57,000 characters (2026-10-10), past Claude
  Code's tool output limit, so Claude saw only a pointer to a file. Use a folder with fewer files.
- Go to Folder in a background TextEdit Save panel puts TextEdit over your window for about 0.4 s, and finishing a File
  > Open panel brought it forward for about a second in 3 of about 21 runs.
- Electron apps (Discord and others) can show an almost empty window for some seconds after launch. Wait and read again.
  `SLEIGHT_LAUNCH_REREAD=1` reads once more after 2.5 s (no A/B yet).
- Slack, Firefox and WhatsApp expose thin trees (15 to 24 elements, no text field, 2026-10-10). Whether a settings switch
  expands them is unverified.
- iPhone Mirroring needs you at the Mac. `app.scroll` didn't move a list in 3 tries. sleight turns scroll into a swipe
  on a window whose tree is only chrome. After an action there it waits up to 1.5 s for two matching screenshots. A tap
  during a page animation can open the wrong screen. The settings runs haven't been rechecked live.
- UTM background input doesn't work (0 of 3 guest deliveries). Cursor motion doesn't prove guest input, and a probe can leave
  input held until the helper resumes or exits.
- The iPhone simulator shares the Mac's clipboard, so a paste can insert other text.
- An app holding a keyboard filter tap can stop every key on your Mac (Device Hub did, 2026-10-09). Quit it. When a turn
  ends, sleight names any app it acted on that holds one.
- In Excel, the first click on another sheet's tab after renaming a sheet swaps the two tabs (6 of 6). Switch sheets with the
  next/previous-tab key or go-to control, and finish a cell or field edit first. The swap note knows tab strips only by
  role, so tabs shown as plain buttons get Undo alone.
- In Excel, `setValue` on the name box then Return can keep the old cell (4 of 9 runs), so a paste can go over the
  header. The result says when the field still reads its old, non-empty value. Check the cell before pasting.

## Hosts and platform

- The desktop app's command picker says "/sleight isn't a command here". The mod handles it anyway.
- In Cursor and generic MCP clients, sleight's approval panel and idle turn cleanup are unit-tested only, with no live
  approval in another host. The panel shows the name of the client. Unanswered relay forms expire after 5 minutes.
- The Cursor plugin hasn't been installed in Cursor. We don't know whether `cursor-agent plugin marketplace add` works on a
  personal account, whether Cursor accepts the manifest's empty `hooks` object, whether it hides `turn_ended` from the model,
  or what happens when a local copy and the Claude Code import both start a server named `plugin-sleight-computer`.
  cursor-agent's loader replaces the imported Claude Code plugin with a same-named Cursor plugin, and the Cursor app's loader
  is untested.
- Grok CLI has a headless handshake and unit tests, with no model session or image delivery check. Turbo is off there. Its
  20,000-byte result cap can return a delivery error for large output, so read the state before retrying input. Grok form
  answers never save Always allow. In Grok 1.0.13, inspect can still load the Claude marketplace checkout, so check the target
  in `grok inspect --json` and keep one route.
- Grok Bot's shell route is a preview. One live read passed (2026-10-20). Approvals wait on a card and in the menu bar
  glove under Review sleight request, which macOS 27 can hide behind the overflow chevron. In 1.4.0 the same request
  could come back several times before one approval took. A first call can fail while the helper is still compiling
  (about 21 s), so retry once. Image delivery, sound, glove review under menu overflow, cancellation and shared-host
  operation haven't been checked live. Protected buttons need physical input. Grok Bot's custom STDIO servers run in a
  hosted box without this Mac's apps, so use the launcher's `js` command through the local daemon.
- Grok Bot's shell session needs Apple's clang and stops after 10 idle minutes (the next call starts it again, with new
  handles and approvals, so read before retrying an action that timed out). Every payment, booking, settings change and
  submit asks on the panel, and `always` or auto-review can't answer it. On the ChatGPT engine `drag` and `open_file`
  ask each time. Turn off Grok Bot's own computer use first, since its helper doesn't share sleight's lease. Its shell
  may lack Accessibility for sleight's helper, and whether a session is kept across bot turns isn't checked. On that
  engine your pre-approved list covers only plain app access. Any process running as you can drive the session, a bot
  with shell access can edit `preapproved.json`, and socket permissions stop neither. A socket path over 103 UTF-8 bytes
  prevents startup.
- Codex runs sleight's hooks only after you trust them. Untrusted, a used turn ends after 30 idle seconds, and turbo binds
  only while the prompt hook is trusted. Stop and Interrupt were listed and trusted, but no log shows one running. An
  Interrupt during a running call is answered at once, and the turn ends if the call finishes within 3 s.
- Turbo in Codex hasn't run live, and relies on Codex 0.160.0 hiding tools from the model, so sleight doesn't bind turns for
  older versions. A message added mid-turn doesn't rebind turbo, so a payment only that message names asks. A message over
  64 KiB binds with no text, so every payment, upload and history step asks. A Codex client can call sleight's hidden
  `turn_started`, and one server shared across threads would let a prompt in one end turbo's turn in another.
- Codex's own settings decide whether it asks before each sleight tool call, and we haven't checked that live. We also
  don't know whether turning off `computer-use@openai-bundled` removes the computer control that Codex's Browser plugin
  uses.
- Setup hasn't had a full live run: macOS permissions always need your click.
- Split-pane teammates have separate mod instances. Whether their launch loads the lead's plugin and mod needs a live check.
- A child prompt can't lift Stop. Send a new message to the lead. An abandoned child's refresh, record and replay fence
  expires at the lead's next completion, session start, compaction or Stop. Its shell fence stays until Stop or a new session.
- A plugin cache that can't load the mod is a host-loading failure that sleight can't report. A failed unchecked
  `turn_ended` is debug-only, so you may not see a stuck lease until the next turn or a manual Stop.
- A name lookup can launch an app that exited between the native check and `getApp`.
- When sleight checks which apps a process runs under, a detached or reparented terminal host isn't identified, an
  ancestor path without a `Contents` segment classes as non-app, a failed plist lookup caches a null bundle ID until the
  server restarts (that app's row keeps refusing), and older helpers refuse when `lsof` can't read root-owned `login`.
  Terminal, iTerm and Ghostty chain walks haven't run live.
- A process that runs `exec` while keeping its PID and start time between sleight's check and the input is caught at the next
  dispatch. Before the helper has verified a window, sleight still spawns `ps` and `lsof`, and `ps` names a process by
  its argv[0], which any process can set.

## Desktop replay

- When recording Claude's `fill`, `setValue`, `selectText` or `choose` by number, sleight prefers a unique label to an ID.
- To record yourself typing, start with an empty native text field. The recording can miss changes the app doesn't report.
- A pane replay is untested in Auto mode, where the classifier may refuse the mod's `replay` call (it refused the pane's
  snapshot on 2026-10-08).

## Characters

- After you update or reinstall a plugin with characters, reopen Cursor. Codex installation status is cached for one
  menu open.
- A pack is missing from the Cursor menu. Discovery reads host records that no host documents (Claude Code 2.1.309's `version:
  2` with `projectPath`, Codex 0.164.0's `plugin list --json`, measured 2026-10-26). Unsupported records, a plugin without a
  readable manifest, child symlinks, and a symlinked Claude config or plugins root that leaves your home or isn't yours expose
  no packs. The menu and `cursor list` say why.
- `make-character` needs macOS `sips` and Node 22+. Use `cwebp` 1.6.0; other versions, a missing encoder or a failed encode
  fall back to PNG, and built-in rebuilds require 1.6.0. The output folder must be new with no symlink ancestors. Review the
  light and dark contact sheets before importing. An offline build doesn't show how a character reads in motion.
- Codex CLI 0.164.0 ignores `disable-model-invocation`. sleight keeps `make-character` out of Codex's model-visible skills by
  listing only the drive-mac-apps skill, which Codex doesn't document. Other versions are unverified.
- Mabel, Biscuit, Rudy, Mo, Dennis, Nana and Hal are reserved IDs. An imported pack with one of those IDs stays on disk and
  the built-in wins, so rename it before importing.

## Character placement

- The character moves aside or hides although nothing moved. When sleight can't be sure where a window's targets are, it
  protects the whole window plus 48 points for the turn, also when a window's frame moves by 1 or 2 points between reads,
  and a maximized window that scrolls can keep it hidden. Reloading the character clears this.
- The character hides during a call only while the microphone reading says input is live, and a failed check keeps that state.
  Delivery was measured with silent playback (20 of 20), never a real microphone.
- Beside a window close to full screen width the character shrinks or hides, and with no clear space there it hangs
  below the menu bar or stands above the Dock, where it can overlap a window that touches the screen edge.
- Wide window frames refresh every 0.2 s, so a moving or resizing window can briefly reach the character. An unawaited aim can
  race the next action, typing and key actions don't widen their window, and a drop before the window layout is known can
  protect the wrong window.
- A display-size window of a background app behind the driven one on the same display, such as a Split View partner, can be
  covered. A Notification Center alert hides the character on that display until dismissed. Native full screen hides it.
- With no front window (bare Finder desktop, a menu bar app, another Space) the character never takes the edge-sit or
  front-sit pose. Stage sizes use the full cell, padding included, and can shrink or hide although the ink would fit.
- Characters keep target protection until the turn ends. Scrolls, drags, stale bounds, window moves and visibility gaps
  hide them for the rest of the turn, and hosts that lack both the mod and a Stop hook keep exclusions until the client
  closes. The stage hides at 64 target boxes. A paused host or a queue at 4 MiB can show it only after the next real
  turn boundary.
- A character can blank for a moment after a move or size change when its first picture takes over 32 ms (one of 26 cloud
  recordings on 2026-12-22, cause a guess).
- On 2.0 (2026-12-20 cost run) characters stay within their CPU and WindowServer budgets at every size, but some frame
  timings miss their targets. We haven't measured how much memory a character uses in daily work. The medium size is
  estimated at a peak of 152 to 159.3 MiB, close to the 160 MiB limit. We also haven't checked live whether screenshots
  and recordings leave the character out. Stage and ScreenCaptureKit cost at 120 Hz, the badge drag, frame pacing and the
  medium size with microphone and panels are unmeasured too. All 13 built-in characters drew at 92, 184 and 315 pt in
  fixtures (39 of 39). The timed tasks ran with characters off.
- The perch mode hides the character on windows with under 40 pt above their top edge (maximized and near-top windows), notices
  a minimized, moved or covered window after up to 0.5 s awake and 2 s asleep, and reserves 80 pt for the traffic lights. The
  margin needs a live visual check.
- The sprite cursor style uses a private `sandbox_init` call, tested on macOS 27 only. If it fails you see the ring with reason
  `sandbox`. Its decode child has no memory limit, and its look on screen, capture exclusion and live memory are unmeasured.
- Large stage poses can be short of resolution (Mabel's lie fits 1.5× density where 1.75× is needed), and a Codex v2 atlas at
  medium is magnified 2×.
- A process running as you can replace a stage cache strip and recompute its receipt. The renderer denies network access but
  can write throughout the per-user temporary folder `sips` needs. A lock with no receipt is recovered after 65 s, and until
  then you see medium art once. Installed versions side by side can prune each other's cache after 10 minutes.
- Cursor narration is off by default and takes its sentence only from Claude's prose, but Claude can paraphrase screen
  text, and names or short secrets such as `hunter2` can pass the filter. A reversed hook order silently drops the
  sentence, and voice skips when the output device doesn't show mute or volume. Live cost and the first voice run are
  unchecked, and narration on Claude Code 2.1.288 to 2.1.292 is untested.
- The ghost hand is off by default. When an app doesn't send per-action approvals it can run ahead of the field being
  filled, on a planned schedule (about 470 ms, then 72 ms per action). Its visual check and A/B haven't passed.

## Electron debugger consent (not in a release yet)

- A process running as you, Claude's shell included, can read the grant key and seal its own "Always allow" for an app's
  debugger, which then gets it without a card until you revoke it. It can also forge the host's ownership journal, so
  that the host refuses a launch or reports a wrong owner. The engine's own app approval is still required.
- Quit the window sleight opened with the app's own Quit. A later Claude Code session, or a second session on the same
  app, has a different admin secret and can't run it (turbo says so, not `ELECTRON_BUSY`). Killing the resident host
  (Claude's shell can) closes the debug pipe, so that window quits without its unsaved-work prompt. Your own instances
  aren't affected.
- The card's layout needs a live check.
- The screen reader can't press the cursor pause controls. Use a hardware mouse click, or Space, Return or Enter on the
  highlighted row. A paused cursor host is replaced once. If that fails, start a new session.

## Only on the ChatGPT engine

These apply with `SLEIGHT_RUNTIME=engine`, or when sleight falls back to the engine. It runs on macOS with Apple Silicon only:
the helper that clicks and types comes only with the Mac ChatGPT app, and there's no ChatGPT app for Linux (checked
2026-10-04, Windows unchecked). It refuses terminals (Terminal, iTerm2) and OpenAI's apps (ChatGPT, Codex, Atlas and
their betas). [A setting](settings.md#driving-apps-the-engine-refuses) lifts that.

### Stops and refusals

- "The page or window changed" stops the rest of a call, or "element N changed since you read the window" stops a click.
  Claude reads again and retries. Splitting is limited: only plain action statements split after a dialog's OK, `.catch()`
  calls still stop, and a read between a menu click and the next action stops the call at the menu.
- A menu or navigation by key (Cmd+Down in Finder) may stop the rest, because the engine's own key presses reset macOS's
  HID idle time (`typeText` 3 of 3, `pressKey` 3 of 3 right after a click, 0 of 4 after another key). A dialog-close
  continuation also requires that there was no input since the document was last read, so keys sent after that stop it,
  and it stops when a second window has the same title and URL, the dialog's identity couldn't be read, or a palette
  closed by a button can't be shown gone. Escape closes rarely continue. None of these has run live.
- "A bundle ID and full window header are required": have Claude send the `cua.getApp` line the message gives.
- Cmd+T then typing stops in Safari (36 of 36 chains inside Codex, 19 of 19 in Claude Code, 2026-10-19). The fix is untested
  live, and Safari's toolbar New Tab button still stops. After a tab continuation's Return a window whose title never matches
  its header waits 1.5 s (Firefox).
- A refused element number also follows an action that rebuilds elements (a date picker after its first date, seen once in
  Firefox). Claude reads again, and that window then reads before each numbered or named action until three pass, about 50
  to 400 ms each. Menu choices invalidate numbers too, and partial trees or missing numbers refuse, sometimes needing a reread.
- An element inserted right before the target at the same depth still stops the renumbering guard.
- Popover stops: a popover root without a title stops, and a lease held by a dialog that closed between calls can stop too,
  as can a never-saved document (no window identity). A window titled Untitled that a click brings forward passes the guard,
  so "Don't Save" can end up in another Untitled window. The helper quits after about 20 s idle, which may refuse an identity
  read after a long gap (not seen). A standard window counts as covered only if its app's process was known when read.
- A key call whose window comes back retitled can skip the window note when it shouldn't, when another window's tab strip
  matches. Only Firefox's strip is tested.
- "Input lease:" errors need a reread. `select_window` can't recover a stale pin, and `{windowId}` costs a helper call each
  time. A native identity the engine can't confirm warns at first binding and refuses after a bind. Restarts, cover roles,
  `getState`, dialog ambiguity and mixed filtered reads and actions refuse recovery. Cross-window drags need identity unless
  no observer starts.
- A recovery after a quit app may check too briefly (600 ms) on a loaded Mac, and then refuses with the usual advice.
- `select_window` and `getApp`'s `window` option answer "found 0" for a Chrome window, or any window with a web address,
  on the ChatGPT engine. Use `getApp({windowId})`, or Glide.
- A call with `await` missing on a failing action used to end the JavaScript session. The guard now reports which action
  failed and refuses an action that's neither awaited nor last. A kernel restart ("state was reset after inactivity")
  drops handles, and sleight restores `tab` and `b` only for calls it can parse (87 of 403 recorded browser calls,
  21.6%, aren't tracked).
- A key call over Return with `SLEIGHT_GUARD_LIGHT_RETURN=1` (off) waits 250 ms where the settled read waited about 400 ms,
  so a late alert or sheet can be missed.
- `open_file` approval can leave sleight's panel up after a lookup or lease failure. The answer grants nothing.
- A read before typing waits 700 ms once, and Cursor's gaps of 3.9 to 10.9 s can still trigger a miss notice.

### The engine and its helper

- The first read of an app takes a long time (29.475 s for Calculator, 27.683 s of it inside the engine). Wait, and run
  `sleight --doctor` if it keeps failing.
- "native pipe closed before response": the engine's service segfaults now and then (4 times, 2026-10-05 to 10-11) and is back
  in seconds. sleight resends a read once, never a call with actions. Concurrent `getApp` calls on a new helper can crash it,
  and whether sleight's spread resends prevent a second crash isn't measured.
- Every `cua.getApp` times out (`-10005 timeoutReached`): restart ChatGPT (it happened for about 25 minutes on 2026-10-04).
  sleight checks first that the app and another app answer Accessibility. A busy Mac can miss the 0.5 s check, so it probes
  again for 3 s before calling an app hung.
- "Sky Computer Use service startup request failed": run the `launchctl remove` command that the doctor and the failed call
  print (a stale launchd job).
- Text outside printable ASCII is refused by `typeText` (9 of 9 trials garbled accents and emoji, 2026-10-31). Ask for a
  paste. A secure field asks you to type it, and unknown focus needs a reread.
- A ChatGPT update can break it. Run `--doctor` first.
- sleight's copy of the engine docs stops if the engine's documentation bundle is unreadable or changed. The trace and the
  doctor report it. Restore a readable bundle and restart the engine.
- After you change a switch that alters the tool list (such as `SLEIGHT_APPROVAL_SCOPE`), calls can say the engine's tools
  changed. Start a new session. sleight also answers a new session's handshake from a cache, so a changed engine with the
  same version can keep old instructions until you reconnect. If the engine's initialize fails, every call fails.
- The engine can't see menu bar icons or notification banners, so use `menu_bar` and `notifications`. An open menu shows
  on screen and takes the keyboard until sleight closes it. SwiftUI-window icons are clicked for real, and unlabelled
  controls get names such as `Button 3`. A menu-bar-only app also times out on `getApp`.
- macOS takes an app name, path or bundle ID for `getApp`, not a window ID. A same-title replacement window can't be
  detected. A button that swaps to a look-alike document keeps the old binding.
- The engine's software cursor can stay on screen after a turn. Close the Claude Code session.
- The engine keeps two keyboard event taps until its process exits. `/sleight stop` leaves the shared computer-use helper
  running.
- On macOS 27 a capture adds a "Window" dialog with a `WindowSharingSessionButton`, and Open panels belong to another
  process, so focus can't show when the panel is ready. Whether the added dialog affects sleight's window checks is
  unmeasured.
- A tree Claude prints with `.slice` becomes the window's baseline. The next read then lists the cut lines as added.
- The `{ pixels }` scroll distance in the engine's tool description is refused on macOS. One wasted call, nothing sent.
- Calculator's guard read after Escape took median 413 to 437 ms (29 to 48 ms idle).
- A call reports only the last engine call's run time, not the sum.
- Every read of one app can time out. It happened to TextEdit after an AppleScript `close every document saving no`,
  which left an orphan "Save Panel Accessory View" (2026-10-06), and to Helium with about ten windows (30 and 60 s,
  2026-10-11). Neither cause is known.
- A clock jumping forward can refuse a call for up to 5 s. A late cleanup of an engine that failed to start could end the
  turn of its replacement (forced in a test, not seen live).
- sleight's shorter `js` description hasn't matched the engine's text since 2026-10-16, so Claude reads the engine's
  description. A shorter text of sleight's own lost its A/B and is gone.

### Drags, hover and pointer

- `drag` says the window is covered, or a drop does nothing: uncover the window, or use `app.drag`. A covered window passed
  0 of 3 TextEdit moves against 3 of 3 uncovered, and `app.drag` moved a pawn (1/1) where posted drags went 0 of 2. It moves
  a covered endpoint to an exposed point in the same element (rows, cells, buttons, text, childless groups or images), and a
  web row with children often refuses, as does a fully covered row. In Firefox it put a list in order
  in 6 of 6 runs on the ChatGPT engine (2026-12-27). A banner over the point makes it refuse, so wait about 5 s and retry.
  System overlays (the Dock backdrop) are skipped only for macOS's own agents.
- Anything moving your real pointer in the app interrupts it, another agent in the foreground included.
- A foreground drag takes your focus, so it waits for 2 s without input (up to 10 s) and stops if you type. It uses a private
  macOS API (`CGEventSetWindowLocation`) that a macOS update may break.
- Text moved by Accessibility comes out plain (3 of 3 bold red words). Differently formatted text takes the posted drag
  in one window and refuses across windows. Safari's web text areas ignore Accessibility writes (1/1), and moves across
  windows there refuse.
- In a full-screen or Split View Space, drives in the background are on another Space: clicks and typing reach them, `app.drag`
  answers `noWindowsAvailable` and reads timed out (8 of 21 runs failed). Leave full screen for drags.
- `deliveryVerified: false` on a non-text drag doesn't mean it failed, since `drag` verifies text only. Claude may use the
  shown image's coordinates instead of the original's, though the result says which frame it read.
- `hover` moves your pointer and uses a rectangle capture. It refuses a window spanning displays and any window in front of
  the point, including the two system windows above.
- A text drag result can take up to 5 s longer for its changed-lines read, and doesn't add anything without a prior full
  tree.
- A full-screen screenshot layer (`screencaptureui`) left up made every drag target read as covered. Quit it.
- A close shortcut can skip its last read on matching process identity with no windows or modals. Delayed Save sheets
  still need live checks.

### Approvals on the engine

- An unattended Codex or T3 Code run can be approved for you. In Codex's full-access mode and auto-review, and in T3
  Code's Codex threads in full access, the host can allow an app for the session without you on the ChatGPT engine path.
  That is the only question sleight sends them as a form ([which hosts](other-hosts.md#who-answers-a-form)). Unit-tested in
  12 host setups, not seen live.
- A person at the Mac who hasn't touched the keyboard or pointer for 120 s counts as away, so on the ChatGPT engine an app
  card ends the call instead of waiting (T3 Code's Claude threads wait).
- On the ChatGPT engine, a saved app is recognized by bundle ID and nobody checks its signer, so another program with the
  same ID opens without a question. Glide checks both.
- On the ChatGPT engine, a saved app still needs your answer for `select_window` and for a request whose risk the engine
  doesn't state.
- In a T3 Code Claude thread, a yes on the ChatGPT engine is saved with the signer of the app's listed copy, and nobody
  checks the running one. Measuring it took 0.07 s for TextEdit, 4.8 s for Chrome and about 27 s for Xcode, once after
  each restart of the thread. Tests only.
- Login and sign-up: on the ChatGPT engine, Haiku 5.5 stopped before Create account in 18 of 24 requested sign-up runs
  (2026-10-19). A sign-up your message asks for, naming the username or email and password, is now confirmed
  (`SLEIGHT_RS=0` restores the old wording). The live A/B has not run.
- After a plain native alert, Return or a click is sent if the consent reread reports a known AX failure or timeout (3
  offline cases), so a cookie dialog appearing meanwhile can receive it. Live behavior is unverified. A label line spelled like the
  engine's window header is skipped, so consent wording on that line alone is missed.
- A model-forged `turn_ended{sleight_stop:true}` can stop its own engine and turn, never your Stop.

### Browsers on the engine

- `tab.drag` doesn't drop on an HTML5 target aimed at the center (0 of 14). Aim 3 px inside the edge nearest the source (6/6).
- After `tab.click` on a download link, every later download in that tab times out. Open a new tab, or use turbo's
  `download` step.
- The page's `evaluate` is read-only. Tabs open one at a time (0.9 s alone, 1.3 to 2.9 s with six sessions, a median of
  4.8 s with 13).
- A popup a page opens from its own script can take the screen, since sleight keeps the page's own click for inline handlers,
  `window.opener` links, downloads and scripted opens.
- A sign-in popup in Safari may not be recognized as part of the task, and Claude may stop there. Safari keeps a hidden
  window, and Glide doesn't show the pop-up line there.
- Safari ignores `setValue` on a range slider. A `setValue` on the Address combo box could put the text into the next field
  (5 times in recorded runs). Glide now clicks a combo box in a Safari page first, which hasn't run live. sleight names the
  field that got the text. Check it.
- An item of a menu the page draws gets a pointer click. If it's scrolled out of view, scroll to it first.
- The payment check doesn't cover tabs driven through the ChatGPT browser extension (`cua.getBrowser`, `createBrowserTab`), and
  their native input is refused. It can't verify which URL field belongs to the page, so cards show an unknown site, Allow
  once asks again on retry, and the browser's confirm asks again. Finish those payments by hand.
- The offscreen-row note needs the engine's role words to match and rows to match one for one, and hasn't run live. It covers
  lists and tables, not a control below a page's fold.
- Chrome and Helium both report as "Chrome" in `listBrowsers`.
- Firefox new-tab recovery can need a standalone `cua.getApp`. Form and first-window guidance stays off. A title match alone
  can't prove the browser profile.
- Safari overflows: hidden duplicate numbers still refuse.

### Clipboard on the engine

- sleight can't snapshot unreadable formats, file promises or more than 64 MiB before Copy or Cut, and macOS has no
  atomic restore, which means a failed Copy leaves the new data. It doesn't check whether a native Cut took effect.
- An app that reads the clipboard late gets the restored one.
- If sleight's clipboard worker crashes, your earlier clipboard can be left in a file on disk. sleight deletes it at a
  later start, once it is 10 minutes old or the Mac has rebooted. A concealed item, such as a password manager's, is
  kept in memory only and is lost in a crash. Backup exclusion and erasure aren't guaranteed. Google Sheets, Notion and
  iframe editors are untested.

## Only on Windows

[Windows support](windows.md) is in preview. The trials below used earlier builds.
We haven't fully tested the Windows driver in 2.0.

### Windows driver

- Input is refused when you touch the Mac or PC: any input within 500 ms counts as you while the target's process is in front
  or under the pointer. Keys can't be told from pointer motion. Move the pointer away, or stop typing over the target.
- Calculator, Settings and Photos, and other packaged apps hosted by ApplicationFrameHost, are refused
  (`HOSTED_APP_UNRESOLVED`), and so are frame and CoreWindow windows. No link between frame and CoreWindow tested so far
  survives forged or reused windows. Photos is unmeasured. A person working in such a frame doesn't stop sleight acting on an
  ordinary Win32 window.
- A control may be missing from a read (`partialTree: true`), when a child has no usable `ControlType` in Explorer on Server
  2022. Its children are skipped. A missing type on the root stops the read.
- A click on a same-depth overlap refuses, and shallower overlays can be chosen instead of the button. Post-read popups are
  unseen, so read again after window changes.
- Chords need one matching UI Automation accelerator, except Alt with a printable mnemonic. Shift+Tab, Ctrl+Left and Alt+F4
  have no general fallback. Standalone Alt refuses, and Alt plus a letter needs a matching AccessKey, which probably most
  browsers lack. Edit, Document, Text and Pane refuse named clicks, and scroll never borrows an ancestor's pattern.
- A live Name change refuses with `STALE_ELEMENT` even if the control still works. Paste and `typeText` cap at 4,000 UTF-16
  units, `typeText` sends newline as Return (which can submit), other window classes and C0 or DEL characters refuse, and an
  uncertain delivery needs a reread.
- Copy and Cut keys and labels refuse. An app action can still overwrite the clipboard before `CLIPBOARD_CHANGED` reports it,
  and a late write after your own typing is missed. Rich content can't be copied. The clipboard guards have 0 live runs.
- A renamed browser with its version resources stripped, or an Electron app showing a web page, passes the browser
  policy, and site limits don't bind the driver. Lookups by name still refuse.
- A driver killed within 300 ms of a cancel can leave input held, with no `delivery=unknown`.
- Escape stopped typing in 10 of 10 trials, once reporting `PERSON_TOOK_OVER` instead of `USER_STOPPED`.
- Windows 11 Notepad typing stopped with `IDENTITY_CHANGED` after 191 units in 5 of 5 tries on an old harness, 0 of 3 later.
- After 24.9 days with no hardware input, the driver refuses `person-unknown` until someone types.
- Hook removal can give up after 3 rounds (`hook-unhook-exhausted`), a window handle reused on the same thread can be
  missed, a root over 4,096 retained members refuses `TARGET_UNAVAILABLE`, and a desktop switch revokes the binding. Approval
  covers the whole app. The false-refusal rate and check costs are unmeasured.
- `foregroundChanged` compares only before and after. Approval keys use the executable's creation time and size, not a
  content hash, so a same-size replacement can keep its approval.
- Screenshots may be white or partial and still count as nonblack. Apps can bring themselves forward (`tookFocus: false`
  covers only focus sleight asked for), and Service and SSH sessions may lack the interactive desktop. The consent card
  is 570 px wide at 96 DPI and 950 at 144 DPI.
- The first use can stall or be unavailable for the whole session if something reads the new executable while it moves
  into the cache (8 of 8 on Server 2022).
- Only `C:\Windows` is supported, Node 25 or later is needed (discovery still accepts 24, which the worker refuses), updates
  replace the manifest edit, and browser turbo refuses. Native timing, clocks (up to 250 ms apart) and Russian layouts need
  the VM. Accelerator labels use US virtual keys.
- The shell guard misses some PowerShell launcher spellings (`pwsh -ec`, `-com` prefixes), opaque scripts, computed names and
  `cmd /c"start x"`. On an unreadable platform it checks both shells, so a bare `start <file>` is refused.

### Windows cursor

- Cursor support hasn't run on Windows. C# compilation, PowerShell 5.1, pipe ACLs, focus, click-through, capture
  exclusion, mixed DPI and ARM64 need qualification.
- A listener from an elevated shell is refused. Start it from a normal shell.
- A Node path through a reparse point (nvm-windows, fnm, Scoop) is refused. Use a regular Node 25 or later install.
- The cursor stays off when `hand.json` is unsafe, and `hand on` or `off` replaces an unsafe file you own. Failed starts back
  off 1, 5 and 30 s, then stop. Cold start and the first compile are unmeasured, and a policy blocking PowerShell or
  Add-Type refuses startup.
- Pipes check the name only, pre-publication connections can fill 16 slots, and processes of the same user are outside the
  protection. The example character may show a pink fringe.

### Windows settings confirmation

- With 0 Windows runs of the person gate, an agent can open a fresh `wt` tab, wait 10 s and pass the ancestor walk. Windows
  Hello or the password is the only control for high-stakes changes. Forms that only remove access or change looks have no
  age wait, and the five restricting commands (`hand off`, `turbo off`, `turbo app off`, `permissions block` and `revoke`)
  fall back to TTY and agent-marker checks without the in-box compiler.
- Synthetic input counts as presence, so a session can look attended with nobody there.
- The password fallback can accept a cached, stale password offline. Qualification needs local, Microsoft and domain accounts.
- The turbo-host guard refuses some ordinary commands (checkout paths, local app data, wildcards in hinted paths, `cmd`
  substitutions, encoded PowerShell, `turbo.json` when a POSIX PowerShell command names sleight) and misses relative
  globs such as `./turbo-h*`, names built from pieces, aliases made in an earlier call (`subst`, junctions), script
  files and piped commands. It's a courtesy barrier. Windows Hello and the helper hash are the controls, and a same-user
  program can replace the helper. In probes, 92 of 100 attacks and controls refused, and `pwsh-preview` and Unicode
  dashes passed.
- Claude Code's write guard passed its Windows path cases with synthetic metadata on macOS only. Codex has no mod hook.

### Windows browser gates

- Browser startup refuses. The gate has only mocked tests, and nothing has compiled its C# or run it on Windows.
- Consent takes mouse and keyboard hardware only. Touch, pen, on-screen keyboards, voice and injected keys refuse, and a
  Precision Touchpad may need an external mouse or the typed word. Switch off the IME first. A UI Automation `SetFocus` blocks
  keys until you click the card. It arms after 500 ms. These follow the source and haven't been tested in a guest.
- Endpoint security may flag the desktop-wide hooks. A removed hook refuses until the card expires.
- The browser check verifies the disk signature with revocation off, not the live image, and doesn't stop same-user code in the
  browser. Private files need a fixed local NTFS volume: ReFS, mapped drives, SUBST and `~` paths refuse, and ownership
  isn't repaired.
