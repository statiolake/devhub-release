// @vitest-environment jsdom

/**
 * The tooltip a Sidebar row raises, drawn in the window's document.
 *
 * The row says what to show and where (`showTooltip`); this box draws it,
 * measures itself into `tooltipState` (which `tooltipRect` places from) and
 * holds the tooltip while the pointer is on it. A box that went down without
 * its size going with it would be placed from a stale size the next time.
 */

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { COPIED_MS, TooltipApp } from "./TooltipApp";
import {
  hideTooltip,
  RELEASE_GRACE_MS,
  releaseTooltip,
  resetTooltipForTests,
  showTooltip,
  tooltipPlacement,
  tooltipRequest,
  watchTooltip,
} from "./tooltipState";
import type { TooltipLineWire } from "../../ipc/contract";
import type { LayoutSize } from "../../model/windowLayout";

/** What a row asks this box to draw. */
interface Facts {
  readonly lines: readonly TooltipLineWire[];
}

/** A row's facts, as `rowDescription.ts` composes them. */
const FACTS: Facts = {
  lines: [
    { text: "widget", style: "name" },
    { text: "/projects/widget", style: "muted" },
    { icon: "branch", text: "main", style: "muted" },
  ],
};

/** The row the facts are about, in the window's coordinates. */
const ANCHOR = { x: 8, y: 120, width: 232, height: 28 };

/** The window the box is drawn in. */
const WINDOW: LayoutSize = { width: 1440, height: 900 };

/** Every link this page asked main to open, in order. */
let opened: string[] = [];
/** Every text this page put on the clipboard, in order. */
let copied: string[] = [];
/** What the next `writeClipboard` answers with. */
let copying: Promise<void> = Promise.resolve();
/** What the next `openLink` answers with. */
let opening: Promise<void> = Promise.resolve();
/** Every failure this page raised, in order. */
let raised: unknown[] = [];

/** Every `ResizeObserver` callback the page made, in order. */
let resized: (() => void)[] = [];

/**
 * A box of a stated size. jsdom lays nothing out, so the element says how big
 * it came out — which is the one number `tooltipRect` needs from this box.
 */
function sizeBoxes(width: number, height: number) {
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () =>
      ({
        width,
        height,
        top: 0,
        left: 0,
        right: width,
        bottom: height,
      }) as DOMRect,
  });
}

/** The size the box measured itself at, as `tooltipRect` is given it. */
function measured(): LayoutSize | undefined {
  return tooltipPlacement()?.size;
}

beforeEach(() => {
  opened = [];
  raised = [];
  opening = Promise.resolve();
  copied = [];
  copying = Promise.resolve();
  sizeBoxes(220, 34);
  // No `ResizeObserver` in jsdom. The page's first measurement is taken
  // directly rather than through the observer; the stub keeps the callbacks
  // so a test can say "the box resized" the way the browser would.
  resized = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  window.devhub = {
    raiseFailure: (error: unknown) => {
      raised.push(error);
    },
    openLink: (url: string) => {
      opened.push(url);
      return opening;
    },
    writeClipboard: (text: string) => {
      copied.push(text);
      return copying;
    },
  };
});

afterEach(() => {
  cleanup();
  resetTooltipForTests();
  vi.unstubAllGlobals();
  delete window.devhub;
});

/** A row puts its facts up, or the tooltip is taken down. */
function send(tooltip: Facts | undefined) {
  act(() => {
    if (tooltip === undefined) hideTooltip();
    else showTooltip({ lines: tooltip.lines, anchor: ANCHOR });
  });
}

function Tooltip({ windowSize = WINDOW }: { windowSize?: LayoutSize }) {
  return <TooltipApp windowSize={windowSize} column={248} />;
}

