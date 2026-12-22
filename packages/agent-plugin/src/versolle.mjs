#!/usr/bin/env node
// What Claude Code runs at each hook. It reads one hook input and picks its work from the event. It never blocks or
// changes anything, prints only the brief and the message that someone else has the task, and always ends with 0.
// "versolle.mjs send" is the background process that sends reports, so that nobody waits for them.
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Claude Code stops a hook after its time and shows that to the person, so this stops a little earlier by itself. Times
// are on performance.now(), which counts from the start of the process.
const LIMITS = { SessionStart: 4_500, PreToolUse: 4_500, PostToolUse: 4_500, PostToolUseFailure: 4_500, SessionEnd: 1_200 };
const OTHERWISE = 2_000;
const CLAIM_LIMIT = 2_700;
let limit = LIMITS.PreToolUse;
const left = () => limit - performance.now();

const WORK = /^wrk_[0-9a-f-]{36}$/;
const CLAIM = /^ses_[0-9a-f-]{36}$/;
const CLAIMS = ["claim_work", "resume_work"]; // "resume_work" is no longer listed, but still works.
const DONE = ["built", "released"];
const { env } = process;

/** Starts the background sender. The job goes in its environment, because anyone can read a process's arguments. */
function startSender(job) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "send"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    // Not the project's folder, which couldn't be deleted meanwhile on Windows.
    cwd: tmpdir(),
    env: { ...env, VERSOLLE_JOB: JSON.stringify(job) },
  });
  child.on("error", () => {});
  child.unref();
}

async function main() {
  let text = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) text += chunk;
  if (!env.CLAUDE_PLUGIN_OPTION_TOKEN) return;
  const input = JSON.parse(text);
  const event = input?.hook_event_name;
  if (typeof input?.session_id !== "string" || !input.session_id || typeof input.cwd !== "string") return;
  setLimit(LIMITS[event] ?? OTHERWISE);
  const job = { session: input.session_id, cwd: input.cwd, at: Date.now() };

  if (event === "SessionEnd") {
    // First of all: Claude Code waits 1.5 s in all, and then it may stop this halfway.
    startSender({ ...job, does: "end" });
    return sessionEnded(input, job.at);
  }
  if (event === "SessionStart") return sessionStarted(input, job);
  if (event === "UserPromptSubmit") return prompted(input);
  if (event === "PreToolUse") return beforeTool(input);
  if (event === "PostToolUse" || event === "PostToolUseFailure") return afterTool(input, job);
  if (event === "Stop" || event === "Interrupt") return startSender({ ...job, does: "state", closes: job.at });
  if (event === "StopFailure") {
    return startSender({ ...job, does: "state", closes: job.at, stopped: input.error === "rate_limit" ? "limit" : "error" });
  }
  if (event === "PreCompact") return startSender({ ...job, does: "state" });
  if (event === "SubagentStop") return subagentStopped(input, job);
}

/** Writes text into the agent's context. */
const print = (event, text) =>
  new Promise((done) => {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }), done);
  });

const realFolder = (path) => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

async function sessionStarted(input, job) {
  const { openSender } = await import("./sender.mjs");
  const { projectFolder, readPlace } = await import("./git.mjs");
  const { store, start, drain, inTurn, waitingIn, say } = openSender(env);
  const session = store?.session(input.session_id);
  const at = session?.tick(job.at) ?? job.at;
  const place = readPlace(input.cwd, Math.min(1_500, left()));
  const folder = store?.hash(projectFolder(input.cwd));
  const project = place?.repo ? undefined : folder && store.projectOf(folder);
  if (!place && !project) return;

  session?.remove("quiet");
  session?.set("started", at);
  if (session && session.get("since") === null && place?.commit) session.set("since", place.commit);

  // After /clear the old session's end may still be on its way, and until it is there the task looks taken.
  if (store) {
    const until = performance.now() + left() / 2;
    for (const other of waitingIn(folder, ["ended"])) {
      await inTurn(other, until, () => drain(other, { until, kinds: ["ended"], oldStarts: false }));
    }
  }
  const source = String(input.source ?? "startup");
  const body = { session: input.session_id, source, folder, repo: place?.repo ?? undefined, project };
  const { reply } = await start(session, at, body, left() - 200);
  // Tried again in the background: without it, a resumed session still counts as ended. A compaction changes nothing.
  if (source !== "compact" && reply) for (const item of session?.items() ?? []) if (item.kind === "start") session.remove(item.name);
  if (source !== "compact" && !reply) session?.put("start", at, "", body);
  if (store) startSender({ ...job, does: "start" });
  else say("The data folder can't be used, so nothing is recorded.");
  if (reply) await print("SessionStart", reply.text.slice(0, 9_500));
}

