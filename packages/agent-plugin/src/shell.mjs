// Reads a shell command: quoting, comments, redirects, operators and chains. Bash and PowerShell.

/**
 * Splits a command into simple commands, each a list of words, and notes anything that can hide a result.
 * A word keeps its `value` without quotes, its `raw` text and position, and `pattern` if it holds an unquoted [ or {.
 * A segment run with PowerShell's "&" has `called` set, and one with a redirect into a file has `writes` set.
 * `isSetup` says which commands may come before a ";" in PowerShell.
 */
export function split(command, powershell, isSetup) {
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
    else if (redirect?.includes(">") && !isNoFile(redirect, word.value)) words.writes = true;
    if (redirect) redirect = null;
    else words.push(word);
    word = null;
  };
  const endSegment = () => {
    if (words.length) segments.push(words);
    else if (words.writes) hidden = true; // nothing but a redirect, which empties a file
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
    } else if (!powershell && two === "$$") {
      // The shell's own process id. A quote right after it is a plain quote, not $'…'.
      begin();
      word.value += two;
      i += 2;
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
      // PowerShell 7 reads "&>" as "&", a background job, then a redirect.
      if (powershell && two === "&>") hidden = true;
      // The 2 in 2>&1, or PowerShell's *>&1.
      if (word && (powershell ? /^(\d+|\*)$/ : /^\d+$/).test(command.slice(word.start, i))) word = null;
      endWord();
      const operator = command.slice(i).match(/^(<<<|<<-?|<>|<&|<|&>>|&>|>>|>&|>\||>)/)[0];
      i += operator.length;
      redirect = operator === "<<-" ? "<<" : operator;
      if (redirect === "<<") hidden = true;
    } else if (powershell && char === "&" && two !== "&&" && two !== "&>" && !word && !words.length) {
      words.called = true; // the call operator, not a background job
      i++;
    } else if ("&|;()".includes(char)) {
      endWord();
      const operator = ["&&", "||", "|&"].includes(two) ? two : char;
      i += operator.length;
      endSegment();
      if (operator === "|" || operator === "|&") piped = true;
      else if (operator === ";") {
        // Windows PowerShell 5.1 has no &&, so "cd web; pnpm test" is how it is written there.
        if (!powershell || !segments.every(isSetup)) hidden = true;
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

/** Whether a redirect goes to another output, as in 2>&1, or nowhere. */
const isNoFile = (redirect, target) =>
  (redirect === ">&" && /^(\d+-?|-)$/.test(target)) || /^(\/dev\/(null|stdout|stderr|tty)|nul|\$null)$/i.test(target);
