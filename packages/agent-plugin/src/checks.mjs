// Reads a shell command and says which checks it runs, where, and whether its result can be trusted.
// When in doubt a run is narrowed (full: false) or not certain: a wrong "Verified" is worse than none.
import { posix } from "node:path";
import { split } from "./shell.mjs";

// Options that don't change what a check covers, listed per tool. To most tools -v means "print the version",
// -q can mean "run nothing" (make) and -s can take a value (dotnet, mvn). Anything not listed narrows the run.
const TOOL_OPTIONS = {
  // A package script: the tool behind it isn't known.
  script: ["--run", "--silent", "--quiet", "--verbose", "--coverage", "--ci", "--no-color"],
  jest: ["--silent", "--verbose", "--coverage", "--ci", "--no-color"],
  vitest: ["--run", "--silent", "--coverage", "--no-color"],
  tsc: [],
  eslint: ["--quiet", "--no-color"],
  pytest: ["-v", "--verbose", "-q", "--quiet", "-s"],
  mypy: ["-v", "--verbose"],
  rspec: ["--no-color"],
  phpunit: ["--verbose"],
  ruff: ["-v", "--verbose", "-q", "--quiet", "-s", "--silent"],
  go: ["-v", "./..."],
  cargo: ["-v", "--verbose", "-q", "--quiet", "--workspace", "--all"],
  dotnet: [],
  mvn: ["-q", "--quiet"],
  gradle: ["-q", "--quiet", "-s"],
  make: ["-s", "--silent", "--quiet"],
};
// Options of the package manager itself, before the script or tool.
const RUNNER_OPTIONS = {
  pnpm: ["-r", "--recursive", "-s", "--silent", "--no-color"],
  npm: ["-s", "--silent", "-q", "--quiet", "--verbose", "--no-color"],
  yarn: ["-s", "--silent"],
  bun: ["--silent"],
  npx: [],
  bunx: [],
};
// Running over every package checks more than the plain command, so it is kept in the core.
const ALL_PACKAGES = {
  pnpm: { options: ["-r", "--recursive"], beforeScript: true, core: ([name, ...rest]) => [name, "-r", ...rest] },
  cargo: { options: ["--workspace", "--all"], beforeScript: false, core: (core) => [...core, "--workspace"] },
};
const HARMLESS_ENV = new Set(["CI", "NODE_ENV", "FORCE_COLOR", "NO_COLOR"]);

const SCRIPT = /^(test|t|typecheck|type-check|lint|build)(:[\w.:-]+)?$/;
const SCRIPT_KINDS = { test: "test", typecheck: "types", "type-check": "types", lint: "lint", build: "build" };
const PACKAGE_MANAGERS = {
  pnpm: { values: ["--filter", "-F", "-C", "--dir"], folder: ["-C", "--dir"] },
  npm: { values: ["--prefix", "-C", "-w", "--workspace"], folder: ["--prefix", "-C"] },
  yarn: { values: ["--cwd"], folder: ["--cwd"] },
  bun: { values: ["--cwd", "--filter"], folder: ["--cwd"] },
};
const TOOLS = { jest: "test", tsc: "types", eslint: "lint" };
const ALONE = { pytest: "test", mypy: "types", rspec: "test", phpunit: "test" };
const GRADLE = { test: "test", check: "test", build: "build" };
const SUBCOMMANDS = {
  go: { test: "test", vet: "lint", build: "build" },
  cargo: { test: "test", check: "types", clippy: "lint", build: "build" },
  dotnet: { test: "test", build: "build" },
  mvn: { test: "test", verify: "test" },
  gradle: GRADLE,
  "./gradlew": GRADLE,
  ".\\gradlew": GRADLE,
  "gradlew.bat": GRADLE,
  ".\\gradlew.bat": GRADLE,
  // "make check" is often only linting, so it doesn't count as tests.
  make: { test: "test", check: "lint", lint: "lint", build: "build" },
  ruff: { check: "lint" },
};

/** The commands that count as tests, for the docs' list. The other ways to call them, such as ./gradlew, are left out. */
export const TESTS = [
  ...Object.keys(PACKAGE_MANAGERS).map((name) => `${name} test`),
  "vitest",
  ...Object.entries({ ...TOOLS, ...ALONE }).flatMap(([name, kind]) => (kind === "test" ? [name] : [])),
  ...Object.entries(SUBCOMMANDS).flatMap(([name, subs]) => (subs.test && !name.includes("gradlew") ? [`${name} test`] : [])),
];

