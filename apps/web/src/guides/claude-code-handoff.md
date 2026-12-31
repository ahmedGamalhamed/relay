A new Claude Code session starts with your files, your CLAUDE.md and Claude's auto memory. It doesn't know the task you were halfway through. After `/clear`, a new terminal or a full context window, the plan, the decisions and the next step stay behind in the old conversation. A handoff is the short note that carries them over: what was done, what's left, and what to do next.

Claude Code has no built-in handoff command. This guide gives you one: a free skill that adds `/handoff` to Claude Code and `$handoff` to Codex. If you'd rather not install anything, there's a prompt to paste. It also covers when to hand off instead of compacting, and how to make the next session read the note on its own.

## Handoff or /compact?

Both free up context. They differ in what survives.

| | `/compact` | Handoff and a new session |
|---|---|---|
| What the next turn sees | A summary of the whole conversation | Your note, plus CLAUDE.md and auto memory |
| Who decides what's kept | Claude, unless you add a focus (`/compact keep the failing test names`) | You, through the handoff prompt |
| Continues the same session | Yes | No, it starts clean |
| Can reach another agent or computer | No | Yes, if the note is somewhere both can read |

Use `/compact` when you're in the middle of one task and only need room. Claude Code also compacts on its own as the context fills; [Claude Code compact vs clear](/guides/claude-code-compact-vs-clear) covers why, and how to change it. Write a handoff when:

- the task is changing, and the old conversation would only distract;
- the session has started repeating itself or forgetting decisions, which a summary of that same conversation tends to carry along;
- the work is moving to a later session, to Codex, to another account or to another computer;
- you're close to a usage limit (see [what to do when you hit the Claude Code usage limit](/guides/claude-code-usage-limit)).

There's early evidence that a handoff saves work. [One study](https://arxiv.org/abs/2606.02875) had agents take over 75 half-finished coding tasks. With a handoff that carried context, the successor took 20 to 59% fewer steps and used 42 to 63% fewer prompt tokens than one given only the repo. It didn't solve many more tasks: the gain was mostly in effort, and depended on the model.

Anthropic's own rule of thumb is a new session for a new task ([session management and 1M context](https://claude.com/resources/articles/using-claude-code-session-management-and-1m-context)). After `/clear`, the old conversation is still saved, and `/resume` brings it back if you need it.

## Install the handoff skill

One command installs it for both agents, in every project on this computer:

```bash
pnpm dlx skills add ahmedGamalhamed/relay --skill handoff --agent claude-code --agent codex --global
```

