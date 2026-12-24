import assert from "node:assert/strict";
import { test } from "node:test";
import { parseChecks } from "../packages/agent-plugin/src/checks.mjs";

type Options = Parameters<typeof parseChecks>[1];
type Fields = Record<string, unknown>;

/** The command has exactly one check, with these fields. */
function one(command: string, expected: Fields, options?: Options) {
  const checks = parseChecks(command, options);
  assert.equal(checks.length, 1, `${command}: ${JSON.stringify(checks)}`);
  const picked = Object.fromEntries(Object.keys(expected).map((key) => [key, checks[0][key as keyof (typeof checks)[0]]]));
  assert.deepEqual(picked, expected, command);
}
const table = (rows: [string, Fields][], options?: Options) => {
  for (const [command, expected] of rows) one(command, expected, options);
};
const none = (commands: string[], options?: Options) => {
  for (const command of commands) assert.deepEqual(parseChecks(command, options), [], command);
};
const narrowed = (commands: string[], options?: Options) => table(commands.map((c) => [c, { full: false }]), options);
const whole = (commands: string[], options?: Options) => table(commands.map((c) => [c, { full: true, certain: true }]), options);

test("the plan's table", () => {
  table([
    ["pnpm test", { kind: "test", core: "pnpm test", subdir: "", full: true, certain: true, why: null, listed: null }],
    ["cd web && pnpm test", { subdir: "web", full: true, certain: true }],
    ["pnpm test 2>&1", { full: true, certain: true }],
    ["CI=1 pnpm run test --silent", { core: "pnpm test", full: true }],
    ["pnpm test | tail -20", { certain: false, why: "piped" }],
    ["pnpm test || true", { certain: false, why: "hidden" }],
    ["pnpm test; echo done", { certain: false, why: "hidden" }],
    ["pnpm test &", { certain: false, why: "hidden" }],
    ["pnpm test one.test.ts", { full: false }],
    ["pnpm test --filter=web", { full: false, shown: "pnpm test --filter" }],
    ["ONLY=a pnpm test", { full: false, shown: "pnpm test" }],
    ["API_KEY=x pnpm test --token=y", { shown: "pnpm test --token", trimmed: true }],
    ["pnpm test --token y", { shown: "pnpm test --token" }],
    ["pnpm test:unit", { kind: "test", full: false }],
    ["go test ./...", { kind: "test", full: true }],
    ["go test ./api", { full: false }],
    ["pytest --collect-only", { full: false }],
  ]);
});

test("commands that only mention a check aren't one", () => {
  none([
    'echo "pnpm test"',
    'git commit -m "pnpm test"',
    "cat test.log",
    "pnpm install",
    "pnpm dev",
    "npm jest",
    "timeout pnpm test",
    "timeout --help pnpm test",
    "go run ./...",
    "echo hi # && pnpm test",
    "cat > notes.md <<'EOF'\npnpm test\nEOF",
    "",
  ]);
  one("git commit -m 'run `x` | then $(y); done' && pnpm test", { certain: true, full: true });
});

test("a chain of checks", () => {
  const checks = parseChecks("pnpm build && pnpm test");
  assert.deepEqual(checks.map((c) => [c.kind, c.core, c.full, c.certain]), [
    ["build", "pnpm build", true, true],
    ["test", "pnpm test", true, true],
  ]);
});

test("every recognised runner", () => {
  const rows: [string, string, string][] = [
    ["pnpm t", "test", "pnpm test"],
    ["npm test", "test", "npm test"],
    ["npm run typecheck", "types", "npm run typecheck"],
    ["yarn type-check", "types", "yarn type-check"],
    ["bun run lint", "lint", "bun run lint"],
    ["bun test", "test", "bun test"],
    ["vitest run", "test", "vitest run"],
    ["jest", "test", "jest"],
    ["tsc", "types", "tsc"],
    ["eslint", "lint", "eslint"],
    ["pnpm exec vitest run", "test", "pnpm exec vitest run"],
    ["pnpm dlx jest", "test", "pnpm dlx jest"],
    ["npx tsc", "types", "npx tsc"],
    ["bunx eslint", "lint", "bunx eslint"],
    ["pytest", "test", "pytest"],
    ["python -m pytest", "test", "python -m pytest"],
    ["uv run pytest", "test", "uv run pytest"],
    ["mypy", "types", "mypy"],
    ["ruff check", "lint", "ruff check"],
    ["go vet ./...", "lint", "go vet ./..."],
    ["go build ./...", "build", "go build ./..."],
    ["cargo test", "test", "cargo test"],
    ["cargo check", "types", "cargo check"],
    ["cargo clippy", "lint", "cargo clippy"],
    ["cargo build", "build", "cargo build"],
    ["dotnet test", "test", "dotnet test"],
    ["dotnet build", "build", "dotnet build"],
    ["mvn test", "test", "mvn test"],
    ["mvn verify", "test", "mvn verify"],
    ["gradle test", "test", "gradle test"],
    ["./gradlew check", "test", "./gradlew check"],
    ["gradle build", "build", "gradle build"],
    ["make test", "test", "make test"],
    ["make check", "lint", "make check"],
    ["make lint", "lint", "make lint"],
    ["make build", "build", "make build"],
    ["rspec", "test", "rspec"],
    ["phpunit", "test", "phpunit"],
  ];
  table(rows.map(([command, kind, core]) => [command, { kind, core, full: true, certain: true }]));
});

test("harmless arguments keep a run full", () => {
  whole([
    "pnpm test --run --coverage --ci --no-color --silent --quiet --verbose",
    "pnpm -s test",
    "yarn -s test",
    "pnpm -r test",
    "pnpm --recursive run test",
    "NODE_ENV=test FORCE_COLOR=0 NO_COLOR=1 pnpm test",
    "pytest -v",
    "go test -v ./...",
    "cargo test -v",
  ]);
});

test("a narrowed run never looks full", () => {
  narrowed([
    "pnpm test -- one.test.ts",
    "pnpm test -t 'adds numbers'",
    "pnpm test run",
    "pnpm test $ARGS",
    "pnpm test src/*.test.ts",
    "pnpm --filter web test",
    "pnpm -C web test",
    "pnpm test:e2e.smoke",
    "jest -o",
    "jest run",
    "vitest run src/a",
    "npx --no-install jest",
    "go test",
    "go vet",
    "go test -run TestX ./...",
    "go test ./... ./api",
    "go test ./... --run=TestX",
    "cargo test parser",
    "cargo +nightly test",
    "mvn verify -DskipTests",
    "mvn -pl api test -DskipTests",
    "gradle build -x test",
    "make -n test",
    "make test lint",
    "pytest -k slow",
    "pytest tests/test_a.py",
    "ruff check src",
    "dotnet test --no-build",
    "PYTEST_ADDOPTS=-kfoo pytest",
    'jest "1">out.log',
    "jest *>out.log",
  ]);
});

test("-v means version to some tools, so it narrows them", () => {
  narrowed(["pnpm test -v", "pnpm -v test", "jest -v", "vitest run -v", "tsc -v", "eslint -v", "mvn -v test", "gradle -v test", "make -v test", "rspec -v"]);
});

