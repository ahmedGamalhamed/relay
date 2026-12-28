// What the script remembers between hooks, in the plugin's data folder: reports that haven't arrived yet, and a few
// facts about each session. It holds no token, no path but a subfolder's name, no command as typed and no output. Nothing
// here throws: a full disk or a broken file must not reach the person.
import { createHash, createHmac, randomBytes } from "node:crypto";
import {
  appendFileSync, closeSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, utimesSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY; // The server keeps a session without a task that long too.
const CLAIMS_LAST = 90 * DAY; // Claude Code can resume a session for 30 days, unless someone set more.
const LONGEST_LOG = 90_000;
const LOCK_LASTS = 60_000; // Longer than any process of ours lives, so an older lock was left by a killed one.
// How long a session's end waits for the state of its last turn: git's 8 s and a slow start. The sender that waits has
// time left to send it.
export const CLOSING_LASTS = 15_000;
const TASK_KEY = /^[0-9a-f]{16}$/;
const ITEM = /^item-(start|claimed|check|state|ended)-(\d{1,15})-(\w+)-(\w+?)(?:-(\w+))?$/;
// Which task something belongs to: a task's key, or one of these. NONE is a session's time before its first claim, which
// the server adds to that first task. UNSURE can be any task.
const NONE = "none";
const UNSURE = "unsure";
const LOST = { [NONE]: "lost", [UNSURE]: "lost-any" }; // the files that say so in a session's folder
// Nobody but the person can read these files, where the system knows such a thing.
const FILE = { mode: 0o600 };
const FOLDER = { recursive: true, mode: 0o700 };

export const settings = (env) => ({
  data: env.CLAUDE_PLUGIN_DATA,
  token: env.CLAUDE_PLUGIN_OPTION_TOKEN,
  // Empty if it isn't known. It is never guessed: the token of someone's own Versolle mustn't go to versolle.com. People
  // paste the address of the MCP server too.
  address: (env.CLAUDE_PLUGIN_OPTION_URL ?? "").trim().replace(/\/+$/, "").replace(/\/mcp$/, ""),
});

function attempt(work, otherwise = null) {
  try {
    return work();
  } catch {
    return otherwise;
  }
}
const parse = (text) => attempt(() => JSON.parse(text));
const names = (folder) => attempt(() => readdirSync(folder), []);
const age = (path) => attempt(() => Date.now() - statSync(path).mtimeMs, 0);
const remove = (path) => attempt(() => (rmSync(path, { force: true }), true), false);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** On Windows a file that another process is just reading or replacing refuses for a moment. */
function patiently(work) {
  for (let tries = 0; ; tries++) {
    try {
      return work();
    } catch (error) {
      if (tries === 20 || !["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
      pause(5);
    }
  }
}

/** The file's text, null if there is none, or undefined if it can't be read. */
function read(path) {
  try {
    return patiently(() => readFileSync(path, "utf8"));
  } catch (error) {
    return error.code === "ENOENT" ? null : undefined;
  }
}

/** Writes a whole file or nothing: readers never see half of one. Throws. */
function replace(folder, name, text) {
  const temporary = join(folder, `${name}.${randomBytes(6).toString("hex")}.tmp`);
  const write = () => writeFileSync(temporary, text, FILE);
  try {
    try {
      write();
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      mkdirSync(folder, FOLDER);
      write();
    }
    patiently(() => renameSync(temporary, join(folder, name)));
  } catch (error) {
    remove(temporary);
    throw error;
  }
}

/** The random key that ids are made with. It never leaves this computer. */
function readKey(data) {
  const path = join(data, "key");
  const isKey = (text) => /^[0-9a-f]{64}$/.test(text ?? "");
  const found = read(path);
  if (isKey(found)) return found;
  if (found === undefined) return null; // It is there, but can't be read just now.
  mkdirSync(data, FOLDER);
  if (found !== null) remove(path);
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temporary, randomBytes(32).toString("hex"), FILE);
    try {
      // This fails if another script made the key first.
      linkSync(temporary, path);
    } catch {
      // Not every disk has links.
      if (read(path) === null) renameSync(temporary, path);
    }
  } finally {
    remove(temporary);
  }
  const made = read(path);
  return isKey(made) ? made : null;
}

/** One line for whoever looks into a problem. Only our own words, status codes and error codes. */
export function log(env, line) {
  const { data } = settings(env);
  if (!data) return;
  const path = join(data, "log");
  attempt(() => {
    const entry = `${new Date().toISOString()} ${line.slice(0, 300)}\n`;
    if ((attempt(() => statSync(path).size) ?? 0) + entry.length > LONGEST_LOG) {
      replace(data, "log", readFileSync(path, "utf8").slice(-LONGEST_LOG / 2).replace(/^.*\n/, ""));
    }
    appendFileSync(path, entry, FILE);
  });
}

/** Opens what is kept for one address and token, or null when the folder can't be used. */
export function openStore(env) {
  const { data, address, token } = settings(env);
  const key = data && attempt(() => readKey(data));
  if (!key) return null;
  const hash = (text) => createHmac("sha256", key).update(text).digest("hex");
  // After a change of address or token the old reports stay behind here, and are never sent to the new one.
  const owner = hash(`owner\0${address}\0${token}`).slice(0, 32);
  const home = join(data, owner);
  const folders = join(home, "folders");
  const others = names(data).filter((name) => OWNER.test(name) && name !== owner).map((name) => join(data, name));
  const nameOf = (id) => createHash("sha256").update(id).digest("hex").slice(0, 32);
  const sessionsOf = (home) => names(join(home, "sessions")).map((name) => openSession(home, name, hash, others));
  const homes = [home, ...others];
  /**
   * Whether something of a session can be about the task with this key, which is UNSURE when nobody knows it. If its own
   * task isn't known, that is so for the session that asks (`id`), and for one that ever claimed this task: the server
   * gives a check only to a task its session claimed.
   */
  const mayBeFor = (name, task, key, id) => {
    if (key === UNSURE) return true;
    return TASK_KEY.test(task) ? task === key : name === nameOf(id) || homes.some((home) => read(claimFile(home, key, name)) !== null);
  };

  return {
    hash,
    session: (id) => openSession(home, nameOf(id), hash, others),
    /** Every session there is something of. */
    sessions: () => sessionsOf(home),
    mayBeFor,
    /**
     * Whether something that was lost, or hasn't been sent, could hide a failure of the task with this key. Under another
     * token or address it never will be sent. `until` is on performance.now(). In doubt it could.
     */
    hidesFailure(key, id, until) {
      const isOver = () => performance.now() >= until;
      return homes.some((home) => {
        if (key === UNSURE ? names(join(home, "lost")).length : read(join(home, "lost", key)) !== null) return true;
        return sessionsOf(home).some((session) => {
          // Asked once for each session, as one without a project can have many checks.
          let known;
          const isFor = (task) => (TASK_KEY.test(task) ? mayBeFor(session.name, task, key, id) : (known ??= mayBeFor(session.name, UNSURE, key, id)));
          if (isOver() || (session.hasLost() && isFor(UNSURE))) return true;
          return session.items().some((item) => {
            if (isOver()) return true;
            if (!["check", "claimed"].includes(item.kind) || !isFor(item.task)) return false;
            const { body, broken } = session.readItem(item);
            return (body !== null || broken) && couldHideFailure(item, body);
          });
        });
      });
    },
    /** The project a folder without a remote used last. */
    projectOf: (folder) => read(join(folders, folder)) || undefined,
    rememberProject: (folder, slug) => attempt(() => replace(folders, folder, slug)),
    /**
     * Clears what nobody will need, whichever address it was for: anything untouched for a week, but the checks of a
     * session without a project only after 30 days.
     */
    sweep() {
      for (const owner of names(data).filter((name) => OWNER.test(name))) {
        for (const name of names(join(data, owner, "sessions"))) sweepSession(join(data, owner, "sessions", name));
        for (const name of names(join(data, owner, "lost"))) forget(join(data, owner, "lost", name), WEEK);
        for (const name of names(join(data, owner, "claims"))) forget(join(data, owner, "claims", name), CLAIMS_LAST);
        for (const name of ["sessions", "lost", "claims"]) attempt(() => rmdirSync(join(data, owner, name)));
        if (join(data, owner) === home) continue;
        for (const name of names(join(data, owner, "folders"))) forget(join(data, owner, "folders", name), WEEK);
        attempt(() => rmdirSync(join(data, owner, "folders")));
        attempt(() => rmdirSync(join(data, owner)));
      }
      for (const name of names(data)) if (name.endsWith(".tmp")) forget(join(data, name), DAY);
    },
  };
}

const OWNER = /^[0-9a-f]{32}$/;
const keyOf = (hash, work) => hash(`task\0${work}`).slice(0, 16);

const claimFile = (home, key, session) => join(home, "claims", `${key}-${session}`);

const isEvery = (body, results) => Array.isArray(body?.checks) && body.checks.every((check) => results.includes(check?.result));
export const isUnknown = (body) => isEvery(body, ["unknown"]);
/**
 * Whether a task could look proven because this never arrived. A missing pass only makes it look less so, and an unknown
 * result never blocks anything.
 */
export const couldHideFailure = ({ kind }, body) => kind === "claimed" || (kind === "check" && !isEvery(body, ["passed", "unknown"]));

/**
 * Makes an empty file, because one can often still be made on a full disk. False if it can't. One that is there already
 * gets a new date, as it is kept by its age.
 */
const leaveMark = (folder, name) =>
  attempt(() => {
    mkdirSync(folder, FOLDER);
    closeSync(openSync(join(folder, name), "a", FILE.mode));
    attempt(() => utimesSync(join(folder, name), new Date(), new Date()));
    return true;
  }, false);

const forget = (path, after) => age(path) > after && remove(path);

const kindOf = (name) => ITEM.exec(name)?.[1];
const isLost = (name) => Object.values(LOST).includes(name);
/** How long ago any of a folder's files was written. */
const idleFor = (folder, files) => Math.min(...files.map((name) => age(join(folder, name))));
const hasNoProject = (folder, files) => read(join(folder, "project")) === "none" && !files.some((name) => kindOf(name) === "claimed");

function empty(folder) {
  for (const name of names(folder)) remove(join(folder, name));
  attempt(() => rmdirSync(folder));
}

/**
 * Of a session without a project only its checks stay, in case it gets one, and the marks that say that one is missing.
 * `last` is when the session last did something, which is what they are kept by.
 */
function keepChecks(folder, last) {
  const files = names(folder);
  const isKept = (name) => kindOf(name) === "check" || isLost(name);
  const stays = (name) => isKept(name) || name === "lock" || name.endsWith(".tmp") || (name === "project" && files.some(isKept));
  for (const name of files) if (!stays(name)) remove(join(folder, name));
  attempt(() => utimesSync(join(folder, "project"), new Date(last), new Date(last)));
  attempt(() => rmdirSync(folder));
}

function sweepSession(folder) {
  const files = names(folder);
  const idle = idleFor(folder, files);
  if (idle > MONTH || (idle > WEEK && !hasNoProject(folder, files))) return empty(folder);
  if (idle > WEEK) keepChecks(folder, Date.now() - idle);
  // A command that was interrupted never gets a result, so its note stays.
  for (const name of files) if (name.startsWith("before-") || name.endsWith(".tmp")) forget(join(folder, name), DAY);
}

/** What is kept of one session, a file for each thing, so that two scripts at once can't undo each other. */
function openSession(home, name, hash, others) {
  const folder = join(home, "sessions", name);
  const lost = join(home, "lost");
  const path = (name) => join(folder, name);
  const has = (path) => read(path) !== null;
  let answer = null; // about the project, in case it can't be written down
  const answered = () => [read(path("project")), answer].find((text) => /^(none|yes)/.test(text ?? ""));
  const agentKey = (agentId) => (agentId ? hash(`agent\0${agentId}`).slice(0, 16) : "main");
  const session = {
    name,
    /** Turns false when something couldn't be written, so nobody can tell what is missing. */
    healthy: true,
    agentKey,
    get: (name) => read(path(name)) ?? null,
    set(name, text) {
      try {
        replace(folder, name, String(text));
        return true;
      } catch {
        session.healthy = false;
        return false;
      }
    },
    remove: (name) => remove(path(name)),
    /** Notes the commit the session starts from, and when. The first one counts. */
    begin(commit) {
      if (!commit || session.get("since") !== null) return;
      session.set("began", Date.now());
      session.set("since", commit);
    },
    /** What to add to the computer's clock, which was set back since the session began. */
    ahead() {
      const ahead = Number(session.get("ahead"));
      return ahead > 0 && ahead < 1e14 ? ahead : 0;
    },
    now: () => Date.now() + session.ahead(),
    /** Now, but always later than any time this session used before, and as far from the real time as those. */
    tick(clock = Date.now()) {
      const last = Number(session.get("clock"));
      let at = clock + session.ahead();
      if (last < 1e14 && at <= last) {
        // Scripts that run at once are never this far apart, so the clock was set back.
        if (last - at > 10_000) session.set("ahead", last + 1 - clock);
        at = last + 1;
      }
      session.set("clock", at);
      return at;
    },

    /** The time of the session's end. The moment before it stays free, for a state that is still being read. */
    tickEnd(clock) {
      session.tick(clock);
      return session.tick(clock);
    },

    /** Notes that a turn ended whose state is still to be read. */
    startClosing: (at) => session.set("closing", at),
    /** Notes that this state waits to be sent now, or that there is none. It can be the first of the two notes. */
    endClosing: (at) => Number(session.get("closed")) > at || session.set("closed", at),
    /** Whether the session's end has to wait for that. A new prompt starts another turn, and then it doesn't. */
    isClosing() {
      const at = Number(session.get("closing") ?? NaN);
      const waited = session.now() - at;
      return waited >= 0 && waited < CLOSING_LASTS && !(Number(session.get("turn")) > at) && !(Number(session.get("closed")) >= at);
    },

    noteName: (toolUseId) => `before-${hash(`tool\0${toolUseId}`).slice(0, 32)}`,
    readNote: (toolUseId) => parse(session.get(session.noteName(toolUseId))),

    /**
     * Whether the session has a project: true, false, or null while nobody knows. That is so again while a claim is on
     * its way, as its answer can name one.
     */
    hasProject() {
      const known = answered();
      if (known?.startsWith("yes")) return true;
      return known && !session.items().some((item) => item.kind === "claimed") ? false : null;
    },
    /** Whether the server has said if there is one. */
    hasAnswer: () => answered() !== undefined,
    /** Once a session has a project, it keeps it, also in another repo. */
    setProject(has) {
      const known = answered();
      if (known?.startsWith("yes") || (known && !has)) return;
      answer = has ? (known ? `yes ${session.now()}` : "yes") : "none";
      // Another session can find this out for one that did nothing itself.
      const idle = idleFor(folder, names(folder).filter((name) => name !== "lock"));
      if (session.set("project", answer) && idle < Infinity) attempt(() => utimesSync(path("project"), new Date(), new Date(Date.now() - idle)));
    },
    /** When the reports that waited for a project could go out, or 0 if none had to wait. */
    waitedUntil: () => Number(/^yes (\d+)$/.exec(answered() ?? "")?.[1] ?? 0),
    /** Clears a session without a project that is over, except for its checks. */
    keepChecks: (last = Date.now() - idleFor(folder, names(folder).filter((name) => name !== "lock"))) => keepChecks(folder, last),
    /** Checks that waited for 30 days go, also if it is their own session that goes on. */
    expire() {
      const files = names(folder);
      if (hasNoProject(folder, files) && idleFor(folder, files) > MONTH) empty(folder);
    },

    /** The reports that haven't been confirmed, in no order. Their files' names say what they are. */
    items: () =>
      names(folder).flatMap((name) => {
        const [, kind, at, agent, , task = UNSURE] = ITEM.exec(name) ?? [];
        return kind ? [{ name, kind, at: Number(at), agent, task }] : [];
      }),
    /** The report, null if it is gone, or undefined if it can't be read. `broken` says it never will be. */
    readItem(item) {
      const text = read(path(item.name));
      if (typeof text !== "string") return { body: text, broken: false };
      const body = parse(text);
      return body && typeof body === "object" ? { body, broken: false } : { body: null, broken: true };
    },
    /**
     * Keeps a report until it is confirmed. A new state or end takes the place of older ones. False if it can't. `task`
     * is in the file's name, to be known even if the file can't be read.
     */
    put(kind, at, agentId, body, id = randomBytes(6).toString("hex"), task = "") {
      const name = `item-${kind}-${at}-${agentKey(agentId)}-${id}${task && `-${task}`}`;
      if (!session.set(name, JSON.stringify(body))) return false;
      if (["start", "state", "ended"].includes(kind)) {
        const others = session.items().filter((item) => item.kind === kind && item.agent === agentKey(agentId) && item.at < at);
        for (const item of others) remove(path(item.name));
      }
      return true;
    },

    taskKey: (work) => keyOf(hash, work),
    /** Remembers for good that this session claimed a task, or tried to. False if it can't. */
    noteClaim: (work) => leaveMark(join(home, "claims"), `${session.taskKey(work)}-${name}`),
    /** Whether an agent of this session has claimed a task, also if the server doesn't know yet. */
    hasTask: (agentId) =>
      has(path(`task-${agentKey(agentId)}`)) || session.items().some((item) => item.kind === "claimed" && item.agent === agentKey(agentId)),
    /** Whether a subagent that claimed a task hasn't ended yet, as far as anyone here knows. */
    hasHelper() {
      const agents = [...names(folder).map((name) => /^task-(\w+)$/.exec(name)?.[1]), ...session.items().filter((item) => item.kind === "claimed").map((item) => item.agent)];
      return agents.some((agent) => agent && agent !== "main" && !has(path(`over-${agent}`)));
    },
    /** Whose task the server will add a check to that an agent runs now. */
    taskNow(agentId) {
      const own = agentId && session.hasTask(agentId) ? agentId : "";
      if (session.items().some((item) => item.kind === "claimed" && item.agent === agentKey(own))) return UNSURE;
      const claimed = own || !agentId || !session.isContinued() ? session.get(`task-${agentKey(own)}`) : UNSURE;
      if (claimed === null) return session.isContinued() || session.hasTask(own) ? UNSURE : NONE;
      return TASK_KEY.test(claimed) ? claimed : UNSURE;
    },
    /**
     * The key of the task that a number stands for in a status change. Nobody here can look a number up, but the server
     * takes a status check only for the task that the agent holds. UNSURE where the server may know of another claim.
     */
    taskHeld(agentId) {
      const task = session.isContinued() ? UNSURE : session.taskNow(agentId);
      return task === NONE ? UNSURE : task;
    },
    /** Whether there may be claims from before that nobody here knows of. */
    isContinued: () => has(path("resumed")) || others.some((home) => attempt(() => statSync(join(home, "sessions", name)))),
    /** The server has linked an agent to a task. What was lost before the session's first claim belongs to that one. */
    confirm(agentId, work) {
      session.setProject(true);
      const key = session.taskKey(work);
      let saved = session.set(`task-${agentKey(agentId)}`, key);
      if (!agentId && session.get("first") === null) {
        saved &&= session.set("first", key);
        if (has(path(LOST[NONE])) && session.markLost(key)) session.remove(LOST[NONE]);
      }
      // Without that, the next loss would be taken for another task's.
      if (!saved) session.markLost(UNSURE);
    },
    /**
     * Notes that something which could hide a failure of the task will never arrive, so that it isn't proven without
     * it.
     */
    markLost(task) {
      const known = task === NONE ? (session.get("first") ?? NONE) : task;
      return TASK_KEY.test(known) ? leaveMark(lost, known) : leaveMark(folder, LOST[known] ?? LOST[UNSURE]);
    },
    /** Whether something is lost of which nobody knows the task. */
    hasLost: () => Object.values(LOST).some((name) => has(path(name))),

    /** Waits for its turn to send for this session. False if that takes too long. `until` is on performance.now(). */
    async lock(until) {
      for (;;) {
        try {
          writeFileSync(path("lock"), String(process.pid), { ...FILE, flag: "wx" });
          // Also when this process is cut short.
          process.once("exit", session.unlock);
          return true;
        } catch (error) {
          if (error.code === "ENOENT" && attempt(() => (mkdirSync(folder, FOLDER), true))) continue;
          if (!["EEXIST", "EPERM", "EBUSY", "EACCES"].includes(error.code)) {
            remove(path("lock"));
            return false;
          }
        }
        if (takeStale(path("lock"))) continue;
        if (performance.now() >= until) return false;
        await new Promise((done) => setTimeout(done, 25));
      }
    },
    unlock() {
      process.off("exit", session.unlock);
      if (read(path("lock")) === String(process.pid)) remove(path("lock"));
    },

    /** Whether anything was ever reported of it. Outside a repo and without a project nothing is. */
    isKnown: () => names(folder).some((name) => /^(started|since|task-|item-)/.test(name)),
    /** Removes a finished session. A report written meanwhile stays, and so does its project, in case it goes on. */
    clear() {
      const files = names(folder);
      if (session.items().length || files.some(isLost)) return;
      for (const name of files) if (!ITEM.test(name) && name !== "lock" && name !== "project") remove(path(name));
    },
    /** After unlocking: an empty folder can go. */
    tidy: () => attempt(() => rmdirSync(folder)),
  };
  return session;
}

/** Takes away a lock whose process is gone. */
function takeStale(path) {
  const owner = read(path);
  if (owner === null) return true;
  if (owner === undefined) return false;
  const pid = Number(owner);
  const old = Math.abs(age(path));
  // It is empty for a moment while it is being made.
  const gone = pid > 0 ? !isRunning(pid) : old > 2_000;
  if (!gone && old < LOCK_LASTS) return false;
  // Moved away first: another script may have replaced it since it was read, and then it goes back.
  const aside = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  if (!attempt(() => (renameSync(path, aside), true))) return false;
  if (read(aside) !== owner) attempt(() => linkSync(aside, path));
  remove(aside);
  return true;
}

/** On Linux a process that has ended stays listed until its parent has seen that. In many containers nobody looks. */
const isZombie = (pid) => process.platform === "linux" && /^\d+ \(.*\) [ZX] /s.test(read(`/proc/${pid}/stat`) ?? "");

export function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return !isZombie(pid);
  } catch (error) {
    return error.code === "EPERM"; // someone else's process
  }
}
