import { useEffect, useRef, useState } from "react";
import { Button, LinkButton } from "../../components/ui/Button";
import { Code, CopyButton } from "../../components/ui/CodeBox";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { track } from "../../lib/analytics";
import { connectCommands, connectPrompts } from "../../lib/commands";
import { api, useAction, useWorkspace } from "../api";
import { PageHead } from "../parts";

type Connection = { id: string; clientName: string | null; machine: string | null; lastUsedAt: string | null };

const WAITING_MS = 3000;
const CONNECTED_MS = 5000;
const CONNECTED_FOR_MS = 10 * 60 * 1000;

/** One command with a fresh token already in it, and a live sign that the agent used it. */
const STORED_TOKEN = "versolle.connectToken";

/** Takes back the connect token an earlier visit left unused, so visits don't pile up live tokens. */
async function dropUnusedToken() {
  const old = sessionStorage.getItem(STORED_TOKEN);
  if (!old) return;
  sessionStorage.removeItem(STORED_TOKEN);
  try {
    const seen = await api<Connection>(`tokens/${old}`);
    if (seen.clientName || seen.lastUsedAt) return; // Used: it belongs to a working agent.
    await api(`tokens/${old}`, { method: "DELETE" });
  } catch {
    // Already gone (404) or not ours to delete. Either way there is nothing to clean up.
  }
}

export default function ConnectScreen({ gate = false, onSkip }: { gate?: boolean; onSkip?: () => void }) {
  const { refresh } = useWorkspace();
  const { run, error } = useAction();
  const [token, setToken] = useState<{ id: string; value: string } | null>(null);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [active, setActive] = useState(0);
  const started = useRef(false);

  // StrictMode runs this twice on mount; the ref keeps it to one token.
  const create = () =>
    run(async () => {
      await dropUnusedToken();
      const day = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short" });
      const made = await api<{ id: string; token: string }>("tokens", { method: "POST", body: { name: `Connect · ${day}` } });
      sessionStorage.setItem(STORED_TOKEN, made.id);
      setToken({ id: made.id, value: made.token });
    });
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void create();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connected = Boolean(connection?.clientName || connection?.lastUsedAt);
  const reported = useRef(false);
  useEffect(() => {
    if (!connected || reported.current) return;
    reported.current = true;
    track("agent_connected", { agent: connection?.clientName || "unknown" });
  }, [connected, connection?.clientName]);
  useEffect(() => {
    if (!token) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let connectedSince = 0;
    const poll = async () => {
      let delay = WAITING_MS;
      try {
        const next = await api<Connection>(`tokens/${token.id}`);
        if (stopped) return;
        setConnection(next);
        if (next.clientName || next.lastUsedAt) {
          sessionStorage.removeItem(STORED_TOKEN); // In use now, so it must never be deleted.
          connectedSince ||= Date.now();
          if (Date.now() - connectedSince > CONNECTED_FOR_MS || next.machine) return; // Nothing more to learn.
          delay = CONNECTED_MS;
        }
      } catch {
        // A missed poll is not worth an error. The next one tries again.
      }
      if (!stopped) timer = setTimeout(poll, delay);
    };
    timer = setTimeout(poll, WAITING_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [token]);

  const mcpUrl = `${window.location.origin}/mcp`;
  const commands = token ? connectCommands(mcpUrl, token.value) : null;
  const prompts = token ? connectPrompts(mcpUrl, token.value) : null;
  const agents = commands && prompts
    ? [
        { name: "Claude Code", prompt: prompts.claude, command: commands.claude, by: "Or run this in a terminal yourself:" },
        { name: "Codex", prompt: prompts.codex, command: commands.codex, by: "Or paste this into ~/.codex/config.toml yourself:" },
      ]
    : [];
  const agent = agents[active];
  const who = connection?.clientName || "Your agent";
  const status = !connected ? "Waiting for your agent…" : connection?.machine ? `${who} connected from ${connection.machine}` : `${who} connected`;

  return (
    <div className="max-w-[720px]">
      <PageHead title="Connect your coding agent" note="Paste this into your agent once on each computer, in any repo. It installs Versolle for every repo and creates the project for the one you're in." />
      <ErrorNote message={error} retry={() => void create()} className="mb-6" />
      {!token && !error && <Loading what="your command" />}
      {agent && (
        <div className="overflow-hidden rounded-xl border border-line bg-surface">
          <div className="flex items-center justify-between border-b border-line px-2">
            <div role="group" aria-label="Choose your agent" className="flex">
              {agents.map((item, index) => (
                <button key={item.name} type="button" aria-pressed={index === active} onClick={() => setActive(index)}
                  className={`-mb-px min-h-12 cursor-pointer border-b px-3 text-sm transition-colors ${index === active ? "border-fg text-fg" : "border-transparent text-muted hover:text-fg"}`}>{item.name}</button>
              ))}
            </div>
            <CopyButton key={agent.name} text={agent.prompt} label="Copy prompt" />
          </div>
          <div className="max-h-72 overflow-y-auto"><Code>{agent.prompt}</Code></div>
          <details className="border-t border-line px-5 py-3 text-sm text-muted">
            <summary className="cursor-pointer hover:text-fg">Install it without the agent</summary>
            <p className="mt-3">{agent.by}</p>
            <div className="mt-2 flex items-start gap-2 rounded-lg border border-line">
              <div className="min-w-0 flex-1"><Code>{agent.command}</Code></div>
              <div className="p-1"><CopyButton key={agent.name} text={agent.command} /></div>
            </div>
            <p className="mt-2">Then start a session in any repo. Your agent creates its project the first time.</p>
          </details>
        </div>
      )}
      <p className="mt-4 text-sm leading-relaxed text-muted">After this, every session in every repo finds its project, reads what earlier sessions learned and records its progress. You don't set anything up.</p>
      {token && (
        <p role="status" className={`mt-6 flex items-center gap-2.5 text-sm ${connected ? "text-fg" : "text-muted"}`}>
          <span aria-hidden className={`size-2 rounded-full ${connected ? "bg-ok" : "animate-pulse bg-faint"}`} />
          {status}
        </p>
      )}
      {gate && !connected && onSkip && (
        <p className="mt-4"><button type="button" onClick={onSkip} className="min-h-9 cursor-pointer text-sm text-muted underline decoration-faint underline-offset-4 hover:text-fg hover:decoration-fg">Skip for now</button></p>
      )}
      {connected && (
        <div className="mt-6">
          {gate ? <Button size="large" onClick={() => void refresh()}>Go to your workspace</Button> : <LinkButton href="/app">Go to your workspace</LinkButton>}
        </div>
      )}
    </div>
  );
}
