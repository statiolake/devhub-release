// @vitest-environment jsdom

/**
 * Where the application says what is wrong with the application.
 *
 * One place: the toast stack, at the window's corner over every region,
 * drawing what main's notice board holds (`main/shell/noticeBoard.ts`). These tests put the two
 * together through a bridge that is only the wire between them, so what is
 * asserted is what the person sees: a failure that keeps failing does not
 * pile up or blink, one that is resolved goes, one the person put away stays
 * away while it stands, and a button does what main said it does.
 *
 * Of the window's Model the stack reads one thing: whether a dialog or a picker
 * stands (`held`).
 */

import { COMMAND_HELD } from "../../model/keyPress.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoticeSettingsWire, ToastWire } from "../../ipc/notices";
import { NoticeJournal } from "../../main/diagnostics/notices";
import {
  NoticeBoard,
  type ConditionNotice,
  type BoardNotice,
} from "../../main/shell/noticeBoard";
import type { OpenModal } from "../../ipc/modals";
import { seedModel } from "../model/model.fixture";
import { keptClear } from "./clearPlaces";
import { ToastsApp } from "./ToastsApp";
import { GENERAL } from "../../model/configTables/general";
import { shellBridgeOf } from "../bridge.testKit.js";
import { COPY_DETAIL_LABEL } from "../../model/notice";

/** How long a toast stays up without the setting. */
const HIDE_AFTER_SECONDS = GENERAL.keys.notice_seconds.default;

const GH_MISSING = "`gh` is not on the PATH DevHub was given.";

const SIZE = { width: 1200, height: 800 };

/** Main's board and the stack, joined by the wire `ShellBridge.notices` is. */
function mount(
  options: { readonly before?: (board: NoticeBoard) => void } = {},
) {
  let drawn: (toasts: readonly ToastWire[]) => void = () => undefined;
  let settings: (settings: NoticeSettingsWire) => void = () => undefined;
  const writeClipboard = vi.fn((_text: string) => Promise.resolve());
  let listening = 0;
  const board = new NoticeBoard({
    changed: () => {
      drawn(board.toasts());
    },
    journal: new NoticeJournal({ write: () => undefined }),
    copy: (text) => writeClipboard(text),
  });
  options.before?.(board);

  window.devhub = shellBridgeOf({
    notices: {
      onNotices: (listener: (toasts: readonly ToastWire[]) => void) => {
        listening += 1;
        drawn = listener;
        // It is told what is on screen as it begins to listen.
        drawn(board.toasts());
        return () => undefined;
      },
      onNoticeSettings: (listener: (next: NoticeSettingsWire) => void) => {
        settings = listener;
        return () => undefined;
      },
      act: (
        id: number,
        index: number,
        typed?: { text: string; remember: boolean },
      ) => {
        board.act(id, index, typed);
      },
      hide: (id: number, reason: "person" | "timeout") => {
        board.hide(id, reason);
      },
      seen: (id: number) => {
        board.seen(id);
      },
    },
    writeClipboard,
  });
  seedModel({ arrangement: undefined, modals: [], size: SIZE });

  render(<ToastsApp />);

  return {
    board,
    /** A dialog or a picker stands, or none does any more. */
    asked: (stands: boolean) =>
      act(() => {
        seedModel({ modals: stands ? [{ id: "ask" } as OpenModal] : [] });
      }),
    writeClipboard,
    listening: () => listening,
    report: (notice: BoardNotice) => act(() => board.report(notice)),
    conditions: (source: string, notices: readonly ConditionNotice[]) =>
      act(() => {
        board.conditions(source, notices);
      }),
    resolve: (key: string) =>
      act(() => {
        board.resolve(key);
      }),
    dismissNewest: () =>
      act(() => {
        board.dismissNewest();
      }),
    seconds: (hideAfterSeconds: number) =>
      act(() => {
        settings({ hideAfterSeconds });
      }),
  };
}

const toasts = () => Array.from(document.querySelectorAll(".toast"));
const said = () => toasts().map((toast) => toast.textContent ?? "");
const wait = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

