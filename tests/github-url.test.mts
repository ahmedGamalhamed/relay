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

test("canonicalRepoUrl gives one https address and drops credentials", async () => {
  const { canonicalRepoUrl } = await import("../apps/web/src/lib/github-url.ts");
  for (const input of [
    "git@github.com:Acme/Shop.git",
    "ssh://git@github.com/Acme/Shop.git",
    "https://user:pw@github.com/Acme/Shop/",
    "https://github.com/Acme/Shop.git",
    "github.com/Acme/Shop",
  ]) {
    assert.equal(canonicalRepoUrl(input), "https://github.com/Acme/Shop", input);
  }
  assert.equal(canonicalRepoUrl(""), null);
  assert.equal(canonicalRepoUrl("https://tok:SECRET@host/odd"), "https://host/odd");
});

test("a password with an @ is all dropped, never partly kept", async () => {
  const { canonicalRepoUrl, repoKey } = await import("../apps/web/src/lib/github-url.ts");
  for (const input of ["https://user:p@ss@github.com/o/r.git", "ssh://user:p@@ss@github.com:22/o/r"]) {
    assert.equal(repoKey(input), "github.com/o/r", input);
    assert.equal(canonicalRepoUrl(input), "https://github.com/o/r", input);
  }
  // Nothing after the login to read as a repo, or an address that isn't one.
  assert.equal(repoKey("https://u:p@s/s@github.com"), null);
  assert.equal(canonicalRepoUrl("https://tok:p@SECRET@host/odd"), "https://host/odd");
  assert.equal(canonicalRepoUrl("git+https://tok:p@SECRET@host/o/r"), "git+https://host/o/r");
  // Without a scheme the login goes too.
  for (const input of ["alice:S3CRET@github.com/o/r", "alice:S3@CRET@github.com/o/r.git"]) {
    assert.equal(canonicalRepoUrl(input), "https://github.com/o/r", input);
  }
  assert.equal(canonicalRepoUrl("alice:S3CRET@host"), "host");
  assert.equal(canonicalRepoUrl("git@github.com:o/r.git"), "https://github.com/o/r");
  // An "@" in the path of a scp address is part of the path.
  for (const path of ["user@corp.com/team/repo", "o@x/r", "@scope/r"]) {
    assert.equal(canonicalRepoUrl(`git@host:${path}.git`), `https://host/${path}`, path);
  }
  assert.equal(canonicalRepoUrl("alice:S3CRET@github.com/acme/app"), "https://github.com/acme/app");
  // Nor is a Windows drive a user with a password.
  assert.equal(canonicalRepoUrl("C:\\code\\a@b\\repo"), "C:\\code\\a@b\\repo");
});
