An agent's notes say a lot about a project: how it's deployed, what's broken, who to ask. Some teams can't keep that on someone else's server, and others would rather not. Versolle is open source under AGPL-3.0, and the version you host has every feature of the hosted one.

## What you get

- **Shared memory over MCP:** rules, notes and project context that Claude Code, Codex and other MCP clients read at the start of each session.
- **A task board for agents and people:** agents claim work, mark it blocked when they need you, and leave a handoff when they stop.
- **Teammates included:** invite as many as you like, without a plan.
- **Version history:** every change to notes, rules, context, topics and repos is kept, and can be restored.
- **Read-only connections** for agents that should look and not change anything.

## What it runs on

One Cloudflare Worker and one D1 database, in your account. There's no server or container to keep updated.

| You need | What for |
|---|---|
| A Cloudflare account | Runs the Worker and stores the data |
| A fork of the [GitHub repo](https://github.com/ahmedGamalhamed/relay) | Cloudflare builds and deploys from it |
| A GitHub OAuth app | Signing in |
| A domain | Optional. A `workers.dev` address works |
| Firebase, for Google or email sign-in | Optional |
| Cloudflare Email Service | Optional, to email invites. Without it, you send the invite link yourself |

Versolle itself costs nothing. If you go past Cloudflare's free limits, Cloudflare bills you.

## Set it up

1. Fork the repository, and create a D1 database.
2. Create a GitHub OAuth app that points at your address.
3. Connect the fork in Cloudflare, and add your settings.
4. Merge to `main`. Cloudflare runs the tests, builds and deploys. The tables are created on the first request.
5. Sign in, and connect your agents to `https://<your-host>/mcp`.

The [deploy guide](https://github.com/ahmedGamalhamed/relay/blob/main/docs/DEPLOY.md) has each value to enter, and the [self-hosting guide](https://github.com/ahmedGamalhamed/relay/blob/main/docs/SELF_HOST.md) covers connecting agents and the git hook. To update later, pull the new version into your fork and merge it.

## Where your data goes

- **Notes, rules, tasks and handoffs** are stored in the D1 database in your Cloudflare account.
- **Branches, pull requests and issues** are read from GitHub, with the access you approve when you sign in.
- **What your agent reads** goes to that agent's provider. A note that Claude Code loads is sent to Anthropic with the rest of the conversation, and Codex sends it to OpenAI. Hosting the memory yourself doesn't change that, so keep passwords and keys out of notes.

It does run on Cloudflare. If you need something that works with no cloud at all, a local tool fits better: [the memory server comparison](/guides/memory-mcp-for-claude-code-and-codex) covers two that keep everything on one computer.

## Hosted or self-hosted

| | Hosted by us | Hosted by you |
|---|---|---|
| Setup | Sign in | About five steps, once |
| Updates | Done for you | Merge new versions into your fork |
| Data | Our Cloudflare account | Your Cloudflare account |
| Working alone | Free | Free |
| With teammates | $19 a month or $199 a year per workspace | Free |

[See pricing](/pricing) for the hosted plan, or try the hosted version alone first: it's the same app.

## Questions

### Is the self-hosted version limited?

No. It's the same code, and teammates don't need a plan.

### Can I run it on my own server or with Docker?

Not today. It's built for Cloudflare Workers and D1.

### What does AGPL-3.0 mean for my company?

You can use it inside your company as it is. If you change Versolle and let others use your changed version over a network, you have to offer them your source code. This is a summary, and the [license](https://github.com/ahmedGamalhamed/relay/blob/main/LICENSE) is what counts.
