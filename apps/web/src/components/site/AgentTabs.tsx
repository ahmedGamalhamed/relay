import { useState } from "react";
import { connectCommands, pluginNeeds } from "../../lib/commands";
import { Code, CopyButton } from "../ui/CodeBox";

export default function AgentTabs({ mcpUrl }: { mcpUrl: string }) {
  const commands = connectCommands(mcpUrl);
  const agents = [
    { name: "Claude Code", command: commands.claudePlugin, note: <>Put your token in place of rly_... The plugin needs {pluginNeeds}. <a className="text-fg underline decoration-faint underline-offset-4 hover:decoration-fg" href="/docs#claude-code">Connect without it</a>.</> },
    { name: "Codex", command: commands.codex, note: "Paste into ~/.codex/config.toml, with your token in place of rly_..." },
  ];
  const [active, setActive] = useState(0);
  const agent = agents[active];
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-window">
      <div className="flex items-center justify-between border-b border-line px-2">
        <div role="group" aria-label="Choose your agent" className="flex">
          {agents.map((item, index) => (
            <button key={item.name} type="button" aria-pressed={index === active} onClick={() => setActive(index)}
              className={`-mb-px min-h-12 cursor-pointer border-b px-3 text-sm transition-colors ${index === active ? "border-fg text-fg" : "border-transparent text-muted hover:text-fg"}`}>{item.name}</button>
          ))}
        </div>
        <CopyButton key={agent.name} text={agent.command} />
      </div>
      <Code>{agent.command}</Code>
      <p className="border-t border-line px-5 py-3 text-sm text-muted">{agent.note}</p>
    </div>
  );
}
