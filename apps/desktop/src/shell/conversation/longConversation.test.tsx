// @vitest-environment jsdom

/**
 * A long conversation opening (`entryChunks.tsx`): its end is drawn first
 * and formatted, the rest behind it with every chunk's room kept, and what
 * needs an entry that is not drawn yet — a jump, a copy, find — has it or
 * says it is not done. A hidden conversation does none of it.
 */

import { COMMAND_HELD } from "../../model/keyPress.testKit";
import { HandFrames } from "../frames.testKit";
import { nextMoment } from "../../model/waiting.testKit";
import { aSubagentInfo } from "../../model/conversation.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Root } from "hast";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { entryId, type ConversationEvent } from "../../model/conversation";
import {
  CHUNK_CLASS,
  CHUNKS_CLASS,
  DRAW_EVENT,
  drawEntry,
  UNFILLED,
} from "./chunkElements";
import { NOTHING_SEARCHED, searchedFor } from "../find/lastSearch";
import { ConversationSurface } from "./ConversationSurface";
import { CHUNK_SIZE } from "./entryChunks";
import { NO_ISSUE_PLACE } from "./issueLinks";
import { markdownToHast } from "./render/markdownHast";
import { MarkdownDocument } from "./Markdown";
import { RenderContext, type RenderService } from "./render/renderService";
import { draw, entry, fakeActions } from "./surface.testKit";
import {
  assistant,
  opened,
  entryEvent,
  tool,
  toolRequest,
  foldedTranscript,
  turnEnd,
  user,
} from "./transcripts.fixture";
import { readSheet } from "../../../test/sheet";

const CSS_TEXT = readSheet("src/shell/conversation/conversation.css").replace(
  /\s+/g,
  " ",
);

/** The frames the filling waits for, run by hand. */
let frames: HandFrames;

