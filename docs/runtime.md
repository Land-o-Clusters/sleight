# Mac runtime

Glide drives every Mac app by default in 2.0.0. See [how it works](how-it-works.md#glide)
and [settings](settings.md#runtime).

## Switch engines

To use the ChatGPT engine, set `SLEIGHT_RUNTIME=engine` before starting a session. This command starts Claude Code with that setting.

```sh
SLEIGHT_RUNTIME=engine claude
```

For an MCP registration, add `"SLEIGHT_RUNTIME": "engine"` to its `env` object and restart the desktop host.
To return to Glide, remove the variable or set it to `own`, then restart. The shell route
(`sleight-mcp session` / `sleight-mcp js`, including Grok Bot) reads the same setting at startup.
Glide never switches to the ChatGPT engine when a call fails.

In 2.0, [the terminal setting](settings.md#driving-apps-the-engine-refuses) applies to both engines.
With a [site limit](known-problems.md#browsers), Glide checks the page address before input.
For a screenshot alone, it checks before capture and again before returning the picture. For a window tree
with a screenshot, Glide captures the picture first and checks the site before returning either part.

## The Node behind Claude's JavaScript

Glide runs Claude's JavaScript in a separate worker without network access. The worker needs Node 25 or later, with the
`--permission` and `--allow-net` flags. If the Node that runs sleight lacks them, sleight checks PATH, then the usual
Homebrew, `/usr/local` and `~/.local` install paths and the folders of common version managers. The search takes at most
6,000 ms in total and 2,000 ms for each Node. If none fits, `js` returns `REPL_NODE_UNSUPPORTED` with the reasons.
Install Node from nodejs.org or Homebrew, then start a new session.

The [install page](../INSTALL.md) lists the other requirements and the macOS permissions.
