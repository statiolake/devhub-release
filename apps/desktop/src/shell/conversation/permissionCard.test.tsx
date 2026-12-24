// @vitest-environment jsdom

/**
 * A permission request on the card: a known tool says what the call is for
 * and exactly what it acts on, an unknown one shows its input, and one
 * answer — the first — is the filled primary.
 */

import { aWorkspaceId } from "../../model/ids.testKit";
import type { JsonValue } from "../../model/jsonValue";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { requestId, type ConversationEvent } from "../../model/conversation";
import {
  aMomentLater,
  draw,
  fakeActions,
  installResizeObserver,
  keysOn,
} from "./surface.testKit";
import {
  ALLOW_DENY,
  opened,
  toolRequest,
  foldedTranscript,
} from "./transcripts.fixture";
import { placeShortcuts, submitKeys } from "../../editor/page/personKeymap";
import { toolRequestSubject } from "../../main/agent/conversation/claude/toolRequests";
import { displayKeys, hostPlatform } from "../../model/keyNotation";
import { TYPING_QUIET_MS } from "../../model/quiet";
import type { ChildIdentity } from "../../model/windowLayout";
import {
  place,
  registerRegion,
  resetKeyboardForTests,
} from "../window/keyboard";
import { installQuestions } from "../window/questionHere";
import { KeysHere } from "../model/keysByLine";
import { RequestEyebrow } from "./RequestEyebrow";

/** The platform's `field:submit` chord: Command on the Mac, Control off it. */
const SUBMIT = hostPlatform() === "mac" ? { metaKey: true } : { ctrlKey: true };

beforeAll(installResizeObserver);

afterEach(cleanup);

/** The card of a request to run Claude's `tool`, as its adapter hands it over. */
function asking(tool: string, input: { readonly [key: string]: JsonValue }) {
  return foldedTranscript([
    opened({
      id: requestId("p1"),
      entry: undefined,
      subject: toolRequestSubject(tool, input, undefined),
      choices: ALLOW_DENY,
    }),
  ]);
}

function card(): HTMLElement {
  return screen.getByRole("group", {
    name: "エージェントが回答を待っている",
  });
}

describe("a known tool's request", () => {
  it("is headed by the call's description, the command once in a block, and no JSON", () => {
    draw(
      asking("Bash", {
        command: "rm -rf build && pnpm run migrate --env staging",
        description: "Clean the build and run the staging migration",
      }),
    );
    expect(
      card().querySelector(".conversation-request-heading"),
    ).toHaveTextContent("Clean the build and run the staging migration");
    const blocks = card().querySelectorAll(".conversation-request-command");
    expect([...blocks].map((block) => block.textContent)).toEqual([
      "rm -rf build && pnpm run migrate --env staging",
    ]);
    expect(card().querySelector(".conversation-json")).toBeNull();
    expect(card().querySelector(".conversation-request-title")).toBeNull();
  });
});

describe("a plan put before the person", () => {
  const PLAN = "# The plan\n\n1. Mend `core.ts`\n2. Add a test";

  it("is read as the document it is, not as its input", async () => {
    draw(asking("ExitPlanMode", { plan: PLAN, planFilePath: "/w/p.md" }));
    expect(
      card().querySelector(".conversation-request-heading"),
    ).toHaveTextContent("この計画で進めますか？");
    await waitFor(() =>
      expect(within(card()).getAllByRole("listitem")).toHaveLength(2),
    );
    expect(card().querySelector(".conversation-json")).toBeNull();
    expect(card()).toHaveTextContent("計画のファイル: /w/p.md");
  });
});

