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
  await req("/api/auth/dev", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, email }),
  });
}

await login("Local developer", "dev@relay.local");
const owner = await req("/api/me");
const teammate = owner.data.members.find((member) => member.user?.email === "browser-teammate@relay.local");
const project = await req("/api/projects/harbor", {
  method: "PATCH",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ repoUrl: "https://github.com/relay/harbor" }),
});
const work = await req("/api/work", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    projectId: (await req("/api/projects/harbor")).data.project.id,
    type: "task",
    title: "Notify the teammate",
  }),
});
await req(`/api/work/${work.data.id}`, {
  method: "PATCH",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ assigneeId: teammate.user.id }),
});

await login("Browser teammate", "browser-teammate@relay.local");
await req("/api/workspaces/switch", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ workspaceId: owner.data.workspace.id }),
});
const notes = await req("/api/notifications");
const harbor = await req("/api/projects/harbor");

console.log(JSON.stringify({
  repoSaved: harbor.data.project.repoUrl === "https://github.com/relay/harbor",
  notified: notes.data.some((row) => row.title === "Assigned to you" && row.body === "Notify the teammate"),
  patchOk: project.res.ok,
}, null, 2));