test("a setting made earlier in the chain narrows the run", () => {
  narrowed([
    "export ONLY=a && pnpm test",
    "ONLY=a && pnpm test",
    "unset CI_FULL && pnpm test",
    "source .env && pnpm test",
    "eval \"$SETUP\" && pnpm test",
    "alias t=x && pnpm test",
  ]);
  one("export ONLY=a && pnpm test", { shown: "pnpm test", trimmed: true, exact: "export ONLY=a && pnpm test" });
  whole(["export CI=1 && pnpm test", "pnpm install && pnpm test"]);
});

test("results that can be hidden", () => {
  table(
    [
      "pnpm test\necho done",
      "pnpm test;",
      "echo $(date) && pnpm test",
      'echo "$(date)" && pnpm test',
      "echo `date` && pnpm test",
      "cat <<EOF && pnpm test\nhi\nEOF",
      "! pnpm test",
      "exit 0 && pnpm test",
      "trap 'exit 0' EXIT && pnpm test",
      "(pnpm test)",
      "pnpm test & wait",
      "pnpm test 'unfinished",
      "pnpm test | tee log || true",
    ].map((c) => [c, { certain: false, why: "hidden" }]),
  );
  one("pnpm test |& cat", { why: "piped" });
  for (const check of parseChecks("pnpm build | cat && pnpm test")) assert.equal(check.why, "piped");
});

test("redirects and line breaks that change nothing", () => {
  whole([
    "pnpm test > out.log",
    "pnpm test >> out.log 2>&1",
    "pnpm test &> out.log",
    "pnpm test 2>/dev/null",
    "pnpm test >&2",
    "pnpm test < input.txt",
    "  pnpm test\n",
    "pnpm test # everything\n",
    "# run them\npnpm test",
    "cd web &&\n  pnpm test",
    "pnpm test \\\n  --silent",
    "pnpm test && echo done",
  ]);
  one("pnpm test > out.log", { exact: "pnpm test", shown: "pnpm test", trimmed: false });
});

test("shown never carries a value", () => {
  table([
    ["pnpm test --token=y", { shown: "pnpm test --token", trimmed: true, exact: "pnpm test --token=y" }],
    ["pnpm test --token -s3cret", { shown: "pnpm test --token" }],
    ["pnpm test --token 'a b'", { shown: "pnpm test --token" }],
    ['pnpm test "--token=a b"', { shown: "pnpm test --token" }],
    ["pytest -ksecretName", { shown: "pytest -k" }],
    ["mvn test -Dpassword=hunter2", { shown: "mvn test -D" }],
    ["go test -run=Secret ./...", { shown: "go test -run ./..." }],
    ["make test TOKEN=abc", { shown: "make test" }],
    ["pnpm test hunter2", { shown: "pnpm test", trimmed: true }],
    ["pnpm test $TOKEN", { shown: "pnpm test" }],
    ["pnpm test https://me:pw@host/x", { shown: "pnpm test" }],
    ["pnpm test --x:hunter2", { shown: "pnpm test", trimmed: true }],
    ["pnpm --filter secretpkg test", { shown: "pnpm test --filter" }],
    ["pnpm -C secretdir test", { shown: "pnpm test -C" }],
    ["PASSWORD='hunter 2' pnpm test", { shown: "pnpm test" }],
    ["pnpm test > secret.log", { shown: "pnpm test" }],
    ["pnpm test --silent ./...", { shown: "pnpm test --silent" }],
  ]);
});

test("a word is shown only if it is a file in the project", () => {
  const exists = () => true;
  table(
    [
      ["pnpm test src/a.test.ts", { shown: "pnpm test src/a.test.ts", trimmed: false, full: false }],
      ["pnpm test --token abc", { shown: "pnpm test --token" }],
      ["pnpm test /home/sam/a.ts", { shown: "pnpm test" }],
      ["pnpm test ~/a.ts", { shown: "pnpm test" }],
      ["pnpm test ../a.ts", { shown: "pnpm test" }],
      ["pnpm test C:/Users/sam/a.ts", { shown: "pnpm test" }],
      ["pnpm test $FILE", { shown: "pnpm test" }],
      ["pnpm test 'two words'", { shown: "pnpm test" }],
      ["pnpm test KEY=abc", { shown: "pnpm test" }],
    ],
    { exists },
  );
});

test("exists is asked about the file in the folder the check runs in", () => {
  for (const [root, app] of [
    ["D:\\code\\app", "D:/code/app"],
    ["/home/sam/app", "/home/sam/app"],
  ]) {
    const exists = (path: string) => path === `${app}/web` || path === `${app}/web/src/a.ts`;
    one("cd web && pnpm test src/a.ts", { shown: "pnpm test src/a.ts" }, { root, exists });
    one("pnpm test src/a.ts", { shown: "pnpm test" }, { root, exists });
    one("pnpm -C web test src/a.ts", { shown: "pnpm test -C src/a.ts" }, { root, exists });
    one("cd $DIR && pnpm test src/a.ts", { shown: "pnpm test" }, { root, exists: () => true });
  }
});

test("a PowerShell cd to a folder that isn't there", () => {
  const shell = "powershell" as const;
  const root = "D:\\code\\app";
  const exists = (path: string) => path === "D:/code/app/web";
  one("cd web; pnpm test", { subdir: "web", certain: true }, { shell, root, exists });
  one("cd wbe; pnpm test", { subdir: "", certain: false, why: "hidden" }, { shell, root, exists });
  one("cd wbe; cd D:\\code\\app\\web; pnpm test", { subdir: "web", certain: false }, { shell, root, exists });
  one("cd C:\\nope; pnpm test", { subdir: "", certain: false }, { shell, root, exists });
  one("cd wbe; pnpm test", { subdir: "wbe", certain: true }, { shell, root });
  one("cd wbe && pnpm test", { subdir: "", certain: false }, { root, exists });
});

test("a tool straight after a package runner is the same check as through exec", () => {
  table(
    [
      ["pnpm vitest run", "pnpm exec vitest run"],
      ["pnpm jest", "pnpm exec jest"],
      ["yarn jest", "yarn exec jest"],
      ["pnpm tsc", "pnpm exec tsc"],
      ["pnpm eslint", "pnpm exec eslint"],
      ["bun vitest run", "bun x vitest run"],
      ["bunx jest", "bunx jest"],
    ].map(([command, core]) => [command, { core, shown: core, full: true, certain: true }]),
  );
  one("pnpm --filter web jest", { core: "pnpm exec jest", full: false });
  one("pnpm jest a.test.ts", { full: false });
});

test("bare vitest runs once, like vitest run", () => {
  whole(["vitest", "vitest --run", "pnpm vitest", "pnpm exec vitest", "npx vitest --coverage"]);
  one("vitest", { core: "vitest run", kind: "test" });
  narrowed(["vitest watch", "vitest dev", "vitest --watch", "vitest -w", "vitest run --watch", "pnpm vitest watch", "vitest src/a"]);
});

