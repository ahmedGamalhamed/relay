// A Paddle time in microseconds, or null. Paddle sends up to six decimals and drops zeros at the end, so its times can't
// be compared as text, and Date.parse alone would lose the last three digits.
export function paddleTime(value: unknown) {
  const parts = typeof value === "string" ? value.match(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/) : null;
  if (!parts) return null;
  const seconds = Date.parse(parts[1] + parts[3]);
  return Number.isNaN(seconds) ? null : seconds * 1000 + Number((parts[2] ?? "").padEnd(6, "0").slice(0, 6));
}