/** One turn at filling: the frame, the task after it, and what it draws. */
async function turn() {
  await act(async () => {
    frames.run();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

function unfilled(): Element[] {
  return [...document.querySelectorAll(`[${UNFILLED}]`)];
}

async function allTurns() {
  while (unfilled().length > 0) await turn();
}

beforeAll(() => {
  const box = () => DOMRect.fromRect({ x: 0, y: 0, width: 10, height: 10 });
  // A request's card is out of view: the line that leads to it stands.
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return this.matches(".conversation-request") ? new DOMRect() : box();
  };
  Range.prototype.getBoundingClientRect = box;
  Element.prototype.checkVisibility = () => true;
  globalThis.Highlight = class extends Set<Range> {
    constructor(...ranges: Range[]) {
      super(ranges);
    }
  } as unknown as typeof Highlight;
  Object.defineProperty(CSS, "highlights", {
    value: new Map(),
    configurable: true,
  });
});
beforeEach(() => {
  searchedFor(NOTHING_SEARCHED);
  document.documentElement.style.setProperty("--wait-after", "320ms");
  frames = new HandFrames();
});
afterEach(async () => {
  cleanup();
  // The document has one queue for its turns: one asked for and never served
  // would hold up every later one.
  while (frames.asked > 0) await turn();
  document.documentElement.style.removeProperty("--wait-after");
  vi.unstubAllGlobals();
});

/** This machine's speed ends no wait of the test's. */
function noLimit() {
  document.documentElement.style.setProperty("--wait-after", "60s");
}

/** Entries `u0`, `a0`, `u1`, …: `count` chunks of them, full. */
function long(count: number): ConversationEvent[] {
  return Array.from({ length: (count * CHUNK_SIZE) / 2 }, (_, index) => [
    entryEvent(user(`u${index}`, `question ${index}`)),
    entryEvent(assistant(`a${index}`, `**needle** in answer ${index}`)),
  ]).flat();
}

/** Of each chunk, whether its entries are drawn. */
function chunksDrawn(): boolean[] {
  return [...document.querySelectorAll(`.${CHUNK_CLASS}`)].map(
    (chunk) => chunk.querySelector("[data-entry-id]") !== null,
  );
}

function transcript(): HTMLElement {
  return document.querySelector<HTMLElement>(".conversation-transcript")!;
}

/** The browser saying the view has come near `chunk`. */
async function comeNear(chunk: Element) {
  await act(async () => {
    chunk.dispatchEvent(
      Object.assign(new Event("contentvisibilityautostatechange"), {
        skipped: false,
      }),
    );
    await Promise.resolve();
  });
}

describe("a long conversation opening", () => {
  it("has its last two chunks in the first draw, and every other chunk's place", async () => {
    draw(foldedTranscript(long(5)));
    expect(chunksDrawn()).toEqual([false, false, false, true, true]);
    expect(entry("a124")).toHaveTextContent("needle in answer 124");
    expect(unfilled().map((chunk) => chunk.getAttribute(UNFILLED))).toEqual([
      "u0",
      "u25",
      "u50",
    ]);
    await turn();
    expect(chunksDrawn()).toEqual([false, false, true, true, true]);
    await turn();
    expect(chunksDrawn()).toEqual([false, true, true, true, true]);
    await turn();
    expect(unfilled()).toEqual([]);
    // The last chunk's own frame, in which it stops being filled just now.
    await turn();
    expect(frames.asked).toBe(0);
  });

  it("draws nothing while it is hidden, and its end in the first draw it is shown in", async () => {
    const events = long(3);
    const view = draw(foldedTranscript(events), undefined, true);
    await turn();
    expect(chunksDrawn()).toEqual([false, false, false]);
    view.redraw(foldedTranscript(events), false);
    expect(chunksDrawn()).toEqual([false, true, true]);
    // Hidden again, it stops where it is, and goes on when shown.
    view.redraw(foldedTranscript(events), true);
    await turn();
    await turn();
    expect(chunksDrawn()).toEqual([false, true, true]);
    view.redraw(foldedTranscript(events), false);
    await allTurns();
    expect(chunksDrawn()).toEqual([true, true, true]);
  });

  it("takes turns: one chunk a frame, however many conversations are filling", async () => {
    draw(foldedTranscript(long(4)));
    draw(foldedTranscript(long(4)));
    expect(unfilled()).toHaveLength(4);
    await turn();
    expect(unfilled()).toHaveLength(3);
    await turn();
    expect(unfilled()).toHaveLength(2);
    await allTurns();
  });

  it("puts a chunk the view comes near before the others, waiting for no turn", async () => {
    draw(foldedTranscript(long(5)));
    await comeNear(unfilled()[0]!);
    expect(chunksDrawn()).toEqual([true, false, false, true, true]);
    await allTurns();
  });

  it("says what it waits for in a chunk the view comes to before its answers are made, and find finds nothing in it", async () => {
    const slow = slowService();
    open(slow.service, long(4));
    await slow.answerAll();
    const waits = () => [...document.querySelectorAll(".mac-wait")];
    await act(() => Promise.resolve());
    expect(waits()).toEqual([]);
    const near = unfilled()[0]!;
    await comeNear(near);
    expect(waits().map((each) => each.textContent)).toEqual([
      "会話を読み込み中…",
    ]);
    expect(near).toContainElement(waits()[0] as HTMLElement);
    fireEvent.keyDown(screen.getByRole("textbox", { name: /メッセージ/ }), {
      key: "f",
      ...COMMAND_HELD,
    });
    fireEvent.change(screen.getByRole("textbox", { name: "検索" }), {
      target: { value: "読み込み中" },
    });
    await turn();
    expect(document.querySelector(".find-bar-count")!.textContent).toBe(
      "検索中…",
    );
    await slow.answerAll();
    expect(waits()).toEqual([]);
    expect(near.querySelector("[data-entry-id]")).not.toBeNull();
  });

  it("goes on with what arrives while it fills: drawn at once, the only thing fresh", async () => {
    const events = long(4);
    const view = draw(foldedTranscript(events));
    const end = entry("a99");
    view.redraw(
      foldedTranscript([...events, entryEvent(user("new", "and this?"))]),
    );
    expect(entry("new")).toHaveAttribute("data-fresh");
    expect(entry("a99")).toBe(end);
    expect(chunksDrawn()).toEqual([false, false, true, true, true]);
    await allTurns();
    expect(
      [...document.querySelectorAll<HTMLElement>("[data-fresh]")].map(
        (each) => each.dataset.entryId,
      ),
    ).toEqual(["new"]);
    expect(entry("a99")).toBe(end);
  });
});

describe("what needs an entry that is not drawn yet", () => {
  it("a jump has its chunk drawn, and only that one", async () => {
    draw(foldedTranscript(long(5)));
    expect(document.querySelector('[data-entry-id="a30"]')).toBeNull();
    await act(() => drawEntry(transcript(), [entryId("a30")])!);
    expect(drawEntry(transcript(), [entryId("a30")])).toBeUndefined();
    expect(entry("a30")).toHaveTextContent("answer 30");
    expect(chunksDrawn()).toEqual([false, true, false, true, true]);
    await allTurns();
  });

  it("a jump asks nothing of an Agent's conversation shown inside this one", async () => {
    draw(foldedTranscript(long(3)));
    const inside = document.createElement("section");
    inside.className = "conversation-surface";
    inside.innerHTML = `<div class="${CHUNKS_CLASS}"></div>`;
    const asked = vi.fn();
    inside.firstElementChild!.addEventListener(DRAW_EVENT, asked);
    const around = transcript().closest(".conversation-surface")!;
    around.append(inside);
    await act(() => drawEntry(around, [entryId("a5")])!);
    expect(entry("a5")).toHaveTextContent("answer 5");
    expect(asked).not.toHaveBeenCalled();
    inside.remove();
    await allTurns();
  });

  it("a copy has everything the selection runs across, or leaves the filling alone", async () => {
    noLimit();
    const { actions } = draw(foldedTranscript(long(5)));
    const selection = document.getSelection()!;
    selection.selectAllChildren(entry("a120"));
    // Not stopped: the browser copies.
    expect(fireEvent.copy(entry("a120"))).toBe(true);
    expect(unfilled()).toHaveLength(3);

    selection.selectAllChildren(transcript());
    expect(fireEvent.copy(entry("a120"))).toBe(true);
    expect(unfilled()).toEqual([]);
    expect(selection.toString()).toContain("question 0");
    expect(actions.reportFailure).not.toHaveBeenCalled();
    selection.removeAllRanges();
    await turn();
  });

  it("find counts what is there and says it is still counting until all of it is", async () => {
    draw(foldedTranscript(long(4)));
    const count = () => document.querySelector(".find-bar-count")!.textContent;
    fireEvent.keyDown(screen.getByRole("textbox", { name: /メッセージ/ }), {
      key: "f",
      ...COMMAND_HELD,
    });
    fireEvent.change(screen.getByRole("textbox", { name: "検索" }), {
      target: { value: "needle" },
    });
    await waitFor(() => expect(count()).toBe("50 / 50…"));
    await turn();
    await waitFor(() => expect(count()).toBe("75 / 75…"));
    await turn();
    await waitFor(() => expect(count()).toBe("100 / 100"));
  });
});

describe("a long subagent filling the pane", () => {
  const pane = () =>
    screen.getByRole("region", { name: "サブエージェント: Alpha" });
  const filled = () =>
    [...pane().querySelectorAll(`.${CHUNK_CLASS}`)].map(
      (chunk) => !chunk.hasAttribute(UNFILLED),
    );
  const events = [
    entryEvent(
      tool("a", "Task: Alpha", {
        name: "タスク",
        status: "running",
        spawns: aSubagentInfo({
          label: "Alpha",
          prompt: "do Alpha",
          state: "running",
        }),
      }),
    ),
    ...Array.from({ length: 4 * CHUNK_SIZE }, (_, index) =>
      entryEvent(tool(`c${index}`, `call ${index}`, { parent: "a" })),
    ),
    opened(toolRequest("r1", "c10")),
  ];

  it("opens on its end and fills the rest behind it, as the conversation does", async () => {
    draw(foldedTranscript(events));
    fireEvent.click(screen.getByRole("button", { name: "Alpha を最大化" }));
    expect(pane()).toContainElement(entry("c199"));
    expect(filled()).toEqual([false, false, true, true]);
    await turn();
    expect(filled()).toEqual([false, true, true, true]);
    await turn();
    expect(filled()).toEqual([true, true, true, true]);
  });

  it("has a request in a part not drawn yet drawn before it is jumped to", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    draw(foldedTranscript(events));
    fireEvent.click(screen.getByRole("button", { name: "Alpha を最大化" }));
    expect(pane().querySelector(".conversation-request")).toBeNull();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "回答待ちのリクエスト 1 件" }),
      );
      await nextMoment();
    });
    expect(filled()).toEqual([true, false, true, true]);
    expect(pane().querySelector(".conversation-request")).not.toBeNull();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    await allTurns();
  });
});

