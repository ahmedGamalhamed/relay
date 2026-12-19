import assert from "node:assert/strict";
import { test } from "node:test";
import { parseGithubRepo, splitList } from "../apps/web/src/lib/github-url.ts";

test("parseGithubRepo reads owner and repo from GitHub URLs", () => {
  assert.deepEqual(parseGithubRepo("https://github.com/ahmedGamalhamed/relay"), {
    owner: "ahmedGamalhamed",
    repo: "relay",
    fullName: "ahmedGamalhamed/relay",
  });
  assert.deepEqual(parseGithubRepo("https://www.github.com/acme/app.git"), {
    owner: "acme",
    repo: "app",
    fullName: "acme/app",
  });
});

test("parseGithubRepo rejects non-GitHub URLs", () => {
  assert.equal(parseGithubRepo(null), null);
  assert.equal(parseGithubRepo("https://gitlab.com/acme/app"), null);
  assert.equal(parseGithubRepo("not a url"), null);
  assert.equal(parseGithubRepo("https://github.com/acme"), null);
});

test("splitList accepts lines or commas", () => {
  assert.deepEqual(splitList("one\ntwo, three\n"), ["one", "two", "three"]);
  assert.deepEqual(splitList("  "), []);
});
