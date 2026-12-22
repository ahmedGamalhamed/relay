import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { contentId, publicAddress, readState } from "../packages/agent-plugin/src/git.mjs";

const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "relay-plugin-git-")));
const temp = join(folder, "temp");
mkdirSync(temp);
// Keep the developer's own git settings out, and see every temporary file the code makes.
for (const name of Object.keys(process.env)) if (/^GIT_/i.test(name)) delete process.env[name];
Object.assign(process.env, { GIT_CONFIG_GLOBAL: join(folder, "no-config"), GIT_CONFIG_NOSYSTEM: "1", TMPDIR: temp, TEMP: temp, TMP: temp });

const LIMIT = 60_000; // This is about the answers. A busy computer mustn't fail the tests.
const id = (cwd: string) => {
  const value = contentId(cwd, LIMIT);
  assert.deepEqual(readdirSync(temp), [], "temporary files were left behind");
  return value;
};
const known = (cwd: string) => {
  const value = id(cwd);
  assert.match(String(value), /^[0-9a-f]{40,64}$/);
  return value;
};
const state = (cwd: string, since: string | null = null) => {
  const value = readState(cwd, since, LIMIT);
  assert.ok(value);
  return value;
};

function repoAt(path: string) {
  mkdirSync(path, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: path, encoding: "utf8", stdio: "pipe" }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(path, file)), { recursive: true });
    writeFileSync(join(path, file), text);
  };
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  return { path, git, write, commit };
}
function newRepo(name: string) {
  const repo = repoAt(join(folder, name));
  repo.git("init", "-q", "-b", "main");
  repo.git("config", "user.name", "Test");
  repo.git("config", "user.email", "test@example.com");
  return repo;
}
/** A marker file appears if git runs this. */
function script(name: string, output = "") {
  const file = join(folder, `${name}.sh`);
  const marker = join(folder, `${name}-ran`);
  writeFileSync(file, `#!/bin/sh\necho ran >> '${marker.replaceAll("\\", "/")}'\n${output}\n`);
  chmodSync(file, 0o755);
  return { file: file.replaceAll("\\", "/"), marker };
}
/** Swaps the text without the size or the modified time showing it. */
function swapQuietly(file: string, text: string) {
  const { atime, mtime, size } = statSync(file);
  assert.equal(Buffer.byteLength(text), size);
  writeFileSync(file, text);
  utimesSync(file, atime, mtime);
}
const contents = (path: string) =>
  Object.fromEntries(
    (readdirSync(path, { recursive: true }) as string[])
      .filter((file) => statSync(join(path, file)).isFile())
      .map((file) => [file, readFileSync(join(path, file)).toString("base64")]),
  );

// Tests that leave the folder as they found it share this repo.
let app: ReturnType<typeof newRepo>;
before(() => {
  app = newRepo("app");
  app.write(".gitignore", "*.log\n");
  app.write("a.ts", "one\n");
  app.write("web/b.ts", "two\n");
  app.commit("First");
});
after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

test("committing unchanged content keeps the id", () => {
  const start = known(app.path);
  app.write("a.ts", "one, edited\n");
  app.write("new.ts", "new\n");
  const edited = known(app.path);
  assert.notEqual(edited, start);
  app.commit("Second");
  assert.equal(id(app.path), edited);
});

test("editing a tracked file or adding a new one changes the id", () => {
  const start = known(app.path);
  app.write("a.ts", "another edit\n");
  const edited = known(app.path);
  app.write("web/new.ts", "");
  const added = known(app.path);
  assert.equal(new Set([start, edited, added]).size, 3);
  rmSync(join(app.path, "web/new.ts"));
  assert.equal(id(app.path), edited);
  app.git("checkout", "-q", "a.ts");
  assert.equal(id(app.path), start);
});

test("an ignored file doesn't", () => {
  const start = known(app.path);
  app.write("debug.log", "noise");
  assert.equal(id(app.path), start);
});

