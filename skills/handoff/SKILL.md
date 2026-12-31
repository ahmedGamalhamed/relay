---
name: handoff
description: Use when asked to continue where the last session stopped, to resume or pick up earlier work, or to read HANDOFF.md. Also use when a coding session is ending or its context is nearly full, and the work has to continue in a new session, another agent (Claude Code or Codex) or another computer.
---

# Handoff

A handoff is a file. The next session can't see this chat, and it may be a different agent.

Asked to resume, continue or pick up: go to [Resume](#resume). Otherwise, write one.

## Write

1. Run `git status -sb`, `git log --oneline -5` and `date`. If code changed since the last test run, run the tests again.
2. Save the note as `HANDOFF.md` in the root of the repo (no repo: the current folder). If that file already holds a different task, leave it alone and save `HANDOFF-<branch>.md`.
3. Use this shape, in under 40 lines:

   ```markdown
   # Handoff: <the task, in one line>

   Written <date and time> on <computer name>
   Branch <name> at <short commit hash>, <pushed | not pushed>
   Uncommitted: <files, or none>
   After doing Next, rewrite this file for what remains, or delete it if nothing does.

   ## Next
   <One action, specific enough to start without asking: the file, the function, the change.>

   ## Done
   - <what changed, with file paths and commit hashes>

   ## Decisions
   - <what was chosen and why; what was tried and dropped, and why>

   ## Open
   - <what fails, is untested or is blocked: the command and its exact error; who to ask>
   ```

   Every line is about this task. The next session loads CLAUDE.md or AGENTS.md by itself. Give keys and passwords by name (`STRIPE_KEY`), never by value.
4. Reply with the file's path and the line that starts the next session: `Read HANDOFF.md and continue from Next.` If anything is uncommitted or not pushed, add that it exists only on this computer, and offer to commit and push it with the note.

If the person said what the next session is for, write Next for that.

## Resume

1. Read `HANDOFF.md`, or the `HANDOFF-<branch>.md` for this branch.
2. Run `git status -sb` and `git log --oneline <hash in the note>..HEAD`. Where the note and the repo disagree, the repo is right.
3. Say in a line or two what moved since the note was written. Then do Next, or the first thing in the note that is still undone.
4. Update the note in the same turn as the work, before you reply: write it again if work remains, delete it if none does. Changing the note is part of resuming and needs no go-ahead; committing and pushing do. An old note sends the next session the wrong way.
