// Reads from a finished command how it went. Claude Code gives no exit code when a command works, and says "worked" in
// some cases where nobody can tell. Whatever isn't sure is unknown.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const UNKNOWN = (why = null) => ({ result: "unknown", why });
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * How the command of a PostToolUse or PostToolUseFailure went, or null if it never started and so has no result.
 * `folderOf` gives the folder a check ran in, or null.
 */
export function outcomeOf(input, checks, folderOf) {
  const { tool_response: reply, error } = input;
  // A command that takes too long also goes to the background, and then it looks as if it had passed.
  if (reply?.backgroundTaskId || input.tool_input.run_in_background === true) return UNKNOWN("background");
  if (input.hook_event_name === "PostToolUse") {
    if (!reply || typeof reply !== "object" || reply.interrupted) return UNKNOWN();
    // Claude Code takes exit code 1 for "found nothing" when grep comes last, even if the tests before it failed.
    if (reply.returnCodeInterpretation) return UNKNOWN("hidden");
    return { result: "passed", why: null, output: String(reply.stdout ?? "") };
  }
  if (input.is_interrupt) return UNKNOWN();
  const text = typeof error === "string" ? error.replaceAll("\r\n", "\n") : "";
  if (/^Exit code 143\nCommand timed out after \d+/.test(text)) return UNKNOWN();
  return neverStarted(input.tool_name, text, checks, folderOf) ? null : { result: "failed", why: null };
}

/** One check's own result, from its command's. */
export function resultOf(check, { result, why, output }) {
  if (why === "background") return UNKNOWN(why);
  if (check.why) return UNKNOWN(check.why);
  // "pnpm -r test" also succeeds when no package has that script. Each one that runs is announced with a "$".
  if (result === "passed" && /^pnpm -r (?!exec )/.test(check.core) && !/\$ \S/.test(output)) return UNKNOWN();
  return { result, why };
}

/**
 * Whether the error says that nothing was run. The whole output has to be that one message, about the check's own
 * command: tests can print such words too, and a failure taken for no result could leave unproven work Verified.
 */
function neverStarted(tool, error, checks, folderOf) {
  const [, code, rest] = /^Exit code (\d+)(?:\n([\s\S]*))?$/.exec(error) ?? [];
  if (code === undefined) return false;
  const output = (rest ?? "").replace(/\n?Shell cwd was reset to .*\s*$/, "").trim();
  if (tool === "PowerShell" && isParserError(output)) return true;
  return checks.some((check) => {
    const words = check.core.split(" ");
    return isNoCommand(tool, code, output, escaped(words[0])) || isNoScript(check, words, output, folderOf);
  });
}

// PowerShell translates its messages, but not these names.
const isParserError = (output) =>
  /^Invoke-Expression : /.test(output) &&
  /\n\s*\+ CategoryInfo\s*: ParserError: \(:\) \[Invoke-Expression\], ParseException\n/.test(output) &&
  /\n\s*\+ FullyQualifiedErrorId : \w+,Microsoft\.PowerShell\.Commands\.InvokeExpressionCommand$/.test(output);

function isNoCommand(tool, code, output, name) {
  if (tool === "PowerShell") {
    const end = `\\n\\s*\\+ CategoryInfo\\s*: ObjectNotFound: \\(${name}:String\\) \\[\\], CommandNotFoundException\\n\\s*\\+ FullyQualifiedErrorId : CommandNotFoundException$`;
    // One error only: a second one would mean that something else ran.
    return new RegExp(`^${name} : `).test(output) && new RegExp(end).test(output) && output.split("CategoryInfo").length === 2;
  }
  if (new RegExp(`^'${name}' is not recognized as an internal or external command,\\noperable program or batch file\\.$`).test(output)) return true;
  const shells = [
    `(\\S*/)?(ba|da|z)?sh: (eval: )?(line )?(\\d+: )?${name}: (command not found|not found|No such file or directory)`,
    `(zsh|\\(eval\\)):(\\d+:)? (command not found|no such file or directory): ${name}`,
  ];
  return code === "127" && new RegExp(`^(${shells.join("|")})$`).test(output);
}

const PNPM_FIRST = /^(Scope: .*|Already up to date|Done in .* using pnpm .*|Lockfile .*|✓ .*|\s*)$/;

/** Whether the package manager found no such script, or no package at all. */
function isNoScript({ core, shown, subdir }, words, output, folderOf) {
  const [manager] = words;
  // Without the lines that announce a script, a message could come from inside it.
  if (!["pnpm", "npm", "yarn", "bun"].includes(manager) || /\s(-s|--silent)\b/.test(shown) || words.includes("exec")) return false;
  const name = escaped(words.at(-1));
  const lines = output.split("\n");
  while (manager === "pnpm" && lines.length && PNPM_FIRST.test(lines[0])) lines.shift();
  const said = lines.join("\n");
  if (manager === "yarn") return new RegExp(`^(yarn run v\\S+\\n)?(error Command "${name}" not found\\.|Usage Error: Couldn't find a script named "${name}"\\.)`).test(said);
  if (manager === "bun") return new RegExp(`^error: Script not found "${name}"`).test(said);

  const folder = folderOf(subdir);
  const manifest = folder && join(folder, "package.json");
  if (manager === "npm") {
    if (new RegExp(`^npm (error|ERR!) Missing script: "${name}"`).test(said)) return true;
    return /^npm (error|ERR!) code ENOENT\nnpm (error|ERR!) syscall open\n/.test(said) && manifest !== null && !existsSync(manifest);
  }
  if (new RegExp(`^\\[?ERR_PNPM_NO_SCRIPT\\]? +Missing script: "?${name}"?(\\n|$)`).test(said)) return true;
  if (new RegExp(`^\\[?ERR_PNPM_RECURSIVE_RUN_NO_SCRIPT\\]? +None of the .*packages has a "${name}" script`).test(said)) return true;
  // For a name that isn't a script pnpm looks for a program.
  const noProgram = `^('${name}' is not recognized as .*\\n.*\\n)?(undefined\\n)?\\[?ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL\\]? +Command "${name}" not found$`;
  if (new RegExp(noProgram).test(said)) return true;
  if (/^\[?ERR_PNPM_NO_(PKG|IMPORTER)_MANIFEST/.test(said)) return manifest !== null && !existsSync(manifest);
  // pnpm 11 says nothing at all when there is no "test" script.
  return said === "" && manifest !== null && !hasScript(manifest, words.at(-1));
}

function hasScript(manifest, name) {
  try {
    return JSON.parse(readFileSync(manifest, "utf8")).scripts?.[name] !== undefined;
  } catch {
    return true; // Can't tell, so it is a failure.
  }
}