const CD = new Set(["cd", "pushd", "popd"]);
const POWERSHELL_CD = new Set([...CD, "set-location", "sl", "chdir", "push-location", "pop-location"]);
// Bash and zsh builtins and keywords can change what a later command does or whether it runs. Not listed: "echo",
// "printf", "pwd", "true", "test", "[", "[[", ":" and "type", which change nothing, and "set", "export" and "command",
// which are checked separately. Every other command is a program of its own.
const BASH_BUILTINS = new Set(
  "! . { } alias bg bind break builtin caller case compgen complete compopt continue coproc declare dirs disown do done elif else enable esac eval exec exit false fc fg fi for function getopts hash help history if in jobs kill let local logout mapfile read readarray readonly return select shift shopt source suspend then time times trap typeset ulimit umask unalias unset until wait while setopt unsetopt emulate chdir disable zmodload autoload noglob".split(" "),
);
// PowerShell has too many ways to change the session, so only these keep a result.
const POWERSHELL_KEEPS = new Set(
  "echo write-host write-output git node pnpm npm yarn bun npx bunx dotnet go cargo pip python uv".split(" "),
);
// Git commands that leave the files in the folder alone. After any other one the tests may run on other code.
const GIT_LEAVES_FILES = new Set(
  "add annotate blame branch cat-file check-attr check-ignore check-mailmap check-ref-format cherry commit commit-tree config count-objects describe diff diff-files diff-index diff-tree fetch for-each-ref fsck gc grep hash-object help log ls-files ls-remote ls-tree maintenance merge-base name-rev notes push range-diff reflog remote rev-list rev-parse shortlog show show-branch show-ref status symbolic-ref tag update-ref var verify-commit verify-pack verify-tag version whatchanged write-tree".split(" "),
);
const GIT_ONLY_LISTS = { stash: ["list", "show"], worktree: ["list"], submodule: ["status", "summary"], "sparse-checkout": ["list"] };
const GIT_VALUES = ["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--attr-source"];
const GIT_FLAGS = ["-p", "-P", "--paginate", "--no-pager", "--bare", "--no-replace-objects", "--no-lazy-fetch", "--no-optional-locks", "--no-advice", "--literal-pathspecs", "--glob-pathspecs", "--noglob-pathspecs", "--icase-pathspecs"];
// Other commands that can change files. PowerShell has its own, and short names for them.
const CHANGES_FILES = new Set("mv cp rm unlink shred ln install rsync patch tee sponge truncate dd touch chmod rename ed ex unzip dos2unix unix2dos wget hg svn jj eval trap".split(" "));
const POWERSHELL_CHANGES_FILES = new Set(
  "move-item move mi copy-item copy cpi remove-item del erase rd ri rmdir rename-item ren rni new-item ni set-item si set-content sc add-content ac clear-content clc out-file tee-object expand-archive invoke-expression iex start-process saps start invoke-webrequest iwr".split(" "),
);
// These change files only with certain options.
const MAY_CHANGE_FILES = {
  sed: /^(-[nErsuz]*i|--in-place)/,
  perl: /^-\w*[ie]/,
  ruby: /^-\w*[ie]/,
  awk: /^inplace$/,
  gawk: /^inplace$/,
  find: /^-(delete|exec|execdir|ok|okdir|fprint.*|fls)$/,
  tar: /^(-?[a-zA-Z]*x|--extract|--get)/,
  curl: /^(-\w*[oO]|--output|--remote-name)/,
  gh: /^checkout$/,
  node: /^(-e|-p|-pe|--eval|--print)(=|$)/,
  bun: /^(-e|-p|--eval|--print)(=|$)/,
  deno: /^eval$/,
  python: /^-c/,
  python3: /^-c/,
  py: /^-c/,
  php: /^-r/,
  sh: /^-\w*c/,
  bash: /^-\w*c/,
  zsh: /^-\w*c/,
  dash: /^-\w*c/,
  pwsh: /^-(c|e)/i,
  powershell: /^-(c|e)/i,
  cmd: /^\/+[ck]/i,
};
const RUNS_ANOTHER = new Set(["sudo", "doas", "env", "nohup", "nice", "xargs", "command", "stdbuf", "winpty", "exec", "setsid", "builtin", "coproc"]);
const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=/;
const DURATION = /^\d+(\.\d+)?[smhd]?$/;

/**
 * Each check also has `places`: every folder it is known to work in, or null for one that can't be worked out. `named`
 * are other files and folders that the project's own check mentions. `swapped` says that it may have run on other files
 * than there are before and after it: then a pass proves nothing, but a failure still counts. None of these is meant to
 * leave the computer.
 */
