// Says exactly what a working folder holds, and what changed in it, without changing anything there.
// Two different contents must never get the same id. When in doubt the answer is null.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

const LIMIT_MS = 4_000; // For who gives no limit.
const MOST = 50;
const PREFIX = "versolle-git-";
const EMPTY = "empty ";
const windows = process.platform === "win32";
// Without this, Windows would run a git.exe that lies in the repo itself.
if (windows) process.env.NoDefaultCurrentDirectoryInExePath = "1";

// Nothing may run or be written in the person's repo: no file monitor, and no hook from a file or from the settings.
// Git LFS stores files and installs hooks whenever git reads a changed file through it, so both go to the temporary
// folder. The first time in a repo it also edits the repo's settings, so there it is left out.
const quiet = (repo, temp) => [
  "core.fsmonitor=false", "hook.post-index-change.enabled=false", `core.hooksPath=${join(temp, "hooks")}`,
  `lfs.storage=${join(temp, "lfs")}`,
  ...(repo.usesLfs ? [] : ["filter.lfs.process=", "filter.lfs.clean=", "filter.lfs.required=false"]),
];
// Settings that let "git add" miss an edit, fail over line endings, or write outside the temporary folder.
const EXACT = [
  "core.untrackedCache=false", "core.splitIndex=false", "core.sparseCheckout=false", "core.ignoreStat=false",
  "core.trustctime=true", "core.checkStat=default", "core.ignoreCase=false", "core.safecrlf=false",
  "add.ignoreErrors=false", ...(windows ? [] : ["core.fileMode=true"]),
];
// These would point git at another repo than the folder's own.
const ELSEWHERE = [
  "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE", "GIT_PREFIX",
];

/**
 * Runs git and gives its output as bytes. Throws when it fails or the time is up. Git starts in the temporary folder and
 * goes to the repo by itself: Windows looks for a program in the folder it starts in, and not every Node prevents that.
 */
function run(repo, { temp, deadline }, args, { settings = [], env = {}, input } = {}) {
  const left = Math.ceil(deadline - performance.now());
  if (left <= 0) throw new Error("No time left");
  const base = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };
  for (const name of ELSEWHERE) delete base[name];
  const result = spawnSync("git", ["-C", repo.root, ...[...quiet(repo, temp), ...settings].flatMap((setting) => ["-c", setting]), ...args], {
    cwd: temp,
    env: { ...base, ...env },
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
    timeout: left,
    maxBuffer: 2 ** 30,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) throw result.error ?? Object.assign(new Error(`git ${args[0]} failed`), { status: result.status });
  return result.stdout;
}

