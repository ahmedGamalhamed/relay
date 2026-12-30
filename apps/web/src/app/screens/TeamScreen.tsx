// A team's board and its Triage. With one team these are the workspace's own, so then neither says "team".
import { Columns3Cog } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { buttonClass, touch } from "../../components/ui/Button";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { useApi, useWorkspace } from "../api";
import { Board, fullScreen } from "../Board";
import { AskFirst } from "../board/AskFirst";
import { DisplayMenu } from "../board/DisplayMenu";
import { FilterBar } from "../board/FilterBar";
import { fromFilter } from "../board/filters";
import { NewTicketButton, type Start } from "../board/NewTicketButton";
import { prefsPage } from "../board/prefs";
import { useBoard } from "../board/useBoard";
import { useDisplay } from "../board/useDisplay";
import { useFilter } from "../board/useFilter";
import { useOpenTicket } from "../board/useOpenTicket";
import { GoneNote } from "../Leave";
import { boardColumns, boardError, boardPath, isMissing, SAME_PAGE, teamState, yourTeams } from "../logic";
import { CaptureDialog } from "../Overlays";
import { Missing, PageHead, useGone, useKeptFocus, useOpenedIn, WorkList } from "../parts";
import type { Column, TeamAround, TriageData } from "../types";
import { hasUnsaved } from "../unsaved";
import { followUpActions, TriageOff } from "./lists";

/** The sidebar and the forms take teams from `me`, which doesn't refresh by itself. Asks once for each change that this page shows. */
function useKnownTeam(page: { team: TriageData["team"]; items: { status: string }[]; columns?: Column[] } | null) {
  const { me, refreshMe } = useWorkspace();
  const known = me.teams.find(({ id }) => id === page?.team.id);
  const columns = page?.columns;
  const inSidebar = yourTeams(me.teams).some(({ id }) => id === page?.team.id);
  const waiting = inSidebar ? page!.items.filter(({ status }) => status === "inbox").length : 0;
  const shown = page && teamState(page.team, page.team.triage ? waiting : 0, columns);
  useEffect(() => {
    if (shown && shown !== (known && teamState(known, known.inTriage, columns && me.columns))) void refreshMe();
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
  const beside = useOpenTicket();
  const filter = useFilter();
  const [busy, setBusy] = useState(false);
  const around = useApi<TeamAround>(`teams/${encodeURIComponent(teamKey)}?items=0`, { paused: busy });
  const { board, error: boardFailed, reload, ahead, isSaving: _, question, again, ...rest } = useBoard({ team: teamKey }, busy, filter.shown);
  const display = useDisplay({ page: around.data && prefsPage(me.user.id, { team: around.data.team.id }), shared: true, manyRepos: me.repos.length > 1 });
  // Not while a move is being saved: the sidebar would be asked before the server knows of it.
  useKnownTeam(around.data && board && !ahead ? { ...around.data, items: board.cards } : null);
  useKeptFocus();
  // The team itself isn't asked for again by itself. When a teammate changed its columns, it is old.
  const shown = board && JSON.stringify(board.columns);
  useEffect(() => {
    if (shown && around.data && shown !== JSON.stringify(boardColumns([around.data.team], around.data.columns))) void around.reload();
  }, [shown]);
  const [adding, setAdding] = useState<Start | null>(null);
  const error = around.error ?? boardFailed;
  const retry = () => void Promise.all([around.reload(), reload()]);
  const noBoard = isMissing(boardFailed);
  // The board is found again, as when the person changed the workspace back.
  useEffect(() => {
    if (!noBoard && isMissing(around.error)) void around.reload();
  }, [noBoard]);
  const isGone = noBoard || isMissing(around.error);
  const goes = useGone(isGone, board !== null);
  const openedIn = useOpenedIn();
  if (goes && !adding) return <Missing title="There's no board at this address"><p>It may be in another workspace.</p></Missing>;
  if (!around.data || !board) return error ? <ErrorNote message={boardError(error)} retry={retry} /> : <Loading what="board" />;
  const { team } = around.data;
  // Not while something is being typed: the new address opens the page anew. The old one still works.
  if (team.key !== teamKey && !adding && !hasUnsaved()) return <ToKey path={boardPath(team)} />;
  return (
    <div className={fullScreen}>
      <PageHead title={me.teams.length > 1 ? team.name : "Board"}>
        <Link to={`/app/settings/teams/${team.key}`} className={`${buttonClass("quiet", "small")} ${touch}`}><Columns3Cog aria-hidden className="size-4 text-muted sm:hidden" /><span className="max-sm:sr-only">Edit columns</span></Link>
      </PageHead>
      {isGone ? <GoneNote what="board" openedIn={openedIn} /> : <ErrorNote message={error && boardError(error)} retry={retry} className="mb-6" />}
      <FilterBar filter={filter} left={rest.left} again={again}>
        <DisplayMenu display={display} shared />
        <NewTicketButton columns={board.columns} onOpen={setAdding} />
      </FilterBar>
      <Board {...rest} board={board} reload={reload} filter={filter.shown} onClear={filter.clear} display={display} teamId={team.id} isBusy={busy} onBusy={setBusy} beside={beside} />
      <AskFirst question={question} />
      {adding && <CaptureDialog adding teamId={team.id} column={adding.column} given={fromFilter(filter.filter)} workspaceId={isGone ? openedIn : undefined} onClose={() => setAdding(null)} />}
    </div>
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
  const isGone = isMissing(error);
  useGone(isGone);
  if (isGone) return <Missing title="There's no Triage at this address"><p>It may be in another workspace.</p></Missing>;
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
