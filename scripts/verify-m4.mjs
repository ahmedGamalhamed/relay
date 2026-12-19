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

async function mcp(token, method, params) {
  const res = await fetch("http://localhost:4321/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return res.json();
}

await req("/api/auth/dev", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "Local developer", email: "dev@relay.local" }),
});
const token = await req("/api/tokens", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "verify-m4" }),
});
const project = await req("/api/projects", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "Agent Loop" }),
});
const work = await req("/api/work", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ projectId: project.data.id, type: "task", title: "Resume billing from handoff", status: "next" }),
});

const tools = await mcp(token.data.token, "tools/list");
const claimed = await mcp(token.data.token, "tools/call", {
  name: "claim_work",
  arguments: { id: work.data.id, agent: "grok", machine: "pc-a", accountHint: "acct-1" },
});
const blockedClaim = await mcp(token.data.token, "tools/call", {
  name: "claim_work",
  arguments: { id: work.data.id, agent: "claude", machine: "pc-b" },
});
const handoff = await mcp(token.data.token, "tools/call", {
  name: "leave_handoff",
  arguments: {
    id: work.data.id,
    summary: "Webhook tests paused",
    nextAction: "Re-run signature checks",
    resumeInstructions: "Start from scripts/verify-paddle.mjs",
    agent: "grok",
    machine: "pc-a",
  },
});
const resumed = await mcp(token.data.token, "tools/call", {
  name: "resume_work",
  arguments: { id: work.data.id, agent: "codex", machine: "pc-b", accountHint: "acct-2" },
});
const detail = await req(`/api/work/${work.data.id}`);

function text(result) {
  return result.result?.content?.[0]?.text || "";
}

console.log(JSON.stringify({
  hasResumeTool: tools.result.tools.some((tool) => tool.name === "resume_work"),
  claimed: !claimed.result?.isError,
  secondClaimBlocked: Boolean(blockedClaim.result?.isError),
  handoffSaved: !handoff.result?.isError,
  resumedFromHandoff: text(resumed).includes("Re-run signature checks"),
  lastMachine: detail.data.lastSession?.machine,
  lastAgent: detail.data.lastSession?.actorName,
}, null, 2));
