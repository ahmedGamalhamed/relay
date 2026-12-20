# Deploy Relay

Relay runs as a Cloudflare Worker with a D1 database. The same hosted workspace is then available from every machine.

## 1. Sign in

```bash
pnpm --filter @relay/web exec cf auth login
```

## 2. Create the database

```bash
pnpm --filter @relay/web exec cf d1 create relay
```

Copy the database id into `RELAY_D1_ID` when you deploy. Local development keeps using the id in `apps/web/cloudflare.config.ts`.

Apply the schema:

```bash
pnpm run db:migrate:remote
```

The app also creates missing tables on first request.

## 3. Set production values

Create `apps/web/.prod.vars` (gitignored):

```bash
SESSION_SECRET=replace-with-a-long-random-string
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
RELAY_DEV_LOGIN=false
PUBLIC_APP_URL=https://relay.<your-subdomain>.workers.dev
RELAY_HOSTED=true
PADDLE_API_KEY=
PADDLE_WEBHOOK_SECRET=
PADDLE_PRICE_ID=
PUBLIC_PADDLE_CLIENT_TOKEN=
PADDLE_ENV=production
GITHUB_TOKEN=
RESEND_API_KEY=
EMAIL_FROM=
```

GitHub OAuth callback:

`https://relay.<your-subdomain>.workers.dev/api/auth/github/callback`

Keep `RELAY_DEV_LOGIN=false` on the hosted Worker. Local continue is only for development.

Set `RELAY_HOSTED=true` on Relay cloud. Self-hosted Workers leave it `false`, and Paddle stays optional. Point the Paddle webhook at `https://<your-host>/api/billing/webhook`. Paid workspaces open the Paddle customer portal from Settings when `PADDLE_API_KEY` is set.

GitHub OAuth requests `repo` so Relay can sync branches, pull requests, and issues. `GITHUB_TOKEN` is an optional fallback for public or shared repos. Invite and notification email uses Resend when `RESEND_API_KEY` and `EMAIL_FROM` are set; otherwise Relay still creates the invite link.

## 4. Deploy

```bash
pnpm run build
pnpm --filter @relay/web exec cf deploy --prebuilt --secrets-file .prod.vars
```

Validate the Worker without uploading:

```bash
pnpm run deploy:dry
```

## 5. Use it from every machine

Open the Worker URL, sign in with GitHub, and invite teammates from Settings. Agents connect to `https://<your-host>/mcp` with a workspace token.
