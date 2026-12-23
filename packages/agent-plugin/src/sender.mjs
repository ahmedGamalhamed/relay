// Sends reports to Versolle, in an order that can't make unproven work look proven: a session's claims first, then its
// checks, then the rest. A report is kept until the server says it has it.
import { createHash } from "node:crypto";
import { request as plainRequest } from "node:http";
import { request as secureRequest } from "node:https";
import { hostname } from "node:os";
import { projectFolder, readState } from "./git.mjs";
import { couldHideFailure, log, openStore, settings } from "./store.mjs";

export const VERSION = "0.1.0";
const LONGEST_BODY = 60_000; // The server takes 64 KB.
const LONGEST_REPLY = 1_000_000;
const PATHS = { start: "/api/agent/start", report: "/api/agent/report" };
const LIVES = 40_000; // How long a background sender may take in all.
const ASK_FOR = 10_000;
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

/** Unsent items in the order to send them. What came before a session ended goes before it started again. */
function inOrder(items) {
  const start = items.find((item) => item.kind === "start");
  const ended = items.filter((item) => start && item.kind === "ended" && item.agent === "main" && item.at < start.at);
  const again = Math.max(0, ...ended.map((item) => item.at));
  const key = (item) => [Number(item.at > again), RANK[item.kind], item.at];
  return [...items].sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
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
    // Until an answer comes, nobody knows which state the server has.
    if (body.state && stateKey) session.remove(`sent-${stateKey}`);
    const { verdict, body: reply } = await send(session, PATHS.report, fit(envelope(at, body)), timeoutMs);
    if (verdict !== "arrived") return verdict;
    if (body.state && stateKey) session.set(`sent-${stateKey}`, `${fingerprint} ${at}`);
    if (typeof reply.notice === "string" && reply.notice) session.set("notice", reply.notice);
    if (typeof reply.project === "string" && body.folder) store.rememberProject(body.folder, reply.project);
    // It names the project of a claim that it knows. Another server's claim changes nothing there.
    if (body.claimed && typeof reply.project === "string") session.confirm(body.agentId, body.claimed.work);
    return verdict;
  };

  const start = async (session, at, body, timeoutMs) => {
    const { verdict, body: reply } = await send(session, PATHS.start, envelope(at, body), timeoutMs);
    if (verdict !== "arrived") return { verdict };
    if (Array.isArray(reply.checks)) session?.set("checks", JSON.stringify(reply.checks.filter((check) => typeof check === "string")));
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
        const verdict = await report(session, items.at(-1).at, { ...body, checks }, timeoutMs());
        if (verdict !== "arrived") return verdict;
      }
      return "arrived";
    }
    if (kind === "start") {
      const { verdict, reply } = await start(session, at, body, timeoutMs());
      if (reply?.notice) session.set("notice", reply.notice);
      return verdict;
    }
    // The last turn is still open, or its report didn't arrive.
    if (kind === "ended" && items[0].agent === "main" && session.get("turn") !== null) body.open = true;
    const verdict = await report(session, at, body, timeoutMs());
    if (verdict === "arrived" && closes) closeTurn(session, closes);
    return verdict;
  };

  /**
   * Sends what is unsent, oldest duties first, until all of `kinds` has arrived. The caller holds the lock. False means
   * that something didn't arrive, and then nothing after it was sent either.
   */
  const drain = async (session, { until, kinds = Object.keys(RANK), ownClaim = false, oldStarts = true }) => {
    const left = () => Math.min(ASK_FOR, until - performance.now());
    let most = Infinity; // checks in one report
    for (;;) {
      if (session.get("quiet") !== null) return false;
      const items = inOrder(session.items());
      if (!items.some((item) => kinds.includes(item.kind))) return true;
      if (left() <= 0) return false;
      const batch = [];
      for (const item of items) {
        if (left() <= 0) return false;
        if (batch.length === most || (batch.length && item.kind !== "check")) break;
        const { body, broken } = session.readItem(item);
        if (body === null && !broken) continue;
        if (body === undefined) return false;
        const expired = session.now() - item.at > WEEK || (item.kind === "start" && !oldStarts && session.now() - item.at > 600_000);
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
    while (session.items().length && performance.now() < until) {
      const sent = await inTurn(session, 0, () => drain(session, { until, ...options }));
      if (!sent) return sent;
    }
    return true;
  };

  /**
   * The sessions with something of these kinds to send that is about this folder, can be about this task, or can't be
   * read. Null if looking takes too long.
   */
  const waitingFor = (folder, kinds, until, work, id) => {
    const found = [];
    for (const session of store.sessions()) {
      for (const item of session.items()) {
        if (performance.now() >= until) return null;
        if (!kinds.includes(item.kind)) continue;
        const { body, broken } = session.readItem(item);
        const isOurs = body === undefined || broken || body?.folder === folder || (work && store.mayBeFor(session.name, item.task, work, id));
        if (!isOurs) continue;
        found.push(session);
        break;
      }
      if (performance.now() >= until) return null;
    }
    return found;
  };

  return { store, say, start, report, drain, inTurn, flush, waitingFor };
}

function closeTurn(session, at) {
  const turn = session.get("turn");
  if (turn !== null && !(Number(turn) > at)) session.remove("turn");
}

/** The folder's facts as a report has them, with the folder itself as a hash. */
export function gather(store, session, cwd, agentId, timeoutMs, stopped = null) {
  const found = readState(cwd, session.get("since"), timeoutMs);
  if (!found) return { folder: store.hash(projectFolder(cwd)) };
  const { root, ...state } = found;
  if (session.get("since") === null && state.commit) session.set("since", state.commit);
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
  const { store, say, flush, report } = openSender(env);
  const { session: id, agentId, cwd } = job;
  if (!store) {
    if (job.does === "end") say("Nothing sent: the data folder can't be used.");
    return;
  }
  const session = store.session(id);
  if (session.get("quiet") !== null) return;

  if (job.does === "state") {
    const at = session.tick();
    const closes = job.closes && job.closes + session.ahead();
    const facts = gather(store, session, cwd, agentId, 8_000, job.stopped);
    const [sent, sentAt] = (session.get(`sent-${facts.stateKey}`) ?? "").split(" ");
    // To the server a check after the last state means that the code may have changed, also once an edit is undone. So
    // each turn ends with a state that is newer than its checks.
    const isOlder = closes && Number(session.get("checked")) > Number(sentAt);
    const known = !session.items().some((item) => item.kind === "state") && sent === facts.fingerprint && !isOlder;
    if (!facts.state && !(job.stopped && session.isKnown())) say("No state sent: git didn't answer, or this isn't a git repo.");
    else if (known) closeTurn(session, closes);
    else session.put("state", at, agentId, { session: id, agentId, ...facts, stopped: job.stopped, closes: facts.state && closes });
  }
  if (job.does === "end") {
    const isNoted = () => session.items().some((item) => item.kind === "ended" && item.agent === session.agentKey(agentId) && item.at >= job.at);
    // The hook notes a session's end right after starting this. If it was stopped before that, this does.
    for (let i = 0; i < 25 && !agentId && !isNoted(); i++) await new Promise((done) => setTimeout(done, 20));
    if (!isNoted() && !session.isKnown()) return session.clear();
    if (!isNoted()) {
      const at = session.tick(job.at);
      const facts = agentId ? gather(store, session, cwd, agentId, 8_000) : { folder: store.hash(projectFolder(cwd)) };
      const body = { session: id, agentId, ...facts, stopped: "ended" };
      if (!session.put("ended", at, agentId, body)) await report(session, at, body, ASK_FOR);
      // Claude Code can say more than once that a subagent stopped.
      if (agentId) session.set(`over-${session.agentKey(agentId)}`, "");
    }
  }
  await flush(session, until);
  if (job.does === "start") {
    for (const other of store.sessions()) if ((await flush(other, until, { oldStarts: false })) === false) break;
    store.sweep();
  }
}