export function parseChecks(command, { shell = "bash", cwd, root, listed = [], exists } = {}) {
  const powershell = shell === "powershell";
  const isPowershellCd = (words) => POWERSHELL_CD.has(words[0].value.toLowerCase());
  // Moving to a folder and turning on a virtualenv are what may come before a ";".
  const isSetup = (words) => isPowershellCd(words) || virtualenvScript(words.map((word) => word.value), true) !== null;
  const { segments, piped, hidden } = split(command, powershell, isSetup);
  const folders = folderRules(root ?? cwd ?? "/unknown-repo", cwd);
  const own = new Set(listed.map((entry) => entry.trim()));
  const changes = []; // earlier commands that may change how a check runs, or whether it does
  const found = [];
  let folder = folders.start;
  let masked = hidden;
  let lost = false; // a folder is missing, so later checks may not have run where they say
  const missing = (path) => path !== null && Boolean(exists) && !exists(path);
  // A missing folder outside the repo is followed all the same, so that the checks run there are dropped.
  const missingInRepo = (path) => missing(path) && folders.inRepo(path) !== null;

  // Where the commands run, and what they mention there.
  const visited = [];
  const mentioned = [];
  let touched = false; // an earlier command may have changed files
  // For the project's own chain only git counts: which other files it needs is the project's choice.
  let moves = 0; // git commands that may have put other code in the folder
  let ranMoved = false; // something else ran after one
  let movedAgain = false; // and another one came after that

  const add = (check, at, unsure = false, places = [at], named = []) => {
    const subdir = at === null ? "" : folders.inRepo(at);
    if (subdir === null) return; // it ran outside this repo
    const exact = [...changes, check.exact].join(" && ");
    const full = check.full && changes.length === 0;
    const whole = check.whole && changes.length === 0;
    const doubtful = unsure || at === null || lost || changes.length > 0;
    // Narrowed from outside, so the project's own check didn't run.
    const listed = changes.length ? null : check.listed;
    // Listing a command doesn't change whether it was trimmed, which its id depends on.
    const { said = check.shown, ...rest } = check;
    found.push({ ...rest, subdir, exact, trimmed: said !== exact, full, whole, listed, doubtful, touched, swapped: false, places, named });
  };
  /**
   * Notes whether a command may change files. A change on one side of a check shows in the content before and after the
   * command. One on each side may not: the second can undo the first. `earlier` are the checks before this command.
   */
  const noteChange = (words, writes, earlier = found) => {
    const change = fileChange(words, powershell);
    if (!change && !writes) return;
    for (const check of earlier) check.swapped ||= check.touched;
    touched = true;
    if (change !== "git") return;
    movedAgain ||= ranMoved;
    moves++;
  };
  const addListed = (text, unsure, places, words = [], at = folder) => {
    const check = { kind: "listed", core: text, shown: text, exact: text, full: true, whole: true, listed: text };
    add(check, at, unsure, places, existing(at, words.map((word) => word.value)));
  };
  /** What those words name on the disk. A path that starts with two slashes may be on another computer. */
  const existing = (from, words) =>
    [...new Set(words.flatMap((word) => [word, ...word.split(/=|::/)]))]
      .filter((word) => word && !/^[/\\]{2}/.test(word))
      .map((word) => folders.join(from, word))
      .filter((path) => path !== null && exists?.(path));

  const followCd = ({ words, safe }, timed) => {
    // "timeout cd" looks for a program called cd, so the shell doesn't move.
    const next = safe && !timed ? folders.cd(folder, words) : null;
    // PowerShell carries on after a failed cd, in the folder it was in.
    if (powershell ? missing(next) : missingInRepo(next)) lost = true;
    else folder = next;
    return true;
  };

  const addRecognised = (run, words, env, preserved, listedAs = null) => {
    let at = run.folder === undefined ? folder : folders.join(folder, run.folder);
    // Don't report a folder that isn't there.
    if (run.folder !== undefined && missingInRepo(at)) {
      lost = true;
      at = folder;
    }
    const args = judgeArgs(run);
    // Words are looked up from the folder the check runs in.
    const isFile = (word) => at !== null && Boolean(exists?.(folders.join(at, word)));
    const whole = isWhole(run, args, env);
    const said = shownCommand(run.said, args, run.tool, isFile);
    const check = {
      kind: run.kind,
      core: run.core,
      shown: listedAs ?? said,
      said,
      exact: words.map((word) => word.raw).join(" "),
      // A script with a suffix, such as "test:e2e", is only part of the work even when it runs whole.
      full: whole && !run.suffix,
      whole,
      listed: listedAs,
    };
    add(check, at, preserved, placesOf(run, at), listedAs === null ? [] : existing(at, words.map((word) => word.value)));
  };

  /** Where a check works: its folder, and the packages it picks by their folder. */
  const placesOf = (run, at) => [at, ...existing(at, run.picks.flatMap((pick) => pick.split(/[{}[\]!^,]|\.\.\./)))];

  const recogniseWords = (words) => {
    let first = 0;
    while (first < words.length && ASSIGNMENT.test(words[first].raw)) first++;
    return { run: recognise(words.slice(first).map((word) => word.value)), env: words.slice(0, first) };
  };

  // A listed command that is a check anyway stays that check, so that its failures outlive the list.
  const addOwn = (text, words, preserved, unsure) => {
    const { run, env } = recogniseWords(words);
    if (!run) {
      const earlier = [...found];
      addListed(text, unsure, undefined, words);
      return noteChange(words, false, earlier);
    }
    if (run.folder === undefined) return addRecognised(run, words, env, preserved, text);
    // "pnpm -C web test" runs in another folder, but the project's check is the command as written, from this one.
    addListed(text, unsure, [folder, ...placesOf(run, folders.join(folder, run.folder))], words);
    addRecognised(run, words, env, preserved);
  };

  const all = command.trim();
  const chain = segments.length > 1;

  /** Gives true for a command that only moves to another folder. */
  const readSegment = (segment) => {
    // What "&" runs could be anything.
    if (segment.called && virtualenvScript(segment.map((word) => word.value), powershell) === null) masked = true;
    // "time" and "timeout" pass the exit code on. PowerShell's timeout only waits.
    const { words, timed, preserved } = powershell ? { words: segment } : unwrap(segment);
    if (!words.length) return;
    // A single command may be listed with its redirects, which its words leave out.
    const whole = !chain && own.has(all) ? all : command.slice(segment[0].start, segment.at(-1).end);
    if (own.has(whole)) return addOwn(whole, words, preserved);
    if (words[0].value === "!") {
      masked = true;
      words.shift();
      if (!words.length) return;
    }
    const text = command.slice(words[0].start, words.at(-1).end);
    if (own.has(text)) return addOwn(text, words, preserved, preserved);

    const cd = powershell ? (isPowershellCd(words) ? { words, safe: true } : null) : bashCd(words);
    if (cd) return followCd(cd, timed);

    // PowerShell carries on after a script that isn't there, so the check would run outside the virtualenv.
    const script = powershell ? virtualenvScript(words.map((word) => word.value), true) : null;
    if (script !== null && folder !== null && missing(folders.join(folder, script))) lost = true;

    const { run, env } = recogniseWords(words);
    if (run) return addRecognised(run, words, env, preserved);
    noteChange(words, segment.writes);
    if (!keepsResult(words, powershell)) changes.push(text);
  };

  // A listed chain is written from the repo root. From anywhere else it couldn't be run again as listed.
  const isRoot = (path) => path !== null && folders.inRepo(path) === "";
  /** The listed chain that this command is, also with a cd to the repo root before it or 2>&1 after it. */
  const findChain = () => {
    if (!chain) return null;
    if (own.has(all)) return isRoot(folders.start) ? all : null;
    const typed = hidden || piped ? null : plainChain(command, segments);
    if (!typed) return null;
    const [[cd, ...targets], ...rest] = typed.words;
    const target = cd === "cd" && targets.length === 1 ? folders.cd(folders.start, segments[0]) : null;
    const parts = isRoot(target) && !missing(target) ? rest : isRoot(folders.start) ? typed.words : null;
    if (!parts) return null;
    const isSame = (text) => {
      const parsed = split(text, powershell, isSetup);
      const entry = parsed.segments.length > 1 && !parsed.hidden && !parsed.piped ? plainChain(text, parsed.segments) : null;
      return entry && JSON.stringify(entry.words) === JSON.stringify(parts) && (entry.redirect === "" || entry.redirect === typed.redirect);
    };
    return [...own].find(isSame) ?? null;
  };
  const listedChain = findChain();
  const isListed = listedChain !== null || (!chain && own.has(all));
  if (listedChain !== null) addListed(listedChain, false, undefined, [], folders.top);
  // A listed chain also gives the checks inside it, so that its pass clears their failures.
  for (const segment of segments) {
    const from = folder;
    const before = moves;
    if (readSegment(segment) === true) continue;
    ranMoved ||= moves > 0 && moves === before;
    touched ||= Boolean(segment.writes); // also what a check writes, for those after it
    visited.push(from);
    if (listedChain !== null) mentioned.push(...existing(from, segment.map((word) => word.value)));
  }
  if (listedChain !== null) {
    const [own, ...inside] = found;
    own.places = [...visited, ...inside.flatMap((check) => check.places)];
    own.named = [...mentioned, ...inside.flatMap((check) => check.named)];
    own.swapped = movedAgain;
    // The project vouches for its chain, not for a check inside it that may have run on other files. A failure of that
    // one belongs to the chain, so that the chain's pass clears it.
    for (const check of inside) if (check.swapped) check.listed ??= listedChain;
  }

  return found.map(({ doubtful, touched, ...check }, index) => {
    // The project's own command is judged as a whole, not by what the commands inside it hide.
    const hides = isListed && index === 0 ? hidden : masked;
    const why = hides || doubtful ? "hidden" : piped ? "piped" : null;
    return { ...check, certain: why === null && !check.swapped, why };
  });
}