/**
 * Every toast node added or removed while this was watching.
 *
 * `takeRecords()` and not the callback: a `MutationObserver` delivers its
 * records in a microtask, and a synchronous test that disconnects first would
 * read an empty list and call it proof.
 */
function watchToastChurn() {
  const seen: string[] = [];
  const take = (records: readonly MutationRecord[]) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof HTMLElement && node.querySelector(".toast-summary"))
          seen.push("added");
      }
      for (const node of record.removedNodes) {
        if (node instanceof HTMLElement && node.querySelector(".toast-summary"))
          seen.push("removed");
      }
    }
  };
  const watcher = new MutationObserver(take);
  watcher.observe(document.body, { childList: true, subtree: true });
  return {
    stop: () => {
      take(watcher.takeRecords());
      watcher.disconnect();
      return seen;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("the page coming up", () => {
  it("listens once, and draws what was said before it was there", () => {
    const page = mount({
      before: (board) => {
        board.report({
          key: "settings_refused",
          summary: "settings.toml を使用できませんでした。",
        });
      },
    });
    expect(page.listening()).toBe(1);
    expect(said()).toEqual([
      expect.stringContaining("settings.toml を使用できませんでした。"),
    ]);
  });
});

describe("a failure that stands", () => {
  it("is one toast however often it is reported", () => {
    const page = mount();
    for (let look = 0; look < 5; look += 1)
      page.report({ key: "repository_status", summary: GH_MISSING });
    expect(said()).toEqual([expect.stringContaining(GH_MISSING)]);
  });

  it("goes when it is resolved, and is a new toast when it fails again", () => {
    const page = mount();
    page.report({ key: "repository_status", summary: GH_MISSING });
    page.resolve("repository_status");
    expect(toasts()).toHaveLength(0);
    page.report({ key: "repository_status", summary: GH_MISSING });
    expect(toasts()).toHaveLength(1);
  });

  it("stays away once the person has put it away, until it ends", () => {
    const page = mount();
    page.report({ key: "repository_status", summary: GH_MISSING });
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(toasts()).toHaveLength(0);
    page.report({ key: "repository_status", summary: GH_MISSING });
    expect(toasts()).toHaveLength(0);
    // It ended and began again: news.
    page.resolve("repository_status");
    page.report({ key: "repository_status", summary: GH_MISSING });
    expect(toasts()).toHaveLength(1);
  });

  it("closes on Escape when the keyboard is on it", () => {
    const page = mount();
    page.report({ key: "repository_status", summary: GH_MISSING });
    const toast = toasts()[0] as HTMLElement;
    toast.focus();
    fireEvent.keyDown(toast, { key: "Escape" });
    expect(toasts()).toHaveLength(0);
    expect(page.board.holds("repository_status")).toBe(true);
  });

  it("is one node that never leaves, however often its words move", () => {
    const page = mount();
    page.report({ key: "tmux", summary: "tmux did not answer (1)." });
    const watching = watchToastChurn();
    for (let round = 2; round < 300; round += 1)
      page.report({
        key: "tmux",
        summary: "tmux did not answer.",
        detail: `round ${String(round)}`,
      });
    expect(watching.stop()).toEqual([]);
    expect(said()).toEqual([expect.stringContaining("round 299")]);
  });
});

describe("two facts from two sources", () => {
  it("are two toasts, and one resolved leaves the other", () => {
    const page = mount();
    page.report({ key: "machine:ssh:a", summary: "a is not answering." });
    page.report({ key: "machine:ssh:b", summary: "b is not answering." });
    expect(toasts()).toHaveLength(2);
    page.resolve("machine:ssh:a");
    expect(said()).toEqual([expect.stringContaining("b is not answering.")]);
  });

  it("give `Cmd+Q Shift+D` the newest, and then the other", () => {
    const page = mount();
    page.report({ key: "machine:ssh:a", summary: "a is not answering." });
    page.report({ summary: "Opening failed." });
    page.dismissNewest();
    expect(said()).toEqual([expect.stringContaining("a is not answering.")]);
    page.dismissNewest();
    expect(toasts()).toHaveLength(0);
  });
});

describe("a notice's buttons", () => {
  it("run what main said they do, and an event's toast goes once it is acted on", () => {
    const page = mount();
    const retried = vi.fn();
    page.report({
      summary: "Opening the workspace failed.",
      actions: [{ label: "再試行", run: retried }],
    });
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    expect(retried).toHaveBeenCalledTimes(1);
    expect(toasts()).toHaveLength(0);
  });

  it("leave a standing fact's toast up until it is resolved", () => {
    const page = mount();
    const opened = vi.fn();
    page.report({
      key: "tailscale-sign-in-waiting:ssh:devbox",
      summary: "Waiting for Tailscale sign-in.",
      actions: [{ label: "login.tailscale.com を開く", run: opened }],
    });
    fireEvent.click(
      screen.getByRole("button", { name: "login.tailscale.com を開く" }),
    );
    expect(opened).toHaveBeenCalledTimes(1);
    expect(toasts()).toHaveLength(1);
    page.resolve("tailscale-sign-in-waiting:ssh:devbox");
    expect(toasts()).toHaveLength(0);
  });

  it("say a button's own failure, never swallow it", async () => {
    const page = mount();
    page.report({
      summary: "Opening the workspace failed.",
      actions: [
        {
          label: "再試行",
          run: () => Promise.reject(new Error("the host is gone")),
        },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(said()).toEqual([
      expect.stringContaining("再試行を実行できませんでした。"),
    ]);
    // The exception's words are not drawn: they are copied for a report.
    expect(said()[0]).not.toContain("the host is gone");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "詳細をコピー" }));
      await Promise.resolve();
    });
    expect(page.writeClipboard).toHaveBeenCalledWith(
      "再試行を実行できませんでした。\nthe host is gone",
    );
  });
});

