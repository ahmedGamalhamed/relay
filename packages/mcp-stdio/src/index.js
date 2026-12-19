#!/usr/bin/env node
const url = process.env.RELAY_MCP_URL || "http://localhost:4321/mcp";
const token = process.env.RELAY_TOKEN;

if (!token) {
  console.error("RELAY_TOKEN is required");
  process.exit(1);
}

let buffer = Buffer.alloc(0);

function send(message) {
  const json = JSON.stringify(message);
  const payload = Buffer.from(json, "utf8");
  process.stdout.write(`Content-Length: ${payload.length}\r\n\r\n`);
  process.stdout.write(payload);
}

async function forward(message) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(message),
  });
  if (response.status === 202 || response.status === 204) return;
  const text = await response.text();
  if (!text) return;
  send(JSON.parse(text));
}

function consume() {
  while (true) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) {
      const newline = buffer.indexOf("\n");
      if (newline !== -1 && !buffer.slice(0, newline).toString("utf8").toLowerCase().includes("content-length")) {
        const line = buffer.slice(0, newline).toString("utf8").trim();
        buffer = buffer.slice(newline + 1);
        if (line) forward(JSON.parse(line)).catch((error) => console.error(error));
        continue;
      }
      return;
    }
    const header = buffer.slice(0, headerEnd).toString("utf8");
    const match = header.match(/Content-Length:\s*(\d+)/i);
    if (!match) {
      buffer = buffer.slice(headerEnd + 4);
      continue;
    }
    const length = Number(match[1]);
    const start = headerEnd + 4;
    if (buffer.length < start + length) return;
    const body = buffer.slice(start, start + length).toString("utf8");
    buffer = buffer.slice(start + length);
    forward(JSON.parse(body)).catch((error) => console.error(error));
  }
}

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  consume();
});
