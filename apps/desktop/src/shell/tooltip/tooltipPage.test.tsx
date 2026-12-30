// @vitest-environment jsdom

import { nextMoment } from "../../model/waiting.testKit";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COPIED_SHOWN_MS } from "../../model/noticeWords";
import { TooltipApp } from "./TooltipApp";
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
import type { TooltipLine } from "./lines";
import type { Size } from "../../model/geometry";
import { shellBridgeOf } from "../bridge.testKit.js";
import { fakeResizeObserver } from "../resizing.testKit.js";
import { bodyFor, readSheet } from "../../../test/sheet.js";

interface Facts {
  readonly lines: readonly TooltipLine[];
}

const FACTS: Facts = {
  lines: [
    { text: "widget", style: "name" },
    { text: "/projects/widget", style: "muted" },
    { icon: "branch", text: "main", style: "muted" },
  ],
};

const ANCHOR = { x: 8, y: 120, width: 232, height: 28 };

const WINDOW: Size = { width: 1440, height: 900 };

let opened: string[] = [];
let copied: string[] = [];
let copying: Promise<void> = Promise.resolve();
let opening: Promise<void> = Promise.resolve();
let raised: unknown[] = [];

let observer: ReturnType<typeof fakeResizeObserver>;

const CSS = readSheet("src/shell/tooltip/tooltipPage.css");

/** jsdom lays nothing out, so the element says how big it came out. */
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

function drawnBox(): HTMLElement {
  return document.querySelector<HTMLElement>(".tooltip-box")!;
}

function measured(): Size | undefined {
  return tooltipPlacement()?.size;
}

beforeEach(() => {
  opened = [];
  raised = [];
  opening = Promise.resolve();
  copied = [];
  copying = Promise.resolve();
  sizeBoxes(220, 34);
  observer = fakeResizeObserver();
  window.devhub = shellBridgeOf({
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
  });
});

afterEach(() => {
  cleanup();
  resetTooltipForTests();
  observer.restore();
  vi.unstubAllGlobals();
  delete window.devhub;
});

function send(tooltip: Facts | undefined) {
  act(() => {
    if (tooltip === undefined) hideTooltip();
    else showTooltip({ lines: tooltip.lines, anchor: ANCHOR });
  });
}