test("an ignored file that is tracked does", () => {
  const repo = newRepo("tracked-ignored");
  repo.write(".gitignore", "*.log\n");
  repo.write("kept.log", "one");
  repo.git("add", "-f", "kept.log");
  repo.commit("First");
  const start = known(repo.path);
  repo.write("kept.log", "changed");
  assert.notEqual(known(repo.path), start);
});

test("an edit that keeps the size, right after a commit, changes the id", () => {
  const repo = newRepo("same-size");
  repo.write("a.ts", "aaaa");
  repo.commit("First");
  const start = known(repo.path);
  repo.write("a.ts", "bbbb");
  assert.notEqual(known(repo.path), start);
});

test("an edit that keeps the size and the modified time is noticed", () => {
  const repo = newRepo("same-time");
  const file = join(repo.path, "a.ts");
  repo.write("a.ts", "aaaa");
  utimesSync(file, 500_000_000, 500_000_000); // Files unpacked from a package have an old, fixed time.
  repo.commit("First");
  const start = known(repo.path);
  const swapAndBack = () => {
    swapQuietly(file, "bbbb");
    assert.notEqual(known(repo.path), start);
    swapQuietly(file, "aaaa");
    assert.equal(id(repo.path), start);
  };
  swapAndBack();
  // Settings that tell git to look less closely.
  repo.git("config", "core.trustctime", "false");
  repo.git("config", "core.checkStat", "minimal");
  swapAndBack();
});

test("a file stored with CRLF doesn't end the ids when git starts converting line endings", () => {
  const repo = newRepo("crlf");
  repo.write("a.ts", "one\r\ntwo\r\n");
  repo.commit("First");
  const start = known(repo.path);
  repo.git("config", "core.autocrlf", "true");
  // An editor saves to a new file and renames it.
  repo.write("a.tmp", "one\r\ntwo\r\n");
  utimesSync(join(repo.path, "a.tmp"), 500_000_000, 500_000_000);
  renameSync(join(repo.path, "a.tmp"), join(repo.path, "a.ts"));
  repo.git("status");
  assert.equal(id(repo.path), start);
  swapQuietly(join(repo.path, "a.ts"), "ONE\r\ntwo\r\n");
  assert.notEqual(known(repo.path), start);
});

test("a rename that changes only the case changes the id", () => {
  const start = known(app.path);
  renameSync(join(app.path, "a.ts"), join(app.path, "A.ts"));
  assert.notEqual(known(app.path), start);
  renameSync(join(app.path, "A.ts"), join(app.path, "a.ts"));
  assert.equal(id(app.path), start);
});

test("git's shortcuts for finding changes can't hide an edit", () => {
  const repo = newRepo("shortcuts");
  // This monitor always answers that nothing changed.
  const monitor = script("monitor", "printf 'token\\0'");
  repo.write("a.ts", "aaaa");
  repo.write("lib/b.ts", "bbbb");
  repo.commit("First");
  repo.git("config", "core.fsmonitor", monitor.file);
  repo.git("config", "core.untrackedCache", "true");
  repo.git("config", "core.splitIndex", "true");
  repo.git("update-index", "--split-index", "--untracked-cache", "--fsmonitor");
  repo.git("status");
  assert.ok(existsSync(monitor.marker));
  rmSync(monitor.marker);
  const start = known(repo.path);
  repo.write("a.ts", "edited");
  const edited = known(repo.path);
  repo.write("lib/c.ts", "new");
  assert.equal(new Set([start, edited, known(repo.path)]).size, 3);
  state(repo.path);
  assert.equal(existsSync(monitor.marker), false);
});

