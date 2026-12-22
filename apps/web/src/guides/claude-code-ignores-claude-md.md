Claude Code can skip a rule in CLAUDE.md for two very different reasons: the file never loaded, or it loaded and Claude didn't follow it. The first takes a minute to fix. The second needs a better-written rule, and for anything that must never happen, a hook.

Anthropic's docs say it directly: Claude treats CLAUDE.md "as context, not enforced configuration" ([memory docs](https://code.claude.com/docs/en/memory)). A [bug report about ignored rules](https://github.com/anthropics/claude-code/issues/2544) has been open since June 2025. This guide goes in order: check the file loads, fix the rule, then enforce the few that matter.

## Step 1: check that the file loaded

Run `/context all` in a new session and look under **Memory files**. If your CLAUDE.md isn't listed, Claude can't see it. The usual reasons:

| What you see | Why | Fix |
|---|---|---|
| CLAUDE.md missing from the list | It's in a folder that isn't the working directory or above it | Start Claude Code in the right folder, or move the file up |
| A subfolder's CLAUDE.md missing | Those load only when Claude opens a file in that folder | Expected. Put rules for the whole repo in the root file |
| AGENTS.md missing | A CLAUDE.md or `CLAUDE.local.md` exists, so AGENTS.md is skipped by default | Add `@AGENTS.md` to CLAUDE.md |
| An imported file missing | The path is in quotes, or uses backslashes on Windows | Write `@docs/rules.md` with forward slashes and no quotes |
| A rule in `.claude/rules/` missing | It has a `paths` field and no matching file has been opened | Remove `paths` if the rule applies everywhere |

These come from Anthropic's [memory docs](https://code.claude.com/docs/en/memory), read December 22, 2026. The AGENTS.md case catches people who use Codex too: [AGENTS.md vs CLAUDE.md](/guides/agents-md-vs-claude-md) has the setup that works for both.

## Step 2: fix the rule Claude skips

If the file is listed, look at the rule itself.

- **Make it checkable.** "Format code properly" can mean anything. "Use 2-space indentation" can be right or wrong.
- **Cut the file.** Anthropic suggests staying under 200 lines, because longer files are followed less reliably. Splitting it with `@` imports doesn't help: imported files load in full too.
- **Remove contradictions.** If two files disagree, Claude may pick either. Check your own `~/.claude/CLAUDE.md` against the project's file.
- **Move part-time rules out.** A rule for one folder belongs in `.claude/rules/` with a `paths` field, so it loads when Claude works there.
- **Say it in the file, not in chat.** The root CLAUDE.md is read again after the conversation is compacted. An instruction you typed an hour ago only survives if the summary kept it.

Claude Code can look for these problems for you. `/doctor prompt-audit` (version 2.1.283 or later) reports outdated, conflicting and dead instructions, and changes nothing until you agree.

## Step 3: turn the important rules into hooks

A hook is a script Claude Code runs at a fixed moment, whatever Claude decides. A `PreToolUse` hook runs before a command or an edit, and can refuse it.

This one keeps npm out of a pnpm repo. Save it as `.claude/hooks/use-pnpm.mjs`:

```js
// Refuses npm commands in a repo that uses pnpm.
import { readFileSync } from "node:fs";

const { tool_input } = JSON.parse(readFileSync(0, "utf8"));
if (/(^|[;&|\s])npm (install|i|ci|add|run|test)(\s|$)/.test(tool_input?.command ?? "")) {
  console.error("This repo uses pnpm. Run the same command with pnpm.");
  process.exit(2);
}
```

Then register it in `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          { "type": "command", "command": "node \"${CLAUDE_PROJECT_DIR}/.claude/hooks/use-pnpm.mjs\"" }
        ]
      }
    ]
  }
}
```

Exit code 2 blocks the command, and Claude reads the message and tries again with pnpm. Use 2 and not 1: with exit code 1, Claude Code reports an error and lets the command run ([hooks reference](https://code.claude.com/docs/en/hooks)).

Codex has the same `PreToolUse` event, in `.codex/hooks.json`, and asks you to trust each new hook in `/hooks` before it runs ([Codex hooks](https://learn.chatgpt.com/docs/hooks)). OpenAI calls tool hooks a guardrail rather than a complete barrier, and that's fair for both agents. A script can still run npm from inside another script.

## Which rules deserve a hook

Most don't. A useful split:

- **Hook:** forbidden commands, files nobody should edit, and checks that must pass before the work counts as done. For that last one, see [how to make Claude Code verify its work](/guides/claude-code-verify-work).
- **CLAUDE.md:** conventions, where things live, how to run the project.
- **Neither:** anything the code, the linter or CI already shows or catches.

"Write clean code" can't be enforced by a script. If a rule can't be checked by a person in ten seconds, a hook won't manage it either.

## Rules that follow you across repos and agents

CLAUDE.md files and hooks live in one repo, or on one computer. If the rule you keep repeating applies to every project, you end up copying it into each repo and each agent's global file.

[Versolle](/) keeps those rules in one place. Workspace rules apply to every project and project rules to one repo, and Claude Code and Codex both get them at the start of a session and again with each task they claim, on any computer you've connected ([docs](/docs)). Changes are versioned, so you can see who changed a rule and restore the old one.

To be clear about what that solves: Versolle makes sure the right rules reach every agent. Like CLAUDE.md, it can't force an agent to follow them. Keep hooks for the rules that must block.

## Questions

### Why does Claude Code ignore my CLAUDE.md?

Either the file didn't load, which `/context all` shows, or the rule is vague, buried in a long file, or contradicted by another file. CLAUDE.md is guidance to Claude, so even a clear rule can be missed sometimes.

### How do I force Claude Code to follow a rule?

Write a `PreToolUse` hook that exits with code 2 when the rule is about to be broken. For blocking whole tools or paths, `permissions.deny` in your settings works without a script.

### Does Claude forget CLAUDE.md after compacting?

No. The project's root CLAUDE.md is loaded again after compaction. Instructions given only in the conversation may be lost.