/**
 * The words of each command in a chain, as typed, and the 2>&1 after the last one, if any. Null if there is anything
 * else, such as a redirect into a file, or if "&&" isn't all that joins them.
 */
function plainChain(text, segments) {
  const words = segments.flat();
  const starts = new Set(segments.map(([first]) => first));
  const isPlain = words.every((word, i) => text.slice(words[i - 1]?.end ?? 0, word.start).trim() === (i > 0 && starts.has(word) ? "&&" : ""));
  const redirect = text.slice(words.at(-1).end).trim();
  if (!isPlain || !["", "2>&1"].includes(redirect)) return null;
  return { words: segments.map((segment) => segment.map((word) => word.raw)), redirect };
}

/** A check's arguments, each marked if it leaves what is checked unchanged. */
function judgeArgs(run) {
  return run.args.map(({ value, runner }) => ({
    value,
    harmless: (runner ? RUNNER_OPTIONS[run.runner] : TOOL_OPTIONS[run.tool]).includes(value),
  }));
}

/** Whether nothing added to the script or tool changes what it covers. `env` are the settings written before it. */
function isWhole(run, args, env) {
  return (
    env.every((word) => HARMLESS_ENV.has(word.value.match(ASSIGNMENT)[1])) &&
    args.every((arg) => arg.harmless) &&
    (run.tool !== "go" || args.some((arg) => arg.value === "./..."))
  );
}

