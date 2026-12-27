// Whether a task's checks passed, above its handoff.
import { Link } from "react-router";
import { readProof, type Proof } from "../../lib/proof";
import { capitalize, isDone, mergeWords, reasonWords, verdictWords } from "../logic";
import { Checks, Panel, useSays } from "../parts";
import type { Handoff, WorkItem } from "../types";

/** `checks` are those of a task that isn't built yet. A built one has them in its proof, with the verdict. */
export function ProofPanel({ item, checks, handoff }: { item: WorkItem; checks: Proof["checks"]; handoff: Handoff | null }) {
  const says = useSays();
  if (!isDone(item.status)) {
    if (!checks.length) return null;
    return (
      <Panel title="Checks so far">
        <Checks checks={checks} />
        <p className="mt-4 text-[13px] text-muted">When this task is marked built, Versolle decides whether they prove it.</p>
      </Panel>
    );
  }

  const proof = readProof(item.proof);
  const verdict = proof?.verdict ?? "none";
  const moved = mergeWords(item);
  // An automatic handoff has no words of the agent's own.
  const words = verdict === "unverified" && handoff?.facts && !handoff.automatic ? handoff : null;
  return (
    <Panel title={<>{capitalize(item.status)} · <span className={verdict === "verified" ? "text-ok" : ""}>{verdictWords(item)}</span></>}>
      <div className="grid gap-3.5 text-sm">
        {proof && verdict !== "none"
          ? <p className="wrap-anywhere">{reasonWords(proof, item.builtBy)}</p>
          : <p className="text-muted">No checks were recorded for this task. With the <Link to="/app/connect" className="text-fg underline underline-offset-4">Claude Code plugin</Link>, a task shows whether its tests passed.</p>}
        {!!proof?.checks.length && <Checks checks={proof.checks} />}
        {words && <p className="wrap-anywhere"><span className="text-muted">{says(words)}:</span> “{words.summary}”</p>}
        {proof?.rerun && (
          <p className="wrap-anywhere text-muted">Next, ask an agent with the plugin to claim this task, get <code className="font-mono text-[12.5px] text-fg">{proof.rerun}</code> to pass and mark it built again{item.status === "released" && ", then release it"}.</p>
        )}
        {moved && <p className="text-muted">{moved}</p>}
        {item.builtBy && <p className="wrap-anywhere text-muted">Marked built by {item.builtBy}</p>}
      </div>
    </Panel>
  );
}
