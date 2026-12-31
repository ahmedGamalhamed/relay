import { useParams } from "react-router";
import { TicketView } from "../TicketView";

export default function WorkScreen() {
  const { id = "" } = useParams();
  return <TicketView key={id} id={id} />;
}
