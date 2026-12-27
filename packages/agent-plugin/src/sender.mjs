// Sends reports to Versolle, in an order that can't make unproven work look proven: a session's claims first, then its
// checks, then the rest. A report is kept until the server says it has it.
import { createHash } from "node:crypto";
import { request as plainRequest } from "node:http";
import { request as secureRequest } from "node:https";
import { hostname } from "node:os";
import { headCommit, projectFolder, readPlace, readState } from "./git.mjs";
import { couldHideFailure, log, openStore, settings } from "./store.mjs";

export const VERSION = "0.2.0";
const LONGEST_BODY = 60_000; // The server takes 64 KB.
const LONGEST_REPLY = 1_000_000;
const PATHS = { start: "/api/agent/start", report: "/api/agent/report" };
const LIVES = 40_000; // How long a background sender may take in all.
const ASK_FOR = 10_000;
export const PLACE_WITHIN = 5_000; // Without the repo's address the server can't find the project.
const WEEK = 7 * 86_400_000;

/** Sends one request. Gives null when no answer came in time. */
function post({ address, token }, path, body, timeoutMs) {
  return new Promise((done) => {
    if (timeoutMs <= 0) return done({ code: "no time left" });
    const url = new URL(address + path);
    const bytes = Buffer.from(JSON.stringify(body));
    const headers = {
      authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": bytes.length,
      "user-agent": `versolle-plugin/${VERSION}`,
    };
    const request = (url.protocol === "http:" ? plainRequest : secureRequest)(url, { method: "POST", headers, agent: false }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        text += chunk;
        if (text.length > LONGEST_REPLY) request.destroy();
      });
      response.on("end", () => finish({ status: response.statusCode, body: readJson(text) }));
      response.on("error", (error) => finish({ code: error.code }));
    });
    const timer = setTimeout(() => {
      finish({ code: "timeout" });
      request.destroy();
    }, timeoutMs);
    const finish = (reply) => {
      clearTimeout(timer);
      done(reply);
    };
    request.on("error", (error) => finish({ code: error.code }));
    request.on("close", () => finish({ code: "closed" }));
    request.end(bytes);
  });
}

function readJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** What an answer means for the report. Anything that may not come from Versolle itself counts as no answer. */
function judge(path, { status, body }) {
  if (status === 200 && (path === PATHS.start ? typeof body?.text === "string" : body?.ok === true)) return "arrived";
  if (typeof body?.error !== "string") return "later";
  if (status === 403 && /read-only/i.test(body.error)) return "readOnly";
  return status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status) ? "refused" : "later";
}

/** A state too big for one report loses file names, which are only for reading. */
function fit(report) {
  const size = () => Buffer.byteLength(JSON.stringify(report));
  while (report.state && size() > LONGEST_BODY) {
    const { files, uncommitted, commits } = report.state;
    const longest = [files, uncommitted, commits].sort((a, b) => JSON.stringify(b).length - JSON.stringify(a).length)[0];
    if (!longest.length) break;
    longest.length = Math.floor(longest.length / 2);
  }
  return report;
}

/** Splits a list so that each part fits in a report. */
function parts(list) {
  const all = [[]];
  let size = 0;
  for (const entry of list) {
    const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (size + bytes > LONGEST_BODY - 2_000 && all.at(-1).length) {
      all.push([]);
      size = 0;
    }
    all.at(-1).push(entry);
    size += bytes;
  }
  return all;
}

const RANK = { start: 1, claimed: 2, check: 3, state: 4, ended: 5 };

/**
 * Unsent items in the order to send them. What came before a session ended goes before it started again. Checks that
 * failed go before the others: a person could mark the task built in between, and then a pass must not be alone there.
 */