/** Leaves a note that the session ended, which stays until the server knows. */
async function sessionEnded(input, endedAt) {
  const { openStore } = await import("./store.mjs");
  const { projectFolder } = await import("./git.mjs");
  const store = openStore(env);
  if (!store) return;
  const session = store.session(input.session_id);
  if (session.get("quiet") !== null || !session.isKnown()) return;
  const folder = store.hash(projectFolder(input.cwd));
  session.put("ended", session.tick(endedAt), "", { session: input.session_id, folder, stopped: "ended" });
}

/** Tells the agent once if someone else has its task. Asks nobody: the message came with an earlier answer. */
async function prompted(input) {
  const { openStore } = await import("./store.mjs");
  const session = openStore(env)?.session(input.session_id);
  if (!session || session.get("quiet") !== null) return;
  session.set("turn", Date.now());
  const notice = session.get("notice");
  if (notice && session.remove("notice")) await print("UserPromptSubmit", notice.slice(0, 2_000));
}

async function subagentStopped(input, job) {
  const { openStore } = await import("./store.mjs");
  // Claude Code sends this for helpers of its own too. Only one that claimed a task has a run to end.
  if (openStore(env)?.session(input.session_id).taskOf(input.agent_id || "none")) startSender({ ...job, does: "end", agentId: input.agent_id });
}

