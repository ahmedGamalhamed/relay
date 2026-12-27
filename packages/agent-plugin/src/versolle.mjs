#!/usr/bin/env node
// What Claude Code runs at each hook. It reads one hook input and picks its work from the event. It never blocks or
// changes anything, prints only the brief and the message that someone else has the task, and always ends with 0.
// "versolle.mjs send" is the background process that sends reports, so that nobody waits for them.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Claude Code stops a hook after its time (see hooks.json) and shows that to the person, so this stops earlier by itself.
// Times are on performance.now(), which leaves out what the computer needs to start the process. On a busy one that can be
// a second.
const LONG = 13_500;
const LIMITS = { SessionStart: LONG, PreToolUse: LONG, PostToolUse: LONG, PostToolUseFailure: LONG, SessionEnd: 1_200 };
const OTHERWISE = 2_000;
const CLAIM_LIMIT = 2_700;
let limit = LIMITS.PreToolUse;
const left = () => limit - performance.now();

const WORK = /^wrk_[0-9a-f-]{36}$/;
const NUMBER = /^[a-z][a-z0-9]{0,6}-[1-9][0-9]{0,8}$/i; // such as ENG-42, as parseNumber in packages/shared reads it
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
  // Claude Code can pass on the token without the address. Said once for each start, and SessionEnd has no time for it.
  if (!env.CLAUDE_PLUGIN_OPTION_URL?.trim()) {
    if (event === "SessionStart") (await import("./store.mjs")).log(env, "Nothing is sent: the plugin's address isn't set.");
    return;
  }
  const job = { session: input.session_id, cwd: input.cwd, at: Date.now() };

  if (event === "SessionEnd") {
    // First of all: Claude Code waits 1.5 s in all, and then it may stop this halfway.
    startSender({ ...job, does: "end" });
    return sessionEnded(input, job.at);
  }
  if (event === "SessionStart") return sessionStarted(input, job);
  if (event === "UserPromptSubmit") return prompted(input);
  if (event === "PreToolUse") return beforeTool(input, job);
  if (event === "PostToolUse" || event === "PostToolUseFailure") return afterTool(input, job);
  if (event === "Stop" || event === "Interrupt") return turnEnded(job);
  if (event === "StopFailure") return turnEnded({ ...job, stopped: input.error === "rate_limit" ? "limit" : "error" });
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
  const { findPlace, openSender, PLACE_WITHIN } = await import("./sender.mjs");
  const { store, start, drain, inTurn, untilClosed, waitingFor, say } = openSender(env);
  const session = store?.session(input.session_id);
  session?.expire();
  const at = session?.tick(job.at) ?? job.at;
  const place = findPlace(store, input.session_id, input.cwd, Math.min(PLACE_WITHIN, left()));
  // Every start also sends what other sessions left, and cleans up.
  if (!place) return store && startSender({ ...job, does: "start" });

  session?.remove("quiet");
  session?.set("started", at);
  session?.begin(place.commit);

  // After /clear the old session's end may still be on its way, and until it is there the task looks taken.
  if (store) {
    const until = performance.now() + left() / 2;
    for (const other of waitingFor(place.body.folder, ["ended"], until) ?? []) {
      // Not for long, or its task would look taken. Then its end goes as one in the middle of a turn.
      await untilClosed(other, performance.now() + (until - performance.now()) / 2);
      await inTurn(other, until, () => drain(other, { until, kinds: ["ended"], oldStarts: false, isHeld: false }));
    }
  }
  const source = String(input.source ?? "startup");
  // It may have claimed something before, and its files are gone.
  if (!["startup", "clear", "compact"].includes(source)) session?.set("resumed", "");
  const body = { ...place.body, source };
  const { reply } = await start(session, at, body, left() - 200);
  // Tried again in the background: without it, a resumed session still counts as ended. A compaction changes nothing.
  if (source !== "compact" && reply) for (const item of session?.items() ?? []) if (item.kind === "start") session.remove(item.name);
  if (source !== "compact" && !reply) session?.put("start", at, "", body);
  if (store) startSender({ ...job, does: "start" });
  else say("The data folder can't be used, so nothing is recorded.");
  if (reply) await print("SessionStart", reply.text.slice(0, 9_500));
}

