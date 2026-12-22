// Reads a shell command and says which checks it runs, where, and whether its result can be trusted.
// When in doubt a run is narrowed (full: false) or not certain: a wrong "Verified" is worse than none.
import { posix } from "node:path";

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
// Bash builtins and keywords can change what a later command does or whether it runs. "echo", "printf", "pwd",
// "true", "test", "[", "set" and "export" are checked separately; every other command is a program of its own.
const BASH_BUILTINS = new Set(
  "! . : [[ ]] { } alias bg bind break builtin caller case command compgen complete compopt continue coproc declare dirs disown do done elif else enable esac eval exec exit false fc fg fi for function getopts hash help history if in jobs kill let local logout mapfile read readarray readonly return select shift shopt source suspend then time times trap type typeset ulimit umask unalias unset until wait while".split(" "),
);
// PowerShell has too many ways to change the session, so only these keep a result.
const POWERSHELL_KEEPS = new Set(["echo", "write-host", "write-output", "git", "node", "pnpm", "npm", "yarn", "bun"]);
const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=/;
const DURATION = /^\d+(\.\d+)?[smhd]?$/;

export function parseChecks(command, { shell = "bash", cwd, root, listed = [], exists } = {}) {
  const powershell = shell === "powershell";
  const isCd = (words) => (powershell ? POWERSHELL_CD.has(words[0].value.toLowerCase()) : CD.has(words[0].value));
  const { segments, piped, hidden } = split(command, powershell, isCd);
  const folders = folderRules(root ?? cwd ?? "/unknown-repo", cwd);
  const own = new Set(listed.map((entry) => entry.trim()));
  const changes = []; // earlier commands that may change how a check runs, or whether it does
  const found = [];
  let folder = folders.start;
  let masked = hidden;
  let lost = false; // a folder is missing, so later checks may not have run where they say
  const missing = (path) => path !== null && Boolean(exists) && !exists(path);

  const add = (check, at, unsure = false) => {
    const subdir = at === null ? "" : folders.inRepo(at);
    if (subdir === null) return; // it ran outside this repo
    const exact = [...changes, check.exact].join(" && ");
    const full = check.full && changes.length === 0;
    const doubtful = unsure || at === null || lost || changes.length > 0;
    found.push({ ...check, subdir, exact, trimmed: check.shown !== exact, full, doubtful });
  };
  const addListed = (text, unsure) => add({ kind: "listed", core: text, shown: text, exact: text, full: true, listed: text }, folder, unsure);

  if (own.has(command.trim())) {
    addListed(command.trim());
  } else {
    for (const segment of segments) {
      // "time" and "timeout" pass the exit code on. PowerShell's timeout only waits.
      const { words, timed, preserved } = powershell ? { words: segment } : unwrap(segment);
      if (!words.length) continue;
      const whole = command.slice(segment[0].start, segment.at(-1).end);
      if (own.has(whole)) {
        addListed(whole);
        continue;
      }
      if (words[0].value === "!") {
        masked = true;
        words.shift();
        if (!words.length) continue;
      }
      const text = command.slice(words[0].start, words.at(-1).end);
      if (own.has(text)) {
        addListed(text, preserved);
        continue;
      }
      const moved = powershell ? (isCd(words) ? { words, safe: true } : null) : bashCd(words);
      if (moved) {
        // "timeout cd" looks for a program called cd, so the shell doesn't move.
        const next = moved.safe && !timed ? folders.cd(folder, moved.words) : null;
        if (missing(next)) lost = true;
        else folder = next;
        continue;
      }
      let first = 0;
      while (first < words.length && ASSIGNMENT.test(words[first].raw)) first++;
      const run = recognise(words.slice(first).map((word) => word.value));
      if (!run) {
        if (!keepsResult(words, powershell)) changes.push(text);
        continue;
      }

      const args = run.args.map(({ value, runner }) => ({
        value,
        harmless: (runner ? RUNNER_OPTIONS[run.runner] : TOOL_OPTIONS[run.tool]).includes(value),
      }));
      const full =
        !run.suffix &&
        words.slice(0, first).every((word) => HARMLESS_ENV.has(word.value.match(ASSIGNMENT)[1])) &&
        args.every((arg) => arg.harmless) &&
        (run.tool !== "go" || args.some((arg) => arg.value === "./..."));
      let at = run.folder === undefined ? folder : folders.join(folder, run.folder);
      // Don't report a folder that isn't there.
      if (run.folder !== undefined && missing(at)) {
        lost = true;
        at = folder;
      }
      // Words are looked up from the folder the check runs in.
      const isFile = (word) => at !== null && Boolean(exists?.(folders.join(at, word)));
      add(
        {
          kind: run.kind,
          core: run.core,
          shown: shownCommand(run.core, args, run.tool, isFile),
          exact: words.map((word) => word.raw).join(" "),
          full,
          listed: null,
        },
        at,
        preserved,
      );
    }
  }

  return found.map(({ doubtful, ...check }) => {
    const why = masked || doubtful ? "hidden" : piped ? "piped" : null;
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
  // PowerShell reads curly quotes as quotes, which this doesn't follow.
  let hidden = powershell && /[\u2018-\u201E]/.test(command);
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
  // Bash's $'…', where a backslash also escapes the closing quote.
  const ansiQuoted = () => {
    for (i += 2; i < command.length; i++) {
      if (command[i] === "'") {
        i++;
        return;
      }
      if (command[i] === "\\") {
        i++;
        // Other escapes stand for characters that aren't worked out here.
        if (command[i] !== "'" && command[i] !== "\\") {
          word.value += "\\";
          word.pattern = true;
        }
      }
      word.value += command[i] ?? "";
    }
    hidden = true; // the quote never closed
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
    } else if (powershell && two === "<#") {
      if (word) hidden = true;
      endWord();
      const end = command.indexOf("#>", i + 2);
      if (end < 0) hidden = true;
      i = end < 0 ? command.length : end + 2;
    } else if (!powershell && two === "$'") {
      begin();
      ansiQuoted();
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
      if (char === "[" || char === "{") word.pattern = true;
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

/** Whether a command that isn't a check leaves the checks after it as they look. */
function keepsResult(words, powershell) {
  const harmlessSetting = (arg) => HARMLESS_ENV.has(arg.match(ASSIGNMENT)?.[1] ?? arg);
  const values = words.map((word) => word.value);
  if (powershell) return POWERSHELL_KEEPS.has(values[0].toLowerCase());
  const first = words.findIndex((word) => !ASSIGNMENT.test(word.raw));
  if (first < 0) return values.every(harmlessSetting);
  const [name, ...args] = values.slice(first);
  // A name from a variable or a pattern could be anything.
  if (name !== "[" && /[$*?{[]/.test(name)) return false;
  if (name === "export") return args.every(harmlessSetting);
  if (name === "set") return args.every((arg, i) => /^-[eux]+$|^-[eux]*o$/.test(arg) || (arg === "pipefail" && /o$/.test(args[i - 1])));
  if (name === "printf") return !args.some((arg) => arg.startsWith("-v"));
  return !BASH_BUILTINS.has(name);
}

/** The check a simple command runs, or null. `args` are the words that aren't part of its name. */
function recognise(words) {
  const [name] = words;
  const args = [];
  let i = 1;
  let folder;

  const runner = Object.hasOwn(RUNNER_OPTIONS, name) ? name : undefined;
  let after = []; // folder options that are also read after the script or target

  // Options that come before the subcommand. `own` marks the package manager's.
  const options = (values = [], folderOptions = [], own = false) => {
    while (words[i]?.startsWith("-") || words[i]?.startsWith("+")) {
      const [option, attached] = words[i].split(/=(.*)/s);
      args.push({ value: words[i++], runner: own });
      let value = attached;
      if (values.includes(option) && attached === undefined && i < words.length) {
        value = words[i++];
        args.push({ value, runner: own });
      }
      if (folderOptions.includes(option)) folder = value ?? "";
    }
  };
  const check = (kind, core, tool, suffix = false) => {
    const rest = words.slice(i);
    for (let j = 0; j < rest.length && rest[j] !== "--"; j++) {
      const [option, attached] = rest[j].split(/=(.*)/s);
      if (after.includes(option)) folder = attached ?? rest[j + 1] ?? "";
    }
    return { kind, core: core.join(" "), tool, runner, suffix, folder, args: [...args, ...rest.map((value) => ({ value, runner: false }))] };
  };

  // vitest, jest, tsc and eslint, alone or after "pnpm exec" and the like.
  const runTool = (prefix) => {
    options([], [], true);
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
    options(values, folderOptions, true);
    if (["exec", "dlx", "x"].includes(words[i])) {
      const verb = words[i++];
      if (words[i] === "--") i++;
      return runTool([name, verb]);
    }
    const ran = words[i] === "run";
    if (ran) {
      i++;
      options(values, folderOptions, true);
    } else if (name !== "npm" && (words[i] === "vitest" || Object.hasOwn(TOOLS, words[i]))) {
      // "bun exec" runs shell text, so bun's way to run a tool is "bun x".
      return runTool([name, name === "bun" ? "x" : "exec"]);
    }
    const script = words[i++]?.match(SCRIPT);
    if (!script) return null;
    const [, written, suffix = ""] = script;
    // Only "pnpm t" and "npm t" mean test. Elsewhere "t" is a script of its own.
    if (written === "t" && (ran || suffix || (name !== "pnpm" && name !== "npm"))) return null;
    const base = written === "t" ? "test" : written;
    // The core is shown as what to run again, so it keeps "run" where leaving it out runs something else.
    const keepRun = (name === "bun" && ran) || (name === "npm" && base + suffix !== "test");
    if (name === "npm") after = folderOptions;
    return check(SCRIPT_KINDS[base], [name, ...(keepRun ? ["run"] : []), base + suffix], "script", Boolean(suffix));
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
    const tool = name.includes("gradle") ? "gradle" : name;
    const folderOptions = name === "make" ? ["-C", "--directory"] : name === "go" ? ["-C"] : [];
    const values = name === "mvn" ? ["-pl", "--projects", "-f"] : folderOptions;
    options(values, folderOptions);
    // Cleaning first doesn't change what is checked.
    if (words[i] === "clean" && ["mvn", "gradle", "make"].includes(tool)) {
      i++;
      options(values, folderOptions);
    }
    const sub = words[i++];
    after = folderOptions;
    return Object.hasOwn(SUBCOMMANDS[name], sub) ? check(SUBCOMMANDS[name][sub], [name, sub], tool) : null;
  }
  return null;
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