test("time and timeout are looked through", () => {
  for (const command of [
    "time pnpm test",
    "time -p pnpm test",
    "timeout 60 pnpm test",
    "timeout 1.5m pnpm test",
    "timeout -k 5 -s KILL 300 pnpm test",
    "timeout -k5 --signal=KILL --foreground 300s pnpm test",
    "time timeout 60 pnpm test",
  ])
    one(command, { core: "pnpm test", shown: "pnpm test", exact: "pnpm test", trimmed: false, full: true, certain: true });
  one("CI=1 timeout 60 pnpm test", { exact: "CI=1 pnpm test", full: true });
  one("timeout 60 pnpm test a.ts", { full: false });
  one("timeout 60 pnpm test | tail", { why: "piped" });
  one("cd web && timeout 60 ./ci.sh", { kind: "listed", subdir: "web", full: true }, { listed: ["./ci.sh"] });
  one("timeout 60 ./ci.sh", { kind: "listed", listed: "timeout 60 ./ci.sh" }, { listed: ["timeout 60 ./ci.sh"] });
  one("time cd web && pnpm test", { subdir: "web" });
  one("time exit 0 && pnpm test", { why: "hidden" });
  one("time export ONLY=a && pnpm test", { full: false });
  none(["timeout 60 pnpm test", "time pnpm test"], { shell: "powershell" });
});

test("cargo's whole-workspace options keep a run full", () => {
  whole(["cargo test --workspace", "cargo test --all", "cargo clippy --workspace"]);
  narrowed(["cargo test --all-features", "pnpm test --workspace", "eslint .", "tsc --noEmit"]);
});

test("the project's own checks", () => {
  const listed = [" ./ci.sh --all ", "pnpm test:e2e", "./ci.sh | tee log"];
  one("./ci.sh --all", { kind: "listed", core: "./ci.sh --all", shown: "./ci.sh --all", listed: "./ci.sh --all", full: true, certain: true, trimmed: false }, { listed });
  one("cd web && ./ci.sh --all 2>&1", { kind: "listed", subdir: "web", full: true }, { listed });
  one("pnpm test:e2e", { kind: "test", full: false, whole: true, listed: "pnpm test:e2e" }, { listed });
  one("./ci.sh | tee log", { kind: "listed", certain: false, why: "piped" }, { listed });
  one("./ci.sh --all || true", { kind: "listed", why: "hidden" }, { listed });
  one("export ONLY=a && ./ci.sh --all", { full: false, trimmed: true, listed: null }, { listed });
  none(["ONLY=a ./ci.sh --all", "./ci.sh --all --quick", "./ci.sh"], { listed });
});

test("PowerShell", () => {
  const shell = "powershell" as const;
  table(
    [
      ["cd web; pnpm test", { subdir: "web", full: true, certain: true }],
      ["Set-Location -Path 'web'; cd api; pnpm test", { subdir: "web/api", certain: true }],
      ["cd web; pnpm test; echo done", { certain: false, why: "hidden" }],
    ],
    { shell },
  );
  for (const check of parseChecks("pnpm build; pnpm test", { shell })) assert.equal(check.why, "hidden");
  table(
    [
      ["$env:ONLY='a'; pnpm test", { certain: false, full: false }],
      ["pnpm test | Select-Object -Last 5", { why: "piped" }],
      ["pnpm test `\n --silent", { why: "hidden" }],
      ['pnpm test "$(Get-Date)"', { why: "hidden" }],
      ["& pnpm test", { certain: false }],
      ["pnpm test 2>$null", { certain: true, full: true }],
      [".\\gradlew test", { kind: "test", certain: true }],
    ],
    { shell },
  );
  one("cd web; pnpm test", { certain: false, why: "hidden" });
});

test("the folder a check ran in", () => {
  for (const [root, unix, slashed] of [
    ["D:\\code\\app", "/d/code/app", "D:/code/app"],
    ["/home/sam/app", "/home/sam/app", "/home/sam/app"],
  ]) {
    const web = `${root}${root.includes("\\") ? "\\" : "/"}web`;
    one("pnpm test", { subdir: "web" }, { root, cwd: web });
    one("cd .. && pnpm test", { subdir: "" }, { root, cwd: web });
    one(`cd ${unix}/web && pnpm test`, { subdir: "web", certain: true }, { root });
    one(`cd "${slashed}/web" && pnpm test`, { subdir: "web" }, { root });
    one("pnpm test", { subdir: "" }, { root });
    none(["cd /tmp && pnpm test", "cd .. && pnpm test", `cd ${unix}-other && pnpm test`], { root });
  }
  one("cd /D/Code/APP/Web && pnpm test", { subdir: "Web" }, { root: "d:\\code\\app" });
  one("cd 'D:\\Code\\app\\web'; pnpm test", { subdir: "web" }, { root: "D:\\code\\app", shell: "powershell" });
  none(["cd /home/SAM/app && pnpm test"], { root: "/home/sam/app" });
  none(["pnpm test"], { root: "/home/sam/app", cwd: "/home/sam" });
  one("cd web && cd api && pnpm test", { subdir: "web/api" });
  one("pushd web && pnpm test", { subdir: "web" });
  one("cd -P web && pnpm test", { subdir: "web", certain: true });
  one("pnpm -C web test", { subdir: "web", full: false });
  one("npm --prefix=web test", { subdir: "web", full: false });
  one("make -C web test", { subdir: "web", full: false });
  none(["pnpm -C /tmp test", "cd .. && pnpm test"]);
});

test("a folder that can't be known", () => {
  table(
    ['cd "$DIR" && pnpm test', "cd $(pwd)/web && pnpm test", "cd && pnpm test", "cd ~ && pnpm test", "cd - && pnpm test", "cd we* && pnpm test", "popd && pnpm test", "cd a b && pnpm test"].map(
      (c) => [c, { certain: false, why: "hidden" }],
    ),
  );
});

test("Bash's $'…' quoting is read to its real end", () => {
  one("pnpm test && echo $'it\\'s ok' || true # don't fail", { certain: false, why: "hidden" });
  one("pnpm test && echo $'it\\'s ok'; exit 0 # don't fail", { certain: false, why: "hidden" });
  one("pnpm test --token=$'a\\' --hunter2 b'", { shown: "pnpm test --token", full: false });
  one("echo $'a\\'b' && pnpm test", { certain: true, full: true });
  one("cd $'w\\x65b' && pnpm test", { certain: false });
  one("pnpm test $'unfinished", { certain: false });
});

test("PowerShell block comments hide nothing", () => {
  const shell = "powershell" as const;
  one("pnpm test <# all #> --filter x", { full: false, certain: true }, { shell });
  one("pnpm test <# a\n#> --filter x", { full: false }, { shell });
  one("pnpm test <# all #>; exit 0", { certain: false }, { shell });
  one("pnpm test <# all #> | Out-Null", { why: "piped" }, { shell });
  one("pnpm test <# || ; #>", { certain: true, full: true }, { shell });
  one("pnpm test <# never closed", { certain: false }, { shell });
  // PowerShell reads curly quotes as quotes.
  one("pnpm test \u201c #\u201d; exit 0", { certain: false }, { shell });
});