test("nothing in the repo changes", () => {
  const repo = newRepo("untouched");
  const hook = script("hook");
  // Git LFS does this: its filter adds hooks to the repo, and a setting if it isn't there.
  const lfs = "git config --local lfs.repositoryformatversion 0; dir=$(git rev-parse --git-path hooks); mkdir -p \"$dir\"; echo x > \"$dir/lfs\"; cat";
  repo.git("config", "filter.lfs.clean", lfs);
  repo.write(".gitattributes", "*.big filter=lfs\n");
  repo.write("a.ts", "one");
  repo.commit("First");
  repo.write("a.ts", "stashed");
  repo.git("stash");
  repo.write("a.ts", "edited");
  repo.write("staged.ts", "staged");
  repo.git("add", "staged.ts");
  repo.write("new.ts", "new");
  repo.write("new.big", "new");
  writeFileSync(join(repo.path, ".git/hooks/post-index-change"), readFileSync(hook.file), { mode: 0o755 });
  repo.git("config", "core.splitIndex", "true");
  repo.git("update-index", "--split-index");
  repo.git("config", "hook.mine.command", hook.file);
  repo.git("config", "hook.mine.event", "post-index-change");
  const look = () => ({
    status: repo.git("--no-optional-locks", "status", "--porcelain"),
    stash: repo.git("stash", "list"),
    // Also the index, the objects and every other file git keeps.
    files: contents(repo.path),
    indexTime: statSync(join(repo.path, ".git/index")).mtimeMs,
  });
  for (const used of [false, true]) {
    if (used) repo.git("config", "lfs.repositoryformatversion", "0");
    const start = look();
    rmSync(hook.marker, { force: true });
    known(repo.path);
    state(repo.path, repo.git("rev-parse", "HEAD"));
    assert.equal(existsSync(hook.marker), false, "a hook ran");
    assert.deepEqual(look(), start);
  }
});

test("works while another git process holds the index", () => {
  const start = known(app.path);
  const lock = join(app.path, ".git/index.lock");
  writeFileSync(lock, "theirs");
  assert.equal(id(app.path), start);
  assert.equal(readFileSync(lock, "utf8"), "theirs");
  rmSync(lock);
});

test("works in a linked worktree", () => {
  const linked = repoAt(join(folder, "linked"));
  app.git("worktree", "add", "-q", linked.path, "-b", "side");
  assert.equal(known(linked.path), known(app.path));
  linked.write("a.ts", "only here\n");
  assert.notEqual(known(linked.path), known(app.path));
  assert.deepEqual([state(linked.path).branch, state(linked.path).root], ["side", linked.path]);
});

test("gives the same id from a subfolder", () => {
  assert.equal(known(join(app.path, "web")), known(app.path));
});

test("settings for another repo in the environment are ignored", () => {
  const start = known(app.path);
  Object.assign(process.env, { GIT_DIR: join(folder, "nowhere"), GIT_INDEX_FILE: join(folder, "nowhere/index") });
  try {
    assert.equal(id(app.path), start);
  } finally {
    delete process.env.GIT_DIR;
    delete process.env.GIT_INDEX_FILE;
  }
});

test("works before the first commit", () => {
  const repo = newRepo("unborn");
  const empty = known(repo.path);
  repo.write("a.ts", "one");
  const added = known(repo.path);
  assert.notEqual(added, empty);
  const { commit, commits, branch, files, uncommitted, unpushed, contentId: inState } = state(repo.path);
  assert.deepEqual(
    { commit, commits, branch, files, uncommitted, unpushed, inState },
    { commit: null, commits: [], branch: "main", files: ["a.ts"], uncommitted: ["a.ts"], unpushed: null, inState: added },
  );
});

test("works on a detached HEAD", () => {
  const repo = newRepo("detached");
  repo.write("a.ts", "one");
  const first = repo.commit("First");
  repo.git("checkout", "-q", "--detach");
  known(repo.path);
  assert.equal(state(repo.path).branch, "detached HEAD");
  assert.equal(state(repo.path).commit, first);
});

