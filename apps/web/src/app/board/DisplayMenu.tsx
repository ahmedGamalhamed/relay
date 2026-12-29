// The button beside Filter with how this person sees the board: as columns or as a list, in which order, in rows, and what
// cards show.
import { SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { Button, touch } from "../../components/ui/Button";
import { useWorkspace } from "../api";
import { Menu, type Anchor, type Item } from "./Menu";
import { LAYOUTS, orderNames, ROWS, SHOWN, type Prefs } from "./prefs";
import type { Display } from "./useDisplay";
import { useWide } from "./useMedia";

type Setting = "layout" | "order" | "rows" | "show";
const titles: Record<Setting, string> = { layout: "Layout", order: "Order", rows: "Rows", show: "Show on cards" };
const layoutNames = { board: "Board", list: "List" };
const fieldNames = { none: "None", type: "Type", priority: "Priority", person: "Person", repo: "Repo" };

type Props = {
  display: Display;
  /** The board has its team's order. */
  shared: boolean;
  /** The page is one repo already. */
  onRepo?: boolean;
};

export function DisplayMenu({ display: { prefs, change }, shared, onRepo = false }: Props) {
  const { me } = useWorkspace();
  const isWide = useWide();
  const [menu, setMenu] = useState<Anchor | null>(null);

  const pick = <Name extends "layout" | "order" | "rows">(name: Name, choices: (readonly [Prefs[Name], string])[]): Item<Setting>[] =>
    choices.map(([value, label]) => ({ key: value, label, isChosen: prefs[name] === value, run: () => change({ [name]: value }) }));
  const isOffered = (field: string) => field !== "repo" || !onRepo;
  const lists: Record<Setting, Item<Setting>[]> = {
    layout: pick("layout", LAYOUTS.map((one) => [one, layoutNames[one]] as const)),
    order: pick("order", orderNames({ shared, manyTeams: me.teams.length > 1 })),
    rows: pick("rows", ROWS.filter(isOffered).map((one) => [one, fieldNames[one]] as const)),
    show: SHOWN.filter(isOffered).map((one) => ({
      key: one,
      label: fieldNames[one],
      isChosen: prefs.show.includes(one),
      isOneOfMany: true,
      run: () => change({ show: SHOWN.filter((other) => prefs.show.includes(other) !== (other === one)) }),
    })),
  };
  const chosen = (name: Setting) => lists[name].find(({ isChosen }) => isChosen)?.label;
  // A list has no rows, and a phone has no room for them.
  const settings = (["layout", "order", "rows", "show"] as const).filter((name) => name !== "rows" || (isWide && prefs.layout === "board"));
  const all: Item<Setting>[] = settings.map((name) => ({ key: name, label: titles[name], opens: name, ...(name !== "show" && { value: chosen(name) }) }));

  return (
    <>
      <Button
        kind="quiet"
        data-display=""
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        className={touch}
        onClick={(event) => {
          const { left, top, bottom } = event.currentTarget.getBoundingClientRect();
          setMenu({ left, top, bottom });
        }}
      >
        <SlidersHorizontal aria-hidden className="size-4 text-muted" /><span className="max-sm:sr-only">Display</span>
      </Button>
      {menu && (
        <Menu
          label={(title) => title ?? "Display"}
          lists={{ all, ...lists }}
          titles={titles}
          start="all"
          at={menu}
          onClose={() => {
            setMenu(null);
            document.querySelector<HTMLElement>("[data-display]")?.focus();
          }}
        />
      )}
    </>
  );
}
