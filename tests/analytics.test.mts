import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { signInPath } from "../apps/web/src/app/logic.ts";
import { cleanAddress, redactInvites, startAnalytics, track, trackScreen } from "../apps/web/src/lib/analytics.ts";

const site = "https://versolle.com";

/** Opens an address the way a browser does, with Google's tag set up or not, and returns what the tag is handed. */
function open(address: string, { title = "Secret plan | Versolle", referrer = "", ga = true } = {}) {
  const page = globalThis as unknown as Record<string, unknown>;
  const received: unknown[] = [];
  const dataLayer: unknown[] = [];
  const tags: string[] = [];
  // Google's tag reads what's queued, then puts its own push in place of the queue's and calls the old one from it.
  const loadTag = ({ src }: { src: string }) => {
    tags.push(src);
    received.push(...dataLayer);
    const before = dataLayer.push;
    dataLayer.push = (...items: unknown[]) => {
      received.push(...items);
      return before.apply(dataLayer, items);
    };
  };
  const go = (to: string) => {
    page.location = new URL(to, site);
  };
  go(address);
  page.window = { dataLayer };
  page.document = { title, referrer, querySelector: () => (ga ? { content: "G-TEST" } : null), createElement: () => ({}), head: { append: loadTag } };
  startAnalytics();
  const commands = () => received.filter((item) => !(item as { event?: string }).event).map((item) => Array.from(item as ArrayLike<unknown>));
  return { go, tags, received, commands, automatic: (event: object) => dataLayer.push(event), sent: () => JSON.stringify([received, commands()]) };
}

test("invite tokens never reach Google Analytics, in the path, in ?next= or in the referrer", () => {
  assert.equal(redactInvites("https://versolle.com/invite/inv_s3cret"), "https://versolle.com/invite/_");
  assert.equal(redactInvites("https://versolle.com/invite/inv_s3cret?x=1#y"), "https://versolle.com/invite/_?x=1#y");
  assert.equal(redactInvites("https://versolle.com/login?next=%2Finvite%2Finv_s3cret"), "https://versolle.com/login?next=%2Finvite%2F_");
  assert.equal(redactInvites("https://versolle.com/login?next=%2finvite%2finv_s3cret&a=b"), "https://versolle.com/login?next=%2finvite%2f_&a=b");
  assert.equal(cleanAddress("https://versolle.com/login?next=%2Finvite%2Finv_s3cret", site), "https://versolle.com/login?next=%2Finvite%2F_");
});

test("addresses without an invite pass through unchanged", () => {
  for (const url of ["https://versolle.com/app/settings", "https://versolle.com/pricing?utm_source=x", "", "https://versolle.com/docs#invites"]) {
    assert.equal(redactInvites(url), url);
  }
});

test("an app address keeps the kind of screen and loses what names the work", () => {
  const clean = {
    "/app": "/app",
    "/app/": "/app",
    "/app/settings": "/app/settings",
    "/app/topics": "/app/topics",
    "/app/topics/seo": "/app/topics/_",
    "/app/work/wrk_1": "/app/work/_",
    "/app/work/wrk_1?x=secret#secret": "/app/work/_",
    "/app/repos/secret-plan?tab=issues": "/app/repos/_",
    "/app/projects/secret-plan?tab=issues": "/app/projects/_",
    "/app/team/SECRET": "/app/team/_",
    "/app/team/SECRET?x=1#y": "/app/team/_",
    "/app/team/SECRET/triage": "/app/team/_/triage",
    "/app/team/SECRET/secret-plan": "/app/_",
    "/app/team/SECRET/triage/secret-plan": "/app/_",
    "/app/team": "/app/_",
    "/app/settings/teams/SECRET": "/app/settings/teams/_",
    "/app/settings/teams": "/app/_",
    "/app/settings/secret-plan/teams": "/app/_",
    "/app/secret-plan": "/app/_",
    "/app/settings/secret-plan": "/app/_",
    "/app/constructor": "/app/_",
    "/login?next=%2Fapp%2Fwork%2Fwrk_1%3Ftab%3Dx": "/login?next=%2Fapp%2Fwork%2F_",
    "/login?next=/app/projects/secret-plan": "/login?next=%2Fapp%2Fprojects%2F_",
    "/login?next=/app/repos/secret-plan": "/login?next=%2Fapp%2Frepos%2F_",
    "/login?next=/app/team/SECRET/triage": "/login?next=%2Fapp%2Fteam%2F_%2Ftriage",
  };
  for (const [from, to] of Object.entries(clean)) assert.equal(cleanAddress(site + from, site), site + to, from);
});

