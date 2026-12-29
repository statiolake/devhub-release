// @vitest-environment jsdom

/**
 * Where a subagent's work is drawn: inline in its card, in the column beside
 * the conversation when the pane is wide, or filling the pane — and in only
 * one of them at a time.
 */

import { COMMAND_HELD } from "../../model/keyPress.testKit";
import { drawnAt } from "../cssZoom.testKit";
import { aSubagentInfo } from "../../model/conversation.testKit";
import "@testing-library/jest-dom/vitest";
import { useLayoutEffect } from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { applyEvents } from "../../model/transcriptFold";
import { entryId, type ToolEntry } from "../../model/conversation";
import { WIDE_PANE_PX, type ChildAgent } from "./subagentLayout";
import { paneWidth, draw, entry, fakeActions, keysOn } from "./surface.testKit";
import {
  assistant,
  opened,
  entryEvent,
  tool,
  toolRequest,
  foldedTranscript,
} from "./transcripts.fixture";
import { STOPPED_WORD } from "../../model/stoppedAgent";
import { readSheet } from "../../../test/sheet";

/** The platform's `field:submit` chord: Command on the Mac, Control off it. */

type Spawns = NonNullable<ToolEntry["spawns"]>;

function subagent(
  id: string,
  label: string,
  state: Spawns["state"],
  takesMessages = false,
) {
  return entryEvent(
    tool(id, `Task: ${label}`, {
      name: "タスク",
      status: state === "running" ? "running" : "succeeded",
      spawns: aSubagentInfo({
        label,
        prompt: `do ${label}`,
        state,
        takesMessages,
      }),
    }),
  );
}

const TWO = foldedTranscript([
  entryEvent(assistant("hello", "Starting two subagents")),
  subagent("a", "Alpha", "running"),
  entryEvent(assistant("a-answer", "alpha is working", { parent: "a" })),
  subagent("b", "Beta", "succeeded"),
  entryEvent(assistant("b-answer", "beta finished", { parent: "b" })),
]);

/** Every place an entry is drawn: there must be exactly one. */
function drawn(id: string): number {
  return document.querySelectorAll(`[data-entry-id="${id}"]`).length;
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  // jsdom has no pointer capture; a sash only asks for it.
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  // Nor pointer events: one is a mouse event with a pointer's id.
  globalThis.PointerEvent ??= class extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
    }
  } as unknown as typeof PointerEvent;
});
afterEach(cleanup);

