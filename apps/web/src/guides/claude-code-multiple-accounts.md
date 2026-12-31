Plenty of developers have more than one Claude account: a personal Pro or Max plan and a Team or Enterprise seat from work, or a subscription plus an API key a client pays for. Claude Code supports this. You can switch accounts in one setup, or keep each account signed in side by side in its own folder.

This guide covers both ways, how to check which account a session is using, and how to keep a project moving when you switch accounts partway through.

## First, what the terms allow

Having a work and a personal account is fine; it's the example Anthropic's own docs use. Three things are not:

- **Sharing a login.** The [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) say your account is yours alone.
- **Using extra accounts to dodge limits or detection.** The [Usage Policy](https://www.anthropic.com/legal/aup) forbids creating or coordinating several accounts to avoid detection, or using another account to get around a ban.
- **Reselling or routing access** through your subscription.

Everything below is about accounts you're entitled to use. If you're running out of usage, see [what to do when you hit the Claude Code usage limit](/guides/claude-code-usage-limit) instead.

## Option 1: switch with /login

One setup, one account at a time:

- `/login` inside Claude Code signs in, and `/logout` signs out.
- From a shell, `claude auth login` signs in (`--sso` for a company sign-in, `--console` for an API-billed Console account), `claude auth logout` signs out, and `claude auth status` shows who's signed in.

Simple, but every switch is a sign-in, and both accounts share the same settings, MCP servers, sessions and memory. Details are in Anthropic's [authentication docs](https://code.claude.com/docs/en/authentication).

## Option 2: keep both signed in with CLAUDE_CONFIG_DIR

To use both accounts without signing in and out, give each its own config folder. The `CLAUDE_CONFIG_DIR` variable tells Claude Code where to keep its settings, session history, plugins, `.claude.json` (which holds your MCP servers) and the login itself. The docs suggest an alias per account.

macOS and Linux, in `~/.zshrc` or `~/.bashrc`:

```bash
alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work claude'
```

Windows, in your PowerShell profile:

```powershell
function claude-work {
  $env:CLAUDE_CONFIG_DIR = "$HOME\.claude-work"
  try { claude @args } finally { Remove-Item Env:CLAUDE_CONFIG_DIR }
}
```

Run `claude-work` once and sign in with the work account. Plain `claude` keeps using `~/.claude` and your personal account.

What to know about the second folder:

- **It starts empty.** Your global CLAUDE.md, skills, agents, commands and MCP servers live in `~/.claude` and `~/.claude.json`, so the work setup doesn't have them. Copy what you need, or add servers again with `CLAUDE_CONFIG_DIR=~/.claude-work claude mcp add ...`.
- **Sessions and auto memory are separate too.** `/resume` under one account doesn't list the other's sessions.
- **One exception:** Console sign-ins made without an API key are stored outside the config folder, so two of those don't stay apart this way.
- **In a settings file's `env` block, use a full path.** `~` isn't expanded there.

## Option 3: an API key for one of them

If one "account" is an API key, set `ANTHROPIC_API_KEY`. Claude Code then bills the key instead of your subscription, even while you're signed in. In an interactive session it asks you to approve the key once; with `-p` it always uses it. Run `unset ANTHROPIC_API_KEY` (or remove it from your environment on Windows) to go back to the plan. For keys from a vault or that rotate, the `apiKeyHelper` setting can run a script that returns the key.

This one catches people out: a key left in your shell profile quietly bills every session to the API. Cloud sessions are the exception; they always use your subscription.

## Check which account is in use

- `/status` shows the login method, organization and email, and marks the one not in use when both a login and an API key are set.
- `claude auth status` prints the same from a shell, including which config folder is active.

Run one of them before starting paid client work. `/usage` shows how much of your limits you've used, but not which account they belong to.

If your employer manages Claude Code, it can lock a computer to the company's organization (the `forceLoginOrgUUID` setting). Then other accounts can't sign in on that machine at all.

## Switching accounts in the middle of a task

A new account means a new session with none of the old conversation, and with Option 2, none of the old auto memory either. Before you switch:

1. Ask for a handoff: what's done, what's left, the next action. [How to write a Claude Code handoff](/guides/claude-code-handoff) has a free skill for it and a prompt to paste.
2. Commit what works.
3. Start the other account's session with "Read the handoff and the last commits, then continue."

[Versolle](/) keeps that handoff outside Claude Code, so it doesn't depend on which account or config folder you're in. Your Versolle connection belongs to you, not to a Claude account. Add it to each config folder once (the same commands from the [docs](/docs#claude-code), run with `CLAUDE_CONFIG_DIR` set for the second one). After that, every session under either account opens the same repo in Versolle, gets the same rules and notes, and starts from the last handoff. The same works for Codex and on your other machines; see [how to use Claude Code on more than one computer](/guides/claude-code-multiple-computers).

## Questions

### Can I be logged into two Claude Code accounts at once?

Yes, with a separate `CLAUDE_CONFIG_DIR` for each. Without it, Claude Code holds one login at a time and `/login` switches it.

### Is it allowed to have multiple Claude accounts?

Separate accounts for separate purposes, like work and personal, are normal. Sharing a login, or using extra accounts to get around limits, detection or a ban, breaks Anthropic's terms.

### Why is Claude Code using my API key instead of my subscription?

`ANTHROPIC_API_KEY` is set in your environment, and it takes priority over a signed-in plan. `/status` shows which one is active.
