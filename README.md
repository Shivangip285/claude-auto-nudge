# claude-auto-nudge

Stops Claude Code from sitting on `No response from API · Retrying in 9m · check your network`.
It wraps `claude` in a pseudo-terminal and, when it stalls, types `continue` for you, so you don't have to.

Platforms: macOS (Apple Silicon and Intel), Windows 10 1809+ (x64/arm64, via ConPTY) and Linux (x64/arm64). Node 18+.

> **Status: v0.1.** Terminal auto-nudging requires Claude Code 2.1.185 or later, which exposes a persistent stream-stall hint.
> Claude Code 2.1.140 only shows a brief retry countdown for the tested timeout, so the wrapper deliberately leaves that
> automatic retry alone rather than interrupting it. Includes a captured terminal redraw from 2.1.346 and a contract test
> against the real Claude CLI using a fake local API. This does not test the direct Anthropic first-byte-timeout case or the
> real VS Code panel. Run the dry run below first to check detection against your Claude Code version.

## What it does and which modes it supports

claude-auto-nudge watches a Claude Code session for a recognizable, persistent API-retry or stall signal. If the signal lasts
long enough and you are not actively typing, it can send `continue` to prompt Claude Code to try again. It does **not** fix
the underlying network/API problem, and it does not run as a background service; it only watches sessions started through
the wrapper.

It supports two ways to watch a session:

- **Terminal mode:** run `cnudge` instead of `claude`. The wrapper watches terminal text for retry-status wording. A generic
  spinner or a short retry countdown is not enough to trigger a nudge.
- **VS Code chat panel mode:** configure the Claude process wrapper below. Since the panel has no terminal, the wrapper
  watches Claude Code's structured `api_retry` events instead of terminal text.

For either integration, choose a nudge behavior:

- **`cancel` (default):** interrupt the stalled turn, then send `continue`. In terminal mode, it sends Esc and clears the
  restored prompt first; in VS Code mode, it sends an interrupt control request.
- **`queue`:** send `continue` without interrupting the current turn.
- **Dry run:** `--nudge-dry-run` logs when a nudge would happen but sends no input. Use it to check detection before enabling
  automatic nudges.

Timing and rate safeguards prevent nudging while you are typing or repeatedly prompting Claude. Terminal mode on Claude Code
2.1.140 deliberately ignores its brief retry countdown; the real-CLI persistent-stall demo requires Claude Code 2.1.185 or later.

## Getting started

**1. Install**

    npm install -g claude-auto-nudge      # once published; until then: npm install && npm link   (from this folder)

No compiler is needed: the pty library ships prebuilt binaries for every supported OS/arch.
You get two commands: `claude-auto-nudge` and the short alias `cnudge`.

**2. Do a dry run first** (sends nothing, just records what it sees)

    cnudge --nudge-dry-run --nudge-debug

Use Claude Code as normal until a stall happens, then check the log
(`~/.claude-nudge.log`; on Windows `%USERPROFILE%\.claude-nudge.log`):

    tail -f ~/.claude-nudge.log                      # macOS / Linux
    Get-Content $HOME\.claude-nudge.log -Wait        # Windows PowerShell

You want to see `debug candidate chunk:` lines with retry-like status text, then `banner episode started`, then `DRY RUN: would nudge`.
Terminal detection recognizes known banner wording, retry/countdown variants, and status fragments from a captured Claude Code
2.1.346 terminal redraw. It still cannot identify every possible message change. If a candidate appears in the log without
`banner episode started`, add a pattern to the config (see below). Debug candidate lines can contain terminal text; review and
redact them before sharing.

**3. Use it for real**

    cnudge                      # instead of `claude`
    cnudge --resume
    cnudge -p "fix the failing tests"

Everything except the `--nudge-*` flags is passed straight to Claude Code, so it looks and behaves the same:
type, approve prompts, use slash commands as usual.

Optional alias so you never think about it (name it something other than `claude` on PowerShell to avoid recursion):

    alias cc='cnudge'                                  # ~/.zshrc or ~/.bashrc
    function cc { cnudge @args }                       # PowerShell $PROFILE

## Testing it

1. **Automated tests:** `npm install && npm test`. These test detection, the PTY wrapper against a fake Claude process, the
   stream-json wrapper, and a replay of a captured Claude Code 2.1.346 terminal banner.
2. **Reproduce a stall with the real Claude CLI:** `npm run demo` (Claude Code 2.1.185+ must be installed and on `PATH`, or pass
   `-- --claude <path>`). The demo points Claude at a fake API on localhost and uses a temporary home/config plus a dummy API key,
   so it does not use your real login. Older versions fail fast with an explanation instead of waiting on a spinner. Type `say hi`
   and press Enter; after the simulated stall, the nudger should recover the session and Claude should print
   `DEMO_RECOVERED: the nudge worked`. Quit with Ctrl+C; the demo prints its log summary.
   Add `-- --mode queue` to see queue mode, which does not interrupt the stalled request.
