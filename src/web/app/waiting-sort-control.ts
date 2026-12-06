/**
 * Waiting for me's sort control (#721 E): "Sort: Newest first ▾" at the right of the summary line. The order is core's
 * (waiting-sort.ts, shared with list_work). The viewer's choice is kept in this browser (localStorage): wardby has no
 * per-person preference store on the server. A `sort` in the page's address wins for that view only, and is not kept.
 */
import {
  DEFAULT_WAITING_SORT,
  isWaitingSort,
  WAITING_SORT_LABELS,
  WAITING_SORTS,
  type WaitingSort,
} from "../../core/work/waiting-sort.js";
import { h } from "./dom.js";

export const WAITING_SORT_KEY = "wardby.waitingSort";

type Store = Pick<Storage, "getItem" | "setItem">;

function safeStorage(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/** The order this browser last chose; newest first when none was chosen or storage is unavailable. */
export function storedWaitingSort(store: Store | null = safeStorage()): WaitingSort {
  try {
    const v = store?.getItem(WAITING_SORT_KEY);
    return isWaitingSort(v) ? v : DEFAULT_WAITING_SORT;
  } catch {
    return DEFAULT_WAITING_SORT;
  }
}

export function keepWaitingSort(sort: WaitingSort, store: Store | null = safeStorage()): void {
  try {
    store?.setItem(WAITING_SORT_KEY, sort);
  } catch {
    /* not kept: this view still sorts */
  }
}

/** The address's `sort`, when it names one (an unknown value is ignored). */
export function addressWaitingSort(search: string): WaitingSort | null {
  const v = new URLSearchParams(search).get("sort");
  return isWaitingSort(v) ? v : null;
}

/**
 * The control: a labelled select whose change calls `onPick` with the chosen order. `note` (sortNoteText) is a quiet
 * line beside it, such as "Nothing is waiting on you from others" when that order puts nothing first.
 */
export function renderWaitingSort(
  current: WaitingSort,
  onPick: (sort: WaitingSort) => void,
  note: string | null = null,
): HTMLElement {
  const select: HTMLSelectElement = h(
    "select",
    {
      attrs: { id: "w-waiting-sort" },
      onChange: () => {
        if (isWaitingSort(select.value)) onPick(select.value);
      },
    },
    ...WAITING_SORTS.map((k) => h("option", { attrs: { value: k } }, WAITING_SORT_LABELS[k])),
  );
  select.value = current;
  const control = h("label", { class: "w-sort muted", attrs: { for: "w-waiting-sort" } }, "Sort: ", select);
  if (!note) return control;
  return h("span", { class: "w-sort-wrap" }, control, h("span", { class: "w-sort-note muted", role: "status" }, note));
}