describe("a narrow pane", () => {
  beforeEach(() => {
    paneWidth(600);
  });

  it("draws each subagent inline, with no bar of subagents above the composer", () => {
    draw(TWO);
    expect(entry("a")).toContainElement(entry("a-answer"));
    expect(
      screen.queryByRole("complementary", { name: "サブエージェント" }),
    ).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("fills the pane with a subagent from its card, draws its work only there, and goes back", () => {
    draw(TWO);
    fireEvent.click(screen.getByRole("button", { name: "Alpha を最大化" }));
    const pane = screen.getByRole("region", {
      name: "サブエージェント: Alpha",
    });
    expect(pane).toContainElement(entry("a-answer"));
    expect(drawn("a-answer")).toBe(1);
    expect(entry("a")).toHaveTextContent("ペーン全体に表示中。");
    expect(
      document.querySelector('[data-view="conversation"]'),
    ).not.toBeVisible();
    expect(screen.queryByRole("tablist")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "会話に戻る" }));
    expect(
      screen.queryByRole("region", { name: "サブエージェント: Alpha" }),
    ).toBeNull();
    expect(entry("a")).toContainElement(entry("a-answer"));
    expect(document.querySelector('[data-view="conversation"]')).toBeVisible();
  });

  it("maximizes one that has ended from its card too", () => {
    draw(TWO);
    fireEvent.click(screen.getByRole("button", { name: "Beta を最大化" }));
    expect(
      screen.getByRole("region", { name: "サブエージェント: Beta" }),
    ).toContainElement(entry("b-answer"));
  });

  it("goes back to the conversation to show a request waiting there", () => {
    draw(
      foldedTranscript([
        subagent("a", "Alpha", "running"),
        entryEvent(tool("bash", "Bash: npm test", { status: "running" })),
        opened(toolRequest("r1", "bash")),
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Alpha を最大化" }));
    fireEvent.click(
      screen.getByRole("button", { name: /回答待ちのリクエスト 1 件/ }),
    );
    expect(document.querySelector('[data-view="conversation"]')).toBeVisible();
    expect(keysOn()).toBe(
      screen.getByRole("group", { name: "エージェントが回答を待っている" }),
    );
  });
});

describe("a wide pane", () => {
  beforeEach(() => paneWidth(WIDE_PANE_PX + 200));

  it("draws a running subagent in the column beside, and a finished one inline", () => {
    draw(TWO);
    const column = screen.getByRole("complementary", {
      name: "サブエージェント",
    });
    expect(column).toContainElement(entry("a-answer"));
    expect(drawn("a-answer")).toBe(1);
    expect(entry("a")).toHaveTextContent("会話の横の列に表示中。");
    expect(entry("b")).toContainElement(entry("b-answer"));
  });

  it("takes a subagent out of the column and puts it back, as the person chooses", () => {
    draw(TWO);
    const alphaBeside = screen.getByRole("button", {
      name: "Alpha を会話の横に表示",
    });
    expect(alphaBeside).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(alphaBeside);
    expect(alphaBeside).toHaveAttribute("aria-pressed", "false");
    expect(entry("a")).toContainElement(entry("a-answer"));
    expect(
      screen.queryByRole("complementary", { name: "サブエージェント" }),
    ).toBeNull();

    fireEvent.click(alphaBeside);
    expect(
      screen.getByRole("complementary", { name: "サブエージェント" }),
    ).toContainElement(entry("a-answer"));
  });

  it("offers no Beside toggle on a subagent that has ended, only Maximize", () => {
    draw(TWO);
    expect(
      screen.queryByRole("button", {
        name: "Beta を会話の横に表示",
      }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Beta を最大化" })).toBeTruthy();
  });

  it("fills the pane with one subagent, setting the column aside, and switches back", () => {
    draw(TWO);
    fireEvent.click(screen.getByRole("button", { name: "Alpha を最大化" }));
    expect(
      screen.queryByRole("complementary", { name: "サブエージェント" }),
    ).toBeNull();
    expect(
      screen.getByRole("region", { name: "サブエージェント: Alpha" }),
    ).toContainElement(entry("a-answer"));
    fireEvent.click(screen.getByRole("button", { name: "会話に戻る" }));
    expect(
      screen.getByRole("complementary", { name: "サブエージェント" }),
    ).toContainElement(entry("a-answer"));
  });

  it("finds a request card waiting in the column", () => {
    draw(
      foldedTranscript([
        subagent("a", "Alpha", "running"),
        entryEvent(
          tool("inner", "Bash: rm -rf build", {
            parent: "a",
            status: "running",
          }),
        ),
        opened(toolRequest("r1", "inner")),
      ]),
    );
    const column = screen.getByRole("complementary", {
      name: "サブエージェント",
    });
    const card = screen.getByRole("group", {
      name: "エージェントが回答を待っている",
    });
    expect(column).toContainElement(card);
    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: /回答待ちのリクエスト 1 件/ }),
      );
    });
    expect(keysOn()).toBe(card);
  });
});