describe("a toast's time on screen", () => {
  it("hides itself after eight seconds, kept in the history unread", () => {
    vi.useFakeTimers();
    const page = mount();
    page.report({ key: "state_not_saved", summary: "DevHub could not save." });
    wait(HIDE_AFTER_SECONDS * 1000 - 100);
    expect(toasts()).toHaveLength(1);
    wait(200);
    expect(toasts()).toHaveLength(0);
    expect(page.board.history()).toEqual([
      expect.objectContaining({
        summary: "DevHub could not save.",
        unread: true,
      }),
    ]);
  });

  it("starts anew when it is said again, on the one toast", () => {
    vi.useFakeTimers();
    const page = mount();
    page.report({ summary: "Locked." });
    wait(HIDE_AFTER_SECONDS * 1000 - 100);
    page.report({ summary: "Locked." });
    expect(toasts()).toHaveLength(1);
    wait(HIDE_AFTER_SECONDS * 1000 - 100);
    expect(toasts()).toHaveLength(1);
    wait(200);
    expect(toasts()).toHaveLength(0);
    vi.useRealTimers();
  });

  it("waits while the pointer is on it, and gives at least two seconds after", () => {
    vi.useFakeTimers();
    const page = mount();
    page.report({ summary: "DevHub could not save." });
    wait(7_900);
    const toast = toasts()[0];
    if (!toast) throw new Error("no toast");
    fireEvent.pointerEnter(toast);
    wait(60_000);
    expect(toasts()).toHaveLength(1);
    fireEvent.pointerLeave(toast);
    wait(1_900);
    expect(toasts()).toHaveLength(1);
    wait(200);
    expect(toasts()).toHaveLength(0);
    // The pointer on it was the person seeing it.
    expect(page.board.history()[0]?.unread).toBe(false);
  });

  it("waits while a dialog stands over it, and gives at least two seconds after", () => {
    vi.useFakeTimers();
    const page = mount();
    page.report({ summary: "DevHub could not save." });
    wait(7_900);
    page.asked(true);
    wait(60_000);
    expect(toasts()).toHaveLength(1);
    // One said while it stands waits as well, its whole time.
    page.report({ summary: "DevHub could not read." });
    wait(60_000);
    expect(toasts()).toHaveLength(2);
    page.asked(false);
    wait(1_900);
    expect(toasts()).toHaveLength(2);
    wait(200);
    expect(toasts()).toHaveLength(1);
    wait(HIDE_AFTER_SECONDS * 1000);
    expect(toasts()).toHaveLength(0);
  });

  it("waits while the keyboard is in it, or its words are selected", () => {
    vi.useFakeTimers();
    const page = mount();
    page.report({ summary: "DevHub could not save." });
    const toast = toasts()[0] as HTMLElement;
    act(() => {
      toast.focus();
    });
    wait(60_000);
    expect(toasts()).toHaveLength(1);
    act(() => {
      toast.blur();
    });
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
    vi.useFakeTimers();
    const page = mount();
    page.seconds(0);
    page.report({ summary: "DevHub could not save." });
    wait(600_000);
    expect(toasts()).toHaveLength(1);
    page.seconds(3);
    wait(3_100);
    expect(toasts()).toHaveLength(0);
  });

  it("is the clock's for an error as for an info; only one bound to a condition stays while it holds", () => {
    vi.useFakeTimers();
    const page = mount();
    page.conditions("build", [
      { key: "container-build", summary: "Dev Container をビルド中…" },
    ]);
    page.report({ summary: "全 120 行", level: "info" });
    page.report({ key: "repository_status", summary: GH_MISSING });
    wait((HIDE_AFTER_SECONDS + 1) * 1000);
    expect(said()).toEqual([
      expect.stringContaining("Dev Container をビルド中…"),
    ]);
    page.conditions("build", []);
    expect(toasts()).toHaveLength(0);
  });

  it("one bound to a condition is put away by its close and stays away while it holds; held again, it is back", () => {
    vi.useFakeTimers();
    const page = mount();
    const building = [
      { key: "container-build", summary: "Dev Container をビルド中…" },
    ];
    page.conditions("build", building);
    const close = toasts()[0]?.querySelector<HTMLButtonElement>(".toast-close");
    expect(close).not.toBeNull();
    act(() => {
      close?.click();
    });
    wait(1_000);
    expect(toasts()).toHaveLength(0);
    page.conditions("build", building);
    expect(toasts()).toHaveLength(0);
    page.conditions("build", []);
    page.conditions("build", building);
    expect(said()).toEqual([
      expect.stringContaining("Dev Container をビルド中…"),
    ]);
  });

  it("does not come back on screen when the fact it says is said again", () => {
    vi.useFakeTimers();
    const page = mount();
    page.report({ key: "state_not_saved", summary: "DevHub could not save." });
    wait(8_100);
    page.report({ key: "state_not_saved", summary: "DevHub could not save." });
    expect(toasts()).toHaveLength(0);
  });
});

