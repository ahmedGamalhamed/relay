# Start a Claude session from a ticket

Date: 2026-12-22
Status: approved 2026-12-22. Ahmed tested the link from his phone against his PC the same day, and it worked.
Ticket: wrk_130657ff-2b6a-4256-978a-7a72342b2be4

Lines marked *(my call)* were decided while writing, not by Ahmed. Correct any of them.

## Why

Ahmed wants to work with the sessions on his PC without touching the PC. Claude's Remote Control already starts, continues
and approves sessions there from claude.ai/code or the phone app. What it lacks is the ticket: today he would have to
describe the work again by hand. Asked what he would do in Versolle that the Claude app doesn't give him, he said "Start
from a ticket".

## Goals

1. From a ticket, on a phone or a computer, one button opens Claude with a message about that ticket filled in.
2. After Send, the agent claims that ticket, with its rules, context and last handoff, without more typing.
3. The same message can be copied for Codex or any other agent.

## Non-goals

- Chatting with, stopping or approving sessions in Versolle. The Claude app does that.
- Showing whether the PC is awake or available.
- A program on the PC, or anything Versolle could use to run commands there.
- Starting several tickets at once, or on a schedule.

## Anti-goals

- **The button blocks its own agent**, by claiming the ticket for the person first.
- **Work starts in Claude's cloud by mistake** when the person meant their PC.

## Approaches

- **A. A link that opens Claude with the message filled in (Ahmed picked this).** Official, small, and nothing runs until the
  person presses Send in Claude. Costs a tap or two more.
- B. A helper on each PC that launches Claude Code. One tap, but a program to install and update everywhere, a way to run
  commands on people's computers that must be secured, and an open question about Anthropic's terms.
- Ruled out: Claude's API trigger, because those sessions run in Anthropic's cloud.

## The design

### The ticket page

```text
[ Start with Claude ]        main button, opens a new tab or the Claude app
[ Copy prompt ]              quiet
[ Claim ]                    today's button (Claim, Resume or Take over), now quiet
To run it on your computer, choose the computer in Claude before you send.
```

- Shown on every ticket except released and dropped ones *(my call)*.
- **Start does not claim the ticket.** The agent claims it. If the web app claimed it first, the agent would be refused.
- If someone already holds the ticket, both buttons stay, under today's "Being worked on by" line. The agent's claim is
  refused with who holds it, and it asks the person, as today *(my call)*.
- The hint has a "How to set this up" link to a new section in the docs.

### The message

```text
Work on this Versolle ticket: Add PDF export
https://versolle.com/app/work/wrk_...

If this folder isn't <owner/repo>, stop and tell me before you do anything else.
Call open_project for this repo, then claim_work with that link. Follow the rules and the latest handoff it returns.
```

- The folder line appears only when the project has a repo. It catches a wrong folder choice in Claude.
- It holds the title and link, not the description. The agent reads the rest from Versolle, so it is never out of date, and
  the person can read everything they are about to send.
- The title is put on one line and cut at 200 characters. The link uses the address the app is open on, so self-hosted copies
  work.

### The link

`https://claude.ai/code/new?q=<message>`: opens the Claude app if installed, else claude.ai/code in the browser.
Documented at code.claude.com/docs/en/mobile ("Start a session from a link") and /web-quickstart ("Pre-fill sessions").

- **It doesn't preselect a computer.** The docs describe `environment` only for cloud environments, and whether it accepts a
  Remote Control computer is untested. If Ahmed's test shows it does, that is a later addition.
- It doesn't send `repo` either *(my call)*: that selects a GitHub repo and might lead to a cloud session.

### Docs page

A short section, "Start work from your phone": connect Versolle on the PC once, set the desktop app's Remote Control
dropdown to "Continue and start new sessions", list the folders, keep the PC awake with the app open. It names the plans
Remote Control needs (Pro, Max, Ultra, Team or Enterprise) and links to Claude's own page, because those steps can change.

## What it touches

- New `apps/web/src/lib/start-link.ts`: builds the message and the link. No server, database or agent tool changes.
- `apps/web/src/app/screens/WorkScreen.tsx` and `apps/web/src/components/site/DocsPage.tsx`.
- An analytics event when Start or Copy is pressed, with which one, and never the ticket's title or id *(my call)*.
  The link's clicks don't reach Google's outside-link tracking, which would record its address, and the title in it.
- The live board plans also edit `WorkScreen.tsx`, so expect a small merge there. Neither depends on the other.

## How we'll know it works

**Done before building, and it worked:** Ahmed opened a test link on his phone and sent it to his PC. The rule was: if the message doesn't arrive filled
in, or a computer can't be chosen on that page, stop and rethink.

**Automated tests:** the message for a ticket with and without a repo; titles with quotes, `&`, `#`, emoji, line breaks and
over 200 characters survive the link; a self-hosted address is kept; the message uses only tools that exist.

**By hand:** the ticket page on a phone and a computer, in light and dark; then one real ticket started from the phone and
claimed by the session on the PC.
