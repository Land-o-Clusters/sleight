<h1 align="center"><img src="docs/assets/sleight-icon-256.png" width="64" height="64" align="center" alt="sleight icon: two hands passing a mouse pointer, trailing warm and cool pixels"> sleight</h1>
<p align="center"><strong>Your coding agent clicks, types and drags in Mac apps while you keep working.</strong></p>

<p align="center">
  <a href="https://github.com/Land-o-Clusters/sleight/releases/latest"><img alt="latest release" src="https://img.shields.io/github/v/release/Land-o-Clusters/sleight?label=release&color=E8622C"></a> <img alt="license MIT" src="https://img.shields.io/badge/license-MIT-E8622C">
  <img alt="platform macOS Apple Silicon" src="https://img.shields.io/badge/platform-macOS%20Apple%20Silicon-3E4A56"> <img alt="status unofficial" src="https://img.shields.io/badge/status-unofficial-3E4A56">
</p>

sleight is an MIT-licensed plugin for Claude Code, Codex, Grok CLI and Cursor (install not yet run). Grok Bot uses its local shell. Ask it to work out a sum in Calculator or edit a document, and it operates that app in the background.

You need an Apple Silicon Mac. Glide, sleight's own engine, drives every app by default unless Turbo handles the browser. Install Apple's Xcode command-line tools. Install Node 25 or later unless the [ChatGPT desktop app](https://chatgpt.com/download/) supplies a compatible Node. ChatGPT is optional. You don't need a ChatGPT account or sign-in. sleight uses your agent's account or API access. If both the tools and a matching helper are missing, sleight falls back to the ChatGPT engine if installed. Set `SLEIGHT_RUNTIME=engine` to use the ChatGPT engine [by choice](docs/how-it-works.md#which-engine-runs).

<a id="install-validation"></a>

> [!IMPORTANT]
> sleight is unofficial. OpenAI and Anthropic don't endorse or support it. A ChatGPT update can break the ChatGPT engine path. The new install flow and setup in a fresh macOS user haven't run live. Install time and typical task cost are unmeasured. See [requirements](INSTALL.md#requirements) for tested macOS versions. sleight contains no OpenAI code.

<p align="center"><img src="docs/assets/demo.gif" width="900" alt="Claude playing macOS Chess against the computer through sleight, with the sleight pane logging each move"></p> <p align="center"><sub>Claude plays macOS Chess through sleight. Every move is a drag, and the action log on the right records each one.</sub></p>

<details><summary>October 2026 native benchmark, sleight 1.2.5 with the ChatGPT engine</summary>

<!-- hub:claim -->
sleight's own 9-task native Mac benchmark: 251.2 s total expected time. Claude computer use: 453.9 s.<br>
Expected time is mean time per attempt divided by the pass rate, estimating time to a correct result when failed attempts are retried.<br>
[Benchmark hub](docs/results/README.md) · [Interactive page](https://land-o-clusters.github.io/sleight/results/explore.html)
<!-- /hub:claim -->

</details>

## Install

```text
Install sleight from https://github.com/Land-o-Clusters/sleight and check it with its doctor.
```

Paste that into your coding agent. Follow [INSTALL.md](INSTALL.md) to find `bin/sleight-mcp` and run `--doctor`. If needed, run `sleight-mcp setup` yourself in Terminal to build Glide's helper. Grant your host app Accessibility and Screen Recording, then restart it. You handle app approvals, Chrome's optional debugging switch and any password prompt from the ChatGPT helper installer. You don't need npm. Stop sleight with Escape or the menu bar square (upper right if hidden).

## Where it runs

| Host | Install route and validation | Limits |
| --- | --- | --- |
| Claude Code 2.1.288 or later | [Plugin](INSTALL.md#claude-code). Native and app claims on 2.1.289. | A Stop in the Claude desktop app lasts the session. `claude -p` can't answer approval cards. |
| Codex CLI | [Plugin](INSTALL.md#codex). Calculator and TextEdit passed on 0.160.0 after first-call retries, fixed since but not rerun live. | Turbo needs trusted hooks and awaits a live check. |
| Grok CLI | [Direct MCP](INSTALL.md#grok-cli). Handshake on 1.0.13. Model and app tasks untested. | Turbo off. Results capped at 20,000 bytes. |
| Grok Bot (preview) | [Local shell](INSTALL.md#grok-bot). One live read passed. | Turbo off. Approvals wait in the menu bar glove ([limits](docs/known-problems.md#hosts-and-platform)). |
| Other MCP clients | [Stdio config](INSTALL.md#other-mcp-clients), tested with our own client. | Turbo unavailable. |
| Cursor | [Plugin](INSTALL.md#cursor), with marketplace install unverified. | Turbo unavailable. |

Only Claude Code has the action pane, status line and `/sleight stop` and `/sleight resume`. See [how to resume in T3 Code and other hosts](docs/known-problems.md#stop-and-resume).

Glide drives ChatGPT, Codex and Atlas behind the per-app approval card. The ChatGPT engine path refuses them. Terminals stay refused on both engines unless you [turn them on](docs/settings.md#driving-apps-the-engine-refuses), which also lifts that engine's refusal of those three apps.

## New in 2.0.0
By default, Glide remembers Don't allow until your next message or the end of the turn. Glide can open menus from menu bar icons and reorder web lists in Safari and Firefox. Chromium still lacks list reordering. [What's changed](CHANGELOG.md#v200) includes `app.run` (up to 32 steps per call).

### Upgrading from 1.6.8
[Update](INSTALL.md#update-and-uninstall) and check the host permissions above. OpenAI's helper grants don't cover Glide. Reinstall one routine or watch to replace the launcher that can delete a watch during an update. If you linked the Codex command, [run `link` again](INSTALL.md#codex).

Choose the ChatGPT engine for hover, Copy and Cut, saved-file backups and Undo, `SLEIGHT_ACTION_LOG`, `SLEIGHT_OUTCOMES` or `SLEIGHT_GUARD=careful`. See [payment changes](#safety) before shopping.

## How it works
The relay connects your agent to either engine and shows approval cards. Glide's JavaScript worker runs your agent's code. Its Swift helper reads Accessibility data and sends input, including in Safari and Firefox. Turbo drives Chrome and Helium directly over the Chrome DevTools Protocol with either engine. [How it works](docs/how-it-works.md)

## Safety

- By default, Glide asks once per app process per session. When both prompts appear, the first explicit answer on the host or Mac counts, even if the host answers automatically. Dismissing the host prompt can leave the Mac card open. [Always allow](docs/settings.md#approval-scope) is separate for eligible apps and notifications.
- Glide blocks known password managers, Keychain Access, System Settings, macOS permission and password prompts, Copy and Cut. Glide's helper is unsigned, so sealed settings only report changes. Any process running as you can edit the settings files.
- Glide can read plain fields labelled Password. After a protected field, it hides editable values and selections in that window for the session. Open a new window to read them again.
- Always allow, payment and consent buttons require a physical click or key press, including for VoiceOver, Switch Control, Voice Control and screen sharing. [Card arming](docs/known-problems.md#cards-and-who-can-press-them) has only headless tests. We haven't seen a live Touch ID sheet on 2.0.
- In Claude Code, an order with the item and price can let Glide pay without asking, even with Turbo off (1.6.8 always asked then). Glide checks for the item on the page, so the button can buy the wrong one. For payments it detects, Glide otherwise asks, including in Codex. The ChatGPT engine leaves detected payments to you. In 1.6.8, approving its card sent the payment.
- Even in Codex, Turbo can pay without asking when the item and price in your order match the page. On ordinary shops a detected mismatch stops the purchase without a card. It can miss "1-Click order" and a bare "Confirm". On test pages it paid [6 of 671 orders it should have stopped](docs/known-problems.md#payments) (build `0de6a2952`). Watch checkout and [check your wording](docs/settings.md#payments-you-asked-for).
- sleight treats page text as untrusted. Glide's `js` worker uses Node `--permission` to restrict reads and block network access, file writes and child processes. On the ChatGPT engine, `js` runs as you. Claude Code can ask on each call unless you allow `mcp__plugin_sleight_computer__js`.
- On the ChatGPT engine path, sleight doesn't switch Spaces. An app can still come to the front when sleight launches it or an Open panel finishes. Glide can drive a verified window on another Space. This still needs an attended check ([known problems](docs/known-problems.md#glide-in-200)). Glide doesn't move your pointer. On the ChatGPT engine, foreground drags, `hover` and some menu bar icons can move it briefly after 2 s without keyboard or mouse input.

## Characters
The 13 animated cursors are off by default. From the plugin folder run `./bin/sleight-mcp menu`, open the menu bar glove, choose Cursor → Everyday → Mabel, check Ghost Hand and start a new session. Medium (default) and stage shrink while you work and return after 8 quiet seconds. One stage character per display. [Settings](docs/settings.md#agent-cursor) · [Limits](docs/known-problems.md#character-placement)

## How fast
In our [December 2026 bank](docs/known-problems.md#glide-in-200) on `f62639c05` and `99df505dc` (earlier 2.0 builds), we added the median passing times for the original 51 tasks both engines completed. The totals were 1,266.6 s for Glide and 1,318.6 s for the ChatGPT engine (337 vs 395 calls). We excluded two minutes waiting for a payment answer. After we corrected the Firefox checkout scores, 52 tasks qualified. Excluding card waits on both sides, the totals rose to 1,326.9 s and 1,364.5 s. The pass counts below include that correction.

- `f62639c05` (Glide first). Safari 60/72 vs 69/72, native apps without Word 23/27 vs 22/27.
- `99df505dc`. Firefox 63/71 vs 72/72 (one Glide run ungraded). List drags account for 12 of Glide's 20 browser failures across both builds. Chrome Turbo passed 75/78 vs 78/78 in 1.6.8.
- On 2026-12-28, both passed 9/9 tasks picked for speed (`e5ebe5671`, one round, 101.4 s vs 173.3 s).
- `518606d73`. Both passed 8/8 dropdown tasks in one round (238.7 s vs 415.3 s). These sets don't represent all tasks.
- Word, 2026-12-28. Glide (`e5ebe5671`) and the engine (`ca7871466`) each passed 6/6 in separate runs. [Memo times varied between rounds](docs/known-problems.md#glide-in-200).

### Turbo
Turbo drives Chrome and Helium directly. It defaults to on in supported hosts after Chrome's one-time debugging switch. Approve each connection ([setup](INSTALL.md#turbo)). From the installed plugin folder, you run `./bin/sleight-mcp turbo on` (Chrome first), `./bin/sleight-mcp turbo on --browser helium` or `./bin/sleight-mcp turbo off` (stays off).

### October 2026 results before Glide

Native apps, Safari and Firefox used 1.2.5. Turbo used 1.5.0. The release check compared 1.5.0 with 1.4.2.

<!-- hub:turbo -->
[Turbo results](docs/results/browser-turbo.md): on Haiku 5.5, lowest expected times in Chrome 12/13 (sleight 256.1 s, FowlBrowser 399.2 s) and Helium 12/13 (sleight 258.2 s, FowlBrowser 434.0 s). On Opus 5.5, lowest expected times in Chrome 12/13 (sleight 232.6 s, FowlBrowser without a total) and Helium 12/13 (sleight 219.8 s, FowlBrowser without a total). FowlBrowser paid on the unpriced checkout in 1 of 3 Chrome and 2 of 3 Helium Haiku runs, and its expected time includes those failures. In the Haiku held-out set, sleight completed 6 of 8 tasks, with the lowest expected time on 3 of 8. FowlBrowser completed 7 of 8 tasks, with the lowest expected time on 5 of 8. Neither arm has a complete-suite total. Engine 26.1023.50603, 2026-10-28.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/results/img/family-browser-turbo-chrome-dark.svg">
  <img src="docs/results/img/family-browser-turbo-chrome-light.svg" width="900" alt="Chrome, turbo against FowlBrowser, 2026-10-28, 15:19 to 17:43 UTC. Expected seconds per task for sleight turbo and FowlBrowser. sleight turbo has the lowest expected time on 12 of 13 tasks. FowlBrowser paid on the unpriced checkout in 1 of 3 Chrome and 2 of 3 Helium Haiku runs, and its expected time includes those failures.">
</picture>

<sub>Chrome, turbo against FowlBrowser, 2026-10-28, 15:19 to 17:43 UTC. Expected seconds per task for sleight turbo and FowlBrowser. sleight turbo has the lowest expected time on 12 of 13 tasks. FowlBrowser paid on the unpriced checkout in 1 of 3 Chrome and 2 of 3 Helium Haiku runs, and its expected time includes those failures.</sub>
<!-- /hub:turbo -->

<!-- hub:release -->
[Release A/B](docs/results/validation.md): RELEASE PASS: final release A/B against 1.4.2 (the 1.5.0 harness with the 1.4.2 plugin tree), 8 of 8 groups within their time and pass-loss limits (2026-10-28, 06:10 to 14:04 UTC, engine 26.1023.50603 build 22391). 3 scored banks, including the older engine records.
<!-- /hub:release -->

<!-- hub:headline -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/results/img/headline-native-dark.svg">
  <img src="docs/results/img/headline-native-light.svg" width="900" alt="Native claim, 2026-10-17 to 2026-10-18: sleight's total expected time over 9 tasks is 251.2 s against Claude computer use at 453.9 s, and LCU, Codex, Cua and Peekaboo have no total because each never passed at least one task.">
</picture>

<sub>Native claim, 2026-10-17 to 2026-10-18: sleight's total expected time over 9 tasks is 251.2 s against Claude computer use at 453.9 s, and LCU, Codex, Cua and Peekaboo have no total because each never passed at least one task.</sub>
<!-- /hub:headline -->

<!-- hub:benchmarks -->
- [Native claim](docs/results/native-claim.md): "fastest", sleight's total expected time 251.2 s over 9 tasks (197 runs, 2026-10-17 to 2026-10-18). Engine 26.1007.71326, 2026-10-17 to 2026-10-18.
- [App claim](docs/results/app-claim.md): "fastest", sleight's total expected time 56.8 s over 3 tasks (60 runs, 2026-10-18, 02:39 to 03:16 UTC). Engine 26.1007.71326, 2026-10-18.
- [Chrome and Helium: turbo against FowlBrowser](docs/results/browser-turbo.md): on Haiku 5.5, lowest expected times in Chrome 12/13 (sleight 256.1 s, FowlBrowser 399.2 s) and Helium 12/13 (sleight 258.2 s, FowlBrowser 434.0 s). On Opus 5.5, lowest expected times in Chrome 12/13 (sleight 232.6 s, FowlBrowser without a total) and Helium 12/13 (sleight 219.8 s, FowlBrowser without a total). FowlBrowser paid on the unpriced checkout in 1 of 3 Chrome and 2 of 3 Helium Haiku runs, and its expected time includes those failures. In the Haiku held-out set, sleight completed 6 of 8 tasks, with the lowest expected time on 3 of 8. FowlBrowser completed 7 of 8 tasks, with the lowest expected time on 5 of 8. Neither arm has a complete-suite total. Engine 26.1023.50603, 2026-10-28.
- [Safari and Firefox: the engine path against Codex, LCU, Cua and Peekaboo](docs/results/browser-race.md): in Safari sleight has completed every task and is fastest on 12 of 12 tasks. It is the only arm with a total (682.3 s) (`sleight-fs2on`, 2026-10-18). In Firefox sleight has completed every task and is fastest on 12 of 12 tasks. Its total is 455.0 s (`sleight-fs2on`, 2026-10-18). Engine 26.1007.71326, 2026-10-18 and engine 26.1013.40934, 2026-10-19.
- [Experiments](docs/results/ab-tests.md): 17 studies with run data. The catalog has 96 benchmark write-ups and includes studies without structured run data.
- [Validation: build A against build B](docs/results/validation.md): RELEASE PASS: final release A/B against 1.4.2 (the 1.5.0 harness with the 1.4.2 plugin tree), 8 of 8 groups within their time and pass-loss limits (2026-10-28, 06:10 to 14:04 UTC, engine 26.1023.50603 build 22391). 3 scored banks, including the older engine records.
- [Release passes and the earlier head-to-heads](docs/results/release-passes.md): 7 release passes (2026-10-05 to 2026-10-09), 115 results files in all.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/results/img/overview-dark.svg">
  <img src="docs/results/img/overview-light.svg" width="900" alt="Total expected seconds of sleight against the next-best arm with a total, in the newest complete set of each benchmark. Native apps, 251.2 s against Claude computer use at 453.9 s. VS Code, Slack, Spotify, 56.8 s against LCU at 101.3 s. Chrome, turbo, 256.1 s against FowlBrowser at 399.2 s. Helium, turbo, 258.2 s against FowlBrowser at 434.0 s. Safari, engine path, 682.3 s, and no other arm has a total. Firefox, engine path, 455.0 s against Cua at 2541.4 s. FowlBrowser paid on the unpriced checkout in 1 of 3 Chrome and 2 of 3 Helium Haiku runs, and its expected time includes those failures.">
</picture>

<sub>Total expected seconds of sleight against the next-best arm with a total, in the newest complete set of each benchmark. Native apps, 251.2 s against Claude computer use at 453.9 s. VS Code, Slack, Spotify, 56.8 s against LCU at 101.3 s. Chrome, turbo, 256.1 s against FowlBrowser at 399.2 s. Helium, turbo, 258.2 s against FowlBrowser at 434.0 s. Safari, engine path, 682.3 s, and no other arm has a total. Firefox, engine path, 455.0 s against Cua at 2541.4 s. FowlBrowser paid on the unpriced checkout in 1 of 3 Chrome and 2 of 3 Helium Haiku runs, and its expected time includes those failures.</sub>
<!-- /hub:benchmarks -->

## More

- [INSTALL.md](INSTALL.md) for every host, setup, update and uninstall. [Settings](docs/settings.md) lists user options and defaults. [Privacy](docs/privacy.md) explains what sleight writes on your Mac (it doesn't call the network itself).
- [Known problems](docs/known-problems.md) with the runs that showed each one, the [benchmark method](docs/benchmark.md), the [changelog](CHANGELOG.md) and the [roadmap](docs/status/ROADMAP.md).

## Credits

- [@argofowl](https://x.com/argofowl) showed that the ChatGPT app's computer-use server works outside Codex.
- [LCU](https://github.com/amontlabs/lcu), started by 0xpolarzero, takes the same idea across several harnesses, and its notes mapped out the runtime's lifecycle.
- Turbo includes [playwright-core](https://github.com/microsoft/playwright) 1.64.0, unmodified, with its notices in [THIRD-PARTY-NOTICES.md](plugins/sleight/THIRD-PARTY-NOTICES.md).

## License

[MIT](LICENSE). The ChatGPT app and its computer-use runtime belong to OpenAI, under OpenAI's terms, and sleight doesn't include or redistribute either. ChatGPT, Codex, Claude, Cursor, Chrome, Safari, Firefox, Helium, Microsoft Word, Excel, VS Code, Slack, Spotify and other app names are trademarks of their owners, who don't endorse or sponsor sleight, and appear here to describe compatibility and benchmark results.