3. **Contract tests with the real Claude CLI:** set `CONTRACT_CLAUDE` to its executable and run `npm run test:contract`.
   The tests use a fake local API and cover both stream-json and interactive PTY behavior. They do not call the real Anthropic API.
   On versions before 2.1.185, the interactive contract checks that a brief retry countdown is ignored while Claude's automatic
   retry succeeds. On 2.1.185+, it checks that the persistent stream-stall hint is detected and nudged. If the interactive
   contract fails, it includes recent terminal output to help diagnose the difference.
4. **VS Code panel simulation:** run `npm run demo -- --serve --port 18765`. In a throwaway VS Code profile, add the printed
   `claudeCode.environmentVariables`, send a message in the panel, then remove the variables and stop the demo server with Ctrl+C.
   Watch `~/.claude-nudge.log` for `api_retry` and `nudge (stdio cancel)`.
5. **Real-world dry run:** `cnudge --nudge-dry-run --nudge-debug`, use Claude Code normally, and check the log when a real stall
   occurs. The dry run records detection but sends no automatic input.

## VS Code panel (the chat-style sidebar)

The panel has no terminal, so it is wrapped differently. VS Code launches Claude Code as
`<claudeProcessWrapper> <path-to-claude> --output-format stream-json --input-format stream-json ...` and talks to it over pipes.
claude-auto-nudge passes every line through untouched and listens for Claude's own `system/api_retry` events
(documented in the Claude Code headless docs). When Claude reports a long wait (a first-byte timeout retry, or any retry
of 20 s or more) and it persists past the grace period, the tool sends an interrupt and then a `continue` message to Claude.

    cnudge --nudge-vscode-setup

creates a launcher script (it pins the absolute path of node, since VS Code is often started with a minimal PATH) and prints
the setting to add:

    "claudeCode.claudeProcessWrapper": "/Users/you/.claude-nudge/vscode-wrapper.sh"

Reload the window afterwards. To confirm VS Code uses it: *Developer: Open Extension Logs Folder* -> `Anthropic.claude-code` ->
`Claude VSCode.log`, and look at the launch line. Check what happens with `"stdioMode": "queue"` (just a message, no interrupt)
if the interrupt behaves oddly. For a dry run, add `--nudge-dry-run` to the launcher.

Status: tested end to end against a fake stream-json Claude; **not yet tried against the real panel**, and the Windows launcher
(.cmd) may be refused by the extension (one old issue reports a "native binary not found" error for wrappers on Windows).
Fallback that always works: run Claude Code in VS Code's integrated terminal with `cnudge`.

## What happens during a stall

1. The banner appears and you carry on as normal.
2. If it stays up for 20 s (and has been redrawn at least twice) and you have not typed for 8 s, terminal mode sends Esc,
   clears the restored prompt with Ctrl+U, then sends `continue` and Enter. `queue` mode only sends the message.
3. At least 30 s between nudges, never more than 12 per rolling hour.
4. After 5 nudges in a row with no recovery it assumes an API incident: it rings the terminal bell, sends a desktop notification
   and backs off (1, 2, 4 ... up to 15 minutes) instead of hammering the API.
5. It never types while you are typing, and a banner that clears by itself is left alone.

## Configuration

Optional file `~/.claude-nudge.json` (Windows: `%USERPROFILE%\.claude-nudge.json`):

    { "mode": "cancel", "graceMs": 30000, "message": "continue" }

`mode`: `cancel` is the terminal default: Esc cancels the stalled request, Ctrl+U clears the restored prompt, then the message is
sent. Set `cancelClearInput` to `false` to disable Ctrl+U, or use `queue` to send the message without interrupting.
Other keys: `cooldownMs`, `maxPerHour`, `maxConsecutive`, `idleMs`, `patterns` (regex sources), `notify`, `logFile`, `claudeBin`.
Terminal defaults also recognize retry/attempt/reconnect wording near a numeric wait duration, in either order; generic retry mentions
without a wait duration are not enough to trigger a nudge.
See `src/config.js` for all of them. One-off flags: `cnudge --nudge-help`.

## Limits

- It only protects sessions started through `cnudge` / `claude-auto-nudge`, or the VS Code panel once the wrapper setting is in place.
- It treats the symptom. If stalls are frequent, also report them to Anthropic (anthropics/claude-code on GitHub) and consider
  lowering `CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS`; see the Claude Code errors docs.
- Nothing runs in the background. Exit the session, or run plain `claude`, to go back to normal.

## Development

    npm install
    npm test        # unit tests + end-to-end tests: pty mode (test/fake-claude.js) and VS Code stdio mode (test/fake-claude-stream.js)

CI runs the suite on Ubuntu, macOS (arm64 and Intel) and Windows, Node 22 and 24.

### Contract tests against the real Claude Code

Set `CONTRACT_CLAUDE` to a Claude Code executable and run `npm run test:contract`. These exercise the real CLI against a fake
local API in both stream-json and interactive terminal modes. `.github/workflows/contract.yml` runs them on pushes and weekly,
against a pinned version (blocking) and `latest` (early warning).

The interactive contract matches the CLI version's behavior. Before 2.1.185, the fake API withholds headers and
`API_TIMEOUT_MS=15000` produces a brief one-second retry countdown; the test confirms the wrapper leaves that quick retry
alone. In newer versions, the fake API sends headers and stalls the response body so the persistent stream-stall hint can be
detected and nudged. A generic spinner is never treated as a stall signal.

## License

MIT
