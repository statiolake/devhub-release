// @vitest-environment jsdom

/**
 * Arriving at an Agent that waits for an answer: its card has the keyboard,
 * and an answer is never given by a key meant for something else.
 */

import { aWorkspaceId } from "../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  requestId,
  type Question,
  type Transcript,
} from "../../model/conversation";
import type { ChildIdentity } from "../../model/windowLayout";
import { submitKeys } from "../../editor/page/personKeymap";
import {
  installPageKeyboard,
  place,
  registerRegion,
  resetKeyboardForTests,
} from "../window/keyboard";
import {
  aMomentLater,
  keysOn,
  draw,
  fakeActions,
  installResizeObserver,
  NOT_YET,
} from "./surface.testKit";
import { opened, toolRequest, foldedTranscript } from "./transcripts.fixture";

beforeAll(() => {
  installResizeObserver();
  Element.prototype.checkVisibility ??= () => true;
});

afterEach(() => {
  cleanup();
  resetKeyboardForTests();
  document.body.replaceChildren();
});

const WAITS = foldedTranscript([opened(toolRequest("p1", undefined))]);
const card = () =>
  document.querySelector<HTMLElement>('[data-request-id="p1"]')!;
const composer = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: /メッセージ/u });
const pane = (page: string): ChildIdentity => ({
  kind: "page",
  workspaceId: aWorkspaceId("w"),
  of: "agent",
  page,
  pane: page,
});

/** Two panes side by side, the conversation's and another; the keyboard in the other. */
function beside(transcript: Transcript, actions = fakeActions()) {
  installPageKeyboard({
    onPlaceKeyboard: () => () => undefined,
    onBrowserPageFocus: () => () => undefined,
    documentTookKeys: () => undefined,
    contentFocused: () => undefined,
    keyboardLanded: () => undefined,
    keyboardChecked: () => undefined,
  });
  const drawn = draw(transcript, actions);
  registerRegion(pane("1"), drawn.container);
  const other = document.body.appendChild(document.createElement("div"));
  const field = other.appendChild(document.createElement("textarea"));
  field.dataset["focusHome"] = "";
  registerRegion(pane("2"), other);
  let sequence = 0;
  const go = (to: "1" | "2") =>
    act(() => place({ identity: pane(to), sequence: (sequence += 1) }));
  go("2");
  expect(field).toHaveFocus();
  return { ...drawn, go };
}

const question = (id: string, multiSelect = false): Question => ({
  id,
  header: id,
  text: `${id}?`,
  options: ["A", "B"].map((label) => ({
    label: `${id}-${label}`,
    description: "",
    preview: undefined,
  })),
  multiSelect,
  allowsOther: true,
});
const asks = (...questions: Question[]) =>
  foldedTranscript([
    opened({
      id: requestId("p1"),
      entry: undefined,
      subject: { kind: "question", questions },
      choices: [{ id: "deny", label: "Deny", tone: "deny", takesText: false }],
    }),
  ]);

