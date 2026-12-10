// @vitest-environment jsdom

/**
 * Where the application says what is wrong with the application.
 *
 * One place: the toast stack, on a page of its own, drawing what main's
 * notice board holds (`main/shell/noticeBoard.ts`). These tests put the two
 * together through a bridge that is only the wire between them, so what is
 * asserted is what the person sees: a failure that keeps failing does not
 * pile up or blink, one that is resolved goes, one the person put away stays
 * away while it stands, and a button does what main said it does.
 *
 * The page has no model, so this mounts no provider and no client.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_NOTICE_SECONDS,
  type NoticeSettingsWire,
  type ToastWire,
} from "../../ipc/contract";
import { NoticeJournal } from "../../main/diagnostics/notices";
import { NoticeBoard, type Notice } from "../../main/shell/noticeBoard";
import { ToastsApp } from "./ToastsApp";

const GH_MISSING = "`gh` is not on the PATH DevHub was given.";

/**
 * jsdom has no `ResizeObserver`, and the page measures itself with one.
 *
 * Stubbed rather than guarded in the product: a page that quietly stopped
 * measuring would be a notice view that is never sized and never seen, which
 * is the failure this whole arrangement exists to stop.
 */
class NoLayout {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoLayout as unknown as typeof ResizeObserver;

/** Main's board and the page, joined by the wire `ToastsBridge` is. */
function mount(
  options: { readonly before?: (board: NoticeBoard) => void } = {},
) {
  const sizes: string[] = [];
  let drawn: (toasts: readonly ToastWire[]) => void = () => undefined;
  let settings: (settings: NoticeSettingsWire) => void = () => undefined;
  const writeClipboard = vi.fn((_text: string) => Promise.resolve());
  let listening = 0;
  const board = new NoticeBoard({
    changed: () => {
      drawn(board.toasts());
    },
    journal: new NoticeJournal({ write: () => undefined }),
  });
  options.before?.(board);

  window.devhub = {
    onNotices: (listener: (toasts: readonly ToastWire[]) => void) => {
      drawn = listener;
      return () => undefined;
    },
    onNoticeSettings: (listener: (next: NoticeSettingsWire) => void) => {
      settings = listener;
      return () => undefined;
    },
    reportListening: () => {
      listening += 1;
      // Main answers with what is on screen.
      drawn(board.toasts());
    },
    act: (id: number, index: number) => {
      board.act(id, index);
    },
    hide: (id: number, reason: "person" | "timeout") => {
      board.hide(id, reason);
    },
    seen: (id: number) => {
      board.seen(id);
    },
    reportToastsSize: (size: { width: number; height: number }) => {
      sizes.push(`${String(size.width)}x${String(size.height)}`);
    },
    writeClipboard,
  } as unknown as typeof window.devhub;

  render(<ToastsApp />);

  return {
    board,
    sizes,
    writeClipboard,
    listening: () => listening,
    report: (notice: Notice) => act(() => board.report(notice)),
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
  it("says it is listening once, and draws what was said before it was there", () => {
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

  it("give `Cmd+Q D` the newest, and then the other", () => {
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
      stays: true,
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
      expect.stringContaining("「再試行」を完了できませんでした。"),
    ]);
    expect(said()[0]).toContain("the host is gone");
  });
});

describe("a toast's time on screen", () => {
  it("hides itself after eight seconds, kept in the history unread", () => {
    vi.useFakeTimers();
    const page = mount();
    page.report({ key: "state_not_saved", summary: "DevHub could not save." });
    wait(DEFAULT_NOTICE_SECONDS * 1000 - 100);
    expect(toasts()).toHaveLength(1);
    wait(200);
    expect(toasts()).toHaveLength(0);
    expect(page.board.history()).toEqual([
      expect.objectContaining({
        summary: "DevHub could not save.",
        open: true,
        unread: true,
      }),
    ]);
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

  it("is not the clock's for a notice waiting on the person", () => {
    vi.useFakeTimers();
    const page = mount();
    page.report({
      key: "tailscale-sign-in-waiting:ssh:devbox",
      summary: "Waiting for Tailscale sign-in.",
      stays: true,
    });
    page.report({ key: "repository_status", summary: GH_MISSING });
    wait((DEFAULT_NOTICE_SECONDS + 1) * 1000);
    expect(said()).toEqual([
      expect.stringContaining("Waiting for Tailscale sign-in."),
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
 * The size the view is given, and the one report that must never be missed:
 * a stack that empties and does not say so leaves an invisible rectangle over
 * the editor's corner, taking clicks for nothing.
 */
describe("how much room the page says it needs", () => {
  it("says nothing before anything has been said", () => {
    const { sizes } = mount();
    expect(sizes).toEqual([]);
  });

  it("is the stack's size while there is a notice, and nothing again after", () => {
    const page = mount();
    const measured = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function boxed(this: Element) {
      return this.classList.contains("toast-stack")
        ? ({ width: 320, height: 96 } as DOMRect)
        : ({ width: 0, height: 0 } as DOMRect);
    };
    try {
      page.report({ key: "repository_status", summary: GH_MISSING });
      expect(page.sizes.at(-1)).toBe("320x96");
      page.resolve("repository_status");
      expect(page.sizes.at(-1)).toBe("0x0");
    } finally {
      Element.prototype.getBoundingClientRect = measured;
    }
  });
});

describe("copying a notice", () => {
  it("a status has no Copy button", () => {
    const page = mount();
    page.report({ summary: "コピーしました: devhub://x", level: "info" });
    expect(
      screen.queryByRole("button", { name: "エラーメッセージをコピー" }),
    ).toBeNull();
  });

  it("an error has a Copy button that copies summary and detail", async () => {
    const page = mount();
    page.report({ summary: "DevHub could not save.", detail: "disk full" });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "エラーメッセージをコピー" }),
      );
      await Promise.resolve();
    });
    expect(page.writeClipboard).toHaveBeenCalledWith(
      "DevHub could not save.\ndisk full",
    );
  });

  it("Cmd+C on a focused notice copies the selection, or all of it", () => {
    const page = mount();
    page.report({ summary: "DevHub could not save.", detail: "disk full" });
    const toast = toasts()[0] as HTMLElement;
    toast.focus();
    fireEvent.keyDown(toast, { key: "c", metaKey: true });
    expect(page.writeClipboard).toHaveBeenLastCalledWith(
      "DevHub could not save.\ndisk full",
    );
    const detail = document.querySelector(".toast-detail");
    if (!detail) throw new Error("no detail");
    const range = document.createRange();
    range.selectNodeContents(detail);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    fireEvent.keyDown(toast, { key: "c", metaKey: true });
    expect(page.writeClipboard).toHaveBeenLastCalledWith("disk full");
    document.getSelection()?.removeAllRanges();
  });
});