/**
 * The one state that must never be missed: a stack that empties and leaves
 * its box behind is an invisible rectangle over the window's corner, taking
 * clicks for nothing.
 */
describe("the room the stack takes", () => {
  it("is none before anything has been said", () => {
    mount();
    expect(document.querySelector(".toast-stack")).toBeNull();
  });

  it("is the stack while there is a notice, and none again after", () => {
    const page = mount();
    page.report({ key: "repository_status", summary: GH_MISSING });
    expect(document.querySelector(".toast-stack")).not.toBeNull();
    page.resolve("repository_status");
    expect(document.querySelector(".toast-stack")).toBeNull();
  });
});

describe("a notice is drawn by its level", () => {
  it("an info with nothing but its summary is the one-line form", () => {
    const page = mount();
    page.report({ summary: "コピーしました: devhub://x", level: "info" });
    const toast = toasts()[0] as HTMLElement;
    expect(toast.dataset.level).toBe("info");
    expect(toast.dataset.quiet).toBe("");
    expect(toast.getAttribute("role")).toBe("status");
    expect(toast.querySelector(".toast-detail")).toBeNull();
    expect(toast.querySelector(".toast-actions")).toBeNull();
  });

  it("an info with a detail or a button is the full notice with the info mark", () => {
    const page = mount();
    page.report({
      summary: "a.txt は既にあります。",
      level: "info",
      actions: [{ label: "上書き", run: () => undefined }],
    });
    const toast = toasts()[0] as HTMLElement;
    expect(toast.dataset.quiet).toBeUndefined();
    expect(toast.querySelector(".mac-severity-info")).not.toBeNull();
    expect(toast.querySelector(".toast-actions")).not.toBeNull();
  });

  it("an error has its parts and no button of its own making", () => {
    const page = mount();
    page.report({ summary: "DevHub could not save.", detail: "disk full" });
    const toast = toasts()[0] as HTMLElement;
    expect(toast.dataset.level).toBe("error");
    expect(toast.dataset.quiet).toBeUndefined();
    expect(toast.getAttribute("role")).toBe("alert");
    expect(toast.querySelector(".mac-severity-error")).not.toBeNull();
    expect(toast.querySelector(".toast-actions")).toBeNull();
    expect(
      [...toast.querySelectorAll("button")].map((one) =>
        one.getAttribute("aria-label"),
      ),
    ).toEqual(["閉じる"]);
  });

  it("the notice's own answer is the last button", () => {
    const page = mount();
    page.report({
      summary: "設定を読み込めませんでした。",
      actions: [
        { label: "設定を開く", run: () => undefined },
        { label: "再試行", run: () => undefined },
      ],
    });
    const toast = toasts()[0] as HTMLElement;
    expect(
      [...toast.querySelectorAll(".toast-action")].map(
        (one) => one.textContent,
      ),
    ).toEqual(["設定を開く", "再試行"]);
  });

  it("every answer is a button of one kind, in the notice's order; only 「詳細をコピー」 is quiet, under the detail", () => {
    const page = mount();
    const terminal = vi.fn();
    page.report({
      summary: "エージェントを起動できませんでした。",
      technical: "spawn claude ENOENT",
      actions: [
        { label: "エージェントを閉じる", run: () => undefined },
        { label: "CLI をターミナルで開く", run: terminal },
        { label: "再試行", run: () => undefined },
      ],
    });
    const toast = toasts()[0] as HTMLElement;
    const words = (row: string) =>
      [...toast.querySelectorAll(`${row} button`)].map(
        (one) => one.textContent,
      );
    expect(words(".toast-more")).toEqual([COPY_DETAIL_LABEL]);
    expect(
      toast.querySelectorAll('.toast-actions [data-kind="quiet"]'),
    ).toHaveLength(0);
    expect(words(".toast-actions")).toEqual([
      "エージェントを閉じる",
      "CLI をターミナルで開く",
      "再試行",
    ]);
    fireEvent.click(
      screen.getByRole("button", { name: "CLI をターミナルで開く" }),
    );
    expect(terminal).toHaveBeenCalledOnce();
  });

  it("one bound to a condition has its level's mark, as every notice: severity is the mark only", () => {
    const page = mount();
    page.conditions("build", [
      { key: "build", level: "info", summary: "ビルド中…" },
    ]);
    const toast = toasts()[0] as HTMLElement;
    expect(toast.querySelector(".toast-mark.mac-severity-info")).not.toBeNull();
  });
});

