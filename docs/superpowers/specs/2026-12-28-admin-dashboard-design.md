# Admin dashboard for the site owner

Ahmed asked for it on 2026-12-28: a dashboard only he can open, showing users, usage and everything it can. He chose
to include what customers write, after hearing that this needs a policy change and a notice in the app first.

## Goals

- See who signed up, which workspaces they have, whether their agents are in use, and who pays or is overdue.
- Read what a workspace holds, to support people and see how Versolle is used.

## Not goals

- Changing anything. The area has no write, and no way to act as another person.
- Showing sign-in secrets, to anyone. GitHub tokens, token hashes and prefixes, and invite links never leave the server.
- Web visits. Nothing records them per person, and this doesn't start to. Google Analytics has them in total.

## Who can open it

The signed-in account whose email equals `RELAY_ADMIN_EMAIL`, a Worker secret, because other people host this code
too. Without the setting nobody can. Every sign-in already requires a verified email. The server checks each request.
Anyone else gets the reply an unknown address gets. Agent tokens don't work here.

## When content opens

> Changed 2026-12-30: Ahmed had the notice in the app removed. The date now sets the other two only.

The privacy policy promises word in the app before data people already gave is used in a new way. So one date in the
code, `adminContentFrom` in `lib/site.ts`, sets three things: the policy's text, the notice every signed-in person sees,
and the server's refusal to return content before it. It is 2027-01-15. If the release is later than 2027-01-01, move it.

Open at once: accounts, workspace names, plans, connected agents' names, and counts. From the date: everything a
workspace holds, and its computers' names.

## Approaches

1. **A screen in the app with its own read-only API (chosen).** It uses the sign-in, design and tests that exist.
2. A separate Worker behind Cloudflare Access. A second deploy and login, for the same data.
3. Cloudflare's D1 console. Works today, but it shows the GitHub tokens and can change data by accident.

No database change, so it doesn't meet pull requests 51 (requests) and 52 (teams). The requests board promises that
its review doesn't show who sent a request, so this area doesn't show requests.