describe("arriving at an Agent that waits", () => {
  it("puts the keyboard on its card, whose keys are drawn on it", async () => {
    const { actions } = draw(WAITS);
    expect(keysOn()).toBe(card());
    expect(
      [...card().querySelectorAll("button")].map((one) => one.dataset["key"]),
    ).toEqual(["2", "3", "1"]);
    aMomentLater();
    fireEvent.keyDown(document.activeElement!, { key: "1" });
    await waitFor(() => expect(actions.answer).toHaveBeenCalledTimes(1));
  });

  it("answers nothing by a key typed before what is asked could be read: a digit is a message's, Return nothing's", () => {
    const { actions } = draw(WAITS);
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(keysOn()).toBe(card());
    fireEvent.keyDown(document.activeElement!, { key: "1" });
    expect(keysOn()).toBe(composer());
    expect(actions.answer).not.toHaveBeenCalled();
  });

  it("does so from the pane beside it too, but not on a picker closing over it", () => {
    const { go } = beside(WAITS);
    go("1");
    expect(keysOn()).toBe(card());
    fireEvent.pointerDown(composer());
    fireEvent.pointerUp(composer());
    act(() => composer().blur());
    act(() => place({ identity: { kind: "picker" }, sequence: 90 }));
    go("1");
    expect(keysOn()).toBe(composer());
  });

  it("leaves it with the composer while words or pictures are in it", () => {
    const { go } = beside(WAITS);
    go("1");
    act(() => composer().focus());
    fireEvent.change(composer(), { target: { value: "wait" } });
    go("2");
    go("1");
    expect(keysOn()).toBe(composer());
    fireEvent.change(composer(), { target: { value: "" } });
    go("2");
    go("1");
    expect(keysOn()).toBe(card());
  });

  it("gives it to the composer when a kept draft comes a moment later", () => {
    const { answerDraft } = draw(WAITS, fakeActions(), false, NOT_YET);
    expect(keysOn()).toBe(card());
    answerDraft("half a thought");
    expect(composer()).toHaveValue("half a thought");
    expect(keysOn()).toBe(composer());
  });

  it("never when the card appears under the person's hands", () => {
    const { redraw } = draw(foldedTranscript([]));
    expect(keysOn()).toBe(composer());
    redraw(WAITS);
    expect(keysOn()).toBe(composer());
  });

  it("keeps it there when the composer takes words again", () => {
    const { redraw } = draw(WAITS);
    const broken: Transcript = {
      ...WAITS,
      state: {
        phase: "broken",
        failure: { code: "protocol_mismatch", detail: "" },
      },
    };
    redraw(broken);
    act(() => card().focus());
    expect(keysOn()).toBe(card());
    redraw(WAITS);
    expect(keysOn()).toBe(card());
  });

  /** The view 300 px high at the start of 900, the answers near their end. */
  const longOne = () => {
    const rect = (top: number, bottom: number) => () =>
      ({ top, bottom }) as DOMRect;
    const view = card().closest<HTMLElement>(".conversation-scroll")!;
    view.getBoundingClientRect = rect(0, 300);
    for (const [name, value] of [
      ["scrollHeight", 900],
      ["clientHeight", 300],
    ] as const)
      Object.defineProperty(view, name, { configurable: true, value });
    card().querySelector<HTMLElement>(
      ".conversation-request-choices",
    )!.getBoundingClientRect = rect(850, 880);
    return view;
  };

  it("not on a card whose answers are out of view", () => {
    const { go } = beside(WAITS);
    longOne().removeAttribute("data-following");
    go("1");
    expect(keysOn()).toBe(composer());
  });

  it("on the card at the end of a long conversation drawn just now, which opens at its end", () => {
    const { go } = beside(WAITS);
    longOne();
    go("1");
    expect(keysOn()).toBe(card());
  });
});

describe("an input method's keys while a card has the keyboard", () => {
  /** The key that starts a composition, and what it composes, as Chromium says them. */
  const compose = (key: string, words: string) => {
    const field = document.activeElement as HTMLTextAreaElement;
    expect(field).toBe(composer());
    const left = fireEvent.keyDown(field, { key, keyCode: 229 });
    fireEvent.compositionStart(field);
    fireEvent.compositionUpdate(field, { data: words });
    fireEvent.change(field, { target: { value: words } });
    return left;
  };

  it("compose in the composer from the first of them", () => {
    draw(WAITS);
    aMomentLater();
    expect(keysOn()).toBe(card());
    expect(compose("k", "ｋ")).toBe(true);
    expect(keysOn()).toBe(composer());
    expect(composer()).toHaveValue("ｋ");
  });

  it("answer nothing: a digit composed, Return and Esc of its conversion", () => {
    const { actions } = draw(WAITS);
    aMomentLater();
    compose("1", "１");
    for (const key of ["1", "Enter", "Escape"]) {
      fireEvent.keyDown(composer(), { key, isComposing: true });
      fireEvent.keyDown(composer(), { key, keyCode: 229 });
    }
    fireEvent.compositionEnd(composer(), { data: "１" });
    fireEvent.keyDown(composer(), { key: "1" });
    expect(actions.answer).not.toHaveBeenCalled();
    expect(actions.interrupt).not.toHaveBeenCalled();
    expect(composer()).toHaveValue("１");
  });

  it("compose from an option of a question as well, clicked or come to", () => {
    draw(
      foldedTranscript([
        opened({
          id: requestId("p1"),
          entry: undefined,
          subject: { kind: "question", questions: [question("one")] },
          choices: [],
        }),
      ]),
    );
    const option = screen.getByLabelText<HTMLInputElement>(/one-B/u);
    fireEvent.pointerDown(option);
    act(() => option.focus());
    fireEvent.pointerUp(option);
    fireEvent.click(option);
    expect(option).toBeChecked();
    expect(keysOn()).toBe(option);
    compose("a", "あ");
    expect(keysOn()).toBe(composer());
  });

  it("are not asked for while the card's words are being selected", () => {
    draw(WAITS);
    aMomentLater();
    fireEvent.pointerDown(card());
    act(() => card().focus());
    const selection = window.getSelection()!;
    selection.selectAllChildren(card());
    fireEvent.pointerUp(card());
    fireEvent.click(card());
    expect(card()).toHaveFocus();
    expect(selection.isCollapsed).toBe(false);
    selection.removeAllRanges();
  });
});

