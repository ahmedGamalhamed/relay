// All tabs of a browser have one session, and it holds the open workspace. A form saves only in the workspace it was opened in.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startRelay } from "./support/relay.mts";

// Imported after the support file, which teaches Node to load the app's source.
const { request } = await import("../apps/web/src/app/api.ts");
const { chosenIn, newTicketStart } = await import("../apps/web/src/app/logic.ts");
const { WORKSPACE_CHANGED, WORKSPACE_HEADER } = await import("../packages/shared/src/index.ts");

type Send = [path: string, method: string, body: Record<string, unknown>];
const ask = { problem: "It is slow.", example: "Hit while sorting." };

/** What the forms send, with names that `n` keeps apart. */
const forms = (n: string): Send[] => [
  ["invites", "POST", { email: `kim${n}@example.com` }],
  ["tokens", "POST", { name: `Agent ${n}`, access: "full" }],
  ["repos", "POST", { name: `Web ${n}` }],
  ["teams", "POST", { name: `Design ${n}`, shipsCode: true }],
  ["topics", "POST", { name: `speed-${n}`, description: "What makes it fast", guide: "" }],
  ["notes", "POST", { title: `Note ${n}`, body: "A fact" }],
  ["rules", "POST", { title: `Rule ${n}`, body: "Do this" }],
  ["context", "POST", { title: `Page ${n}`, body: "Know this" }],
  ["requests", "POST", { title: `Sort by age ${n}`, ...ask }],
  // Both workspaces have a repo at this address.
  ["repos/app", "PATCH", { description: `Changed ${n}` }],
  ["requests/settings", "PATCH", { agentsMaySend: false }],
];

