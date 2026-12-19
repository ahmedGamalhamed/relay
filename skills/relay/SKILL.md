---
name: relay
description: Use Relay as the source of truth for project context, rules, issues, tasks, and handoffs.
---

# Relay agent skill

1. Call `get_workspace_brief` before editing code.
2. Call `get_now` and `list_work` to see what is already in flight.
3. Claim one item with `claim_work`. Include agent name, machine, and account hint.
4. Follow workspace and project rules.
5. Write progress with `update_progress`.
6. If you need a human, call `block_work`.
7. Before stopping, always call `leave_handoff` with done, remaining, next action, and resume instructions.
8. If the code exists but is not shipped, call `mark_built`.
