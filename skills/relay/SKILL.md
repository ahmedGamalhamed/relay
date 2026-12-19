---
name: relay
description: Use Relay as the source of truth for project context, rules, issues, tasks, and handoffs.
---

# Relay agent skill

1. Call `get_workspace_brief` before editing code.
2. Call `get_now` and `list_work` to see what is already in flight.
3. If the item has a handoff, call `resume_work`. Otherwise call `claim_work`. Include agent name, machine, and account hint.
4. Follow the resume packet: next action, remaining work, files, and resume instructions.
5. Follow workspace and project rules.
6. Write progress with `update_progress`.
7. If you need a human, call `block_work`.
8. Before stopping, always call `leave_handoff` with done, remaining, next action, and resume instructions.
9. If the code exists but is not shipped, call `mark_built`. Relay rejects this until a handoff exists.
10. Another agent cannot claim the item until that handoff is saved.
