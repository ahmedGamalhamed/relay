// Reads a shell command and says which checks it runs, where, and whether its result can be trusted.
// When in doubt a run is narrowed (full: false) or not certain: a wrong "Verified" is worse than none.
import { posix } from "node:path";

// Arguments that don't change which tests run.
const HARMLESS = new Set(["--run", "-r", "--recursive", "--silent", "-s", "--quiet", "-q", "--verbose", "--coverage", "--ci", "--no-color"]);
// To most other tools -v means "print the version", which runs nothing.
const VERBOSE_V = new Set(["pytest", "mypy", "ruff", "go", "cargo"]);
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

const CD = new Set(["cd", "pushd", "popd"]);
const POWERSHELL_CD = new Set([...CD, "set-location", "sl", "chdir", "push-location", "pop-location"]);
// Commands that change what later commands in the same shell see.
const CHANGES_SHELL = new Set(["export", "unset", "source", ".", "eval", "alias", "declare", "typeset", "function", "set-item", "set-variable", "set-alias", "si", "sv"]);
// Commands that can turn a failure into a success.
const HIDES = new Set(["exit", "return", "logout", "trap", "coproc"]);
const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=/;
const DURATION = /^\d+(\.\d+)?[smhd]?$/;

export function parseChecks(command, { shell = "bash", cwd, root, listed = [], exists } = {}) {
  const powershell = shell === "powershell";
  const isCd = (words) => (powershell ? POWERSHELL_CD.has(words[0].value.toLowerCase()) : CD.has(words[0].value));
  const { segments, piped, hidden } = split(command, powershell, isCd);
  const folders = folderRules(root ?? cwd ?? "/unknown-repo", cwd);
  const own = new Set(listed.map((entry) => entry.trim()));
  const changes = []; // earlier commands that may change how a check runs
  const found = [];
  let folder = folders.start;
  let masked = hidden;
  let lost = false; // a cd failed, so later checks ran somewhere else than they say

  const add = (check, at) => {
    const subdir = at === null ? "" : folders.inRepo(at);
    if (subdir === null) return; // it ran outside this repo
    const exact = [...changes, check.exact].join(" && ");
    const full = check.full && changes.length === 0;
    found.push({ ...check, subdir, exact, trimmed: check.shown !== exact, full, unknownFolder: at === null || lost });
  };
  const addListed = (text) => add({ kind: "listed", core: text, shown: text, exact: text, full: true, listed: text }, folder);

  if (own.has(command.trim())) {
    addListed(command.trim());
  } else {
    for (const segment of segments) {
      // "time" and "timeout" pass the exit code on. PowerShell's timeout only waits.
      const words = powershell ? segment : unwrap(segment);
      if (!words.length) continue;
      const whole = command.slice(segment[0].start, segment.at(-1).end);
      if (own.has(whole)) {
        addListed(whole);
        continue;
      }
      if (words[0].value === "!" || HIDES.has(words[0].value)) masked = true;
      if (words[0].value === "!") words.shift();
      if (!words.length) continue;
      const text = command.slice(words[0].start, words.at(-1).end);
      if (own.has(text)) {
        addListed(text);
        continue;
      }
      if (isCd(words)) {
        const next = folders.cd(folder, words);
        // PowerShell carries on after a failed cd, in the folder it was in.
        if (powershell && next !== null && exists && !exists(next)) lost = true;
        else folder = next;
        continue;
      }
      if (changesShell(words)) {
        changes.push(text);
        continue;
      }
      let first = 0;
      while (first < words.length && ASSIGNMENT.test(words[first].raw)) first++;
      const run = recognise(words.slice(first).map((word) => word.value));
      if (!run) continue;

      const harmless = (arg) =>
        HARMLESS.has(arg) ||
        (arg === "-v" && VERBOSE_V.has(run.tool)) ||
        (arg === "./..." && run.tool === "go") ||
        ((arg === "--workspace" || arg === "--all") && run.tool === "cargo");
      const full =
        !run.suffix &&
        words.slice(0, first).every((word) => HARMLESS_ENV.has(word.value.match(ASSIGNMENT)[1])) &&
        run.args.every(harmless) &&
        (run.tool !== "go" || run.args.includes("./..."));
      const at = run.folder === undefined ? folder : folders.join(folder, run.folder);
      // Words are looked up from the folder the check runs in.
      const isFile = (word) => at !== null && Boolean(exists?.(folders.join(at, word)));
      add(
        {
          kind: run.kind,
          core: run.core,
          shown: shownCommand(run, harmless, isFile),
          exact: words.map((word) => word.raw).join(" "),
          full,
          listed: null,
        },
        at,
      );
    }
  }

  return found.map(({ unknownFolder, ...check }) => {
    const why = masked || unknownFolder ? "hidden" : piped ? "piped" : null;
    return { ...check, certain: why === null, why };
  });
}

