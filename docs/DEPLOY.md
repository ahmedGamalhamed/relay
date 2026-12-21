# Deploy Versolle

Once Versolle is online, every computer and agent shares the same workspace. It runs as a Cloudflare Worker with a D1 database.

Every merge to `main` deploys it, after the tests pass. The deploy job is in [`ci.yml`](../.github/workflows/ci.yml), and it's skipped until you finish the setup below. You do the setup once.

## 1. Create the database

```bash
pnpm --filter @relay/web exec cf auth login
pnpm --filter @relay/web exec cf d1 create relay
```

Keep the database id it prints. Versolle creates its tables on the first request.

## 2. Create a GitHub OAuth app

People sign in with GitHub. In GitHub, open **Settings > Developer settings > OAuth Apps** and create an app with this callback:

`https://relay.<your-subdomain>.workers.dev/api/auth/github/callback`

To use your own domain, put it there instead: `https://example.com/api/auth/github/callback`.

Your subdomain is shown in the Cloudflare dashboard under **Workers & Pages**. Versolle asks for the `repo` scope so it can sync branches, pull requests, and issues.

Leave **Expire user access tokens** on if GitHub offers it: a leaked token then stops working within 8 hours, and Versolle renews tokens by itself. Versolle also works with it off.

## 3. Add the settings to GitHub

In this repository, open **Settings > Secrets and variables > Actions**.

Secrets:

| Name | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | A token made from Cloudflare's "Edit Cloudflare Workers" template, with **D1 > Edit** added. For your own domain, include its zone under **Zone Resources** |
| `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare account id |
| `SESSION_SECRET` | A random string of at least 32 characters. Changing it signs everyone out |
| `RELAY_GITHUB_CLIENT_ID` | From the OAuth app |
| `RELAY_GITHUB_CLIENT_SECRET` | From the OAuth app |

This prints a good `SESSION_SECRET`:

```bash
node -p "crypto.randomBytes(32).toString('hex')"
```

Variables:

| Name | Value |
| --- | --- |
| `PUBLIC_APP_URL` | `https://relay.<your-subdomain>.workers.dev`, or your own domain |
| `RELAY_D1_ID` | The database id from step 1. Add it last, because it turns deploys on |

With your own domain in `PUBLIC_APP_URL`, the deploy connects it and creates its DNS record and certificate. The domain must be in the same Cloudflare account, and the `workers.dev` address is turned off.

## 4. Merge to main

The merge deploys Versolle. If a setting is missing, the deploy stops and the job's log names it.

Change settings in GitHub, not in the Cloudflare dashboard. A change goes live with the next merge to `main`.

After each deploy, the public pages that changed (home, pricing, docs) are sent to IndexNow, which tells Bing, Yandex, Naver, Seznam and Yep to read them again. The deploy reads each page in the sitemap before and after, and sends only the ones that changed, appeared or went away. If the submission fails, the job shows a warning, but the deploy still counts. The key is the `.txt` file in `apps/web/public` whose name matches what it holds. On your own copy, replace it with a key of your own, or delete it to turn this off.

## 5. Use it from every computer

Open the address, sign in with GitHub, and invite teammates from Settings. Agents connect to `https://<your-host>/mcp` with a workspace token.

## Optional settings

| Name | Kind | What it adds |
| --- | --- | --- |
| `RELAY_GITHUB_TOKEN` | Secret | Fallback for syncing public or shared repos |
| `RESEND_API_KEY` and `EMAIL_FROM` | Secret, variable | Invite and notification email. Without them, Versolle still creates the invite link |
| `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID` and `FIREBASE_APP_ID` | Variables | Sign-in with Google and with email and password, through Firebase Authentication. Set all four, from the web app's `firebaseConfig` in the Firebase console |

For Google and email sign-in, open the Firebase console, go to **Authentication > Sign-in method** and turn on **Google** and **Email/Password**. Under **Authentication > Settings > Authorized domains**, add the host from `PUBLIC_APP_URL`. These values are public, so they are variables rather than secrets. People who sign up with a password must open the link Firebase emails them before they can sign in, because Versolle matches accounts by email.

## Paid plans (set in Cloudflare)

Paid plans are the one thing set in Cloudflare instead of GitHub. In the Cloudflare dashboard, open **Workers & Pages > relay > Settings > Variables and Secrets** and add each one with the type **Secret**, even the values that aren't secret. Deploys keep a Worker's secrets but replace its plain-text variables, so a value added as **Text** is erased by the next merge. A deploy never sets or changes these.

| Name | What it does |
| --- | --- |
| `PADDLE_ENV` | `production` for real payments. Without it, Versolle talks to Paddle's sandbox |
| `PUBLIC_PADDLE_CLIENT_TOKEN` | Paddle's client-side token. Paid plans go on sale when this and both price ids are set |
| `PADDLE_PRICE_ID` | The monthly price (`pri_...`). Keep it equal to `teamPrice.monthly` in `apps/web/src/lib/site.ts` |
| `PADDLE_YEARLY_PRICE_ID` | The yearly price (`pri_...`). Keep it equal to `teamPrice.yearly` in the same file |
| `PADDLE_API_KEY` | Lets the Manage subscription button open Paddle's customer portal |
| `PADDLE_WEBHOOK_SECRET` | From the Paddle notification destination at `https://<your-host>/api/billing/webhook`, sent `subscription.created`, `subscription.updated`, `subscription.canceled` and `subscription.past_due` |
| `RELAY_HOSTED` | `true` only on Versolle's own hosted site: inviting teammates then needs the paid plan. Add it last |

For local development, put the same names in `apps/web/.dev.vars`.

## The developer login

Local development has a login that accepts any email without a password. It's off unless `RELAY_DEV_LOGIN=true` is in `apps/web/.dev.vars` on your computer, and a deploy never includes it.

## Check a deploy without uploading

```bash
pnpm run deploy:dry
```
