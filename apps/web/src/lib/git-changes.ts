// Finds a check that runs between two git commands that may change files, such as "git stash && pnpm test && git stash
// pop". The plugin never counts a pass of one. It decides that in packages/agent-plugin/src/checks.mjs, which works on its
// own and can't be shared, so the lists are here too. A test runs the same commands through both.

const LEAVES_FILES = new Set(
  "add annotate blame branch cat-file check-attr check-ignore check-mailmap check-ref-format cherry commit commit-tree config count-objects describe diff diff-files diff-index diff-tree fetch for-each-ref fsck gc grep hash-object help log ls-files ls-remote ls-tree maintenance merge-base name-rev notes push range-diff reflog remote rev-list rev-parse shortlog show show-branch show-ref status symbolic-ref tag update-ref var verify-commit verify-pack verify-tag version whatchanged write-tree".split(" "),
);
const ONLY_LISTS: Record<string, string[]> = { stash: ["list", "show"], worktree: ["list"], submodule: ["status", "summary"], "sparse-checkout": ["list"] };
const VALUES = ["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--attr-source"];
const FLAGS = ["-p", "-P", "--paginate", "--no-pager", "--bare", "--no-replace-objects", "--no-lazy-fetch", "--no-optional-locks", "--no-advice", "--literal-pathspecs", "--glob-pathspecs", "--noglob-pathspecs", "--icase-pathspecs", "--exec-path"];
const RUNS_ANOTHER = ["sudo", "doas", "env", "nohup", "nice", "xargs", "command", "stdbuf", "winpty", "exec", "setsid", "builtin", "coproc"];

// A comment, "&&", a redirect with its file, or a word.
const PARTS = /#.*|&&|(?:\d+|&)?[<>]+&?\s*(?:\\.|'[^']*'|"(?:\\.|[^"\\])*"|(?!&[&>])[^\s<>'"\\])*|((?:\\.|'[^']*'|"(?:\\.|[^"\\])*"|(?!&[&>])[^\s<>'"\\])+)/g;

/** The commands of a chain, each as its words without quotes. */
function commandsOf(chain: string): string[][] {
  const commands: string[][] = [[]];
  for (const [part, word] of chain.matchAll(PARTS)) {
    if (part === "&&") commands.push([]);
    else if (word) commands.at(-1)!.push(word.replace(/\\(.)|'([^']*)'|"((?:\\.|[^"\\])*)"/g, "$1$2$3"));
  }
  return commands;
}

const programName = (word = "") => word.split(/[/\\]/).at(-1)!.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");

/** The command without settings before it, "time" or "timeout 60". */
function withoutPrefix(words: string[]): string[] {
  let i = 0;
  while (i < words.length) {
    if (/^[A-Za-z_]\w*\+?=/.test(words[i])) i++;
    else if (words[i] === "time") {
      i++;
      while (/^-[pv]$/.test(words[i])) i++;
    } else if (words[i] === "timeout") {
      i++;
      while (words[i]?.startsWith("-")) i += /^(-k|-s|--kill-after|--signal)$/.test(words[i]) ? 2 : 1;
      i++; // how long
    } else break;
  }
  return words.slice(i);
}

function mayChangeFiles(words: string[]): boolean {
  const git = RUNS_ANOTHER.includes(programName(words[0])) ? words.findIndex((word) => programName(word) === "git") : 0;
  if (git < 0 || programName(words[git]) !== "git") return false;
  const args = words.slice(git + 1);
  let i = 0;
  for (; args[i]?.startsWith("-"); i++) {
    const [option] = args[i].split("=");
    if (["--version", "-v", "--help", "-h"].includes(option)) return false;
    if (VALUES.includes(option)) i += args[i] === option ? 1 : 0;
    else if (!FLAGS.includes(option)) return true;
  }
  const [name, first] = args.slice(i);
  return name !== undefined && !LEAVES_FILES.has(name) && !ONLY_LISTS[name]?.includes(first);
}

const isMove = (words: string[]) => ["cd", "pushd", "popd"].includes(words[words[0] === "command" ? 1 : 0]);

/** Whether anything but a move to another folder runs between two such git commands. */
export function runsBetweenGitChanges(chain: string): boolean {
  const commands = commandsOf(chain).map(withoutPrefix).filter((words) => !isMove(words)).map(mayChangeFiles);
  return commands.slice(commands.indexOf(true), commands.lastIndexOf(true) + 1).includes(false);
}
