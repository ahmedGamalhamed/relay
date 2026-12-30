import { Bell, BookOpen, CircleAlert, FileText, House, Inbox, Lightbulb, Menu, Plug, Plus, Radio, Search, Settings, Shield, SquareKanban } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigationType } from "react-router";
import Dialog from "../components/ui/Dialog";
import { Select } from "../components/ui/controls";
import { ErrorNote, Loading } from "../components/ui/feedback";
import { LogoMark } from "../components/ui/Logo";
import { trackScreen, trackSignIn } from "../lib/analytics";
import { siteName } from "../lib/site";
import { api, useAction, WorkspaceContext, type ApiError } from "./api";
import { forgetAll } from "./forget";
import { boardPath, onScreen, opensCapture, readMe, teamGroups, yourTeams } from "./logic";
import { startIn } from "./board/adding";
import { columnInUse } from "./board/column-in-use";
import { filterAt, fromFilter } from "./board/filters";
import { isLetter, keysAreTaken } from "./board/keys";
import { MergeNotice } from "./MergeNotice";
import { MessagePlace } from "./Message";
import { OwnerNotice } from "./OwnerNotice";
import { CaptureDialog, SearchDialog } from "./Overlays";
import { RequestsNotice } from "./RequestsNotice";
import type { Me } from "./types";
import { warnOfUnsaved } from "./unsaved";

const screens = [
  { to: "/app", label: "Home", icon: House },
  { to: "/app/needs-you", label: "Needs you", icon: CircleAlert },
  { to: "/app/in-flight", label: "In flight", icon: Radio },
  { to: "/app/context", label: "Context and rules", icon: FileText },
  { to: "/app/topics", label: "Topics", icon: BookOpen },
  { to: "/app/requests", label: "Requests", icon: Lightbulb },
  { to: "/app/notifications", label: "Notifications", icon: Bell },
];
const row = "flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm transition-colors lg:min-h-8";
const heading = "truncate px-2.5 pb-1 text-[13px] text-faint";
const quiet = "text-muted hover:bg-raised hover:text-fg";
const linkClass = ({ isActive }: { isActive: boolean }) => `${row} ${isActive ? "bg-raised text-fg" : quiet}`;

/** The number beside a menu entry. Nothing when there is nothing to count. */
function Count({ value, words }: { value: number | undefined; words: string }) {
  if (!value) return null;
  return <span className="ml-auto rounded-full bg-fg px-1.5 text-xs font-medium text-bg">{value}<span className="sr-only"> {words}</span></span>;
}

/** Triage and the board of each of your teams. With one team they are the workspace's, under "Tickets". */
function Boards({ teams }: { teams: Me["teams"] }) {
  const yours = yourTeams(teams);
  return teamGroups(teams).map(({ heading: name, links }, i) => {
    const team = yours[i] as Me["teams"][number] | undefined; // An old Worker sends none.
    return (
      <nav key={team?.id ?? name} aria-label={name} className="grid gap-0.5">
        <p className={heading}>{name}</p>
        {links.map((label) => label === "Board" ? (
          <NavLink key={label} to={boardPath(team!)} end className={linkClass}><SquareKanban aria-hidden className="size-4" />Board</NavLink>
        ) : (
          // With one team, the address that emails and agents link to.
          <NavLink key={label} to={teams.length > 1 ? `${boardPath(team!)}/triage` : "/app/inbox"} className={linkClass}>
            <Inbox aria-hidden className="size-4" />Triage
            {!!team?.inTriage && <span className="ml-auto text-[13px] text-faint">{team.inTriage}<span className="sr-only"> waiting</span></span>}
          </NavLink>
        ))}
      </nav>
    );
  });
}

function Sidebar({ me, onSearch, onCapture }: { me: Me; onSearch: () => void; onCapture: () => void }) {
  const { run, error } = useAction();
  const switchTo = (workspaceId: string) =>
    run(async () => {
      await api("workspaces/switch", { method: "POST", body: { workspaceId } });
      forgetAll();
      location.assign("/app"); // A full load, so nothing from the old workspace stays on screen.
    });
  return (
    <div className="flex min-h-full flex-col gap-5">
      {me.workspaces.length > 1 ? (
        <Select aria-label="Workspace" value={me.workspace.id} onChange={(event) => void switchTo(event.target.value)}>
          {me.workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
        </Select>
      ) : (
        <p className="truncate px-2.5 text-[13px] text-faint">{me.workspace.name}</p>
      )}
      <ErrorNote message={error} />
      <div className="grid gap-0.5">
        <button type="button" className={`${row} ${quiet} cursor-pointer`} onClick={onSearch}><Search aria-hidden className="size-4" />Search<kbd className="ml-auto hidden lg:block font-sans text-xs text-faint">Ctrl K</kbd></button>
        <button type="button" className={`${row} ${quiet} cursor-pointer`} onClick={onCapture}><Plus aria-hidden className="size-4" />Capture<kbd className="ml-auto hidden lg:block font-sans text-xs text-faint">C</kbd></button>
      </div>
      <nav aria-label="Workspace" className="grid gap-0.5">
        {screens.filter(({ to }) => to !== "/app/requests" || me.requests).map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} end={to === "/app"} className={linkClass}>
            <Icon aria-hidden className="size-4" />{label}
            {to === "/app/notifications" && <Count value={me.unreadNotifications} words="unread" />}
            {to === "/app/requests" && <Count value={me.requests?.waiting} words="waiting for review" />}
          </NavLink>
        ))}
      </nav>
      <Boards teams={me.teams} />
      <nav aria-label="Repos" className="grid gap-0.5">
        <p className={heading}>Repos</p>
        {me.repos.map((repo) => (
          <NavLink key={repo.id} to={`/app/repos/${repo.slug}`} className={linkClass}><span className="truncate">{repo.name}</span></NavLink>
        ))}
        {!me.repos.length && <p className="px-2.5 text-[13px] text-faint">None yet</p>}
      </nav>
      <div className="mt-auto grid gap-0.5">
        {me.user.admin && <NavLink to="/app/admin" className={linkClass}><Shield aria-hidden className="size-4" />Admin</NavLink>}
        <NavLink to="/app/connect" className={linkClass}><Plug aria-hidden className="size-4" />Connect a computer</NavLink>
        <NavLink to="/app/settings" className={linkClass}><Settings aria-hidden className="size-4" />Settings</NavLink>
      </div>
    </div>
  );
}