/** Sends the state that the turn leaves, and notes that it is on its way, as the session can end before it is read. */
async function turnEnded(job) {
  // First of all, as Claude Code may stop this halfway.
  startSender({ ...job, does: "state", closes: job.at });
  const { openStore } = await import("./store.mjs");
  const session = openStore(env)?.session(job.session);
  if (session && session.get("quiet") === null && session.hasProject() !== false) session.startClosing(job.at + session.ahead());
}

/** Leaves a note that the session ended, which stays until the server knows. */
async function sessionEnded(input, endedAt) {
  const { openStore } = await import("./store.mjs");
  const { projectFolder } = await import("./git.mjs");
  const store = openStore(env);
  if (!store) return;
  const session = store.session(input.session_id);
  if (session.get("quiet") !== null || !session.isKnown()) return;
  if (session.hasProject() === false) return session.keepChecks(Date.now());
  const folder = store.hash(projectFolder(input.cwd));
  session.put("ended", session.tickEnd(endedAt), "", { session: input.session_id, folder, stopped: "ended" });
}

/** Tells the agent once if someone else has its task. Asks nobody: the message came with an earlier answer. */
async function prompted(input) {
  const { openStore } = await import("./store.mjs");
  const session = openStore(env)?.session(input.session_id);
  if (!session || session.get("quiet") !== null) return;
  session.set("turn", session.tick());
  const notice = session.get("notice");
  if (notice && session.remove("notice")) await print("UserPromptSubmit", notice.slice(0, 2_000));
}

async function subagentStopped(input, job) {
  const { openStore } = await import("./store.mjs");
  // Claude Code sends this for helpers of its own too. Only one that claimed a task has a run to end.
  const { agent_id: agentId } = input;
  const session = openStore(env)?.session(input.session_id);
  if (!agentId || !session?.hasTask(agentId) || session.get(`over-${session.agentKey(agentId)}`) !== null) return;
  startSender({ ...job, does: "end", agentId });
}

