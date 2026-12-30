// Opens the form for a new ticket, on the column that the person was in.
import { useRef } from "react";
import { Button, touch } from "../../components/ui/Button";
import type { BoardColumn } from "../logic";
import { startIn } from "./adding";
import { columnInUse } from "./column-in-use";

export type Start = { column?: Pick<BoardColumn, "id" | "status"> };

export function NewTicketButton({ columns, onOpen }: { columns: BoardColumn[]; onOpen: (start: Start) => void }) {
  const pressed = useRef<string | null>(null); // Read at the press, as that takes focus from the card. A key press has none.
  return (
    <Button
      className={`ml-auto ${touch}`}
      onPointerDown={() => (pressed.current = columnInUse())}
      onClick={({ detail }) => onOpen({ column: startIn(detail ? pressed.current : columnInUse(), columns) })}
    >
      New ticket
    </Button>
  );
}