/** The command without a leading "time" or "timeout 60". */
function unwrap(words) {
  let start = 0;
  while (start < words.length && ASSIGNMENT.test(words[start].raw)) start++;
  const value = (index) => words[index]?.value ?? "";
  let end = start;
  let timed = false;
  let preserved = false; // a timeout that can report success for a check it stopped
  for (;;) {
    if (value(end) === "time") {
      end++;
      while (/^-[pv]$/.test(value(end))) end++;
    } else if (value(end) === "timeout") {
      let next = end + 1;
      for (;;) {
        if (/^(-k|-s|--kill-after|--signal)$/.test(value(next))) next += 2;
        else if (/^(-[ks].+|--(kill-after|signal)=.+|--preserve-status|--foreground|--verbose|-v)$/.test(value(next))) next++;
        else break;
      }
      if (!DURATION.test(value(next))) break;
      preserved ||= words.slice(end, next).some((word) => word.value === "--preserve-status");
      timed = true;
      end = next + 1;
    } else break;
  }
  return { words: end === start ? words : [...words.slice(0, start), ...words.slice(end)], timed, preserved };
}

/** A cd, also behind "command", "builtin" or a setting. `safe` is false if a setting may send it elsewhere. */
function bashCd(words) {
  let i = 0;
  let safe = true;
  for (; i < words.length && ASSIGNMENT.test(words[i].raw); i++) safe &&= HARMLESS_ENV.has(words[i].value.match(ASSIGNMENT)[1]);
  while (["command", "builtin"].includes(words[i]?.value)) i++;
  return CD.has(words[i]?.value) ? { words: words.slice(i), safe } : null;
}