test("each tool has its own harmless options", () => {
  narrowed([
    "go test --run ./...",
    "go test --run -v ./...",
    "go test -v --run ./...",
    "make -q test",
    "make test -q",
    "dotnet test -s --coverage",
    "mvn -s test verify",
    "vitest -r --silent",
    "rspec -r --quiet",
    "pytest -r --quiet",
    "pnpm test -r",
    "pnpm test -s",
    "pnpm test -q",
    "bun -r test",
    "cargo test -r",
    "tsc --silent",
    "pnpm -r --if-present test",
  ]);
  whole(["make -s test", "mvn -q test", "gradle -s test", "pytest -q -s", "ruff check -q", "eslint --quiet", "npm -q test", "pnpm --recursive test"]);
});

test("only known commands before a check keep its result", () => {
  const spoiled = (commands: string[], options?: Options) => table(commands.map((c) => [c, { certain: false, why: "hidden" }]), options);
  spoiled([
    "exec true && pnpm test",
    "set -n && pnpm test",
    "set -o noexec && pnpm test",
    "set +e && pnpm test",
    "hash -p /bin/true pnpm && pnpm test",
    "enable -n x && pnpm test",
    "shopt -s expand_aliases && pnpm test",
    "readonly ONLY=a && pnpm test",
    "printf -v PATH /x && pnpm test",
    "PATH=/x && pnpm test",
    "export PATH=/x && pnpm test",
    "command true && pnpm test",
    "false && pnpm test",
    "$SETUP && pnpm test",
    "{exec,true} && pnpm test",
    "source env.sh && pytest",
    "source .venv/bin/activate.sh && pytest",
    "source activate && pytest",
    "source a.sh .venv/bin/activate && pytest",
  ]);
  whole([
    "echo start && pnpm test",
    "printf hi && pwd && true && pnpm test",
    "[ -f x ] && pnpm test",
    "test -f x && pnpm test",
    "set -euo pipefail && pnpm test",
    "set -e -u -x -o pipefail && pnpm test",
    "git pull && rm -rf dist && pnpm test",
    "pnpm test && exit 0",
  ]);
  const shell = "powershell" as const;
  spoiled(["Exit 0 && pnpm test", "EXIT 0 && pnpm test", "New-Alias pnpm x && pnpm test", "Set-Item env:ONLY a && pnpm test", "Invoke-Build && pnpm test"], { shell });
  whole(["ECHO hi && pnpm test", "Write-Host hi && pnpm test", "write-output hi && pnpm test", "Git pull && pnpm test", "node x.js && pnpm test"], { shell });
  const [, test] = parseChecks("pnpm build && exit 0 && pnpm test");
  assert.equal(test.certain, false);
});

const SWAPPED = { certain: false, why: null, swapped: true };
const STAYS = { certain: true, why: null, swapped: false };

test("a git command that may change files makes a check uncertain only with another change on its other side", () => {
  const changes = [
    "git stash", "git stash -u", "git stash -a", "git stash push -- a.ts", "git stash apply", "git checkout main", "git checkout -b x", "git switch main", "git restore .",
    "git reset --hard", "git pull", "git rebase main", "git clean -fdx", "git rm a.ts", "git lfs pull", "git submodule update --init", "git worktree add x", "git unheard-of",
    "git -C . stash", "git -c a.b=c stash", "git --no-pager --git-dir .git stash", "git --git-dir=.git stash", "git --new-option status stash",
    "GIT_TRACE=1 git stash", "/usr/bin/git stash", "git.exe stash", "time git stash", "sudo git stash",
  ];
  const leaves = [
    "git status", "git add -A", "git commit -m x", "git diff --stat", "git log -1", "git show", "git fetch origin", "git push", "git rev-parse HEAD", "git ls-files",
    "git stash list", "git stash show -p", "git worktree list", "git submodule status", "git -C web status", "git -c a.b=stash --no-pager diff", "git --version", "git",
    "git branch -a", "git remote -v", "git commit -m 'git stash'", "sudo git status",
  ];
  for (const change of changes) {
    one(`${change} && pnpm test`, { ...STAYS, full: true });
    one(`pnpm test && ${change}`, { ...STAYS, full: true });
    one(`${change} && git pull && pnpm test`, STAYS);
    one(`${change} && pnpm test && git stash pop`, SWAPPED);
    one(`git stash && pnpm test && ${change}`, SWAPPED);
    one(`${change} && pnpm test && mv b a`, SWAPPED);
    one(`mv a b && pnpm test && ${change}`, SWAPPED);
  }
  for (const command of leaves) {
    one(`${command} && pnpm test && git stash pop`, STAYS);
    one(`git stash && pnpm test && ${command}`, STAYS);
  }
  one("git status && git stash && cd web && pnpm test && git stash pop", SWAPPED);
  one("Git Stash && pnpm test && Git Stash pop", SWAPPED, { shell: "powershell" });
  // Other ways to put the files back.
  for (const back of ["exec git stash pop", "setsid git stash pop", "builtin eval 'git stash pop'", "coproc git stash pop", "trap 'git stash pop' EXIT", "$GIT stash pop", "eval 'git stash pop'", "bash -c 'git stash pop'"]) {
    one(`git stash && pnpm test && ${back}`, SWAPPED);
  }
  one("git stash && pnpm test && $null = git stash pop", SWAPPED, { shell: "powershell" });
  // It is still the same check: the project's own, with the same id.
  one("git stash && ./ci.sh && git stash pop", { listed: "./ci.sh", ...SWAPPED }, { listed: ["./ci.sh"] });
  // Listing a git command as a check doesn't stop it from changing files.
  assert.equal(parseChecks("git stash && pnpm test && git stash pop", { listed: ["git stash"] }).find((check) => check.kind === "test")?.swapped, true);
  // A listed check that could change files itself isn't between two changes for that.
  const listed = ["node -e 'check()'"];
  one(`rm -rf dist && ${listed[0]}`, { listed: listed[0], ...STAYS }, { listed });
  one(`rm -rf dist && ${listed[0]} && mv a b`, { listed: listed[0], ...SWAPPED }, { listed });
  // Only what is between them.
  assert.deepEqual(parseChecks("pnpm lint && git stash && pnpm test && git stash pop && pnpm build").map((check) => check.certain), [true, false, true]);
  // An older reason for doubt comes first: it also leaves a failure without a result.
  one("git stash; pnpm test; git stash pop", { certain: false, why: "hidden" });
  one("git stash && pnpm test | tail -5 && git stash pop", { certain: false, why: "piped" });
});

test("the project's own chain is uncertain only if something runs between two git commands that may change files", () => {
  const own = (command: string, listed = [command]) => parseChecks(command, { listed }).find((check) => check.listed === command)!;
  for (const command of ["git stash && ./ci.sh && git stash pop", "git stash && pnpm test && git stash pop", "sudo git stash && ./ci.sh && sudo git stash pop", "git pull && ./ci.sh && git status && git checkout -"]) {
    const { certain, why, swapped } = own(command);
    assert.deepEqual({ certain, why, swapped }, SWAPPED, command);
  }
  for (const command of ["git pull && ./ci.sh", "git submodule update --init && pnpm test", "git pull && git lfs pull && pnpm test", "git pull && cd web && git lfs pull && pnpm test", "./ci.sh && git checkout main", "cp .env.test .env && pnpm test && rm .env", "git stash && ./ci.sh && rm x"]) {
    assert.equal(own(command).certain, true, command);
  }
  const swap = "git stash && ./ci.sh && git stash pop";
  assert.equal(own(swap, ["git stash", "git stash pop", swap]).swapped, true);
});

