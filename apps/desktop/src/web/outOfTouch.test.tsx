// @vitest-environment jsdom
/**
 * What the page says while it is out of touch with DevHub (`OutOfTouch.tsx`,
 * the failures' store and the phone's one stack of notices).
 */

import { draftIn, type DraftFor } from "../model/draft.js";
import { anAgentId } from "../model/ids.testKit";
import { taskId } from "../model/orchestrationIds";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { picturesHere } from "../shell/draftPictures";
import { forgetDrafts, wordsWritten } from "../shell/draftBook";
import type { CallsWaiting } from "./calls";
import type { LinkState } from "./link";
import { BarLine, TouchProvider, useTouchNotices } from "./OutOfTouch";
import { PhoneUiLayer, PhoneUiStore } from "./phoneUi";
import { draftKey } from "../model/draft";
import { holdsUnsentWords, keptDrafts } from "./unsent";
import { FailureStore } from "./WebApp";
import { operationFailed, toAppError } from "../shell/failure";
import { APP_ERROR_SUMMARY } from "../model/failureCatalogue";

const NOON = new Date("2026-12-01T12:34:00").getTime();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOON + 60_000);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Notices({ store }: { readonly store: PhoneUiStore }) {
  return <PhoneUiLayer store={store} notices={useTouchNotices()} />;
}

function fixture() {
  let state: LinkState = { kind: "current" };
  let waiting: CallsWaiting | undefined;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const pressed: Record<"connect" | "retry" | "giveUp" | "reload", Mock> = {
    connect: vi.fn(),
    retry: vi.fn(),
    giveUp: vi.fn(),
    reload: vi.fn(),
  };
  render(
    <TouchProvider
      value={{
        link: { state: () => state, subscribe, connect: pressed.connect },
        calls: {
          waiting: () => waiting,
          subscribe,
          retry: pressed.retry,
          giveUp: pressed.giveUp,
        },
        reload: pressed.reload,
      }}
    >
      <header data-testid="bar">
        <BarLine subtitle="devhub" />
      </header>
      <Notices store={new PhoneUiStore()} />
    </TouchProvider>,
  );
  const tell = (how: () => void) =>
    act(() => {
      how();
      for (const listener of [...listeners]) listener();
    });
  return {
    pressed,
    bar: () => screen.getByTestId("bar").textContent,
    link: (next: LinkState) => tell(() => (state = next)),
    calls: (next: CallsWaiting | undefined) => tell(() => (waiting = next)),
  };
}

