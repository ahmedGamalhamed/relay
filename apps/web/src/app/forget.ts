import { forgetTitles } from "./board/new-tickets.ts";
import { forgetNames } from "./board/renames.ts";
import { clearSpots, forgetSpots } from "./board/spots.ts";
import { forgetDrafts } from "./drafts.ts";
import { forgetEdits } from "./edits.ts";

/** When the person discards what isn't saved. Titles that wait for others aren't sent then. */
export function forgetTyped() {
  forgetDrafts();
  forgetEdits();
  forgetNames();
  forgetTitles();
}

/** When someone signs out, or changes the workspace or joins one: nothing that they typed or looked at stays in this tab. */
export function forgetAll() {
  forgetTyped();
  forgetSpots();
}

/** When someone wipes the workspace: what they typed for it has nowhere to go any more. The page stays, unlike above. */
export function forgetWiped() {
  forgetTyped();
  clearSpots();
}