const isShell = (tool) => tool === "Bash" || tool === "PowerShell";
/** The name of an MCP tool without its server's, as people may also have Versolle connected by themselves. */
const toolName = (tool) => /^mcp__.+__(\w+)$/.exec(tool)?.[1];
/** A task's id or number, also from a link to the task in the app. */
const workId = (value) => {
  const id = typeof value === "string" ? (/\/app\/work\/([^/?#\s]+)/.exec(value)?.[1] ?? value) : "";
  if (WORK.test(id)) return id;
  return NUMBER.test(id.trim()) ? id.trim() : undefined;
};

async function beforeTool(input, job) {
  if (isShell(input.tool_name)) return beforeCommand(input);
  const name = toolName(input.tool_name);
  const args = input.tool_input ?? {};
  const isDone = name === "mark_built" || (["update_work", "leave_handoff"].includes(name) && DONE.includes(args.status?.trim?.()));
  if (isDone && workId(args.id)) return beforeStatus(input, workId(args.id));
  if (name === "leave_handoff") return beforeHandoff(input, job);
}

async function afterTool(input, job) {
  if (isShell(input.tool_name)) {
    try {
      return await afterCommand(input, job);
    } catch (error) {
      // It may have been a failed check, so nothing may be proven without it.
      const { openStore } = await import("./store.mjs");
      const session = openStore(env)?.session(input.session_id);
      session?.markLost(session.taskNow(input.agent_id));
      throw error;
    }
  }
  // A refused call arrives as a failure.
  if (input.hook_event_name !== "PostToolUse") return;
  const name = toolName(input.tool_name);
  if (CLAIMS.includes(name)) return claimed(input, job);
  if (name === "open_project" || name === "create_project") return opened(input, job, name);
}

/** A tool's reply is a list of text blocks, or JSON as a string. */
function readReply(reply) {
  const text = Array.isArray(reply) ? reply.find((block) => block?.type === "text")?.text : reply;
  return typeof text === "string" ? JSON.parse(text) : undefined;
}

/**
 * The checks in a command, ready to be sent apart from their result. None of this gives away what else it holds, and
 * `swapped` stays here. `tops` are the ways to write the repo's folder, each with the folder that the command starts in.
 */
async function readChecks(store, session, input, root, tops) {
  const { parseChecks } = await import("./checks.mjs");
  let listed = [];
  try {
    listed = JSON.parse(session.get("checks") ?? "[]");
  } catch {}
  const shell = input.tool_name === "PowerShell" ? "powershell" : "bash";
  const read = ([top, cwd]) => parseChecks(input.tool_input.command, { shell, cwd, root: top, listed, exists: existsSync });
  const found = tops.map(read).sort((a, b) => b.length - a.length)[0];
  if (!found.length) return { checks: [] };
  const checks = found.map(({ kind, core, shown, exact, trimmed, subdir, full, whole, listed, why, swapped }) => {
    // The same everywhere when it says nothing more than what is sent. Otherwise nobody can guess the rest from it.
    const whichCommand = JSON.stringify([subdir, exact]);
    const checkId = trimmed ? store.hash(whichCommand) : createHash("sha256").update(whichCommand).digest("hex");
    // The server takes 1,000 characters, and doesn't count a pass that has more.
    const short = (text) => text && text.slice(0, 1_001);
    return { checkId, kind, core: short(core), shown: short(shown), subdir: short(subdir), full, whole, listed: short(listed), why, swapped };
  });
  // All that a result depends on, to see later whether another plugin changed the command. As a hash, since it holds
  // the command as typed.
  const command = store.hash(JSON.stringify(found.map(({ subdir, exact, full, whole, why, swapped }) => [subdir, exact, full, whole, why, swapped])));
  return { checks, command, folder: store.hash(root), places: found.map(({ places, named }) => ({ places, named })) };
}

/** The same before the command has run, from the folder that Claude Code gives. */
async function readFirst(store, session, input) {
  if (typeof input.tool_input?.command !== "string") return { checks: [] };
  const { repoRoot } = await import("./git.mjs");
  const cwd = realFolder(input.cwd);
  const repo = repoRoot(cwd);
  const root = repo ?? cwd;
  if (!repo && !store.projectOf(store.hash(root))) return { checks: [] };
  const from = relative(root, cwd);
  // The command may name the folder the way Claude Code does, for instance through a link, or as it really is.
  const asWritten = resolve(input.cwd, relative(cwd, root));
  const tops = [[root, cwd], ...(asWritten === root ? [] : [[asWritten, input.cwd]])];
  return { ...(await readChecks(store, session, input, root, tops)), root, from };
}

/** For each check, whether it works in a folder that the repo's content id says nothing about. Null if nobody can tell. */
async function findApart(root, places) {
  const { leavesOut, repoRoot } = await import("./git.mjs");
  const known = places.flatMap(({ places }) => places).filter((place) => place !== null);
  const isLeftOut = leavesOut(root, known, Math.min(4_000, left() - 1_000));
  const isElsewhere = (path) => {
    const top = repoRoot(statSync(path).isDirectory() ? path : dirname(path));
    return top && top !== root;
  };
  return places.map(({ places, named }) => {
    const answers = [...places.map((place) => place && isLeftOut(place)), ...named.map(isElsewhere)];
    return answers.includes(true) || (answers.includes(null) ? null : false);
  });
}

async function beforeCommand(input) {
  const { openStore } = await import("./store.mjs");
  const store = openStore(env);
  const session = store?.session(input.session_id);
  if (!session || session.get("quiet") !== null) return;
  const { checks, command, root, from, folder, places } = await readFirst(store, session, input);
  if (!checks.length || typeof input.tool_use_id !== "string") return;
  const { contentId } = await import("./git.mjs");
  const apart = await findApart(root, places);
  const id = !apart.includes(false) ? null : contentId(root, left() - 1_000);
  session.set(session.noteName(input.tool_use_id), JSON.stringify({ checks, command, folder, from, apart, contentId: id }));
}

/**
 * The repo that a check began in, and the ways to write its folder. After the command the shell may be in another
 * folder, or another repo.
 */
async function rootOf(store, folder, cwd) {
  const { repoRoot } = await import("./git.mjs");
  for (const start of [cwd, env.CLAUDE_PROJECT_DIR, process.cwd()]) {
    for (let at = start; at; ) {
      const root = repoRoot(at);
      if (!root) break;
      if (store.hash(root) === folder) return { root, written: [...new Set([root, ...parentsOf(at).filter((path) => realFolder(path) === root)])] };
      at = dirname(root) === root ? "" : dirname(root);
    }
  }
  return { root: null, written: [] };
}

const parentsOf = (path) => (dirname(path) === path ? [path] : [path, ...parentsOf(dirname(path))]);

/**
 * The checks of a command that has run. `isAsNoted` says that it is still the one the note is about: another plugin can
 * change a command before it runs, and then what was noted didn't run like that.
 */
async function readAgain(store, session, input, note) {
  const { root, written } = await rootOf(store, note.folder, input.cwd);
  if (!root || typeof input.tool_input?.command !== "string") return { root, ran: [], isAsNoted: false };
  const tops = written.map((top) => [top, join(top, String(note.from))]);
  const { checks, command } = await readChecks(store, session, input, root, tops);
  return { root, ran: checks, isAsNoted: checks.length > 0 && command === note.command };
}

/** Whether a command commits. Looks at it piece by piece, as a pattern for all of it is slow on long ones. */
const isCommit = (command) =>
  typeof command === "string" &&
  command.split(/[|;&\n]/).some((part) => {
    const git = part.search(/\bgit\b/);
    return git >= 0 && /\scommit\b/.test(part.slice(git));
  });

async function afterCommand(input, job) {
  const { log, openStore } = await import("./store.mjs");
  const store = openStore(env);
  const session = store?.session(input.session_id);
  if (!session || session.get("quiet") !== null) return;
  const { session_id: id, agent_id: agentId, tool_use_id: toolUseId } = input;
  const found = session.readNote(toolUseId);
  const note = Array.isArray(found?.checks) && typeof found.command === "string" ? found : null;
  const first = note ?? (await readFirst(store, session, input));
  const commits = isCommit(input.tool_input?.command);
  const send = () => startSender({ ...job, agentId, does: commits ? "state" : "send" });
  if (!first.checks.length || typeof toolUseId !== "string") return commits && send();

  const { outcomeOf, resultOf } = await import("./outcome.mjs");
  const { root, ran, isAsNoted } = note ? await readAgain(store, session, input, note) : { root: first.root, ran: first.checks, isAsNoted: true };
  const outcome = outcomeOf(input, ran, (subdir) => (root ? join(root, subdir) : null));
  if (outcome) {
    const at = session.tick();
    session.set("checked", at);
    const task = session.taskNow(agentId);
    // Of a changed command nobody can tell whether what was noted passed. If it failed, both count as failed: what was
    // noted and what really ran. A check that is in both belongs to what ran, and has failed if either form shows it.
    const UNCLEAR = { result: "unknown", why: "hidden" };
    const isFailed = outcome.result === "failed";
    const sameIn = (list, { checkId }) => list.find((check) => check.checkId === checkId);
    const both = () => [
      ...ran.map((check) => (sameIn(first.checks, check)?.why === null ? { ...check, why: null } : check)),
      ...first.checks.filter((check) => !sameIn(ran, check)),
    ];
    const checks = isAsNoted || !isFailed ? first.checks : both();
    const rows = (contentId, changed) =>
      checks.map((check, i) => {
        const { swapped, ...sent } = check;
        const { result, why } = isAsNoted || isFailed ? resultOf(check, outcome) : UNCLEAR;
        const apart = isAsNoted ? note?.apart?.[i] : null;
        const isCovered = apart === false;
        let known = { result, why };
        if (result === "passed" && apart === true) known = { result, why: "elsewhere" };
        else if (result === "passed" && changed) known = { result: "unknown", why: "changed" };
        return { ...sent, ...known, toolUseId, contentId: known.result === "unknown" || !isCovered ? null : contentId, ranAt: at };
      });
    const save = (contentId = null, changed = false) =>
      session.put("check", at, agentId, { session: id, agentId, folder: first.folder, checks: rows(contentId, changed) }, session.noteName(toolUseId).slice(7), task);
    // A failure is kept at once, in case this is stopped while git works.
    const isKept = isFailed && save();
    // Without its note nobody knows where the command began, so which check failed can be lost too.
    if (!note && isFailed && rows().some((row) => row.result !== "failed")) session.markLost(task);
    const { contentId } = await import("./git.mjs");
    const isSure = rows().some((row) => row.result !== "unknown");
    const after = isSure && isAsNoted && note?.contentId ? contentId(root, left() - 1_000) : null;
    const same = after !== null && after === note.contentId;
    if (!save(same ? after : null, after !== null && !same) && !isKept) {
      log(env, "A check couldn't be saved.");
      // Without a trace of it, a failure could go unnoticed. So the server has to know now.
      const hasFailed = rows().some((row) => row.result === "failed");
      if (hasFailed && !session.markLost(task) && session.hasProject()) {
        const { openSender } = await import("./sender.mjs");
        await openSender(env).report(session, at, { session: id, agentId, folder: first.folder, checks: rows(null, false) }, left() - 100);
      }
    }
  }
  session.remove(session.noteName(toolUseId));
  if (outcome || commits) send();
}

/** Links the session, or a subagent of it, to the task it claimed. */
async function claimed(input, job) {
  setLimit(CLAIM_LIMIT);
  const reply = readReply(input.tool_response);
  const work = reply?.work?.id;
  if (!WORK.test(work) || !CLAIM.test(reply.session)) return;
  const { gather, openSender } = await import("./sender.mjs");
  const { store, drain, inTurn } = openSender(env);
  const session = store?.session(input.session_id);
  if (!session || session.get("quiet") !== null) return;
  const { session_id: id, agent_id: agentId, tool_use_id: toolUseId } = input;
  const at = session.tick();
  session.remove(`over-${session.agentKey(agentId)}`);
  const task = session.taskKey(work);
  const body = { session: id, agentId, claimed: { work, session: reply.session } };
  const name = session.noteName(toolUseId).slice(7);
  if (!session.noteClaim(work)) session.markLost(task);
  // Kept at once, in case this is stopped while git works. Other senders wait a moment for the rest. The facts stay here
  // until the server knows the task's project.
  session.put("claimed", at, agentId, body, name, task);
  const facts = gather(store, session, input.cwd, agentId, Math.min(1_300, left() - 800));
  if (!session.put("claimed", at, agentId, { ...body, ...facts, gathered: true }, name, task)) session.markLost(task);
  const until = performance.now() + left() - 100;
  await inTurn(session, until, () => drain(session, { until, kinds: ["claimed"], ownClaim: true }));
  if (session.items().length) startSender({ ...job, does: "send" });
}

/**
 * Remembers which project a folder without a remote belongs to. If the session had no project, it may have one now. The
 * server says so: the tool can be another server's, or another workspace's.
 */
async function opened(input, job, tool) {
  const isNew = tool === "create_project";
  const reply = readReply(input.tool_response);
  const { slug, name, repoUrl } = (isNew ? reply : reply?.project) ?? {};
  if (typeof slug !== "string" || !/^[a-z0-9-]{1,100}$/.test(slug)) return;
  // Other services have tools of these names too, and their project's name mustn't go to Versolle.
  const isWhole = isNew || (typeof reply.created === "boolean" && Array.isArray(reply.context));
  if (!isWhole || typeof name !== "string" || !(repoUrl === null || typeof repoUrl === "string")) return;
  const { openStore } = await import("./store.mjs");
  const { projectFolder } = await import("./git.mjs");
  const store = openStore(env);
  if (!store) return;
  // A new project's answer has less to tell it by, so there the folder waits for the server's answer.
  if (!isNew) store.rememberProject(store.hash(projectFolder(input.cwd)), slug);
  if (isNew || !store.session(input.session_id).hasProject()) startSender({ ...job, does: "ask", project: slug });
}

/**
 * The server judges a task by the state that comes with this. If a check or a claim can't get there first, nothing is
 * sent, and the task isn't Verified. It is never tried again: later it would vouch for another call.
 */
async function beforeStatus(input, work) {
  const { gather, openSender } = await import("./sender.mjs");
  const { isUnknown } = await import("./store.mjs");
  const { store, say, learn, drain, inTurn, report, waitingFor } = openSender(env);
  const session = store?.session(input.session_id);
  if (!session || session.get("quiet") !== null) return;
  if (session.hasProject() === false) return say("No status check sent: the session has no project.");
  const { session_id: id, agent_id: agentId } = input;
  const at = session.tick();
  const facts = gather(store, session, input.cwd, agentId, Math.min(8_000, left() - 3_000));
  const until = performance.now() + left() - 100;
  const kinds = ["claimed", "check"];
  // Asked again after each step, as a claim that arrives can tell which task a number is.
  const task = () => (WORK.test(work) ? session.taskKey(work) : session.taskHeld(agentId));
  const others = waitingFor(facts.folder, kinds, until, task(), id);
  if (!others) return say("No status check sent: looking for earlier reports took too long.");
  for (const other of others) {
    const arrived = await inTurn(other, until, () => drain(other, { until, kinds, oldStarts: false }));
    if (!other.healthy || (!arrived && store.hidesFailure(task(), id, until))) return say("No status check sent: another session's report hasn't arrived.");
  }
  const sent = await inTurn(session, until, async () => {
    const placeOf = () => ({ session: id, folder: facts.folder, repo: facts.state?.repo ?? undefined, project: facts.project });
    const arrived = await drain(session, { until, kinds, placeOf });
    // With nothing to send, nobody has asked yet.
    if (arrived && session.hasProject() === null) await learn(session, until, placeOf);
    if (!session.hasProject()) return false;
    // Only an unknown result changes nothing when it is missing.
    if (!arrived && !session.items().every((item) => !kinds.includes(item.kind) || isUnknown(session.readItem(item).body))) return false;
    if (!session.healthy || store.hidesFailure(task(), id, until)) return false;
    await report(session, at, { session: id, agentId, before: work, ...facts }, until - performance.now());
    return true;
  });
  if (!sent) say("No status check sent: an earlier report hasn't arrived or was lost, or there is no project.");
}

/** A handoff holds the facts as the server has them, so they go there first. What doesn't arrive in time goes later. */
async function beforeHandoff(input, job) {
  const { gather, openSender } = await import("./sender.mjs");
  const { store, drain, inTurn } = openSender(env);
  const session = store?.session(input.session_id);
  if (!session || session.get("quiet") !== null || session.hasProject() === false) return;
  const { session_id: id, agent_id: agentId } = input;
  const at = session.tick();
  const facts = gather(store, session, input.cwd, agentId, Math.min(8_000, left() - 3_000));
  if (facts.state) session.put("state", at, agentId, { session: id, agentId, ...facts });
  const until = performance.now() + left() - 100;
  const placeOf = () => ({ session: id, folder: facts.folder, repo: facts.state?.repo ?? undefined, project: facts.project });
  await inTurn(session, until, () => drain(session, { until, kinds: ["claimed", "check", "state"], placeOf }));
  if (session.items().length) startSender({ ...job, does: "send" });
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