test("public addresses and other sites' addresses stay real", () => {
  for (const url of ["", `${site}/`, `${site}/pricing?utm_source=a%20b&gclid=1#yearly`, `${site}/guides/claude-code-memory`, `${site}/login?next=%2Fapp`, `${site}/apps`, "https://example.com/app/work/1", "android-app://com.google.android.gm/"]) {
    assert.equal(cleanAddress(url, site), url);
  }
});

test("a ticket opened directly is reported as a ticket, without its title, id or where it was opened from", () => {
  const page = open("/app/work/wrk_1", { referrer: `${site}/app/projects/secret-plan` });
  const [set, js, config] = page.commands();
  // Set before the first page view, and not in config: config's values would beat a later screen's.
  assert.deepEqual(set, ["set", { page_location: `${site}/app/work/_`, page_title: "Ticket", page_referrer: `${site}/app/projects/_` }]);
  assert.equal(js[0], "js");
  assert.deepEqual(config, ["config", "G-TEST"]);
  assert.doesNotMatch(page.sent(), /wrk_1|secret/i);
});

test("a topic's name never reaches Google: the list is Topics and one of them is Topic", () => {
  const page = open("/app/topics");
  assert.deepEqual(page.commands()[0], ["set", { page_location: `${site}/app/topics`, page_title: "Topics" }]);
  page.go("/app/topics/seo");
  trackScreen();
  assert.deepEqual(page.commands().at(-1), ["event", "page_view", { page_location: `${site}/app/topics/_`, page_title: "Topic", page_referrer: `${site}/app/topics` }]);
  assert.doesNotMatch(page.sent(), /seo/i);
});

test("an address never sends a repo's or a team's name to analytics", () => {
  const page = open("/app/team/SECRET");
  for (const to of ["/app/team/SECRET/triage", "/app/settings/teams/SECRET", "/app/repos/secret-plan"]) {
    page.go(to);
    trackScreen();
  }
  const views = page.commands().filter(([, event]) => event === "page_view").map(([, , fields]) => fields as Record<string, string>);
  assert.deepEqual(page.commands()[0], ["set", { page_location: `${site}/app/team/_`, page_title: "Board" }]);
  assert.deepEqual(views.map(({ page_location, page_title }) => [page_location.slice(site.length), page_title]), [
    ["/app/team/_/triage", "Triage"], ["/app/settings/teams/_", "Team settings"], ["/app/repos/_", "Repo"],
  ]);
  assert.doesNotMatch(page.sent(), /secret/i);
});

test("an open ticket's number never reaches analytics", () => {
  // Longer than any time in what is sent, or a millisecond could look like it.
  const address = "/app/team/ENG?ticket=ENG-42424242424242";
  const page = open(address, { referrer: `${site}${address}` });
  assert.deepEqual(page.commands()[0], ["set", { page_location: `${site}/app/team/_`, page_title: "Board", page_referrer: `${site}/app/team/_` }]);
  for (const to of ["/app/repos/secret-plan?ticket=ENG-42424242424242&tab=board", address, "/app/work/ENG-42424242424242"]) {
    page.go(to);
    trackScreen();
    track("start_from_ticket", { how: "claude" });
  }
  page.automatic({ event: "gtm.historyChange-v2", "gtm.newUrl": `${site}${address}` });
  assert.doesNotMatch(page.sent(), /ENG|42424242424242|secret/);
  // The way back after signing in again.
  const signIn = open(signInPath(new URL(address, site)), { referrer: `${site}${address}` });
  signIn.automatic({ event: "gtm.formSubmit", "gtm.elementUrl": `${site}${address}` });
  assert.doesNotMatch(signIn.sent(), /ENG|42424242424242/);
});

