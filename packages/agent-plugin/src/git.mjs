// Says exactly what a working folder holds, and what changed in it, without changing anything there.
// Two different contents must never get the same id. When in doubt the answer is null.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const LIMIT_MS = 4_000; // The hooks that wait have 5 s, which also has to start Node and send a request.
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

/** Runs git and gives its output as bytes. Throws when it fails or the time is up. */
function run(repo, { temp, deadline }, args, { settings = [], env = {}, input } = {}) {
  const left = Math.ceil(deadline - performance.now());
  if (left <= 0) throw new Error("No time left");
  const base = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };
  for (const name of ELSEWHERE) delete base[name];
  const result = spawnSync("git", [...[...quiet(repo, temp), ...settings].flatMap((setting) => ["-c", setting]), ...args], {
    cwd: repo.root,
    env: { ...base, ...env },
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
    timeout: left,
    maxBuffer: 2 ** 30,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) throw result.error ?? new Error(`git ${args[0]} failed`);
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
  return { root, common, index: join(dir, "index"), objects: join(common, "objects"), usesLfs };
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

/** Every file in the folder with the hash of its content, as git would commit it. The names are kept as bytes. */
function listing(repo, job, readAll = false) {
  const own = mkdtempSync(join(job.temp, "repo-"));
  const index = join(own, "index");
  mkdirSync(join(own, "objects", "info"), { recursive: true });
  writeFileSync(join(own, "objects", "info", "alternates"), `${repo.objects}\n`);
  const options = { settings: EXACT, env: { GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: join(own, "objects") } };
  // Git looks inside the files saved after its index. Rounding the index's time down makes it look at more of them.
  const saved = statSync(repo.index, { throwIfNoEntry: false });
  const savedAt = saved && !readAll ? Math.max(1, Math.floor(saved.mtimeMs / 1000)) : 1;
  if (saved) {
    copyFileSync(repo.index, index);
    utimesSync(index, savedAt, savedAt);
  }
  run(repo, job, ["add", "-A"], options);
  const lines = run(repo, job, ["ls-files", "-z", "-v", "-s"], options).toString("latin1").split("\0").filter(Boolean);

  const list = [];
  const inner = [];
  const unsure = [];
  for (const line of lines) {
    if (performance.now() > job.deadline) throw new Error("No time left");
    const [, tag, mode, hash, name] = /^(.) (\d+) (\w+) 0\t(.*)$/s.exec(line);
    const path = Buffer.from(name, "latin1").toString();
    if (mode === "160000" && isOwnWorktree(repo, path)) continue;
    list.push(line);
    if (tag !== "H") throw new Error("Git was told not to look at this file");
    const file = join(repo.root, path);
    if (mode === "160000") inner.push({ file, name, hash });
    else if (mode !== "120000" && mayHideEdit(lstatSync(file), savedAt * 1000)) unsure.push({ path, hash });
  }
  if (unsure.length) {
    const input = unsure.map(({ path }) => `${path}\n`).join("");
    const hashes = run(repo, job, ["hash-object", "--stdin-paths"], { ...options, input }).toString();
    if (hashes !== unsure.map(({ hash }) => `${hash}\n`).join("")) {
      // Git missed an edit, or keeps line endings that hash-object converts. Reading every file settles it.
      if (readAll) throw new Error("Git missed an edit");
      return listing(repo, job, true);
    }
  }
  for (const { file, name, hash } of inner) {
    for (const empty of checkInside(file, hash, job)) list.push(`${EMPTY}${name}/${empty}`);
  }
  return { list, options };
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
 */
export function readState(cwd, since, timeoutMs = LIMIT_MS) {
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
    const commits = isNew ? attempt(() => readCommits(git, since), []) : [];
    return {
      repo: address,
      root: repo.root,
      branch,
      commit,
      commits: commits.map(({ id, subject }) => ({ id, subject })),
      files: firstFiles(repo, [...uncommitted, ...commits.flatMap(({ files }) => files)]),
      uncommitted: firstFiles(repo, uncommitted),
      unpushed,
      contentId: id,
    };
  });
}

/** A remote's address without a login or anything after ? or #. Null when part of a secret could be left. */
export function publicAddress(address) {
  const clean = address.replace(/^([^/\\@]*:\/\/)[^/]*@/, "$1").replace(/^[^/\\]*@([^/\\@:]+:)/, "git@$1");
  if (clean.replace(/^git@/, "").includes("@")) return null;
  return clean.replace(/[?#].*$/s, "") || null;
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

/** The commits made on top of `since`, newest first. None if the branch no longer comes from it, as after a rebase. */
function readCommits(git, since) {
  const text = git(
    "log", "--ancestry-path", `--max-count=${MOST}`, "-z", "--name-only", "--no-renames", "--no-show-signature", "--no-color",
    "--encoding=UTF-8", "--format=%x01%H%x00%s", `${since}..HEAD`, "--",
  );
  return text.split(/\x01(?=[0-9a-f]{40,64}\0)/).slice(1).map((entry) => {
    const [id, subject, ...files] = entry.split("\0");
    return { id, subject, files: files.map((file) => file.replace(/^\n/, "")).filter(Boolean) };
  });
}