describe("the stack", () => {
  it("never holds more than three: the oldest is in the history", () => {
    const page = mount();
    for (const n of [1, 2, 3, 4]) page.report({ summary: `failure ${n}` });
    expect(said()).toEqual([
      expect.stringContaining("failure 2"),
      expect.stringContaining("failure 3"),
      expect.stringContaining("failure 4"),
    ]);
  });
});

describe("a window with no room for every notice", () => {
  const box = (y: number, height: number) => ({
    x: 0,
    y,
    top: y,
    left: 0,
    width: 360,
    height,
  });
  const seen = () =>
    toasts()
      .filter((toast) => !toast.hasAttribute("data-waiting"))
      .map((toast) => toast.querySelector(".toast-summary")?.textContent);
  const counted = () => document.querySelector(".toast-counted")!;

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      box(0, 100) as DOMRect,
    );
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
      650,
    );
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(
      650,
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the newest over the composer's top, counts the rest, and brings one up as another goes, its time kept", () => {
    vi.useFakeTimers();
    const page = mount();
    const dock = document.createElement("div");
    dock.getBoundingClientRect = () => box(250, 400) as DOMRect;
    document.body.append(dock);
    let clear: (() => void) | undefined;
    act(() => {
      clear = keptClear(dock);
    });
    for (const n of [1, 2]) page.report({ summary: `failure ${n}` });
    expect(seen()).toEqual(["failure 1", "failure 2"]);
    expect(counted()).toHaveAttribute("data-waiting");
    page.report({ summary: "failure 3" });
    expect(seen()).toEqual(["failure 3"]);
    expect(counted()).not.toHaveAttribute("data-waiting");
    expect(counted()).toHaveTextContent("ほか 2 件の通知");
    // The time of the one seen runs out; the ones that waited are there.
    wait(HIDE_AFTER_SECONDS * 1000 + 500);
    expect(seen()).toEqual(["failure 1", "failure 2"]);
    act(() => clear?.());
    dock.remove();
  });

  it("makes way for the field the keys go to, and not for a press on a notice", () => {
    const page = mount();
    page.report({ summary: "failure 1" });
    const field = document.createElement("textarea");
    field.getBoundingClientRect = () => box(20, 20) as DOMRect;
    document.body.append(field);
    const down = () =>
      document.querySelector<HTMLElement>(".toast-stack")!.style.marginTop;
    expect(down()).toBe("");
    act(() => {
      field.focus();
    });
    expect(down()).toBe("40px");
    act(() => {
      (toasts()[0] as HTMLElement).focus();
    });
    expect(down()).toBe("40px");
    field.remove();
  });

  it("keeps the one the person is in, and shows all where there is room", () => {
    const page = mount();
    const dock = document.createElement("div");
    dock.getBoundingClientRect = () => box(250, 400) as DOMRect;
    document.body.append(dock);
    let clear: (() => void) | undefined;
    act(() => {
      clear = keptClear(dock);
    });
    page.report({ summary: "failure 1" });
    act(() => {
      (toasts()[0] as HTMLElement).focus();
    });
    page.report({ summary: "failure 2" });
    page.report({ summary: "failure 3" });
    expect(seen()).toEqual(["failure 1"]);
    act(() => clear?.());
    expect(seen()).toEqual(["failure 1", "failure 2", "failure 3"]);
    dock.remove();
  });
});