describe("an Agent shown in the conversation", () => {
  const childOf = (over: Partial<ChildAgent> = {}): ChildAgent => ({
    kind: "agent",
    id: entryId("agent-2"),
    spawns: { label: "!12 の対応", state: "running" },
    mark: { status: "working", word: "処理中" },
    note: undefined,
    asking: false,
    ended: false,
    conversation: (hidden, ended) => (
      <div
        data-testid="its-conversation"
        data-ended={ended || undefined}
        hidden={hidden}
      />
    ),
    showRequest: { current: undefined },
    ...over,
  });
  const drawWith = (...agents: ChildAgent[]) =>
    draw(TWO, fakeActions(), false, "", undefined, undefined, undefined, {
      shownHere: {
        agents,
        rows: agents.map((one) => ({
          id: one.id,
          title: one.spawns.label,
          kind: "subagent",
          phase: "running",
          mark: one.mark,
          since: undefined,
          call: one.id,
        })),
      },
    });
  const ITS_PANE = { name: "サブエージェント: !12 の対応" };
  const openFromList = () => {
    fireEvent.click(
      screen.getByRole("button", { name: "バックグラウンドタスク 1 件" }),
    );
    fireEvent.click(screen.getByTitle("起動元を開く"));
  };

  it("is in the column of a wide pane after the subagents its calls started, under the same header", () => {
    paneWidth(WIDE_PANE_PX + 200);
    drawWith(childOf());
    const column = screen.getByRole("complementary", {
      name: "サブエージェント",
    });
    const panes = [
      ...column.querySelectorAll<HTMLElement>(".conversation-subagent-pane"),
    ];
    expect(panes.map((one) => one.getAttribute("aria-label"))).toEqual([
      "サブエージェント: Alpha",
      ITS_PANE.name,
    ]);
    const pane = panes[1]!;
    expect(pane).toContainElement(screen.getByTestId("its-conversation"));
    fireEvent.click(
      screen.getByRole("button", { name: "!12 の対応 を折りたたむ" }),
    );
    expect(screen.getByTestId("its-conversation")).not.toBeVisible();
  });

  it("is not drawn in a narrow pane until its background task is opened; ← goes back", () => {
    paneWidth(600);
    drawWith(childOf());
    expect(screen.queryByTestId("its-conversation")).toBeNull();
    openFromList();
    expect(screen.getByRole("region", ITS_PANE)).toContainElement(
      screen.getByTestId("its-conversation"),
    );
    fireEvent.click(screen.getByRole("button", { name: "会話に戻る" }));
    expect(screen.queryByTestId("its-conversation")).toBeNull();
    expect(document.querySelector('[data-view="conversation"]')).toBeVisible();
  });

  it("that ends while it fills the pane stays, the same conversation said to have ended, until ← is pressed", () => {
    paneWidth(600);
    const view = drawWith(childOf());
    openFromList();
    const its = screen.getByTestId("its-conversation");
    view.redrawAround({});
    const pane = screen.getByRole("region", ITS_PANE);
    // The one that was being read, not another drawn in its place.
    expect(screen.getByTestId("its-conversation")).toBe(its);
    expect(its).toHaveAttribute("data-ended");
    expect(pane.querySelector("header")).toHaveTextContent(STOPPED_WORD);
    // It is over: nothing of it is among what runs.
    expect(
      screen.queryByRole("button", { name: /バックグラウンドタスク/ }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "会話に戻る" }));
    expect(screen.queryByRole("region", ITS_PANE)).toBeNull();
    expect(document.querySelector('[data-view="conversation"]')).toBeVisible();
  });

  it("that ends in the column leaves it, as every subagent does", () => {
    paneWidth(WIDE_PANE_PX + 200);
    const view = drawWith(childOf());
    expect(screen.getByRole("region", ITS_PANE)).toBeInTheDocument();
    view.redrawAround({});
    expect(screen.queryByRole("region", ITS_PANE)).toBeNull();
  });

  it("that asks is counted among what waits; the press opens it and finds the question in it, on view already or not", () => {
    paneWidth(600);
    const show = vi.fn();
    // As its conversation does while it is drawn.
    const showRequest: { current: (() => void) | undefined } = {
      current: undefined,
    };
    function Its() {
      useLayoutEffect(() => {
        showRequest.current = show;
        return () => {
          showRequest.current = undefined;
        };
      }, []);
      return null;
    }
    drawWith(
      childOf({
        asking: true,
        mark: { status: "asking", word: "回答待ち" },
        showRequest,
        conversation: () => <Its />,
      }),
    );
    const waiting = () =>
      screen.getByRole("button", { name: /回答待ちのリクエスト 1 件/ });
    fireEvent.click(waiting());
    expect(screen.getByRole("region", ITS_PANE)).toBeInTheDocument();
    expect(show).toHaveBeenCalledTimes(1);
    fireEvent.click(waiting());
    expect(show).toHaveBeenCalledTimes(2);
  });

  it("gives way to a question of the conversation's own", () => {
    paneWidth(600);
    draw(
      foldedTranscript([
        entryEvent(tool("bash", "Bash: npm test", { status: "running" })),
        opened(toolRequest("r1", "bash")),
      ]),
      fakeActions(),
      false,
      "",
      undefined,
      undefined,
      undefined,
      { shownHere: { agents: [childOf({ asking: true })], rows: [] } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: /回答待ちのリクエスト 2 件/ }),
    );
    expect(keysOn()).toBe(
      screen.getByRole("group", { name: "エージェントが回答を待っている" }),
    );
    expect(screen.queryByRole("region", ITS_PANE)).toBeNull();
  });
});