test("works in a folder named 'my café app'", () => {
  const repo = newRepo("my café app");
  repo.write("été 1.ts", "one");
  const start = known(repo.path);
  repo.write("été 1.ts", "two");
  assert.notEqual(known(repo.path), start);
  assert.deepEqual([state(repo.path).root, state(repo.path).uncommitted], [repo.path, ["été 1.ts"]]);
});

test("gives null with a changed submodule, an assume-unchanged file, or no time left", () => {
  const library = newRepo("library");
  library.write("lib.ts", "aaaa");
  library.commit("First");
  const repo = newRepo("with-submodule");
  repo.git("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", library.path.replaceAll("\\", "/"), "lib");
  repo.commit("Add the library");
  const start = known(repo.path);
  const lib = repoAt(join(repo.path, "lib"));
  lib.write("lib.ts", "bbbb");
  assert.equal(id(repo.path), null, "an edit in the submodule");
  lib.git("checkout", "-q", "lib.ts");
  lib.write("new.ts", "new");
  assert.equal(id(repo.path), null, "a new file in the submodule");
  rmSync(join(lib.path, "new.ts"));
  assert.equal(id(repo.path), start);
  lib.git("update-index", "--assume-unchanged", "lib.ts");
  assert.equal(id(repo.path), null, "a file git doesn't look at in the submodule");

  app.git("update-index", "--assume-unchanged", "a.ts");
  assert.equal(id(app.path), null, "assume-unchanged");
  app.git("update-index", "--no-assume-unchanged", "a.ts");
  assert.equal(contentId(app.path, 0), null, "no time left");
  assert.deepEqual(readdirSync(temp), []);
  known(app.path);
});

test("an empty submodule and a filled one get different ids", () => {
  const withSubmodule = (name: string, from: { path: string }) => {
    const repo = newRepo(name);
    repo.git("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", from.path.replaceAll("\\", "/"), "lib");
    repo.commit("Add the library");
    return repo;
  };
  const deepest = newRepo("deepest");
  deepest.write("lib.ts", "aaaa");
  deepest.commit("First");
  const repo = withSubmodule("empty-submodule", withSubmodule("middle", deepest));
  const partly = known(repo.path);
  repo.git("-c", "protocol.file.allow=always", "submodule", "--quiet", "update", "--init", "--recursive");
  const filled = known(repo.path);
  assert.notEqual(filled, partly, "a submodule in the submodule");
  // Git leaves submodules empty in a new worktree.
  const linked = join(folder, "empty-submodule-linked");
  repo.git("worktree", "add", "-q", linked, "-b", "side");
  const empty = known(linked);
  assert.notEqual(empty, filled);
  repo.git("submodule", "--quiet", "deinit", "-f", "lib");
  assert.equal(id(repo.path), empty);
});

test("gives null when the settings name another folder as the content", () => {
  const repo = newRepo("elsewhere");
  repo.write("a.ts", "one");
  repo.commit("First");
  const start = known(repo.path);
  const copy = join(folder, "elsewhere-copy");
  mkdirSync(copy);
  copyFileSync(join(repo.path, "a.ts"), join(copy, "a.ts"));
  for (const path of [copy, folder]) {
    repo.git("config", "core.worktree", path);
    assert.equal(id(repo.path), null, path);
  }
  repo.git("config", "core.worktree", "..");
  assert.equal(id(repo.path), start, "the folder itself");
});

