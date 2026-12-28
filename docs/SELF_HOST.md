# Self-host Versolle

Self-hosting is free. You run the same Worker and D1 database on your Cloudflare account.

1. Fork the repository and follow [`DEPLOY.md`](DEPLOY.md). Leave `RELAY_HOSTED` unset.
2. Open your copy of Versolle, sign in with GitHub, and create an API token in Settings.
3. Connect agents to `https://<your-host>/mcp`.

## Claude Code

The plugin gives you automatic handoffs, and finished tasks show whether your checks passed. It needs Node.js 18 or later and Claude Code 2.1.139 or later. Run this once on each computer, with your own address:

```bash
claude plugin marketplace add ahmedGamalhamed/relay
claude plugin install versolle@versolle --config url=https://<your-host> --config token=rly_...
```

Give the address without `/mcp`. Without `--config url`, the plugin sends nothing and doesn't connect. The Connect page of your copy shows the commands with your address and a token filled in. [The docs](https://versolle.com/docs#proof) explain Verified, updates and limits.

Update your copy of Versolle before you install the plugin, because it needs the tables below. To install the plugin from your fork, name your fork in the first command.

What the plugin adds to your copy:

- **Tables:** `agent_runs` (one row per session) and `run_checks` (one per check), and columns on `projects` (your repos), `work_items`, `sessions` and `handoffs`. Versolle adds them by itself on the first request after you deploy. The same changes are in `apps/web/drizzle/0010_agent_runs.sql`.
- **Clean-up:** a session that never had a task is deleted once 30 days have passed since its last report. Each session that starts with the plugin, in any workspace of your copy, deletes up to 50 of them, so there's no scheduled job to set up. If nobody uses the plugin any more, the rest stay. Sessions that had a task are kept.
- **What it sends:** from a repo you haven't added, the plugin reports only that a session started: the repo's address, your computer's name and a few technical ids. For sessions with a repo in Versolle, see [every field](https://versolle.com/privacy#the-claude-code-plugin). All of it goes only to the address you gave.

## MCP

Remote clients, and Claude Code without the plugin:

```bash
claude mcp add --scope user --transport http relay https://<your-host>/mcp --header "Authorization: Bearer rly_..."
```

Stdio bridge for clients that need it:

```bash
set RELAY_TOKEN=rly_...
set RELAY_MCP_URL=https://<your-host>/mcp
pnpm run mcp-stdio
```

Agents should call `claim_work` to start, which also returns the rules, context and latest handoff, and always `leave_handoff` before stopping.

## Requests

Self-hosted copies send nothing to versolle.com. Your copy has no requests board unless you set `RELAY_REQUESTS_WORKSPACE` to the id of one of your workspaces. That runs a board for your own users: their requests are stored in your database, and that workspace's owners review them. See [optional settings](DEPLOY.md#optional-settings).

## Save commits automatically

The Claude Code plugin already does this. For other agents, install the git hook in each repo they work in. Versolle then records every commit against the open session, with no tokens spent. If a session dies before its handoff, the next agent can take over from its last commit.

```bash
git config --global relay.url https://<your-host>
git config --global relay.token rly_...
node <path-to-relay>/packages/git-hook/src/relay-hook.mjs install
```

The repo's address in Versolle (its GitHub repo field) must match its `origin`. The hook sends the repo address, branch, commit hash, message, file names and computer name, never file contents. The token is stored as plain text in your git config; set `RELAY_TOKEN` and `RELAY_URL` in the environment instead if you prefer.

If two sessions are open in the same repo and Versolle can't tell them apart, run `git config relay.work <work item id or number>`. The result of the last commit is in `.git/relay-hook.log`. To remove the hook, run the script with `uninstall`.

**Installed the hook before the Claude Code plugin came out in December 2026?** Update your copy of this repository, then run `relay-hook.mjs install` again in each repo, because each one has its own copy of the script. The older one could send part of a password saved in the repo's address if the password had an `@` in it, and on Windows it could run a program named `git.exe` from the repo itself.