describe("copying a notice", () => {
  it("Cmd+C on a focused notice copies the selection, or all of it", () => {
    const page = mount();
    page.report({ summary: "DevHub could not save.", detail: "disk full" });
    const toast = toasts()[0] as HTMLElement;
    toast.focus();
    fireEvent.keyDown(toast, { key: "c", ...COMMAND_HELD });
    expect(page.writeClipboard).toHaveBeenLastCalledWith(
      "DevHub could not save.\ndisk full",
    );
    const detail = document.querySelector(".toast-detail");
    if (!detail) throw new Error("no detail");
    const range = document.createRange();
    range.selectNodeContents(detail);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    fireEvent.keyDown(toast, { key: "c", ...COMMAND_HELD });
    expect(page.writeClipboard).toHaveBeenLastCalledWith("disk full");
    document.getSelection()?.removeAllRanges();
  });
});

describe("a notice that asks for something typed", () => {
  it("draws a masked field, and its own answer takes what was typed", () => {
    const page = mount();
    const taken: unknown[] = [];
    page.conditions("ask", [
      {
        key: "ask:1",
        summary: "build.example.com のパスワード",
        input: {
          action: 1,
          label: "パスワード",
          remember: "DevHub に覚えさせる",
        },
        actions: [
          { label: "やめる", run: (typed) => taken.push(["no", typed]) },
          { label: "送る", run: (typed) => taken.push(["yes", typed]) },
        ],
      },
    ]);
    const field = screen.getByLabelText("パスワード");
    expect(field).toHaveAttribute("type", "password");
    const send = screen.getByRole("button", { name: "送る" });
    // Nothing typed: nothing to answer with.
    expect(send).toBeDisabled();
    expect(screen.getByRole("button", { name: "やめる" })).toBeEnabled();
    fireEvent.change(field, { target: { value: "typed-for-tests" } });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "DevHub に覚えさせる" }),
    );
    fireEvent.keyDown(field, { key: "Enter" });
    expect(taken).toEqual([
      ["yes", { text: "typed-for-tests", remember: true }],
    ]);
    // What was typed is in the field and nowhere else in the page.
    expect(document.body.textContent).not.toContain("typed-for-tests");
  });
});
