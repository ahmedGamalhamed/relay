import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";
import type { FakeGithub } from "./support/relay.mts";
import type { Candidate, Merge } from "../apps/web/src/lib/github-merges.ts";

const { findMerges } = await import("../apps/web/src/lib/github-merges.ts");
const { GithubError } = await import("../apps/web/src/lib/github.ts");

const REPO = "https://github.com/acme/app";
const day = (n: number) => `2026-12-${String(n).padStart(2, "0")}T12:00:00Z`;
const at = (n: number) => Date.parse(day(n));
const sha = (letter: string) => letter.repeat(40);

const ticket = (values: Partial<Candidate> = {}): Candidate => ({
  id: "a", status: "active", branch: "feature", commit: null, createdAt: at(10), handoffAt: null, shared: false, ...values,
});
const pull = (values: Partial<FakeGithub["pulls"][number]> = {}): FakeGithub["pulls"][number] => ({
  number: 5, branch: "feature", base: "main", mergedAt: day(12), commits: [sha("a")], ...values,
});
const merged: Merge = { at: at(12), pr: 5, url: "https://github.com/acme/app/pull/5", head: sha("a") };

async function ask(candidates: Candidate[], github: Partial<Pick<FakeGithub, "pulls" | "commits" | "refs" | "defaultBranch">> = {}, left = 40) {
  const relay = startRelay();
  Object.assign(relay.github, github);
  const budget = { left, until: Infinity };
  const { merges, checked, stopped } = await findMerges(REPO, candidates, null, budget);
  return { merges: Object.fromEntries(merges), checked, stopped, budget, requests: relay.github.requests };
}

// Everything asked about was answered, and these are the merges.
async function expectMerges(expected: Record<string, Merge>, candidates: Candidate[], github: Parameters<typeof ask>[1]) {
  const result = await ask(candidates, github);
  assert.deepEqual(result.merges, expected);
  assert.deepEqual(result.checked, candidates.map((candidate) => candidate.id));
  assert.equal(result.stopped, null);
  return result;
}

test("a pull request from the ticket's branch, merged into main after the ticket was created", async () => {
  await expectMerges({ a: merged }, [ticket()], { pulls: [pull()] });
});

test("a squashed merge counts after the branch is deleted", async () => {
  // Main holds only the squash commit: the branch and its commit are gone.
  await expectMerges({ a: merged }, [ticket({ commit: sha("a") })], {
    pulls: [pull()],
    commits: { [sha("f")]: { date: day(12), onMain: true } },
  });
});

test("a pull request closed without merging is no merge", async () => {
  await expectMerges({}, [ticket()], { pulls: [pull({ mergedAt: null })] });
});

test("a pull request merged into dev is no merge", async () => {
  await expectMerges({}, [ticket()], { pulls: [pull({ base: "dev" })] });
});

test("a pull request merged before the ticket was created is no merge", async () => {
  await expectMerges({}, [ticket()], { pulls: [pull({ mergedAt: day(9) })] });
});

test("what GitHub's filters should have left out is still no merge", async () => {
  const relay = startRelay();
  relay.github.pulls = [pull({ number: 1, base: "dev" }), pull({ number: 2, branch: "other" }), pull({ number: 3, mergedAt: null }),
    pull({ number: 4, headRepo: 2 }), pull({ number: 6, headRepo: null })];
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    const url = new URL(input);
    url.searchParams.delete("head");
    url.searchParams.delete("base");
    return relay.github.fetch(url, init);
  }) as typeof fetch;
  const { merges, checked } = await findMerges(REPO, [ticket()], null, { left: 40, until: Infinity });
  assert.equal(merges.size, 0);
  assert.deepEqual(checked, ["a"]);
});

test("a fork's pull request is no merge, even when its owner and branch match", async () => {
  for (const headRepo of [2, null]) await expectMerges({}, [ticket()], { pulls: [pull({ headRepo })] });
});

