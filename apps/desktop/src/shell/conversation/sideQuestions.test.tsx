// @vitest-environment jsdom

/** `/btw`: the side questions' pane, and the ways to it and out of it. */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Aside } from "../../model/aside";
import type { Transcript } from "../../model/conversation";
import { hostPlatform } from "../../model/keyNotation";
import { ASIDES_PANE, asideRow, quotedAside } from "./SideQuestions";
import { WIDE_PANE_PX } from "./subagentLayout";
import { draw, fakeActions, installResizeObserver } from "./surface.testKit";
import {
  assistant,
  opened,
  entryEvent,
  tool,
  toolRequest,
  foldedTranscript,
} from "./transcripts.fixture";

const SUBMIT = hostPlatform() === "mac" ? { metaKey: true } : { ctrlKey: true };

const ANSWERED: Aside = {
  id: "q1",
  question: "which file?",
  by: undefined,
  at: 0,
  outcome: { kind: "answered", answer: "config.toml" },
};

const base = foldedTranscript([entryEvent(assistant("hello", "working"))]);
const withAsides = (asides: readonly Aside[]): Transcript => ({
  ...base,
  asides,
  session: { ...base.session, aside: { way: "fork", tools: "none" } },
});

function paneWidth(width: number) {
  globalThis.ResizeObserver = class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      this.callback(
        [{ target, contentRect: { width } } as unknown as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      );
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

describe("the questions' line under the composer", () => {
  const OPEN: Aside = {
    id: "q2",
    question: "and why?",
    by: undefined,
    at: 7,
    outcome: undefined,
  };

  it("is not there before the first question", () => {
    expect(asideRow([])).toBeUndefined();
  });

  it("is at work on the open one, and counts its time from when it was asked", () => {
    expect(asideRow([ANSWERED, OPEN])).toEqual({
      id: ASIDES_PANE,
      title: "横の質問: and why?",
      kind: "回答中",
      phase: "running",
      mark: { status: "working", word: "処理中" },
      since: 7,
      call: ASIDES_PANE,
    });
  });

  it("stays once all are answered, with how many there are and nothing at work", () => {
    expect(asideRow([ANSWERED, { ...ANSWERED, id: "q2" }])).toEqual({
      id: ASIDES_PANE,
      title: "横の質問: which file?",
      kind: "2 件",
      phase: "done",
      mark: { status: "done", word: "完了" },
      since: undefined,
      call: ASIDES_PANE,
    });
  });
});

const composer = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "エージェントへのメッセージ",
  });
const pane = () => screen.queryByRole("region", { name: "横の質問" });

async function typed(line: string) {
  fireEvent.change(composer(), { target: { value: line } });
  await act(async () => {
    fireEvent.keyDown(composer(), { key: "Enter", ...SUBMIT });
  });
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  installResizeObserver();
});

