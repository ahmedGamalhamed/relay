// Words from people and agents, made safe to put between a text's own lines.

/** Everything that starts a new line somewhere. */
const BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/;

export const oneLine = (text: string) => text.replace(/[\s\u0085]+/g, " ").trim();
export const hasBreaks = (text: string) => BREAK.test(text);
/** Marks every line, so that none can pass for one of the text's own. */
export const quote = (text: string) => text.split(BREAK).map((line) => `> ${line}`).join("\n");
/** For names and titles. */
export const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "")}…` : text;

export const LONGEST_TITLE = 200;
export const person = (name: string | null, machine: string | null) =>
  `${clip(oneLine(name || "an agent"), 80)}${machine ? ` on ${clip(oneLine(machine), 80)}` : ""}`;
export const shortTitle = (title: string) => clip(oneLine(title), LONGEST_TITLE);