/** Splits a command into simple commands, and notes anything that can hide a result. */
function split(command, powershell, isCd) {
  const segments = [];
  const heredocs = [];
  let words = [];
  let word = null;
  let redirect = null; // the next word is a redirect's target, not an argument
  let newline = false;
  let piped = false;
  let hidden = false;
  let i = 0;

  const begin = () => {
    if (newline && words.length) {
      segments.push(words);
      words = [];
      hidden = true;
    }
    newline = false;
    word ??= { value: "", start: i };
  };
  const endWord = () => {
    if (!word) return;
    word.end = i;
    word.raw = command.slice(word.start, i);
    if (redirect === "<<") heredocs.push(word.value);
    if (redirect) redirect = null;
    else words.push(word);
    word = null;
  };
  const endSegment = () => {
    if (words.length) segments.push(words);
    words = [];
    newline = false;
  };
  // Takes everything up to the closing character into the current word.
  const through = (close, open) => {
    let depth = 1;
    const from = i;
    for (i += open.length; i < command.length; i++) {
      if (command.startsWith(close, i) && --depth === 0) break;
      if (open === "$(" && command[i] === "(") depth++;
    }
    if (i >= command.length) hidden = true;
    i += close.length;
    word.value += command.slice(from, i);
  };
  const substitution = () => {
    hidden = true;
    if (command[i] === "$") through(")", "$(");
    else if (!powershell) through("`", "`");
    else {
      word.value += command.slice(i, i + 2);
      i += 2;
    }
  };
  const quoted = (quote) => {
    for (i++; i < command.length; ) {
      const char = command[i];
      if (char === quote) {
        if (powershell && command[i + 1] === quote) {
          word.value += quote;
          i += 2;
          continue;
        }
        i++;
        return;
      }
      if (quote === '"' && (char === "`" || command.startsWith("$(", i))) substitution();
      else if (quote === '"' && !powershell && char === "\\" && '$`"\\\n'.includes(command[i + 1])) {
        word.value += command[i + 1];
        i += 2;
      } else {
        word.value += char;
        i++;
      }
    }
    hidden = true; // the quote never closed
  };

  while (i < command.length) {
    const char = command[i];
    const two = command.slice(i, i + 2);
    if (char === " " || char === "\t" || char === "\r") {
      endWord();
      i++;
    } else if (char === "\n") {
      endWord();
      i++;
      // A heredoc's lines are text, not commands.
      for (const end of heredocs.splice(0)) {
        while (i < command.length) {
          const next = command.indexOf("\n", i);
          const line = command.slice(i, next < 0 ? command.length : next);
          i = next < 0 ? command.length : next + 1;
          if (line.trim() === end) break;
        }
      }
      newline = true;
    } else if (char === "#" && !word) {
      while (i < command.length && command[i] !== "\n") i++;
    } else if (!powershell && char === "\\") {
      const skip = command.startsWith("\\\r\n", i) ? 3 : 2;
      if (command[i + 1] !== "\n" && skip === 2) {
        begin();
        word.value += command[i + 1] ?? "";
      }
      i += skip;
    } else if (powershell && (two === "@'" || two === '@"')) {
      begin();
      hidden = true;
      through(`\n${two[1]}@`, two);
    } else if (char === "'" || char === '"') {
      begin();
      quoted(char);
    } else if (char === "`" || two === "$(") {
      begin();
      substitution();
    } else if (char === ">" || char === "<" || two === "&>") {
      // The 2 in 2>&1, or PowerShell's *>&1.
      if (word && (powershell ? /^(\d+|\*)$/ : /^\d+$/).test(command.slice(word.start, i))) word = null;
      endWord();
      const operator = command.slice(i).match(/^(<<<|<<-?|<>|<&|<|&>>|&>|>>|>&|>\||>)/)[0];
      i += operator.length;
      redirect = operator === "<<" || operator === "<<-" ? "<<" : ">";
      if (redirect === "<<") hidden = true;
    } else if ("&|;()".includes(char)) {
      endWord();
      const operator = ["&&", "||", "|&"].includes(two) ? two : char;
      i += operator.length;
      endSegment();
      if (operator === "|" || operator === "|&") piped = true;
      else if (operator === ";") {
        // Windows PowerShell 5.1 has no &&, so "cd web; pnpm test" is how it is written there.
        if (!powershell || !segments.every(isCd)) hidden = true;
      } else if (operator !== "&&") hidden = true;
    } else {
      begin();
      word.value += char;
      i++;
    }
  }
  endWord();
  endSegment();
  return { segments, piped, hidden };
}

/** The command without a leading "time" or "timeout 60". */
function unwrap(words) {
  let start = 0;
  while (start < words.length && ASSIGNMENT.test(words[start].raw)) start++;
  const value = (index) => words[index]?.value ?? "";
  let end = start;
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
      end = next + 1;
    } else break;
  }
  return end === start ? words : [...words.slice(0, start), ...words.slice(end)];
}

