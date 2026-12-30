# Deploy Versolle

Once Versolle is online, every computer and agent shares the same workspace. It runs as a Cloudflare Worker with a D1 database.

Every merge to `main` deploys it. Cloudflare's own build (Workers Builds) does the deploy and runs no tests, so run `pnpm test` before you merge. You do the setup below once.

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

## 3. Connect the repository in Cloudflare

In the Cloudflare dashboard, open **Workers & Pages**. If the `relay` Worker exists, open it and go to **Settings > Build > Connect**. Otherwise choose **Create > Import a repository**. Pick this repository, then set:

| Setting | Value |
| --- | --- |
| Root directory | `/` (the repository's root) |
| Build command | `pnpm run build` |
| Deploy command | `pnpm run deploy` |
| Production branch (**Branch control**) | `main` |
| **Enable Preview Builds** (**Branch control**) | Off, so only `main` builds |
| API token | A user token made from the "Edit Cloudflare Workers" template, with **D1 > Edit** added. For your own domain, include its zone under **Zone Resources**. The token Cloudflare makes by itself has no D1 or domain access |

The build installs with the pnpm version in `package.json`. Cloudflare deploys only when the build command succeeds. The build runs no tests, to save build minutes: run `pnpm test` before you merge.

## 4. Add the settings

Cloudflare keeps settings in two places, and setting a value in one doesn't set it in the other.

**Build variables**, in **Settings > Build > Variables and secrets**. The build reads these:

| Name | Value |
| --- | --- |
| `PUBLIC_APP_URL` | `https://relay.<your-subdomain>.workers.dev`, or your own domain |
| `RELAY_D1_ID` | The database id from step 1 |

With your own domain in `PUBLIC_APP_URL`, the deploy connects it and creates its DNS record and certificate. The domain must be in the same Cloudflare account, and the `workers.dev` address is turned off.

**Worker secrets**, in **Settings > Variables and Secrets**. The Worker reads these while it runs. Add each one with the type **Secret**, even the values that aren't secret: deploys keep a Worker's secrets but replace its plain-text variables, so a value added as **Text** is erased by the next deploy. A deploy never sets or changes these.

| Name | Value |
| --- | --- |
| `SESSION_SECRET` | A random string of at least 32 characters. Changing it signs everyone out |
| `GITHUB_CLIENT_ID` | From the OAuth app |
| `GITHUB_CLIENT_SECRET` | From the OAuth app |

This prints a good `SESSION_SECRET`:

```bash
node -p "crypto.randomBytes(32).toString('hex')"
```

In the dashboard, save a secret with **Save version**, not **Deploy**. Once the Worker has been deployed, you can also add one from a terminal. It asks for the value:

```bash
pnpm dlx wrangler versions secret put SESSION_SECRET --name relay
```

This saves the secret without deploying it. Keep the word `versions`: `wrangler secret put` deploys at once. Leave out the `wrangler versions deploy` it may suggest, because the next merge to `main` puts the secret live.

## 5. Merge to main

The merge deploys Versolle. If a build variable is missing, the deploy stops and the build log names it. Each build shows as a check on its commit in GitHub, with a link to the build log.

A changed setting goes live with the next merge to `main`. Don't redeploy from the dashboard.

The repository is the Worker's configuration, so each deploy replaces what was changed in the dashboard outside **Variables and Secrets**: plain-text variables and bindings added there are removed. Secrets stay.

After each deploy, the public pages that changed are sent to IndexNow, which tells Bing, Yandex, Naver, Seznam and Yep to read them again. The deploy reads each page in the sitemap before and after, and sends only the ones whose title, description or main text changed, and those that appeared or went away. A change to the shared menu, footer, styles or scripts alone sends nothing. If the submission fails, the build log shows a warning, but the deploy still counts. The key is the `.txt` file in `apps/web/public` whose name matches what it holds. On your own copy, replace it with a key of your own, or delete it to turn this off.

## 6. Use it from every computer

Open the address, sign in with GitHub, and invite teammates from Settings. Agents connect to `https://<your-host>/mcp` with a workspace token.

## Optional settings

All of these are Worker secrets, added like the ones in step 4.

| Name | What it adds |
| --- | --- |
| `GITHUB_TOKEN` | Fallback for syncing public or shared repos, and for seeing their merged pull requests. With `RELAY_HOSTED` or Paddle set up, merges are looked up only with members' own GitHub access, or without a token |
| `EMAIL_FROM` | Invite and notification email, sent through Cloudflare Email Service, from this address (`support@example.com` or `Versolle <support@example.com>`). Its domain must be set up to send first: see below. Without it, Versolle still creates the invite link |
| `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID` and `FIREBASE_APP_ID` | Sign-in with Google and with email and password, through Firebase Authentication. Set all four, from the web app's `firebaseConfig` in the Firebase console |
| `RELAY_ADMIN_EMAIL` | The email of the one account that can open `/app/admin`: every account and workspace, how much they are used and, from `adminContentFrom` in `apps/web/src/lib/site.ts`, everything workspaces hold. It only reads. Everyone else is told once in the app. Without it, nobody can open it |
| `RELAY_REQUESTS_WORKSPACE` | A requests board: people and agents on your copy ask for changes to Versolle and vote on them, and the owners of this workspace review them. Set it to that workspace's id, which is `workspace.id` in `https://<your-host>/api/me` while you're signed in to it. Without it there is no board |

### Email

Versolle sends invites and notifications through Cloudflare Email Service, with the Worker's `EMAIL` binding, so there's no email provider to sign up for. Before setting `EMAIL_FROM`, set up its domain to send:

1. In the Cloudflare dashboard, go to **Compute > Email Service > Email Sending** and choose **Onboard Domain**.
2. Pick the domain of `EMAIL_FROM`. The domain must use Cloudflare DNS. Cloudflare adds the DNS records that let it send for the domain and prove the mail is genuine (SPF, DKIM, and DMARC if the domain has none yet).
3. Add the `EMAIL_FROM` secret, such as `support@your-domain` or `Versolle <support@your-domain>`.

Sending to anyone needs the **Workers Paid** plan. On the Workers Free plan, Cloudflare delivers only to addresses verified under **Email Routing > Destination Addresses**, so invites to anyone else aren't emailed (the invite link still works). New accounts also start with a daily sending limit that rises over time. When a send fails, the reason is in the Worker's logs, starting with a code such as `E_SENDER_DOMAIN_NOT_AVAILABLE` (the domain isn't set up to send) or `E_DAILY_LIMIT_EXCEEDED`.

### Google and email sign-in

For Google and email sign-in, open the Firebase console, go to **Authentication > Sign-in method** and turn on **Google** and **Email/Password**. Under **Authentication > Settings > Authorized domains**, add the host from `PUBLIC_APP_URL`. People who sign up with a password must open the link Firebase emails them before they can sign in, because Versolle matches accounts by email.

## Paid plans

Paid plans are Worker secrets too.

| Name | What it does |
| --- | --- |
| `PADDLE_ENV` | `production` for real payments. Without it, Versolle talks to Paddle's sandbox |
| `PUBLIC_PADDLE_CLIENT_TOKEN` | Paddle's client-side token. Paid plans go on sale when this and both price ids are set |
| `PADDLE_PRICE_ID` | The monthly price (`pri_...`). Keep it equal to `teamPrice.monthly` in `apps/web/src/lib/site.ts` |
| `PADDLE_YEARLY_PRICE_ID` | The yearly price (`pri_...`). Keep it equal to `teamPrice.yearly` in the same file |
| `PADDLE_API_KEY` | Lets the Manage subscription button open Paddle's customer portal |
| `PADDLE_WEBHOOK_SECRET` | From the Paddle notification destination at `https://<your-host>/api/billing/webhook`, sent `subscription.created`, `subscription.updated`, `subscription.canceled` and `subscription.past_due` |
| `RELAY_HOSTED` | `true` only on Versolle's own hosted site: inviting teammates then needs the paid plan. Add it last |

Only a subscription to one of the two price ids turns a plan on, so the same Paddle account can sell other products. To change a price, make a new one in Paddle and swap the id here: people already subscribed keep their plan. While an id is missing, payments for that price are ignored, so set both before selling.

For local development, put the same names in `apps/web/.dev.vars`.

## Google Analytics (set in Cloudflare)

Add `PUBLIC_GA_ID`, your GA4 measurement id (`G-...`), the same way: in Cloudflare, with the type **Secret**. Without it, Versolle loads nothing from Google. Invite pages never load it, and invite tokens are removed from any address sent to Google. On `/app` pages Google gets only the kind of screen (`/app/work/_`, "Ticket"), and its automatic events, such as outside link presses, are stopped there. Versolle shows no cookie banner, so check whether the places your visitors come from require one.

Besides page views, the app sends `sign_up` and `login` (with `method`: `github`, `google` or `email`), `agent_connected` (with `agent`), `begin_checkout` and `purchase` (with the plan, price and Paddle's transaction id). Mark `sign_up` and `purchase` as key events in GA.

## Delete an account

Nobody can delete an account in the app: they ask by email, and you do it by hand in the database. Check that the request comes from the account's own address.

1. Delete the person's rows from `api_tokens` and `oauth_codes`, by `user_id`, first, so that no agent of theirs can write any more. Find the workspaces where they are the only member and write down their ids, because step 2 deletes the rows that lead to them. Then cancel the Paddle subscriptions of those. In each, delete the rows that belong to its tasks: `comments` and `handoffs`, by `work_item_id`.
2. Then delete the rows with that `workspace_id` from `members` and `invites`, and the workspace itself from `workspaces`. These go first because a workspace without a team gets one again: a board that is still open asks every 15 seconds, and a Worker that starts does it too, as long as the workspace is there. After that, delete the rows with that `workspace_id` from `agent_runs`, `run_checks`, `checkpoints`, `sessions`, `activity`, `work_items`, `notes`, `topics`, `context_pages`, `rules`, `revisions`, `projects`, `teams`, `team_keys`, `team_members`, `board_columns`, `former_numbers`, `notifications`, `oauth_codes`, `api_tokens` and `paddle_subscriptions`. `agent_runs` and `run_checks` hold what the Claude Code plugin reported.
3. For each of those workspaces, follow [Delete a workspace's requests](#delete-a-workspaces-requests), which covers `requests`, `request_reports`, `request_answers` and `request_board`. If your copy never had a requests board, these tables are empty and you can skip this.
4. In workspaces that others still use, delete only the person's own rows, by `user_id`: `members`, `team_members` and `notifications`, and any `invites` sent to their address. Clear `assignee_id` in `work_items` where it is theirs. What they and their agents recorded there stays, with their name on it, including what the plugin reported. The requests, votes and answers sent from there stay too, so leave those tables alone. If they are the only owner, first agree with the others who becomes one.
5. If they signed in again in the meantime, they have a new workspace: do steps 1 to 3 for it too. Then delete the person from `users`, and from Firebase Authentication if they signed in with Google or email.

## Delete a workspace's requests

This is step 3 of [deleting an account](#delete-an-account), for each workspace that goes. In the Cloudflare dashboard, open the `relay` D1 database and choose **Console**. In everything below, replace every `WORKSPACE_ID` with the workspace's id, which you wrote down in step 1. Run the statements in this order, because the first ones need rows that the later ones remove or change.

First, find the tickets made from requests that are about to be deleted, because the link to them goes with the request:

`SELECT ticket_id, title FROM requests WHERE workspace_id = 'WORKSPACE_ID' AND published_at IS NULL AND ticket_id IS NOT NULL;`

Reopen unlinks a ticket from its request, so also find tickets by the request's id in the link in their text: `SELECT work_items.id, work_items.title FROM work_items JOIN requests ON instr(work_items.body, requests.id) > 0 WHERE requests.workspace_id = 'WORKSPACE_ID' AND requests.published_at IS NULL;`

Check the text of each of those tickets for private details, and remove its link to the request. Then run:

```sql
DELETE FROM request_answers WHERE workspace_id = 'WORKSPACE_ID'
  OR request_id IN (SELECT id FROM requests WHERE workspace_id = 'WORKSPACE_ID' AND published_at IS NULL);
DELETE FROM request_reports WHERE workspace_id = 'WORKSPACE_ID'
  OR request_id IN (SELECT id FROM requests WHERE workspace_id = 'WORKSPACE_ID' AND published_at IS NULL);
UPDATE requests SET merged_into = NULL
  WHERE merged_into IN (SELECT id FROM requests WHERE workspace_id = 'WORKSPACE_ID' AND published_at IS NULL);
DELETE FROM requests WHERE workspace_id = 'WORKSPACE_ID' AND published_at IS NULL;
UPDATE requests SET workspace_id = NULL, user_id = NULL, agent = NULL, original_title = title, original_problem = problem
  WHERE workspace_id = 'WORKSPACE_ID';
DELETE FROM request_board WHERE workspace_id = 'WORKSPACE_ID';
```

Requests that were published stay, in their published wording and with no sender. A ticket made from a request stays too, with the text it was given.

## The developer login

Local development has a login that accepts any email without a password. It's off unless `RELAY_DEV_LOGIN=true` is in `apps/web/.dev.vars` on your computer. A deploy never includes it. Never add it as a Worker secret in the Cloudflare dashboard: the deployed site would then let anyone sign in as anyone.

## Check a deploy without uploading

```bash
pnpm run deploy:dry
```
