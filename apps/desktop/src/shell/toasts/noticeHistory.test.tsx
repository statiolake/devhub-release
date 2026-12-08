// @vitest-environment jsdom

/**
 * A toast hides itself, and what it said is kept in the notification history.
 *
 * The clock: `general.notice_seconds` (8 by default, `0` never), stopped while
 * the pointer is on the toast, the keyboard is in it, or its words are
 * selected. The history: every notice that reached the screen, newest first,
 * unread until seen, its action while still in force — reported to main,
 * which draws it from the title bar's bell (`model/notificationHistory.ts`).
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppError, NoticeRetiredWire } from "../../ipc/appShell";
import type {
  AppConditionWire,
  NoticeHistoryCommandWire,
  NoticeHistoryEntryWire,
  NoticeSettingsWire,
} from "../../ipc/contract";
import { ToastsApp } from "./ToastsApp";

class NoLayout {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoLayout as unknown as typeof ResizeObserver;

function failure(code: AppError["code"], summary: string): AppError {
  return {
    code,
    summary,
    module: "state",
    timestampMs: 1,
    runtimeVersion: "test",
    actions: ["retry"],
  };
}

const SAVE = failure("persistence_degraded", "DevHub could not save.");

function mount() {
  let publishError: (error: AppError) => void = () => undefined;
  let publishCondition: (condition: AppConditionWire) => void = () => undefined;
  let menuCommand: (command: string) => void = () => undefined;
  let actionStarted: () => void = () => undefined;
  let settings: (settings: NoticeSettingsWire) => void = () => undefined;
  let historyCommand: (command: NoticeHistoryCommandWire) => void = () =>
    undefined;
  const retired: NoticeRetiredWire[] = [];
  const reports: NoticeHistoryEntryWire[][] = [];
  const retryApp = vi.fn();
  const conditionAction = vi.fn();
  const openSettings = vi.fn(() => Promise.resolve());

  window.devhub = {
    onNativeError: (listener: (error: AppError) => void) => {
      publishError = listener;
      return () => undefined;
    },
    onAppCondition: (listener: (condition: AppConditionWire) => void) => {
      publishCondition = listener;
      return () => undefined;
    },
    onActionStarted: (listener: () => void) => {
      actionStarted = listener;
      return () => undefined;
    },
    onMenuCommand: (listener: (command: string) => void) => {
      menuCommand = listener;
      return () => undefined;
    },
    onNoticeSettings: (listener: (s: NoticeSettingsWire) => void) => {
      settings = listener;
      return () => undefined;
    },
    onNoticeHistory: (
      listener: (command: NoticeHistoryCommandWire) => void,
    ) => {
      historyCommand = listener;
      return () => undefined;
    },
    reportNoticeHistory: (entries: NoticeHistoryEntryWire[]) => {
      reports.push(entries);
    },
    reportListening: () => undefined,
    reportNoticeRetired: (wire: NoticeRetiredWire) => {
      retired.push(wire);
      return Promise.resolve();
    },
    reportToastsSize: () => undefined,
    retryApp,
    conditionAction,
    openSettings,
    writeClipboard: () => Promise.resolve(),
  } as unknown as typeof window.devhub;

  render(<ToastsApp />);

  return {
    retired,
    retryApp,
    conditionAction,
    openSettings,
    /** What main was last told the history is. */
    history: () => reports.at(-1) ?? [],
    reports,
    /** The bell opened it: everything in it seen. */
    open: () =>
      act(() => {
        historyCommand({ kind: "read" });
      }),
    choose: (key: number) =>
      act(() => {
        historyCommand({ kind: "choose", key });
      }),
    fail: (error: AppError) =>
      act(() => {
        publishError(error);
      }),
    condition: (condition: AppConditionWire) =>
      act(() => {
        publishCondition(condition);
      }),
    observe: (source: string, summary?: string) =>
      act(() => {
        publishCondition({
          source,
          ...(summary === undefined ? {} : { summary }),
        });
      }),
    act: () => act(() => actionStarted()),
    chord: (command: string) => act(() => menuCommand(command)),
    seconds: (hideAfterSeconds: number) =>
      act(() => settings({ hideAfterSeconds })),
  };
}

