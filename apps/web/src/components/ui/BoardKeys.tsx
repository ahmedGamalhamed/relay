import { boardKeys, keyNames } from "../../lib/board-keys";

const Key = ({ name }: { name: string }) => (
  <kbd className="inline-flex min-w-6 justify-center rounded-md border border-line bg-raised px-1.5 py-0.5 font-sans text-xs text-fg">
    {keyNames[name] ? <><span aria-hidden>{name}</span><span className="sr-only">{keyNames[name]}</span></> : name}
  </kbd>
);

/** The board's keys and what they do, for the app and the docs. */
export default function BoardKeys() {
  return (
    <dl className="divide-y divide-line text-sm">
      {boardKeys.map(([keys, what]) => (
        <div key={what} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
          <dt className="order-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
            {keys.map((together) => <span key={together.join()} className="flex items-center gap-1">{together.map((name) => <Key key={name} name={name} />)}</span>)}
          </dt>
          <dd className="text-muted">{what}</dd>
        </div>
      ))}
    </dl>
  );
}
