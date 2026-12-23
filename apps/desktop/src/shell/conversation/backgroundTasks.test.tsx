// @vitest-environment jsdom

/**
 * What the Agent has working in the background, under the composer: a quiet
 * line while anything is, opened into a list whose each line goes to the call
 * that started it.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { applyEvent } from "../../model/transcriptFold";
import {
  entryId,
  type ConversationEvent,
  type RunningTask,
} from "../../model/conversation";
import { backgroundSentence, type BackgroundRow } from "./BackgroundTasks";
import {
  draw,
  entry,
  fakeActions,
  installResizeObserver,
} from "./surface.testKit";
import { WIDE_PANE_PX } from "./subagentLayout";
import {
  assistant,
  entryEvent,
  tool,
  foldedTranscript,
  USAGE,
} from "./transcripts.fixture";

beforeAll(() => {
  installResizeObserver();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

const SERVER: RunningTask = {
  id: "b1",
  kind: "shell",
  title: "Start the dev server",
  call: entryId("tool:dev"),
  startedAt: undefined,
  stoppable: true,
};
const RESEARCH: RunningTask = {
  id: "a1",
  kind: "subagent",
  title: "Research the parser",
  call: undefined,
  startedAt: undefined,
  stoppable: true,
};

function running(...tasks: RunningTask[]): ConversationEvent {
  return { type: "background-tasks", tasks };
}

function withTasks(...tasks: RunningTask[]) {
  return foldedTranscript([
    entryEvent(
      tool("tool:dev", "Bash: npm run dev", {
        input: { command: "npm run dev", run_in_background: true },
        background: { state: "running", summary: undefined },
      }),
    ),
    running(...tasks),
  ]);
}

function toggle(): HTMLElement {
  return screen.getByRole("button", {
    name: /^バックグラウンドタスク \d+ 件$/,
  });
}

describe("the background tasks line", () => {
  it("is not drawn while nothing works in the background", () => {
    draw(withTasks());
    expect(
      document.querySelector(".conversation-background-toggle"),
    ).toBeNull();
    // The context readout's row is there all the same.
    expect(document.querySelector(".conversation-footer-row")).not.toBeNull();
  });

  it("says how many and what they are, folded, beside the context readout", () => {
    draw(withTasks(SERVER, RESEARCH));
    expect(toggle()).toHaveAccessibleName("バックグラウンドタスク 2 件");
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).toHaveTextContent(
      "Start the dev server, Research the parser",
    );
    expect(
      screen.queryByRole("list", { name: "バックグラウンドタスク" }),
    ).toBeNull();
    expect(toggle().parentElement).toHaveClass("conversation-footer-row");
    expect(toggle().closest(".conversation-footer")?.parentElement).toHaveClass(
      "conversation-composer",
    );
  });

  it("opens into a list of each task: its state as a call's glyph, its title and its kind", () => {
    draw(withTasks(SERVER, RESEARCH));
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    const list = screen.getByRole("list", { name: "バックグラウンドタスク" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Start the dev serverシェル",
      "Research the parserサブエージェント",
    ]);
    for (const item of items) {
      const mark = within(item).getByRole("img");
      expect(mark).toHaveClass("mac-status");
      expect(mark).toHaveAccessibleName("処理中");
      // The glyph leads the line.
      expect(mark.parentElement!.firstElementChild).toBe(mark);
    }
  });

  it("opens under the row, across the composer's width, not beside the context readout", () => {
    draw(
      applyEvent(withTasks(SERVER, RESEARCH), {
        type: "usage",
        usage: { ...USAGE, contextTokens: 90_000, contextWindow: 200_000 },
      }),
    );
    fireEvent.click(toggle());
    const list = screen.getByRole("list", { name: "バックグラウンドタスク" });
    const footer = list.parentElement!;
    expect(footer).toHaveClass("conversation-footer");
    const row = footer.querySelector(":scope > .conversation-footer-row")!;
    expect(row).toContainElement(toggle());
    expect(row.querySelector(".conversation-context")).not.toBeNull();
    expect(row).not.toContainElement(list);
    expect(row.nextElementSibling).toBe(list);
  });

  it("lets a task go once it has ended, and goes away with the last", () => {
    const both = withTasks(SERVER, RESEARCH);
    const view = draw(both);
    fireEvent.click(toggle());
    const one = applyEvent(both, running(RESEARCH));
    view.redraw(one);
    expect(toggle()).toHaveAccessibleName("バックグラウンドタスク 1 件");
    const list = screen.getByRole("list", { name: "バックグラウンドタスク" });
    expect(list).not.toHaveTextContent("Start the dev server");
    view.redraw(applyEvent(one, running()));
    expect(
      document.querySelector(".conversation-background-toggle"),
    ).toBeNull();
    expect(
      screen.queryByRole("list", { name: "バックグラウンドタスク" }),
    ).toBeNull();
  });

  it("goes to the call that started a task, opened, and has nowhere to go before the CLI names it", () => {
    draw(withTasks(SERVER, RESEARCH));
    fireEvent.click(toggle());
    const call = entry("tool:dev");
    const fold = call.querySelector("details.conversation-tool");
    expect(fold).not.toHaveAttribute("open");
    fireEvent.click(
      screen.getByRole("button", { name: /Start the dev server/ }),
    );
    expect(fold).toHaveAttribute("open");
    expect(call.scrollIntoView).toHaveBeenCalled();
    expect(document.activeElement).toBe(fold?.querySelector("summary"));
    // The subagent's call is not known yet: its line is words, not a button.
    expect(
      screen.queryByRole("button", { name: /Research the parser/ }),
    ).toBeNull();
    expect(
      screen.getByRole("list", { name: "バックグラウンドタスク" }),
    ).toHaveTextContent("Research the parser");
  });
});

describe("a subagent among the background tasks", () => {
  const SURVEY: RunningTask = {
    id: "a2",
    kind: "subagent",
    title: "Survey the parsers",
    call: entryId("tool:survey"),
    startedAt: undefined,
    stoppable: true,
  };
  const WORKING = foldedTranscript([
    entryEvent(
      tool("tool:survey", "Agent: Survey the parsers", {
        name: "エージェント",
        status: "succeeded",
        spawns: {
          label: "survey",
          prompt: "survey them",
          model: undefined,
          state: "running",
          takesMessages: false,
        },
      }),
    ),
    entryEvent(
      assistant("survey-says", "reading lib/", { parent: "tool:survey" }),
    ),
    running(SURVEY),
  ]);

  /** A pane of a given width, as every ResizeObserver reports it. */
  function paneWidth(width: number) {
    globalThis.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback(
          [
            {
              target,
              contentRect: { width },
            } as unknown as ResizeObserverEntry,
          ],
          this as unknown as ResizeObserver,
        );
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }

  afterEach(() => {
    delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    installResizeObserver();
  });

  it("fills the pane when opened, in a narrow pane and a wide one alike, and Back returns to the conversation", () => {
    for (const width of [600, WIDE_PANE_PX + 200]) {
      cleanup();
      paneWidth(width);
      draw(WORKING);
      fireEvent.click(toggle());
      fireEvent.click(
        screen.getByRole("button", { name: /Survey the parsers/ }),
      );
      const pane = screen.getByRole("region", {
        name: "サブエージェント: survey",
      });
      expect(pane).toHaveAttribute("data-place", "maximized");
      expect(pane).toContainElement(entry("survey-says"));
      expect(
        document.querySelector('[data-view="conversation"]'),
      ).not.toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "会話に戻る" }));
      expect(
        document.querySelector('[data-view="conversation"]'),
      ).toBeVisible();
    }
  });
});