const toasts = () => Array.from(document.querySelectorAll(".toast"));
const wait = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a toast's time on screen", () => {
  it("hides itself after eight seconds, into the history, unread", () => {
    const page = mount();
    page.fail(SAVE);
    wait(7_900);
    expect(toasts()).toHaveLength(1);
    wait(200);
    expect(toasts()).toHaveLength(0);
    // Main's journal hears it left by the clock, not by the person.
    expect(page.retired).toEqual([
      { identity: "app\u0000persistence_degraded", reason: "timeout" },
    ]);
    expect(page.history()).toEqual([
      expect.objectContaining({
        summary: "DevHub could not save.",
        live: "alert",
        target: "再試行",
        unread: true,
      }),
    ]);
  });

  it("waits while the pointer is on it, and runs on when it leaves", () => {
    const page = mount();
    page.fail(SAVE);
    wait(5_000);
    const toast = toasts()[0];
    if (!toast) throw new Error("no toast");
    fireEvent.pointerEnter(toast);
    wait(60_000);
    expect(toasts()).toHaveLength(1);
    fireEvent.pointerLeave(toast);
    // Three seconds were left.
    wait(2_900);
    expect(toasts()).toHaveLength(1);
    wait(200);
    expect(toasts()).toHaveLength(0);
  });

  it("gives at least two seconds once the person moves away", () => {
    const page = mount();
    page.fail(SAVE);
    wait(7_900);
    const toast = toasts()[0];
    if (!toast) throw new Error("no toast");
    fireEvent.pointerEnter(toast);
    fireEvent.pointerLeave(toast);
    wait(1_900);
    expect(toasts()).toHaveLength(1);
    wait(200);
    expect(toasts()).toHaveLength(0);
  });

  it("waits while the keyboard is in it", () => {
    const page = mount();
    page.fail(SAVE);
    const toast = toasts()[0] as HTMLElement;
    act(() => {
      toast.focus();
    });
    wait(60_000);
    expect(toasts()).toHaveLength(1);
    act(() => {
      toast.blur();
    });
    wait(8_000);
    expect(toasts()).toHaveLength(0);
  });

  it("waits while its words are selected", () => {
    const page = mount();
    page.fail(SAVE);
    const summary = document.querySelector(".toast-summary");
    if (!summary) throw new Error("no summary");
    act(() => {
      const range = document.createRange();
      range.selectNodeContents(summary);
      document.getSelection()?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    wait(60_000);
    expect(toasts()).toHaveLength(1);
    act(() => {
      document.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
    });
    wait(8_000);
    expect(toasts()).toHaveLength(0);
  });

  it("stays for ever at 0, and follows the setting when it changes", () => {
    const page = mount();
    page.seconds(0);
    page.fail(SAVE);
    wait(600_000);
    expect(toasts()).toHaveLength(1);
    page.seconds(3);
    wait(3_100);
    expect(toasts()).toHaveLength(0);
  });

  it("does not come straight back when the same failure repeats", () => {
    const page = mount();
    page.fail(SAVE);
    wait(8_100);
    wait(6_000);
    page.fail(SAVE);
    expect(toasts()).toHaveLength(0);
  });

  it("hides a standing condition too, into the history", () => {
    const page = mount();
    page.observe("repository_status", "`gh` is not on the PATH.");
    wait(8_100);
    expect(toasts()).toHaveLength(0);
    expect(page.history()).toEqual([
      expect.objectContaining({
        summary: "`gh` is not on the PATH.",
        live: "status",
        unread: true,
      }),
    ]);
  });
});

