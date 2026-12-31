import { Button, touch } from "../../components/ui/Button";
import Dialog from "../../components/ui/Dialog";
import type { Question } from "./changes";
import { askedAbout, askWords } from "./moves";

/** Before proof or a merge is lost. Closing it means no. It belongs beside the board and not in it, as other changes wait for the answer. */
export function AskFirst({ question }: { question: Question | null }) {
  if (!question) return null;
  const { title, text, yes } = askWords(question);
  return (
    <Dialog key={question.key} title={title} onClose={() => question.answer(false)}>
      <p className="text-sm text-muted">{text}</p>
      {question.many > 1 && <p className="mt-2 text-[13px] wrap-anywhere text-faint">{askedAbout(question.asks)}</p>}
      <div data-first className="mt-6 flex justify-end gap-2">
        <Button kind="quiet" className={touch} onClick={() => question.answer(false)}>Cancel</Button>
        <Button className={touch} onClick={() => question.answer(true)}>{yes}</Button>
      </div>
    </Dialog>
  );
}
