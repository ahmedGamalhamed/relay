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
  const data = await res.json();
  if (!res.ok) throw new Error(`${path} ${res.status} ${JSON.stringify(data)}`);
  return data;
}

await req("/api/auth/dev", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "Local developer", email: "dev@relay.local" }),
});
const me = await req("/api/me");
const project = await req("/api/projects/harbor");
const item = project.items[0];
await req(`/api/work/${item.id}`, {
  method: "PATCH",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ assigneeId: me.user.id, priority: "high" }),
});
const search = await req("/api/search?q=billing");
const filtered = await req(`/api/work?assigneeId=${me.user.id}&priority=high`);
const refreshed = await req("/api/projects/harbor");
console.log(JSON.stringify({
  assigned: refreshed.items.find((entry) => entry.id === item.id)?.assigneeId === me.user.id,
  handoffOnCard: Boolean(refreshed.items.find((entry) => entry.latestHandoff)?.latestHandoff?.summary),
  searchHits: search.length,
  filtered: filtered.length,
}, null, 2));
