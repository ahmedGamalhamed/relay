import { useEffect, useRef, useState } from "react";
import { Button, LinkButton } from "../../components/ui/Button";
import { Code, CopyButton } from "../../components/ui/CodeBox";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { track } from "../../lib/analytics";
import { ALLOW_IN_CLAUDE_CODE, connectCommands, connectPrompts, pluginNeeds, signInCommands } from "../../lib/commands";
import { api, useAction, useWorkspace } from "../api";
import { PageHead } from "../parts";

type Connection = { id: string; clientName: string | null; machine: string | null; lastUsedAt: string | null };
type TokenRow = Connection & { userId: string; oauthClientId: string | null; createdAt: number };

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

/** An agent this person connected by signing in since the page opened, once it has made a call. */
async function findSignedIn(userId: string, since: number): Promise<Connection | null> {
  const rows = await api<TokenRow[]>("tokens");
  return rows.find((row) => row.oauthClientId && row.userId === userId && row.createdAt >= since && (row.clientName || row.lastUsedAt)) ?? null;
}

const InlineCode = ({ children }: { children: string }) => <code className="rounded bg-raised px-1.5 py-0.5 font-mono text-[0.92em] text-fg">{children}</code>;

/** A command in a box, with its own copy button. */
function Command({ text }: { text: string }) {
  return (
    <div className="mt-2 flex items-start gap-2 rounded-lg border border-line">
      <div className="min-w-0 flex-1"><Code>{text}</Code></div>
      <div className="p-1"><CopyButton text={text} /></div>
    </div>
  );
}

