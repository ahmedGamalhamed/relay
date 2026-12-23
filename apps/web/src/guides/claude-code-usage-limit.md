"You've hit your session limit" always lands mid-task. You can wait for the reset, pay for more, or carry on in another agent. This guide explains how the limits work, what each option costs you, and how to switch to Codex without explaining the project again.

## How Claude Code's usage limits work

On the Pro and Max plans, Claude Code counts against two limits at once ([Anthropic's help article](https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan)):

- **A 5-hour session limit**, a rolling window that starts with your first message.
- **A weekly limit** across all your use. Max and Ultra also have a separate weekly limit for Fable. Ultra has no 5-hour limit once the account is verified.

The allowance is shared with Claude on the web and in the apps, so a long chat in the morning leaves less for coding in the afternoon. When you run out, Claude Code says "You've hit your session limit · resets 3:45pm" or "You've hit your weekly limit", with the reset time. Switching models doesn't help. `/usage` shows both windows and when they reset ([Claude Code errors reference](https://code.claude.com/docs/en/errors#youve-hit-your-session-limit)).

Two things soften the stop. A wrap-up allowance can let Claude finish the current step, shown as "Usage limit reached · wrapping up"; on Pro that happens once a week, on Max at each 5-hour limit. And recent versions can wait for the reset and then carry on by themselves.

## Your options when you hit the limit

| Option | Good when | Watch out for |
|---|---|---|
| Wait for the reset | The 5-hour window resets soon | A weekly limit can be days away |
| Turn on usage credits | You need to finish now and the task is worth paying for | Billed as you go; switch on with `/usage-credits` or in Settings > Usage on claude.ai |
| Use an API key | You already pay for the Claude API | With `ANTHROPIC_API_KEY` set, Claude Code bills the key instead of your plan |
| Continue in Codex | You have a ChatGPT plan with Codex usage left | Codex starts without your Claude Code context unless you carry it over |
| Continue on another account you hold | The work is for your employer and you have a work seat | It's for that account's work, not a way round your own limit; the new session starts without the old conversation |

Codex has limits of its own. On ChatGPT Plus there's a 5-hour window and a weekly one; Pro plans have a weekly limit only, and the allowance is shared with ChatGPT ([OpenAI's usage limits article](https://help.openai.com/en/articles/20001625-understanding-chatgpt-and-codex-shared-usage-limits)). Running both agents roughly doubles how much you can do before you're stuck waiting, as long as switching is quick.

## Hand off before the limit, not after

The limit stops the session mid-sentence. Whatever the next agent needs has to be written down before that. When `/usage` shows you're close, ask for a handoff:

```text
We're about to hit the usage limit. Write HANDOFF.md now, under 30 lines:
what's done (files and commits), what's unfinished or failing with the exact
error, decisions made, and the single next action. Then commit what works.
```

Committing matters as much as the note. Codex, or a session on another account, sees commits right away, and it can only guess at uncommitted edits. [How to write a Claude Code handoff](/guides/claude-code-handoff) has a fuller template and the ways to make the next session read it.

If the limit hits before you can ask, the work is still in the repo: `git status`, `git diff` and `git log` show where the session stopped. See [how to recover a lost Claude Code session](/guides/recover-lost-claude-code-session).

## Continue in Codex

1. **Make sure Codex has your rules.** Codex reads AGENTS.md, not CLAUDE.md. If your rules are only in CLAUDE.md, move them into AGENTS.md and import it from CLAUDE.md ([AGENTS.md vs CLAUDE.md](/guides/agents-md-vs-claude-md)). Codex's `/import` can also copy your Claude Code setup ([what it brings, and what to check](/guides/claude-code-to-codex-migration)).
2. **Bring the session across.** With OpenAI's [Claude Code plugin](https://github.com/openai/codex-plugin-cc), `/codex:transfer` turns the Claude Code session into a Codex thread, if you still have the usage to run it. Otherwise start Codex with: "Read HANDOFF.md and the last commits, then continue from Next."
3. **Switch back the same way.** When Claude Code resets, ask Codex for a handoff before you leave it.

[How to use Claude Code and Codex together](/guides/claude-code-and-codex) covers running the two side by side for longer.

## Make switching a one-line job

Writing handoff files and copying setup works, but you have to remember it every time, on every computer. [Versolle](/) makes it part of each session. Connect Claude Code and Codex to it once per computer ([connect commands](/docs)), and every session in either agent:

- starts by calling `open_project`, which returns the repo's rules, notes, open work and latest handoff;
- claims the task it works on, so two agents never take the same one;
- leaves a handoff before it stops. When you see the limit coming, "leave the handoff now" is the whole prompt.

The next session, in the other agent, on another account or on another computer, starts from that handoff. If a session is cut off without one, the optional git hook has recorded its commits, and the next agent is told where it stopped. Using the hosted workspace alone is free; teams pay $19 a month or $199 a year per workspace, and self-hosting is free ([pricing](/pricing)).

## Questions

### When does the Claude Code usage limit reset?

The 5-hour limit resets five hours after the window started; the weekly limit resets seven days after its window started. Claude Code shows the reset time in the limit message, and `/usage` shows both.

### Does starting a new session or /clear reset the limit?

No. `/clear` empties the context but uses the same allowance. Only the reset, usage credits, an API key or another agent gets you going again.

### Can I use two Claude accounts with Claude Code?

Yes, for separate purposes such as work and personal, with `/login` or a separate config folder per account ([how to set it up](/guides/claude-code-multiple-accounts)). Anthropic's Usage Policy forbids using extra accounts to get around limits or detection. Either way, the new session doesn't see the old conversation, so leave a handoff before switching.
