# How turbo's click seal and closed shadow roots work

Design notes moved out of [known problems](../known-problems.md#browsers) on 2026-12-24. The limits a person meets are
listed there. The measurements are from 2026-10-14 and 2026-10-15.

## Enter and Space

- Turbo v3 sends Enter and Space (and Shift+Enter or Control+Enter in a text field) through the page keyboard inside the click
  shield: a hook registered before page scripts is armed with the checked element and its form (action, method, target, enctype,
  default submitter and its formaction and formtarget) before the key goes out. The whole seal must match at the first keydown; from
  then on only those routing facts must, so a handler that disables its own button or changes its label is not a veto. The hook cancels
  any keydown, keypress, keyup, click or submit that lands elsewhere or after the routing changed. The key goes down and up in two
  halves. The other frames are locked, and a deny lock is also put into every document created while the key is in flight, before
  the page's own scripts (a page-session script for frames in the page's process, a script the CDP filter puts into each frame in
  another process before resuming it; Playwright's `addInitScript` is not used, because it also runs at once in a document that has
  already started). A frame in another process (a cross-site or sandboxed iframe) is reached through the filter's own session for
  it, not through Playwright, which often never attaches such a frame. The filter sends the port guard, the child auto-attach, the
  hook script and the resume as one burst, because one extra round trip before the resume of an iframe's first target left the
  frame unattached in 3 of 3 runs, and it turns the Page domain on before adding the script (without it the browser took the
  script and never ran it). It sends `Target.setAutoAttach` once per session, to a page from its first session only, and answers
  a caller's repeat without sending it. Chrome drops the pending load of a cross-site frame nested in a cross-site frame when
  a second one arrives, and the page then stayed "interactive" with `browser_open` waiting its 3 s (22 of 24 loads at depth 2, 23 of 24 at
  depth 3, and `page.goto` on an open depth-3 page hung in 5 of 20; now 0 of 24, 0 of 24 and 0 of 20). The key asks each frame's hook for its tree (the same-origin windows below it, each with a hook
  id and the child count from a getter captured before the page's scripts), a frame reached by two routes counts once, and the key
  goes only when every child the windows count is reached and every hook was there at the start of its document (a hook put in
  later sits behind the page's own listeners, and such a frame paid in 9 of 36 presses in a repro before the check). A
  script-created frame whose first navigation is same-origin reuses the window of its empty document, where the commit leaves the
  hook's listeners registered but dead, so between the halves the key waits (up to 400 ms) for such a navigation to commit and puts
  the listeners back in every frame. The hook also puts them back after `document.open()`, `write()` or `writeln()` on a loaded
  document. The outcome says "the key may have activated; read the page" when something was cancelled, because events before the
  cancelled one were delivered. Enter and Space also go through the click path's popup handling. A link or form that would open a
  new tab opens in the background, and a flip in the page's own click handler is cancelled and rerouted. Once the key's click or
  submit has passed the shield, a later key release is only checked against the field it should reach, since it has nothing left to
  activate and the flip is already handled. Measured on 2026-10-15: 0 payments in 48 inserted-frame presses, 32 same-site navigations,
  24 re-pointed frames, 40 frame-focus presses, 72 cross-site presses with a keyup payer and the document.open repro, and
  the key goes through on 48 of 48 first presses on six ordinary pages with cross-site, nested, lazy and sandboxed iframes (it was
  25 of 48). A keydown handler that changes the default submitter's name or value or a hidden input of the form is vetoed, since
  the seal includes them. The hook's replacements of `addEventListener`, `Document.prototype.open`, `write`
  and `writeln` and of the other natives it wraps keep the native's name, length and `toString` text (through a replaced
  `Function.prototype.toString`), and are methods without a `prototype` property. Every call the key path makes to a
  hook carries a one-use proof and opens the signed answer, like the click path; the script that locks each new document uses one
  proof for the whole key (each document accepts it once) and its answer is not read, so a lock that did not take shows only in the
  later surveys of each frame's tree. A script-less sandboxed frame (a sandbox without `allow-scripts`) fires no listener, so its lock
  is nominal: nothing in it can run, and the key goes through (6 of 6 with the sandbox frame in the key bank); a native form
  submission from such a frame with `allow-forms` and an autofocused field is not vetoed, and we have not tried it. Known gaps: a page can still run a capture listener ahead of the hook on a reused window if it gets
  `addEventListener` from a realm the hook never ran in (a script-less sandboxed frame), registers it before the hook restores its own,
  and creates and focuses that frame in the roughly 1 ms between the last restore and the key release (not tried); a frame with no
  hook from the start of its document (a popup that had loaded before sleight adopted it) makes the key refuse with the engine path.
  A frame that never loads is covered by its empty first document and does not stop the key. A frame
  whose hook cannot be reached within 1 s makes the key refuse with the engine path; Enter on a button
  that opens a modal and focuses inside it, or an inline editor that removes itself on Enter, activates but reports "may have
  activated" because the key is released on another element. A key release that reaches an empty page (the button disabled itself) is
  cancelled without a report. A div, span or custom element with role=textbox (most chat composers) is refused for every key on this
  path when CDP says it hosts a shadow root (a closed one could hide the real receiver), and takes the key when CDP says it hosts none
  (see the closed shadow roots section). The refusal tells the model to use the engine path. Text with a line break typed or filled into a
  single-line input is refused (Chrome submits the form on a bare line break). A textarea takes it. Keys outside a short list
  (Enter spellings, Space, Tab, Escape, arrows, Home/End, PageUp/PageDown, Delete,
  Backspace, F1-F12, one character, with modifiers) are refused on this path; Alt, Meta and other chords with Enter or Space are too.

