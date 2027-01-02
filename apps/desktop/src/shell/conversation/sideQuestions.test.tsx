// @vitest-environment jsdom

import { COMMAND_HELD } from "../../model/keyPress.testKit";
import { anAside } from "../../model/aside.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Aside } from "../../model/aside";
import type { Transcript } from "../../model/conversation";
import { ASIDES_PANE, asideRow, quotedAside } from "./SideQuestions";
import { WIDE_PANE_PX } from "./subagentLayout";
import { composerField, paneWidth, draw, fakeActions } from "./surface.testKit";
import { assistant, entryEvent, foldedTranscript } from "./transcripts.fixture";
import { entryId } from "../../model/conversation";
import type { ShownHere } from "./ConversationSurface";

const ANSWERED: Aside = anAside({
  id: "q1",
  question: "which file?",
  at: 0,
  outcome: { kind: "answered", answer: "config.toml" },
});

const base = foldedTranscript([entryEvent(assistant("hello", "working"))]);
const withAsides = (asides: readonly Aside[]): Transcript => ({
  ...base,
  asides,
  session: { ...base.session, aside: { way: "fork", tools: "none" } },
});

describe("the questions' line under the composer", () => {
  const OPEN: Aside = anAside({ id: "q2", question: "and why?", at: 7 });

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
      callId: ASIDES_PANE,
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
      callId: ASIDES_PANE,
    });
  });
});

const pane = () => screen.queryByRole("region", { name: "横の質問" });

async function typed(line: string) {
  fireEvent.change(composerField(), { target: { value: line } });
  await act(async () => {
    fireEvent.keyDown(composerField(), { key: "Enter", ...COMMAND_HELD });
  });
}

afterEach(() => {
  cleanup();
});

/** What others asked of it, from its line under the composer. */
const openAsked = () => {
  fireEvent.click(document.querySelector(".conversation-background-toggle")!);
  fireEvent.click(screen.getByText(/^横の質問: /u));
};

describe("what was asked on the side", () => {
  it("fills a narrow pane, with the composer there still, and the way back", () => {
    paneWidth(400);
    draw(withAsides([ANSWERED]), fakeActions());
    openAsked();
    expect(pane()).toHaveAttribute("data-place", "maximized");
    expect(screen.getAllByRole("textbox")).toEqual([composerField()]);
    fireEvent.click(screen.getByRole("button", { name: "会話に戻る" }));
    expect(pane()).toBeNull();
  });

  it("is quoted into the composer, unsent, and brings the conversation back", () => {
    paneWidth(400);
    const actions = fakeActions();
    draw(withAsides([ANSWERED]), actions);
    openAsked();
    fireEvent.click(screen.getByRole("button", { name: "メインに引用" }));
    expect(pane()).toBeNull();
    expect(composerField().value.trim()).toBe(quotedAside(ANSWERED));
    expect(actions.send).not.toHaveBeenCalled();
  });

  it("is cleared and closed there", () => {
    paneWidth(WIDE_PANE_PX);
    const actions = fakeActions();
    draw(withAsides([ANSWERED]), actions);
    openAsked();
    expect(within(pane()!).getByText("ツールなし")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "履歴を消す" }));
    expect(actions.clearAsides).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "横の質問 を閉じる" }));
    expect(pane()).toBeNull();
  });

  it("says who asked, which question waits, and why one was not answered", () => {
    paneWidth(WIDE_PANE_PX);
    draw(
      withAsides([
        { ...ANSWERED, id: "a", outcome: { kind: "failed", reason: "だめ。" } },
        { ...ANSWERED, id: "b", by: "alice", outcome: undefined },
        { ...ANSWERED, id: "c", outcome: undefined },
      ]),
      fakeActions(),
    );
    openAsked();
    const inPane = within(pane()!);
    expect(inPane.getByRole("alert")).toHaveTextContent("だめ。");
    expect(inPane.getByText("alice から")).toBeInTheDocument();
    expect(inPane.getByText("回答中…")).toBeInTheDocument();
    expect(
      inPane.getByText("前の質問の回答を待っています…"),
    ).toBeInTheDocument();
  });
});

describe("the side conversation", () => {
  const SIDE = entryId("side-1");
  const sidePane = () =>
    screen.queryByRole("region", { name: "横の会話: which file?" });
  const end = vi.fn();
  const open: ShownHere = {
    agents: [
      {
        kind: "agent",
        id: SIDE,
        spawns: { label: "横の会話: which file?", state: "idle" },
        mark: { status: "idle", word: "待機中" },
        note: undefined,
        asking: false,
        ended: false,
        end,
        conversation: () => <p>its conversation</p>,
        showRequest: { current: undefined },
      },
    ],
    rows: [],
  };
  const drawn = (actions = fakeActions(), shownHere?: ShownHere) =>
    draw(base, actions, false, "", undefined, undefined, undefined, {
      shownHere,
    });

  it("is given the words of /btw, never sent to the Agent", async () => {
    paneWidth(WIDE_PANE_PX);
    const actions = fakeActions();
    drawn(actions);
    await typed("/btw which file?");
    expect(actions.saySide).toHaveBeenCalledWith("which file?");
    expect(actions.send).not.toHaveBeenCalled();
    expect(composerField()).toHaveValue("");
  });

  it("gives the line back when it is refused, and where /btw alone finds none open", async () => {
    paneWidth(WIDE_PANE_PX);
    const actions = fakeActions({
      saySide: vi.fn(() => Promise.reject(new Error("no"))),
    });
    drawn(actions);
    await typed("/btw which file?");
    expect(composerField()).toHaveValue("/btw which file?");
    await typed("/btw");
    expect(composerField()).toHaveValue("/btw");
    expect(actions.reportFailure).toHaveBeenCalledTimes(2);
  });

  it("fills a narrow pane in the composer's place, and is ended there", async () => {
    paneWidth(400);
    drawn(fakeActions(), open);
    await typed("/btw");
    expect(sidePane()).toHaveAttribute("data-place", "maximized");
    expect(screen.queryAllByRole("textbox")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /を閉じる$/u }));
    expect(end).toHaveBeenCalled();
  });
});