test("files changed before a check and again after it make it uncertain", () => {
  const changes = [
    "mv a b", "cp a b", "rm a", "sed -i s/a/b/ a.ts", "sed -Ei.bak s/a/b/ a.ts", "sed --in-place s/a/b/ a.ts", "perl -pi -e s/a/b/ a.ts", "patch -p1 -i x.diff", "cat x | tee a.ts",
    "echo x > a.ts", "echo x >> a.ts", "cat x >| a.ts", "echo x &> a.ts", "echo x >& a.ts", "/bin/mv a b", "A=1 mv a b", "ln -sf a b", "bash -c 'mv a b'",
    "sudo mv a b", "env A=1 git stash", "node -e 'x'", "python3 -c 'x'", "find . -name x -delete", "gh pr checkout 5",
  ];
  const leaves = ["cat a", "sed s/a/b/ a.ts", "perl x.pl", "echo x 2>&1", "echo x >&2", "echo x > /dev/null", "cat < a.ts", "node x.js", "gh pr view", "git status", "ls 2>/dev/null", "find . -name x"];
  const piped = (command: string) => (command.includes("|") && !command.includes(">|") ? "piped" : null);
  for (const change of changes) {
    one(`${change} && pnpm test && mv b a`, { certain: false, why: piped(change), swapped: true });
    one(`mv b a && pnpm test && ${change}`, { certain: false, why: piped(change), swapped: true });
    // One of them alone shows in the content.
    one(`${change} && pnpm test`, { why: piped(change) });
    one(`pnpm test && ${change}`, { why: piped(change) });
  }
  for (const command of leaves) {
    one(`${command} && pnpm test && mv b a`, { certain: true });
    one(`mv b a && pnpm test && ${command}`, { certain: true });
  }
  one("> a.ts && pnpm test", { certain: false });
  for (const command of ["pnpm install && pnpm test", "rm -rf dist && pnpm test > out.log", "mv a b && mv c d && pnpm test"]) one(command, { certain: true });
  assert.deepEqual(parseChecks("rm -rf dist && pnpm build && pnpm test").map((check) => check.certain), [true, true]);
  // What a check writes itself can't undo anything, but the next one runs with it.
  assert.deepEqual(parseChecks("pnpm lint > l.log && pnpm test && rm l.log").map((check) => check.certain), [true, false]);
  assert.deepEqual(parseChecks("mv a b && pnpm test > t.log && pnpm lint > l.log").map((check) => check.certain), [true, true]);
  assert.deepEqual(parseChecks("pnpm lint && mv a b && pnpm test && mv b a").map((check) => check.certain), [true, false]);
  // The project's own command decides itself which files it needs.
  const chain = "cp .env.test .env && pnpm test && rm .env";
  assert.equal(parseChecks(chain, { listed: [chain] })[0].certain, true);

  const shell = "powershell" as const;
  for (const change of ["Move-Item b a", "mv b a", "Set-Content a.ts x", "'x' | Out-File a.ts", "Remove-Item a", "Copy-Item a b", "echo x > a.ts", "ni a.ts", "cmd /c 'ren a b'"]) {
    one(`echo x > a.ts && pnpm test && ${change}`, { certain: false, swapped: true }, { shell });
  }
  for (const command of ["echo x > a.ts && pnpm test && Get-Content a.ts", "echo x > $null && pnpm test && mv b a", "echo x 2>&1 && pnpm test && mv b a"]) one(command, { certain: true }, { shell });
});

test("timeout --preserve-status can hide a failure", () => {
  one("timeout --preserve-status 60 pnpm test", { certain: false, why: "hidden" });
  one("timeout --preserve-status 60 ./ci.sh", { kind: "listed", certain: false }, { listed: ["./ci.sh"] });
  one("timeout 5 cd web && pnpm test", { certain: false });
});

test("core is a command that runs the same check", () => {
  table(
    [
      ["bun test", "bun test"],
      ["bun run test", "bun run test"],
      ["bun run build", "bun run build"],
      ["npm run test", "npm test"],
      ["npm run typecheck", "npm run typecheck"],
      ["npm run build", "npm run build"],
      ["npm run test:unit", "npm run test:unit"],
      ["yarn run lint", "yarn lint"],
      ["pnpm t", "pnpm test"],
      ["npm t", "npm test"],
    ].map(([command, core]) => [command, { core }]),
  );
  none(["pnpm run t", "npm run t", "yarn t", "yarn run t", "bun t", "bun run t"]);
  none(["exec pnpm test", "env X=1 pnpm test", "pnpm.cmd test"]);
});

test("cd behind command, builtin or a setting still moves", () => {
  for (const command of ["command cd web && pnpm test", "builtin cd web && pnpm test", "CI=1 cd web && pnpm test"]) one(command, { subdir: "web", certain: true });
  one("CDPATH=/x cd web && pnpm test", { certain: false });
});

test("an unquoted pattern in a cd target can't be known", () => {
  table(["cd [w]eb && pnpm test", "cd w{e,o}b && pnpm test"].map((c) => [c, { certain: false, why: "hidden", subdir: "" }]));
  one("cd '[id]' && pnpm test", { certain: true, subdir: "[id]" });
  one('cd "app/{id}" && pnpm test', { certain: true, subdir: "app/{id}" });
});

test("a folder that isn't there is never named", () => {
  const root = "/home/sam/app";
  const exists = (path: string) => path === `${root}/web`;
  one("cd hunter2 && pnpm test", { subdir: "", certain: false, why: "hidden" }, { root, exists });
  one("cd web && cd hunter2 && pnpm test", { subdir: "web", certain: false }, { root, exists });
  one("pnpm -C hunter2 test", { subdir: "", certain: false }, { root, exists });
  one("make -C hunter2 test", { subdir: "", certain: false }, { root, exists });
  one("pnpm -C web test", { subdir: "web", certain: true }, { root, exists });
  const [, after] = parseChecks("pnpm -C hunter2 build && pnpm test", { root, exists });
  assert.equal(after.certain, false);
});

test("folder options after the script name", () => {
  for (const command of ["npm test --prefix web", "npm test -C web", "npm run test --prefix=web", "make test -C web", "go test -C web ./..."])
    one(command, { subdir: "web", full: false });
  // pnpm hands these to the script.
  one("pnpm test -C web", { subdir: "", full: false });
  one("npm test -- --prefix web", { subdir: "", full: false });
});

test("clean before a build tool's check", () => {
  table(
    [
      ["mvn clean test", "mvn test"],
      ["mvn -q clean verify", "mvn verify"],
      ["./gradlew clean test", "./gradlew test"],
      ["gradle clean build", "gradle build"],
      ["make clean test", "make test"],
    ].map(([command, core]) => [command, { core, full: true, certain: true }]),
  );
  none(["mvn clean", "make clean", "cargo clean test"]);
});