describe("how long a background task has run", () => {
  it("ticks on each task whose start the CLI wrote, and says nothing for one it did not", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-20T10:03:12Z"));
    try {
      const started = Date.parse("2026-09-20T10:00:00Z");
      draw(withTasks({ ...SERVER, startedAt: started }, RESEARCH));
      fireEvent.click(toggle());
      const items = within(
        screen.getByRole("list", { name: "バックグラウンドタスク" }),
      ).getAllByRole("listitem");
      const elapsed = (item: HTMLElement) =>
        item.querySelector(".conversation-background-elapsed");
      expect(elapsed(items[0]!)).toHaveTextContent("3 分 12 秒");
      expect(elapsed(items[1]!)).toBeNull();
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(elapsed(items[0]!)).toHaveTextContent("3 分 17 秒");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("stopping a background task", () => {
  const TEAMMATE: RunningTask = {
    id: "teammate:reviewer",
    kind: "teammate",
    title: "reviewer",
    call: undefined,
    startedAt: undefined,
    stoppable: { reason: "A teammate can't be stopped from here." },
  };

  function item(title: string): HTMLElement {
    const list = screen.getByRole("list", { name: "バックグラウンドタスク" });
    return within(list)
      .getAllByRole("listitem")
      .find((each) => each.textContent?.includes(title))!;
  }

  it("has Stop at the right end of each task's line", () => {
    draw(withTasks(SERVER, RESEARCH));
    fireEvent.click(toggle());
    for (const title of ["Start the dev server", "Research the parser"]) {
      const row = item(title).querySelector(".conversation-background-row")!;
      const stop = within(item(title)).getByRole("button", { name: "停止" });
      expect(stop).toBeEnabled();
      expect(row.lastElementChild).toBe(stop);
    }
  });

  it("says every kind in a word of the person's, one only the CLI names included", () => {
    draw(
      withTasks(
        TEAMMATE,
        { ...RESEARCH, id: "w1", kind: "workflow", title: "release" },
        { ...RESEARCH, id: "m1", kind: "some_kind", title: "live updates" },
      ),
    );
    fireEvent.click(toggle());
    expect(item("reviewer")).toHaveTextContent("チームメイト");
    expect(item("release")).toHaveTextContent("ワークフロー");
    expect(item("live updates")).toHaveTextContent("タスク");
    expect(item("live updates")).not.toHaveTextContent("some_kind");
  });

  it("is greyed for a task that cannot be stopped, its tooltip saying why", () => {
    const { actions } = draw(withTasks(SERVER, TEAMMATE));
    fireEvent.click(toggle());
    const stop = within(item("reviewer")).getByRole("button", {
      name: "停止",
    });
    expect(stop).toBeDisabled();
    expect(stop).toHaveAttribute(
      "title",
      "A teammate can't be stopped from here.",
    );
    fireEvent.click(stop);
    expect(within(item("reviewer")).queryByRole("group")).toBeNull();
    expect(actions.stopTask).not.toHaveBeenCalled();
  });

  it("asks once more, in words for its kind, and stops only when asked to", () => {
    const { actions } = draw(withTasks(SERVER, RESEARCH));
    fireEvent.click(toggle());
    fireEvent.click(
      within(item("Start the dev server")).getByRole("button", {
        name: "停止",
      }),
    );
    const asking = within(item("Start the dev server")).getByRole("group", {
      name: "停止",
    });
    expect(asking).toHaveTextContent(
      "このバックグラウンドシェルを停止しますか？ 実行中のコマンドは終了します。",
    );
    expect(asking).toHaveClass("conversation-confirm");
    expect(actions.stopTask).not.toHaveBeenCalled();
    fireEvent.click(within(asking).getByRole("button", { name: "キャンセル" }));
    expect(
      within(item("Start the dev server")).queryByRole("group"),
    ).toBeNull();

    fireEvent.click(
      within(item("Research the parser")).getByRole("button", { name: "停止" }),
    );
    const again = within(item("Research the parser")).getByRole("group", {
      name: "停止",
    });
    expect(again).toHaveTextContent(
      "このサブエージェントを停止しますか？ ここまでの作業は残り、自動では再開しません。",
    );
    fireEvent.click(within(again).getByRole("button", { name: "停止" }));
    expect(actions.stopTask).toHaveBeenCalledWith("a1");
    // The task stays listed until the CLI says it ended.
    expect(item("Research the parser")).toBeDefined();
    expect(within(item("Research the parser")).queryByRole("group")).toBeNull();
  });

  it("leaves the list when the CLI's account of it says it ended", () => {
    const view = draw(withTasks(SERVER, RESEARCH));
    fireEvent.click(toggle());
    fireEvent.click(
      within(item("Research the parser")).getByRole("button", { name: "停止" }),
    );
    fireEvent.click(
      within(item("Research the parser"))
        .getAllByRole("button", { name: "停止" })
        .at(-1)!,
    );
    view.redraw(applyEvent(withTasks(SERVER, RESEARCH), running(SERVER)));
    const list = screen.getByRole("list", { name: "バックグラウンドタスク" });
    expect(list).not.toHaveTextContent("Research the parser");
    expect(list).toHaveTextContent("Start the dev server");
  });

  it("says so when stopping failed", async () => {
    const refused = new Error("the Agent is not running");
    const actions = fakeActions({
      stopTask: vi.fn(() => Promise.reject(refused)),
    });
    draw(withTasks(SERVER), actions);
    fireEvent.click(toggle());
    fireEvent.click(
      within(item("Start the dev server")).getByRole("button", {
        name: "停止",
      }),
    );
    await act(async () => {
      fireEvent.click(
        within(item("Start the dev server"))
          .getAllByRole("button", { name: "停止" })
          .at(-1)!,
      );
    });
    expect(actions.reportFailure).toHaveBeenCalledWith(refused);
  });
});

describe("what else works for the Agent", () => {
  const row = (over: Partial<BackgroundRow>): BackgroundRow => ({
    id: "agent-2",
    title: "!12 の対応",
    kind: "Bash: npm test",
    phase: "running",
    mark: { status: "working", word: "処理中" },
    since: undefined,
    call: undefined,
    ...over,
  });
  const drawRows = (rows: readonly BackgroundRow[], actions = fakeActions()) =>
    draw(
      withTasks(SERVER),
      actions,
      false,
      "",
      undefined,
      undefined,
      undefined,
      {
        shownHere: { agents: [], rows },
      },
    );
  const items = () =>
    within(
      screen.getByRole("list", { name: "バックグラウンドタスク" }),
    ).getAllByRole("listitem");

  it("is counted, named and listed with the CLI's tasks, after them", () => {
    drawRows([row({})]);
    expect(toggle()).toHaveAccessibleName("バックグラウンドタスク 2 件");
    expect(toggle()).toHaveTextContent("Start the dev server, !12 の対応");
    fireEvent.click(toggle());
    expect(items().map((item) => item.textContent)).toEqual([
      "Start the dev serverシェル",
      "!12 の対応Bash: npm test",
    ]);
  });

  it("says how many wait or failed beside the count", () => {
    expect(backgroundSentence([row({ phase: "done" })])).toBeUndefined();
    expect(backgroundSentence([row({}), row({ phase: "queued" })])).toBe(
      "バックグラウンドタスク 2 件（キュー待ち 1）",
    );
    expect(
      backgroundSentence([
        row({ phase: "queued" }),
        row({ phase: "queued" }),
        row({ phase: "failed" }),
      ]),
    ).toBe("バックグラウンドタスク 3 件（キュー待ち 2・失敗 1）");
  });

  it("is stopped as a task is: asked once more, then by its own way", () => {
    const run = vi.fn(() => Promise.resolve());
    const { actions } = drawRows([
      row({ stop: { stoppable: true, question: "止めますか？", run } }),
    ]);
    fireEvent.click(toggle());
    const item = items()[1]!;
    fireEvent.click(within(item).getByRole("button", { name: "停止" }));
    const asking = within(item).getByRole("group", { name: "停止" });
    expect(asking).toHaveTextContent("止めますか？");
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(within(asking).getByRole("button", { name: "停止" }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(actions.stopTask).not.toHaveBeenCalled();
  });

  it("says in full why one failed, and offers what can be done where Stop would be; a failure of that is reported", async () => {
    const refused = new Error("it is with the main leader already");
    const run = vi.fn(() => Promise.reject(refused));
    const { actions } = drawRows([
      row({
        phase: "failed",
        mark: { status: "failed", word: "失敗" },
        kind: "失敗",
        detail: "its agent failed\nas it read the task",
        acts: [{ label: "取り消し", tip: "この配信を取り下げる", run }],
      }),
    ]);
    fireEvent.click(
      screen.getByRole("button", {
        name: "バックグラウンドタスク 2 件（失敗 1）",
      }),
    );
    const item = items()[1]!;
    expect(
      item.querySelector(".conversation-background-detail")!.textContent,
    ).toBe("its agent failed\nas it read the task");
    expect(within(item).queryByRole("button", { name: "停止" })).toBeNull();
    await act(async () => {
      fireEvent.click(
        within(item).getByRole("button", { name: "取り消し: !12 の対応" }),
      );
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(actions.reportFailure).toHaveBeenCalledWith(refused);
  });

  it("stops counting the time of one that has ended", () => {
    drawRows([row({ phase: "failed", since: 1_000, until: 66_000 })]);
    fireEvent.click(document.querySelector(".conversation-background-toggle")!);
    expect(
      items()[1]!.querySelector(".conversation-background-elapsed"),
    ).toHaveTextContent("1 分 05 秒");
  });
});
