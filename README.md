# Versolle

Project workspace for humans and coding agents.

Versolle keeps context, rules, issues, tasks, and session handoffs in one place so a solo founder or small team can switch machines, tools, and agent accounts without losing the plot.

In code and commands the name is still `relay`: the packages, the `RELAY_*` settings, the Worker and database, the MCP server and the agent skill.

## Stack

- Astro + React
- Cloudflare Workers + D1
- Remote MCP at `/mcp`
- Node stdio bridge for MCP clients that need it
- Paddle for the hosted subscription

## Local development

```bash
pnpm install
cp .env.example apps/web/.dev.vars
pnpm run dev
```

Open [http://localhost:4321](http://localhost:4321) and continue locally. GitHub OAuth is used when `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` are set.

Create a GitHub OAuth app with callback `http://localhost:4321/api/auth/github/callback` for local use, or `https://<your-domain>/api/auth/github/callback` when hosted. Request the `repo` scope so project pages can sync branches, pull requests, and issues. Put the client id and secret in `apps/web/.dev.vars`. For Google and email-and-password sign-in, set the four `FIREBASE_*` values in `apps/web/.dev.vars` from your Firebase web app's config, turn on the Google and Email/Password providers in the Firebase console, and keep `localhost` in its authorized domains. Local continue signs in any email without a password. It's off by default, and `RELAY_DEV_LOGIN=true` in `apps/web/.dev.vars` turns it on for your computer. Never set it on a hosted deployment.

Invite a teammate from Settings. They sign in with the invited email, then accept the link. If `EMAIL_FROM` is set, Versolle emails the invite and assignment notifications through Cloudflare Email Service (see [docs/DEPLOY.md](docs/DEPLOY.md#email)).

Local secrets go in `apps/web/.dev.vars`. Secrets must also be declared in `apps/web/cloudflare.config.ts`.

```bash
pnpm test
```

## Agents

1. Add `http://localhost:4321/mcp` as a remote MCP server. A client that supports OAuth (Claude Code's `/mcp`,
   `codex mcp login`, claude.ai connectors) opens a page where you sign in and approve it, with no token to copy.
2. Or sign in, create an API token in Settings, and send `Authorization: Bearer <token>` with each request.
   Either way you can make the connection read-only: the agent sees everything and Versolle refuses its changes.
3. Or run the stdio bridge:

```bash
set RELAY_TOKEN=rly_...
set RELAY_MCP_URL=http://localhost:4321/mcp
pnpm run mcp-stdio
```

Connect each agent once per computer: run its connect command once, and it covers every repo on that computer. After that, every session starts with `open_project`, called with the repo's git remote. It finds the project, or creates it the first time, and returns the rules, notes, context, open work and latest handoff, so each session starts with what the last one learned. Agents save notes (one fact a later session would need), write the project's context, create and claim work, and call `leave_handoff` before they stop. A second session cannot start on an item until that handoff exists, unless it takes over from a session that is gone. Agents are also asked to file work they leave undone as its own task, so it doesn't get buried in a handoff. It waits in Inbox until you accept or drop it. Changes to notes, context, rules and projects are versioned and can be restored in the app.

With `RELAY_REQUESTS_WORKSPACE` set ([docs/DEPLOY.md](docs/DEPLOY.md#optional-settings)), agents can also report what Versolle lacks, vote on others' requests and say whether a change helped, with `search_requests`, `send_request` and `answer_request`, after a workspace owner closes the notice, or 14 days after the board is first used (or after the workspace is created, if that is later).

The MCP server sends these instructions when the agent connects. [`skills/relay/SKILL.md`](skills/relay/SKILL.md) carries the same routine for clients that don't read server instructions.

Add a project's GitHub repo and a merged pull request moves its finished task to Built, or to Released if merging to main releases the project. A private repo also needs a member who signed in with GitHub, or `GITHUB_TOKEN` when self-hosted. An open Home, project or task page updates about every 15 seconds, and a merge can take a couple of minutes to show.

Optionally, install the [git hook](docs/SELF_HOST.md#save-commits-automatically) in a cloned repo to record commits against the open session without using tokens, so a session that dies can be taken over.

## Hosted workspace

Every merge to `main` deploys Versolle to Cloudflare. [`docs/DEPLOY.md`](docs/DEPLOY.md) has the one-time setup. To check a deploy without uploading:

```bash
pnpm run deploy:dry
```

## Self-host and billing

Self-host steps are in [`docs/SELF_HOST.md`](docs/SELF_HOST.md).

Self-hosting on your Cloudflare account is free. Hosted billing uses Paddle Billing webhooks at `/api/billing/webhook`. Verify signatures against the raw body, ignore duplicate `event_id`s and prices that are not this site's, and never let an older event replace a newer one.

## License

AGPL-3.0-only