test("a later handoff with a commit that isn't on main is no merge", async () => {
  // Ahead of main, then diverged from it.
  for (const date of [day(14), day(11)]) {
    await expectMerges({}, [ticket({ handoffAt: at(14), commit: sha("b") })], {
      pulls: [pull()],
      commits: { [sha("f")]: { date: day(13), onMain: true }, [sha("b")]: { date, onMain: false } },
    });
  }
});

test("a later handoff with no commit, or one GitHub doesn't know, is no merge", async () => {
  for (const commit of [null, sha("b")]) {
    await expectMerges({}, [ticket({ handoffAt: at(14), commit })], { pulls: [pull()] });
  }
});

test("a later handoff whose commit is on main keeps the merge", async () => {
  // Main's newest commit, then an older one.
  for (const head of [day(13), day(15)]) {
    await expectMerges({ a: merged }, [ticket({ handoffAt: at(14), commit: sha("b") })], {
      pulls: [pull()],
      commits: { [sha("b")]: { date: day(13), onMain: true }, [sha("f")]: { date: head, onMain: true } },
    });
  }
});

test("a handoff left after a squash merge, naming one of the pull request's commits, keeps the merge", async () => {
  await expectMerges({ a: merged }, [ticket({ handoffAt: at(14), commit: "AAAAAAA" })], { pulls: [pull()] });
});

test("a handoff before the merge needs no commit", async () => {
  await expectMerges({ a: merged }, [ticket({ handoffAt: at(11) })], { pulls: [pull()] });
});

test("of two tickets on one branch, only the one whose commit is in the pull request", async () => {
  // The other commit is on main, which says nothing about this pull request.
  await expectMerges({ a: merged }, [ticket({ shared: true, commit: "aaaaaaa" }), ticket({ id: "b", shared: true, commit: sha("b") })], {
    pulls: [pull()],
    commits: { [sha("b")]: { date: day(11), onMain: true } },
  });
});

test("of two tickets on one branch, not the one with no commit", async () => {
  await expectMerges({ a: merged }, [ticket({ shared: true, commit: sha("a") }), ticket({ id: "b", shared: true })], { pulls: [pull()] });
});

test("another ticket's pull request is no merge when that ticket is no longer asked about", async () => {
  await expectMerges({}, [ticket({ id: "b", shared: true, commit: sha("b") })], { pulls: [pull()] });
});

test("only shared says a branch is shared, not the tickets asked about", async () => {
  await expectMerges({ a: merged, b: merged }, [ticket(), ticket({ id: "b" })], { pulls: [pull()] });
});

test("a commit missing from a full list of pull request commits is no merge, and answered", async () => {
  const pulls = [pull({ commits: Array.from({ length: 120 }, (_, n) => n.toString(16).padStart(40, "0")) })];
  await expectMerges({}, [ticket({ shared: true, commit: sha("b") })], { pulls });
  await expectMerges({}, [ticket({ handoffAt: at(14), commit: sha("b") })], { pulls });
  // On main is certain, whatever the list left out.
  await expectMerges({ a: { ...merged, head: pulls[0].commits.at(-1) } }, [ticket({ handoffAt: at(14), commit: sha("b") })], {
    pulls,
    commits: { [sha("b")]: { date: day(13), onMain: true } },
  });
});

test("of several merged pull requests, the newest", async () => {
  await expectMerges({ a: merged }, [ticket()], {
    pulls: [pull({ number: 5 }), pull({ number: 6, mergedAt: day(11) })],
  });
});

test("a branch name with a slash and a hash finds its pull request", async () => {
  const { requests } = await expectMerges({ a: merged }, [ticket({ branch: "fix/#12&more" })], {
    pulls: [pull({ branch: "fix/#12&more" })],
  });
  assert.ok(requests.includes("/repos/acme/app/pulls?state=closed&head=acme%3Afix%2F%2312%26more&base=main&per_page=100"));
});

const onMain = { [sha("c")]: { date: day(12), onMain: true } };
const built = (values: Partial<Candidate> = {}) => ticket({ status: "built", branch: "main", commit: "ccccccc", ...values });
const commitMerge: Merge = { at: at(12), pr: null, url: `https://github.com/acme/app/commit/${sha("c")}` };

