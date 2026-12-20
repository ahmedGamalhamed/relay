---
name: relay
description: Use Versolle as the source of truth for project context, rules, issues, tasks, and handoffs.
---

# Versolle agent skill

Versolle's tools come from the MCP server named `relay`. Read once at the start, write once at the end. A normal session is two or three Versolle calls.

## Start

1. If you were not given a work item, call `list_work` with the project and pick one.
2. Call `claim_work` with your agent name and this computer's hostname as the machine. It works for new and handed-over items. The reply holds the task, the rules, the context and the latest handoff, so don't also call `get_workspace_brief` or `get_work`.
3. If the claim is refused, another session holds the item. Do what the message says: it tells you whether to ask the user or to claim again with `takeover: true`.
4. Follow the rules, and start from the handoff's next action. If the handoff was recovered from git, read those commits first.

## While you work

Commit as you go. The Versolle git hook saves each commit, so don't report progress yourself. Call Versolle only when:

- you need a human: `block_work`, with what they must do
- a decision changes the plan: `update_progress`, in one or two sentences

## Stop

1. Call `leave_handoff` once: what changed, what remains, the next action. Leave out fields with nothing to add. The branch, commit and files are filled in from your commits. Nobody can claim the item until this is saved.
2. If the code exists but is not shipped, call `mark_built` after the handoff.

If you are about to run out of context or usage, leave the handoff first.