const Brand = () => (
  <Link to="/app" className="inline-flex min-h-11 items-center gap-2.5 font-semibold tracking-[-0.02em]"><LogoMark className="size-5" />{siteName}</Link>
);

/** The sidebar and the signed-in person's workspace, around every `/app` screen. */
export default function Shell() {
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState<ApiError | null>(null);
  const [version, setVersion] = useState(0);
  const [open, setOpen] = useState<"search" | "capture" | "menu" | null>(null);
  const [from, setFrom] = useState<string | null>(null); // The column that was in use when Capture opened.
  const capture = () => {
    setFrom(columnInUse());
    setOpen("capture");
  };
  const { pathname, search, state } = useLocation();
  // Its state stays with the address, so coming back to it later doesn't count.
  const samePage = useNavigationType() === "REPLACE" && state?.samePage === true;
  const main = useRef<HTMLElement>(null);
  const shownPath = useRef(pathname);

  const load = useCallback(async () => {
    setFailed(null);
    try {
      setMe(readMe(await api("me")));
    } catch (error) {
      setFailed(error as ApiError);
    }
  }, []);
  // Every screen reloads too. Each shows its own error, so this never fails the save that asked for it.
  const refresh = useCallback(async () => {
    await load();
    setVersion((value) => value + 1);
  }, [load]);

  useEffect(() => void load(), [load]);
  useEffect(() => warnOfUnsaved(window), []); // Here, as a text can still be on its way when its ticket is closed.
  const signedIn = Boolean(me);
  useEffect(() => {
    if (signedIn) trackSignIn();
  }, [signedIn]);
  useEffect(() => {
    if (shownPath.current === pathname) return;
    shownPath.current = pathname;
    if (samePage) {
      // What is open and typed stays. Only what had the focus can be gone with the old address.
      if (document.activeElement === document.body) main.current?.focus({ preventScroll: true });
      return;
    }
    trackScreen();
    setOpen(null);
    window.scrollTo({ top: 0, behavior: "instant" });
    main.current?.focus({ preventScroll: true });
  }, [pathname]);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && isLetter(event, "k")) {
        event.preventDefault();
        setOpen("search");
      } else if (opensCapture(event, keysAreTaken(event.target))) {
        event.preventDefault();
        capture();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!me) {
    return (
      <main className="mx-auto max-w-[560px] px-5 py-16">
        {failed ? <ErrorNote message={failed.message} retry={load} /> : <Loading what="workspace" />}
      </main>
    );
  }
  // Only close what's still open: the menu closes itself after it has opened Search.
  const close = (which: typeof open) => () => setOpen((now) => (now === which ? null : now));
  const sidebar = <Sidebar me={me} onSearch={() => setOpen("search")} onCapture={capture} />;
  const iconButton = "flex size-11 cursor-pointer items-center justify-center rounded-lg hover:bg-raised";
  return (
    <WorkspaceContext.Provider value={{ me, version, refresh, refreshMe: load }}>
      <MessagePlace>
        <div className="lg:grid lg:min-h-dvh lg:grid-cols-[232px_minmax(0,1fr)]">
          <aside className="sticky top-0 hidden h-dvh flex-col gap-3 overflow-y-auto border-r border-line bg-surface px-3 pt-3 pb-4 lg:flex">
            <div className="px-2.5"><Brand /></div>
            <div className="flex-1">{sidebar}</div>
          </aside>
          <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-line bg-bg/90 px-5 backdrop-blur-md lg:hidden">
            <Brand />
            <div className="-mr-2 flex">
              <button type="button" aria-label="Search" onClick={() => setOpen("search")} className={iconButton}><Search aria-hidden className="size-5" /></button>
              <button type="button" aria-label="Menu" onClick={() => setOpen("menu")} className={iconButton}><Menu aria-hidden className="size-5" /></button>
            </div>
          </header>
          <main ref={main} tabIndex={-1} className="min-w-0 px-5 py-7 outline-none lg:px-9 lg:py-8">
            <MergeNotice user={me.user} onClose={() => main.current?.focus({ preventScroll: true })} />
            {me.ownerNotice && !me.user.admin && <OwnerNotice userId={me.user.id} onClose={() => main.current?.focus({ preventScroll: true })} />}
            {me.requests?.notice && <RequestsNotice refresh={refresh} onClose={() => main.current?.focus({ preventScroll: true })} />}
            <Outlet />
          </main>
        </div>
        {open === "menu" && <Dialog side title={siteName} onClose={close("menu")}>{sidebar}</Dialog>}
        {open === "search" && <SearchDialog onClose={close("search")} />}
        {open === "capture" && <CaptureDialog {...onScreen(pathname, me)} column={startIn(from, me.columns)} given={fromFilter(filterAt(pathname, search))} onClose={close("capture")} />}
      </MessagePlace>
    </WorkspaceContext.Provider>
  );
}