describe("a file tool's request", () => {
  const rows = () =>
    [...card().querySelectorAll(".conversation-diff-line")].map((row) => [
      row.getAttribute("data-line"),
      row.querySelector(".conversation-diff-text")?.textContent,
    ]);

  it("draws an Edit as the lines it changes, with their context, not as JSON", () => {
    draw(
      asking("Edit", {
        file_path: "/w/calc.py",
        old_string: "def add(",
        new_string: "def mul(a, b):\n    return a * b\n\ndef add(",
      }),
    );
    expect(card().querySelector(".conversation-json")).toBeNull();
    expect(card().querySelector(".conversation-diff-path")).toHaveTextContent(
      "calc.py",
    );
    expect(rows()).toEqual([
      ["add", "+def mul(a, b):"],
      ["add", "+    return a * b"],
      ["add", "+"],
      ["context", " def add("],
    ]);
  });

  it("draws a Write as its content, a final line end starting no line", () => {
    draw(asking("Write", { file_path: "/w/t.py", content: "a\nb\n" }));
    expect(rows()).toEqual([
      ["add", "+a"],
      ["add", "+b"],
    ]);
  });

  it("draws each of a MultiEdit's changes", () => {
    draw(
      asking("MultiEdit", {
        file_path: "/w/y.ts",
        edits: [
          { old_string: "one", new_string: "1" },
          { old_string: "two", new_string: "2" },
        ],
      }),
    );
    expect(rows().map(([, text]) => text)).toEqual([
      "-one",
      "+1",
      "",
      "-two",
      "+2",
    ]);
  });
});

describe("an unknown tool's request", () => {
  it("shows its title and its input as JSON", () => {
    draw(asking("mcp__db__query", { sql: "select 1" }));
    expect(
      card().querySelector(".conversation-request-title"),
    ).toHaveTextContent("db · query: select 1");
    expect(card().querySelector(".conversation-json")).toHaveTextContent(
      "select 1",
    );
  });
});

describe("the answers", () => {
  it("fill only the last, the one Return presses", async () => {
    const { actions } = draw(asking("Bash", { command: "ls" }));
    aMomentLater();
    const buttons = [
      ...card().querySelectorAll<HTMLButtonElement>(
        ".conversation-request-choice",
      ),
    ];
    expect(
      buttons.map((button) => button.getAttribute("data-kind") === "primary"),
    ).toEqual([false, false, true]);
    fireEvent.keyDown(card(), { key: "Enter" });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("p1", {
        kind: "choice",
        choiceId: "allow-once",
        text: undefined,
      }),
    );
  });

  it("still answer by number", async () => {
    const { actions } = draw(asking("Bash", { command: "ls" }));
    aMomentLater();
    fireEvent.keyDown(card(), { key: "2" });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("p1", {
        kind: "choice",
        choiceId: "always",
        text: undefined,
      }),
    );
  });
});