/** A service whose trees are made when the test says so. */
function slowService() {
  const asked: { source: string; answer: (root: Root) => void }[] = [];
  const made = new Map<string, Root>();
  const waiting = new Map<string, Promise<Root>>();
  const service: RenderService = {
    markdown(source) {
      const known = made.get(source) ?? waiting.get(source);
      if (known !== undefined) return known;
      const promise = new Promise<Root>((answer) => {
        asked.push({ source, answer });
      });
      waiting.set(source, promise);
      return promise;
    },
    colour: () => [],
  };
  return {
    service,
    asked: () => asked.length,
    async answerAll() {
      await act(async () => {
        for (const { source, answer } of asked.splice(0)) {
          const root = markdownToHast(source, "settled");
          made.set(source, root);
          answer(root);
        }
        await nextMoment();
      });
    },
  };
}

function open(service: RenderService, events: ConversationEvent[]) {
  const actions = fakeActions();
  render(
    <RenderContext value={service}>
      <ConversationSurface
        transcript={foldedTranscript(events)}
        actions={actions}
        hidden={false}
        label="Agent 1"
        savedDraft=""
        issues={NO_ISSUE_PLACE}
      />
    </RenderContext>,
  );
  return actions;
}

describe("a document drawn beside its source", () => {
  it("is the wait until it is formatted, never its source", async () => {
    const slow = slowService();
    render(
      <RenderContext value={slow.service}>
        <MarkdownDocument source="# 設計メモ" settled until="wait" />
      </RenderContext>,
    );
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("設計メモ");
    await slow.answerAll();
    expect(
      screen.getByRole("heading", { name: "設計メモ" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("an answer in a conversation opening", () => {
  const sources = () =>
    document.querySelectorAll(".conversation-markdown-source").length;

  it("is drawn formatted, never as its source first; a chunk's trees are asked for once, ahead of it", async () => {
    const slow = slowService();
    open(slow.service, long(3));
    // One tree for each answer of the two chunks it opens on.
    expect(slow.asked()).toBe(CHUNK_SIZE);
    expect(chunksDrawn()).toEqual([false, false, false]);
    await slow.answerAll();
    expect(chunksDrawn()).toEqual([false, true, true]);
    expect(sources()).toBe(0);
    expect(entry("a74").querySelector("strong")).toHaveTextContent("needle");
    expect(slow.asked()).toBe(CHUNK_SIZE / 2);
    await slow.answerAll();
    await turn();
    expect(unfilled()).toEqual([]);
    expect(sources()).toBe(0);
    expect(slow.asked()).toBe(0);
  });

  it("has no chunk skipped before the view has opened, so none remembers the room it only stood in for", async () => {
    const slow = slowService();
    open(slow.service, long(3));
    const chunks = document.querySelector(`.${CHUNKS_CLASS}`)!;
    expect(chunks).toHaveAttribute("data-opening");
    await slow.answerAll();
    expect(chunks).not.toHaveAttribute("data-opening");
    expect(CSS_TEXT).toContain(
      ".conversation-chunks[data-opening] > .conversation-chunk { content-visibility: visible; contain-intrinsic-size: none; }",
    );
  });

  it("has the chunk a jump asks for drawn once its answers are formatted, so what is jumped to stays where it is", async () => {
    const slow = slowService();
    open(slow.service, long(4));
    await slow.answerAll();
    const drawn = vi.fn();
    act(() => void drawEntry(transcript(), [entryId("a30")])!.then(drawn));
    await act(() => Promise.resolve());
    expect(drawn).not.toHaveBeenCalled();
    expect(document.querySelector('[data-entry-id="a30"]')).toBeNull();
    await slow.answerAll();
    expect(drawn).toHaveBeenCalledOnce();
    expect(entry("a30").querySelector("strong")).toHaveTextContent("needle");
    expect(sources()).toBe(0);
  });

  it("is drawn as its source when its tree does not come within --wait-after, so the end is never kept back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      open(slowService().service, long(2));
      await act(() => vi.advanceTimersByTimeAsync(319));
      expect(chunksDrawn()).toEqual([false, false]);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(chunksDrawn()).toEqual([true, true]);
      expect(entry("a49")).toHaveTextContent("needle");
      expect(sources()).toBe(CHUNK_SIZE);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a copy across answers not formatted yet", () => {
  /** What the clipboard was given, each time. */
  let copies: string[] = [];
  beforeEach(() => {
    copies = [];
  });
  afterEach(() => {
    document.getSelection()!.removeAllRanges();
  });

  async function openedOn(count: number) {
    const slow = slowService();
    const actions = open(slow.service, long(count));
    vi.mocked(actions.writeClipboardRich).mockImplementation(async (given) => {
      const { text, html } = await given;
      expect(html).toContain("<strong>needle</strong>");
      copies.push(text);
    });
    await slow.answerAll();
    document.getSelection()!.selectAllChildren(transcript());
    return { slow, actions };
  }

  it("is made once they are, formatted, and says nothing", async () => {
    noLimit();
    const { slow, actions } = await openedOn(4);
    // The browser's own is stopped: it would have what is there. The page's
    // begins at the press.
    expect(fireEvent.copy(entry("a99"))).toBe(false);
    expect(actions.writeClipboardRich).toHaveBeenCalledOnce();
    expect(copies).toEqual([]);
    await slow.answerAll();
    await waitFor(() => expect(copies).toHaveLength(1));
    expect(copies[0]).toContain("question 0");
    expect(copies[0]).toContain("needle in answer 0");
    expect(copies[0]).not.toContain("**");
    expect(actions.reportFailure).not.toHaveBeenCalled();
  });

  it("is offered by a right-click on the selection, and made by its menu the same", async () => {
    noLimit();
    const { slow, actions } = await openedOn(4);
    vi.mocked(actions.showContextMenu).mockResolvedValue("copy");
    fireEvent.contextMenu(entry("a99"));
    expect(actions.showContextMenu).toHaveBeenCalledWith(
      expect.objectContaining({ items: [{ id: "copy", label: "コピー" }] }),
    );
    await waitFor(() =>
      expect(actions.writeClipboardRich).toHaveBeenCalledOnce(),
    );
    await slow.answerAll();
    await waitFor(() => expect(copies).toHaveLength(1));
    expect(copies[0]).toContain("needle in answer 0");
    // With nothing selected there is no menu of DevHub's.
    document.getSelection()!.removeAllRanges();
    expect(fireEvent.contextMenu(entry("a99"))).toBe(true);
    expect(actions.showContextMenu).toHaveBeenCalledOnce();
  });

  it("has what is there once --wait-after has gone by, and says what it lacks", async () => {
    const { actions } = await openedOn(4);
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    try {
      fireEvent.copy(entry("a99"));
      await act(() => vi.advanceTimersByTimeAsync(319));
      expect(copies).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(copies).toHaveLength(1);
      expect(copies[0]).toContain("needle in answer 99");
      expect(copies[0]).not.toContain("question 0");
      expect(actions.reportFailure).toHaveBeenCalledWith(
        expect.objectContaining({
          summary: "選択範囲の一部だけをコピーしました",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("says why the clipboard did not take it", async () => {
    const { slow, actions } = await openedOn(3);
    vi.mocked(actions.writeClipboardRich).mockImplementation(async (given) => {
      await given;
      throw new Error("not in a press");
    });
    fireEvent.copy(entry("a74"));
    await slow.answerAll();
    await waitFor(() =>
      expect(actions.reportFailure).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          summary: "コピーできませんでした",
          technical: "not in a press",
        }),
      ),
    );
  });

  it("asked for twice, is made once", async () => {
    noLimit();
    const { slow, actions } = await openedOn(3);
    fireEvent.copy(entry("a74"));
    fireEvent.copy(entry("a74"));
    await slow.answerAll();
    await waitFor(() => expect(copies).toHaveLength(1));
    await turn();
    expect(copies).toHaveLength(1);
    expect(actions.reportFailure).not.toHaveBeenCalled();
  });

  it("is not made of another selection than the one it was asked for", async () => {
    const { slow, actions } = await openedOn(3);
    fireEvent.copy(entry("a74"));
    document.getSelection()!.selectAllChildren(entry("a74"));
    await slow.answerAll();
    await waitFor(() =>
      expect(actions.reportFailure).toHaveBeenCalledWith(
        expect.objectContaining({ summary: "コピーしませんでした" }),
      ),
    );
    expect(copies).toEqual([]);
  });
});

describe("the room of a chunk that is not filled", () => {
  it("is not what the scroll is held on in the layout that fills it either", async () => {
    draw(foldedTranscript(long(5)));
    const chunk = unfilled()[1]!;
    const filledNow = () => chunk.hasAttribute("data-filled-now");
    expect(filledNow()).toBe(false);
    await act(() => drawEntry(transcript(), [entryId("a30")])!);
    expect(filledNow()).toBe(true);
    // The frame that lays it out is over.
    await turn();
    expect(filledNow()).toBe(false);
    expect(CSS_TEXT).toContain(
      ".conversation-chunk[data-filled-now] { overflow-anchor: none; }",
    );
    await allTurns();
  });

  it("is named by an entry that will be drawn, where a kept place in it is put back", () => {
    const [first, ...rest] = long(5);
    draw(foldedTranscript([entryEvent(turnEnd("e0")), first!, ...rest]));
    expect(unfilled()[0]!.getAttribute(UNFILLED)).toBe("u0");
  });

  it("is what a chunk never laid out is taken to be, and the scroll is never anchored on it", () => {
    expect(CSS_TEXT).toContain(
      ".conversation-chunk { content-visibility: auto; contain-intrinsic-size: auto var(--unseen-chunk); }",
    );
    expect(CSS_TEXT).toContain(
      `.conversation-chunk[${UNFILLED}] { height: var(--unseen-chunk); overflow-anchor: none; }`,
    );
  });
});
