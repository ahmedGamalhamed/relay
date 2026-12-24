import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { contentId, headCommit, leavesOut, publicAddress, readPlace, readState } from "../packages/agent-plugin/src/git.mjs";

// Starting git takes most of the time here, up to a second each on a busy Windows computer. So repos are built once and
// copied, and settings are written straight to the file.
const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "relay-plugin-git-")));
const temp = join(folder, "temp");
mkdirSync(temp);
// Keep the developer's own git settings out, and see every temporary file the code makes.
for (const name of Object.keys(process.env)) if (/^GIT_/i.test(name)) delete process.env[name];
writeFileSync(join(folder, "config"), "[user]\nname = Test\nemail = test@example.com\n[init]\ndefaultBranch = main\n[protocol \"file\"]\nallow = always\n");
Object.assign(process.env, { GIT_CONFIG_GLOBAL: join(folder, "config"), GIT_CONFIG_NOSYSTEM: "1", TMPDIR: temp, TEMP: temp, TMP: temp });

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
const state = (cwd: string, since: string | null = null, from: number | null = null) => {
  const value = readState(cwd, since, LIMIT, from);
  assert.ok(value);
  assert.deepEqual(readdirSync(temp), [], "temporary files were left behind");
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
  };
  const head = () => readFileSync(join(path, ".git/refs/heads/main"), "utf8").trim();
  /** Adds settings, and gives a function that takes them out again. */
  const set = (settings: Record<string, string>) => {
    const file = join(path, ".git/config");
    const start = readFileSync(file, "utf8");
    const lines = Object.entries(settings).map(([name, value]) => {
      const [, section, sub, key] = /^(\w+)\.(?:(.+)\.)?(\w+)$/.exec(name)!;
      return `[${section}${sub ? ` "${sub}"` : ""}]\n${key} = "${value.replace(/[\\"]/g, "\\$&")}"\n`;
    });
    writeFileSync(file, start + lines.join(""));
    return () => writeFileSync(file, start);
  };
  return { path, git, write, commit, head, set };
}
type Repo = ReturnType<typeof repoAt>;
const copyOf = (repo: Repo, name: string) => {
  cpSync(repo.path, join(folder, name), { recursive: true });
  return repoAt(join(folder, name));
};
const newRepo = (name: string) => copyOf(blank, name);
const withLibrary = (name: string, library: Repo) => {
  const repo = newRepo(name);
  repo.git("submodule", "--quiet", "add", library.path.replaceAll("\\", "/"), "lib");
  repo.commit("Add the library");
  return repo;
};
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

let blank: Repo; // Just made
let one: Repo; // With a.ts committed
let nested: Repo; // With a submodule in lib
// Tests that leave the folder as they found it share this repo, and this is its id.
let app: Repo;
let appId: string | null;
before(() => {
  blank = repoAt(join(folder, "blank"));
  blank.git("init", "-q");
  one = newRepo("one");
  one.write("a.ts", "one");
  one.commit("First");
  nested = withLibrary("nested", one);
  app = newRepo("app");
  app.write(".gitignore", "*.log\n");
  app.write("a.ts", "one\n");
  app.write("web/b.ts", "two\n");
  app.commit("First");
  appId = known(app.path);
});
after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

test("committing unchanged content keeps the id", () => {
  const repo = copyOf(app, "committed");
  repo.write("a.ts", "one, edited\n");
  repo.write("new.ts", "new\n");
  const edited = known(repo.path);
  assert.notEqual(edited, appId);
  repo.commit("Second");
  assert.equal(id(repo.path), edited);
});

test("editing a tracked file or adding a new one changes the id", () => {
  app.write("a.ts", "another edit\n");
  const edited = known(app.path);
  app.write("web/new.ts", "");
  const added = known(app.path);
  assert.equal(new Set([appId, edited, added]).size, 3);
  rmSync(join(app.path, "web/new.ts"));
  assert.equal(id(app.path), edited);
  app.write("a.ts", "one\n");
  assert.equal(id(app.path), appId);
});

test("an ignored file doesn't", () => {
  app.write("debug.log", "noise");
  assert.equal(id(app.path), appId);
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
  repo.set({ "core.trustctime": "false", "core.checkStat": "minimal" });
  swapAndBack();
});

