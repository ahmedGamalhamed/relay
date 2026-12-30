// Addresses to go back to after signing in, for the tests of the app and of the server.
const long = "a".repeat(20_000);

/** None of these may be followed: each leads to another site in some browser, or isn't an address on ours. */
export const REFUSED_NEXT = [
  "",
  " ",
  "app",
  "//evil.com",
  "///evil.com",
  "/\\evil.com",
  "\\evil.com",
  "\\\\evil.com",
  "/app\\work",
  "/\t/evil.com",
  "/\n/evil.com",
  "/\r/evil.com",
  "/\r\n/evil.com",
  "/\t\\evil.com",
  "\t//evil.com",
  " //evil.com",
  "/\0/evil.com",
  "/\x7f/evil.com",
  "/app\nwork",
  "https://evil.com",
  "https:evil.com",
  "https:/evil.com",
  "javascript:alert(1)",
  "java\nscript:alert(1)",
  "data:text/html,hi",
  "@evil.com",
  ".evil.com",
  `//evil.com/${long}`,
  `/\t/evil.com/${long}`,
];

/** Our own pages, which must come back exactly as they were. */
export const KEPT_NEXT = [
  "/",
  "/app",
  "/app/work/ENG-42?tab=x#y",
  "/app/team/ENG?find=a%20b&find=%C3%A9",
  "/app/work/1?back=//evil.com",
  "/oauth/authorize?redirect_uri=https%3A%2F%2Fclaude.ai%2Fcallback&state=a%09b",
  // Still encoded after one reading, so a browser takes them for part of a path on this site.
  "/%2Fevil.com",
  "/%5Cevil.com",
  "/%09/evil.com",
  `/app?q=${long}`,
];
