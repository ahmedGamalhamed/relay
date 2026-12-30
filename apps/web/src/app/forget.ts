import { forgetTitles } from "./board/new-tickets";
import { forgetNames } from "./board/renames";
import { forgetSpots } from "./board/spots";
import { forgetDrafts } from "./drafts";
import { forgetEdits } from "./edits";

/** When someone signs out or changes the workspace: nothing that they typed or looked at stays in this tab. */
export function forgetAll() {
  forgetDrafts();
  forgetEdits();
  forgetNames();
  forgetTitles();
  forgetSpots();
}
