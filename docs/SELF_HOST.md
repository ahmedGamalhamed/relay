# Self-host Relay

Self-hosting is free. You run the same Worker and D1 database on your Cloudflare account.

1. Follow [`DEPLOY.md`](DEPLOY.md).
2. Leave `RELAY_HOSTED=false`.
3. Set `RELAY_DEV_LOGIN=false` after GitHub OAuth is configured.
4. Create an API token in Settings.
5. Connect agents to `https://<your-host>/mcp`.

## MCP

Remote clients:

```bash
claude mcp add --transport http relay https://<your-host>/mcp --header "Authorization: Bearer rly_..."
```

Stdio bridge for clients that need it:

```bash
set RELAY_TOKEN=rly_...
set RELAY_MCP_URL=https://<your-host>/mcp
npm run mcp-stdio
```

Agents should call `get_workspace_brief`, then `resume_work` or `claim_work`, and always `leave_handoff` before stopping.