test("a file stored with CRLF doesn't end the ids when git starts converting line endings", () => {
  const repo = newRepo("crlf");
  repo.write("a.ts", "one\r\ntwo\r\n");
  repo.commit("First");
  const start = known(repo.path);
  repo.set({ "core.autocrlf": "true" });
  // An editor saves to a new file and renames it.
  repo.write("a.tmp", "one\r\ntwo\r\n");
  utimesSync(join(repo.path, "a.tmp"), 500_000_000, 500_000_000);
  renameSync(join(repo.path, "a.tmp"), join(repo.path, "a.ts"));
  repo.git("status");
  assert.equal(id(repo.path), start);
  swapQuietly(join(repo.path, "a.ts"), "ONE\r\ntwo\r\n");
  assert.notEqual(known(repo.path), start);
});

test("only a file in doubt is read again", async () => {
  const repo = newRepo("reread");
  const log = join(folder, "reread-log");
  repo.write("a.ts", "one\r\ntwo\r\n");
  repo.write("b.ts", "one\n");
  repo.write("c.ts", "one\n");
  repo.commit("First");
  const start = known(repo.path);
  repo.write("a.tmp", "one\r\ntwo\r\n");
  utimesSync(join(repo.path, "a.tmp"), 500_000_000, 500_000_000);
  renameSync(join(repo.path, "a.tmp"), join(repo.path, "a.ts"));
  // Git reads every file saved in the same second as its index or later. Here that is none.
  const later = Date.now() / 1000 + 10;
  utimesSync(join(repo.path, ".git/index"), later, later);
  // This filter notes each file that git reads.
  repo.write(".git/info/attributes", "*.ts filter=log\n");
  repo.set({ "core.autocrlf": "true", "filter.log.clean": `echo %f >> '${log.replaceAll("\\", "/")}'; cat` });
  // Git also looks again at files saved in the same second as the index it writes, and on a fast computer all are.
  await new Promise((done) => setTimeout(done, 1000));
  assert.equal(id(repo.path), start);
  assert.deepEqual([...new Set(readFileSync(log, "utf8").trim().split("\n"))], ["a.ts"]);
});

test("a rename that changes only the case changes the id", () => {
  renameSync(join(app.path, "a.ts"), join(app.path, "A.ts"));
  assert.notEqual(known(app.path), appId);
  renameSync(join(app.path, "A.ts"), join(app.path, "a.ts"));
  assert.equal(id(app.path), appId);
});

test("git's shortcuts for finding changes can't hide an edit", () => {
  const repo = newRepo("shortcuts");
  // This monitor always answers that nothing changed.
  const monitor = script("monitor", "printf 'token\\0'");
  repo.write("a.ts", "aaaa");
  repo.write("lib/b.ts", "bbbb");
  repo.commit("First");
  repo.set({ "core.fsmonitor": monitor.file, "core.untrackedCache": "true", "core.splitIndex": "true" });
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
  repo.set({ "filter.lfs.clean": lfs });
  repo.write(".gitattributes", "*.big filter=lfs\n");
  repo.write("a.ts", "one");
  repo.commit("First");
  repo.write("a.ts", "stashed");
  repo.git("stash");
  repo.write("a.ts", "edited");
  repo.write("staged.ts", "staged");
  repo.write("new.ts", "new");
  repo.write("new.big", "new");
  mkdirSync(join(repo.path, ".git/hooks"), { recursive: true });
  writeFileSync(join(repo.path, ".git/hooks/post-index-change"), readFileSync(hook.file), { mode: 0o755 });
  repo.set({ "core.splitIndex": "true", "hook.mine.command": hook.file, "hook.mine.event": "post-index-change" });
  repo.git("update-index", "--split-index", "--add", "staged.ts");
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
    state(repo.path, repo.head());
    assert.equal(existsSync(hook.marker), false, "a hook ran");
    assert.deepEqual(look(), start);
  }
});

test("works while another git process holds the index", () => {
  const lock = join(app.path, ".git/index.lock");
  writeFileSync(lock, "theirs");
  assert.equal(id(app.path), appId);
  assert.equal(readFileSync(lock, "utf8"), "theirs");
  rmSync(lock);
});

