# Listing Versolle in Claude's and ChatGPT's plugin directories

What was sent to each directory, the answers to their forms, and how to send a new version. The current state is in
[HANDOVER.md](HANDOVER.md).

| Directory | What is listed | Where it's managed |
| --- | --- | --- |
| Claude, connector | `https://versolle.com/mcp` | https://claude.ai/directory/manage |
| Claude, plugin | `packages/agent-plugin` in this repo | https://claude.ai/directory/manage |
| ChatGPT and Codex | A ZIP of `packages/openai-plugin` | https://platform.openai.com/plugins |

## Claude's plugin

Submit new, then Plugin bundle.

- **Repository:** `ahmedGamalhamed/relay`. **Path:** `packages/agent-plugin`. **Branch:** `main`.
- **Listing text:** comes from `plugin.json` and the plugin's `README.md`. The icon is read only when the form is first
  saved, so check it before that.
- **Check first:** `claude plugin validate ./packages/agent-plugin`. Two warnings are expected: there is no `version`
  (left out on purpose, so that people get each commit), and older Claude Code versions don't know the `Interrupt` hook.
- **A reviewer will read it.** The plugin runs a Node.js script at hooks, and the directory always holds those for a
  person. That isn't a rejection.

| Question | Answer |
| --- | --- |
| Does it read or store personal data? | Yes. The account's name and email, the computer's name, and what people and agents write. With a full-access token also the branch, commit titles and ids, changed file names, and check results. Never code, file contents, command output or conversations in the automatic reports. |
| Does it send data to services other than its declared connectors? | It sends reports to the Versolle address that the person typed in, the same host as its MCP server, and nowhere else. |
| How long is data kept? | While the account exists. Sessions without a task are deleted after 30 days. An owner can wipe a workspace at any time. |
| Is it meant for people under 18? | No. |
| Contact email | support@versolle.com |

## ChatGPT's plugin

The ZIP holds only a manifest, the MCP server's address and a logo. OpenAI refuses hooks, so this plugin doesn't report
sessions by itself, and its listing doesn't claim to. OpenAI's rules also forbid prices in the listing.

Pack what is committed (not the working folder):

```powershell
git archive --format=zip -o versolle-chatgpt-1.0.0.zip HEAD:packages/openai-plugin
```

A new version needs a higher `version` and new `release_notes` in `.codex-plugin/plugin.json`.

1. **Upload** the ZIP. Fix what Findings lists.
2. **Domain check:** on the MCP tab, Connect opens a window with a token and Verify Domain.
   `apps/web/src/pages/.well-known/openai-apps-challenge.ts` serves the token. If OpenAI shows another one, change it
   there and merge. The token isn't a secret, because the address is public.
3. **Connect** the server with the review account and **Rescan**, after the version it describes is live.
4. **Review details:** the test cases come from the ZIP. The reviewer's sign-in and the video address are typed in the
   form or, for the video, set as `demo_recording_url` in the manifest.
5. **Submit for review,** then **Publish** once it's approved.

### Why each tool has its labels

The labels come from `effect` and `leaves` in `apps/web/src/lib/mcp-tools.ts`, and `tests/tool-labels.test.mts` checks
them against what each tool does to the database.

| Tools | Read-only | Destructive | Open world | Reason |
| --- | --- | --- | --- | --- |
| `get_workspace_brief`, `get_now`, `list_projects`, `list_teams`, `list_work`, `get_work`, `search_notes`, `list_topics`, `read_topic` | yes | no | no | Only returns what is stored in the person's own workspace. |
| `search_requests` | yes | no | no | Only returns requests stored in Versolle. |
| `open_project`, `create_project`, `create_work`, `comment_work`, `add_rule` | no | no | no | Adds a record to the person's own workspace and leaves what was there as it is. |
| `update_project`, `update_repo`, `claim_work`, `leave_handoff`, `block_work`, `mark_built`, `update_work`, `write_context`, `update_rule`, `save_note`, `remove_note`, `save_topic` | no | yes | no | Can replace or remove something already stored in the person's own workspace. |
| `send_request`, `answer_request` | no | no | yes | Adds a request, vote or answer that goes to Versolle's operator, outside the workspace. A request can be published to other customers after review. |

## The review account

Both directories test with a real sign-in and sample data. Use an account made only for this, and never your own.

1. Create an account on versolle.com with an email address and a password, and confirm the email once. Reviewers can't
   answer codes, so don't use Google or GitHub.
2. In Settings, create a full-access token, then fill the empty workspace. The token belongs only in this window:

   ```powershell
   $env:RELAY_TOKEN = Read-Host "Token"; node scripts/seed-review-workspace.mjs; Remove-Item Env:RELAY_TOKEN
   ```
3. Delete that token. Reviewers sign in through the browser and don't need it.
4. Type the email and password into each directory's form yourself. Don't save them in this repo.

Keep the account and its data: later versions are tested with them too. Review runs add tasks and notes, so before a new
version, wipe the workspace in Settings and fill it again.

## The video for OpenAI

Two or three minutes, in ChatGPT with the plugin connected to the review account. Show the sign-in, then the five
prompts from `test_cases.positive` in `.codex-plugin/plugin.json`, in order, with each result. Then open versolle.com to
show the new task and note. An unlisted YouTube video works, as long as it opens without signing in.
