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
  const { res, data } = await req("/api/auth/dev", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, email, next: "/app" }),
  });
  if (!res.ok) throw new Error(`login failed ${res.status} ${JSON.stringify(data)}`);
}

const config = await req("/api/auth/config");
const github = await fetch("http://localhost:4321/api/auth/github");
await login("Local developer", "dev@relay.local");
const owner = await req("/api/me");
const invite = await req("/api/invites", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "teammate@relay.local" }),
});
if (!invite.res.ok) throw new Error(`invite failed ${JSON.stringify(invite.data)}`);
const token = invite.data.url.split("/invite/")[1];
jar.clear();
const preview = await req(`/api/invites/${token}`);
await login("Teammate", "teammate@relay.local");
const accepted = await req(`/api/invites/${token}/accept`, { method: "POST" });
const teammate = await req("/api/me");
console.log(JSON.stringify({
  githubConfigured: config.data.github,
  devLogin: config.data.devLogin,
  githubUnconfigured: github.status === 400,
  previewWorkspace: preview.data.workspaceName,
  accepted: accepted.res.ok,
  joinedWorkspace: teammate.data.workspace?.id === owner.data.workspace?.id,
  memberCount: teammate.data.members?.length,
}, null, 2));
