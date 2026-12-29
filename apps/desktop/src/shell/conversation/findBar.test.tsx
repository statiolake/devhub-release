// @vitest-environment jsdom

/**
 * Cmd+F in a GUI Agent: the find bar, what it finds, how it steps through
 * the matches, and what it opens to show one.
 */

import { COMMAND_HELD } from "../../model/keyPress.testKit";
import { aSubagentInfo } from "../../model/conversation.testKit";
import { NOTHING_SEARCHED } from "../../model/find";
import { searchedFor } from "../find/lastSearch";
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyEvent } from "../../model/transcriptFold";
import type { ConversationEvent } from "../../model/conversation";
import { CURRENT_HIGHLIGHT, MATCH_HIGHLIGHT } from "./findHighlights";
import { displayKeys } from "../../model/keyNotation";
import { FindBar } from "../find/FindBar";
import { KeysHere } from "../model/keysByLine";
import { shedMotion, wearMotion } from "../motion.testKit";
import { draw, entry, composerField } from "./surface.testKit";
import {
  assistant,
  entryEvent,
  tool,
  foldedTranscript,
  user,
} from "./transcripts.fixture";
import { highlightsInJsdom } from "../highlight.testKit.js";

/**
 * jsdom has no CSS Custom Highlight API: a registry that keeps what the page
 * sets, so a test can read which ranges are marked.
 */
const highlights = new Map<string, Set<Range>>();

/** jsdom lays nothing out: everything is drawn, in one small box on view. */
function drawnBox(): DOMRect {
  return DOMRect.fromRect({ x: 0, y: 0, width: 10, height: 10 });
}

beforeAll(() => {
  Element.prototype.getBoundingClientRect = drawnBox;
  Range.prototype.getBoundingClientRect = drawnBox;
  highlightsInJsdom(highlights);
});
beforeEach(() => {
  highlights.clear();
  searchedFor(NOTHING_SEARCHED);
});
afterEach(() => {
  cleanup();
  shedMotion();
});

function marked(name: string): string[] {
  return [...(highlights.get(name) ?? [])].map((range) => range.toString());
}

/** The current match, as the text around it: which entry it is in. */
function current(): Range {
  const [range] = highlights.get(CURRENT_HIGHLIGHT) ?? [];
  if (range === undefined) throw new Error("no match is current");
  return range;
}

function currentEntry(): string | undefined {
  return current().startContainer.parentElement?.closest<HTMLElement>(
    "[data-entry-id]",
  )?.dataset.entryId;
}

function field(): HTMLInputElement {
  return screen.getByRole("textbox", { name: "検索" });
}

function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  fireEvent.keyDown(target, { key, ...init });
}

function openFind(from: Element = composerField()) {
  press(from, "f", { ...COMMAND_HELD });
}

function search(query: string) {
  fireEvent.change(field(), { target: { value: query } });
}

function count(): string {
  return document.querySelector(".find-bar-count")!.textContent!;
}

/** The count, once the search has run its slices. */
async function counted(text: string) {
  await waitFor(() => expect(count()).toBe(text));
}

const EVENTS: ConversationEvent[] = [
  entryEvent(user("u1", "Where is the parser configured?")),
  entryEvent(assistant("a1", "The **parser** reads `parser.toml` first.")),
  entryEvent(
    tool("t1", "Bash: cat config", {
      input: { command: "cat config" },
      output: [{ kind: "text", text: "[parser]\nstrict = true" }],
    }),
  ),
  entryEvent(assistant("a2", "Done.")),
];
const CONVERSATION = foldedTranscript(EVENTS);

const BAR = {
  start: () => undefined,
  scope: { key: "a", name: "A" },
  onClose: () => undefined,
};

