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
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

async function login(name, email) {
  jar.clear();
  const result = await req("/api/auth/dev", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, email }),
  });
  if (!result.res.ok) throw new Error("login failed");
}

await login("Local developer", "dev@relay.local");
const owner = await req("/api/me");
const teammateMember = owner.data.members.find((member) => member.user?.email === "browser-teammate@relay.local");
const project = await req("/api/projects", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "Team Board" }),
});
const work = await req("/api/work", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ projectId: project.data.id, type: "task", title: "Assign this to a teammate" }),
});
await req(`/api/work/${work.data.id}`, {
  method: "PATCH",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ assigneeId: teammateMember.user.id }),
});
const detail = await req(`/api/work/${work.data.id}`);

await login("Browser teammate", "browser-teammate@relay.local");
const switched = await req("/api/workspaces/switch", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ workspaceId: owner.data.workspace.id }),
});
const teammate = await req("/api/me");
const inviteDenied = await req("/api/invites", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "nobody@relay.local" }),
});
const assigned = await req(`/api/work?assigneeId=${teammate.data.user.id}`);

console.log(JSON.stringify({
  assigned: detail.data.item.assigneeId === teammateMember.user.id,
  activityKinds: detail.data.activity.map((entry) => entry.kind),
  switched: switched.res.ok,
  teammateWorkspace: teammate.data.workspace.id === owner.data.workspace.id,
  teammateRole: teammate.data.user.role,
  inviteDenied: inviteDenied.res.status === 403,
  teammateSeesAssigned: assigned.data.some((item) => item.id === work.data.id),
}, null, 2));
