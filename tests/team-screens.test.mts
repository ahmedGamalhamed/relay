// The app's screens for teams, columns and repos: the rules they go by, and the replies made for them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isMissing, readHome, readMe, repoAddress } from "../apps/web/src/app/logic.ts";

test("an address from when repos were called projects opens the repo, with its tab and place", () => {
  assert.equal(repoAddress({ pathname: "/app/projects/app", search: "?tab=notes", hash: "#n1" }), "/app/repos/app?tab=notes#n1");
  assert.equal(repoAddress({ pathname: "/app/projects/projects", search: "", hash: "" }), "/app/repos/projects");
});

test("the app can show an old Worker's reply, which a new page gets during a deploy", () => {
  const app = { id: "prj_1", name: "App" };
  const old = readMe({ user: { id: "usr_1" }, projects: [app] });
  assert.deepEqual([old.user, old.repos, old.teams, old.columns], [{ id: "usr_1" }, [app], [], []]);
  const [team, column] = [{ id: "team_1" }, { id: "col_1" }];
  assert.deepEqual(readMe({ repos: [app], teams: [team], columns: [column] }), { repos: [app], teams: [team], columns: [column] });

  const home = readHome({ projects: [app], backlog: 2, backlogByProject: { prj_1: 2 } });
  assert.deepEqual([home.repos, home.backlogByRepo, home.backlogByTeam], [[app], { prj_1: 2 }, undefined]);
  assert.deepEqual(readHome({ repos: [app], backlogByRepo: { prj_1: 1 }, backlogByTeam: { team_1: 3 } }), { repos: [app], backlogByRepo: { prj_1: 1 }, backlogByTeam: { team_1: 3 } });
});

test("what an old Worker has no address for isn't said to be gone", () => {
  assert.equal(isMissing({ status: 404, message: "Repo not found" }), true);
  assert.equal(isMissing({ status: 404, message: "Not found" }), false);
  assert.equal(isMissing({ status: 500, message: "Repo not found" }), false);
  assert.equal(isMissing(null), false);
});
