// A team's board and its Triage. With one team these are the workspace's own, so then neither says "team".
import { useEffect, useState } from "react";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { Button, buttonClass, touch } from "../../components/ui/Button";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { useApi, useWorkspace } from "../api";
import { Board, Filters, NO_FILTER, passes, useBoard } from "../Board";
import { boardColumns, boardPath, closedOf, isMissing, SAME_PAGE, teamState, yourTeams, type BoardColumn } from "../logic";
import { CaptureDialog } from "../Overlays";
import { Missing, PageHead, useKeptFocus, WorkList } from "../parts";
import type { TeamData, TriageData } from "../types";
import { followUpActions, TriageOff } from "./lists";

/** The sidebar and the forms take teams from `me`, which doesn't refresh by itself. Asks once for each change that this page shows. */
function useKnownTeam(data: TeamData | TriageData | null) {
  const { me, refresh } = useWorkspace();
  const known = me.teams.find(({ id }) => id === data?.team.id);
  const columns = data && "columns" in data ? data.columns : undefined;
  const inSidebar = yourTeams(me.teams).some(({ id }) => id === data?.team.id);
  const waiting = inSidebar ? data!.items.filter(({ status }) => status === "inbox").length : 0;
  const shown = data && teamState(data.team, data.team.triage ? waiting : 0, columns);
  useEffect(() => {
    if (shown && shown !== (known && teamState(known, known.inTriage, columns && me.columns))) void refresh();
  }, [shown]);
}

/** The same page at the team's key of today. One it had before still leads here. */
export function ToKey({ path }: { path: string }) {
  const { search, hash } = useLocation();
  return <Navigate replace state={SAME_PAGE} to={path + search + hash} />;
}

export default function TeamScreen() {
  const { key = "" } = useParams();
  return <TeamBoard key={key} teamKey={key} />;
}

function TeamBoard({ teamKey }: { teamKey: string }) {
  const { me } = useWorkspace();
  const { data, error, reload, moveError, ...board } = useBoard<TeamData>(`teams/${encodeURIComponent(teamKey)}`);
  useKnownTeam(data);
  useKeptFocus();
  const [adding, setAdding] = useState<BoardColumn | null>(null); // The column it goes to.
  const [filter, setFilter] = useState(NO_FILTER);
  if (isMissing(error)) return <Missing title="There's no board at this address"><p>It may be in another workspace.</p></Missing>;
  if (!data) return error ? <ErrorNote message={error.message} retry={reload} /> : <Loading what="board" />;
  const { team } = data;
  // Not while something is being typed: the new address opens the page anew.
  if (team.key !== teamKey && !adding) return <ToKey path={boardPath(team)} />;
  const columns = boardColumns([team], data.columns);
  return (
    <>
      <PageHead title={me.teams.length > 1 ? team.name : "Board"}>
        <Link to={`/app/settings/teams/${team.key}`} className={`${buttonClass("quiet", "small")} ${touch}`}>Edit columns</Link>
      </PageHead>
      <ErrorNote message={error?.message} retry={reload} className="mb-6" />
      <Filters filter={filter} onChange={setFilter}>
        <Button className="ml-auto" onClick={() => setAdding(columns.find(({ status }) => status === "backlog")!)}>Add work</Button>
      </Filters>
      <ErrorNote message={moveError} className="mb-5" />
      <Board {...board} columns={columns} items={data.items.filter((item) => passes(item, filter))} all={data.items} closed={closedOf(data, columns)} onAdd={setAdding} />
      {adding && <CaptureDialog adding="work" teamId={team.id} column={adding} onClose={() => setAdding(null)} />}
    </>
  );
}

export function TriageScreen() {
  const { key = "" } = useParams();
  return <TeamTriage key={key} teamKey={key} />;
}

function TeamTriage({ teamKey }: { teamKey: string }) {
  const { me } = useWorkspace();
  const { data, error, reload } = useApi<TriageData>(`teams/${encodeURIComponent(teamKey)}/triage`, { live: true });
  useKnownTeam(data);
  useKeptFocus();
  if (isMissing(error)) return <Missing title="There's no Triage at this address"><p>It may be in another workspace.</p></Missing>;
  if (!data) return error ? <ErrorNote message={error.message} retry={reload} /> : <Loading what="triage" />;
  const { team, items } = data;
  if (team.key !== teamKey) return <ToKey path={`${boardPath(team)}/triage`} />;
  return (
    <>
      <PageHead title="Triage" note={me.teams.length > 1 ? `New work for ${team.name} that hasn't been sorted yet.` : "New work that hasn't been sorted yet."} />
      <ErrorNote message={error?.message} retry={reload} className="mb-6" />
      {team.triage || items.length ? <WorkList items={items} empty="Nothing to sort" actions={followUpActions} /> : <TriageOff teamKey={team.key} />}
    </>
  );
}