describe("a question on the side", () => {
  it("is asked from the composer, never sent, and opens its pane beside the conversation", async () => {
    paneWidth(WIDE_PANE_PX);
    const actions = fakeActions();
    draw(withAsides([]), actions);
    expect(pane()).toBeNull();
    await typed("/btw which file?");
    expect(actions.askAside).toHaveBeenCalledWith("which file?");
    expect(actions.send).not.toHaveBeenCalled();
    expect(composer()).toHaveValue("");
    expect(pane()).toHaveAttribute("data-place", "beside");
    expect(within(pane()!).getByText("ツールなし")).toBeInTheDocument();
  });

  it("fills a narrow pane, with the way back", async () => {
    paneWidth(400);
    draw(withAsides([ANSWERED]), fakeActions());
    await typed("/btw");
    expect(pane()).toHaveAttribute("data-place", "maximized");
    // One field to write in, which has the keys.
    const field = within(pane()!).getByRole("textbox", { name: "横の質問" });
    expect(screen.getAllByRole("textbox")).toEqual([field]);
    expect(field).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "会話に戻る" }));
    expect(pane()).toBeNull();
    expect(composer()).toBeVisible();
    // Its line under the composer leads back.
    expect(screen.getByText("横の質問: which file?")).toBeInTheDocument();
  });

  it("quoted where it fills the pane, brings the conversation back with it", async () => {
    paneWidth(400);
    draw(withAsides([ANSWERED]), fakeActions());
    await typed("/btw");
    fireEvent.click(screen.getByRole("button", { name: "メインに引用" }));
    expect(pane()).toBeNull();
    expect(composer().value.trim()).toBe(quotedAside(ANSWERED));
  });

  it("filling the pane, still says what waits for the person, which leads back", async () => {
    paneWidth(400);
    const asked = foldedTranscript([
      entryEvent(tool("bash", "Bash: npm test", { status: "running" })),
      opened(toolRequest("r1", "bash")),
    ]);
    draw(
      { ...asked, asides: [ANSWERED], session: withAsides([]).session },
      fakeActions(),
    );
    await typed("/btw");
    fireEvent.click(
      screen.getByRole("button", { name: /回答待ちのリクエスト 1 件/ }),
    );
    expect(pane()).toBeNull();
    expect(composer()).toBeVisible();
  });

  it("gives the line back when it is refused, and opens nothing", async () => {
    paneWidth(WIDE_PANE_PX);
    const actions = {
      ...fakeActions(),
      askAside: vi.fn(() => Promise.reject(new Error("no"))),
    };
    draw(withAsides([]), actions);
    await typed("/btw which file?");
    expect(composer()).toHaveValue("/btw which file?");
    expect(pane()).toBeNull();
    expect(actions.reportFailure).toHaveBeenCalled();
  });

  it("is quoted into the composer without being sent", async () => {
    paneWidth(WIDE_PANE_PX);
    const actions = fakeActions();
    draw(withAsides([ANSWERED]), actions);
    await typed("/btw");
    fireEvent.click(screen.getByRole("button", { name: "メインに引用" }));
    expect(composer().value.trim()).toBe(quotedAside(ANSWERED));
    expect(actions.send).not.toHaveBeenCalled();
  });

  it("is asked again from the pane's own field, cleared and closed there", async () => {
    paneWidth(WIDE_PANE_PX);
    const actions = fakeActions();
    draw(withAsides([ANSWERED]), actions);
    await typed("/btw");
    const field = within(pane()!).getByRole("textbox", { name: "横の質問" });
    fireEvent.change(field, { target: { value: "and why?" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
    });
    expect(actions.askAside).toHaveBeenCalledWith("and why?");
    fireEvent.click(screen.getByRole("button", { name: "履歴を消す" }));
    expect(actions.clearAsides).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "横の質問 を閉じる" }));
    expect(pane()).toBeNull();
  });

  it("not asked yet is there again in the pane opened anew, and over once it is asked", async () => {
    paneWidth(WIDE_PANE_PX);
    const part = { kind: "aside" } as const;
    const actions = {
      ...fakeActions(),
      keptDraft: vi.fn(() => Promise.resolve("and")),
    };
    draw(withAsides([ANSWERED]), actions);
    await typed("/btw");
    const field = within(pane()!).getByRole("textbox", { name: "横の質問" });
    await waitFor(() => expect(field).toHaveValue("and"));
    fireEvent.change(field, { target: { value: "and why?" } });
    fireEvent.click(screen.getByRole("button", { name: "横の質問 を閉じる" }));
    expect(actions.saveDraft).toHaveBeenLastCalledWith("and why?", part);
    actions.keptDraft.mockResolvedValue("and why?");
    await typed("/btw");
    const again = within(pane()!).getByRole("textbox", { name: "横の質問" });
    await waitFor(() => expect(again).toHaveValue("and why?"));
    await act(async () => {
      fireEvent.keyDown(again, { key: "Enter", ...SUBMIT });
    });
    expect(again).toHaveValue("");
    expect(actions.saveDraft).toHaveBeenLastCalledWith("", part);
  });

  it("says who asked, which question waits, and why one was not answered", async () => {
    paneWidth(WIDE_PANE_PX);
    draw(
      withAsides([
        { ...ANSWERED, id: "a", outcome: { kind: "failed", reason: "だめ。" } },
        { ...ANSWERED, id: "b", by: "alice", outcome: undefined },
        { ...ANSWERED, id: "c", outcome: undefined },
      ]),
      fakeActions(),
    );
    await typed("/btw");
    const inPane = within(pane()!);
    expect(inPane.getByRole("alert")).toHaveTextContent("だめ。");
    expect(inPane.getByText("alice から")).toBeInTheDocument();
    expect(inPane.getByText("回答中…")).toBeInTheDocument();
    expect(
      inPane.getByText("前の質問の回答を待っています…"),
    ).toBeInTheDocument();
  });
});