test("a built ticket whose newer commit is on main", async () => {
  for (const branch of ["main", null]) {
    const { requests } = await expectMerges({ a: commitMerge }, [built({ branch })], { commits: onMain });
    assert.ok(!requests.some((path) => path.includes("/pulls")));
  }
});

test("an active ticket with a commit on main is no merge", async () => {
  await expectMerges({}, [built({ status: "active" })], { commits: onMain });
});

test("a built ticket whose commit is older than it is no merge", async () => {
  await expectMerges({}, [built({ createdAt: at(13) })], { commits: onMain });
});

test("a built ticket whose commit isn't on main is no merge", async () => {
  await expectMerges({}, [built()], { commits: { [sha("c")]: { date: day(12), onMain: false } } });
});

test("a built ticket on a branch with no pull request is no merge, even if its commit is main's own", async () => {
  await expectMerges({}, [built({ branch: "feature" })], { commits: onMain });
});

test("a recorded commit that is no commit hash is not looked up", async () => {
  // GitHub would read each of these as main's newest commit, or a part of too many.
  for (const commit of ["main", "HEAD", "cccccc"]) {
    const { requests } = await expectMerges({}, [built({ commit })], { commits: onMain });
    assert.ok(!requests.some((path) => path.includes("/commits/")));
  }
});

test("a tag or branch named like a hash doesn't stand in for a commit", async () => {
  const github = { commits: onMain, refs: { "20261212": sha("c") } };
  const { requests } = await expectMerges({}, [built({ commit: "20261212" })], github);
  assert.ok(!requests.some((path) => path.includes("/compare/")));
  await expectMerges({}, [ticket({ handoffAt: at(14), commit: "20261212" })], { ...github, pulls: [pull()] });
});

test("a commit with no committer is no merge, and the others are still answered", async () => {
  await expectMerges({ b: commitMerge }, [built({ commit: sha("d") }), built({ id: "b" })], {
    commits: { ...onMain, [sha("d")]: { date: null, onMain: true } },
  });
});

test("a default branch that isn't main", async () => {
  await expectMerges({ a: merged, b: commitMerge }, [ticket(), built({ id: "b", branch: "trunk" })], {
    defaultBranch: "trunk",
    pulls: [pull({ base: "trunk" })],
    commits: onMain,
  });
});

test("a repo whose owner was renamed is asked for by its new name", async () => {
  const relay = startRelay();
  relay.github.pulls = [pull()];
  // GitHub redirects the old name for the repo itself. Its head filter only knows the new one.
  globalThis.fetch = ((input: string, init?: RequestInit) =>
    relay.github.fetch(input.replace(/\/repos\/old\/name$/, "/repos/acme/app"), init)) as typeof fetch;
  const { merges } = await findMerges("https://github.com/old/name", [ticket()], null, { left: 40, until: Infinity });
  assert.deepEqual(Object.fromEntries(merges), { a: merged });
});

test("the token given is sent on every request", async () => {
  const relay = startRelay();
  relay.github.access.add("gho_viewer");
  relay.github.pulls = [pull()];
  relay.github.commits = onMain;
  await findMerges(REPO, [ticket({ handoffAt: at(14), commit: "ccccccc" }), built({ id: "b" })], "gho_viewer", { left: 40, until: Infinity });
  assert.ok(relay.github.requests.length > 3);
  assert.deepEqual(relay.github.synced, relay.github.requests.map(() => "gho_viewer"));
});

test("a commit GitHub doesn't know is no merge, and the others are still answered", async () => {
  await expectMerges({ b: commitMerge }, [built({ commit: sha("d") }), built({ id: "b" })], { commits: onMain });
});

test("tickets with neither a branch nor a commit need no request", async () => {
  const { requests } = await expectMerges({}, [ticket({ branch: null }), ticket({ id: "b", branch: null })], {});
  assert.deepEqual(requests, []);
});

test("ten tickets on one branch cause one pull request search", async () => {
  const candidates = Array.from({ length: 10 }, (_, n) => ticket({ id: `t${n}`, shared: true, commit: sha("a") }));
  const { merges, requests, budget } = await ask(candidates, { pulls: [pull()] });
  assert.equal(Object.keys(merges).length, 10);
  assert.equal(requests.filter((path) => path.includes("/pulls?")).length, 1);
  assert.equal(requests.length, 3);
  assert.equal(budget.left, 37);
});