describe("the keyboard after an answer", () => {
  const closed = (id: string): ConversationEvent => ({
    type: "request-closed",
    request: requestId(id),
  });
  const cardOf = (id: string) =>
    document.querySelector<HTMLElement>(`[data-request-id="${id}"]`);
  /** A card has been there for a while, and nobody pressed a key. */
  const quiet = () => {
    act(() => {
      vi.advanceTimersByTime(TYPING_QUIET_MS);
    });
  };
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("goes to the next card waiting, so 1 answers it too", async () => {
    const one = opened(toolRequest("p1", undefined));
    const two = opened(toolRequest("p2", undefined));
    const { actions, redraw } = draw(foldedTranscript([one, two]));
    quiet();
    cardOf("p1")?.focus();
    redraw(foldedTranscript([one, two, closed("p1")]));
    expect(keysOn()).toBe(cardOf("p2"));
    // The key that answered the card before, still held down, answers none.
    fireEvent.keyDown(document.activeElement!, { key: "1", repeat: true });
    fireEvent.keyDown(document.activeElement!, { key: "Enter", repeat: true });
    expect(actions.answer).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: "1" });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("p2", {
        kind: "choice",
        choiceId: "allow-once",
        text: undefined,
      }),
    );
  });

  it("goes to the composer when no card is waiting, and on to the next card drawn unless it was used", () => {
    const one = opened(toolRequest("p1", undefined));
    const { redraw } = draw(foldedTranscript([one]));
    const composer = () => screen.getByRole("textbox", { name: /メッセージ/u });
    cardOf("p1")?.focus();
    redraw(foldedTranscript([one, closed("p1")]));
    // What is typed now is typed into the composer, never into nothing.
    expect(keysOn()).toBe(composer());
    const two = opened(toolRequest("p2", undefined));
    redraw(foldedTranscript([one, closed("p1"), two]));
    // It came up by itself: what is typed just now is still the composer's.
    expect(keysOn()).toBe(composer());
    quiet();
    expect(keysOn()).toBe(cardOf("p2"));

    cardOf("p2")?.focus();
    redraw(foldedTranscript([one, closed("p1"), two, closed("p2")]));
    // The person writes: no card takes the keyboard from under them.
    fireEvent.keyDown(composer(), { key: "a" });
    const three = opened(toolRequest("p3", undefined));
    redraw(foldedTranscript([one, closed("p1"), two, closed("p2"), three]));
    quiet();
    expect(keysOn()).toBe(composer());
  });

  it("stays in the card while its answer is on its way, answered from the keyboard", () => {
    // A focused control loses the keyboard as it is disabled.
    draw(
      foldedTranscript([opened(toolRequest("p1", undefined))]),
      fakeActions({ answer: () => new Promise(() => undefined) }),
    );
    quiet();
    const allow = screen.getByRole("button", { name: /Allow once/u });
    allow.focus();
    fireEvent.keyDown(allow, { key: "1" });
    expect(allow).toBeDisabled();
    expect(keysOn()).toBe(cardOf("p1"));
  });

  it("is the composer's once a card is answered with the pointer, whatever card is next", () => {
    const one = opened(toolRequest("p1", undefined));
    const two = opened(toolRequest("p2", undefined));
    const { redraw } = draw(
      foldedTranscript([one, two]),
      fakeActions({ answer: () => new Promise(() => undefined) }),
    );
    quiet();
    const composer = screen.getByRole("textbox", { name: /メッセージ/u });
    const allow = within(cardOf("p1")!).getByRole("button", {
      name: /Allow once/u,
    });
    fireEvent.pointerDown(allow);
    allow.focus();
    fireEvent.click(allow, { detail: 1 });
    expect(keysOn()).toBe(composer);
    redraw(foldedTranscript([one, two, closed("p1")]));
    const three = opened(toolRequest("p3", undefined));
    redraw(foldedTranscript([one, two, closed("p1"), three]));
    quiet();
    expect(keysOn()).toBe(composer);
  });

  it("goes to the composer with a character that is no answer", () => {
    const { actions } = draw(
      foldedTranscript([opened(toolRequest("p1", undefined))]),
    );
    quiet();
    const composer = screen.getByRole("textbox", { name: /メッセージ/u });
    const card = cardOf("p1")!;
    // A place no answer has, and the key that scrolls the band: the card's.
    for (const key of ["9", " ", "ArrowDown", "Tab"]) {
      card.focus();
      fireEvent.keyDown(document.activeElement!, { key });
      expect(keysOn(), key).toBe(card);
    }
    fireEvent.keyDown(document.activeElement!, { key: "n" });
    expect(keysOn()).toBe(composer);
    expect(actions.answer).not.toHaveBeenCalled();
  });

  it("is not taken by the next card once the keys are another pane's", async () => {
    Element.prototype.checkVisibility ??= () => true;
    const one = opened(toolRequest("p1", undefined));
    const { redraw, container } = draw(foldedTranscript([one]));
    const pane = (page: string): ChildIdentity => ({
      kind: "page",
      workspaceId: aWorkspaceId("w"),
      of: "agent",
      page,
      pane: page,
    });
    registerRegion(pane("1"), container);
    const other = document.body.appendChild(document.createElement("div"));
    try {
      cardOf("p1")?.focus();
      redraw(foldedTranscript([one, closed("p1")]));
      // The person went to the other pane, which is still being drawn: the
      // keys are that pane's, and it has them once it is there.
      place({ identity: pane("2"), sequence: 1 });
      const two = opened(toolRequest("p2", undefined));
      redraw(foldedTranscript([one, closed("p1"), two]));
      registerRegion(pane("2"), other);
      await waitFor(() => expect(document.activeElement).toBe(other));
      quiet();
      expect(document.activeElement).toBe(other);
    } finally {
      other.remove();
      resetKeyboardForTests();
    }
  });

  it("goes to a card that came up over the empty composer by focus_question, and 1 answers it then", async () => {
    Element.prototype.checkVisibility ??= () => true;
    Element.prototype.scrollIntoView ??= () => undefined;
    let press = (): void => undefined;
    const questionHere = vi.fn();
    const uninstall = installQuestions({
      onFocusQuestion: (listener) => {
        press = listener;
        return () => undefined;
      },
      questionHere,
    });
    const { actions, redraw, container } = draw(foldedTranscript([]));
    const agent: ChildIdentity = {
      kind: "page",
      workspaceId: aWorkspaceId("w"),
      of: "agent",
      page: "1",
      pane: "1",
    };
    registerRegion(agent, container);
    try {
      place({ identity: agent, sequence: 1 });
      const composer = screen.getByRole("textbox", { name: /メッセージ/u });
      composer.focus();
      redraw(foldedTranscript([opened(toolRequest("p1", undefined))]));
      quiet();
      fireEvent.keyDown(composer, { key: "1" });
      expect(actions.answer).not.toHaveBeenCalled();
      expect(questionHere).toHaveBeenLastCalledWith(true);
      act(press);
      await waitFor(() => expect(keysOn()).toBe(cardOf("p1")));
      fireEvent.keyDown(document.activeElement!, { key: "1" });
      expect(actions.answer).toHaveBeenCalledOnce();
    } finally {
      uninstall();
      resetKeyboardForTests();
    }
  });

  it("names the key that goes to a card where the page has one, and none on a page without, the phone's", () => {
    const eyebrow = <RequestEyebrow>確認</RequestEyebrow>;
    const { container, rerender } = render(eyebrow);
    expect(container.textContent).toBe("確認");
    rerender(
      <KeysHere.Provider value={{ focus_question: ["<D-q><CR>"] }}>
        {eyebrow}
      </KeysHere.Provider>,
    );
    expect(container.textContent).toBe(
      `確認${displayKeys("<D-q><CR>")} で答える`,
    );
  });

  it("is not taken by a card when no card had it", () => {
    const { redraw } = draw(foldedTranscript([]));
    redraw(foldedTranscript([opened(toolRequest("p1", undefined))]));
    quiet();
    expect(keysOn()).not.toBe(cardOf("p1"));
  });

  it("is not taken, nor an answer pressed, by a press meant for what the card came up over", () => {
    const { actions } = draw(asking("Bash", { command: "ls" }));
    const press = () => {
      const allow = screen.getByRole("button", { name: /Allow once/u });
      fireEvent.pointerDown(allow);
      const pressed = fireEvent.mouseDown(allow, { detail: 1 });
      fireEvent.click(allow, { detail: 1 });
      return pressed;
    };
    // Prevented: it moves no focus either.
    expect(press()).toBe(false);
    expect(actions.answer).not.toHaveBeenCalled();
    quiet();
    expect(press()).toBe(true);
    expect(actions.answer).toHaveBeenCalledTimes(1);
  });

  it("answers a Deny reason with ⌘Return, Return being a new line", async () => {
    const { actions } = draw(asking("Bash", { command: "ls" }));
    fireEvent.click(screen.getByRole("button", { name: /Deny/u }));
    const reason = screen.getByRole("textbox", { name: "Deny" });
    fireEvent.change(reason, { target: { value: "not now" } });
    fireEvent.keyDown(reason, { key: "Enter" });
    expect(actions.answer).not.toHaveBeenCalled();
    // The key that answers is drawn beside its words, and is none of them.
    const answer = card().querySelector(
      `[aria-keyshortcuts="${placeShortcuts("field", "submit")!}"]`,
    )!;
    expect(answer).toHaveTextContent(/^Deny$/u);
    expect(answer).toHaveAttribute("data-key", submitKeys());
    expect(answer).toHaveAttribute("title", `Deny（${submitKeys()}）`);
    fireEvent.keyDown(reason, { key: "Enter", ...SUBMIT });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("p1", {
        kind: "choice",
        choiceId: "deny",
        text: "not now",
      }),
    );
  });
});
