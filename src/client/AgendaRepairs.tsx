import { agendaItemProblemMessages } from "../shared/agendas";

import type { WorkingItem } from "./agenda-calendar-model";
import { itemLabel, type DraftStatus } from "./agenda-draft";

type Repair = {
  itemId: string;
  label: string;
  detail: string;
  /** The item is gone, so there is nothing to open. */
  missing: boolean;
};

/** Links to each saved item that cannot be published, hidden and canceled ones included, and to unsaved work on items that are not open. */
export function AgendaRepairs({
  drafts,
  items,
  onDiscard,
  onOpen,
  openItemId,
}: {
  drafts: DraftStatus[];
  items: WorkingItem[];
  onDiscard: (itemId: string) => void;
  onOpen: (itemId: string) => void;
  openItemId: string | null;
}) {
  const repairs = [
    ...unsavedRepairs(drafts, openItemId),
    ...items.flatMap(itemRepairs),
  ];
  if (repairs.length === 0) return null;
  return (
    <section aria-labelledby="agenda-repairs-title" className="agenda-repairs">
      <h2 id="agenda-repairs-title">Fix before publishing</h2>
      <ul>
        {repairs.map((repair) => (
          <li key={`${repair.itemId}:${repair.detail}`}>
            <span>
              <strong>{repair.label}</strong> {repair.detail}
            </span>
            {repair.missing ? (
              <button
                aria-label={`Discard changes to ${repair.label}`}
                className="text-button"
                onClick={() => onDiscard(repair.itemId)}
                type="button"
              >
                Discard changes
              </button>
            ) : (
              <button
                aria-label={`Open ${repair.label}`}
                className="text-button"
                onClick={() => onOpen(repair.itemId)}
                type="button"
              >
                Open
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The open item explains its own unsaved work in the inspector. */
function unsavedRepairs(
  drafts: DraftStatus[],
  openItemId: string | null,
): Repair[] {
  return drafts.flatMap(({ draft, item, problem }) =>
    problem && (!item || draft.itemId !== openItemId)
      ? [
          {
            itemId: draft.itemId,
            label: draft.label,
            detail: `Your changes are not saved. ${problem}`,
            missing: !item,
          },
        ]
      : [],
  );
}

function itemRepairs(item: WorkingItem): Repair[] {
  return item.problems.map((problem) => ({
    itemId: item.id,
    label: itemLabel(item),
    detail: agendaItemProblemMessages[problem],
    missing: false,
  }));
}