test("with three requests left, only the answered tickets are checked, in the order given", async () => {
  const candidates = [
    ticket({ id: "a", branch: "one" }),
    ticket({ id: "b", branch: "two" }),
    ticket({ id: "c", branch: "three" }),
    ticket({ id: "d", branch: null }),
  ];
  const { checked, stopped, requests, budget } = await ask(candidates, {}, 3);
  assert.equal(stopped, null);
  assert.deepEqual(checked, ["a", "b", "d"]);
  assert.equal(requests.length, 3);
  assert.equal(budget.left, 0);
});

test("with no requests left, nothing is asked or answered", async () => {
  const { checked, requests, budget } = await ask([ticket(), ticket({ id: "b", branch: null })], {}, 0);
  assert.deepEqual(checked, []);
  assert.deepEqual(requests, []);
  assert.equal(budget.left, 0);
});

test("a budget whose time has passed behaves like one with no requests left", async () => {
  const relay = startRelay();
  const past = { left: 40, until: Date.now() - 1 };
  const { merges, checked, stopped } = await findMerges(REPO, [ticket()], null, past);
  assert.deepEqual([merges.size, checked, stopped, past.left], [0, [], null, 40]);
  assert.deepEqual(relay.github.requests, []);

  // Time that runs out partway keeps the answers so far.
  relay.github.pulls = [pull({ branch: "one" })];
  const budget = { left: 40, until: Infinity };
  relay.github.onSync = () => {
    if (relay.github.requests.length === 2) budget.until = 0;
  };
  const partly = await findMerges(REPO, ["one", "two"].map((branch) => ticket({ id: branch, branch })), null, budget);
  assert.deepEqual([Object.fromEntries(partly.merges), partly.checked, partly.stopped], [{ one: merged }, ["one"], null]);
});

// A GitHub that fails on the paths holding `part`, with a status or a dropped connection.
function failing(part: string, status: number | "network") {
  const relay = startRelay();
  const asked: string[] = [];
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    asked.push(input);
    if (!input.includes(part)) return relay.github.fetch(input, init);
    if (status === "network") throw new TypeError("fetch failed");
    return new Response("{}", { status });
  }) as typeof fetch;
  return { github: relay.github, asked };
}

test("a repo that can't be read throws GithubError", async () => {
  for (const status of [401, 403, 404, 422, 500, "network"] as const) {
    failing("/repos/acme/app", status);
    await assert.rejects(findMerges(REPO, [ticket()], null, { left: 40, until: Infinity }), (error) => {
      assert.ok(error instanceof GithubError);
      assert.equal(error.status, status === "network" ? 0 : status);
      return true;
    });
  }
});

test("when GitHub stops answering, the answers so far are kept and nothing more is asked", async () => {
  for (const status of [401, 403, 429, 500, "network"] as const) {
    const { github, asked } = failing("acme%3Atwo", status);
    github.pulls = [pull({ branch: "one" })];
    const candidates = ["one", "two", "three"].map((branch) => ticket({ id: branch, branch }));
    const { merges, checked, stopped } = await findMerges(REPO, [...candidates, ticket({ id: "none", branch: null })], null, { left: 40, until: Infinity });
    assert.equal(stopped, status === "network" ? 0 : status);
    assert.deepEqual(Object.fromEntries(merges), { one: merged });
    assert.deepEqual(checked, ["one", "none"]);
    assert.equal(asked.length, 3);
  }
});

test("404 and 422 after the repo request are an answer", async () => {
  for (const status of [404, 422]) {
    failing("acme%3Atwo", status);
    const candidates = ["two", "three"].map((branch) => ticket({ id: branch, branch }));
    const { merges, checked, stopped } = await findMerges(REPO, candidates, null, { left: 40, until: Infinity });
    assert.equal(stopped, null);
    assert.equal(merges.size, 0);
    assert.deepEqual(checked, ["two", "three"]);
  }
});