describe("the find bar", () => {
  it("paints its matches by names the stylesheet has", () => {
    const css = readFileSync("src/shell/find/find.css", "utf8");
    for (const name of [MATCH_HIGHLIGHT, CURRENT_HIGHLIGHT]) {
      expect(css).toContain(`::highlight(${name})`);
    }
  });

  it("opens on Cmd+F in the composer, with the keyboard in its field, saying what it searches", async () => {
    draw(CONVERSATION);
    composerField().focus();
    openFind();
    expect(
      screen.getByRole("search", { name: "ページ内を検索" }),
    ).toBeInTheDocument();
    expect(field()).toHaveFocus();
    expect(screen.getByRole("search")).toHaveTextContent("会話を検索中");
  });

  it("opens on Cmd+F with the keyboard nowhere, as a click on the transcript's words leaves it, or on a word of it", async () => {
    draw(CONVERSATION);
    openFind(document.body);
    expect(field()).toHaveFocus();
    press(field(), "Escape");
    expect(screen.queryByRole("search")).toBeNull();
    openFind(entry("a1").querySelector("strong")!);
    expect(field()).toHaveFocus();
  });

  it("opens with the words last searched for, selected, and searches them once asked", async () => {
    draw(CONVERSATION);
    openFind();
    search("parser");
    await counted("4 / 4");
    press(field(), "Escape");
    expect(screen.queryByRole("search")).toBeNull();
    openFind();
    const bar = field();
    expect(bar.value).toBe("parser");
    expect(bar.value.slice(bar.selectionStart!, bar.selectionEnd!)).toBe(
      "parser",
    );
    expect(count()).toBe("");
    expect(marked(CURRENT_HIGHLIGHT)).toEqual([]);
    press(bar, "Enter");
    await counted("4 / 4");
  });

  it("is the same bar when opened again before it has left, the keyboard in its field and its words selected", async () => {
    wearMotion("--motion-exit");
    draw(CONVERSATION);
    openFind();
    search("parser");
    await counted("4 / 4");
    const bar = field();
    press(bar, "Escape");
    expect(composerField()).toHaveFocus();
    expect(bar.closest("[inert]")).not.toBeNull();
    openFind();
    expect(field()).toBe(bar);
    expect(bar.closest("[inert]")).toBeNull();
    expect(bar).toHaveFocus();
    expect(bar.value.slice(bar.selectionStart!, bar.selectionEnd!)).toBe(
      "parser",
    );
  });

  it("steps with F3 with the keyboard nowhere", async () => {
    draw(CONVERSATION);
    openFind(document.body);
    search("parser");
    await counted("4 / 4");
    document.body.focus();
    press(document.body, "F3", { shiftKey: true });
    await counted("3 / 4");
  });

  it("leaves Cmd+F alone while the pane is not the one shown", () => {
    const view = draw(CONVERSATION);
    view.redraw(CONVERSATION, true);
    openFind(document.body);
    expect(screen.queryByRole("search", { hidden: true })).toBeNull();
  });

  it("counts every match, a collapsed tool output's included, marks them, and makes the last current", async () => {
    draw(CONVERSATION);
    openFind();
    search("parser");
    await counted("4 / 4");
    // The question, the answer's word and its file name, and the output.
    await waitFor(() =>
      expect(marked(MATCH_HIGHLIGHT)).toEqual([
        "parser",
        "parser",
        "parser",
        "parser",
      ]),
    );
    await waitFor(() => expect(currentEntry()).toBe("t1"));
  });

  it("goes to the next and the previous match with Return and Shift+Return, around the ends", async () => {
    draw(CONVERSATION);
    openFind();
    search("parser");
    await counted("4 / 4");
    press(field(), "Enter");
    await counted("1 / 4");
    await waitFor(() => expect(currentEntry()).toBe("u1"));
    press(field(), "Enter", { shiftKey: true });
    press(field(), "Enter", { shiftKey: true });
    await counted("3 / 4");
    await waitFor(() => expect(currentEntry()).toBe("a1"));
    press(field(), "Enter");
    await counted("4 / 4");
  });

  it("steps with F3 and Shift+F3 from anywhere in the conversation while open, and with its buttons", async () => {
    draw(CONVERSATION);
    openFind();
    search("parser");
    await counted("4 / 4");
    composerField().focus();
    press(composerField(), "F3");
    await counted("1 / 4");
    press(entry("a2"), "F3", { shiftKey: true });
    await counted("4 / 4");
    fireEvent.click(screen.getByRole("button", { name: "前の一致" }));
    await counted("3 / 4");
    fireEvent.click(screen.getByRole("button", { name: "次の一致" }));
    await counted("4 / 4");
  });

  it("names on its arrows its own keys and those bound where the page hears them", () => {
    const { rerender } = render(<FindBar {...BAR} />);
    const next = () => screen.getByRole("button", { name: "次の一致" }).title;
    expect(next()).toBe(`次の一致（${displayKeys("↩")} · F3）`);
    rerender(
      <KeysHere.Provider value={{ find_in_page_next: ["F3", "⌘G"] }}>
        <FindBar {...BAR} />
      </KeysHere.Provider>,
    );
    expect(next()).toBe(
      `次の一致（${displayKeys("↩")} · F3 · ${displayKeys("⌘G")}）`,
    );
  });

  it("keeps the keyboard in its field as its switches and arrows are pressed", async () => {
    draw(CONVERSATION);
    openFind();
    search("parser");
    await waitFor(() => expect(count()).not.toBe("検索中…"));
    for (const name of ["大文字と小文字を区別", "前の一致"])
      expect(fireEvent.mouseDown(screen.getByRole("button", { name }))).toBe(
        false,
      );
    // The field's own press puts the caret.
    expect(fireEvent.mouseDown(field())).toBe(true);
  });

  it("leaves F3 alone while closed", () => {
    draw(CONVERSATION);
    const event = new KeyboardEvent("keydown", {
      key: "F3",
      bubbles: true,
      cancelable: true,
    });
    composerField().dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(screen.queryByRole("search")).toBeNull();
  });

  it("opens a collapsed tool call when a match in its output becomes current", async () => {
    draw(CONVERSATION);
    const fold = entry("t1").querySelector<HTMLDetailsElement>(
      "details.conversation-tool",
    )!;
    expect(fold.open).toBe(false);
    openFind();
    search("strict");
    await counted("1 / 1");
    expect(fold.open).toBe(true);
  });

  it("opens a readable view cut by its Clip when a match in it becomes current", async () => {
    draw(
      foldedTranscript([
        entryEvent(
          tool("e1", "Edit: src/app.ts", {
            name: "編集",
            change: [
              {
                path: "src/app.ts",
                unifiedDiff:
                  "@@ -1,1 +1,1 @@\n-const mode = 1;\n+const mode = 2;",
              },
            ],
          }),
        ),
      ]),
    );
    const box = entry("e1").querySelector(".conversation-clip-box")!;
    expect(box).not.toHaveAttribute("data-open");
    openFind(document.body.querySelector(".conversation-surface")!);
    search("mode = 2");
    await counted("1 / 1");
    expect(box).toHaveAttribute("data-open");
  });

  it("unfolds a long message not from the person when the match is past its fold", async () => {
    const long = Array.from({ length: 12 }, (_, at) => `line ${at + 1}`).join(
      "\n",
    );
    draw(foldedTranscript([entryEvent(user("o1", long, "other"))]));
    const rest = entry("o1").querySelector(".conversation-other-rest")!;
    expect(rest).not.toBeVisible();
    openFind(document.body.querySelector(".conversation-surface")!);
    search("line 11");
    await counted("1 / 1");
    expect(rest).toBeVisible();
  });

  it("matches case only when asked to", async () => {
    draw(CONVERSATION);
    openFind();
    search("Parser");
    await counted("4 / 4");
    fireEvent.click(
      screen.getByRole("button", { name: "大文字と小文字を区別" }),
    );
    expect(
      screen.getByRole("button", { name: "大文字と小文字を区別" }),
    ).toHaveAttribute("aria-pressed", "true");
    await counted("一致なし");
    await waitFor(() => expect(marked(MATCH_HIGHLIGHT)).toEqual([]));
  });

  it("matches whole words only when asked to", async () => {
    draw(
      foldedTranscript([
        entryEvent(user("u1", "parse the parser, then re-parse")),
      ]),
    );
    openFind();
    search("parse");
    await counted("3 / 3");
    fireEvent.click(screen.getByRole("button", { name: "単語単位で検索" }));
    await counted("2 / 2");
    await waitFor(() => expect(marked(MATCH_HIGHLIGHT)).toHaveLength(2));
  });

  it("counts again as the conversation grows, and the current match stays put", async () => {
    const view = draw(CONVERSATION);
    openFind();
    search("parser");
    await counted("4 / 4");
    press(field(), "Enter", { shiftKey: true });
    await waitFor(() => expect(currentEntry()).toBe("a1"));
    act(() => {
      view.redraw(
        applyEvent(
          CONVERSATION,
          entryEvent(assistant("a3", "One more parser note.")),
        ),
      );
    });
    await counted("3 / 5");
    await waitFor(() => expect(currentEntry()).toBe("a1"));
  });

  it("closes on Esc, clears its marks, and gives the keyboard back without stopping a running turn", async () => {
    const running = applyEvent(CONVERSATION, {
      type: "state",
      state: { phase: "ready", turn: "running" },
    });
    const { actions } = draw(running);
    composerField().focus();
    openFind();
    search("parser");
    press(field(), "Escape");
    expect(screen.queryByRole("search")).toBeNull();
    expect(composerField()).toHaveFocus();
    await waitFor(() => expect(marked(MATCH_HIGHLIGHT)).toEqual([]));
    expect(actions.interrupt).not.toHaveBeenCalled();
  });

  it("starts a changed query at its last match again", async () => {
    draw(CONVERSATION);
    openFind();
    search("parser");
    await counted("4 / 4");
    press(field(), "Enter");
    await counted("1 / 4");
    search("parse");
    await counted("4 / 4");
    await waitFor(() => expect(currentEntry()).toBe("t1"));
  });

  it("puts the keyboard back in its field on Cmd+F while open, its words selected", async () => {
    draw(CONVERSATION);
    openFind();
    search("parser");
    composerField().focus();
    openFind();
    expect(field()).toHaveFocus();
    expect(field().selectionStart).toBe(0);
    expect(field().selectionEnd).toBe("parser".length);
  });

  it("searches only the subagent that fills the pane, and says so", async () => {
    draw(
      foldedTranscript([
        entryEvent(user("u1", "survey the parser")),
        entryEvent(
          tool("s1", "Task: Alpha", {
            name: "タスク",
            status: "running",
            spawns: aSubagentInfo({
              label: "Alpha",
              prompt: "do Alpha",
              state: "running",
            }),
          }),
        ),
        entryEvent(
          assistant("s1-a", "The parser is in src.", { parent: "s1" }),
        ),
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Alpha を最大化" }));
    openFind(document.body.querySelector(".conversation-surface")!);
    expect(screen.getByRole("search")).toHaveTextContent(
      "サブエージェント Alpha を検索中",
    );
    search("parser");
    await counted("1 / 1");
    await waitFor(() => expect(currentEntry()).toBe("s1-a"));
  });
});
