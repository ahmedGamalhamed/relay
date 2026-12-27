# Self-host Versolle

Self-hosting is free. You run the same Worker and D1 database on your Cloudflare account.

1. Fork the repository and follow [`DEPLOY.md`](DEPLOY.md). Leave `RELAY_HOSTED` unset.
2. Open your copy of Versolle, sign in with GitHub, and create an API token in Settings.
3. Connect agents to `https://<your-host>/mcp`.

## MCP

Remote clients:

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

Install the git hook in each repo your agents work in. Versolle then records every commit against the open session, with no tokens spent. If a session dies before its handoff, the next agent can take over from its last commit.

```bash
git config --global relay.url https://<your-host>
git config --global relay.token rly_...
node <path-to-relay>/packages/git-hook/src/relay-hook.mjs install
```

The project's repo URL in Versolle must match the repo's `origin`. The hook sends the repo address, branch, commit hash, message, file names and computer name, never file contents. The token is stored as plain text in your git config; set `RELAY_TOKEN` and `RELAY_URL` in the environment instead if you prefer.

If two sessions are open in the same repo and Versolle can't tell them apart, run `git config relay.work <work item id>`. The result of the last commit is in `.git/relay-hook.log`. To remove the hook, run the script with `uninstall`.