function Tooltip({ windowSize = WINDOW }: { windowSize?: Size }) {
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
    const box = drawnBox();
    expect(box).not.toBeNull();
    expect(
      [...box!.querySelectorAll(".tooltip-line-text")].map(
        (line) => line.textContent,
      ),
    ).toEqual(["widget", "/projects/widget", "main"]);
  });

  it("draws each fact behind the mark the row would have drawn", () => {
    render(<Tooltip />);
    send(FACTS);
    const marks = [...document.querySelectorAll(".tooltip-line")].map(
      (line) => line.querySelector("svg")?.getAttribute("data-glyph") ?? null,
    );
    expect(marks).toEqual([null, null, "branch"]);
  });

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
      (ahead!.querySelector(".mac-progress-bar") as HTMLElement).style.width,
    ).toBe("86.4%");
    expect(ahead!.querySelector(".tooltip-meter-reset")).toHaveTextContent(
      /^リセットまであと 2 時間 10 分 · /u,
    );
    expect(past).toHaveAttribute("data-stale", "true");
    expect(past).toHaveAttribute("data-level", "calm");
    expect(past!.querySelector(".tooltip-meter-reset")).toHaveTextContent(
      /以降の報告なし$/u,
    );
    expect(unknown).toHaveTextContent("weekly不明");
    expect(unknown).toHaveTextContent("リセット時刻の報告なし");
    expect(unknown).toHaveAttribute("data-level", "calm");
  });

  it("draws an Agent's status with the row's own mark", () => {
    render(<Tooltip />);
    send({
      lines: [
        { text: "Codex 1", style: "name" },
        { status: "asking", text: "Waiting" },
      ],
    });
    expect(
      document
        .querySelectorAll(".tooltip-line")[1]
        ?.querySelector(".mac-status[data-status=asking] [data-shape=disc]"),
    ).not.toBeNull();
  });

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

  /** Read from the file, because jsdom applies no stylesheet of ours. */
  it("gives every workspace mark a colour, from a token that exists", () => {
    const css = ["tooltip/tooltipPage.css", "styles/stateInks.css"]
      .map((sheet) => readSheet(`src/shell/${sheet}`))
      .join("\n");
    const tokens = readSheet("src/shell/styles/tokens.css");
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
    for (const token of [
      ...css.matchAll(/(?:color|--state-ink): var\((--[a-z-]+)\)/gu),
    ].map((match) => match[1])) {
      expect(tokens, `${token ?? ""} is not a token`).toContain(
        `${token ?? ""}:`,
      );
    }
  });

  it("is the float at the small corner, with no border or shadow of its own", () => {
    render(<Tooltip />);
    send(FACTS);
    const box = drawnBox();
    expect(box).toHaveClass("mac-float");
    expect(box).toHaveAttribute("data-shape", "code");
    expect(CSS).not.toMatch(/^\s*box-shadow:/mu);
    expect(bodyFor(CSS, ".tooltip-box")).not.toMatch(
      /border(?:-color)?:|background:/u,
    );
  });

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

  it("is drawn where it cannot be seen until it has a size, then beside the row", () => {
    sizeBoxes(0, 0);
    render(<Tooltip />);
    send(FACTS);
    const box = drawnBox();
    expect(box).not.toHaveAttribute("data-placed");
    sizeBoxes(220, 34);
    act(() => {
      observer.resized(drawnBox());
    });
    expect(box).toHaveAttribute("data-placed");
    expect(parseFloat(box.style.left)).toBeGreaterThanOrEqual(248);
  });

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
    for (const button of buttons) {
      expect(button).not.toHaveAttribute("title");
      expect(button).not.toHaveAttribute("data-tooltip");
    }
  });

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
    const qualifier = line.querySelector(".tooltip-line-qualifier")!;
    expect(qualifier.contains(main!)).toBe(true);
    expect(main!.previousSibling?.textContent).toBe("t");
    expect(main!.nextSibling?.textContent).toBe("）");
    expect(main!.parentElement).toHaveClass("tooltip-copy-join");
    expect(main!.parentElement!.previousSibling?.textContent).toBe(
      "（ワークツリー元: ~/src/widge",
    );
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

  it("styles the copy button as an inline character of the text", () => {
    const copy = bodyFor(CSS, ".tooltip-copy");
    // The small icon button's box is 20 round a glyph of 12.
    expect(copy).toMatch(/margin: calc\(-1 \* var\(--space-1\)\) 0;/u);
    expect(copy).toMatch(/vertical-align: /u);
    expect(copy).not.toMatch(/align-self|flex:|display:/u);
    expect(bodyFor(CSS, ".tooltip-copy-join")).toMatch(/white-space: nowrap;/u);
    expect(bodyFor(CSS, ".tooltip-line-qualifier")).not.toMatch(/nowrap/u);
  });

  it("never gives the document a scrollbar", () => {
    const document_ = readSheet("src/shell/window/document.css");
    expect(document_).toMatch(/html,\nbody,\n#root \{[^}]*overflow: hidden;/u);
    const rule = bodyFor(CSS, ".tooltip-box");
    expect(rule).toMatch(/display: block;/u);
    expect(rule).toMatch(/overflow: hidden;/u);
    expect(bodyFor(CSS, ".tooltip-box[data-capped]")).toContain("mask-image:");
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

  it("wraps and caps the box to the room the window leaves", () => {
    render(<Tooltip windowSize={{ width: 308, height: 208 }} />);
    send(FACTS);
    const box = drawnBox();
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
      observer.resized(drawnBox());
    });
    expect(measured()).toEqual({ width: 220, height: 34 });
  });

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
      await nextMoment();
    });
    expect(document.querySelector("button.tooltip-copy")).toHaveAttribute(
      "data-copied",
      "true",
    );
    expect(measured()).toEqual({ width: 232, height: 34 });
    sizeBoxes(232, 51);
    act(() => {
      observer.resized(drawnBox());
    });
    expect(measured()).toEqual({ width: 232, height: 51 });
  });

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
      expect(glyph(own)).toBe("copied");
      expect(glyph(main)).toBe("copy");
      act(() => {
        vi.advanceTimersByTime(COPIED_SHOWN_MS);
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

  it("draws a fact that names no page as plain words", () => {
    render(<Tooltip />);
    send(FACTS);
    expect(document.querySelector("a")).toBeNull();
  });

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
   * Through main, not through the navigation backstop, which catches what a
   * page did not mean to do and would swallow a refusal nobody is awaiting.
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

  it("holds the tooltip while the pointer is in the box, and drops it when it leaves", () => {
    vi.useFakeTimers();
    try {
      render(<Tooltip />);
      send(FACTS);
      const box = drawnBox();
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