/** The script that turns on a Python virtualenv, the usual way to reach pytest, or null if this isn't that. */
function virtualenvScript(values, powershell) {
  if (powershell) {
    const [script, ...rest] = values[0] === "." ? values.slice(1) : values;
    return !rest.length && /(^|[/\\])(Scripts|bin)[/\\]Activate\.ps1$/i.test(script ?? "") ? script : null;
  }
  const [how, script, ...rest] = values;
  return !rest.length && ["source", "."].includes(how) && /\/(bin|Scripts)\/activate$/.test(script ?? "") ? script : null;
}

/** Says "git" for a git command that may put other code in the folder, "some" for others that may change files, or null. */
function fileChange(words, powershell) {
  const [first = "", ...args] = words.slice(Math.max(0, words.findIndex((word) => !ASSIGNMENT.test(word.raw)))).map((word) => word.value);
  const name = programName(first);
  if (name === "git") return gitChange(args);
  // A name from a variable could be anything.
  if (first.startsWith("$") || CHANGES_FILES.has(name) || (powershell && POWERSHELL_CHANGES_FILES.has(name))) return "some";
  if (Object.hasOwn(MAY_CHANGE_FILES, name)) return args.some((arg) => MAY_CHANGE_FILES[name].test(arg)) ? "some" : null;
  if (!RUNS_ANOTHER.has(name)) return null;
  const others = args.map(programName);
  const change = others.includes("git") ? gitChange(args.slice(others.indexOf("git") + 1)) : null;
  if (change) return change;
  return others.some((other) => CHANGES_FILES.has(other) || Object.hasOwn(MAY_CHANGE_FILES, other)) ? "some" : null;
}

const programName = (word) => word.split(/[/\\]/).at(-1).toLowerCase().replace(/\.(exe|cmd|bat)$/, "");

function gitChange(args) {
  let i = 0;
  for (; args[i]?.startsWith("-"); i++) {
    const [option] = args[i].split("=");
    if (["--version", "-v", "--help", "-h"].includes(option)) return null;
    if (GIT_VALUES.includes(option)) i += args[i] === option ? 1 : 0;
    else if (!GIT_FLAGS.includes(option) && option !== "--exec-path") return "git";
  }
  if (args[i] === undefined) return null;
  const [name, ...rest] = args.slice(i);
  if (GIT_ONLY_LISTS[name]?.includes(rest[0])) return null;
  if (!GIT_LEAVES_FILES.has(name)) return "git";
  return rest.some((arg) => arg.startsWith("--output")) ? "some" : null;
}