describe("a conversation drawn in a subagent's place", () => {
  it("leaves the keys to the conversation around it, has no composer, and hands over the way to its question", () => {
    paneWidth(600);
    const inside: { current: (() => void) | undefined } = {
      current: undefined,
    };
    const { actions, unmount } = draw(
      foldedTranscript([
        entryEvent(tool("bash", "Bash: npm test", { status: "running" })),
        opened(toolRequest("r1", "bash")),
        { type: "state", state: { phase: "ready", turn: "running" } },
      ]),
      fakeActions(),
      false,
      "",
      undefined,
      undefined,
      undefined,
      { inside, instead: <div data-testid="its-box" /> },
    );
    expect(screen.getByTestId("its-box")).toBeInTheDocument();
    expect(document.querySelector(".conversation-composer")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /回答待ちのリクエスト/ }),
    ).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(actions.interrupt).not.toHaveBeenCalled();
    act(() => inside.current?.());
    expect(keysOn()).toBe(
      screen.getByRole("group", { name: "エージェントが回答を待っている" }),
    );
    unmount();
    expect(inside.current).toBeUndefined();
  });
});

describe("the column, laid out as VS Code lays out its views", () => {
  const THREE = foldedTranscript([
    subagent("a", "Alpha", "running", true),
    entryEvent(assistant("a-answer", "alpha is working", { parent: "a" })),
    subagent("b", "Beta", "running"),
    subagent("c", "Gamma", "running"),
  ]);

  beforeEach(() => paneWidth(WIDE_PANE_PX + 200));

  function pane(label: string): HTMLElement {
    return screen.getByRole("region", { name: `サブエージェント: ${label}` });
  }

  /** Every element's box, as the browser would lay it out, by selector. */
  function boxes(sizes: Record<string, { width: number; height: number }>) {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const size = Object.entries(sizes).find(([selector]) =>
          this.matches(selector),
        )?.[1] ?? { width: 0, height: 0 };
        return {
          ...size,
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
        } as DOMRect;
      },
    );
  }

  afterEach(() => vi.restoreAllMocks());

  it("folds a pane to its header in its place, and unfolds it from the header", () => {
    draw(THREE);
    fireEvent.click(screen.getByRole("button", { name: "Alpha を折りたたむ" }));
    expect(pane("Alpha")).toHaveAttribute("data-folded", "true");
    // Still in the column, in its place; its work and message box are not.
    expect(
      [
        ...document.querySelectorAll(
          ".conversation-subagent-column [data-view]",
        ),
      ].map((each) => each.getAttribute("data-view")),
    ).toEqual(["a", "b", "c"]);
    expect(entry("a-answer")).not.toBeVisible();
    expect(screen.queryByLabelText("Alpha へのメッセージ")).toBeNull();
    expect(entry("a")).toHaveTextContent("会話の横の列に表示中。");
    // The header itself unfolds it.
    fireEvent.click(pane("Alpha").querySelector("header")!);
    expect(pane("Alpha")).not.toHaveAttribute("data-folded");
    expect(entry("a-answer")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Alpha を折りたたむ" }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("draws the fold on the header's left and Maximize on its right, as icons with names", () => {
    draw(THREE);
    const header = pane("Beta").querySelector("header")!;
    const buttons = [...header.querySelectorAll("button")];
    expect(buttons.map((each) => each.getAttribute("aria-label"))).toEqual([
      "Beta を折りたたむ",
      "Beta を最大化",
    ]);
    expect(header.firstElementChild).toBe(buttons[0]);
    for (const button of buttons) {
      expect(button.textContent).toBe("");
      expect(button).toHaveAttribute("title");
    }
    // The fold is the one twisty (`.mac-twisty`, turned by the button's
    // `aria-expanded`), hidden from a reader; Maximize is a drawn glyph.
    const [fold, maximize] = buttons;
    expect(fold).toHaveAttribute("aria-expanded", "true");
    expect(fold!.children).toHaveLength(1);
    expect(fold!.firstElementChild).toHaveClass("mac-twisty");
    expect(fold!.firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(maximize!.querySelector("svg")).not.toBeNull();
  });

  it("draws the line between two panes over the lower one's header, open or folded, and none over the first", () => {
    // jsdom lays nothing out, so the lines are read from the rules that match
    // each header in the stylesheet as written.
    const sheet = document.createElement("style");
    sheet.textContent = readSheet("src/shell/conversation/conversation.css");
    document.head.append(sheet);
    const rules = [...sheet.sheet!.cssRules].filter(
      (rule): rule is CSSStyleRule =>
        // The pane's own rules: the rest are about other things, and jsdom
        // cannot match every selector in them.
        rule instanceof CSSStyleRule &&
        rule.selectorText.includes("conversation-subagent-pane"),
    );
    sheet.remove();
    /** The border sides a rule matching `element` draws. */
    function lines(element: Element): readonly string[] {
      return rules
        .filter((rule) => element.matches(rule.selectorText))
        .flatMap((rule) =>
          ["border-top", "border-bottom", "border"].filter(
            (side) => rule.style.getPropertyValue(side) !== "",
          ),
        );
    }

    draw(THREE);
    fireEvent.click(screen.getByRole("button", { name: "Beta を折りたたむ" }));
    expect(
      ["Alpha", "Beta", "Gamma"].map((label) =>
        lines(pane(label).querySelector("header")!),
      ),
    ).toEqual([[], ["border-top"], ["border-top"]]);
    // Nor does a pane draw one of its own under the sash between it and the
    // next.
    expect(lines(pane("Alpha"))).toEqual([]);
  });

  it("puts ← back to the conversation on the left of the pane it fills", () => {
    draw(THREE);
    fireEvent.click(screen.getByRole("button", { name: "Beta を最大化" }));
    const header = pane("Beta").querySelector("header")!;
    const back = screen.getByRole("button", {
      name: "会話に戻る",
    });
    expect(header.firstElementChild).toBe(back);
    expect(back.textContent).toBe("");
    fireEvent.click(back);
    expect(document.querySelector('[data-view="conversation"]')).toBeVisible();
  });

  it("widens the column from its edge, by the keys too, within its bounds, and puts it back on a double-click", () => {
    boxes({
      ".conversation-views": { width: 1200, height: 800 },
      ".conversation-subagent-column": { width: 400, height: 800 },
    });
    draw(THREE);
    const column = screen.getByRole("complementary", {
      name: "サブエージェント",
    });
    const edge = screen.getByRole("separator", {
      name: "サブエージェント列の幅を変更",
    });
    fireEvent.pointerDown(edge, { clientX: 800, pointerId: 1 });
    fireEvent.pointerMove(edge, { clientX: 700, buttons: 1, pointerId: 1 });
    expect(column.style.getPropertyValue("--subagent-column-width")).toBe(
      "500px",
    );
    // No further than leaves the conversation its least.
    fireEvent.pointerMove(edge, { clientX: 100, buttons: 1, pointerId: 1 });
    expect(column.style.getPropertyValue("--subagent-column-width")).toBe(
      "800px",
    );
    fireEvent.pointerUp(edge, { pointerId: 1 });
    fireEvent.keyDown(edge, { key: "ArrowLeft" });
    expect(column.style.getPropertyValue("--subagent-column-width")).toBe(
      "416px",
    );
    fireEvent.doubleClick(edge);
    expect(column.style.getPropertyValue("--subagent-column-width")).toBe("");
  });

  it("is dragged by the pointer in a pane drawn larger, not by twice as much", () => {
    const undo = drawnAt(2);
    try {
      boxes({
        ".conversation-subagent-column": { width: 800, height: 1600 },
        ".conversation-views": { width: 2400, height: 1600 },
        '[data-view="a"]': { width: 800, height: 600 },
        '[data-view="b"]': { width: 800, height: 400 },
        '[data-view="c"]': { width: 800, height: 600 },
      });
      draw(THREE);
      const column = screen.getByRole("complementary", {
        name: "サブエージェント",
      });
      const edge = screen.getByRole("separator", {
        name: "サブエージェント列の幅を変更",
      });
      fireEvent.pointerDown(edge, { clientX: 1600, pointerId: 1 });
      fireEvent.pointerMove(edge, { clientX: 1400, buttons: 1, pointerId: 1 });
      expect(column.style.getPropertyValue("--subagent-column-width")).toBe(
        "500px",
      );
      fireEvent.pointerUp(edge, { pointerId: 1 });
      const sash = screen.getAllByRole("separator", {
        name: /^.* と .* の大きさを変更$/,
      })[0]!;
      fireEvent.pointerDown(sash, { clientY: 600, pointerId: 1 });
      fireEvent.pointerMove(sash, { clientY: 640, buttons: 1, pointerId: 1 });
      fireEvent.pointerUp(sash, { pointerId: 1 });
      expect(pane("Alpha").style.flexGrow).toBe("320");
      expect(pane("Beta").style.flexGrow).toBe("180");
    } finally {
      undo();
    }
  });

  it("shares the height of two open panes by the sash between them, past a folded one, and evens them on a double-click", () => {
    boxes({
      '[data-view="a"]': { width: 400, height: 300 },
      '[data-view="b"]': { width: 400, height: 200 },
      '[data-view="c"]': { width: 400, height: 300 },
    });
    draw(THREE);
    fireEvent.click(screen.getByRole("button", { name: "Beta を折りたたむ" }));
    // Alpha and Gamma are next to each other now: one sash, and none by Beta.
    const sashes = screen.getAllByRole("separator", {
      name: /^.* と .* の大きさを変更$/,
    });
    expect(sashes.map((each) => each.getAttribute("aria-label"))).toEqual([
      "Alpha と Gamma の大きさを変更",
    ]);
    const sash = sashes[0]!;
    fireEvent.pointerDown(sash, { clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(sash, { clientY: 350, buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(sash, { pointerId: 1 });
    expect(pane("Alpha").style.flexGrow).toBe("350");
    expect(pane("Gamma").style.flexGrow).toBe("250");
    // Folded, Beta takes no share.
    expect(pane("Beta").style.flexGrow).toBe("");
    fireEvent.keyDown(sash, { key: "ArrowUp" });
    expect(pane("Alpha").style.flexGrow).toBe("284");
    fireEvent.doubleClick(sash);
    expect(pane("Alpha").style.flexGrow).toBe("1");
    expect(pane("Gamma").style.flexGrow).toBe("1");
  });

  it("lets a pane go with its size and fold when it leaves, the rest taking its room", () => {
    boxes({
      '[data-view="a"]': { width: 400, height: 300 },
      '[data-view="b"]': { width: 400, height: 300 },
      '[data-view="c"]': { width: 400, height: 200 },
    });
    const view = draw(THREE);
    const sash = screen.getByRole("separator", {
      name: "Alpha と Beta の大きさを変更",
    });
    fireEvent.pointerDown(sash, { clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(sash, { clientY: 250, buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(sash, { pointerId: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Gamma を折りたたむ" }));
    expect(pane("Beta").style.flexGrow).toBe("350");

    // Beta ends: it leaves, and Alpha and Gamma keep what they had.
    view.redraw(applyEvents(THREE, [subagent("b", "Beta", "succeeded")]));
    expect(
      screen.queryByRole("region", { name: "サブエージェント: Beta" }),
    ).toBeNull();
    expect(pane("Alpha").style.flexGrow).toBe("250");
    expect(pane("Gamma")).toHaveAttribute("data-folded", "true");

    // Gamma taken out and put back comes back open, at an ordinary size.
    const gammaBeside = screen.getByRole("button", {
      name: "Gamma を会話の横に表示",
    });
    fireEvent.click(gammaBeside);
    fireEvent.click(gammaBeside);
    expect(pane("Gamma")).not.toHaveAttribute("data-folded");
    expect(pane("Gamma").style.flexGrow).toBe("250");
  });
});

describe("the subagents the column lists", () => {
  // Many that ended, in every way a subagent ends or stops being known, one
  // idle (waiting, and able to run again), and two still running.
  const MANY = foldedTranscript([
    entryEvent(assistant("hello", "Starting many subagents")),
    subagent("d1", "Done1", "succeeded"),
    subagent("r1", "Run1", "running"),
    subagent("d2", "Done2", "succeeded"),
    subagent("f1", "Failed1", "failed"),
    subagent("u1", "Unknown1", "unknown"),
    subagent("i1", "Idle1", "idle"),
    subagent("r2", "Run2", "running"),
    subagent("d3", "Done3", "succeeded"),
  ]);

  beforeEach(() => paneWidth(WIDE_PANE_PX + 200));

  /** The subagents the column lists: its panes, in order. */
  function inColumn(): readonly string[] {
    const column = screen.queryByRole("complementary", {
      name: "サブエージェント",
    });
    return column
      ? [...column.querySelectorAll("[data-view]")].map(
          (pane) => pane.getAttribute("data-view") ?? "",
        )
      : [];
  }

  function back() {
    fireEvent.click(screen.getByRole("button", { name: "会話に戻る" }));
  }

  it("are the ones that have not ended", () => {
    draw(MANY);
    expect(inColumn()).toEqual(["r1", "i1", "r2"]);
  });

  it("let one go when it ends, even one the person put back beside", () => {
    const view = draw(MANY);
    const beside = screen.getByRole("button", {
      name: "Run1 を会話の横に表示",
    });
    fireEvent.click(beside);
    fireEvent.click(beside);
    view.redraw(
      applyEvents(MANY, [
        subagent("r1", "Run1", "succeeded"),
        subagent("i1", "Idle1", "running"),
      ]),
    );
    expect(inColumn()).toEqual(["i1", "r2"]);
    // Still reachable from its call in the transcript.
    expect(screen.getByRole("button", { name: "Run1 を最大化" })).toBeTruthy();
  });

  it("keep one that ends while it fills the pane there until the person leaves it", () => {
    const view = draw(MANY);
    fireEvent.click(screen.getByRole("button", { name: "Run1 を最大化" }));
    view.redraw(applyEvents(MANY, [subagent("r1", "Run1", "succeeded")]));
    expect(
      screen.getByRole("region", { name: "サブエージェント: Run1" }),
    ).toBeTruthy();
    back();
    expect(inColumn()).toEqual(["i1", "r2"]);
  });

  it("do not gain an ended one the person opened", () => {
    draw(MANY);
    fireEvent.click(screen.getByRole("button", { name: "Done2 を最大化" }));
    expect(
      screen.getByRole("region", { name: "サブエージェント: Done2" }),
    ).toBeTruthy();
    back();
    expect(inColumn()).toEqual(["r1", "i1", "r2"]);
    // Still reachable from its call in the transcript.
    expect(screen.getByRole("button", { name: "Done2 を最大化" })).toBeTruthy();
  });

  it("gain one the session launches after the pane was drawn", () => {
    const view = draw(MANY);
    view.redraw(applyEvents(MANY, [subagent("r3", "Run3", "running")]));
    expect(inColumn()).toEqual(["r1", "i1", "r2", "r3"]);
  });
});

describe("a message to a subagent that takes the person's messages", () => {
  const TALKING = foldedTranscript([
    subagent("a", "Alpha", "running", true),
    entryEvent(assistant("a-answer", "alpha is working", { parent: "a" })),
  ]);

  /** Sends through the one message box drawn, which must be in `where`. */
  function sendFrom(where: HTMLElement) {
    const fields = screen.getAllByLabelText("Alpha へのメッセージ");
    expect(fields).toHaveLength(1);
    expect(where).toContainElement(fields[0]!);
    fireEvent.change(fields[0]!, { target: { value: "look in lib/ too" } });
    fireEvent.keyDown(fields[0]!, { key: "Enter", ...COMMAND_HELD });
  }

  it("is in the column's pane when the subagent is beside the conversation", () => {
    paneWidth(WIDE_PANE_PX + 200);
    const actions = fakeActions();
    draw(TALKING, actions);
    sendFrom(screen.getByRole("region", { name: "サブエージェント: Alpha" }));
    expect(actions.instruct).toHaveBeenCalledWith(
      entryId("a"),
      "look in lib/ too",
    );
  });

  it("is in the pane the subagent fills when maximized", () => {
    paneWidth(600);

    const actions = fakeActions();
    draw(TALKING, actions);
    fireEvent.click(screen.getByRole("button", { name: "Alpha を最大化" }));
    sendFrom(screen.getByRole("region", { name: "サブエージェント: Alpha" }));
    expect(actions.instruct).toHaveBeenCalledWith(
      entryId("a"),
      "look in lib/ too",
    );
  });
});