test("what a board is filtered by never reaches analytics", () => {
  const filtered = "/app/team/ENG?find=secret+launch&type=issue&person=usr_secret&repo=prj_secret&agent=true";
  const page = open(filtered, { referrer: `${site}${filtered}` });
  assert.deepEqual(page.commands()[0], ["set", { page_location: `${site}/app/team/_`, page_title: "Board", page_referrer: `${site}/app/team/_` }]);
  for (const to of ["/app/repos/secret-plan?type=issue&find=secret", filtered]) {
    page.go(to);
    trackScreen();
  }
  page.automatic({ event: "gtm.historyChange-v2", "gtm.newUrl": `${site}${filtered}` });
  assert.doesNotMatch(page.sent(), /secret|find|issue|person/);
  const signIn = open(signInPath(new URL(filtered, site)), { referrer: `${site}${filtered}` });
  signIn.automatic({ event: "gtm.formSubmit", "gtm.elementUrl": `${site}${filtered}` });
  assert.doesNotMatch(signIn.sent(), /secret|find|issue|person/);
});

test("moving between screens sends a page view for each, with the last screen as its referrer", () => {
  const page = open("/app/work/wrk_1");
  page.go("/app/repos/secret-plan?tab=issues");
  trackScreen();
  page.go("/app/settings");
  trackScreen();
  const repo = { page_location: `${site}/app/repos/_`, page_title: "Repo", page_referrer: `${site}/app/work/_` };
  const settings = { page_location: `${site}/app/settings`, page_title: "Settings", page_referrer: `${site}/app/repos/_` };
  assert.deepEqual(page.commands().slice(3), [["set", repo], ["event", "page_view", repo], ["set", settings], ["event", "page_view", settings]]);
  assert.doesNotMatch(page.sent(), /wrk_1|secret/i);
});

test("a screen's referrer is always the screen before it, even when that is also where the visit came from", () => {
  const page = open("/app/work/wrk_1", { referrer: `${site}/app/settings` });
  for (const to of ["/app/inbox", "/app/settings", "/app/work/wrk_2"]) {
    page.go(to);
    trackScreen();
  }
  assert.equal((page.commands().at(-1)![2] as Record<string, string>).page_referrer, `${site}/app/settings`);
});

// What Google's tag queues by itself when someone moves around, presses an outside link or fills in a form.
const automatic = [
  { event: "gtm.historyChange-v2", "gtm.newUrl": `${site}/app/projects/secret-plan`, "gtm.oldUrl": `${site}/app/work/wrk_1` },
  { event: "gtm.linkClick", "gtm.elementUrl": "https://github.com/secret/repo" },
  { event: "gtm.formSubmit", "gtm.elementUrl": `${site}/app/work/wrk_1` },
  { event: "gtm.somethingNew", text: "secret" },
];

test("Google's automatic events stop at the app's pages, and at a sign-in page that leads to one", () => {
  for (const address of ["/app/work/wrk_1", "/app/settings", "/login?next=%2Fapp%2Fwork%2Fwrk_1"]) {
    const page = open(address);
    for (const event of automatic) page.automatic(event);
    assert.doesNotMatch(page.sent(), /wrk_1|secret/i, address);
  }
});