test("a program named git in the repo isn't run", () => {
  const repo = newRepo("own-git");
  repo.write("a.ts", "one");
  repo.commit("First");
  // It fails when it runs, so the id would be null.
  if (process.platform === "win32") copyFileSync(join(process.env.SystemRoot!, "System32", "whoami.exe"), join(repo.path, "git.exe"));
  else writeFileSync(join(repo.path, "git"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  // In its own process, because the shell that runs the tests may already protect them from this.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^NoDefaultCurrentDirectory/i.test(name)));
  const code = `import { contentId } from ${JSON.stringify(new URL("../packages/agent-plugin/src/git.mjs", import.meta.url).href)};
    console.log(contentId(${JSON.stringify(repo.path)}, ${LIMIT}));`;
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8" });
  assert.equal(output.trim(), known(repo.path));
});

test("gives null for files git was told to skip", () => {
  app.git("update-index", "--skip-worktree", "a.ts");
  assert.equal(id(app.path), null);
  app.git("update-index", "--no-skip-worktree", "a.ts");
  known(app.path);

  const sparse = newRepo("sparse");
  sparse.write("in/a.ts", "one");
  sparse.write("out/b.ts", "two");
  sparse.commit("First");
  sparse.git("sparse-checkout", "set", "in");
  assert.equal(id(sparse.path), null);
  // With every file back git drops the marks, but "git add" would still skip an edit.
  sparse.write("out/b.ts", "two");
  sparse.git("status");
  const start = known(sparse.path);
  sparse.write("out/b.ts", "edited");
  assert.notEqual(id(sparse.path), start);
});

test("a repo inside the folder counts only when its content is committed", () => {
  const repo = newRepo("outer");
  repo.write("a.ts", "one");
  repo.commit("First");
  const inner = newRepo("outer/inner");
  inner.write("b.ts", "aaaa");
  assert.equal(id(repo.path), null);
  inner.commit("First");
  const committed = known(repo.path);
  inner.write("b.ts", "bbbb");
  assert.equal(id(repo.path), null);
  inner.commit("Second");
  assert.notEqual(known(repo.path), committed);
  // Without its .git, git still sees a repo there and looks no further.
  repo.git("add", "inner");
  rmSync(join(inner.path, ".git"), { recursive: true, force: true, maxRetries: 5 });
  assert.equal(id(repo.path), null);
});

test("a worktree of the same repo inside the folder counts for nothing", () => {
  const repo = newRepo("busy");
  repo.write("a.ts", "one");
  const first = repo.commit("First");
  const start = known(repo.path);
  const inside = repoAt(join(repo.path, ".claude/worktrees/task"));
  repo.git("worktree", "add", "-q", inside.path, "-b", "task");
  assert.equal(id(repo.path), start, "added");
  inside.write("a.ts", "edited there");
  inside.write("new.ts", "new");
  assert.equal(id(repo.path), start, "edited");
  inside.commit("Second, there");
  assert.equal(id(repo.path), start, "committed");
  repo.write("b.ts", "two");
  const edited = known(repo.path);
  assert.notEqual(edited, start, "an edit outside it still counts");
  const { files, uncommitted, contentId: inState } = state(repo.path);
  assert.deepEqual({ files, uncommitted, inState }, { files: ["b.ts"], uncommitted: ["b.ts"], inState: edited });
  // From the worktree, its own files are the content.
  assert.notEqual(known(inside.path), edited);

  // Git can also write the paths between the two folders as relative ones.
  repo.git("config", "worktree.useRelativePaths", "true");
  repo.git("worktree", "add", "-q", join(repo.path, "relative"), "-b", "relative");
  assert.equal(id(repo.path), edited, "relative paths");
  repo.git("worktree", "remove", "--force", join(repo.path, "relative"));
  // A copy isn't a worktree, even though it still points to one.
  const copy = join(repo.path, "vendored");
  cpSync(inside.path, copy, { recursive: true });
  const copied = known(repo.path);
  assert.notEqual(copied, edited);
  writeFileSync(join(copy, "a.ts"), "edited in the copy");
  assert.equal(id(repo.path), null);
  rmSync(copy, { recursive: true, maxRetries: 5 });

  // Someone committed it by accident.
  repo.commit("Second, with the worktree");
  assert.equal(id(repo.path), edited);
  inside.write("new.ts", "changed again");
  inside.commit("Third, there");
  const now = state(repo.path, first);
  assert.deepEqual([now.files, now.uncommitted, now.contentId], [["b.ts"], [], edited]);

  // A worktree of another repo, in a folder with the same name, is still an inner repo.
  const other = newRepo("busy-other");
  other.write("c.ts", "one");
  other.commit("First");
  const foreign = repoAt(join(repo.path, ".claude/worktrees/other"));
  other.git("worktree", "add", "-q", foreign.path, "-b", "side");
  assert.notEqual(known(repo.path), edited);
  foreign.write("c.ts", "edited");
  assert.equal(id(repo.path), null);
});

test("the state works out the id first, and gives it even when git can't say the rest", () => {
  const start = known(app.path);
  const trace = join(folder, "trace");
  process.env.GIT_TRACE = trace;
  try {
    state(app.path);
  } finally {
    delete process.env.GIT_TRACE;
  }
  const order = [...readFileSync(trace, "utf8").matchAll(/built-in: git (\S+)/g)].map(([, name]) => name);
  assert.deepEqual(order.filter((name) => name !== "hash-object"), ["add", "ls-files", "status", "remote"]);
  assert.ok(order.indexOf("status") > order.lastIndexOf("hash-object"));

  app.git("config", "status.short", "broken"); // "git status" stops on this.
  const { branch, commit, files, contentId: inState } = state(app.path);
  app.git("config", "--unset", "status.short");
  assert.deepEqual({ branch, commit, files, inState }, { branch: "", commit: null, files: [], inState: start });
});

test("stops when time runs out, and leaves nothing behind", () => {
  const repo = newRepo("slow");
  const done = join(folder, "slow-done");
  repo.write(".gitattributes", "*.big filter=slow\n");
  repo.write("a.big", "x");
  repo.git("config", "filter.slow.required", "true");
  repo.git("config", "filter.slow.clean", `until [ -e '${done.replaceAll("\\", "/")}' ]; do sleep 1; done; cat`);
  assert.equal(contentId(repo.path, 3_000), null);
  assert.deepEqual(readdirSync(temp), []);
  // The id gets three quarters of the time, so a huge repo still reports its branch.
  const slow = readState(repo.path, null, 12_000);
  assert.deepEqual([slow?.branch, slow?.uncommitted, slow?.contentId], ["main", [".gitattributes", "a.big"], null]);
  writeFileSync(done, "");
  // The rest of the state doesn't depend on the id.
  repo.git("config", "filter.slow.clean", "false");
  assert.deepEqual([state(repo.path).branch, state(repo.path).contentId], ["main", null]);
});

test("clears away what an interrupted run left", () => {
  const left = join(temp, "versolle-git-old");
  const running = join(temp, "versolle-git-running");
  mkdirSync(join(left, "objects"), { recursive: true });
  mkdirSync(running);
  utimesSync(left, 1_000_000_000, 1_000_000_000);
  contentId(app.path, LIMIT);
  assert.deepEqual(readdirSync(temp), ["versolle-git-running"]);
  rmSync(running, { recursive: true });
});

test("gives null outside a git repo", () => {
  const plain = join(folder, "plain");
  mkdirSync(plain);
  for (const path of [plain, join(folder, "missing")]) {
    assert.equal(id(path), null);
    assert.equal(readState(path, null, LIMIT), null);
  }
});

test("the state says what changed since the session started, and no more", () => {
  const repo = newRepo("state");
  repo.write("a.ts", "one");
  const first = repo.commit("First");
  repo.git("branch", "base");
  repo.git("branch", "-q", "--set-upstream-to=base");
  repo.git("remote", "add", "origin", "https://someone:se@cret@github.com/Acme/App.git");
  repo.write("b.ts", "two");
  const second = repo.commit("Second: with a colon");
  repo.write("c.ts", "three");
  const third = repo.commit("Third");
  repo.write("a.ts", "edited");
  repo.write("new/d.ts", "SECRET=1");
  const now = state(repo.path, first);
  assert.deepEqual(now, {
    repo: "https://github.com/Acme/App.git",
    root: repo.path,
    branch: "main",
    commit: third,
    commits: [{ id: third, subject: "Third" }, { id: second, subject: "Second: with a colon" }],
    files: ["a.ts", "new/d.ts", "c.ts", "b.ts"],
    uncommitted: ["a.ts", "new/d.ts"],
    unpushed: 2,
    contentId: known(repo.path),
  });

  const missing = { commits: [], files: ["a.ts", "new/d.ts"] };
  for (const since of [null, third, "0".repeat(40), "--output=x"]) {
    const { commits, files } = state(repo.path, since);
    assert.deepEqual({ commits, files }, missing, String(since));
  }
  // After a rewrite the old commit is still stored, but this branch no longer comes from it.
  repo.git("commit", "-q", "--amend", "-m", "Third, again");
  const { commits, files } = state(repo.path, third);
  assert.deepEqual({ commits, files }, missing);
  repo.git("remote", "set-url", "origin", "git@github.com:Acme/App.git");
  assert.equal(state(repo.path).repo, "git@github.com:Acme/App.git");
  repo.git("remote", "remove", "origin");
  assert.equal(state(repo.path).repo, null);
});

test("an address is sent without its login, or not at all", () => {
  const rows: [string, string | null][] = [
    ["https://github.com/Acme/App.git", "https://github.com/Acme/App.git"],
    ["https://u:p@github.com/Acme/App.git", "https://github.com/Acme/App.git"],
    ["https://u:p@w@github.com/Acme/App.git", "https://github.com/Acme/App.git"],
    ["https://u:p#w@github.com/Acme/App.git", "https://github.com/Acme/App.git"],
    ["https://github.com/Acme/App.git?token=secret", "https://github.com/Acme/App.git"],
    ["https://github.com/Acme/App.git#secret", "https://github.com/Acme/App.git"],
    ["ssh://git@github.com:22/Acme/App.git", "ssh://github.com:22/Acme/App.git"],
    ["git@github.com:Acme/App.git", "git@github.com:Acme/App.git"],
    ["ahmed@example.com:app.git", "git@example.com:app.git"],
    ["user:secret@example.com:app.git", "git@example.com:app.git"],
    ["user:se@cret@example.com:app.git?token=secret", "git@example.com:app.git"],
    ["/srv/git/app.git", "/srv/git/app.git"],
    ["C:\\git\\app.git", "C:\\git\\app.git"],
    ["", null],
    // What is left could still hold a secret.
    ["https://u:p/w@h/x.git", null],
    ["https://u:p?a/w@h/x.git", null],
    ["https://u:pw://w@h/x.git", null],
    ["https:/u:pw@h/x", null],
    ["https:\\\\u:pw@h\\x", null],
    ["//u:pw@h/share", null],
    ["u:p/w@h:x.git", null],
    ["git@h:x@y", null],
  ];
  for (const [address, sent] of rows) assert.equal(publicAddress(address), sent, address);
});

test("lists in the state stop at 50", () => {
  const repo = newRepo("many");
  repo.write("a.ts", "one");
  const first = repo.commit("First");
  const input = Array.from({ length: 51 }, (_, i) => {
    const from = i ? "" : `from ${first}\n`;
    return `commit refs/heads/main\ncommitter Test <test@example.com> ${2_000_000_000 + i} +0000\ndata <<END\nCommit ${i}\nEND\n${from}\n`;
  }).join("");
  execFileSync("git", ["fast-import", "--quiet"], { cwd: repo.path, input });
  for (let i = 0; i < 60; i++) repo.write(`${i}.ts`, "x");
  const { commits, files, uncommitted } = state(repo.path, first);
  assert.deepEqual([commits.length, files.length, uncommitted.length], [50, 50, 50]);
  assert.equal(commits[0].subject, "Commit 50");
});