/** Whether a command that isn't a check leaves the checks after it as they look. */
function keepsResult(words, powershell) {
  const harmlessSetting = (arg) => HARMLESS_ENV.has(arg.match(ASSIGNMENT)?.[1] ?? arg);
  const values = words.map((word) => word.value);
  if (virtualenvScript(values, powershell) !== null) return true;
  if (powershell) return POWERSHELL_KEEPS.has(values[0].toLowerCase());
  const first = words.findIndex((word) => !ASSIGNMENT.test(word.raw));
  if (first < 0) return values.every(harmlessSetting);
  const [name, ...args] = values.slice(first);
  // A name from a variable, a pattern or an undecoded escape could be anything.
  if (name !== "[" && name !== "[[" && (words[first].pattern || /[$*?{[]/.test(name))) return false;
  if (name === "command") return args[0] === "-v";
  // ": ${NAME:=value}" sets a variable.
  if (name === ":") return !args.length;
  if (name === "export") return args.every(harmlessSetting);
  if (name === "set") return args.every((arg, i) => /^-[eux]+$|^-[eux]*o$/.test(arg) || (arg === "pipefail" && /o$/.test(args[i - 1])));
  // "printf -v" sets a variable.
  if (name === "printf") return !words.slice(first + 1).some((word) => word.pattern || word.value.startsWith("-v"));
  return !BASH_BUILTINS.has(name);
}

/**
 * The check a simple command runs, or null. `core` is what to run it again, `said` is its name as far as this command
 * wrote it, and `args` are the words that aren't part of the name.
 */
function recognise(words) {
  const [name] = words;
  const reader = wordReader(words);

  if (Object.hasOwn(PACKAGE_MANAGERS, name)) return packageCheck(name, reader);
  if (name === "npx" || name === "bunx") return toolCheck([name], reader);
  if (name === "vitest" || Object.hasOwn(TOOLS, name)) {
    reader.rewind();
    return toolCheck([], reader);
  }
  if (Object.hasOwn(ALONE, name)) return reader.check(ALONE[name], [name], name);
  if (["python", "python3", "py"].includes(name)) return pytestThrough([name, "-m", "pytest"], words, reader);
  if (name === "uv") return pytestThrough(["uv", "run", "pytest"], words, reader);
  if (Object.hasOwn(SUBCOMMANDS, name)) return buildToolCheck(name, reader);
  return null;
}

/** Reads a command word by word, keeping the options it passes and any folder they name. */
function wordReader(words) {
  const runner = Object.hasOwn(RUNNER_OPTIONS, words[0]) ? words[0] : undefined;
  const args = [];
  const picks = []; // values of options that say which package, often by its folder
  let i = 1;
  let folder;

  return {
    peek: () => words[i],
    take: () => words[i++],
    rewind: () => (i = 0),
    skipTo: (index) => (i = index),
    /** Takes the options before a subcommand. `own` marks the package manager's. */
    options(values = [], folderOptions = [], own = false) {
      while (words[i]?.startsWith("-") || words[i]?.startsWith("+")) {
        const [option, attached] = words[i].split(/=(.*)/s);
        args.push({ value: words[i++], runner: own });
        let value = attached;
        if (values.includes(option) && attached === undefined && i < words.length) {
          value = words[i++];
          args.push({ value, runner: own });
        }
        if (folderOptions.includes(option)) folder = value ?? "";
        else if (values.includes(option) && value) picks.push(value);
      }
    },
    /** The check found. `folderAfter` and `valuesAfter` are options also read after the script or target. */
    check(kind, core, tool, { suffix = false, folderAfter = [], valuesAfter = [] } = {}) {
      const rest = words.slice(i);
      for (let j = 0; j < rest.length && rest[j] !== "--"; j++) {
        const [option, attached] = rest[j].split(/=(.*)/s);
        if (folderAfter.includes(option)) folder = attached ?? rest[j + 1] ?? "";
        else if (valuesAfter.includes(option)) picks.push(attached ?? rest[j + 1] ?? "");
      }
      let all = [...args, ...rest.map((value) => ({ value, runner: false }))];
      const every = ALL_PACKAGES[words[0]];
      if (every) {
        const end = all.findIndex((arg) => arg.value === "--");
        const isEvery = (arg, index) => (end < 0 || index < end) && arg.runner === every.beforeScript && every.options.includes(arg.value);
        if (all.some(isEvery)) {
          core = every.core(core);
          all = all.filter((arg, index) => !isEvery(arg, index));
        }
      }
      const said = core.join(" ");
      return { kind, core: said, said, tool, runner, suffix, folder, picks, args: all };
    },
  };
}

/** vitest, jest, tsc and eslint, alone or after "pnpm exec" and the like. */
function toolCheck(prefix, reader) {
  reader.options([], [], true);
  const tool = reader.take();
  if (tool === "vitest") {
    // Without a terminal vitest runs once, with or without "run". "watch" and the like stay as arguments.
    reader.options();
    if (reader.peek() === "run") reader.take();
    return reader.check("test", [...prefix, "vitest", "run"], tool);
  }
  return Object.hasOwn(TOOLS, tool) ? reader.check(TOOLS[tool], [...prefix, tool], tool) : null;
}

/** A package script, or a tool run through the package manager. */
function packageCheck(name, reader) {
  const { values, folder: folderOptions } = PACKAGE_MANAGERS[name];
  reader.options(values, folderOptions, true);
  if (["exec", "dlx", "x"].includes(reader.peek())) {
    const verb = reader.take();
    if (reader.peek() === "--") reader.take();
    return toolCheck([name, verb], reader);
  }
  const ran = reader.peek() === "run";
  if (ran) {
    reader.take();
    reader.options(values, folderOptions, true);
  } else if (name !== "npm" && (reader.peek() === "vitest" || Object.hasOwn(TOOLS, reader.peek()))) {
    // "bun exec" runs shell text, so bun's way to run a tool is "bun x".
    return toolCheck([name, name === "bun" ? "x" : "exec"], reader);
  }
  const script = reader.take()?.match(SCRIPT);
  if (!script) return null;
  const [, written, suffix = ""] = script;
  // Only "pnpm t" and "npm t" mean test. Elsewhere "t" is a script of its own.
  if (written === "t" && (ran || suffix || (name !== "pnpm" && name !== "npm"))) return null;
  const base = written === "t" ? "test" : written;
  // The core is shown as what to run again, so it keeps "run" where leaving it out runs something else.
  const keepRun = (name === "bun" && ran) || (name === "npm" && base + suffix !== "test");
  const core = [name, ...(keepRun ? ["run"] : []), base + suffix];
  const after = name === "npm" ? { folderAfter: folderOptions, valuesAfter: values } : {};
  return reader.check(SCRIPT_KINDS[base], core, "script", { suffix: Boolean(suffix), ...after });
}

/** "python -m pytest" and "uv run pytest". */
function pytestThrough(core, words, reader) {
  if (words[1] !== core[1] || words[2] !== core[2]) return null;
  reader.skipTo(3);
  return reader.check("test", core, "pytest");
}

/** go, cargo, dotnet, mvn, gradle, make and ruff, each with a subcommand. */
function buildToolCheck(name, reader) {
  const tool = name.includes("gradle") ? "gradle" : name;
  const folderOptions = name === "make" ? ["-C", "--directory"] : name === "go" ? ["-C"] : [];
  const values = name === "mvn" ? ["-pl", "--projects", "-f"] : folderOptions;
  reader.options(values, folderOptions);
  // Cleaning first doesn't change what is checked.
  if (reader.peek() === "clean" && ["mvn", "gradle", "make"].includes(tool)) {
    reader.take();
    reader.options(values, folderOptions);
  }
  const sub = reader.take();
  if (!Object.hasOwn(SUBCOMMANDS[name], sub)) return null;
  const check = reader.check(SUBCOMMANDS[name][sub], [name, sub], tool, { folderAfter: folderOptions, valuesAfter: values });
  // Without ./... go checks one package, so only the full form is the same check.
  return name === "go" ? { ...check, core: `${check.said} ./...` } : check;
}

/** What may be sent: the check's name, option names and project files. Never a value. */
function shownCommand(core, args, tool, exists) {
  const shown = [core];
  let afterOption = false;
  let mayTakeValue = false;
  for (const { value, harmless } of args) {
    const option = value.startsWith("-");
    if (harmless) shown.push(value);
    else if (option && !mayTakeValue) {
      const name = optionName(value, tool);
      if (name) shown.push(name);
    } else if (!option && !afterOption && isProjectPath(value) && exists(value)) shown.push(value);
    afterOption = option;
    mayTakeValue = option && !harmless && !value.includes("=");
  }
  return shown.join(" ");
}

function optionName(arg, tool) {
  const name = arg.split("=")[0];
  if (name.startsWith("--")) return /^--([A-Za-z][A-Za-z0-9-]{0,39})?$/.test(name) ? name : null;
  if (tool === "go" && /^-[a-z]+$/.test(name)) return name;
  // Anything after the first letter may be a value, as in -ksecret.
  return /^-[A-Za-z]/.test(name) ? name.slice(0, 2) : null;
}

// Paths outside the project can give away a user name.
function isProjectPath(word) {
  return /^[\p{L}\p{N}_.[\]][\p{L}\p{N}_.\-/\\[\]]*$/u.test(word) && !word.split(/[/\\]/).includes("..");
}

/** Works out folders. Git Bash writes D:\code as /d/code, and Windows ignores letter case. */
function folderRules(root, cwd) {
  const windows = /^[a-z]:/i.test(root);
  const clean = (path) => {
    let slashed = path.replaceAll("\\", "/");
    if (windows) slashed = slashed.replace(/^\/([a-z])(?=\/|$)/i, "$1:");
    return slashed;
  };
  const join = (from, to) => {
    // A folder named by a variable or a pattern can't be known here.
    if (!to || to === "-" || to.startsWith("~") || /[$`*?]/.test(to)) return null;
    const path = clean(to);
    const absolute = path.startsWith("/") || /^[a-z]:/i.test(path);
    if (!absolute && from === null) return null;
    return posix.normalize(absolute ? path : `${from}/${path}`).replace(/(?<=.)\/$/, "");
  };
  const top = join(null, clean(root));
  const fold = (path) => (windows ? path.toLowerCase() : path);
  return {
    top,
    start: cwd ? join(top, cwd) : top,
    join,
    cd(from, [name, ...args]) {
      const targets = args.filter((arg) => !["--", "-p", "-l", "-path", "-literalpath"].includes(arg.value.toLowerCase()));
      // An unquoted [ or { makes a pattern. Quoted, they are part of a real name.
      return /^pop/i.test(name.value) || targets.length !== 1 || targets[0].pattern ? null : join(from, targets[0].value);
    },
    inRepo(folder) {
      if (fold(folder) === fold(top)) return "";
      const inside = `${top.replace(/\/$/, "")}/`;
      return fold(folder).startsWith(fold(inside)) ? folder.slice(inside.length) : null;
    },
  };
}
