// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { NotifyProviderState } from "./account-menu.js";
import { notificationsSetting, type NotifyApi } from "./account-page.js";

const flush = () => new Promise((r) => setTimeout(r, 0));
const slack = (over: Partial<NotifyProviderState> = {}): NotifyProviderState => ({
  provider: "slack",
  label: "Slack",
  account: null,
  mentions: true,
  ...over,
});
const fakeApi = (states: NotifyProviderState[][], over: Partial<NotifyApi> = {}): NotifyApi => {
  let i = 0;
  return {
    state: vi.fn(async () => states[Math.min(i++, states.length - 1)]),
    connect: vi.fn(async () => "https://slack.example/authorize"),
    disconnect: vi.fn(async () => undefined),
    setMentions: vi.fn(async () => undefined),
    setWaiting: vi.fn(async () => undefined),
    ...over,
  };
};

describe("the Account page's Notifications section", () => {
  it("is not shown when no provider is set up, or the server cannot say", async () => {
    const none = notificationsSetting(fakeApi([[]]));
    await flush();
    expect(none.hidden).toBe(true);
    const broken = notificationsSetting(fakeApi([], { state: vi.fn(async () => Promise.reject(new Error("x"))) }));
    await flush();
    expect(broken.hidden).toBe(true);
  });

  it("set up, not connected: one row with Connect Slack, which asks for the authorize link with this page", async () => {
    const api = fakeApi([[slack()]]);
    const el = notificationsSetting(api, () => "/d/?view=account");
    await flush();
    expect(el.hidden).toBe(false);
    expect(el.querySelector("h2")?.textContent).toBe("Notifications");
    expect([...el.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Connect Slack"]);
    el.querySelector("button")!.click();
    expect(api.connect).toHaveBeenCalledWith("slack", "/d/?view=account");
  });

  it("connected: says who, the mention switch and Disconnect each call the server and redraw", async () => {
    const api = fakeApi([
      [slack({ account: { name: "dana" } })],
      [slack({ account: { name: "dana" }, mentions: false })],
      [slack()],
    ]);
    const el = notificationsSetting(api);
    await flush();
    expect(el.querySelector(".set-info")?.textContent).toBe("Connected as @dana.");
    const box = el.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    await flush();
    expect(api.setMentions).toHaveBeenCalledWith("slack", false);
    expect(el.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked).toBe(false);
    [...el.querySelectorAll("button")].find((b) => b.textContent === "Disconnect Slack")!.click();
    await flush();
    expect(api.disconnect).toHaveBeenCalledWith("slack");
    expect([...el.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Connect Slack"]);
  });

  it("connected: the waiting switch shows when the server knows it, and calls the server", async () => {
    const api = fakeApi([
      [slack({ account: { name: "dana" }, waiting: true })],
      [slack({ account: { name: "dana" }, waiting: false })],
    ]);
    const el = notificationsSetting(api);
    await flush();
    const labels = [...el.querySelectorAll("label.notify-switch")].map((l) => l.textContent);
    expect(labels).toEqual([" Slack message when mentioned", " Slack message when work waits on you"]);
    const box = el.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[1];
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    await flush();
    expect(api.setWaiting).toHaveBeenCalledWith("slack", false);
    expect(api.setMentions).not.toHaveBeenCalled();
    expect(el.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[1].checked).toBe(false);
  });

  it("an older server that leaves the waiting setting out shows only the mention switch", async () => {
    const el = notificationsSetting(fakeApi([[slack({ account: { name: "dana" } })]]));
    await flush();
    expect(el.querySelectorAll("label.notify-switch")).toHaveLength(1);
  });

  it("a failed change says so and keeps the row", async () => {
    const api = fakeApi([[slack({ account: { name: "dana" } })]], {
      disconnect: vi.fn(async () => Promise.reject(new Error("account_notify_500"))),
    });
    const el = notificationsSetting(api);
    await flush();
    [...el.querySelectorAll("button")].find((b) => b.textContent === "Disconnect Slack")!.click();
    await flush();
    expect(el.querySelector("[role=alert]")?.textContent).toBe("Could not change that. Try again.");
    expect(el.textContent).toContain("Connected as @dana.");
  });
});