function inOrder(items, hasFailed) {
  const start = items.find((item) => item.kind === "start");
  const ended = items.filter((item) => start && item.kind === "ended" && item.agent === "main" && item.at < start.at);
  const again = Math.max(0, ...ended.map((item) => item.at));
  const keys = new Map(items.map((item) => [item, [Number(item.at > again), RANK[item.kind], Number(item.kind === "check" && !hasFailed(item)), item.at]]));
  return [...items].sort((a, b) => {
    const [x, y] = [keys.get(a), keys.get(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || x[3] - y[3];
  });
}

/**
 * What sends the reports. Every item holds Claude Code's own id for its session, because a sender also finishes what
 * other sessions left behind.
 */
export function openSender(env) {
  const { token, address } = settings(env);
  const store = openStore(env);
  const say = (line) => log(env, line);

  const send = async (session, path, body, timeoutMs) => {
    const reply = await post({ address, token }, path, body, timeoutMs).catch((error) => ({ code: error.code ?? error.name }));
    const verdict = judge(path, reply);
    if (verdict !== "arrived") say(`${path === PATHS.start ? "Start" : "Report"} not saved: ${reply.status ? `the server answered ${reply.status}` : `no answer (${reply.code})`}.`);
    if (verdict === "readOnly") session?.set("quiet", "");
    return { verdict, body: reply.body };
  };

  const envelope = (at, body) => ({ v: VERSION, agent: "claude-code", machine: hostname().slice(0, 100), sentAt: at, ...body });

  /** Sends one report, and keeps what the answer says. */
  const report = async (session, at, { stateKey, fingerprint, ...body }, timeoutMs) => {
    // The server keeps the newest state, so one that is older than what it has changes nothing there.
    const sent = body.state && stateKey && `sent-${stateKey}`;
    const counts = sent && !(Number(session.get(sent)?.split(" ")[1]) > at);
    // Until an answer comes, nobody knows which state the server has. It may be this one.
    if (counts && session.remove(sent)) session.set(sent, `? ${at}`);
    const { verdict, body: reply } = await send(session, PATHS.report, fit(envelope(at, body)), timeoutMs);
    if (verdict !== "arrived") return verdict;
    if (counts) session.set(sent, `${fingerprint} ${at}`);
    if (typeof reply.notice === "string" && reply.notice) session.set("notice", reply.notice);
    if (typeof reply.project === "string" && body.folder) store.rememberProject(body.folder, reply.project);
    // It names the project of a claim that it knows. Another server's claim changes nothing there.
    if (body.claimed && typeof reply.project === "string") session.confirm(body.agentId, body.claimed.work);
    return verdict;
  };

  const start = async (session, at, body, timeoutMs) => {
    const { verdict, body: reply } = await send(session, PATHS.start, envelope(at, body), timeoutMs);
    if (verdict !== "arrived") return { verdict };
    session?.setProject(typeof reply.project === "string");
    // Nothing is written for a session without a project: this isn't always its own doing, and it is kept by its age.
    if (session?.hasProject() && Array.isArray(reply.checks)) session.set("checks", JSON.stringify(reply.checks.filter((check) => typeof check === "string")));
    if (typeof reply.project === "string" && body.folder) store?.rememberProject(body.folder, reply.project);
    return { verdict, reply };
  };

  /** Sends an item, or several checks together. */
  const deliver = async (session, items, timeoutMs) => {
    const [{ kind, at }] = items;
    const { closes, gathered, ...body } = items[0].body;
    if (kind === "check") {
      for (const checks of parts(items.flatMap((item) => item.body.checks))) {
        // Dated like the newest of them, so that sending them again gives the same report.
        const verdict = await report(session, Math.max(...items.map((item) => item.at)), { ...body, checks }, timeoutMs());
        if (verdict !== "arrived") return verdict;
      }
      return "arrived";
    }
    if (kind === "start") {
      const { verdict, reply } = await start(session, at, body, timeoutMs());
      if (reply?.notice) session.set("notice", reply.notice);
      return verdict;
    }
    // The task can be another server's, or another workspace's. So the state goes only once the answer names a project,
    // as it was at the claim. If it doesn't arrive then, the claim stays here and goes again, with the state.
    if (kind === "claimed" && !session.hasProject()) {
      const { state, stateKey, fingerprint, ...claim } = body;
      const verdict = await report(session, at, claim, timeoutMs());
      if (verdict !== "arrived" || !state || !session.hasProject()) return verdict;
      const { claimed, ...facts } = body;
      return report(session, at, facts, timeoutMs());
    }
    // The last turn is still open, its report didn't arrive, or a subagent was still at its own task.
    if (kind === "ended" && items[0].agent === "main" && (session.get("turn") !== null || session.hasHelper())) body.open = true;
    const verdict = await report(session, at, body, timeoutMs());
    if (verdict === "arrived" && closes) closeTurn(session, closes);
    return verdict;
  };

  /**
   * Asks whether a session has a project, as after a compaction, which claims nothing. False if no answer came, and
   * undefined if the server refused it. `isOwn` says that this process is about that session: then it asks again later,
   * as whoever looks here next may not know where the session was.
   */
  const ask = async (session, place, until, isOwn) => {
    const body = { ...place, source: "compact" };
    const at = session.now();
    const { verdict } = await start(session, at, body, Math.min(ASK_FOR, until - performance.now()));
    if (verdict === "later" && isOwn && !session.items().some((item) => item.kind === "start")) session.put("start", at, "", body);
    return verdict === "arrived" || (verdict === "later" ? false : undefined);
  };

  /**
   * Asks when no start of a session got an answer. `placeOf` gives where the session is, if this process is about it.
   * Also undefined if nobody can tell what to ask.
   */
  const learn = async (session, until, placeOf) => {
    let place;
    for (const item of session.items()) {
      const { body } = ["start", "state"].includes(item.kind) ? session.readItem(item) : {};
      if (body) place = { session: body.session, folder: body.folder, repo: body.repo ?? body.state?.repo ?? undefined, project: body.project };
    }
    const own = place ? undefined : placeOf?.();
    return place || own ? ask(session, place ?? own, until, Boolean(own)) : undefined;
  };

  /** Without a project only the checks are kept, in case it gets one. */
  const forgetRest = (session) => {
    for (const { kind, name, agent, at } of session.items()) {
      if (!["state", "ended"].includes(kind)) continue;
      session.remove(name);
      if (kind === "ended" && agent === "main" && !(Number(session.get("started")) > at)) session.keepChecks();
    }
  };

  /**
   * What is unsent, without the end of a session whose last turn's state is still being read. Once it is there, it goes
   * before the end. The notes are read first: once they say so, that state is among the items.
   */
  const unsent = (session, isHeld = true) => {
    const isClosing = isHeld && session.isClosing();
    return session.items().filter((item) => !(isClosing && item.kind === "ended" && item.agent === "main"));
  };

  /** Waits until a session's end can go. */
  const untilClosed = async (session, until) => {
    while (session.isClosing() && performance.now() < until) await new Promise((done) => setTimeout(done, 50));
  };

  /**
   * Sends what is unsent, oldest duties first, until all of `kinds` has arrived. The caller holds the lock. False means
   * that something didn't arrive, and then nothing after it was sent either. Without a project only starts and claims
   * are ever sent, as their answer can name one. If neither is there and nobody knows, that is asked first. Without
   * `isHeld` a session's end doesn't wait for its last turn's state.
   */
  const drain = async (session, { until, kinds = Object.keys(RANK), ownClaim = false, oldStarts = true, isHeld = true, placeOf }) => {
    const left = () => Math.min(ASK_FOR, until - performance.now());
    const isOld = (item) => session.now() - item.at > (oldStarts ? WEEK : 600_000);
    let most = Infinity; // checks in one report
    const failed = new Map();
    const hasFailed = (item) => {
      if (!failed.has(item.name)) {
        const { body } = left() > 0 ? session.readItem(item) : {};
        failed.set(item.name, !body || couldHideFailure(item, body));
      }
      return failed.get(item.name);
    };
    for (;;) {
      if (session.get("quiet") !== null) return false;
      const hasProject = session.hasProject();
      if (hasProject === false) forgetRest(session);
      const all = inOrder(unsent(session, isHeld), hasFailed);
      const items = hasProject ? all : all.filter((item) => ["start", "claimed"].includes(item.kind));
      if (!(hasProject === false ? items : all).some((item) => kinds.includes(item.kind))) return true;
      if (left() <= 0) return false;
      const tells = all[0].kind === "claimed" || (all[0].kind === "start" && !isOld(all[0]));
      if (hasProject === null && !session.hasAnswer() && all.length > items.length && !tells) {
        const known = await learn(session, until, placeOf);
        if (!known) return known;
        continue;
      }
      const batch = [];
      for (const item of items) {
        if (left() <= 0) return false;
        if (batch.length === most || (batch.length && item.kind !== "check")) break;
        const { body, broken } = session.readItem(item);
        if (body === null && !broken) continue;
        if (body === undefined) return false;
        // A check that waited for a project has its week from then on.
        const expired = item.kind === "start" ? isOld(item) : session.now() - Math.max(item.at, session.waitedUntil()) > WEEK;
        if (broken || expired) {
          drop(session, { ...item, body }, broken ? "it can't be read" : "it is too old");
          continue;
        }
        // The hook that saw the claim is still reading git for it.
        if (item.kind === "claimed" && !body.gathered && !ownClaim && session.now() - item.at < 3_000) return false;
        const [first] = batch;
        if (first && (first.body.agentId !== body.agentId || first.body.folder !== body.folder)) break;
        batch.push({ ...item, body });
        if (item.kind !== "check") break;
      }
      if (!batch.length) continue;
      const verdict = await deliver(session, batch, left);
      if (verdict === "arrived") {
        for (const item of batch) session.remove(item.name);
        const [{ kind, agent, at }] = batch;
        if (kind === "ended" && agent === "main" && !(Number(session.get("started")) > at)) session.clear();
      }
      // One bad check mustn't take the others with it.
      else if (verdict === "refused" && batch.length > 1) most = 1;
      else if (verdict === "refused") drop(session, batch[0], "the server refused it");
      else return false;
    }
  };

  const drop = (session, item, why) => {
    say(`Dropped a report (${item.kind}): ${why}.`);
    // Without it the task could look proven when it isn't.
    if (couldHideFailure(item, item.body) && !session.markLost(item.task)) session.healthy = false;
    session.remove(item.name);
  };

  /** Does something while no other script sends for the session. Gives undefined if its turn didn't come in time. */
  const inTurn = async (session, until, work) => {
    if (!(await session.lock(until))) return undefined;
    try {
      return await work();
    } finally {
      session.unlock();
      session.tidy();
    }
  };

  /** Sends all of a session's items, unless another sender is at it. That one looks again before it stops. */
  const flush = async (session, until, options = {}) => {
    const isWaiting = () => {
      const items = unsent(session);
      return items.some((item) => item.kind !== "check") || (items.length > 0 && session.hasProject() !== false);
    };
    while (isWaiting() && performance.now() < until) {
      const sent = await inTurn(session, 0, () => drain(session, { until, ...options }));
      if (!sent || session.hasProject() === false) return sent;
    }
    return true;
  };

  /**
   * The sessions with something of these kinds to send that is about this folder, can be about the task with this key, or
   * can't be read. Null if looking takes too long.
   */
  const waitingFor = (folder, kinds, until, key, id) => {
    const found = [];
    for (const session of store.sessions()) {
      // One without a project has nothing to send.
      for (const item of session.hasProject() === false ? [] : session.items()) {
        if (performance.now() >= until) return null;
        if (!kinds.includes(item.kind)) continue;
        const { body, broken } = session.readItem(item);
        const isOurs = body === undefined || broken || body?.folder === folder || (key && store.mayBeFor(session.name, item.task, key, id));
        if (!isOurs) continue;
        found.push(session);
        break;
      }
      if (performance.now() >= until) return null;
    }
    return found;
  };

  return { store, say, start, report, ask, learn, drain, inTurn, flush, untilClosed, waitingFor };
}

/** Where a session is, as its start says it. Null outside a repo, unless the folder was opened with a project. */
export function findPlace(store, id, cwd, timeoutMs) {
  const place = readPlace(cwd, timeoutMs);
  const folder = store?.hash(projectFolder(cwd));
  const project = place?.repo ? undefined : folder && store.projectOf(folder);
  if (!place && !project) return null;
  return { commit: place?.commit, body: { session: id, folder, repo: place?.repo ?? undefined, project } };
}

function closeTurn(session, at) {
  const turn = session.get("turn");
  if (turn !== null && !(Number(turn) > at)) session.remove("turn");
}

/** The folder's facts as a report has them, with the folder itself as a hash. */
export function gather(store, session, cwd, agentId, timeoutMs, stopped = null) {
  // Without git, which may not answer in time: a later state would take the session's own first commit for the one it
  // started from.
  if (session.get("since") === null) session.begin(headCommit(cwd));
  const found = readState(cwd, session.get("since"), timeoutMs, Number(session.get("began")) || null);
  if (!found) return { folder: store.hash(projectFolder(cwd)) };
  const { root, ...state } = found;
  session.begin(state.commit);
  const folder = store.hash(root);
  const project = state.repo ? undefined : store.projectOf(folder);
  // A subagent without a task of its own reports on the main session's folder.
  const stateKey = session.agentKey(session.hasTask(agentId) ? agentId : "");
  const fingerprint = createHash("sha256").update(JSON.stringify([state, stopped, folder])).digest("hex");
  return { folder, project, state, stateKey, fingerprint };
}

/** The background process: `job` is what the hook that started it wants done. */
export async function runSender(env, job) {
  setTimeout(() => process.exit(0), LIVES).unref();
  const until = LIVES - 2_000;
  const { store, say, ask, inTurn, flush, report, untilClosed } = openSender(env);
  const { session: id, agentId, cwd } = job;
  if (!store) {
    if (job.does === "end") say("Nothing sent: the data folder can't be used.");
    return;
  }
  const session = store.session(id);
  // A start goes on for the other sessions, and for the clean-up.
  if (session.get("quiet") !== null && job.does !== "start") return;

  if (job.does === "ask") {
    const found = findPlace(store, id, cwd, PLACE_WITHIN)?.body ?? { session: id, folder: store.hash(projectFolder(cwd)) };
    // A repo's address says enough. A project's name goes along only where there is none, as the server prefers it.
    const place = found.repo ? found : { ...found, project: job.project };
    if (!found.repo || !session.hasProject()) await inTurn(session, until, () => ask(session, place, until, true));
  }
  const closes = job.closes && job.closes + session.ahead();
  if (job.does === "state" && session.hasProject() === false) {
    if (closes) closeTurn(session, closes);
  } else if (job.does === "state") {
    const read = session.tick();
    const facts = gather(store, session, cwd, agentId, 8_000, job.stopped);
    // If the session's end is already waiting for this, it goes just before that end, and after all else.
    const end = Math.max(...session.items().filter((item) => item.kind === "ended" && item.agent === "main").map((item) => item.at));
    const at = closes && end < read && end > closes && session.isClosing() ? end - 1 : read;
    const [sent, sentAt] = (session.get(`sent-${facts.stateKey}`) ?? "").split(" ");
    // To the server a check after the last state means that the code may have changed, also once an edit is undone. So
    // each turn ends with a state that is newer than its checks.
    const isOlder = closes && Number(session.get("checked")) > Number(sentAt);
    const known = !session.items().some((item) => item.kind === "state") && sent === facts.fingerprint && !isOlder;
    if (!facts.state && !(job.stopped && session.isKnown())) say("No state sent: git didn't answer, or this isn't a git repo.");
    else if (known) {
      // A compaction or a commit in the middle of a turn ends nothing.
      if (closes) closeTurn(session, closes);
    }
    else session.put("state", at, agentId, { session: id, agentId, ...facts, stopped: job.stopped, closes: facts.state && closes });
  }
  if (closes) session.endClosing(closes);
  if (job.does === "end" && !agentId && session.hasProject() === false) {
    // The session may be back already.
    if (!(Number(session.get("started")) > job.at + session.ahead())) session.keepChecks(Date.now());
  } else if (job.does === "end") {
    const isNoted = () => session.items().some((item) => item.kind === "ended" && item.agent === session.agentKey(agentId) && item.at >= job.at);
    // The hook notes a session's end right after starting this. If it was stopped before that, this does.
    for (let i = 0; i < 25 && !agentId && !isNoted(); i++) await new Promise((done) => setTimeout(done, 20));
    if (!isNoted() && !session.isKnown()) return session.clear();
    if (!isNoted()) {
      const at = session.tickEnd(job.at);
      const facts = agentId ? gather(store, session, cwd, agentId, 8_000) : { folder: store.hash(projectFolder(cwd)) };
      const body = { session: id, agentId, ...facts, stopped: "ended" };
      if (!session.put("ended", at, agentId, body) && session.hasProject()) await report(session, at, body, ASK_FOR);
      // Claude Code can say more than once that a subagent stopped.
      if (agentId) session.set(`over-${session.agentKey(agentId)}`, "");
    }
    if (!agentId) await untilClosed(session, until);
  }
  await flush(session, until, { placeOf: () => findPlace(store, id, cwd, PLACE_WITHIN)?.body });
  if (job.does === "start") {
    for (const other of store.sessions()) if ((await flush(other, until, { oldStarts: false })) === false) break;
    store.sweep();
  }
}