describe("a question's keys", () => {
  const box = (name: string) =>
    screen.getByLabelText<HTMLInputElement>(new RegExp(name, "u"));
  const press = (key: string) =>
    fireEvent.keyDown(document.activeElement!, { key });

  it("start on its first option; digits pick there, and Return goes on until it answers", async () => {
    const { actions } = draw(asks(question("one"), question("two", true)));
    aMomentLater();
    expect(keysOn()).toBe(box("one-A"));
    press("2");
    expect(box("one-B")).toBeChecked();
    expect(keysOn()).toBe(box("one-B"));
    press("Enter");
    expect(keysOn()).toBe(box("two-A"));
    expect(box("two-A")).not.toBeChecked();
    press("Enter");
    expect(box("two-A")).toBeChecked();
    press("3");
    expect(screen.getByRole("textbox", { name: "two: その他" })).toHaveFocus();
    act(() => box("two-A").focus());
    expect(actions.answer).not.toHaveBeenCalled();
    press("Enter");
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("p1", {
        kind: "answers",
        values: { one: "one-B", two: ["two-A"] },
      }),
    );
  });

  it("refuse with the digit after the rows, from any of its questions", async () => {
    const { actions } = draw(asks(question("one"), question("two")));
    aMomentLater();
    press("1");
    press("Enter");
    expect(keysOn()).toBe(box("two-A"));
    press("4");
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("p1", {
        kind: "choice",
        choiceId: "deny",
        text: undefined,
      }),
    );
  });

  it("go up and down the rows, picking as a radio does, with Space on a checkbox", () => {
    draw(asks(question("one"), question("two", true)));
    aMomentLater();
    press("ArrowDown");
    expect(keysOn()).toBe(box("one-B"));
    expect(box("one-B")).toBeChecked();
    press("ArrowUp");
    expect(box("one-A")).toBeChecked();
    press("Enter");
    press("ArrowDown");
    expect(keysOn()).toBe(box("two-B"));
    expect(box("two-B")).not.toBeChecked();
    press(" ");
    expect(box("two-B")).toBeChecked();
    expect(composer()).toHaveValue("");
  });

  it("draw the digit on each row, and the send key on the answer", () => {
    draw(asks(question("one")));
    expect(
      [...card().querySelectorAll<HTMLElement>(".mac-list-row")].map(
        (row) => row.dataset["key"],
      ),
    ).toEqual(["1", "2", "3"]);
    expect(
      [...card().querySelectorAll("button")].map((one) => one.dataset["key"]),
    ).toEqual(["4", submitKeys()]);
  });
});

describe("a refusal's reason", () => {
  it("has the keyboard again as the person comes back to it, and gives it to its card when it is given up", () => {
    const { go } = beside(WAITS);
    go("1");
    fireEvent.click(screen.getByRole("button", { name: /Deny/u }));
    expect(screen.getByRole("textbox", { name: "Deny" })).toHaveFocus();
    go("2");
    go("1");
    expect(screen.getByRole("textbox", { name: "Deny" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(keysOn()).toBe(card());
  });
});
