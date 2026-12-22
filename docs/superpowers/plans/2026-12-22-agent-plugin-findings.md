# What Claude Code really sends to hooks

Date: 2026-12-22. Claude Code **2.1.332**, Windows 11, Node 26.13, Windows PowerShell 5.1, Git Bash.

A throwaway plugin recorded every hook input. Claude Code ran with its own empty settings folder, a made-up key and a
small local server standing in for the Claude API, so every tool call was scripted. The recordings are in
`tests/fixtures/claude-hooks/`, with names, paths and ids replaced.

The computer was short of memory during the runs (`node -e 0` took about 0.5 s, sometimes 1.5 s). Times below are
inflated, and are given next to a baseline taken in the same run.

## Contradicts the design

1. **The default `url` never reaches the script.** With only the token set, the MCP connection uses the default from
   `plugin.json`, but `CLAUDE_PLUGIN_OPTION_URL` is missing. Writing `${user_config.url}` in the hook's `args` is worse:
   none of the hooks ran, and `SessionEnd` printed an error. *Do:* repeat the default inside the script, with a test that it equals
   the one in `plugin.json`, and never put `${user_config.…}` in `args`.
2. **A timed-out command looks like a pass.** Claude Code moves it to the background and sends `PostToolUse`, not a
   failure. *Do:* any reply with `backgroundTaskId` has no result, whatever the event is called. The real result only
   comes later, as text in a `UserPromptSubmit`; ignore it.
3. **The command's text doesn't say which folder it ran in.** A `cd` carries over to later calls, in Bash and
   PowerShell. After `cd web`, a plain `pnpm test` runs in `web`. Read from the text alone, that would be a full run of
   the whole repo, and could give a false Verified. *Do:* start from `cwd` in the `PreToolUse` input, then apply any
   `cd` in the command. Don't use `cwd` from `PostToolUse`: it is already the folder after the `cd`.
4. **`SubagentStop` also fires for Claude Code's own helpers.** `/compact` sent two, with an empty `agent_type` and no
   `SubagentStart`. *Do:* end a subagent's run only if one was registered for that `agent_id`.
5. **`SessionEnd` can't always be silent.** If the hook takes over 1.5 s, Claude Code itself prints
   `SessionEnd hook […] failed: Hook cancelled`. We can't hide that. *Do:* in `SessionEnd`, start the sender first and
   exit, with no git and no file reads before it.
6. **`UserPromptSubmit` isn't only the person.** It also fires when a background command finishes, with a prompt that
   starts with `<task-notification>`. Harmless for the "someone took over" message, but not proof that a person is there.

Not a contradiction, but the design leaves it open: with `claude -p`, a usage limit sends `StopFailure` and then
`SessionEnd` straight after. *Suggest:* the end wins and the task is freed, because that process won't carry on.

## Answers

### Do both settings reach everything? Yes, when both are set

| Where | Result |
|---|---|
| `claude plugin install … --config url=… --config token=…` | Both saved: `url` in `settings.json`, `token` in the credential store (`.credentials.json` on Windows) |
| MCP connection | Every request went to `url` with `Authorization: Bearer <token>` |
| Script | `CLAUDE_PLUGIN_OPTION_URL` and `CLAUDE_PLUGIN_OPTION_TOKEN`, also in the detached child |
| `url` left at its default | MCP uses it, the script doesn't get it (see above) |
| No token | Install still succeeds and says an option is missing. MCP doesn't connect. Hooks run, without the two variables |

- `--config` on an already installed plugin adds the missing value.
- With `--plugin-dir` the plugin is called `versolle@inline`, and doesn't get the installed copy's settings. For local
  tests, pass them with `--settings '{"pluginConfigs":{"versolle@inline":{"options":{…}}}}'`.

### Does a detached request from `SessionEnd` arrive? Yes, if it is started within 1.5 s

The hook started a detached child (`detached: true`, `stdio: 'ignore'`, `windowsHide: true`, then `unref()`), which sent
one request at once and one 3 s later, after Claude Code had gone.

| Mode | Sessions ended | Requests arrived |
|---|---|---|
| `-p` | 15 | 14 |
| Interactive: one `/clear`, two `/exit`, one double Ctrl+C, one closed terminal | 5 | 5 |

- **The one miss** was the first run, on the most loaded moment: the hook was cancelled before it started the child.
- **Repeated on purpose:** with the hook made to wait 2.5 s before starting the child, 3 of 6 arrived. Claude Code stops
  waiting at 1.5 s, and the hook is sometimes killed and sometimes left to finish.
- In 2 of those 6, the hook was killed while starting the child, which left a Node process suspended for good. Another
  reason to start the child first.
- A `timeout` of 10 s on the plugin's hook didn't extend the 1.5 s.
- The same method from `Stop` always arrived.
- Interactive mode was driven through a Windows pseudo-console. "Terminal closed" means that console was closed. A real
  Windows Terminal window, a shutdown and a killed process weren't tested.

### Does a 429 arrive as `rate_limit`? Yes for the API error. Unconfirmed for a plan limit

| Local server answered | `StopFailure.error` |
|---|---|
| 429 `rate_limit_error` | `rate_limit` |
| The same with `anthropic-ratelimit-unified-*` headers (a guess at what a plan limit sends) | `rate_limit` |
| 529 `overloaded_error` | `server_error` |
| 401 `authentication_error` | `authentication_failed` |

**Unconfirmed:** a real plan limit. It needs a signed-in subscription, and these runs used an API key. Retries were
turned down to keep the runs short. `Stop` wasn't sent for these turns.