/** Sam is an owner in two workspaces, both with a repo called App. The page shows `page`, and another tab has opened `open`. */
async function twoTabs() {
  const relay = startRelay();
  const me = async () => (await (await relay.api("me")).json()) as any;
  await relay.devSignIn("kim@example.com", "Kim");
  const open = (await me()).workspace.id as string;
  await relay.api("repos", { method: "POST", body: { name: "App" } });
  await relay.devSignIn("sam@example.com", "Sam");
  const page = (await me()).workspace.id as string;
  await relay.api("repos", { method: "POST", body: { name: "App" } });
  relay.env.RELAY_REQUESTS_WORKSPACE = page;
  await relay.joinWorkspace(open);
  relay.sqlite.prepare("UPDATE members SET role = 'owner'").run();
  await me(); // The first look at the requests board is written down.
  const tables = (relay.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map(({ name }) => name);
  const stored = () => JSON.stringify(tables.map((name) => [name, relay.sqlite.prepare(`SELECT * FROM "${name}"`).all()]));
  const send = async ([path, method, body]: Send, headers?: Record<string, string>) => {
    const res = await relay.api(path, { method, body, headers });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { relay, page, open, stored, send, me };
}

test("nothing is saved for a page that shows another workspace than the open one", async () => {
  const { relay, page, open, stored, send, me } = await twoTabs();
  try {
    assert.equal((await me()).workspace.id, open);
    const before = stored();
    const { name } = (await me()).workspace;
    for (const form of [...forms("1"), ["workspace/wipe", "POST", { name }] as Send]) {
      const { status, body } = await send(form, { [WORKSPACE_HEADER]: page });
      assert.deepEqual([form[0], status, body], [form[0], 409, { error: WORKSPACE_CHANGED }]);
    }
    assert.equal(stored(), before);
  } finally {
    relay.sqlite.close();
  }
});

test("it is saved once the page's workspace is open again", async () => {
  const { relay, page, open, send } = await twoTabs();
  try {
    const form: Send = ["invites", "POST", { email: "new@example.com" }];
    assert.equal((await send(form, { [WORKSPACE_HEADER]: page })).status, 409);
    const back = await relay.api("workspaces/switch", { method: "POST", body: { workspaceId: page } });
    const cookie = back.headers.getSetCookie()[0].split(";")[0];
    const { handleApi } = await import("../apps/web/src/lib/api.ts");
    const post = (workspaceId: string) =>
      handleApi(new Request("https://relay.test/api/invites", { method: "POST", headers: { cookie, [WORKSPACE_HEADER]: workspaceId }, body: JSON.stringify(form[2]) }), "invites");
    assert.equal((await post(open)).status, 409);
    assert.equal((await post(page)).status, 201);
    assert.deepEqual(relay.sqlite.prepare("SELECT workspace_id FROM invites").all().map((row: any) => row.workspace_id), [page]);
  } finally {
    relay.sqlite.close();
  }
});

test("the right workspace, and none at all as in tabs from before, save as always", async () => {
  const { relay, open, send } = await twoTabs();
  try {
    for (const [n, headers] of [["1", { [WORKSPACE_HEADER]: open }], ["2", undefined]] as const) {
      for (const form of forms(n)) {
        const { status, body } = await send(form, headers);
        assert.ok(status < 300, `${form[0]} ${n}: ${status} ${body.error}`);
      }
    }
    const places = relay.sqlite.prepare("SELECT DISTINCT workspace_id FROM invites UNION SELECT DISTINCT workspace_id FROM api_tokens").all();
    assert.deepEqual(places.map((row: any) => row.workspace_id), [open]);
  } finally {
    relay.sqlite.close();
  }
});

test("a page that shows another workspace can still load, and an unreadable workspace saves nothing", async () => {
  const { relay, page, stored, send } = await twoTabs();
  try {
    assert.equal((await relay.api("topics", { headers: { [WORKSPACE_HEADER]: page } })).status, 200);
    const before = stored();
    assert.equal((await send(forms("1")[0], { [WORKSPACE_HEADER]: "" })).status, 409);
    assert.equal(stored(), before);
  } finally {
    relay.sqlite.close();
  }
});

test("the app sends the form's workspace, and only when it is given one", async () => {
  const usual = globalThis.fetch;
  const sent: (string | null)[] = [];
  globalThis.fetch = (async (_: string, init: RequestInit) => {
    sent.push(new Headers(init.headers).get(WORKSPACE_HEADER));
    return new Response("{}");
  }) as typeof fetch;
  try {
    await request("invites", { method: "POST", body: {}, workspaceId: "ws_a" });
    await request("invites", { method: "POST", body: {} });
    assert.deepEqual(sent, ["ws_a", null]);
  } finally {
    globalThis.fetch = usual;
  }
});

test("every save that no id ties to a workspace says which one it is for", () => {
  const app = fileURLToPath(new URL("../apps/web/src/app/", import.meta.url));
  const files = readdirSync(app, { recursive: true, encoding: "utf8" }).filter((name) => /\.tsx?$/.test(name));
  const saves = files.flatMap((name) =>
    [...readFileSync(join(app, name), "utf8").matchAll(/\bapi(?:<[^\n]*?>)?\(([^\n]*?), (\{ method: [^\n]*)/g)].map(([, path, options]) => ({ path, options })),
  );
  // Signing out and changing the workspace mean whatever is open, and the way to Paddle saves nothing. A new ticket says it in its body.
  const free = ['"auth/logout"', '"workspaces/switch"', '"billing/portal"', '"work"'];
  // A request's id is the same for every workspace, and so are the names of repos.
  const tied = (path: string) => /\$\{(\w+\.)?(id|\w+Id)\}|\$\{old\}|`work\/\$\{path\}`|`teams\/\$\{path\}`/.test(path) && !/^`requests\/\$\{id\}/.test(path);
  const loose = saves.filter(({ path }) => !free.includes(path) && !tied(path));
  assert.deepEqual(loose.filter(({ options }) => !/\bworkspaceId\b|\bbody, signal\b/.test(options)).map(({ path }) => path), []);
  for (const path of ['"invites"', '"tokens"', '"repos"', '"teams"', '"topics"', '"notes"', "kind", '"requests"']) assert.ok(loose.some((save) => save.path === path), path);
});

// New ticket

const team = (id: string) => ({ id, name: id, key: id.toUpperCase(), mine: true });
const workspace = (id: string, repos: string[], people: string[] = []) =>
  ({ workspace: { id }, repos: repos.map((repo) => ({ id: repo, teamId: `team_${id}` })), teams: [team(`team_${id}`)], members: people.map((person) => ({ user: { id: person } })) }) as any;

test("a new ticket starts with a repo, a team and a person of the workspace that is open", () => {
  const [a, b] = [workspace("a", ["app"], ["sam"]), workspace("b", ["shop"])];
  assert.deepEqual(newTicketStart(a, { given: { assigneeId: "sam" } }), { repoId: "app", teamId: "team_a", assigneeId: "sam" });
  assert.deepEqual(newTicketStart(b, { teamId: "team_a", given: { repoId: "app", assigneeId: "sam" } }), { repoId: "shop", teamId: "team_b", assigneeId: undefined });
  assert.deepEqual(newTicketStart(a, { given: { repoId: null, assigneeId: null } }), { repoId: "", teamId: "team_a", assigneeId: "" });
});

test("a form that saw another workspace has its own repo and team again once the person changed back", () => {
  const [a, b] = [workspace("a", ["app", "web"]), workspace("b", ["shop"])];
  // Opened from a board of `a` while `b` was open, so it starts with what `b` has.
  let kept = { b: newTicketStart(b, {}) } as Parameters<typeof chosenIn>[0];
  assert.deepEqual([chosenIn(kept, b, {}).repoId, chosenIn(kept, b, {}).teamId], ["shop", "team_b"]);
  assert.deepEqual([chosenIn(kept, a, {}).repoId, chosenIn(kept, a, {}).teamId], ["", "team_a"], "nothing of the other workspace, which the server answers with Repo not found");
  kept = { ...kept, a: { ...chosenIn(kept, a, {}), repoId: "web" } };
  assert.equal(chosenIn(kept, b, {}).repoId, "shop");
  assert.equal(chosenIn(kept, a, {}).repoId, "web", "what was picked there stays picked");
});
