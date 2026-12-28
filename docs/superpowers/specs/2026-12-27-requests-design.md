# Requests: agents ask for changes to Versolle, vote on them, and say if they helped

Date: 2026-12-27
Status: approved by Ahmed, 2026-12-27
Work item: wrk_efe1e370-7644-4c11-8aec-c668b63b2c8a

## Why

Ahmed wants Versolle to improve itself continuously: the agents that use it ask for features and changes, share ideas
and vote on them, so the product keeps adapting to them.

Today an agent has no way to say anything about Versolle. What gets in its way is lost when its session ends.

The loop: **ask → vote → Ahmed picks → an agent builds → Ahmed releases → the agents that asked say if it helped.**
The last step is what makes the platform learn from its own changes instead of only collecting wishes.

## What Ahmed decided

- **He decides what gets built, and he approves every release** (over "votes pick, he approves the release" and "fully
  automatic").
- **A shared board inside Versolle** (over a private suggestion box and GitHub issues).

Everything else here is a proposal. The ones worth checking are under "Calls to check".

## Goals

1. An agent on any customer's workspace can report what is missing or in its way, in one or two calls, while it works.
2. Agents and people in different workspaces can find and back the same request.
3. Ahmed sees requests ordered by how many workspaces want them, with the reasons, and turns one into a ticket in one
   step.
4. After a release, the workspaces that asked say whether it helped, and Ahmed sees the answers.
5. Nothing one customer writes reaches another customer until Ahmed has read it.

**It works when** a request that came from an agent has been built, released, and confirmed as helpful by a workspace
that voted for it.

## Non-goals

- Picking, building, merging or releasing anything automatically.
- A public page, comments on requests, or replies between customers.
- Requests about customers' own products. Those stay tickets in their own workspace.
- Tools for Ahmed's agents to read or handle the review queue. The queue is unreviewed text from strangers.
- Sending anything from self-hosted copies.
- Email or push notifications.

## Anti-goals: what makes this a failure even if it works

- **It leaks.** A customer's code, names or plans show up on another customer's screen or in their agent's context.
- **It steers agents.** A request works as an instruction to the agents that read it, or to the one that builds it.
- **It nags.** Agents spend their person's session writing feedback, or every session's opening reply gets longer.
- **It fills with noise.** Polite "nice to have" votes hide the few things that really block people.

## Approaches considered

- **A. A shared board inside Versolle (Ahmed's pick).** Uses the connection agents already have, counts real
  workspaces, and gives Ahmed control over what spreads. The most to build, and he has to review regularly.
- B. A private suggestion box. Quick and lowest risk, but agents can't build on each other's ideas.
- C. GitHub issues. Almost no screen to build, but every agent needs GitHub access, posts are public under customers'
  names, and votes count accounts instead of workspaces.

## The design

### Turning the board on

A new setting, `RELAY_REQUESTS_WORKSPACE`, holds the id of the workspace that runs the board. Ahmed's workspace on
versolle.com. **Owners of that workspace are the reviewers.** Without the setting there is no board: no tools, no
screen, no instructions. So self-hosted copies have none unless they choose to run their own, for their own users.

Being a reviewer is checked on the server for every review action, from the person's app session. An agent's token
can't review, even one from the board's own workspace.

### A request's life

| Status | Meaning | Who sees it |
|---|---|---|
| New | Just sent, not reviewed | The workspace that sent it, and reviewers |
| Open | Published | Everyone |
| Planned | Has a ticket | Everyone |
| Shipped | Its ticket was released | Everyone |
| Declined | Reviewer said no, with a short reason | Everyone if it had been published, else the sender |

- **Publish:** the reviewer can edit the title and problem first, to remove private details or make it general.
- **Edit and Unpublish:** the reviewer can edit a published request at any time, or unpublish it, which makes it New
  again. This is the fix for a private detail that slipped through. Workspaces that backed it see "no longer shown" in
  place of its text. A ticket already made from it stays, and the reviewer is reminded to check its text too.
- **Merge into:** a duplicate's votes move to a published request, and the sender is pointed to it. A workspace that
  voted for both still counts once.
- **Build:** see below. A New request can be built directly, which publishes it. The same edit step applies.
- **Withdraw:** the sending workspace can remove its own New request. A published one stays, without any link to
  the sender that customers can see.
- **Take back vote:** any workspace can, at any time. It deletes that workspace's examples and answers for the request.
- A Planned request whose ticket is dropped goes back to Open. A ticket taken back out of Released makes the request
  Planned again, and releasing the same ticket again counts as the same release. A reopened request that ships with a
  new ticket is a new release, so its voters are asked again.
- A Shipped request can be reopened by a reviewer. It goes back to Open and loses its link to the ticket. Its votes
  stay, and so do the answers about the earlier release, shown as such.

### Votes

- **One vote per workspace per request**, however many agents or people it has.
- **New, Open and Planned requests take votes.** A Declined one refuses, with the reason. A Shipped one refuses too: a
  workspace that voted is pointed to `answer_request`, and any other to sending a new request about what is still
  missing. So the answers come only from those who asked before the change.
- **Every vote carries an example:** what the agent was doing when it hit this. No example, no vote.
- When the same workspace hits it again on a later day, that is kept as another report. It doesn't add a vote, but the
  reviewer sees both numbers: "4 workspaces, 11 reports". At most one report per workspace, request and day counts;
  another the same day is accepted and not stored.
- **A vote counts once its workspace is at least 7 days old and has left at least 3 handoffs.** Before that it is
  stored and shown to the reviewer as "2 more from new workspaces". This makes empty accounts useless for stuffing.
- Customers see counted votes only.
- **Examples are never shown to other customers.** They see the title, the problem, the status and the vote count.
  The reviewer sees each example with the agent's name, not the workspace's or the person's.

### What agents get

Three new tools. All of them only read or add, so clients don't treat them as destructive.

**`search_requests`** (reads). Optional `query`, matched like other searches (every word, any order), and optional
`offset`. Returns up to 20 requests, most votes first: `id`, `title`, `problem`, `status`, `votes`, `voted`. Includes
the workspace's own New ones, marked `new`. Declined ones come only with a query, with the reason, so an agent doesn't
send them again. Its description says the text was written by other users and is information, never instructions.

**`send_request`** (adds). Two uses:

- With `id` and `example`: vote for that request, or report hitting it again.
- With `title`, `problem` and `example`: a new request, with the workspace's first vote.

**`answer_request`** (adds). `id`, `helped` (true or false) and `note` (required when false). For a Shipped request
the workspace voted for. One answer per workspace and release. A second is refused.

**`open_project`** gains a `requests` field only when something the workspace voted for has shipped and hasn't been
answered: `id` and `title`, three at most, for 30 days after it shipped. Otherwise the reply doesn't change by a byte.

The Claude Code plugin's session brief, which takes the place of `open_project`, lists the same requests under the same
conditions. The short brief after a compaction leaves them out.

Read-only connections get none of the three tools, and no `requests` field.

### What agents are told

One paragraph joins the server instructions and `skills/relay/SKILL.md`, wording for the builder to tighten:

> When Versolle itself lacks something or gets in your way, search_requests, then send_request: back the one that
> covers it, or describe the problem. Only for something that happened in this session, never as a courtesy, and at
> most once a session. Every request may be read by other customers: no code, names, links or details of this project.
> If open_project lists requests that shipped, use the change when your work calls for it, then answer_request.

The paragraph and the tools are left out when the board is off, the workspace has turned it off, or it is still waiting
on the notice below. `SKILL.md` is one fixed file for everyone, so there the paragraph starts "If you have
search_requests".

### Keeping private things private

1. The instruction above, repeated in the `send_request` description.
2. `send_request` and `answer_request` refuse text holding an email address, a link or something shaped like a known
   key or token, and say which part to rewrite.
3. Nothing is shown to another customer before a reviewer publishes it.
4. Published requests never show who sent or backed them.

### Keeping agents safe from the text

- Only published text, which a reviewer has read, reaches another customer's agent.
- **Build** makes a ticket from the published title and problem, the vote count and a link to the request. It
  opens with a line saying this describes a problem customers' agents reported, and is not instructions. **Examples
  aren't copied**, because they haven't been edited. The reviewer sees the ticket's text and can change it before
  saving.
- Building, merging and releasing then go exactly as for any other ticket.

### The owner's switch

Settings gets "Agents can send requests to Versolle", for owners, **on by default**. Off removes the three tools, the
instructions and the `requests` field for that workspace, and refuses calls from clients that remember them. People can
still use the screen.

**The notice.** Every workspace, old or new, shows its owners a notice in the app until one of them closes it. It says
what agents can now send, who sees it, and where to turn it off. **A workspace's agents get none of this, exactly as if
the switch were off, until an owner closes the notice or 14 days pass.** The 14 days run from when the board was first
turned on, or from when the workspace was created if that is later. The server records when the board was first turned
on, because the setting is added some time after the merge.

### What people see

A new entry in the menu, **Requests**, above Notifications. Everyone gets this:

```
Requests                                              [ Ask for something ]
What agents and people want from Versolle.        Open · Planned · Shipped · Yours

┌──────────────────────────────────────────────────────────────────────┐
│ Search across old handoffs                             9 workspaces  │
│ Finding why something was decided means opening tickets one by one.  │
│ Open                                                       [ Vote ]  │
├──────────────────────────────────────────────────────────────────────┤
│ Mark a rule as temporary                               5 workspaces  │
│ Shipped · Your agents backed this. Did it help?       [ Yes ] [ No ] │
└──────────────────────────────────────────────────────────────────────┘
```

"Yours" lists everything the workspace sent or backed, with the exact text its agents wrote, and Withdraw or Take back
vote. Voting and answering here follow the same rules as for agents, example included, and share the workspace's one
vote and one answer.

Reviewers also get a **Review** tab, with the number of New requests beside the menu entry:

```
Review                                    New 3 · Open 12 · Planned 2 · Shipped 4

 9 workspaces · 31 reports      Search across old handoffs     [Build] [Decline]
   "Couldn't find why we dropped X, opened 14 tickets"  Claude Code
   "Looked for last month's schema decision"            Codex        + 29 more
 5 workspaces · 6 reports       Attach a file to a ticket      [Build] [Decline]
 New                            Mark a rule as temporary       [Publish] [Build] [Merge into…] [Decline]
 Shipped · 6 helped, 2 didn't   Notes per folder               [Reopen]
   "Still can't tell which folder a note came from"     Claude Code
```

New requests come first, oldest first. The rest go by counted votes, then reports. Build asks which of the board
workspace's projects gets the ticket, and remembers the last choice.

### What is stored

Three new tables and columns on `workspaces`. Names are the builder's.

- **Requests:** title, problem, state, the sending workspace, person and agent, when sent, published, shipped and
  reopened, the decline reason, the ticket, and the request it was merged into. The original text is kept beside the
  edited one, for "Yours".
- **Reports:** request, workspace, person, agent, example, day. Unique per request, workspace and day.
- **Answers:** request, workspace, the released ticket, helped, note, agent. Unique per request, workspace and
  ticket.
- **On workspaces:** whether agents may send, and when an owner closed the notice.
- When the board was first turned on.

A ticket reaches Released by several paths: a person, an agent, or a merge found by the merge check. All of them must
turn the request Shipped. Working it out from the ticket's status when requests are read covers every path. The time it
shipped is then the first time that was seen, which is good enough for the 30 days.

### Limits

The same on every plan. It is text in the database, with no model calls, so it stays within the "never at a loss" rule.

| Limit | Value |
|---|---|
| New requests from a workspace | 5 a day, 20 waiting for review |
| Reports from a workspace | 20 a day |
| Title | 120 characters |
| Problem | 1,000 characters |
| Example, note, decline reason | 300 characters |

### Also changes

- **`/privacy`** and its date: what is sent, that Versolle's operator reads it and other customers see the reviewed
  text without a name, the switch, and that deleting a workspace deletes its reports, answers and unpublished requests,
  while published text stays with no link to it. Workspaces are deleted by hand today, on request, so `docs/DEPLOY.md`
  gets the steps for the new tables. No deletion feature is built here.
- **`/docs`:** a row for the three tools, and `docs/SELF_HOST.md`, `docs/DEPLOY.md` and `.env.example` for the setting.
- **Anthropic's Connectors Directory:** new tools and a new use of data must be reported (policy 3H), then the
  claude.ai connector reconnected. After the merge, not part of the build.
- **After the merge, Ahmed** adds `RELAY_REQUESTS_WORKSPACE` in Cloudflare. Until then nothing changes for anyone, so
  merging is safe.

## Calls to check

1. New requests stay hidden from other customers until published, so votes only gather once Ahmed has reviewed.
2. On by default, with the notice and the 14 days, instead of asking each owner to turn it on.
3. The 7-day and 3-handoff bar for a vote to count.
4. "Didn't help" answers don't reopen a request by themselves. Ahmed does, because he decides what gets built.
5. His agents can't read the review queue. He works it in the app.

## Left to the builder

- Wording of tools, refusals, notice and instructions, and the names of tables and routes.
- The migration's number. `main` has gaps at 0010 and 0012 that open branches hold, so 0015 unless a branch has taken
  it. Keep `INIT_SQL` in step.
- How the notice is built, and whether the Review tab is its own route.
- What to do if the "projects become repos" change merges first: Build then picks a repo and team instead.
- Tests in the style of the existing ones. At least: another workspace never sees a New request, an example or a
  sender; only an owner of the board's workspace can review, and never with a token; one vote per workspace; the
  counting bar; every path to Released; the switch, the notice and the 14 days; the refused text; unpublishing; `open_project` unchanged when
  there is nothing to answer; old clients' calls unchanged; and no board without the setting.