/** The repo a folder is in. Read from its files, because asking git takes another process. */
function locate(cwd) {
  let root = realpathSync.native(cwd);
  while (!existsSync(join(root, ".git"))) {
    if (dirname(root) === root) throw new Error("Not in a git repo");
    root = dirname(root);
  }
  const dir = gitFolder(root);
  if (!existsSync(join(dir, "HEAD"))) throw new Error("Not a git folder");
  const shared = join(dir, "commondir");
  const common = existsSync(shared) ? resolve(dir, readFileSync(shared, "utf8").trimEnd()) : dir;
  const config = readFileSync(join(common, "config"), "utf8");
  const usesLfs = /\[lfs\][^[]*repositoryformatversion/i.test(config);
  // Settings can name another folder as the repo's content. A linked worktree doesn't follow the shared file in this.
  const own = attempt(() => readFileSync(join(dir, "config.worktree"), "utf8"), "");
  for (const [, value] of `${dir === common ? config : ""}\n${own}`.matchAll(/^[ \t]*(?:\[.*\])?[ \t]*worktree[ \t]*=(.*)$/gim)) {
    const path = value.trim().replace(/^"(.*)"$/, "$1").replaceAll("\\\\", "\\");
    if (realpathSync.native(resolve(dir, path)) !== root) throw new Error("The content is in another folder");
  }
  return { root, dir, common, index: join(dir, "index"), log: join(dir, "logs", "HEAD"), objects: join(common, "objects"), usesLfs };
}

/** In a linked worktree or a submodule .git is a file that names the real folder. */
function gitFolder(root) {
  const dir = join(root, ".git");
  return statSync(dir).isFile() ? resolve(root, readFileSync(dir, "utf8").replace(/^gitdir: /, "").trimEnd()) : dir;
}

/**
 * Claude Code puts linked worktrees inside the folder. They hold other work on the same repo, not this folder's. The
 * repo has to name the worktree's folder too, because a copy of a worktree still points to the repo.
 */
function isOwnWorktree(repo, path) {
  const real = realpathSync.native;
  const folder = join(repo.root, path);
  return attempt(() => {
    const dir = real(gitFolder(folder));
    if (dirname(dir) !== real(join(repo.common, "worktrees"))) return false;
    return real(resolve(dir, readFileSync(join(dir, "gitdir"), "utf8").trimEnd())) === real(join(folder, ".git"));
  }, false);
}

/** Every file in the folder with the hash of its content, as git would commit it. */
function listing(repo, job) {
  const own = mkdtempSync(join(job.temp, "repo-"));
  const index = join(own, "index");
  mkdirSync(join(own, "objects", "info"), { recursive: true });
  writeFileSync(join(own, "objects", "info", "alternates"), `${repo.objects}\n`);
  const options = { settings: EXACT, env: { GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: join(own, "objects") } };
  // Git looks inside the files saved after its index. Rounding the index's time down makes it look at more of them.
  const saved = statSync(repo.index, { throwIfNoEntry: false });
  const savedAt = saved ? Math.max(1, Math.floor(saved.mtimeMs / 1000)) : 1;
  if (saved) {
    copyFileSync(repo.index, index);
    utimesSync(index, savedAt, savedAt);
  }
  let files = addAll(repo, job, options);
  const missed = missedEdits(repo, job, options, files.filter(({ mode }) => mode.startsWith("100")), savedAt * 1000);
  if (missed.length) {
    // Entered again without their times, git has to read these files. It still knows which are stored with CRLF.
    const input = Buffer.from(missed.map(({ mode, hash, name }) => `${mode} ${hash}\t${name}\0`).join(""), "latin1");
    run(repo, job, ["update-index", "-z", "--index-info"], { ...options, input });
    files = addAll(repo, job, options);
  }
  const list = files.map(({ line }) => line);
  for (const { mode, hash, name, path } of files) {
    if (mode !== "160000") continue;
    for (const empty of checkInside(join(repo.root, path), hash, job)) list.push(`${EMPTY}${name}/${empty}`);
  }
  return { list, options };
}

/** Adds everything to the temporary index and lists it. `line` and `name` hold the bytes as they are. */
function addAll(repo, job, options) {
  run(repo, job, ["add", "-A"], options);
  const lines = run(repo, job, ["ls-files", "-z", "-v", "-s"], options).toString("latin1").split("\0").filter(Boolean);
  const files = lines.map((line) => {
    const [, tag, mode, hash, name] = /^(.) (\d+) (\w+) 0\t(.*)$/s.exec(line);
    return { line, tag, mode, hash, name, path: Buffer.from(name, "latin1").toString() };
  });
  const kept = files.filter(({ mode, path }) => mode !== "160000" || !isOwnWorktree(repo, path));
  if (kept.some(({ tag }) => tag !== "H")) throw new Error("Git was told not to look at a file");
  return kept;
}

/** The files whose content may not be what git listed. One process settles it for nearly all of them. */
function missedEdits(repo, job, options, files, savedAtMs) {
  const unsure = files.filter(({ path }) => {
    if (performance.now() > job.deadline) throw new Error("No time left");
    return mayHideEdit(lstatSync(join(repo.root, path)), savedAtMs);
  });
  if (!unsure.length) return [];
  const input = unsure.map(({ path }) => `${path}\n`).join("");
  const hashes = run(repo, job, ["hash-object", "--stdin-paths"], { ...options, input }).toString().split("\n");
  return unsure.filter(({ hash }, i) => hash !== hashes[i]);
}

/**
 * Git skips a file whose size and times are unchanged. A program can write a file and set its modified time back, and
 * then only the change time shows it. Git on Windows never compares that one: it uses the time of creation instead.
 */
function mayHideEdit({ mtimeMs, ctimeMs }, savedAtMs) {
  return mtimeMs < savedAtMs && (windows ? ctimeMs > mtimeMs : ctimeMs >= savedAtMs);
}

/**
 * Git lists a repo inside the folder by its commit only, so its files have to match that commit. Returns the folders
 * that are empty instead: git leaves submodules empty in every new worktree and clone.
 */
function checkInside(path, commit, job) {
  if (!readdirSync(path).length) return [""];
  if (!existsSync(join(path, ".git"))) throw new Error("Git doesn't look at these files");
  const repo = locate(path);
  const { list, options } = listing(repo, job);
  run(repo, job, ["diff-index", "--cached", "--quiet", "--ignore-submodules=none", commit], options);
  return list.filter((line) => line.startsWith(EMPTY)).map((line) => line.slice(EMPTY.length));
}

const identify = (repo, job) => createHash("sha256").update(listing(repo, job).list.join("\0"), "latin1").digest("hex");

/** Does the work with a time limit and a temporary folder, which is always removed. Null when it fails. */
function within(timeoutMs, work) {
  if (timeoutMs <= 0) return null;
  const deadline = performance.now() + timeoutMs;
  return attempt(() => {
    sweep();
    const temp = mkdtempSync(join(tmpdir(), PREFIX));
    try {
      return work({ temp, deadline });
    } finally {
      rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });
}

/** Claude Code can stop a hook halfway, and then its temporary folder stays. */
function sweep() {
  for (const name of readdirSync(tmpdir())) {
    if (!name.startsWith(PREFIX)) continue;
    const path = join(tmpdir(), name);
    attempt(() => Date.now() - statSync(path).mtimeMs > 3_600_000 && rmSync(path, { recursive: true, force: true }));
  }
}

function attempt(read, otherwise = null) {
  try {
    return read();
  } catch {
    return otherwise;
  }
}

/**
 * An id for what git would commit from this folder: tracked and new files. Equal ids mean the same commit content. So
 * these don't count: ignored files, and differences that line-ending settings or clean filters remove. Null means it
 * couldn't be worked out, or not in time.
 */
export function contentId(cwd, timeoutMs = LIMIT_MS) {
  return within(timeoutMs, (job) => identify(locate(cwd), job));
}

/**
 * What to report about a folder: names, ids and commit subjects, never content. The content id comes first, because it
 * decides whether a task is Verified. It gets three quarters of the time, so a huge repo still reports its branch. An
 * empty branch means git couldn't say, or not in time, and then the commit and the lists say nothing either. Null
 * outside a git repo, or when nothing could be read.
 *
 * `since` is the commit the session began at, and `from` when that was. On a branch that doesn't come from `since`, only
 * what was made in this folder after `from` is the session's: the rest is news from elsewhere.
 */
export function readState(cwd, since, timeoutMs = LIMIT_MS, from = null) {
  return within(timeoutMs, (job) => {
    const repo = locate(cwd);
    const git = (...args) => run(repo, job, args).toString();
    const id = attempt(() => identify(repo, { ...job, deadline: job.deadline - timeoutMs / 4 }));
    const status = attempt(() =>
      readStatus(git("status", "--porcelain=v2", "--branch", "--ahead-behind", "-z", "--untracked-files=all", "--no-renames")),
    );
    if (!id && !status) return null;
    const { branch, commit, unpushed, uncommitted } = status ?? { branch: "", commit: null, unpushed: null, uncommitted: [] };
    const address = attempt(() => publicAddress(git("remote", "get-url", "origin").trim()));
    const isNew = /^[0-9a-f]{40,64}$/.test(since ?? "") && commit && since !== commit;
    let commits = isNew ? attempt(() => readCommits(git, since, "--ancestry-path"), []) : [];
    const elsewhere = isNew && !commits.length && from !== null;
    if (elsewhere) commits = attempt(() => readCommits(git, since), []);
    const made = commits.length ? attempt(() => madeHere(repo, git, commits, commit, branch), new Map()) : new Map();
    // Git's log has whole seconds.
    if (elsewhere) commits = commits.filter(({ id }) => made.has(id) && made.get(id).at >= Math.floor(from / 1000) * 1000);
    return {
      repo: address,
      root: repo.root,
      branch,
      commit,
      commits: commits.map(({ id, subject }) => ({ id, subject, made: made.get(id) })),
      files: firstFiles(repo, [...uncommitted, ...commits.flatMap(({ files }) => files)]),
      uncommitted: firstFiles(repo, uncommitted),
      unpushed,
      contentId: id,
    };
  });
}

/** The top folder of the repo a folder is in, or null. Starts no process. */
export const repoRoot = (cwd) => attempt(() => locate(cwd).root);

/** The same, or the folder itself outside a git repo. */
export const projectFolder = (cwd) => repoRoot(cwd) ?? attempt(() => realpathSync.native(cwd), cwd);

/**
 * Says of folders whether this repo's content id leaves out what is in them. That goes for another repo's, a linked
 * worktree's, and those where a new file would be ignored. Null if it can't tell.
 */
export function leavesOut(root, folders, timeoutMs = LIMIT_MS) {
  const inside = new Map(); // where each folder really is, from the repo's root
  const outside = new Set();
  for (const folder of new Set(folders)) {
    const top = repoRoot(folder);
    if (top !== null && top !== root) outside.add(folder);
    if (top === root) inside.set(folder, relative(root, realpathSync.native(folder)).split(sep).join("/"));
  }
  const names = [...new Set(inside.values())].filter(Boolean);
  const ignored = names.length ? within(timeoutMs, (job) => new Set(ignoredIn(locate(root), job, names))) : new Set();
  return (folder) => {
    if (outside.has(folder)) return true;
    return inside.has(folder) && ignored ? ignored.has(inside.get(folder)) : null;
  };
}

function ignoredIn(repo, job, names) {
  const probe = "/versolle-probe";
  const input = names.map((name) => `./${name}${probe}\0`).join("");
  try {
    const out = run(repo, job, ["check-ignore", "--no-index", "-z", "--stdin"], { settings: EXACT, input }).toString();
    return out.split("\0").filter(Boolean).map((path) => path.slice(2, -probe.length));
  } catch (error) {
    if (error.status === 1) return []; // none of them
    throw error;
  }
}

/**
 * The commit that HEAD is at, read from the repo's files, so that it is known however slow git is. Null before the first
 * commit, outside a git repo, and in a repo that keeps its branches in another way (reftable).
 */
export const headCommit = (cwd) => attempt(() => readHead(locate(cwd)));

function readHead({ dir, common }) {
  const isCommit = (text) => /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(text);
  const head = readFileSync(join(dir, "HEAD"), "utf8").trim();
  if (isCommit(head)) return head;
  const [, branch] = /^ref: (refs\/heads\/.+)$/.exec(head) ?? [];
  if (!branch || branch.split("/").includes("..")) return null;
  // A branch that moved after it was packed has a file of its own again, and that one counts.
  const own = attempt(() => readFileSync(join(common, branch), "utf8").trim());
  if (own !== null) return isCommit(own) ? own : null;
  const line = readFileSync(join(common, "packed-refs"), "utf8").split("\n").find((line) => line.trimEnd().endsWith(` ${branch}`));
  const packed = line?.split(" ")[0] ?? "";
  return isCommit(packed) ? packed : null;
}

/** Which repo a folder belongs to and its latest commit, without working out its content. Null outside a git repo. */
export function readPlace(cwd, timeoutMs = LIMIT_MS) {
  return within(timeoutMs, (job) => {
    const repo = locate(cwd);
    const git = (...args) => run(repo, job, args).toString().trim();
    return {
      root: repo.root,
      repo: attempt(() => publicAddress(git("remote", "get-url", "origin"))),
      commit: attempt(() => readHead(repo)) ?? attempt(() => git("rev-parse", "--verify", "--quiet", "HEAD")),
    };
  });
}

// A web or ssh address. Any other is a path on the computer or its network, or a command. "C:" is a drive.
const PUBLIC = /^(?:(?:https?|ssh|git):\/\/[^/\\?#]|(?!file:)(?:git@[^/\\@:\s~]+|[^/\\@:\s~]{2,}):(?!:|\/\/))/i;

/** A remote's address without a login, or a query in a URL. Null when part of a secret could be left, or if it isn't public. */
export function publicAddress(address) {
  const clean = address.replace(/^([^/\\@]*:\/\/)[^/]*@/, "$1").replace(/^[^/\\]*@([^/\\@:]+:)/, "git@$1");
  if (clean.replace(/^git@/, "").includes("@") || !PUBLIC.test(clean)) return null;
  return clean.replace(/^([^/\\]*:\/\/[^?#]*).*$/s, "$1") || null;
}

function firstFiles(repo, paths) {
  const files = [];
  for (const path of new Set(paths)) {
    if (files.length === MOST) break;
    if (!isOwnWorktree(repo, path)) files.push(path);
  }
  return files;
}

function readStatus(text) {
  const lines = text.split("\0");
  const header = (name) => lines.find((line) => line.startsWith(`# branch.${name} `))?.slice(`# branch.${name} `.length);
  const commit = header("oid");
  const branch = header("head");
  // How many fields come before the path: changed, in conflict, new.
  const fields = { 1: 8, u: 10, "?": 1 };
  return {
    commit: commit === "(initial)" ? null : commit,
    branch: branch === "(detached)" ? "detached HEAD" : branch,
    unpushed: header("ab") ? Number(/^\+(\d+)/.exec(header("ab"))[1]) : null,
    uncommitted: lines.filter((line) => line[0] in fields).map((line) => line.split(" ").slice(fields[line[0]]).join(" ")),
  };
}

// What git logs when it makes a commit. Moving to one that exists, as a pull or a fast-forward does, is logged in other words.
const MAKES = /^(?:(?:commit(?: \([\w-]+\))?|cherry-pick|revert|(?:rebase|pull).*? \((?:pick|reword|edit|squash|fixup|continue|merge)\)): (?!fast-forward$)|merge .*?: Merge made by )/;

/**
 * Which of these commits were made in this folder, when, on which branch, and when they were first written: a rebase or
 * a cherry-pick makes a commit again. The others came from elsewhere, for instance with a pull. A merge is nobody's own
 * work. All from the log git keeps of its HEAD. One that doesn't end at the latest commit says nothing.
 */
function madeHere(repo, git, commits, latest, branch) {
  const made = new Map();
  const left = new Map(commits.filter(({ parents }) => parents < 2).map((commit) => [commit.id, commit]));
  const lines = readFileSync(repo.log, "utf8").trimEnd().split("\n");
  if (lines.at(-1).split(" ")[1] !== latest) return made;
  const homeOf = homes(repo, git, branch);
  // The branch HEAD was on, and after it those that were started from there without a new commit.
  let on = [branch];
  for (let i = lines.length - 1; i >= 0 && left.size; i--) {
    const [, from, to, seconds, what] = /^(\w+) (\w+) .*? (\d+) [+-]\d+\t(.*)$/.exec(lines[i]) ?? [];
    if (left.has(to) && MAKES.test(what)) {
      made.set(to, { at: seconds * 1000, branch: homeOf(to, on), wrote: left.get(to).wrote });
      left.delete(to);
    }
    const before = /^checkout: moving from (\S+) to /.exec(what)?.[1];
    if (before) on = [/^[0-9a-f]{40,64}$/.test(before) ? "detached HEAD" : before, ...(from === to ? on : [])];
  }
  return made;
}

/**
 * Says which of the branches a commit was on is its own. A new branch takes the work along, unless it was pushed on the
 * one before. One that no longer has the commit gave it to the current branch, as when work is moved off main.
 */
function homes(repo, git, current) {
  const main = attempt(() => /^ref: refs\/remotes\/origin\/(.+)$/.exec(readFileSync(join(repo.common, "refs/remotes/origin/HEAD"), "utf8").trim())[1]);
  // Everybody's work ends up on main, so having a commit doesn't make it main's.
  const isShared = (name) => name === "detached HEAD" || !name || (main ? name === main : /^(main|master)$/.test(name));
  const missing = new Map(); // By branch: the current one's commits that it doesn't have. Null without such a branch.
  const has = (ref, id) => {
    if (!missing.has(ref)) missing.set(ref, attempt(() => new Set(git("rev-list", "HEAD", `^${ref}`, "--").split("\n"))));
    return missing.get(ref) && !missing.get(ref).has(id);
  };
  // Once its branch is deleted on the server, only the settings still say that it was there.
  const isPushed = (name, id) =>
    has(`refs/remotes/origin/${name}`, id) ?? attempt(() => git("config", "--get", `branch.${name}.merge`).trim()) === `refs/heads/${name}`;
  return (id, names) => {
    const pushed = names.length > 1 && names.filter((name) => !isShared(name) && isPushed(name, id)).at(-1);
    const home = pushed || names.at(-1);
    const isGone = home !== current && !isShared(current) && has(`refs/heads/${home}`, id) === false;
    return isGone ? current : home;
  };
}

/** The commits that came since `since`, newest first. With "--ancestry-path" only those on top of it. */
function readCommits(git, since, ...only) {
  const text = git(
    "log", ...only, `--max-count=${MOST}`, "-z", "--name-only", "--no-renames", "--no-show-signature", "--no-color",
    "--encoding=UTF-8", "--format=%x01%H%x00%P%x00%at%x00%s", `${since}..HEAD`, "--",
  );
  return text.split(/\x01(?=[0-9a-f]{40,64}\0)/).slice(1).map((entry) => {
    const [id, parents, wrote, subject, ...files] = entry.split("\0");
    return { id, parents: parents.split(" ").length, wrote: wrote * 1000, subject, files: files.map((file) => file.replace(/^\n/, "")).filter(Boolean) };
  });
}
