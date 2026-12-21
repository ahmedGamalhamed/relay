const jar = new Map();

function storeCookies(res) {
  for (const cookie of res.headers.getSetCookie?.() || []) {
    const [pair] = cookie.split(";");
    const idx = pair.indexOf("=");
    jar.set(pair.slice(0, idx), pair.slice(idx + 1));
  }
}

async function req(path, init = {}) {
  const headers = { ...(init.headers || {}) };
  if (jar.size) headers.cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  const res = await fetch(`http://localhost:4321${path}`, { ...init, headers });
  storeCookies(res);
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { res, data };
}

await req("/api/auth/dev", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "Local developer", email: "dev@relay.local" }),
});

const me = await req("/api/me");
if (!me.res.ok) throw new Error(`me failed: ${JSON.stringify(me.data)}`);
if (typeof me.data.unreadNotifications !== "number") throw new Error("unreadNotifications missing");

const patched = await req("/api/projects/harbor", {
  method: "PATCH",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    description: "Harbor workspace used to verify Relay handoff and GitHub sync.",
    repoUrl: "https://github.com/ahmedGamalhamed/relay",
  }),
});
if (!patched.res.ok) throw new Error(`project patch failed: ${JSON.stringify(patched.data)}`);

const project = await req("/api/projects/harbor");
if (project.data.project?.description !== "Harbor workspace used to verify Relay handoff and GitHub sync.") {
  throw new Error("project description did not persist");
}
if (project.data.project?.repoUrl !== "https://github.com/ahmedGamalhamed/relay") {
  throw new Error("project repo URL did not persist");
}

const github = await req("/api/projects/harbor/github");
if (!github.res.ok) throw new Error(`github sync failed: ${JSON.stringify(github.data)}`);
if (github.data.repo?.fullName !== "ahmedGamalhamed/relay") {
  throw new Error(`unexpected github repo: ${JSON.stringify(github.data.repo)}`);
}
if (!Array.isArray(github.data.branches) || !Array.isArray(github.data.pulls) || !Array.isArray(github.data.issues)) {
  throw new Error("github overview missing lists");
}

const created = await req("/api/work", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    projectId: project.data.project.id,
    type: "task",
    title: "Gap close handoff check",
    status: "inbox",
  }),
});
if (!created.res.ok) throw new Error(`work create failed: ${JSON.stringify(created.data)}`);

const handoff = await req(`/api/work/${created.data.id}/handoff`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    summary: "Saved a full handoff",
    nextAction: "Open the GitHub tab",
    resumeInstructions: "Continue from the remaining list",
    done: ["project description"],
    remaining: ["browser check"],
    filesTouched: ["apps/web/src/components/RelayApp.tsx"],
    decisions: ["keep invite links copyable"],
    blockers: [],
    gitBranch: "main",
    gitCommit: "gap-close",
  }),
});
if (!handoff.res.ok) throw new Error(`handoff failed: ${JSON.stringify(handoff.data)}`);

const work = await req(`/api/work/${created.data.id}`);
const latest = work.data.latestHandoff;
if (latest?.gitBranch !== "main" || latest?.remaining?.[0] !== "browser check") {
  throw new Error(`handoff fields missing: ${JSON.stringify(latest)}`);
}

const invite = await req("/api/invites", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: `gap-invite-${Date.now()}@relay.local` }),
});
if (!invite.res.ok) throw new Error(`invite failed: ${JSON.stringify(invite.data)}`);
if (invite.data.emailed !== false) throw new Error("invite should report emailed=false without EMAIL_FROM");
if (!invite.data.url) throw new Error("invite url missing");

const portal = await req("/api/billing/portal", { method: "POST" });
if (portal.res.ok) throw new Error("portal should fail without a Paddle API key or customer");
if (!portal.data.error) throw new Error("portal error missing");

const home = await req("/api/home");
if (!Array.isArray(home.data.inFlight)) throw new Error("home inFlight missing");

console.log(JSON.stringify({
  unreadNotifications: me.data.unreadNotifications,
  github: {
    repo: github.data.repo.fullName,
    branches: github.data.branches.length,
    pulls: github.data.pulls.length,
    issues: github.data.issues.length,
  },
  handoff: { gitBranch: latest.gitBranch, remaining: latest.remaining },
  inviteEmailed: invite.data.emailed,
  portalError: portal.data.error,
  paid: me.data.billing?.paid,
}, null, 2));