describe("a page that is behind", () => {
  it("says in the pane's bar what it does about it and of when it is, in place of the subtitle, until it is current", () => {
    const { bar, link } = fixture();
    expect(bar()).toBe("devhub");
    link({ kind: "behind", since: NOON });
    const wait = screen.getByRole("status");
    expect(wait.textContent).toBe("DevHub に接続中… 12:34\u00a0時点の表示");
    // The one wait's own threshold (`wait.css`); the subtitle goes by the same.
    expect(wait.hasAttribute("data-at-once")).toBe(false);
    expect(screen.getByText("devhub").hasAttribute("data-waited")).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    link({ kind: "current" });
    expect(bar()).toBe("devhub");
    expect(screen.getByText("devhub").hasAttribute("data-waited")).toBe(false);
  });

  it("says why in a notice once there is a why, with a way to try now", () => {
    const { link, pressed } = fixture();
    link({ kind: "behind", since: NOON, reason: "圏外です。" });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "DevHub から最新の状態を受け取れません。",
    );
    expect(alert.textContent).toContain("圏外です。表示は 12:34 時点のもの");
    fireEvent.click(screen.getByRole("button", { name: "今すぐ再接続" }));
    expect(pressed.connect).toHaveBeenCalledTimes(1);
    link({ kind: "current" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says it is of the DevHub before, and asks before it begins again", () => {
    const { bar, link, pressed } = fixture();
    link({ kind: "replaced", since: NOON, anotherBuild: false });
    expect(bar()).toBe("DevHub の再起動前（12:34）の表示");
    expect(screen.getByText("DevHub が再起動しました。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    expect(pressed.reload).toHaveBeenCalledTimes(1);
    link({ kind: "replaced", since: NOON, anotherBuild: true });
    expect(screen.getByText("DevHub が新しくなりました。")).toBeTruthy();
    expect(screen.getByText(/操作も受け付けられません/u)).toBeTruthy();
  });
});

describe("a call that got no answer", () => {
  it("is said with why and how many wait, and is the person's to go on with or give up", () => {
    const { calls, pressed } = fixture();
    calls({
      count: 2,
      summary: "DevHub から応答がありません。",
      detail: "DevHub が 30 秒以内に応答しませんでした。",
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "DevHub が 30 秒以内に応答しませんでした。",
    );
    expect(alert.textContent).toContain("2 件");
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    fireEvent.click(screen.getByRole("button", { name: "やめる" }));
    expect(pressed.retry).toHaveBeenCalledTimes(1);
    expect(pressed.giveUp).toHaveBeenCalledTimes(1);
  });
});

describe("what went wrong on the page", () => {
  it("is a notice, said once however often it happens, until it is put away", () => {
    const failures = new FailureStore();
    failures.raise(
      operationFailed("できませんでした。", "ディスクがいっぱいです。"),
    );
    failures.raise(operationFailed("別の失敗。"));
    failures.raise(
      operationFailed("できませんでした。", "ディスクがいっぱいです。"),
    );
    expect(failures.current().map((each) => each.summary)).toEqual([
      "別の失敗。",
      "できませんでした。",
    ]);
    failures.current()[1]?.close?.();
    expect(failures.current().map((each) => each.summary)).toEqual([
      "別の失敗。",
    ]);
  });
});

describe("what the page did not expect", () => {
  it("is one sentence, its own words behind 詳細をコピー", () => {
    const failures = new FailureStore();
    failures.raise(toAppError(new TypeError("x is undefined")));
    const [notice] = failures.current();
    expect(notice?.summary).toBe(APP_ERROR_SUMMARY.unexpected_failure);
    expect(notice?.detail).toBeUndefined();
    // Its 「詳細をコピー」 is made of it where it is drawn.
    expect(notice?.technical).toContain("x is undefined");
  });
});

describe("words not sent", () => {
  afterEach(() => {
    forgetDrafts();
    keptDrafts.clear();
    document.body.innerHTML = "";
  });

  it("are in a field, a picture DevHub does not keep, or kept for a pane that is not shown", () => {
    expect(holdsUnsentWords(document)).toBe(false);
    document.body.innerHTML = "<textarea></textarea>";
    expect(holdsUnsentWords(document)).toBe(false);
    document.querySelector("textarea")!.value = "途中";
    expect(holdsUnsentWords(document)).toBe(true);
    // A secret's field is no draft's: what is typed there is there alone.
    document.body.innerHTML = '<input type="password">';
    document.querySelector("input")!.value = "typed-for-tests-only";
    expect(holdsUnsentWords(document)).toBe(true);
    document.body.innerHTML = "";
    picturesHere.set("p-1", "上限");
    expect(holdsUnsentWords(document)).toBe(true);
    picturesHere.clear();
    expect(holdsUnsentWords(document)).toBe(false);
    wordsWritten({ kind: "instruction", task: taskId(7) }, "見て");
    expect(holdsUnsentWords(document)).toBe(true);
  });

  it("are not those DevHub has as that very draft, whatever their field shows", () => {
    const [mine, others] = ["A1", "A2"].map((agentId) =>
      draftIn(anAgentId(agentId)),
    ) as [DraftFor, DraftFor];
    document.body.innerHTML = "<textarea data-draft></textarea>";
    document.querySelector("textarea")!.value = "途中";
    wordsWritten(mine, "途中");
    // Another Agent's.
    keptDrafts.set(draftKey(others), "途中");
    expect(holdsUnsentWords(document)).toBe(true);
    // Typed on since it was told.
    keptDrafts.set(draftKey(mine), "途");
    expect(holdsUnsentWords(document)).toBe(true);
    keptDrafts.set(draftKey(mine), "途中");
    expect(holdsUnsentWords(document)).toBe(false);
    document.body.append(
      Object.assign(document.createElement("textarea"), { value: "別の欄" }),
    );
    expect(holdsUnsentWords(document)).toBe(true);
  });
});
