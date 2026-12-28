# Admin Dashboard Implementation Plan

**Goal:** A view-only area at `/app/admin` for the account in `RELAY_ADMIN_EMAIL`.

**Architecture:** `lib/admin.ts` holds the access check and all queries, and `lib/api.ts` hands it every `admin/*` route.
Three screens read it. One date constant gates content on the server and feeds the notice and the policy.

**Spec:** `docs/superpowers/specs/2026-12-28-admin-dashboard-design.md`

## Global constraints

- GET only. No secret in any reply: GitHub tokens, token hashes and prefixes, invite tokens.
- A refused person gets exactly the reply of an unknown route: 404 `{"error":"Not found"}`.
- No schema change. No query with more than 100 variables (D1's limit).

## Review focus

- `RELAY_ADMIN_EMAIL` empty or only spaces: nobody is admin, also not an account with an empty email.
- The setting typed with capitals or spaces around it still matches.
- A search with `%` or `_` finds those characters, not everything.
- A person with no workspace, no agent or no activity shows, with zeros.
- More rows than one page: the rest can be reached.

### Task 1: Access and overview

- [ ] Tests in `tests/admin.test.mts`: signed out 401; another user, a workspace owner and an unset setting get the
  unknown-route reply; a token gets no access; a write gets the unknown-route reply; the owner gets totals and 30 days.
- [ ] `isAdmin(user: { email: string }): boolean` and `handleAdmin(db, user, request, route): Promise<Response>` in `lib/admin.ts`.
- [ ] `me` returns `user.admin` and `ownerNotice`. Setting added to `env.d.ts`, `cloudflare.config.ts`, `.env.example`, the docs.

### Task 2: Users, workspaces and content

- [ ] Tests: lists, search, paging, a person's detail, a workspace's detail, unknown ids 404; content 403 before
  `adminContentFrom` and open after it, every kind; no secret in any reply.
- [ ] Routes `admin/users`, `admin/users/:id`, `admin/workspaces`, `admin/workspaces/:id`, `admin/workspaces/:id/content?kind=`.

### Task 3: Screens

- [ ] `AdminScreen.tsx` (totals, two charts, both lists) and `AdminDetail.tsx` (person, workspace), loaded only when opened.
- [ ] A sidebar link for the admin only. Anyone else sees the app's "nothing at this address".

### Task 4: Policy and notice

- [ ] Test: the policy names the same date as `adminContentFrom`.
- [ ] `OwnerNotice.tsx`, `legal/privacy.md`, `legalUpdated.privacy`.

### Task 5: Check it

- [ ] Whole test run, build, and the screens in a browser, as the admin and as someone else, wide and on a phone.