test("turning on a virtualenv keeps the result", () => {
  whole(["source .venv/bin/activate && pytest", ". .venv/bin/activate && pytest", "source venv/Scripts/activate && pytest", "cd api && . /home/sam/env/bin/activate && pytest"]);
  const shell = "powershell" as const;
  for (const how of ["", ". ", "& "])
    for (const script of [".venv\\Scripts\\Activate.ps1", "venv/bin/Activate.ps1", ".VENV\\scripts\\activate.ps1"]) one(`${how}${script} && pytest`, { certain: true, full: true }, { shell });
  for (const command of ["& .\\setup.ps1 && pytest", ". .\\profile.ps1 && pytest", ".\\Activate.ps1 && pytest", "& pytest", "& { pytest }"])
    for (const check of parseChecks(command, { shell })) assert.equal(check.certain, false, command);
});

test("go's core is the full form, to run again", () => {
  table([
    ["go test ./...", { core: "go test ./...", shown: "go test ./...", full: true, trimmed: false }],
    ["go test ./api", { core: "go test ./...", shown: "go test", full: false, trimmed: true }],
    ["go test", { core: "go test ./...", shown: "go test", full: false, trimmed: false }],
    ["go test -v ./...", { core: "go test ./...", shown: "go test -v ./..." }],
    ["go vet ./pkg", { core: "go vet ./..." }],
    ["go build", { core: "go build ./..." }],
  ]);
  one("go test ./api", { shown: "go test ./api" }, { exists: () => true });
});

test('Windows PowerShell 5.1 turns on a virtualenv before a ";"', () => {
  const shell = "powershell" as const;
  for (const command of [
    ".venv\\Scripts\\Activate.ps1; pytest",
    "& .venv\\Scripts\\Activate.ps1; pytest",
    ". .venv/bin/Activate.ps1; pytest",
    "cd web; .venv\\Scripts\\Activate.ps1; pytest",
    ".venv\\Scripts\\Activate.ps1; cd web; . ..\\env\\Scripts\\Activate.ps1; pytest",
  ])
    one(command, { certain: true, full: true }, { shell });
  table(
    ["pip list; .venv\\Scripts\\Activate.ps1; pytest", ".venv\\Scripts\\Activate.ps1; git pull; pytest", ".\\setup.ps1; pytest", "& pytest; cd web"].map((c) => [c, { certain: false, why: "hidden" }]),
    { shell },
  );
  one("source .venv/bin/activate; pytest", { certain: false, why: "hidden" });

  const root = "D:\\code\\app";
  const exists = (path: string) => path === "D:/code/app/web" || path === "D:/code/app/web/.venv/Scripts/Activate.ps1";
  one("cd web; .venv\\Scripts\\Activate.ps1; pytest", { certain: true, subdir: "web" }, { shell, root, exists });
  one(".venv\\Scripts\\Activate.ps1; pytest", { certain: false, why: "hidden" }, { shell, root, exists });
  one("& .venv\\Scripts\\Activate.ps1 && pytest", { certain: false, why: "hidden" }, { shell, root, exists });
  one("source .venv/bin/activate && pytest", { certain: true }, { root, exists });
});

test("a run over every package is its own check", () => {
  for (const command of ["pnpm -r test", "pnpm -r run test", "pnpm --recursive test"]) one(command, { core: "pnpm -r test", shown: "pnpm -r test", full: true, certain: true });
  one("pnpm -r --silent test", { core: "pnpm -r test", shown: "pnpm -r test --silent", full: true });
  one("pnpm -r jest", { core: "pnpm -r exec jest", full: true });
  one("pnpm -r test", { trimmed: false });
  // pnpm hands what follows the script to the script, so this runs one package only.
  for (const command of ["pnpm test -r", "pnpm test --recursive"]) one(command, { core: "pnpm test", full: false });
  for (const command of ["cargo test --workspace", "cargo test --all", "cargo --workspace test"])
    one(command, { core: "cargo test --workspace", shown: "cargo test --workspace", full: true });
  one("cargo test -- --all", { core: "cargo test", full: false });
});

test("Bash's $$ and escaped names hide nothing", () => {
  one("pnpm test && echo $$'it\\' || true #'", { certain: false, why: "hidden" });
  one("echo $$ && pnpm test", { certain: true, full: true });
  for (const command of ["$'\\x65xec' true && pnpm test", "$'\\x63d' web && pnpm test", "printf $'\\x2dv' PATH x && pnpm test"]) one(command, { certain: false, why: "hidden" });
});

test("a missing folder outside the repo isn't this repo's check", () => {
  const root = "/home/sam/app";
  const exists = (path: string) => path === root;
  for (const shell of ["bash", "powershell"] as const) none(["npm --prefix /tmp/nothere test", "pnpm -C ../nope test"], { root, exists, shell });
  none(["cd /tmp/nothere && pnpm test", "cd ../nope && pnpm test"], { root, exists });
});

test("zsh builtins aren't allowed before a check", () => {
  for (const name of ["setopt noexec", "unsetopt x", "emulate sh", "chdir web", "disable x", "zmodload x", "autoload x", "noglob x"])
    one(`${name} && pnpm test`, { certain: false, why: "hidden" });
});

test("more everyday commands before a check", () => {
  whole(["[[ -f x ]] && pnpm test", "command -v pnpm && pnpm test", "type pnpm && pnpm test", ": && pnpm test"]);
  one("[[ -f a || -f b ]] && pnpm test", { certain: false });
  whole(["dotnet restore", "go mod tidy", "cargo fmt", "pip install -e .", "python gen.py", "uv sync", "npx prettier --check .", "bunx prettier ."].map((c) => `${c} && pnpm test`), {
    shell: "powershell",
  });
});

test('PowerShell "&>" starts a background job', () => {
  one("pnpm test &> log", { certain: false, why: "hidden" }, { shell: "powershell" });
  one("pnpm test &> log", { certain: true });
});

test("PowerShell stays where it was after a cd that fails outside the repo", () => {
  const shell = "powershell" as const;
  const root = "D:\\code\\repo";
  const cwd = "D:\\code\\repo\\web";
  const exists = (path: string) => path === "D:/code/repo" || path === "D:/code/repo/web";
  one("cd ..\\..\\nope; cd ..\\repo; pnpm test", { subdir: "web", certain: false, why: "hidden" }, { shell, root, cwd, exists });
  one("cd C:\\nope; pnpm test", { subdir: "", certain: false, why: "hidden" }, { shell, root, exists });
});

test('":" is allowed before a check only on its own', () => {
  whole([": && pnpm test"]);
  one(": ${ONLY:=a} && pnpm test", { certain: false, why: "hidden" });
});

test("a whole run is the bare script or tool, with nothing added that changes what it covers", () => {
  table(
    ["pnpm test", "pnpm test:e2e", "cd web && pnpm run test:e2e --silent", "CI=1 pnpm test:e2e", "npm run test:e2e", "go test ./...", "./ci.sh"].map(
      (command) => [command, { whole: true }],
    ),
    { listed: ["./ci.sh"] },
  );
  table(
    [
      "pnpm test:e2e login",
      "ONLY=a pnpm test:e2e",
      "export ONLY=a && pnpm test:e2e",
      "pnpm --filter web test:e2e",
      "pnpm test --filter=a",
      "pnpm test one.test.ts",
      "go test",
      "export ONLY=a && ./ci.sh",
    ].map((command) => [command, { whole: false, full: false }]),
    { listed: ["./ci.sh"] },
  );
  // A suffix script is whole, but still only part of the tests.
  one("pnpm test:e2e", { whole: true, full: false });
});

