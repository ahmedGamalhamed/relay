const base = "http://localhost:4321";
const jar = new Map();

function storeCookies(res) {
  const raw = res.headers.getSetCookie?.() || [];
  for (const cookie of raw) {
    const [pair] = cookie.split(";");
    const idx = pair.indexOf("=");
    jar.set(pair.slice(0, idx), pair.slice(idx + 1));
  }
}

function cookieHeader() {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function req(path, init = {}) {
  const headers = { ...(init.headers || {}) };
  if (jar.size) headers.cookie = cookieHeader();
  const res = await fetch(`${base}${path}`, { ...init, headers });
  storeCookies(res);
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (!res.ok) {
    throw new Error(`${init.method || "GET"} ${path} -> ${res.status} ${text}`);
  }
  return data;
}

const login = await req("/api/auth/dev", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "Local developer", email: "dev@relay.local" }),
});
const me = await req("/api/me");
const project = await req("/api/projects", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "Relay", description: "Agent workspace" }),
});
await req("/api/context", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ title: "Stack", body: "Astro, React, Cloudflare", projectId: project.id }),
});
await req("/api/rules", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ title: "No silent stops", body: "Always leave a handoff", projectId: project.id }),
});
const issue = await req("/api/work", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    projectId: project.id,
    type: "issue",
    title: "Login cookie missing",
    status: "inbox",
    severity: "high",
  }),
});
const task = await req("/api/work", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    projectId: project.id,
    type: "task",
    title: "Ship handoff timeline",
    status: "next",
  }),
});
await req(`/api/work/${task.id}/claim`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ machine: "pc-1" }),
});
await req(`/api/work/${task.id}/handoff`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    summary: "Timeline UI started",
    nextAction: "Wire latest handoff",
    resumeInstructions: "Open WorkDetail and finish the timeline",
  }),
});
const detail = await req(`/api/work/${task.id}`);
const token = await req("/api/tokens", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "verify" }),
});

async function mcp(method, params, id = 1) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${token.token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`MCP ${method} -> ${res.status} ${JSON.stringify(data)}`);
  return data;
}

const init = await mcp("initialize", {
  protocolVersion: "2025-03-26",
  capabilities: {},
  clientInfo: { name: "verify", version: "0.0.1" },
});
const tools = await mcp("tools/list", {}, 2);
const brief = await mcp("tools/call", { name: "get_workspace_brief", arguments: { project: project.slug } }, 3);
const claimed = await mcp(
  "tools/call",
  { name: "claim_work", arguments: { id: issue.id, agent: "codex", machine: "pc-2", accountHint: "acct-b" } },
  4,
);
await mcp(
  "tools/call",
  { name: "update_progress", arguments: { id: issue.id, body: "Reproduced missing cookie", agent: "codex" } },
  5,
);
await mcp(
  "tools/call",
  {
    name: "leave_handoff",
    arguments: {
      id: issue.id,
      summary: "Cookie bug isolated",
      remaining: ["Patch Set-Cookie"],
      nextAction: "Fix cookie flags",
      resumeInstructions: "Start from auth.ts createSessionCookie",
      agent: "codex",
      machine: "pc-2",
    },
  },
  6,
);
const resumed = await mcp("tools/call", { name: "get_work", arguments: { id: issue.id } }, 7);

console.log(
  JSON.stringify(
    {
      login,
      workspace: me.workspace.name,
      project: project.slug,
      issue: issue.id,
      taskStatus: detail.item.status,
      handoffs: detail.handoffs.length,
      tokenPrefix: token.prefix,
      mcpServer: init.result.serverInfo.name,
      toolCount: tools.result.tools.length,
      briefRules: JSON.parse(brief.result.content[0].text).rules.length,
      claimed: JSON.parse(claimed.result.content[0].text).session.actorName,
      resumeSummary: JSON.parse(resumed.result.content[0].text).latestHandoff.summary,
    },
    null,
    2,
  ),
);
