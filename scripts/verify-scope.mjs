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
const project = await req("/api/projects", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "Scope Check" }),
});
const page = await req("/api/context", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ title: "Scoped", body: "project only", projectId: project.id }),
});
const rule = await req("/api/rules", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ title: "Scoped rule", body: "project only", projectId: project.id }),
});
console.log(JSON.stringify({ projectId: project.id, pageProjectId: page.projectId, ruleProjectId: rule.projectId }, null, 2));