test("a listed chain also gives the checks inside it", () => {
  const picked = (command: string, listed: string[] = []) =>
    parseChecks(command, { listed }).map(({ kind, core, subdir, certain, why }) => ({ kind, core, subdir, certain, why }));
  for (const chain of [
    "cd web && pnpm test",
    "pnpm lint && pnpm test",
    "cd web && pnpm test | tee log",
    "! grep -q TODO a && pnpm test",
    "pnpm test\npnpm lint",
  ]) {
    const [own, ...inside] = picked(chain, [chain]);
    assert.deepEqual([own.kind, own.core, own.subdir], ["listed", chain, ""], chain);
    assert.deepEqual(inside, picked(chain), chain);
  }
  // The project's own check keeps its result, whatever is said about the commands inside it.
  assert.equal(picked("! grep -q TODO a && pnpm test", ["! grep -q TODO a && pnpm test"])[0].certain, true);
  // A listed check inside a listed chain is still the project's own.
  assert.deepEqual(
    picked("cd web && ./ci.sh", ["cd web && ./ci.sh", "./ci.sh"]).map((check) => [check.core, check.subdir]),
    [["cd web && ./ci.sh", ""], ["./ci.sh", "web"]],
  );
  one("./ci.sh --all 2>&1", { kind: "listed" }, { listed: ["./ci.sh --all 2>&1"] });
  one("pnpm test", { kind: "test", listed: "pnpm test" }, { listed: ["pnpm test"] });
});

test("a check between two changes in a listed chain belongs to that chain", () => {
  const picked = (command: string, listed = [command], cwd = "/repo") =>
    parseChecks(command, { root: "/repo", cwd, listed }).map(({ shown, subdir, listed, certain, swapped }) => [shown, subdir, listed, certain, swapped]);
  const chain = "cp .env.test .env && pnpm test && rm .env";
  // Its pass stays unknown: only the chain passed.
  assert.deepEqual(picked(chain), [[chain, "", chain, true, false], ["pnpm test", "", chain, false, true]]);
  const web = "cp .env.test .env && cd web && pnpm test && cd .. && rm .env";
  assert.deepEqual(picked(web), [[web, "", web, true, false], ["pnpm test", "web", web, false, true]]);
  // One that is listed itself stays that check.
  assert.deepEqual(picked(chain, [chain, "pnpm test"])[1], ["pnpm test", "", "pnpm test", false, true]);
  // One that nothing is doubted about is a plain check.
  const build = "pnpm build && cp a b && pnpm test && rm b && pnpm lint";
  assert.deepEqual(picked(build).slice(1), [["pnpm build", "", null, true, false], ["pnpm test", "", build, false, true], ["pnpm lint", "", null, true, false]]);
  assert.deepEqual(picked("cp a b && pnpm test")[1], ["pnpm test", "", null, true, false]);
  // Not on the list, or not from the root: today's rules.
  assert.deepEqual(picked(chain, []), [["pnpm test", "", null, false, true]]);
  assert.deepEqual(picked(chain, [chain], "/repo/web"), [["pnpm test", "web", null, false, true]]);
  // A chain that can't count because of git gives no pass for the check inside it either.
  const git = "git stash && pnpm test && git stash pop";
  assert.deepEqual(picked(git), [[git, "", git, false, true], ["pnpm test", "", git, false, true]]);
  // The older reasons for doubt stay.
  const reasons = (command: string) => parseChecks(command, { listed: [command] }).map(({ why }) => why);
  assert.deepEqual(reasons("cp a b && pnpm test | tail && rm b"), ["piped", "piped"]);
  assert.deepEqual(reasons("cp a b; pnpm test; rm b"), ["hidden", "hidden"]);
});

test("a listed chain is the project's own check only from the repo root", () => {
  const chain = "cd api && pnpm test";
  const picked = (cwd?: string, listed = [chain]) =>
    parseChecks(chain, { root: "/repo", cwd, listed }).map(({ kind, subdir }) => [kind, subdir]);
  assert.deepEqual(picked("/repo"), [["listed", ""], ["test", "api"]]);
  assert.deepEqual(picked(), [["listed", ""], ["test", "api"]]);
  assert.deepEqual(picked("/repo/web"), [["test", "web/api"]]);
  // A folder that can't be known isn't taken for the root.
  assert.deepEqual(picked("$HERE"), picked("$HERE", []));
  // A single command is the project's own check wherever it runs.
  one("./ci.sh", { kind: "listed", subdir: "web" }, { root: "/repo", cwd: "/repo/web", listed: ["./ci.sh"] });
});

