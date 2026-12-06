// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  addressWaitingSort,
  keepWaitingSort,
  renderWaitingSort,
  storedWaitingSort,
  WAITING_SORT_KEY,
} from "./waiting-sort-control.js";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe("Waiting for me's sort control (#721 E)", () => {
  it("keeps the choice in this browser; newest first when none, unknown or storage fails", () => {
    const store = memory();
    expect(storedWaitingSort(store)).toBe("newest");
    keepWaitingSort("others_waiting", store);
    expect(store.m.get(WAITING_SORT_KEY)).toBe("others_waiting");
    expect(storedWaitingSort(store)).toBe("others_waiting");
    store.m.set(WAITING_SORT_KEY, "bogus");
    expect(storedWaitingSort(store)).toBe("newest");
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(storedWaitingSort(broken)).toBe("newest");
    expect(() => keepWaitingSort("oldest", broken)).not.toThrow();
    expect(storedWaitingSort(null)).toBe("newest");
  });

  it("reads a sort from the address only when it names one", () => {
    expect(addressWaitingSort("?tab=waiting&sort=oldest")).toBe("oldest");
    expect(addressWaitingSort("?tab=waiting&sort=x")).toBeNull();
    expect(addressWaitingSort("?tab=waiting")).toBeNull();
  });

  it("shows Sort: with the three orders and the current one; a change reports the pick", () => {
    const onPick = vi.fn();
    const el = renderWaitingSort("oldest", onPick);
    expect(el.textContent).toContain("Sort: ");
    const select = el.querySelector("select")!;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      "Newest first",
      "Oldest first",
      "Others waiting on you first",
    ]);
    expect(select.value).toBe("oldest");
    select.value = "others_waiting";
    select.dispatchEvent(new Event("change"));
    expect(onPick).toHaveBeenCalledWith("others_waiting");
    expect(el.querySelector(".w-sort-note")).toBeNull();
  });

  it("says so beside the control when the order puts nothing first (#721)", () => {
    const el = renderWaitingSort("others_waiting", vi.fn(), "Nothing is waiting on you from others");
    expect(el.querySelector(".w-sort-note")?.textContent).toBe("Nothing is waiting on you from others");
    expect(el.querySelector("select")?.value).toBe("others_waiting");
  });
});