test("works in a linked worktree", () => {
  const linked = repoAt(join(folder, "linked"));
  app.git("worktree", "add", "-q", linked.path, "-b", "side");
  assert.equal(known(linked.path), appId);
  linked.write("a.ts", "only here\n");
  assert.notEqual(known(linked.path), appId);
  const { branch, root } = state(linked.path);
  assert.deepEqual([branch, root], ["side", linked.path]);
});

test("gives the same id from a subfolder", () => {
  assert.equal(known(join(app.path, "web")), appId);
});

test("settings for another repo in the environment are ignored", () => {
  Object.assign(process.env, { GIT_DIR: join(folder, "nowhere"), GIT_INDEX_FILE: join(folder, "nowhere/index") });
  try {
    assert.equal(id(app.path), appId);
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
  const repo = copyOf(one, "detached");
  repo.git("checkout", "-q", "--detach");
  known(repo.path);
  const { branch, commit } = state(repo.path);
  assert.equal(branch, "detached HEAD");
  assert.equal(commit, one.head());
});

test("works in a folder named 'my café app'", () => {
  const repo = newRepo("my café app");
  repo.write("été 1.ts", "one");
  const start = known(repo.path);
  repo.write("été 1.ts", "two");
  assert.notEqual(known(repo.path), start);
  const { root, uncommitted } = state(repo.path);
  assert.deepEqual([root, uncommitted], [repo.path, ["été 1.ts"]]);
});

test("gives null with a changed submodule, an assume-unchanged file, or no time left", () => {
  const repo = copyOf(nested, "with-submodule");
  const start = known(repo.path);
  const lib = repoAt(join(repo.path, "lib"));
  lib.write("a.ts", "two");
  assert.equal(id(repo.path), null, "an edit in the submodule");
  lib.write("a.ts", "one");
  lib.write("new.ts", "new");
  assert.equal(id(repo.path), null, "a new file in the submodule");
  rmSync(join(lib.path, "new.ts"));
  assert.equal(id(repo.path), start);
  lib.git("update-index", "--assume-unchanged", "a.ts");
  assert.equal(id(repo.path), null, "a file git doesn't look at in the submodule");

  app.git("update-index", "--assume-unchanged", "a.ts");
  assert.equal(id(app.path), null, "assume-unchanged");
  app.git("update-index", "--no-assume-unchanged", "a.ts");
  assert.equal(contentId(app.path, 0), null, "no time left");
  assert.deepEqual(readdirSync(temp), []);
  assert.equal(id(app.path), appId);
});

test("an empty submodule and a filled one get different ids", () => {
  const repo = withLibrary("empty-submodule", nested);
  const partly = known(repo.path);
  repoAt(join(repo.path, "lib")).git("submodule", "--quiet", "update", "--init");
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
  const repo = copyOf(one, "elsewhere");
  const start = known(repo.path);
  const copy = join(folder, "elsewhere-copy");
  mkdirSync(copy);
  copyFileSync(join(repo.path, "a.ts"), join(copy, "a.ts"));
  for (const path of [copy, folder]) {
    const undo = repo.set({ "core.worktree": path });
    assert.equal(id(repo.path), null, path);
    undo();
  }
  repo.git("config", "core.worktree", "..");
  assert.equal(id(repo.path), start, "the folder itself");
});

test("a program named git in the repo isn't run", () => {
  const repo = copyOf(one, "own-git");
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
  assert.equal(id(app.path), appId);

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
  const repo = copyOf(one, "outer");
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

test("the folders whose files the content id says nothing about", () => {
  const repo = copyOf(one, "parts");
  for (const file of ["seen/a", "seen/deep/a", "with space/a", "ignored/a", "ignored/deep/a", "all but one/.gitkeep", "all but one/a", "Case/a"]) repo.write(file, "");
  repo.write(".gitignore", "ignored/\nall but one/*\n!.gitkeep\ncase\n");
  repoAt(join(repo.path, "inner")).git("init", "-q");
  repoAt(join(repo.path, "worktree"));
  repo.git("worktree", "add", "-q", join(repo.path, "worktree"), "-b", "parts");
  repo.write("worktree/deep/a", "");
  const left = ["ignored", "ignored/deep", "all but one", "inner", "worktree", "worktree/deep"];
  // Not in a repo, or not there at all.
  const unclear = ["missing", "..", "../.."];
  const seen = ["", "seen", "seen/deep", "with space", "Case", "seen/../seen"];
  const isLeftOut = leavesOut(repo.path, [...left, ...unclear, ...seen].map((name) => join(repo.path, name)), LIMIT);
  for (const name of left) assert.equal(isLeftOut(join(repo.path, name)), true, name);
  for (const name of unclear) assert.equal(isLeftOut(join(repo.path, name)), null, name);
  for (const name of seen) assert.equal(isLeftOut(join(repo.path, name)), false, name);
  // A folder nobody asked about, and no time to ask git.
  assert.equal(isLeftOut(join(repo.path, "web")), null);
  assert.equal(leavesOut(repo.path, [join(repo.path, "seen")], 0)(join(repo.path, "seen")), null);
  assert.deepEqual(readdirSync(temp), []);
});

test("a worktree of the same repo inside the folder counts for nothing", () => {
  const repo = copyOf(one, "busy");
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
  repo.set({ "worktree.useRelativePaths": "true" });
  repo.git("worktree", "add", "-q", join(repo.path, "relative"), "-b", "relative");
  assert.equal(id(repo.path), edited, "relative paths");
  rmSync(join(repo.path, "relative"), { recursive: true, maxRetries: 5 });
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
  const now = state(repo.path, one.head());
  assert.deepEqual([now.files, now.uncommitted, now.contentId], [["b.ts"], [], edited]);

  // A worktree of another repo, in a folder with the same name, is still an inner repo.
  const other = copyOf(one, "busy-other");
  const foreign = repoAt(join(repo.path, ".claude/worktrees/other"));
  other.git("worktree", "add", "-q", foreign.path, "-b", "side");
  assert.notEqual(known(repo.path), edited);
  foreign.write("a.ts", "edited");
  assert.equal(id(repo.path), null);
});

test("the latest commit is read from the repo's files, wherever git keeps it", () => {
  const repo = copyOf(one, "head");
  const check = (what: string, cwd = repo.path, git = repo.git) => {
    const latest = git("rev-parse", "HEAD");
    assert.equal(headCommit(cwd), latest, what);
    assert.equal(readPlace(cwd, LIMIT)?.commit, latest, what);
  };
  repo.write("web/b.ts", "two");
  repo.commit("Second");
  check("a branch", join(repo.path, "web"));
  repo.git("checkout", "-q", "-b", "feature/one");
  repo.git("pack-refs", "--all");
  assert.ok(!existsSync(join(repo.path, ".git/refs/heads/feature/one")));
  check("a packed branch");
  repo.write("b.ts", "three");
  repo.commit("Third");
  check("a packed branch that has moved on");
  repo.git("checkout", "-q", "--detach", "HEAD~1");
  check("no branch");
  const linked = join(folder, "head-linked");
  repo.git("worktree", "add", "-q", "-b", "linked", linked, "main");
  check("a linked worktree", linked, repoAt(linked).git);

  assert.equal(headCommit(blank.path), null, "before the first commit");
  assert.equal(readPlace(blank.path, LIMIT)?.commit, null);
  assert.equal(headCommit(folder), null, "outside a repo");
  writeFileSync(join(repo.path, ".git/HEAD"), "ref: ../../outside\n");
  assert.equal(headCommit(repo.path), null, "a name that leads elsewhere");
});

test("the state works out the id first, and gives it even when git can't say the rest", () => {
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

  const undo = app.set({ "status.short": "broken" }); // "git status" stops on this.
  const { branch, commit, files, contentId: inState } = state(app.path);
  undo();
  assert.deepEqual({ branch, commit, files, inState }, { branch: "", commit: null, files: [], inState: appId });
});

test("stops when time runs out, and leaves nothing behind", () => {
  const repo = newRepo("slow");
  const done = join(folder, "slow-done");
  repo.write(".gitattributes", "*.big filter=slow\n");
  repo.write("a.big", "x");
  // It gives up after a minute, or it would run for ever when the test is cut off.
  const wait = `n=0; until [ -e '${done.replaceAll("\\", "/")}' ] || [ $n -ge 60 ]; do sleep 1; n=$((n+1)); done; cat`;
  repo.set({ "filter.slow.required": "true", "filter.slow.clean": wait });
  assert.equal(contentId(repo.path, 3_000), null);
  assert.deepEqual(readdirSync(temp), []);
  // The id gets three quarters of the time, so a huge repo still reports its branch.
  const slow = readState(repo.path, null, 12_000);
  assert.deepEqual([slow?.branch, slow?.uncommitted, slow?.contentId], ["main", [".gitattributes", "a.big"], null]);
  writeFileSync(done, "");
  // The rest of the state doesn't depend on the id.
  repo.set({ "filter.slow.clean": "false" });
  const failed = state(repo.path);
  assert.deepEqual([failed.branch, failed.contentId], ["main", null]);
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
  const repo = copyOf(one, "state");
  repo.git("branch", "base");
  repo.set({ "branch.main.remote": ".", "branch.main.merge": "refs/heads/base" });
  let undo = repo.set({ "remote.origin.url": "https://someone:se@cret@github.com/Acme/App.git" });
  repo.write("b.ts", "two");
  repo.commit("Second: with a colon");
  const second = repo.head();
  repo.write("c.ts", "three");
  repo.commit("Third");
  const third = repo.head();
  repo.write("a.ts", "edited");
  repo.write("new/d.ts", "SECRET=1");
  const now = state(repo.path, one.head());
  assert.deepEqual(now, {
    repo: "https://github.com/Acme/App.git",
    root: repo.path,
    branch: "main",
    commit: third,
    commits: [{ id: third, subject: "Third", made: madeOn(repo, third, "main") }, { id: second, subject: "Second: with a colon", made: madeOn(repo, second, "main") }],
    files: ["a.ts", "new/d.ts", "c.ts", "b.ts"],
    uncommitted: ["a.ts", "new/d.ts"],
    unpushed: 2,
    contentId: known(repo.path),
  });

  const missing = { commits: [], files: ["a.ts", "new/d.ts"] };
  undo();
  undo = repo.set({ "remote.origin.url": "git@github.com:Acme/App.git" });
  for (const since of [null, third, "0".repeat(40), "--output=x"]) {
    const { commits, files, repo: address } = state(repo.path, since);
    assert.deepEqual({ commits, files }, missing, String(since));
    assert.equal(address, "git@github.com:Acme/App.git");
  }
  // After a rewrite the old commit is still stored, but this branch no longer comes from it.
  repo.git("commit", "-q", "--amend", "-m", "Third, again");
  undo();
  const { commits, files, repo: address } = state(repo.path, third);
  assert.deepEqual({ commits, files }, missing);
  assert.equal(address, null, "no remote");
});

/** The mark a commit should have: when git says it was committed and first written, and the branch. */
const madeOn = (repo: Repo, commit: string, branch: string) => {
  const [at, wrote] = repo.git("show", "-s", "--format=%ct %at", commit).split(" ").map((seconds: string) => Number(seconds) * 1000);
  return { at, branch, wrote };
};
/** The commits since `since`, newest first, each with the branch it was made on here, or null. */
const makers = (repo: Repo, since: string, from: number | null = null) =>
  Object.fromEntries(state(repo.path, since, from).commits.map(({ subject, made }: any) => [subject, made?.branch ?? null]));

/** This folder's repo, a teammate's clone, and the server both push to. */
function team(name: string) {
  const mine = copyOf(one, name);
  const hub = join(folder, `${name}-hub`);
  mine.git("clone", "-q", "--bare", ".", hub);
  mine.git("remote", "add", "origin", hub);
  mine.git("push", "-q", "-u", "origin", "main");
  mine.git("clone", "-q", hub, join(folder, `${name}-mate`));
  const mate = repoAt(join(folder, `${name}-mate`));
  const start = mine.head();
  const save = (repo: Repo, message: string) => {
    repo.write(`${message}.ts`, message);
    repo.commit(message);
  };
  /** A pull request that somebody merges on the server. */
  const merge = (...how: string[]) => {
    mate.git("fetch", "-q");
    mate.git("merge", "-q", ...how, "origin/feature");
    if (how.includes("--squash")) mate.git("commit", "-q", "-m", "Squashed");
    mate.git("push", "-q");
  };
  return { mine, mate, start, save, merge };
}

test("a pulled commit has no mark, and a merged one keeps the branch it was made on", () => {
  const { mine, mate, start, save, merge } = team("pulls");
  save(mate, "Mate");
  mate.git("push", "-q");
  // All in one go, so nothing was reported on the way.
  mine.git("checkout", "-q", "-b", "feature");
  save(mine, "Own");
  mine.git("push", "-q", "origin", "feature");
  mine.git("checkout", "-q", "main");
  mine.git("pull", "-q");
  assert.deepEqual(makers(mine, start), { Mate: null });
  merge("--no-ff", "-m", "Merge PR");
  mine.git("pull", "-q");
  assert.deepEqual(makers(mine, start), { "Merge PR": null, Mate: null, Own: "feature" });
  // Merged by hand here, or by a pull that has to: a merge commit is nobody's own work.
  mine.git("checkout", "-q", "-b", "other", start);
  save(mine, "Aside");
  mine.git("checkout", "-q", "main");
  mine.git("merge", "-q", "-m", "By hand", "other");
  save(mate, "Later");
  mate.git("push", "-q");
  mine.git("pull", "-q", "--no-rebase", "--no-edit");
  const { Own, Aside, Later, "By hand": hand, ...rest } = makers(mine, start);
  assert.deepEqual([Own, Aside, Later, hand], ["feature", "other", null, null]);
  assert.deepEqual(Object.values(rest), [null, null, null]);
});

test("after a squash merge the pulled commit has no mark", () => {
  const { mine, start, save, merge } = team("squash");
  mine.git("checkout", "-q", "-b", "feature");
  save(mine, "Own");
  mine.git("push", "-q", "origin", "feature");
  merge("--squash");
  mine.git("checkout", "-q", "main");
  mine.git("pull", "-q");
  assert.deepEqual(makers(mine, start), { Squashed: null });
});

test("a rebase, an amend, a cherry-pick and a revert make commits, and a fast-forward makes none", () => {
  const { mine, mate, start, save } = team("rewrites");
  save(mine, "Own");
  save(mate, "Mate");
  mate.git("push", "-q");
  mine.git("pull", "-q", "--rebase", "origin", "main");
  assert.deepEqual(makers(mine, start), { Own: "main", Mate: null });
  mine.git("commit", "-q", "--amend", "-m", "Amended");
  mine.git("revert", "--no-edit", "HEAD");
  assert.deepEqual(makers(mine, start), { 'Revert "Amended"': "main", Amended: "main", Mate: null });
  // Off any branch.
  mine.git("checkout", "-q", "--detach");
  save(mine, "Loose");
  assert.equal(makers(mine, start).Loose, "detached HEAD");
  const loose = mine.git("rev-parse", "HEAD");
  mine.git("checkout", "-q", "main");
  mine.git("cherry-pick", "--ff", loose);
  assert.equal(makers(mine, start).Loose, "detached HEAD", "it was made before the fast-forward");
  mine.git("reset", "-q", "--hard", "HEAD~1");
  mine.git("cherry-pick", "-x", loose);
  assert.equal(makers(mine, start).Loose, "main");
  save(mate, "Theirs");
  mate.git("push", "-q");
  mine.git("fetch", "-q");
  mine.git("checkout", "-q", "-b", "ff", "origin/main~1");
  mine.git("cherry-pick", "--ff", "origin/main");
  assert.deepEqual(makers(mine, start), { Theirs: null, Mate: null });
});

test("a helper's commit from its own worktree has a mark there, and none in the folder it was merged into", () => {
  const { mine, start } = team("helper");
  const path = join(folder, "helper-worktree");
  mine.git("worktree", "add", "-q", path, "-b", "helper");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: path, stdio: "pipe" });
  writeFileSync(join(path, "h.ts"), "h");
  git("add", "-A");
  git("commit", "-q", "-m", "Helper");
  assert.equal((state(path, start).commits[0] as any).made.branch, "helper");
  mine.git("merge", "-q", "helper");
  assert.deepEqual(makers(mine, start), { Helper: null });
});

test("a branch made for work that is already committed takes it along", () => {
  const { mine, start, save } = team("moved");
  save(mine, "Own");
  mine.git("checkout", "-q", "-b", "feature");
  assert.deepEqual(makers(mine, start), { Own: "feature" });
});

test("a commit pushed on one branch stays that branch's when the next one starts from it", () => {
  const { mine, start, save, merge } = team("stacked");
  mine.git("checkout", "-q", "-b", "feature");
  save(mine, "Own");
  mine.git("push", "-q", "origin", "feature");
  mine.git("checkout", "-q", "-b", "next");
  save(mine, "Next");
  assert.deepEqual(makers(mine, start), { Next: "next", Own: "feature" });
  // Its branch is deleted on the server, as after a merge. With "-u", git still knows it was pushed.
  mine.git("push", "-q", "-u", "origin", "feature");
  mine.git("push", "-q", "origin", ":feature");
  mine.git("fetch", "-q", "--prune");
  assert.deepEqual(makers(mine, start), { Next: "next", Own: "feature" });
  // Committed on main, taken to a branch, merged, and that branch deleted on the server. It was never pushed on main.
  mine.git("checkout", "-q", "main");
  const from = mine.head();
  save(mine, "Moved");
  mine.git("checkout", "-q", "-b", "taken");
  mine.git("push", "-q", "origin", "taken:feature", "--force");
  merge("--no-ff", "-m", "Merge PR");
  mine.git("push", "-q", "origin", ":feature");
  mine.git("fetch", "-q", "--prune");
  assert.deepEqual(makers(mine, from), { Moved: "taken" });
});

test("a commit moved off main belongs to the branch it was moved to", () => {
  const { mine, start, save } = team("off-main");
  save(mine, "Own");
  mine.git("branch", "feature");
  mine.git("reset", "-q", "--hard", "origin/main");
  mine.git("checkout", "-q", "feature");
  assert.deepEqual(makers(mine, start), { Own: "feature" });
  // Back on main with the branch merged, a branch that was reused since doesn't make it main's.
  mine.git("checkout", "-q", "-b", "other");
  save(mine, "Aside");
  mine.git("checkout", "-q", "main");
  mine.git("merge", "-q", "--no-ff", "-m", "By hand", "other");
  mine.git("branch", "-q", "-f", "other", start);
  assert.equal(makers(mine, start).Aside, "other");
});

test("a session that began on a branch the new one doesn't come from reports what was made since, and only that", () => {
  const { mine, mate, save, merge } = team("began-elsewhere");
  // Made here before the session, on a branch it goes to later.
  mine.git("checkout", "-q", "-b", "aged");
  writeFileSync(join(mine.path, "Aged.ts"), "aged");
  mine.git("add", "-A");
  const early = { GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z", GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z" };
  execFileSync("git", ["commit", "-q", "-m", "Aged"], { cwd: mine.path, env: { ...process.env, ...early }, stdio: "pipe" });
  mine.git("checkout", "-q", "-b", "old", "main");
  save(mine, "Old");
  mine.git("push", "-q", "origin", "old:feature");
  merge("--squash");
  const [start, from] = [mine.git("rev-parse", "HEAD"), Date.now()];
  mine.git("checkout", "-q", "main");
  mine.git("pull", "-q");
  mine.git("checkout", "-q", "-b", "new");
  save(mine, "New");
  assert.deepEqual(makers(mine, start, from), { New: "new" });
  assert.deepEqual(state(mine.path, start, from).files, ["New.ts"]);
  assert.deepEqual(makers(mine, start), {}, "without the time it began, nobody can tell");
  mine.git("checkout", "-q", "aged");
  assert.deepEqual(makers(mine, start, from), {});
  // In a worktree of its own, whose log only begins there.
  const path = join(folder, "began-worktree");
  mine.git("worktree", "add", "-q", "-b", "task", path, "origin/main");
  writeFileSync(join(path, "t.ts"), "t");
  execFileSync("git", ["add", "-A"], { cwd: path });
  execFileSync("git", ["commit", "-q", "-m", "Task"], { cwd: path });
  assert.deepEqual(state(path, start, from).commits.map(({ subject, made }: any) => [subject, made.branch]), [["Task", "task"]]);
  assert.ok(mate);
});

test("a replayed commit still says when it was first written, and a merge has no mark", () => {
  const { mine, mate, start, save } = team("replayed");
  writeFileSync(join(mine.path, "Earlier.ts"), "e");
  mine.git("add", "-A");
  mine.git("commit", "-q", "-m", "Earlier", "--date=2026-01-01T00:00:00Z");
  save(mate, "Mate");
  mate.git("push", "-q");
  const made = () => state(mine.path, start).commits.find(({ subject }: any) => subject === "Earlier")!.made!;
  mine.git("pull", "-q", "--rebase", "origin", "main");
  assert.deepEqual([made().branch, made().wrote], ["main", Date.parse("2026-01-01T00:00:00Z")]);
  assert.ok(made().at > made().wrote);
  save(mate, "Later");
  mate.git("push", "-q");
  mine.git("fetch", "-q");
  mine.git("merge", "-q", "-m", "By hand", "origin/main");
  assert.equal(makers(mine, start)["By hand"], null);
});

test("without HEAD's log, or with one that has fallen behind, no commit has a mark", () => {
  const { mine, start, save } = team("no-log");
  save(mine, "Own");
  mine.git("-c", "core.logAllRefUpdates=false", "commit", "-q", "--allow-empty", "-m", "Quiet");
  assert.equal(makers(mine, start).Own, "main");
  const log = join(mine.path, ".git/logs/HEAD");
  const text = readFileSync(log, "utf8");
  writeFileSync(log, text.split("\n").slice(0, -2).join("\n") + "\n");
  assert.deepEqual(makers(mine, start), { Quiet: null, Own: null });
  writeFileSync(log, "\0\0 not a log\n");
  assert.deepEqual(makers(mine, start), { Quiet: null, Own: null });
  rmSync(log);
  assert.deepEqual(makers(mine, start), { Quiet: null, Own: null });
});

test("no program that lies in the repo is run as git", () => {
  const repo = copyOf(one, "planted été & co");
  const guard = process.env.NoDefaultCurrentDirectoryInExePath;
  const before = { id: known(repo.path), ...state(repo.path) };
  // On its own this guard isn't enough: older versions of Node don't look at it.
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  try {
    const marker = join(folder, "planted-ran");
    writeFileSync(join(repo.path, ".git/info/exclude"), "git\ngit.*\n");
    writeFileSync(join(repo.path, "git"), `#!/bin/sh\necho ran > "${marker.replaceAll("\\", "/")}"\n`, { mode: 0o755 });
    writeFileSync(join(repo.path, "git.cmd"), `@echo ran > "${marker}"\r\n`);
    if (process.platform === "win32") copyFileSync(join(process.env.SystemRoot!, "System32", "whoami.exe"), join(repo.path, "git.exe"));
    assert.deepEqual({ id: known(repo.path), ...state(repo.path) }, before);
    assert.equal(readPlace(repo.path, LIMIT)?.commit, repo.head());
    assert.equal(existsSync(marker), false);
  } finally {
    if (guard !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = guard;
  }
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
    ["user:se@cret@example.com:app.git", "git@example.com:app.git"],
    ["git://example.com/app.git", "git://example.com/app.git"],
    ["HTTPS://GitHub.com/Acme/App.git", "HTTPS://GitHub.com/Acme/App.git"],
    ["github.com:Acme/App.git", "github.com:Acme/App.git"],
    ["work:Acme/App.git", "work:Acme/App.git"],
    ["git@h:Acme/App.git", "git@h:Acme/App.git"],
    // Only a URL has a part after ? or #. Elsewhere it's in a name.
    ["git@example.com:c#/app.git", "git@example.com:c#/app.git"],
    // Paths on this computer or its network, and commands.
    ["/home/sam/app.git", null],
    ["../app.git", null],
    ["./a:b/app.git", null],
    ["~/app.git", null],
    ["C:\\Users\\sam\\app.git", null],
    ["C:/Users/sam/app.git", null],
    ["c:app.git", null],
    ["\\\\server\\share\\app.git", null],
    ["//server/share/app.git", null],
    ["file:///home/sam/app.git", null],
    ["file:/home/sam/app.git", null],
    ["FILE:///C:/Users/sam/app.git", null],
    ["ext::sh -c 'cat /home/sam/key' %S", null],
    ["git::https://example.com/app.git", null],
    ["https:///home/sam/app.git", null],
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
  const repo = copyOf(one, "many");
  const first = one.head();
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