### How does an `isError` reply arrive? As `PostToolUseFailure`

`error` holds the reply's text, and there is no `tool_response`. A JSON-RPC error arrives the same way. So `PostToolUse`
on a claim tool means the claim worked.

### How much time does the hook pair add?

Twelve commands with the hooks and twelve without, alternating in one session. The first two of each were dropped as
warm-up, leaving 10. The hook script only read its input. Baselines were taken between the commands.

| Median | Time |
|---|---|
| `git --version` | 530 ms |
| `node -e 0` | 486 ms |
| Hook pair | 1,338 ms, or **2.75 × `node -e 0`** |

The 150 ms limit can't be judged from this, because the computer was overloaded. Measure again on a quiet one: as a
guess, if `node -e 0` takes 40 ms there, the pair adds about 110 ms, before git.

**The `if` filter does match `cd web && pnpm test`**, with `Bash(pnpm *)`, `Bash(pnpm test)` and `Bash(pnpm test *)`.

| Command | `Bash(pnpm *)` | `Bash(pnpm test *)` |
|---|---|---|
| `pnpm test`, `CI=1 pnpm test`, `pnpm test \| tail -5`, inside a `for` loop | Runs | Runs |
| `cd "$(git rev-parse --show-toplevel)" && pnpm test` | Runs | Runs |
| `pnpm --filter web test` | Runs | Skipped |
| `env CI=1 pnpm test`, `bash -c "pnpm test"` | Skipped | Skipped |
| `echo $(date)` | Skipped | Runs |

`PowerShell(pnpm *)` matched `cd web; pnpm test`, `cd web && pnpm test`, `$env:CI=1; pnpm test`, a pipe and `& pnpm test`.

**Suggest not using `if` unless the quiet measurement is over 150 ms.** A project can list its own checks, and the
fixed `hooks.json` can't know them. A skipped command also means a failure nobody records.

### Does an unknown event break the plugin? No

With `Interrupt` and a made-up event in `hooks.json`, 2.1.332 loaded the plugin and ran every other hook. The debug log
has one warning for each. `claude plugin validate` says `unknown hook event; entry ignored at runtime`, passes with
warnings and exits 0. `--strict` turns warnings into failures, according to the docs.

Pressing Esc during a command sent **nothing**: no `PostToolUse`, `PostToolUseFailure` or `Stop`. On this version, an
interrupted check has a "before" and no "after". `Interrupt` itself needs 2.1.335 and wasn't tested.

### What does an MCP call look like?

- **Name:** `mcp__plugin_versolle_relay__claim_work`. The input also has
  `"mcp_server": {"name": "plugin:versolle:relay", "source": "plugin"}`.
- **A text reply:** `tool_response` is the list of content blocks itself: `[{"type":"text","text":"{\"id\":…}"}]`.
- **A reply with `structuredContent`:** `tool_response` is a string of JSON. Our server doesn't send this today, but the
  script should read both shapes.
- **`tool_use_id`** is the same in `PreToolUse` and in `PostToolUse` or `PostToolUseFailure`, for Bash, PowerShell and MCP.

## Commands

| Case | Bash | PowerShell |
|---|---|---|
| Passes | `PostToolUse` | `PostToolUse` |
| Fails | `PostToolUseFailure`, `error` starts `Exit code 2` | Same |
| Fails, but piped | **`PostToolUse`**, the failure is hidden | `PostToolUseFailure` |
| Fails, then prints "done" | Not recorded | `PostToolUseFailure` |
| In the background | `PostToolUse` with `backgroundTaskId` | Same |
| Times out | `PostToolUse` with `backgroundTaskId` and `timedOutAfterMs` | Same |
| Times out, background tasks turned off | `PostToolUseFailure`: `Exit code 143`, `Command timed out after 8s` | Same |
| `grep` finds nothing (exit code 1) | `PostToolUse` with `returnCodeInterpretation` | Not recorded |

`PostToolUse` has no exit code. The design's rule that pipes and `;` don't count is needed for Bash and only stricter than
necessary for PowerShell.

Windows PowerShell 5.1 can't read `cd web && pnpm test` at all. The test never runs, but `PostToolUseFailure` arrives with
`Exit code 1` and a `ParserError` in the text. Counted as a failed check, it would keep the task Unverified even after
`cd web; pnpm test` passes, because the two texts differ. *Suggest:* treat that error as "no result".

## Sessions and subagents

- **`SessionStart`** has `source`: `startup`, `resume`, `clear`, `compact` or `fork`. `fork` isn't in the design; it is a new
  session id, so treat it as a new session. `model` was missing in `-p` mode and after `/clear`.
- **Same session id** after a resume and after a compaction. A new one after `/clear` and for a fork.
- **Text added by the hook reached the model** for all five. After a compaction only the new text was there. After a
  resume the old brief was there too, so the resumed session has two.
- **`/clear`** sends `SessionEnd` (`clear`) for the old session, then `SessionStart` (`clear`) for the new one.
- **`SessionEnd.reason`** is `other` for `-p` and for a closed terminal, `prompt_input_exit` for `/exit` and Ctrl+C.
- **A subagent's** hooks carry the main `session_id` plus `agent_id` and `agent_type`.

## About the fixtures

- Each file is one hook input. Prompts written for the experiment were replaced with "Run the tests."
- Bash added `Shell cwd was reset to …` to `stderr` in many runs, because the test repo sat in the temp folder. It was
  removed. The hook's `cwd` was not affected by the edit.
- The MCP replies came from the local server, so their JSON is made up. Their wrapping is real.