describe("the tooltip page", () => {
  it("draws nothing at all until a row says there is something to say", () => {
    render(<Tooltip />);
    expect(document.querySelector(".tooltip-box")).toBeNull();
  });

  it("draws one line per fact, in the order it was given them", () => {
    render(<Tooltip />);
    send(FACTS);
    const box = document.querySelector(".tooltip-box");
    expect(box).not.toBeNull();
    expect(
      [...box!.querySelectorAll(".tooltip-line-text")].map(
        (line) => line.textContent,
      ),
    ).toEqual(["widget", "/projects/widget", "main"]);
  });

  /**
   * The whole point of the shape: a fact is recognised by the mark in front of
   * it rather than by a label word before it. The mark is a *name* on the
   * wire, resolved here through the Sidebar's own `icons.tsx`, so both pages
   * draw one set of drawings.
   */
  it("draws each fact behind the mark the row would have drawn", () => {
    render(<Tooltip />);
    send(FACTS);
    const marks = [...document.querySelectorAll(".tooltip-line")].map(
      (line) => line.querySelector("svg")?.getAttribute("data-glyph") ?? null,
    );
    expect(marks).toEqual([null, null, "branch"]);
  });

  /**
   * A measure drawn as a bar, with the words about time worked out here from
   * this page's clock: a reset ahead is "in …", one already past makes the
   * reading history, faded and said to be.
   */
  it("draws a meter line as a labelled bar with its reset, and a reading past its reset faded", () => {
    const now = Date.now();
    const minute = 60_000;
    render(<Tooltip />);
    send({
      lines: [
        { text: "Claude", style: "name" },
        {
          kind: "meter",
          label: "5-hour",
          usedPercent: 86.4,
          resetsAt: now + 130 * minute + 30_000,
        },
        {
          kind: "meter",
          label: "7-day",
          usedPercent: 99,
          resetsAt: now - minute,
        },
        { kind: "meter", label: "weekly" },
      ],
    });
    const [ahead, past, unknown] = [
      ...document.querySelectorAll<HTMLElement>(".tooltip-meter"),
    ];
    expect(ahead!.querySelector(".tooltip-meter-head")).toHaveTextContent(
      "5-hour86%",
    );
    expect(ahead).toHaveAttribute("data-level", "near");
    expect(ahead).not.toHaveAttribute("data-stale");
    expect(
      (ahead!.querySelector(".tooltip-meter-fill") as HTMLElement).style.width,
    ).toBe("86.4%");
    expect(ahead!.querySelector(".tooltip-meter-reset")).toHaveTextContent(
      /^リセットまであと 2 時間 10 分 · /u,
    );
    expect(past).toHaveAttribute("data-stale", "true");
    expect(past).toHaveAttribute("data-level", "calm");
    expect(past!.querySelector(".tooltip-meter-reset")).toHaveTextContent(
      /以降の報告なし$/u,
    );
    expect(unknown).toHaveTextContent("weekly報告なし");
    expect(unknown).toHaveTextContent("リセット時刻の報告なし");
    expect(unknown).toHaveAttribute("data-level", "calm");
  });

  /** A mark this page has no drawing for is no mark, and never a failure. */
  it("draws the fact without a mark when the mark is not one it has", () => {
    render(<Tooltip />);
    send({ lines: [{ icon: "not-a-glyph", text: "still a fact" }] });
    expect(screen.getByText("still a fact")).toBeInTheDocument();
    expect(document.querySelector(".tooltip-line svg")).toBeNull();
  });

  /** The status colour rides on the line, because the row's mark is coloured. */
  it("carries an Agent's status colour onto the line that says it", () => {
    render(<Tooltip />);
    send({
      lines: [
        { text: "Codex 1", style: "name" },
        { icon: "statusWaiting", text: "Waiting", tone: "waiting" },
      ],
    });
    expect(
      document.querySelectorAll(".tooltip-line")[1]?.getAttribute("data-tone"),
    ).toBe("waiting");
  });

  /**
   * A mark names itself on the element that draws it, which is what lets the
   * stylesheet say what colour an open Issue is. The alternative was a colour
   * composed with the fact and sent over the wire, which would have put the
   * palette in two places and let the row and the box disagree about green.
   */
  it("names each mark on the element that draws it", () => {
    render(<Tooltip />);
    send({
      lines: [
        { icon: "repository", text: "github.com/example/widget" },
        { icon: "issueOpen", text: "#128 Tidy the rail" },
      ],
    });
    expect(
      [...document.querySelectorAll(".tooltip-line-mark")].map((mark) =>
        mark.getAttribute("data-mark"),
      ),
    ).toEqual(["repository", "issueOpen"]);
  });

  /**
   * And the stylesheet colours them, out of tokens that already exist.
   *
   * The assertion is against the file rather than a computed style because
   * jsdom applies no stylesheet of ours; what is worth pinning is the thing a
   * later edit could quietly lose — that every mark a Workspace's tooltip
   * draws names an ink, and that the ink is one `tokens.css` declares.
   */
  it("gives every workspace mark a colour, from a token that exists", () => {
    const css = readFileSync("src/shell/tooltip/tooltipPage.css", "utf8");
    const tokens = readFileSync("src/shell/styles/tokens.css", "utf8");
    for (const mark of [
      "repository",
      "branch",
      "worktree",
      "folder",
      "remote",
      "issueOpen",
      "issueClosed",
      "pullRequest",
      "pullRequestMerged",
      "pullRequestClosed",
      "conversation",
      "checksFailing",
      "checksPending",
      "checksPassing",
    ]) {
      const rule = new RegExp(
        `\\[data-mark="${mark}"\\][^{}]*\\{[^}]*\\}|\\[data-mark="${mark}"\\],`,
        "u",
      );
      expect(css, `${mark} has no colour rule`).toMatch(rule);
    }
    for (const token of [...css.matchAll(/color: var\((--[a-z-]+)\)/gu)].map(
      (match) => match[1],
    )) {
      expect(tokens, `${token ?? ""} is not a token`).toContain(
        `${token ?? ""}:`,
      );
    }
  });

  /**
   * The box is the float: its ground and its elevation are the primitive's,
   * and a float never also has a border. See `tooltipPage.css`.
   */
  it("is the float at the small corner, with no border or shadow of its own", () => {
    render(<Tooltip />);
    send(FACTS);
    const box = document.querySelector(".tooltip-box")!;
    expect(box).toHaveClass("mac-float");
    expect(box).toHaveAttribute("data-shape", "code");
    const css = readFileSync("src/shell/tooltip/tooltipPage.css", "utf8");
    expect(css).not.toMatch(/^\s*box-shadow:/mu);
    const at = css.indexOf("\n.tooltip-box {");
    expect(css.slice(at, css.indexOf("}", at))).not.toMatch(
      /border(?:-color)?:|background:/u,
    );
  });

  /** The row's accessible name is already this sentence; see `TooltipApp`. */
  it("is not in the accessibility tree, because the row already says this", () => {
    render(<Tooltip />);
    send(FACTS);
    expect(document.querySelector(".tooltip-box")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  it("measures the box and gives its size to the placement", () => {
    render(<Tooltip />);
    send(FACTS);
    expect(measured()).toEqual({ width: 220, height: 34 });
    expect(tooltipPlacement()?.anchor).toEqual(ANCHOR);
  });

  /** Placed only once measured: how a sentence wraps only a laid-out box knows. */
  it("is drawn where it cannot be seen until it has a size, then beside the row", () => {
    sizeBoxes(0, 0);
    render(<Tooltip />);
    send(FACTS);
    const box = document.querySelector<HTMLElement>(".tooltip-box")!;
    expect(box).not.toHaveAttribute("data-placed");
    sizeBoxes(220, 34);
    act(() => {
      for (const callback of resized) callback();
    });
    expect(box).toHaveAttribute("data-placed");
    // Beside the row, past the Sidebar's trailing edge, not under it.
    expect(parseFloat(box.style.left)).toBeGreaterThanOrEqual(248);
  });

  /**
   * The half that must not be forgotten: the tooltip going takes its size
   * with it, so the next row's box is not placed from this one's.
   */
  it("takes the box and its size down when the tooltip goes", () => {
    render(<Tooltip />);
    send(FACTS);
    expect(measured()).toEqual({ width: 220, height: 34 });
    send(undefined);
    expect(tooltipPlacement()).toBeUndefined();
    expect(document.querySelector(".tooltip-box")).toBeNull();
    sizeBoxes(0, 0);
    send(FACTS);
    expect(tooltipPlacement()).toBeUndefined();
  });

  it("re-measures when the sentence changes, because a row is a new size", () => {
    render(<Tooltip />);
    send(FACTS);
    sizeBoxes(410, 68);
    send({ lines: [{ text: "a much longer row entirely", style: "name" }] });
    expect(measured()).toEqual({ width: 410, height: 68 });
  });

  /**
   * Three of a row's facts name a page on GitHub — the repository, the Issue,
   * the pull request — and the box is where they are followed: the row's
   * marks have no hover of their own and the folder glyph is inert.
   */
  it("draws a fact that names a GitHub page as the link to it", () => {
    render(<Tooltip />);
    send({
      lines: [
        { text: "widget", style: "name" },
        {
          icon: "repository",
          text: "github.com/example/widget",
          style: "muted",
          href: "https://github.com/example/widget",
        },
      ],
    });
    const link = document.querySelector("a.tooltip-line-link");
    expect(link).toHaveAttribute("href", "https://github.com/example/widget");
    expect(link).toHaveTextContent("github.com/example/widget");
    expect(document.querySelectorAll("a")).toHaveLength(1);
  });

  /**
   * The row's one path line: the folder written with `~`, a copy button that
   * copies its absolute path, and — for a worktree — what it was cut from on
   * the same line, subdued, with a copy button of its own.
   */
  it("draws a worktree's path as one line with a copy button for each path", () => {
    render(<Tooltip />);
    send({
      lines: [
        { text: "api", style: "name", qualifier: "· SSH: build.example.com" },
        {
          text: "~/src/widget-tooltips",
          style: "muted",
          copy: "/Users/me/src/widget-tooltips",
          qualifier: "（ワークツリー元: ~/src/widget）",
          qualifierCopy: "/Users/me/src/widget",
        },
      ],
    });
    const [heading, path] = [...document.querySelectorAll(".tooltip-line")];
    expect(heading?.textContent).toBe("api · SSH: build.example.com");
    expect(heading?.querySelector(".tooltip-line-qualifier")).toHaveTextContent(
      "· SSH: build.example.com",
    );
    expect(path?.textContent).toBe(
      "~/src/widget-tooltips （ワークツリー元: ~/src/widget）",
    );
    const buttons = path?.querySelectorAll("button.tooltip-copy") ?? [];
    expect(buttons).toHaveLength(2);
    // Quiet: no hover of its own.
    for (const button of buttons) {
      expect(button).not.toHaveAttribute("title");
      expect(button).not.toHaveAttribute("data-tooltip");
    }
  });

  /**
   * The copy button is a character of the text, not a column beside it: it
   * follows the path's last character in the same run of words, held to it so
   * a wrap can never leave it alone at the start of a line, and a worktree's
   * second path has its own right after it — inside the bracket.
   */
  it("puts each path's copy button inline, right after the path's last character", () => {
    render(<Tooltip />);
    send({
      lines: [
        {
          text: "~/src/widget-tooltips",
          style: "muted",
          copy: "/Users/me/src/widget-tooltips",
          qualifier: "（ワークツリー元: ~/src/widget）",
          qualifierCopy: "/Users/me/src/widget",
          qualifierCopyAfter: "~/src/widget",
        },
      ],
    });
    const line = document.querySelector(".tooltip-line")!;
    const [own, main] = [...line.querySelectorAll("button.tooltip-copy")];
    // Inside the path's own text, after a text node that ends the path.
    const text = line.querySelector(".tooltip-line-text")!;
    expect(text.textContent).toBe("~/src/widget-tooltips");
    expect(text.contains(own!)).toBe(true);
    expect(own!.previousSibling?.nodeType).toBe(Node.TEXT_NODE);
    expect(own!.previousSibling?.textContent).toBe("s");
    expect(own!.nextSibling).toBeNull();
    expect(own!.parentElement).toHaveClass("tooltip-copy-join");
    expect(own!.parentElement!.previousSibling?.textContent).toBe(
      "~/src/widget-tooltip",
    );
    // The second path's button is in the qualifier, after "~/src/widget" and
    // before the bracket that closes it, which is held with it.
    const qualifier = line.querySelector(".tooltip-line-qualifier")!;
    expect(qualifier.contains(main!)).toBe(true);
    expect(main!.previousSibling?.textContent).toBe("t");
    expect(main!.nextSibling?.textContent).toBe("）");
    expect(main!.parentElement).toHaveClass("tooltip-copy-join");
    expect(main!.parentElement!.previousSibling?.textContent).toBe(
      "（ワークツリー元: ~/src/widge",
    );
    // One run of words after the mark: no flex column of its own.
    expect(own!.closest(".tooltip-line-body")).toBe(
      main!.closest(".tooltip-line-body"),
    );
  });

  it("puts the button after the whole qualifier when it does not say where the path is", () => {
    render(<Tooltip />);
    send({
      lines: [
        {
          text: "~/a",
          copy: "/Users/me/a",
          qualifier: "（ワークツリー元: ~/b）",
          qualifierCopy: "/Users/me/b",
        },
      ],
    });
    const main = document.querySelectorAll("button.tooltip-copy")[1]!;
    expect(main.previousSibling?.textContent).toBe("）");
    expect(main.nextSibling).toBeNull();
  });

  /**
   * What makes it inline is the stylesheet: an inline box of the small icon,
   * aligned on the text, held to the last character by `nowrap`, and nothing
   * that would make it a flex column. And the qualifier wraps — held on one
   * line, a long path in it ran out of the box, which was a scrollbar.
   */
  it("styles the copy button as an inline character of the text", () => {
    const css = readFileSync("src/shell/tooltip/tooltipPage.css", "utf8");
    const rule = (selector: string) => {
      const at = css.indexOf(`\n${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return css.slice(at, css.indexOf("}", at));
    };
    const copy = rule(".tooltip-copy");
    expect(copy).toMatch(/display: inline(-flex)?;/u);
    expect(copy).toMatch(/width: var\(--icon-size-small\);/u);
    expect(copy).toMatch(/height: var\(--icon-size-small\);/u);
    expect(copy).toMatch(/vertical-align: /u);
    expect(copy).not.toMatch(/align-self|flex:/u);
    expect(rule(".tooltip-copy-join")).toMatch(/white-space: nowrap;/u);
    expect(rule(".tooltip-line-qualifier")).not.toMatch(/nowrap/u);
    expect(rule(".tooltip-copy .sidebar-glyph")).toMatch(/width: 100%;/u);
  });

  /**
   * The document never scrolls, and a box too tall for the window is capped
   * and cut at its edge under a fade, rather than running past it.
   */
  it("never gives the document a scrollbar", () => {
    const document_ = readFileSync("src/shell/window/document.css", "utf8");
    expect(document_).toMatch(/html,\nbody,\n#root \{[^}]*overflow: hidden;/u);
    const css = readFileSync("src/shell/tooltip/tooltipPage.css", "utf8");
    const box = css.slice(css.indexOf("\n.tooltip-box {"));
    const rule = box.slice(0, box.indexOf("}"));
    expect(rule).toMatch(/display: block;/u);
    expect(rule).toMatch(/overflow: hidden;/u);
    expect(css).toMatch(/\.tooltip-box\[data-capped\] \{\n\s*mask-image:/u);
  });

  it("marks a box whose content is taller than its room as cut short", () => {
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get: () => 900,
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get: () => 200,
    });
    try {
      render(<Tooltip windowSize={{ width: 308, height: 208 }} />);
      send(FACTS);
      expect(document.querySelector(".tooltip-box")).toHaveAttribute(
        "data-capped",
      );
    } finally {
      delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    }
  });

  it("does not mark a box that fits", () => {
    render(<Tooltip />);
    send(FACTS);
    expect(document.querySelector(".tooltip-box")).not.toHaveAttribute(
      "data-capped",
    );
  });

  /** The room is the window less `tooltipRect`'s margin on each side. */
  it("wraps and caps the box to the room the window leaves", () => {
    render(<Tooltip windowSize={{ width: 308, height: 208 }} />);
    send(FACTS);
    const box = document.querySelector<HTMLElement>(".tooltip-box")!;
    expect(box.style.maxHeight).toBe("200px");
    expect(box.style.maxWidth).toBe("min(var(--tooltip-max-width), 300px)");
  });

  /**
   * Rounded up, never to the nearest: a box placed from a size smaller than
   * itself would run past the window's margin by the fraction.
   */
  it("rounds the size up to whole pixels, whatever the screen's ratio", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    sizeBoxes(100.42, 57.1);
    render(<Tooltip />);
    send(FACTS);
    expect(measured()).toEqual({ width: 101, height: 58 });
  });

  it("rounds the size up to whole pixels at a ratio of one, and a whole size stays", () => {
    vi.stubGlobal("devicePixelRatio", 1);
    sizeBoxes(100.42, 57.1);
    render(<Tooltip />);
    send(FACTS);
    expect(measured()).toEqual({ width: 101, height: 58 });
    sizeBoxes(220.0000001, 34);
    act(() => {
      for (const callback of resized) callback();
    });
    expect(measured()).toEqual({ width: 220, height: 34 });
  });

  /**
   * The size follows the box, whatever changed it: the copy button turning
   * into its check, and the box resizing under the page (fonts landing, a
   * wrap moving). The size held is always the box as it is now.
   */
  it("re-measures after a state change in the box and after it resizes", async () => {
    render(<Tooltip />);
    send({ lines: [{ text: "~/src/widget", copy: "/Users/me/src/widget" }] });
    expect(measured()).toEqual({ width: 220, height: 34 });
    sizeBoxes(232, 34);
    await act(async () => {
      document
        .querySelector("button.tooltip-copy")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    // The check is drawn, and the mutation it is re-measured on lands.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.querySelector("button.tooltip-copy")).toHaveAttribute(
      "data-copied",
      "true",
    );
    expect(measured()).toEqual({ width: 232, height: 34 });
    sizeBoxes(232, 51);
    act(() => {
      for (const callback of resized) callback();
    });
    expect(measured()).toEqual({ width: 232, height: 51 });
  });

  /** A click copies the absolute path, and the mark is a check for a second. */
  it("copies the absolute path and shows a check for a moment", async () => {
    vi.useFakeTimers();
    try {
      render(<Tooltip />);
      send({
        lines: [
          {
            text: "~/src/widget-tooltips",
            copy: "/Users/me/src/widget-tooltips",
            qualifier: "（ワークツリー元: ~/src/widget）",
            qualifierCopy: "/Users/me/src/widget",
          },
        ],
      });
      const [own, main] = [...document.querySelectorAll("button.tooltip-copy")];
      const glyph = (button: Element | undefined) =>
        button?.querySelector("svg")?.getAttribute("data-glyph");
      expect(glyph(own)).toBe("copy");
      await act(async () => {
        own!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
      expect(copied).toEqual(["/Users/me/src/widget-tooltips"]);
      expect(own).toHaveAttribute("data-copied", "true");
      expect(glyph(own)).toBe("statusIdle");
      expect(glyph(main)).toBe("copy");
      act(() => {
        vi.advanceTimersByTime(COPIED_MS);
      });
      expect(own).not.toHaveAttribute("data-copied");
      expect(glyph(own)).toBe("copy");
      await act(async () => {
        main!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
      expect(copied).toEqual([
        "/Users/me/src/widget-tooltips",
        "/Users/me/src/widget",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  /** A copy that failed is raised, and never confirmed. */
  it("raises a copy that failed and shows no check", async () => {
    copying = Promise.reject(new Error("no clipboard"));
    render(<Tooltip />);
    send({ lines: [{ text: "~/src/widget", copy: "/Users/me/src/widget" }] });
    const button = document.querySelector("button.tooltip-copy")!;
    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(raised).toHaveLength(1);
    expect(button).not.toHaveAttribute("data-copied");
  });

  /** Everything else is words. A fact that is not a place is not a link. */
  it("draws a fact that names no page as plain words", () => {
    render(<Tooltip />);
    send(FACTS);
    expect(document.querySelector("a")).toBeNull();
  });

  /**
   * Only a GitHub page over https is a link, whatever a line arrives
   * carrying: the three places a row's facts name are all on github.com.
   */
  it.each([
    "http://github.com/example/widget",
    "https://example.com/i/128",
    "https://github.com.example.com/x",
    "https://user@github.com/x",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "not a url",
  ])("draws %s as words and never opens it", (href) => {
    render(<Tooltip />);
    send({ lines: [{ text: "#128 Fix it", href }] });
    expect(document.querySelector("a")).toBeNull();
    act(() => {
      document
        .querySelector(".tooltip-line-text")!
        .dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        );
    });
    expect(opened).toEqual([]);
  });

  /**
   * The click goes out through main — not through the navigation backstop,
   * which catches what a page did not mean to do and would swallow a refusal
   * nobody is awaiting. And this document never navigates: replacing it would
   * put a website in a tooltip.
   */
  it("sends a clicked link to the browser instead of navigating to it", () => {
    render(<Tooltip />);
    send({
      lines: [
        {
          text: "#128 Fix it",
          href: "https://github.com/example/widget/issues/128",
        },
      ],
    });
    const link = document.querySelector("a.tooltip-line-link");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => {
      link!.dispatchEvent(click);
    });
    expect(opened).toEqual(["https://github.com/example/widget/issues/128"]);
    expect(click.defaultPrevented).toBe(true);
  });

  /** A click that quietly did nothing is the failure the catch prevents. */
  it("raises a link that could not be opened rather than dropping it", async () => {
    opening = Promise.reject(new Error("no browser"));
    render(<Tooltip />);
    send({
      lines: [
        {
          text: "#7 Rework",
          href: "https://github.com/example/widget/pull/7",
        },
      ],
    });
    await act(async () => {
      document
        .querySelector("a.tooltip-line-link")!
        .dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        );
      await Promise.resolve();
    });
    expect(raised).toHaveLength(1);
  });

  /**
   * The row's leave is only a release: the pointer may be on its way to the
   * box, which holds links. Arriving on the box holds the tooltip past the
   * grace; leaving the box takes it down.
   */
  it("holds the tooltip while the pointer is in the box, and drops it when it leaves", () => {
    vi.useFakeTimers();
    try {
      render(<Tooltip />);
      send(FACTS);
      const box = document.querySelector(".tooltip-box")!;
      act(() => releaseTooltip());
      act(() => {
        box.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      });
      act(() => vi.advanceTimersByTime(RELEASE_GRACE_MS * 2));
      expect(tooltipRequest()).toBeDefined();
      expect(document.querySelector(".tooltip-box")).not.toBeNull();
      act(() => {
        box.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
      });
      expect(tooltipRequest()).toBeUndefined();
      expect(document.querySelector(".tooltip-box")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes after the grace when the pointer left the row for somewhere else", () => {
    vi.useFakeTimers();
    try {
      render(<Tooltip />);
      send(FACTS);
      act(() => releaseTooltip());
      act(() => vi.advanceTimersByTime(RELEASE_GRACE_MS - 1));
      expect(document.querySelector(".tooltip-box")).not.toBeNull();
      act(() => vi.advanceTimersByTime(1));
      expect(document.querySelector(".tooltip-box")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the tooltip when another row's facts arrive within the grace", () => {
    vi.useFakeTimers();
    try {
      render(<Tooltip />);
      send(FACTS);
      act(() => releaseTooltip());
      send({ lines: [{ text: "another row", style: "name" }] });
      act(() => vi.advanceTimersByTime(RELEASE_GRACE_MS * 2));
      expect(document.querySelector(".tooltip-line-text")?.textContent).toBe(
        "another row",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("changes the placement once per size, not once per render", () => {
    render(<Tooltip />);
    send(FACTS);
    let changes = 0;
    const stop = watchTooltip(() => {
      changes += 1;
    });
    send(FACTS);
    stop();
    // The request changed; the size it came out did not.
    expect(changes).toBe(1);
  });
});