Without pnpm, start the command with `npx` instead of `pnpm dlx`. Leave out `--global` to add the skill to the current project only. The [skills installer](https://github.com/vercel-labs/skills) keeps one copy in `.agents/skills`, where Codex looks, and links Claude Code to it. To install by hand, copy the `handoff` folder to `~/.claude/skills/` for Claude Code or `~/.agents/skills/` for Codex. The whole skill is [one Markdown file](https://github.com/ahmedGamalhamed/relay/blob/main/skills/handoff/SKILL.md), so you can read it before you run it.

| | Claude Code | Codex |
|---|---|---|
| Before you stop | `/handoff` | `$handoff` |
| In the next session | `/handoff resume` | `$handoff resume` |

Before you stop, it saves `HANDOFF.md` in your repo with the next action first, then what's done, what was decided, and what fails. It records the branch, the commit and any uncommitted files, and tells you when the work exists only on this computer.

In the next session, it compares the note with the repo before doing anything. If commits have landed since, it says so and starts from what's still undone. When it stops, it updates the note, or deletes it if nothing is left.

We tried it against plain requests on a small test repo. Asked to "write a handoff for the next session", Claude Code wrote a good one in all five runs, but only in the chat, where a new session can't see it. With the skill, it saved the file every time. Those runs were in Claude Code. In Codex, we've checked that the skill installs and that Codex picks it up, but not a full handoff yet.

## A handoff prompt to paste

No skill needed. Ask before you clear, while the session still has everything in context:

```text
Write a handoff for the next session to HANDOFF.md, under 40 lines:
- Goal: what this task is for, in one line
- Done: what changed, with file paths and commit hashes
- Decisions: what we chose and why, and what we ruled out
- Open: what's unfinished, failing or untested, with the exact error
- Next: the single next action, specific enough to start without asking
Leave out anything already in CLAUDE.md or obvious from the code.
```

The **Next** line does most of the work. "Continue the refactor" makes the next session reread half the repo before it starts. "Move `parseInvoice` into `lib/invoice.ts` and fix the two imports in `api/billing.ts`" lets it start at once.

Keep failing commands and their errors word for word. A paraphrased error sends the next session hunting for something that doesn't match.

## Make the next session read it

`/handoff resume` reads the note for you. Without the skill, a new session may not look for HANDOFF.md unless something tells it to. Three ways, from manual to automatic:

1. **Say it.** Start with "Read HANDOFF.md and continue from Next." Simple, and easy to forget.
2. **Import it from CLAUDE.md.** Add the line `@HANDOFF.md` to the project's CLAUDE.md, and Claude Code loads the file at the start of every session. Empty it when the task is done, or every later session reads a stale plan.
3. **Load it with a hook.** A `SessionStart` hook runs when a session starts, resumes, is cleared or is compacted, and what it prints is added to the context. Point it at the handoff file. The events are listed in the [hooks reference](https://code.claude.com/docs/en/hooks).

Add HANDOFF.md to `.gitignore` unless you want handoffs in the repo's history. Ignored, the file exists only on this computer.

## Where a handoff file falls short

A file works for one person, one computer and one agent. It gets harder when:

- **You switch computers.** An ignored file stays behind. A committed one turns every handoff into a commit and conflicts when two branches both change it. See [how to use Claude Code on more than one computer](/guides/claude-code-multiple-computers).
- **Codex picks up the work.** Codex reads AGENTS.md, not CLAUDE.md, so an `@HANDOFF.md` import never reaches it. See [how to use Claude Code and Codex on one project](/guides/claude-code-and-codex).
- **The session dies first.** A crash, a closed laptop or a hard limit means no handoff gets written. See [how to recover a lost Claude Code session](/guides/recover-lost-claude-code-session).
- **Two sessions run at once.** Both write HANDOFF.md, and the second overwrites the first. The skill saves a second task under its branch name, but you still have to know which file to resume.
- **You need last week's handoff.** One file keeps only the latest note, with nothing tying it to a task.

## Handoffs that stay with the task

[Versolle](/) keeps the handoff on the task instead of in a file. You connect each agent to it over MCP once per computer, and from then on:

- before stopping, the agent calls `leave_handoff` with what changed, what remains, the next action, decisions and blockers;
- the next session, in Claude Code or Codex and on any computer, calls `open_project` with the repo's git remote and gets that repo's rules, notes, open work and latest handoff;
- only one session holds a task at a time. Another can claim it once a handoff is saved, or take over when the first session is gone;
- with the optional git hook, Versolle records each commit's message, branch and file names, never file contents, so a session that dies without a handoff still leaves a trail to start from.

The MCP server sends Claude Code and Codex this routine when they connect, so you don't repeat it in every prompt. The connect command for each agent is in the [docs](/docs). Using the hosted workspace on your own is free, and you can [host it yourself for free](/pricing).

## Questions

### Is there a handoff command in Claude Code?

Not a built-in one. The [handoff skill](#install-the-handoff-skill) adds `/handoff`. The Claude Code commands for the conversation itself are `/compact`, which summarizes it, `/clear`, which starts a new one, and `/resume`, which reopens an old one.

### Can Codex pick up a Claude Code handoff?

Yes. The note is a Markdown file in the repo, so either agent can write it and the other can continue. With the skill installed for both, type `$handoff resume` in Codex. The Handoff in the ChatGPT desktop app is something else: it [moves a Codex chat to another computer](/guides/sync-codex-between-computers).

### Does Claude Code remember context between sessions?

Partly. Each session loads your CLAUDE.md files and the first part of Claude's auto memory, the notes it saves about the project and your preferences. Neither records where a task stopped. The conversation itself stays in its saved transcript, which `claude --continue` or `/resume` reopens on the same computer.

### Is a handoff better than /compact?

For the same task, `/compact` is quicker and keeps more. A handoff wins when the task changes, the context has gone stale, or the work moves to another session, agent or computer.

### How long should a handoff be?

Short enough to read in a minute: 20 to 40 lines. Anything longer belongs in the code, the commit messages or CLAUDE.md.