## Popups, the hook and the click seal

- Turbo v3 reports a new-tab link click as unconfirmed when a same-origin window it can get at has a `preventDefault`
  that doesn't reach the hook: a window handle that stayed unhooked or whose `Event` the page replaced. Hooked iframes, openers
  and `window.open` handles forward `preventDefault` and a `returnValue = false` cancel to the clicked page. A window's first
  document gets the whole hook (not only `preventDefault`) before `open` returns, so a function the page saves from a handle
  is the hooked one. That install runs `eval` in the new window on source text containing the hook's key and secret, built
  inside the hook from natives it captured. On a page whose content security policy blocks `eval` it fails,
  only the forwarded `preventDefault` remains, and natives saved from such a handle are not hooked.
  Script-started openings (`a.click()`, `form.submit()`, `requestSubmit()`, `dispatchEvent` of a click, in the page, in a
  closed shadow root or from another frame's natives) are held, not opened in the background, and the result says so.
  Enter (every spelling) on a focused link opens it in the background. Enter on a link whose address sleight can't check
  (credentials in the URL, `about:blank`, `mailto:`) and Enter in or on a form that submits to a new tab (decided from the
  form's elements and the control's own `form` and `formtarget`) are refused, because Ctrl+Enter doesn't submit a form
  and a plain Enter would raise the tab. A click on the same link still works.
  A synthetic click with Shift, Ctrl, Meta, Alt or a non-primary button (an `auxclick` too) on a link, an image-map
  area or a submit control is held wherever it is, including inside the agent's own click, because the browser takes the
  new window, tab or download from the event itself. A synthetic click that can't be cancelled is held on a new-tab link too.
  A link or form that a listener changes after the hook decided it was plain (`a.target = '_blank'` in the link's own
  click handler, or `window.name` renamed so a named target stops matching) is caught for the agent's click and for Enter.
  A change made before the click happens (in a `pointerdown`
  listener) is stopped by the dispatch guard instead, and the result reads "page changed during the click". The hook cancels a
  changed link and opens it in the
  background. It cancels a changed form and the result says so. A script-started click, `requestSubmit()` or
  `button.click()` (outside the agent's click) is cancelled while it is dispatched if a listener re-aims it through
  `window.name` (also a frame's), a `target` or `formTarget` property, `setAttribute` and the other attribute methods
  (`removeAttributeNode` too), an `Attr` value, `nodeValue` or `textContent`, `setNamedItem`, or by removing the frame a target
  named (`remove`, `removeChild`, `replaceChild`, `replaceWith`, `replaceChildren`, `innerHTML`, `outerHTML`, `textContent`
  of its parent, `document.open`), from this window's natives or another hooked window's. A frame or window created inside the
  listener asks the windows above it, when its hook installs, whether a script click is in flight. Re-aiming it by adding a
  `<base target>` element (`append`, `insertAdjacentHTML`) is not seen: the tab comes to the foreground and the result says
  it probably did. A frame that changes its own `name` attribute doesn't rename its window, so that is not a flip.
  An SVG `a` is a link whether its address is `href` or `xlink:href`; every hold above covers it, and the seal includes the
  `xlink:href` value. The hold selector matches an `href` in any namespace, so an HTML `a` with a namespaced `href`
  (which the browser doesn't follow) is held as well.
  A hold made by a frame's hook is counted by the top window's `take()`, which asks each frame below it with a signed call. The result reports it.
  Found 2026-10-14 (AD1); the modifier, name and attribute cases 2026-10-15 (pop round 4); SVG links, the remaining writers and frames created in the listener 2026-10-15 (pop round 5).
- When a page opens a tab outside the dispatch of an agent click (a script click that flipped, a timer), it has no
  background modifier, CDP doesn't say which tab is active, and sleight can't put the previous one back. The result says
  the tab probably took the foreground, with the reason: this click had no modifier, or the page opened it after the
  click. The click's result waits up to 1 s for a tab whose opening sleight has already heard about to finish being admitted. A
  page that opens a tab through an unseen `<base target>` flip 300 ms after the click put the line in that click's own result in
  18 of 20 runs (14 of 20 before the wait), and in the next click's result in the other 2 (20 of 20 by then). A tab that
  arrives after that, with no opening heard yet, waits for the next click. Measured 2026-10-15 on the pinned Chromium: a tab made with `Target.createTarget` in the background reports
  `visibilityState` `hidden`; once `Emulation.setFocusEmulationEnabled` is on for it (Playwright sends that for every page it
  attaches, and sleight's install does too) it reports `visible`, and `Page.screencastVisibilityChanged` says `visible: true` for
  a background tab. In the test bank every tab, background or not, reports `visible`. No CDP signal separates the tabs,
  so the report comes from the click and from popups that no click's settling accounted for.
- A page can raise a window it opened from another origin by calling `focus()` on the handle, an OAuth "Sign in again"
  button for one, and sleight can neither stop nor detect it. Measured 2026-10-15: the opener's `w.focus()` on a cross-origin
  popup made it the active tab (the test bank reads the browser's own tab list). The popup's own document, with the
  hook installed and `focus` wrapped, saw no `focus` call and no `focus`, `blur`, `visibilitychange`, `pagehide` or `resize`
  event, the same as the control without the call, so no code in that document can see it. The opener's `w.focus` is
  the browser's cross-origin accessor, so replacing `Window.prototype.focus` doesn't reach it, and returning a wrapper from
  `window.open` would break `event.source === popup`. In the browser, `focus()` on a window the incumbent opened doesn't need a user
  gesture, so no gesture check helps, and CDP has no command that refuses or reverses it. Calling `Target.activateTarget`
  on another tab afterwards would need to know which tab was active, and CDP doesn't say. Same-origin windows run the hook,
  whose `focus` does nothing for a top-level window. After every click and key press the result lists the tabs the page opened
  from another origin that are still open ("can be raised to the foreground by the page, and sleight cannot block or detect that").
  It lists them whether or not the page called `focus()`. A window opened with `noopener` (the default for a `target=_blank`
  link) or one that dropped its opener gives the page no handle, so it isn't listed.
  The list costs one `Target.getTargetInfo` per listed tab per click. Measured 2026-10-15 with one and three such tabs open
  (25 clicks, median of the last 20, two runs each): 624 to 633 ms against 625 to 632 ms without the list, inside the noise of the 600 ms observation wait.
- In turbo v3, the popup hook is a random window property, frozen and non-configurable, and every call to it
  carries a one-use proof made with a per-registry secret. Its answers are signed with the same secret. A page that
  replaces, deletes or redefines the property, calls `off()`, or replaces `window.eval` or `Array.prototype.slice` to
  read or forge what Playwright carries (40 real-browser cases in `hook-key.real.test.mjs`) cannot switch the hook
  off, steer a request, or get a foreground tab. The proof code doesn't read anything a page can redefine: the secret is
  injected as byte values, and no typed array length, prototype method or Math function is called after install
  (round 1 read the secret through `%TypedArray%.prototype.length`, which a page could redefine to copy it). It can read the proof off an evaluate argument and use it first, which
  fails that one click closed ("preparation failed"), so a page can stop turbo v3 from clicking anything on it. The hook
  also reads its globals from copies taken before page scripts, so replacing `window.Element` and the rest changes
  nothing; replacing the prototypes behind them (`Element.prototype.localName`, `Set.prototype.has`, `Array.prototype`
  methods) is still unmeasured outside the swap shield, which reads only natives it captured. A same-origin window the
  page opens keeps the opener's key and secret, so a page that plants a property at that key before the hook installs
  makes the install fail, and that tab is not adopted. The source for a handle's first document goes to that window's `eval`
  once, and only if the window is not hooked yet. A same-origin window the page controls, never opened through the hook and
  without a hook of its own, could replace its `eval` and read the key and secret from the source. We built no such page. Found 2026-10-15 (AD1 pop round 2).
- Before a click is sent, turbo v3 seals what the click activates and arms every other frame as foreign. Trusted input that no longer matches the seal is cancelled. Limits of that check (AD1 swap rounds 3 and 4, 2026-10-15):
  - A frame on another site has no hook, because the registry's script is on the page target. The shield skips it, and a click that ends up in it is only reported afterwards, by the landed check.
  - A same-site frame that answers "no hook" fails the click before it is sent, since a page can fake that answer. The result says to use the engine browser path. A popup's child frames that began before sleight adopted it get the hook installed at adoption. A frame that can't run scripts (its iframe's `sandbox` attribute, or an ancestor's, lacks `allow-scripts`) doesn't fail it. The registry's script runs there but no listener ever fires, so arming it returns false (or the hook is absent), and nothing in the frame can run page code or forge an answer. The attribute is read from the parent's side in the utility world after a frame gives either reply. A page can change the attribute after the frame loaded, which skips that frame like a cross-site one (the landed check reports it afterwards). A frame sandboxed by a CSP `sandbox` header, with no attribute, isn't recognized and can fail the click closed (measured 2026-10-15: `<iframe src>` to a response with `content-security-policy: sandbox`).
  - A click handler registered after the last guarded event can still change the page, and `form.submit()` or `fetch` from a key handler can't be vetoed.
  - A frame the browser creates or navigates between the last confirm and the press arms itself from its parent's state when it is same-origin. One under a cross-origin parent can't.
  - A foreign shield that can't be released (the frame stopped answering) keeps cancelling trusted input in that frame until its hard cap, about 25 s.
  - A frame with a hook that doesn't answer within the timeout fails the click before it is sent. Not measured on pages with many slow frames.
  - The digests from the rules' read go to the hook as an evaluate argument, which a page that replaces Playwright's machinery can alter, so `expect` can miss a swap made between the seal and the rules' read. The press-time check still compares the whole seal.
  - The runner without a v3 context (`act.mjs` alone) reads the element before the seal and has no digest tie.
  - Background-tab timer throttling of the 40 ms fallback in `settle()` is unmeasured (it needs a headed window).
  - On 12 ordinary pages, 8 fresh clicks each, 64/96 clicks went through the first time and 96/96 after one retry. The pages that cancel the first click (four of the 12) change the checked element on mousedown or in a focus handler, or replace it on its first pointerover or the next frame. A scroll-spy page with a button 3,000 px down reported "Trusted turn or target evidence is unavailable" 8/8 on 2026-10-15, before and after round 4. We haven't found why.

## Closed shadow roots

- Controls inside closed shadow roots (refs `s1`, `s2`) take click, check, uncheck, type, select and key presses through the same
  pinned-node path as other refs. They resolve from the snapshot's CDP backend node into a Playwright element handle, which depends on
  the pinned in-process Playwright 1.64.0 internals (`closed-handle.mjs`). A Playwright upgrade can break that handle; the failure is
  the message "Closed-root actions need the in-process browser connection", and `tests/direct-browser-closed-handle.test.mjs` shows it.
- `browser_fill` on a closed-root combobox, listbox or reorderable list can't search for its options, because Playwright locators can't
  enter a closed root. Use `browser_act` click on the option refs from the read. Not measured on a real closed-root combobox.
- A key press on a closed-root element that isn't a button or an input needs CDP's answer that the element hosts no closed root itself.
  Without that answer (the node was resolved some other way) the press is refused, because a focused closed host looks the same as its
  inner receiver from the page.
- A key press on a light-DOM div, span or custom element asks CDP the same question and goes through when the node hosts no shadow root.
  It costs one extra CDP call, and only after the page-side proof refused. Measured on a `div role=combobox tabindex=0` (arrow keys
  worked) and on a div hosting a closed root (refused), 2026-10-15.
- A key press in a cross-origin iframe is refused for closed-root and light-DOM refs alike, because focus can't be proved up the frame
  chain from inside the child (1 closed and 1 light fixture, 2026-10-15). Clicks and fills there work. Not measured in an
  out-of-process frame: the cross-origin fixture frame shared the page's CDP session.
- Payment terms (item, amount, payee) are read from the nearest form or dialog around the control, climbing from the closed root to
  its host. The text walk doesn't enter shadow roots, so terms shown inside a different closed root should not be read, and
  that Pay button should need confirmation even when the user's message names the exact payment (from the code, not measured).
  Measured on 4 fixtures: terms in the button's own closed form and in the page form beside its host were both read (2026-10-15).
  The final payment check (any figure above the requested amount asks) reads the same form. A closed card form with a 25.00 total
  beside the 18.00 amount asked even with the exact payment in the message. A div `role=button` in a card form asked for a click,
  Enter and Space (2026-10-15). A figure inside a different closed root is not seen.
- Closed-root controls go through the same safety layer as other refs (the click seal, the popup hook, the payment rules, the key
  shield). `tests/direct-browser-closed-ad1.real.test.mjs` runs 12 cases with a light-DOM twin beside each (2026-10-15). The pinned
  handle is the control itself. The seal is taken from that element, a ref can't be re-bound to another node, and a node the page
  removes fails the action as stale. An event inside a closed root arrives at the window's listeners with only the outermost closed
  host in its path. So the hook also listens on each closed root above the checked element and cancels any press, release,
  click or key whose path from inside the root lacks the sealed element. Measured: a page that slides a second button over the
  checked one in the same root on pointerdown gave that button pointerup and mouseup before this listener and nothing after, the
  same as the light-DOM twin. A keydown handler that moves focus to a sibling in the same root gave the sibling a keypress before and
  nothing after. A listener the page registered on the same closed root earlier runs before the hook's, and the hook can't be first
  in a root the page made. A change to an attribute inside a closed root (a link's or form's `target` flipped in the control's own
  click handler) is watched through that root too. Before 2026-10-15 a closed-root link flipped that way opened a foreground tab.
- A page that swaps the clicked control gives the new one zero events, closed or light. A swap on pointer arrival means the click
  isn't run. A swap on mousedown gives the result "page changed during the click". 4 of 4 fixtures, 2026-10-15.
- A protected field's value is removed from the rest of a read only when it has 4 or more characters. A value of 1 to 3 characters
  (a 3-digit CVV, a 2-character PIN) is hidden in its own row and nowhere else, so a page that echoes it elsewhere shows it. A
  value of 4 to 7 letters in a Latin, Greek or Cyrillic script is removed only as a whole token, so it still shows when glued to
  other letters or digits ("test" in "test1"). Before 2026-10-15 the value was blanked wherever its characters appeared, and "o"
  turned "Account controls" into "Acc[redacted]unt c[redacted]ntr[redacted]ls". Checkbox, radio and button values are not scrubbed.