describe("conditions from two sources", () => {
  const MACHINE = "machine:ssh:build-box";

  it("hide on their own clocks, each into the history", () => {
    const page = mount();
    page.observe("repository_status", "`gh` is not on the PATH.");
    wait(4_000);
    page.observe(MACHINE, "DevHub is not getting an answer.");
    wait(4_100);
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toHaveTextContent("DevHub is not getting an answer.");
    wait(4_000);
    expect(toasts()).toHaveLength(0);
    expect(page.retired).toEqual([
      { identity: "condition\u0000repository_status", reason: "timeout" },
      { identity: `condition\u0000${MACHINE}`, reason: "timeout" },
    ]);
  });

  it("put away, still move in the history when their words do", () => {
    const page = mount();
    const signIn = (link: string) =>
      page.condition({
        source: "tailscale-sign-in-waiting:ssh:devbox",
        summary:
          "Waiting for Tailscale sign-in: devbox asks you to sign in again.",
        detail: `# To authenticate, visit: https://login.tailscale.com/a/${link}`,
        actions: [{ action: "open", label: "サインインページを開く" }],
        stays: true,
      });
    signIn("old");
    page.chord("dismiss_alert");
    expect(toasts()).toHaveLength(0);
    signIn("new");
    // Not back on screen: it was put away.
    expect(toasts()).toHaveLength(0);
    expect(page.history()).toHaveLength(1);
    expect(page.history()[0]?.detail).toContain("login.tailscale.com/a/new");
    expect(page.history()[0]?.target).toBe("サインインページを開く");
  });

  it("report a source retracting its own on-screen condition under its key", () => {
    const page = mount();
    page.observe("repository_status", "`gh` is not on the PATH.");
    page.observe(MACHINE, "DevHub is not getting an answer.");
    page.observe("repository_status");
    expect(page.retired).toEqual([
      { identity: "condition\u0000repository_status", reason: "source" },
    ]);
    expect(toasts()).toHaveLength(1);
  });
});

describe("the notification history", () => {
  it("lists what was said newest first, and keeps one put away as read", () => {
    const page = mount();
    page.fail(SAVE);
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    page.observe("repository_status", "`gh` is not on the PATH.");
    expect(
      page.history().map((entry) => [entry.summary, entry.unread]),
    ).toEqual([
      ["`gh` is not on the PATH.", true],
      ["DevHub could not save.", false],
    ]);
    const [newest, older] = page.history();
    expect(newest!.at).toBeGreaterThanOrEqual(older!.at);
  });

  it("is read once it has been opened", () => {
    const page = mount();
    page.fail(SAVE);
    wait(8_100);
    expect(page.history()[0]?.unread).toBe(true);
    page.open();
    expect(page.history()[0]?.unread).toBe(false);
  });

  it("offers an entry's action only while it is still in force", () => {
    const page = mount();
    page.fail(SAVE);
    expect(page.history()[0]?.target).toBe("再試行");
    page.act();
    expect(page.history()[0]?.target).toBeUndefined();
  });

  it("does what the toast offered when an entry is chosen, if it still holds", () => {
    const page = mount();
    page.fail(SAVE);
    wait(8_100);
    const key = page.history()[0]!.key;
    page.choose(key);
    expect(page.retryApp).toHaveBeenCalledTimes(1);
    expect(page.retryApp).toHaveBeenCalledWith(
      "app\u0000persistence_degraded",
      undefined,
    );
    page.act();
    page.choose(key);
    expect(page.retryApp).toHaveBeenCalledTimes(1);
  });

  it("runs a condition's own action when it is chosen", () => {
    const page = mount();
    page.condition({
      source: "tailscale-sign-in-waiting:ssh:devbox",
      summary: "Waiting for Tailscale sign-in.",
      actions: [{ action: "open", label: "サインインページを開く" }],
      stays: true,
    });
    page.choose(page.history()[0]!.key);
    expect(page.conditionAction).toHaveBeenCalledWith(
      "tailscale-sign-in-waiting:ssh:devbox",
      "open",
    );
  });

  it("no longer draws a list of its own at the corner", () => {
    const page = mount();
    page.fail(SAVE);
    page.open();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".notice-center")).toBeNull();
  });
});
