// Fills an empty workspace with the sample data that directory reviewers test with. The prompts they try are in
// packages/openai-plugin/.codex-plugin/plugin.json, and docs/plugin-directories.md says when to run this:
//   RELAY_TOKEN=rly_... node scripts/seed-review-workspace.mjs
import { pathToFileURL } from "node:url";

const repo = "tea-shop";

/** `call` runs one MCP tool and gives its reply as data. */
export async function seed(call) {
  const repos = await call("list_projects", {});
  if (JSON.stringify(repos).includes(`"${repo}"`)) throw new Error(`This workspace already has ${repo}. Wipe it in Settings first to start again.`);
  const agent = "Codex";
  await call("create_project", { name: repo, description: "A small online shop that sells tea", agent });
  await call("write_context", {
    scope: "repo", repo, agent, title: "Stack",
    body: "tea-shop is a small online shop: a web app with a SQLite database. Products, orders and customers each have one table. Start it with `pnpm dev`.",
  });
  await call("add_rule", { scope: "repo", repo, agent, title: "Prices are stored in cents", body: "Store every price as a whole number of cents, and format it only when it is shown." });
  await call("save_note", { scope: "repo", repo, agent, title: "Tests need Node 22", body: "`pnpm test` fails on Node 20, because the database module needs Node 22." });

  const task = (title, body, priority, status) => call("create_work", { type: "task", repo, agent, title, body, priority, status });
  await task("Show delivery dates at checkout", "Show the earliest delivery date for each delivery option.", "medium", "next");
  const payment = await task("Choose a payment provider", "Checkout can't be finished without one.", "high", "backlog");
  await call("block_work", { id: payment.id, agent, reason: "A person has to choose between the two payment providers we compared. Both work with the shop." });
  const upload = await task("Import products from a CSV file", "The shop owner uploads a CSV file, and its products are added to the shop.", "high", "next");
  await call("claim_work", { id: upload.id, agent });
  await call("leave_handoff", {
    id: upload.id, agent, status: "next",
    summary: "The CSV file is read and every row is checked. Nothing is saved yet.",
    done: ["Read the file", "Check each row for a name, a price and a stock count"],
    remaining: ["Save the products", "Show the rows that were skipped, and why"],
    decisions: ["Rows with a mistake are skipped, so one bad row doesn't stop the import"],
    nextAction: "Save the valid rows in batches of 100.",
  });
}

function connect(url, token) {
  return async (name, args) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const body = await response.json();
    const text = body.result?.content?.[0]?.text;
    if (!response.ok || body.error || body.result?.isError) throw new Error(`${name}: ${body.error?.message ?? body.error ?? text ?? response.status}`);
    return JSON.parse(text);
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = process.env.RELAY_TOKEN;
  if (!token) {
    console.error("Set RELAY_TOKEN to a full-access token of the review account's workspace.");
    process.exit(1);
  }
  await seed(connect(process.env.RELAY_MCP_URL || "https://versolle.com/mcp", token));
  console.log(`Added ${repo} with its sample tasks, notes, rule and handoff.`);
}
