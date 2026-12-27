"All tests pass" is only worth something if the tests ran. Claude Code sometimes reports a job as done when it hasn't run the check, ran the wrong one, or read past a failure. You can fix most of that by giving Claude a check it can run, and the rest by running the check yourself, automatically, every time it tries to finish.

This guide has three levels: a line in CLAUDE.md, a goal for one task, and a Stop hook you can paste that works in Claude Code and Codex.

## Level 1: name the check

Claude can only verify what it knows how to run. Put the exact command in CLAUDE.md or AGENTS.md:

```text
## Before you say a task is done
- Run `pnpm test` and `pnpm exec tsc --noEmit`.
- Paste the last lines of the output in your answer.
- If something fails or you didn't run it, say so first.
```

Asking for the output matters most. "Tests pass" is easy to write without evidence; a pasted result isn't. For something visual, `/verify` has Claude build and run the app and look at the result ([best practices](https://code.claude.com/docs/en/best-practices)).

It's still an instruction, and instructions get missed. [Why Claude Code ignores CLAUDE.md](/guides/claude-code-ignores-claude-md) covers how to make them stick.

## Level 2: set a goal for one task

`/goal` keeps Claude working until a condition holds:

```text
/goal pnpm test exits 0 and git status shows no changes outside src/billing
```

After every turn, a second model reads the conversation and decides whether the condition is met. If it isn't, Claude keeps going. Because that model can't run anything itself, write conditions that Claude's own output will show, such as an exit code. Add "or stop after 20 turns" so it can't run all night ([goal docs](https://code.claude.com/docs/en/goal)).

A goal lasts for one session. You have to remember to set it.

## Level 3: a Stop hook that runs the tests

A `Stop` hook runs each time Claude finishes responding, and can send it back to work. This one runs the tests if any files have changed. Save it as `.claude/hooks/check-before-stop.mjs`:

```js
// Runs the tests when the agent tries to finish. If they fail, it has to keep working.
import { execSync } from "node:child_process";

const run = (command) => execSync(command, { encoding: "utf8", stdio: "pipe" });
process.chdir(run("git rev-parse --show-toplevel").trim());

// Nothing changed since the last commit, so there is nothing to check.
if (run("git status --porcelain")) {
  try {
    run("pnpm test");
  } catch (error) {
    const output = `${error.stdout}${error.stderr}`.split("\n").slice(-30).join("\n");
    const reason = `The tests fail. Fix them, or say clearly what still fails.\n${output}`;
    console.log(JSON.stringify({ decision: "block", reason }));
  }
}
```

Register it in `.claude/settings.json`:

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          { "type": "command", "command": "node \"${CLAUDE_PROJECT_DIR}/.claude/hooks/check-before-stop.mjs\"" }
        ]
      }
    ]
  }
}
```

We ran the script against a repo with failing tests, one with passing tests and one with nothing changed. It blocks only the first.

### The mistake in most Stop hooks

Many examples print the test output to stderr and exit with code 2. That usually works. But if the output contains "No such file" or "can't open", Claude Code assumes the hook's own script is missing and lets Claude stop anyway ([hooks reference](https://code.claude.com/docs/en/hooks#exit-code-2)). A failing test about a missing file is exactly when you'd want it to block. Printing `decision: "block"` as JSON, as above, avoids that.

### What to know before you rely on it

- **It runs after every reply that leaves changed files.** Use a fast command. Leave the ten-minute suite to CI.
- **It can't loop forever.** After eight blocks in a row without a tool call in between, Claude Code lets the turn end.
- **It skips committed work.** If Claude commits and then stops, nothing looks changed. CI on the pull request covers that case.
- **Passing tests can be the wrong tests.** Watch for a session that edits the test to make it pass. Reading the diff of the test files takes a minute.

### The same hook in Codex

Codex has a `Stop` event that accepts the same JSON. Put this in `.codex/hooks.json`, then open `/hooks` in Codex to review and trust it ([Codex hooks](https://learn.chatgpt.com/docs/hooks)):

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          { "type": "command", "command": "node \"$(git rev-parse --show-toplevel)/.claude/hooks/check-before-stop.mjs\"" }
        ]
      }
    ]
  }
}
```

## Keep "done" and "released" apart

There's a second gap between what an agent says and what's true: the code exists, but it isn't merged, deployed or checked by you. A task list with one "done" column hides that.

[Versolle](/)'s board has separate **Built** and **Released** statuses. An agent can't mark a task built until it has left a handoff saying what changed and what remains, and the optional git hook lists the commits it really made next to that. You read what the agent claims beside what git shows, and move the task to Released when it's live. With the [Claude Code plugin](/docs#proof), a built task also says Verified if your tests passed on that exact code, or Unverified and why. Versolle doesn't run your tests itself, so keep the Stop hook or CI for that. [Task management for Claude Code across sessions](/guides/claude-code-task-management) shows how the board works.

## Questions

### Why does Claude Code say it's done when it isn't?

Usually because it had no check to run, or a missed instruction to run one. Give it the exact command, ask for the output, and use a Stop hook when the check must always run.

### Does a Stop hook use tokens?

Running the script doesn't. When it blocks, the reason goes to Claude and it takes another turn, which does. Sending only the last 30 lines keeps that small.

### What's the difference between /goal and a Stop hook?

`/goal` lasts for one session, and a model judges the condition from the conversation. A Stop hook is saved in your settings, applies to every session, and can run a real command.
