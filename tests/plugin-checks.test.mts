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
    ["npm run typecheck", "types", "npm typecheck"],
    ["yarn type-check", "types", "yarn type-check"],
    ["bun run lint", "lint", "bun lint"],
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
    ["go vet ./...", "lint", "go vet"],
    ["go build ./...", "build", "go build"],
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
    "pnpm test --run --coverage --ci --no-color --silent -s --quiet -q --verbose",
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
  whole(["export CI=1 && pnpm test", "source .venv/bin/activate && pytest", "pnpm install && pnpm test"]);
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
    const exists = (path: string) => path === `${app}/web/src/a.ts`;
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
  one("cd wbe && pnpm test", { subdir: "wbe", certain: true }, { root, exists });
});

test("a tool straight after a package runner is the same check as through exec", () => {
  table(
    [
      ["pnpm vitest run", "pnpm exec vitest run"],
      ["pnpm jest", "pnpm exec jest"],
      ["yarn jest", "yarn exec jest"],
      ["pnpm tsc", "pnpm exec tsc"],
      ["pnpm eslint", "pnpm exec eslint"],
      ["bun vitest run", "bun exec vitest run"],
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
  one("pnpm test:e2e", { kind: "listed", full: true }, { listed });
  one("./ci.sh | tee log", { kind: "listed", certain: false, why: "piped" }, { listed });
  one("./ci.sh --all || true", { kind: "listed", why: "hidden" }, { listed });
  one("export ONLY=a && ./ci.sh --all", { full: false, trimmed: true }, { listed });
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