test("the tag's own start-up and our events still reach it on the app's pages", () => {
  const page = open("/app/connect");
  for (const event of ["gtm.init_consent", "gtm.init", "gtm.js", "gtm.dom", "gtm.load"]) page.automatic({ event });
  track("agent_connected", { agent: "codex" });
  assert.equal(page.received.filter((item) => (item as { event?: string }).event).length, 5);
  assert.deepEqual(page.commands().at(-1), ["event", "agent_connected", { agent: "codex" }]);
});

test("starting a ticket in Claude never tells Google the ticket's title or id", () => {
  const page = open("/app/work/wrk_1", { referrer: `${site}/app/projects/secret-plan` });
  for (const how of ["claude", "copy"]) track("start_from_ticket", { how });
  assert.deepEqual(page.commands().slice(3), [["event", "start_from_ticket", { how: "claude" }], ["event", "start_from_ticket", { how: "copy" }]]);
  // The event names no page itself, so Google uses what was set for the page. All three fields have to be there.
  assert.deepEqual(page.commands()[0], ["set", { page_location: `${site}/app/work/_`, page_title: "Ticket", page_referrer: `${site}/app/projects/_` }]);
  assert.doesNotMatch(page.sent(), /wrk_1|secret/i);
});

// A tag that loads first sets itself up and sends the page's real address and title before we've said a word.
test("Google's tag loads only once it has been told what to send", () => {
  const page = open("/app/work/wrk_1");
  assert.deepEqual(page.tags, ["https://www.googletagmanager.com/gtag/js?id=G-TEST"]);
  assert.deepEqual(page.commands().map(([command]) => command), ["set", "js", "config"]);
  assert.doesNotMatch(readFileSync(new URL("../apps/web/src/layouts/Base.astro", import.meta.url), "utf8"), /googletagmanager/);
});

test("public pages keep their real address and title, and Google's automatic events", () => {
  const page = open("/pricing?utm_source=x", { title: "Pricing | Versolle", referrer: "https://www.google.com/" });
  assert.deepEqual(page.commands().map(([command]) => command), ["js", "config"]);
  page.automatic(automatic[1]);
  assert.ok(page.received.includes(automatic[1]));
});

test("a public page opened from the app hides the app address it came from, and nothing else", () => {
  const page = open("/pricing", { title: "Pricing | Versolle", referrer: `${site}/app/work/wrk_1` });
  assert.deepEqual(page.commands()[0], ["set", { page_referrer: `${site}/app/work/_` }]);
  page.automatic(automatic[1]);
  assert.ok(page.received.includes(automatic[1]));
});

test("without a measurement id nothing is queued", () => {
  const page = open("/app/work/wrk_1", { ga: false });
  page.go("/app/settings");
  trackScreen();
  track("purchase");
  assert.deepEqual([page.received, page.tags], [[], []]);
});

test("the owner's area never tells Google which person or workspace is open", () => {
  for (const path of ["/app/admin", "/app/admin/users/usr_1", "/app/admin/workspaces/ws_1"]) assert.equal(cleanAddress(site + path, site), `${site}/app/admin`);
});

test("every screen in the app has a name for Google Analytics", () => {
  const app = readFileSync(new URL("../apps/web/src/app/App.tsx", import.meta.url), "utf8");
  const inApp = app.slice(app.indexOf('path="/app"'));
  const paths = [...inApp.matchAll(/<Route path="([\w-][^"]*)"/g)].map(([, path]) => path);
  assert.ok(paths.length >= 9);
  for (const path of paths) assert.notEqual(cleanAddress(`${site}/app/${path.replace(/:\w+/, "x")}`, site), `${site}/app/_`, path);
});

test("the requests board is reported as Requests, without its tab or the request it was opened at", () => {
  const page = open("/app/requests?tab=yours&id=req_secret");
  assert.deepEqual(page.commands()[0], ["set", { page_location: `${site}/app/requests`, page_title: "Requests" }]);
  assert.doesNotMatch(page.sent(), /yours|secret/i);
});