const isShell = (tool) => tool === "Bash" || tool === "PowerShell";
/** The name of an MCP tool without its server's, as people may also have Versolle connected by themselves. */
const toolName = (tool) => /^mcp__.+__(\w+)$/.exec(tool)?.[1];
/** An id, also from a link to the task in the app. */
const workId = (value) => {
  const id = typeof value === "string" ? (/\/app\/work\/([^/?#\s]+)/.exec(value)?.[1] ?? value) : "";
  return WORK.test(id) ? id : undefined;
};

async function beforeTool(input) {
  if (isShell(input.tool_name)) return beforeCommand(input);
  const name = toolName(input.tool_name);
  const args = input.tool_input ?? {};
  const isDone = name === "mark_built" || (["update_work", "leave_handoff"].includes(name) && DONE.includes(args.status?.trim?.()));
  if (isDone && workId(args.id)) return beforeStatus(input, workId(args.id));
}

async function afterTool(input, job) {
  if (isShell(input.tool_name)) {
    try {
      return await afterCommand(input, job);
    } catch (error) {
      // It may have been a failed check, so nothing may be proven without it.
      const { openStore } = await import("./store.mjs");
      const session = openStore(env)?.session(input.session_id);
      session?.markLost(session.agentKey(input.agent_id));
      throw error;
    }
  }
  // A refused call arrives as a failure.
  if (input.hook_event_name !== "PostToolUse") return;
  const name = toolName(input.tool_name);
  if (CLAIMS.includes(name)) return claimed(input, job);
  if (name === "open_project") return opened(input);
}

/** A tool's reply is a list of text blocks, or JSON as a string. */
function readReply(reply) {
  const text = Array.isArray(reply) ? reply.find((block) => block?.type === "text")?.text : reply;
  return typeof text === "string" ? JSON.parse(text) : undefined;
}

/** The checks in a command, ready to be sent apart from their result. None of this gives away what else it holds. */
async function readChecks(store, session, input) {
  const command = input.tool_input?.command;
  if (typeof command !== "string") return { checks: [] };
  const { parseChecks } = await import("./checks.mjs");
  const { repoRoot } = await import("./git.mjs");
  const cwd = realFolder(input.cwd);
  const repo = repoRoot(cwd);
  const root = repo ?? cwd;
  if (!repo && !store.projectOf(store.hash(root))) return { checks: [] };
  // The command may name the folder the way Claude Code does, for instance through a link, or as it really is.
  const asWritten = resolve(input.cwd, relative(cwd, root));
  let listed = [];
  try {
    listed = JSON.parse(session.get("checks") ?? "[]");
  } catch {}
  const shell = input.tool_name === "PowerShell" ? "powershell" : "bash";
  const read = (top, from) => parseChecks(command, { shell, cwd: from, root: top, listed, exists: existsSync });
  const found = [read(root, cwd), ...(asWritten === root ? [] : [read(asWritten, input.cwd)])].sort((a, b) => b.length - a.length)[0];
  if (!found.length) return { checks: [] };
  const { createHash } = await import("node:crypto");
  const checks = found.map(({ kind, core, shown, exact, trimmed, subdir, full, whole, listed, why }) => {
    // The same everywhere when it says nothing more than what is sent. Otherwise nobody can guess the rest from it.
    const whichCommand = JSON.stringify([subdir, exact]);
    const checkId = trimmed ? store.hash(whichCommand) : createHash("sha256").update(whichCommand).digest("hex");
    // The server takes 1,000 characters, and doesn't count a pass that has more.
    const short = (text) => text && text.slice(0, 1_001);
    return { checkId, kind, core: short(core), shown: short(shown), subdir: short(subdir), full, whole, listed: short(listed), why };
  });
  return { checks, root, folder: store.hash(root) };
}

async function beforeCommand(input) {
  const { openStore } = await import("./store.mjs");
  const store = openStore(env);
  const session = store?.session(input.session_id);
  if (!session || session.get("quiet") !== null) return;
  const { checks, root, folder } = await readChecks(store, session, input);
  if (!checks.length || typeof input.tool_use_id !== "string") return;
  const { contentId } = await import("./git.mjs");
  const note = { checks, folder, contentId: contentId(root, Math.min(4_000, left() - 200)) };
  session.set(session.noteName(input.tool_use_id), JSON.stringify(note));
}

/** The repo that a check began in. After the command the shell may be in another folder, or another repo. */
async function rootOf(store, folder, cwd) {
  const { repoRoot } = await import("./git.mjs");
  for (const start of [cwd, env.CLAUDE_PROJECT_DIR, process.cwd()]) {
    for (let at = start; at; ) {
      const root = repoRoot(at);
      if (!root) break;
      if (store.hash(root) === folder) return root;
      at = dirname(root) === root ? "" : dirname(root);
    }
  }
  return null;
}

async function afterCommand(input, job) {
  const { log, openStore } = await import("./store.mjs");
  const store = openStore(env);
  const session = store?.session(input.session_id);
  if (!session || session.get("quiet") !== null) return;
  const { session_id: id, agent_id: agentId, tool_use_id: toolUseId } = input;
  const note = session.readNote(toolUseId);
  const { checks, folder } = Array.isArray(note?.checks) ? note : await readChecks(store, session, input);
  const isCommit = /\bgit\b[^|;&\n]*\scommit\b/.test(input.tool_input?.command ?? "");
  const send = () => startSender({ ...job, agentId, does: isCommit ? "state" : "send" });
  if (!checks.length || typeof toolUseId !== "string") return isCommit && send();

  const { outcomeOf, resultOf } = await import("./outcome.mjs");
  const root = await rootOf(store, folder, input.cwd);
  const outcome = outcomeOf(input, checks, (subdir) => (root ? join(root, subdir) : null));
  if (outcome) {
    const at = session.tick();
    const rows = (contentId, changed) =>
      checks.map((check) => {
        const { result, why } = resultOf(check, outcome);
        const known = result === "passed" && changed ? { result: "unknown", why: "changed" } : { result, why };
        return { ...check, ...known, toolUseId, contentId: result === "unknown" ? null : contentId, ranAt: at };
      });
    const save = (contentId = null, changed = false) =>
      session.put("check", at, agentId, { session: id, agentId, folder, checks: rows(contentId, changed) }, session.noteName(toolUseId).slice(7));
    // A failure is kept at once, in case this is stopped while git works.
    if (outcome.result === "failed") save();
    const { contentId } = await import("./git.mjs");
    const isSure = rows().some((row) => row.result !== "unknown");
    const after = isSure && note?.contentId && root ? contentId(root, Math.min(4_000, left() - 300)) : null;
    const same = after !== null && after === note.contentId;
    if (!save(same ? after : null, after !== null && !same)) {
      log(env, "A check couldn't be saved.");
      // Without a trace of it, a failure could go unnoticed. So the server has to know now.
      if (!session.markLost(session.agentKey(agentId))) {
        const { openSender } = await import("./sender.mjs");
        await openSender(env).report(session, at, { session: id, agentId, folder, checks: rows(null, false) }, left() - 100);
      }
    }
  }
  if (note) session.remove(session.noteName(toolUseId));
  if (outcome || isCommit) send();
}

/** Links the session, or a subagent of it, to the task it claimed. */
async function claimed(input, job) {
  setLimit(CLAIM_LIMIT);
  const reply = readReply(input.tool_response);
  const work = workId(reply?.work?.id);
  if (!work || !CLAIM.test(reply.session)) return;
  const { gather, openSender } = await import("./sender.mjs");
  const { store, drain, inTurn } = openSender(env);
  const session = store?.session(input.session_id);
  if (!session || session.get("quiet") !== null) return;
  const { session_id: id, agent_id: agentId, tool_use_id: toolUseId } = input;
  const at = session.tick();
  session.set(`task-${session.agentKey(agentId)}`, work);
  const body = { session: id, agentId, claimed: { work, session: reply.session } };
  const name = session.noteName(toolUseId).slice(7);
  // Kept at once, in case this is stopped while git works. Other senders wait a moment for the rest.
  session.put("claimed", at, agentId, body, name);
  const facts = gather(store, session, input.cwd, agentId, Math.min(1_300, left() - 800));
  if (!session.put("claimed", at, agentId, { ...body, ...facts, gathered: true }, name)) session.markLost(session.agentKey(agentId));
  const until = performance.now() + left() - 100;
  await inTurn(session, until, () => drain(session, { until, kinds: ["claimed"], ownClaim: true }));
  if (session.items().length) startSender({ ...job, does: "send" });
}

/** Remembers which project a folder without a remote belongs to. */
async function opened(input) {
  const slug = readReply(input.tool_response)?.project?.slug;
  if (typeof slug !== "string" || !/^[a-z0-9-]{1,100}$/.test(slug)) return;
  const { openStore } = await import("./store.mjs");
  const { projectFolder } = await import("./git.mjs");
  const store = openStore(env);
  store?.rememberProject(store.hash(projectFolder(input.cwd)), slug);
}

/**
 * The server judges a task by the state that comes with this. If a check or a claim can't get there first, nothing is
 * sent, and the task isn't Verified. It is never tried again: later it would vouch for another call.
 */
async function beforeStatus(input, work) {
  const { gather, openSender } = await import("./sender.mjs");
  const { store, say, drain, inTurn, report, waitingIn } = openSender(env);
  const session = store?.session(input.session_id);
  if (!session || session.get("quiet") !== null) return;
  const { session_id: id, agent_id: agentId } = input;
  const at = session.tick();
  const facts = gather(store, session, input.cwd, agentId, Math.min(3_000, left() - 1_000));
  const until = performance.now() + left() - 100;
  const kinds = ["claimed", "check"];
  const mayVouch = () => session.healthy && !session.isLost(work);
  for (const other of facts.folder ? waitingIn(facts.folder, kinds) : []) {
    if (!(await inTurn(other, until, () => drain(other, { until, kinds, oldStarts: false })))) return say("No status check sent: an earlier report hasn't arrived.");
  }
  const sent = await inTurn(session, until, async () => {
    if (!(await drain(session, { until, kinds })) || !mayVouch()) return false;
    await report(session, at, { session: id, agentId, before: work, ...facts }, until - performance.now());
    return true;
  });
  if (!sent) say("No status check sent: an earlier report hasn't arrived, or was lost.");
}

let timer;
/** Whatever is still going on then is given up. */
function setLimit(ms) {
  limit = ms;
  clearTimeout(timer);
  timer = setTimeout(() => process.exit(0), Math.max(0, left()));
  timer.unref();
}

/** Ends without a word. The log gets the kind of error only, as its text can hold a path. */
async function giveUp(error) {
  try {
    const { log } = await import("./store.mjs");
    log(env, `Something went wrong: ${error?.code ?? error?.name ?? "unknown"}.`);
  } catch {}
  process.exit(0);
}

// Node prints its own warnings, and Claude Code would show them.
process.removeAllListeners("warning");
process.on("uncaughtException", giveUp);
process.on("unhandledRejection", giveUp);
process.stdout.on("error", () => {});
try {
  if (process.argv[2] === "send") {
    const { runSender } = await import("./sender.mjs");
    await runSender(env, JSON.parse(env.VERSOLLE_JOB));
  } else {
    setLimit(limit);
    await main();
  }
} catch (error) {
  await giveUp(error);
}