export default function ConnectScreen({ gate = false, onSkip }: { gate?: boolean; onSkip?: () => void }) {
  const { me, refresh } = useWorkspace();
  // Compared with the server's clock, so it allows for a computer clock that runs a few minutes fast.
  const [openedAt] = useState(() => Date.now() - 5 * 60 * 1000);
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
        let next = await api<Connection>(`tokens/${token.id}`);
        const pasted = Boolean(next.clientName || next.lastUsedAt);
        // Signed in instead of pasting: the token above stays unused, and the next visit takes it back.
        if (!pasted) next = (await findSignedIn(me.user.id, openedAt)) ?? next;
        if (stopped) return;
        setConnection(next);
        if (next.clientName || next.lastUsedAt) {
          if (pasted) sessionStorage.removeItem(STORED_TOKEN); // In use now, so it must never be deleted.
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const mcpUrl = `${window.location.origin}/mcp`;
  const commands = token ? connectCommands(mcpUrl, token.value) : null;
  const prompts = token ? connectPrompts(mcpUrl, token.value) : null;
  const signIn = signInCommands(mcpUrl);
  const agents = commands && prompts
    ? [
        {
          name: "Claude Code",
          prompt: prompts.claude,
          command: commands.claudePlugin,
          by: `Or run these in a terminal yourself. The plugin needs ${pluginNeeds}.`,
          more: (
            <>
              <p className="mt-4">Once both commands worked, if you added Versolle before, remove the old server so that Claude Code uses the plugin's connection:</p>
              <Command text={commands.removeOld} />
              <p className="mt-2">Permission rules for <InlineCode>mcp__relay</InlineCode> no longer match: rename them to <InlineCode>mcp__plugin_versolle_relay</InlineCode>.</p>
              <p className="mt-4">To get fixes and improvements without reinstalling, type <InlineCode>/plugin</InlineCode> in Claude Code, open Marketplaces, choose versolle and turn on auto-update.</p>
              <p className="mt-4">No Node.js, or an older Claude Code? Run this instead. You get the memory and tasks, without automatic handoffs or proof of passed checks.</p>
              <Command key={commands.claude} text={commands.claude} />
            </>
          ),
          start: "Then start a session in a repo. In a repo that Versolle doesn't know yet, ask Claude to track the work there, and it creates the project.",
          after: "After this, a session in a repo that has a project starts with what earlier sessions learned and records its progress. A new repo gets its project when you ask Claude to track work there.",
          gets: "With the plugin, a new session on any computer also picks up where the last one stopped, even after a crash or a usage limit, and finished work shows whether your checks passed on the code as it was when it was marked built.",
          sends: <>From a repo you haven't added, the plugin reports only that a session started: the repo's address, your computer's name and a few technical ids. Once a session has a project, it also reports the branch, commits, file names and checks. These reports never contain code or command output. <a className="text-fg underline decoration-faint underline-offset-4 hover:decoration-fg" href="/docs#plugin-privacy">What it sends</a>. <a className="text-fg underline decoration-faint underline-offset-4 hover:decoration-fg" href="/docs#plugin-off">Turn it off in one repo</a>.</>,
          signIn: {
            by: "Run this in a terminal once on each computer:",
            command: signIn.claude,
            then: <>Then type <InlineCode>/mcp</InlineCode> in Claude Code, pick relay and choose Authenticate.</>,
            lacks: "Signing in gives you the memory and tasks, without automatic handoffs or proof of passed checks. For those, use the prompt above.",
          },
        },
        {
          name: "Codex",
          prompt: prompts.codex,
          command: commands.codex,
          by: "Or paste this into ~/.codex/config.toml yourself:",
          more: null,
          start: "Then start a session in any repo. Your agent creates its project the first time.",
          after: "After this, every session in every repo finds its project, reads what earlier sessions learned and records its progress. You don't set anything up.",
          gets: null,
          sends: null,
          signIn: {
            by: "Paste this into ~/.codex/config.toml once on each computer:",
            command: signIn.codex,
            then: <>Then run <InlineCode>{signIn.codexLogin}</InlineCode> in a terminal.</>,
            lacks: null,
          },
        },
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
            <Command key={agent.command} text={agent.command} />
            {agent.more}
            <p className="mt-4">{agent.start}</p>
          </details>
          <details className="border-t border-line px-5 py-3 text-sm text-muted">
            <summary className="cursor-pointer hover:text-fg">Sign in instead, with no token to copy or keep safe</summary>
            {agent.signIn.lacks && <p className="mt-3">{agent.signIn.lacks}</p>}
            <p className="mt-3">{agent.signIn.by}</p>
            <Command key={agent.signIn.command} text={agent.signIn.command} />
            <p className="mt-2">{agent.signIn.then} Approve it on the page that opens. Your agent renews its own access from then on, and you can disconnect it in Settings.</p>
            <p className="mt-4">In claude.ai, or another app that adds a server by its address, add this address and sign in when it asks:</p>
            <Command text={mcpUrl} />
          </details>
        </div>
      )}
      {agent?.name === "Claude Code" && (
        <section aria-labelledby="always-allow" className="mt-4 rounded-xl border border-line bg-surface px-5 py-4 text-sm leading-relaxed text-muted">
          <h2 id="always-allow" className="font-medium text-fg">Always allow Versolle</h2>
          <p className="mt-1">Claude asks before it uses Versolle until you allow it. To stop the questions in every session, put this in <InlineCode>~/.claude/settings.json</InlineCode>:</p>
          <Command text={ALLOW_IN_CLAUDE_CODE} />
          <p className="mt-2">If that file already has settings, keep them and add only the <InlineCode>permissions</InlineCode> part.</p>
          <p className="mt-2">Connected in claude.ai instead? Open Customize, then Connectors, choose Versolle and set Tool permissions to Always allow.</p>
          <p className="mt-2"><a href="/docs#always-allow" className="text-fg underline decoration-faint underline-offset-4 hover:decoration-fg">See what this allows</a></p>
        </section>
      )}
      {agent && <p className="mt-4 text-sm leading-relaxed text-muted">{agent.after} {agent.gets}</p>}
      {agent?.sends && <p className="mt-3 text-sm leading-relaxed text-muted">{agent.sends}</p>}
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