function changesShell(words) {
  const [name, ...args] = words.map((word) => word.value);
  const harmless = (arg) => HARMLESS_ENV.has(arg.match(ASSIGNMENT)?.[1]);
  if (words.every((word) => ASSIGNMENT.test(word.raw))) return !words.every((word) => harmless(word.value));
  if (name.startsWith("$")) return true; // PowerShell: $env:ONLY = "a"
  if (!CHANGES_SHELL.has(name.toLowerCase())) return false;
  if (name === "export") return !args.every(harmless);
  // Turning on a Python environment is how pytest is usually run.
  if (name === "source" || name === ".") return !/(^|[/\\])activate$/.test(args[0] ?? "");
  return true;
}

/** The check a simple command runs, or null. `args` are the words that aren't part of its name. */
function recognise(words) {
  const [name] = words;
  const args = [];
  let i = 1;
  let folder;

  // Options that come before the subcommand.
  const options = (values = [], folderOptions = []) => {
    while (words[i]?.startsWith("-") || words[i]?.startsWith("+")) {
      const [option, attached] = words[i].split(/=(.*)/s);
      args.push(words[i++]);
      let value = attached;
      if (values.includes(option) && attached === undefined && i < words.length) {
        value = words[i++];
        args.push(value);
      }
      if (folderOptions.includes(option)) folder = value ?? "";
    }
  };
  const check = (kind, core, tool, suffix = false) => ({ kind, core: core.join(" "), tool, suffix, folder, args: [...args, ...words.slice(i)] });

  // vitest, jest, tsc and eslint, alone or after "pnpm exec" and the like.
  const runTool = (prefix) => {
    options();
    const tool = words[i++];
    if (tool === "vitest") {
      // Without a terminal vitest runs once, with or without "run". "watch" and the like stay as arguments.
      options();
      if (words[i] === "run") i++;
      return check("test", [...prefix, "vitest", "run"], tool);
    }
    return Object.hasOwn(TOOLS, tool) ? check(TOOLS[tool], [...prefix, tool], tool) : null;
  };

  if (Object.hasOwn(PACKAGE_MANAGERS, name)) {
    const { values, folder: folderOptions } = PACKAGE_MANAGERS[name];
    options(values, folderOptions);
    if (["exec", "dlx", "x"].includes(words[i])) {
      const verb = words[i++];
      if (words[i] === "--") i++;
      return runTool([name, verb]);
    }
    if (words[i] === "run") {
      i++;
      options(values, folderOptions);
    } else if (name !== "npm" && (words[i] === "vitest" || Object.hasOwn(TOOLS, words[i]))) {
      return runTool([name, "exec"]);
    }
    const script = words[i++]?.match(SCRIPT);
    if (!script) return null;
    const base = script[1] === "t" ? "test" : script[1];
    return check(SCRIPT_KINDS[base], [name, base + (script[2] ?? "")], name, Boolean(script[2]));
  }
  if (name === "npx" || name === "bunx") return runTool([name]);
  if (name === "vitest" || Object.hasOwn(TOOLS, name)) {
    i = 0;
    return runTool([]);
  }
  if (Object.hasOwn(ALONE, name)) return check(ALONE[name], [name], name);
  if (["python", "python3", "py"].includes(name)) {
    if (words[1] !== "-m" || words[2] !== "pytest") return null;
    i = 3;
    return check("test", [name, "-m", "pytest"], "pytest");
  }
  if (name === "uv") {
    if (words[1] !== "run" || words[2] !== "pytest") return null;
    i = 3;
    return check("test", ["uv", "run", "pytest"], "pytest");
  }
  if (Object.hasOwn(SUBCOMMANDS, name)) {
    const folderOptions = name === "go" || name === "make" ? ["-C"] : [];
    options(name === "mvn" ? ["-pl", "--projects", "-f"] : folderOptions, folderOptions);
    const sub = words[i++];
    return Object.hasOwn(SUBCOMMANDS[name], sub) ? check(SUBCOMMANDS[name][sub], [name, sub], name) : null;
  }
  return null;
}

/** What may be sent: the check's name, option names and project files. Never a value. */
function shownCommand({ core, args, tool }, harmless, exists) {
  const shown = [core];
  let afterOption = false;
  let mayTakeValue = false;
  for (const arg of args) {
    const option = arg.startsWith("-");
    if (harmless(arg)) shown.push(arg);
    else if (option && !mayTakeValue) {
      const name = optionName(arg, tool);
      if (name) shown.push(name);
    } else if (!option && !afterOption && isProjectPath(arg) && exists(arg)) shown.push(arg);
    afterOption = option;
    mayTakeValue = option && !harmless(arg) && !arg.includes("=");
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
    start: cwd ? join(top, cwd) : top,
    join,
    cd(from, [name, ...args]) {
      const targets = args.map((arg) => arg.value).filter((arg) => !["--", "-p", "-l", "-path", "-literalpath"].includes(arg.toLowerCase()));
      return /^pop/i.test(name.value) || targets.length !== 1 ? null : join(from, targets[0]);
    },
    inRepo(folder) {
      if (fold(folder) === fold(top)) return "";
      const inside = `${top.replace(/\/$/, "")}/`;
      return fold(folder).startsWith(fold(inside)) ? folder.slice(inside.length) : null;
    },
  };
}