test("a listed chain still counts with a cd to the repo root before it or 2>&1 after it, and with nothing else", () => {
  const chain = "pnpm lint && cd web && pnpm test";
  const folders = ["/repo", "/repo/web", "d:/my repo", "d:/my repo/web"];
  // Windows ignores letter case.
  const exists = (path: string) => folders.includes(path.replace(/^D:/, "d:"));
  const read = (command: string, { listed = [chain], ...options }: Options = {}) => parseChecks(command, { root: "/repo", cwd: "/repo", exists, listed, ...options });
  // The id is made from the first three.
  const own = (command: string, options?: Options) =>
    read(command, options).filter((check) => check.kind === "listed").map(({ subdir, exact, trimmed, listed, certain, swapped }) => [subdir, exact, trimmed, listed, certain, swapped]);
  const counts = [["", chain, false, chain, true, false]];
  assert.deepEqual(own(chain), counts);
  const web = { cwd: "/repo/web" };
  const windows = { root: "D:\\my repo", cwd: "D:\\my repo" };
  const powershell = { ...windows, shell: "powershell" };
  const allowed: [string, Options?][] = [
    [`cd /repo && ${chain}`],
    [`cd "/repo" && ${chain} 2>&1`],
    [`cd . && ${chain}`],
    [`${chain} 2>&1`],
    [` pnpm  lint  &&\n cd web&&pnpm test  2>&1 `],
    [`cd /repo && ${chain}`, web],
    [`cd .. && ${chain}`, web],
    [`cd "D:\\my repo" && ${chain} 2>&1`, windows],
    [`cd '/d/my repo' && ${chain}`, windows],
    [`cd "D:\\my repo" && ${chain}`, powershell],
    [`cd 'd:\\my repo' && ${chain} 2>&1`, powershell],
    [`${chain} 2>&1`, powershell],
  ];
  for (const [command, options] of allowed) assert.deepEqual(own(command, options), counts, command);
  // The checks inside are where the cd leads.
  assert.deepEqual(read(`cd .. && ${chain}`, web).slice(1).map(({ core, subdir }) => [core, subdir]), [["pnpm lint", ""], ["pnpm test", "web"]]);

  const refused: [string, Options?][] = [
    [`cd web && ${chain}`],
    [`cd $ROOT && ${chain}`],
    [`cd "$ROOT" && ${chain}`],
    [`cd && ${chain}`],
    [`cd - && ${chain}`],
    [`cd ~ && ${chain}`],
    [`cd /gone && ${chain}`],
    [`cd /repo; ${chain}`],
    [`cd /repo\n${chain}`],
    [`cd /repo || ${chain}`],
    [`cd /repo && cd /repo && ${chain}`],
    [`cd -P /repo && ${chain}`],
    [`CI=1 cd /repo && ${chain}`],
    [`cd /repo > out.txt && ${chain}`],
    [`pushd /repo && ${chain}`],
    [`(cd /repo && ${chain})`],
    ["pnpm lint; cd web && pnpm test"],
    ["pnpm lint && cd web; pnpm test"],
    [`${chain} || true`],
    [`${chain} | tail`],
    [`${chain} 2>&1 | tail`],
    [`${chain} > out.txt`],
    [`${chain} > out.txt 2>&1`],
    [`${chain} 2>&1 > out.txt`],
    [`${chain} 2>/dev/null`],
    [`${chain} < in.txt`],
    [`${chain} &`],
    [`${chain} && echo ok`],
    [`echo ok && ${chain}`],
    [`${chain} --silent`],
    [`! ${chain}`],
    [`CI=1 ${chain}`],
    ["pnpm lint 2>&1 && cd web && pnpm test"],
    ["pnpm lint && cd web && pnpm > out.txt test"],
    ["pnpm lint && cd web && pnpm 'test'"],
    ["pnpm lint && cd web"],
    [`${chain} 2>&1`, web],
    [`cd "D:\\my repo"; ${chain}`, powershell],
    [`cd $ROOT && ${chain}`, powershell],
    [`cd web && ${chain}`, powershell],
    [`${chain}; echo ok`, powershell],
    [`${chain} | Out-Null`, powershell],
    [`${chain} > out.txt`, powershell],
    [`${chain} *>&1`, powershell],
    [`${chain} && echo ok`, powershell],
  ];
  for (const [command, options] of refused) assert.deepEqual(own(command, options), [], command);

  // A redirect that is listed belongs to the check.
  const both = `${chain} 2>&1`;
  assert.deepEqual(own(chain, { listed: [both] }), []);
  assert.deepEqual(own(`cd /repo && ${both}`, { listed: [both] }).map(([, exact]) => exact), [both]);
  const file = `${chain} > out.txt`;
  assert.deepEqual(own(`cd /repo && ${file}`, { listed: [file] }), []);
  // A chain that hides a result, or that git may have changed the code for, is no better with a cd before it.
  assert.deepEqual(own("cd /repo && pnpm lint | tail && pnpm test", { listed: ["pnpm lint | tail && pnpm test"] }), []);
  const git = "git stash && pnpm test && git stash pop";
  assert.deepEqual(read(`cd /repo && ${git}`, { listed: [git] }).map(({ listed, certain, swapped }) => [listed, certain, swapped]), [[git, false, true], [git, false, true]]);
});

test("without a listed chain, the words of other commands aren't looked up on the disk", () => {
  const asked: string[] = [];
  parseChecks("git add a.ts b.ts && pnpm test", { root: "/repo", exists: (path: string) => (asked.push(path), true) });
  assert.deepEqual(asked, []);
});

test("a listed command that is a check anyway stays that check", () => {
  for (const command of ["pnpm test", "pnpm test:unit", "pnpm test --filter=a", "ONLY=a pnpm test", "timeout 60 pnpm test", "pnpm test 2>&1", "cargo test --all"]) {
    const [natural] = parseChecks(command);
    const { kind, core, subdir, full, whole, exact, certain } = natural;
    one(command, { kind, core, subdir, full, whole, exact, certain, shown: command, listed: command }, { listed: [command] });
  }
  // Written inside a longer command, it is still the project's own.
  assert.equal(parseChecks("pnpm lint && pnpm test", { listed: ["pnpm test"] })[1].listed, "pnpm test");
  // Anything that narrows it from outside means the project's check didn't run.
  one("export ONLY=a && pnpm test", { kind: "test", listed: null }, { listed: ["pnpm test"] });
  // "!" turns the result round, so it isn't the plain check.
  one("! pnpm test", { kind: "listed", core: "! pnpm test" }, { listed: ["! pnpm test"] });
});

test("a check says every folder it works in", () => {
  const at = (command: string, options: Options = {}) =>
    parseChecks(command, { root: "/repo", exists: () => true, ...options }).map(({ places }) => [...new Set(places)].map((place) => place?.replace("/repo", ".") ?? null));
  for (const [command, places] of [
    ["pnpm test", ["."]],
    ["cd web && pnpm test", ["./web"]],
    ["pnpm -C web test", ["./web"]],
    ["cd web && pnpm --dir=api test", ["./web/api"]],
    ["npm test --prefix web", ["./web"]],
    ["yarn --cwd web test", ["./web"]],
    ["bun --cwd web test", ["./web"]],
    ["make test -C web", ["./web"]],
    ["go -C web test ./...", ["./web"]],
    ["pnpm --filter ./web test", [".", "./web"]],
    ["pnpm --filter '...{web}' test", [".", "./web"]],
    ["npm test -w web", [".", "./web"]],
    ["mvn test -pl web,api", [".", "./web,api", "./web", "./api"]],
    ["cd $HERE && pnpm test", [null]],
    ["pnpm -C $HERE test", [null]],
  ] as Array<[string, unknown]>) {
    const [found] = at(command);
    assert.deepEqual(found.filter((place) => place !== "./web,api" && place !== "./...{web}"), (places as string[]).filter((place) => place !== "./web,api"), command);
  }
  // The project's own chain works in every folder it goes through.
  const chain = "cd web && pnpm test && cd ../api && ./ci.sh";
  assert.deepEqual(at(chain, { listed: [chain] })[0], ["./web", "./api"]);
  // Where nothing runs doesn't matter, also if it isn't known.
  const back = "pushd web && pnpm test && popd";
  assert.deepEqual(at(back, { listed: [back] })[0], ["./web"]);
  const [own] = parseChecks("node tools/ci.js --only=api", { root: "/repo", listed: ["node tools/ci.js --only=api"], exists: (path: string) => /tools|api$/.test(path) });
  assert.deepEqual(own.named.filter((path) => !path.includes("=")), ["/repo/tools/ci.js", "/repo/api"]);
});

test("a listed command that names a folder is also the check in that folder", () => {
  const checks = parseChecks("pnpm -C web test", { listed: ["pnpm -C web test"] });
  assert.deepEqual(
    checks.map(({ kind, core, subdir, listed }) => [kind, core, subdir, listed]),
    [["listed", "pnpm -C web test", "", "pnpm -C web test"], ["test", "pnpm test", "web", null]],
  );
});

test("listing a command doesn't change whether it counts as trimmed", () => {
  for (const command of ["pnpm test", "pnpm test --filter=api", "API_KEY=x pnpm test --token=y", "pnpm test 2>&1", "CI=1 pnpm test", "export A=1 && pnpm test"]) {
    const [natural] = parseChecks(command);
    const written = command.replace("export A=1 && ", "");
    one(command, { trimmed: natural.trimmed, exact: natural.exact, shown: written }, { listed: [written] });
  }
  one("./ci.sh --all", { kind: "listed", trimmed: false }, { listed: ["./ci.sh --all"] });
});
