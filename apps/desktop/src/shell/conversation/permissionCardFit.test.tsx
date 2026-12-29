// @vitest-environment jsdom

/**
 * A permission card whose call acts on something long — a 300-line script, a
 * line of 5,000 characters, a 2,000-character token with nowhere to break —
 * keeps its answers in the card and on screen.
 *
 * Before, the command block grew to the whole command's height, so the
 * answers were thousands of pixels below it, and Claude's "Always allow
 * Bash(<the whole command>)" was a button as wide as its text (`flex: none`)
 * that ran out past the card's leading edge, where the transcript clips.
 *
 * jsdom lays nothing out, so what is pinned here is the contract the layout
 * follows: the command is in a band of its own that the stylesheet caps and
 * scrolls and that takes the keyboard; the answers are after it in the card,
 * not in it; a long label is shortened in the middle and whole in its
 * tooltip; and a button may shrink to the card's width and wrap its words.
 * The boxes themselves were measured in Electron (docs/agent-gui.md, "A
 * permission").
 */

import {
  aRequestChoice,
  aPendingRequest,
} from "../../model/conversation.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { requestId, type RequestChoice } from "../../model/conversation";
import { shownLabel } from "./RequestCard";
import { aMomentLater, draw } from "./surface.testKit";
import { opened, foldedTranscript } from "./transcripts.fixture";
import { readSheet } from "../../../test/sheet";

afterEach(cleanup);

const BASE64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const LONG_COMMANDS = {
  "a 300-line command": Array.from(
    { length: 300 },
    (_, line) => `echo "step ${line + 1}" && touch /tmp/stamp-${line}`,
  ).join("\n"),
  "a 5,000-character line":
    `curl -sS https://api.example.com/v1/deploy -d '${"key=value ".repeat(
      600,
    )}'`.slice(0, 5000),
  "an unbroken 2,000-character token": `echo ${Array.from(
    { length: 1995 },
    (_, at) => BASE64[(at * 7 + 3) % BASE64.length],
  ).join("")}`,
} as const;

function choices(command: string): readonly RequestChoice[] {
  return [
    aRequestChoice({ id: "allow-once", label: "Allow once", tone: "allow" }),
    aRequestChoice({
      id: "always",
      label: `Always allow Bash(${command})`,
      tone: "neutral",
    }),
    { id: "deny", label: "Deny", tone: "deny", takesText: true },
  ];
}

function asking(command: string) {
  return foldedTranscript([
    opened(
      aPendingRequest({
        id: requestId("p1"),
        subject: {
          kind: "command",
          command,
          cwd: undefined,
          heading: "Run the generated script",
          reason: undefined,
        },
        choices: choices(command),
      }),
    ),
  ]);
}

function card(): HTMLElement {
  return screen.getByRole("group", {
    name: "エージェントが回答を待っている",
  });
}

function band(): HTMLElement {
  return screen.getByRole("region", { name: "Run the generated script" });
}

function buttons(): HTMLButtonElement[] {
  return [
    ...card().querySelectorAll<HTMLButtonElement>(
      ".conversation-request-choice",
    ),
  ];
}

/** Every rule's body for exactly `selector` in the sheet, in order, comments dropped. */
function rule(
  selector: string,
  sheet = "src/shell/conversation/conversation.css",
): string {
  const css = readSheet(
    // jsdom gives `import.meta.url` no file scheme; vitest runs from apps/desktop.
    resolve(process.cwd(), sheet),
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  const bodies = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) =>
      selectors!
        .split(",")
        .map((each) => each.replace(/\s+/g, " ").trim())
        .includes(selector),
    )
    .map(([, , body]) => body!.replace(/\s+/g, " "));
  if (bodies.length === 0) throw new Error(`no rule for ${selector}`);
  return bodies.join(" ");
}

describe.each(Object.entries(LONG_COMMANDS))("%s", (_, command) => {
  it("is whole in a band of its own, and the answers come after it", () => {
    draw(asking(command));
    const scroll = band();
    expect(scroll).toHaveClass("conversation-request-scroll");
    expect(
      scroll.querySelector(".conversation-request-command")?.textContent,
    ).toBe(command);
    // The band takes the keyboard, so the arrow and page keys scroll it.
    expect(scroll.tabIndex).toBe(0);
    const row = card().querySelector(
      ".mac-answers.conversation-request-choices",
    );
    expect(row).not.toBeNull();
    expect(scroll.contains(row)).toBe(false);
    expect(row!.parentElement).toBe(card());
    expect(
      scroll.compareDocumentPosition(row!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows the always-allow rule's start and end, and the whole rule as its tooltip", () => {
    draw(asking(command));
    const always = buttons()[0]!;
    const label = always.querySelector(".conversation-request-label")!;
    const full = `Always allow Bash(${command})`;
    expect(label).toHaveAttribute("title", full);
    const shown = label.textContent!;
    expect(shown.length).toBeLessThanOrEqual(80);
    expect(shown).not.toContain("\n");
    expect(shown.startsWith("Always allow Bash(")).toBe(true);
    expect(shown.endsWith(`${command.slice(-8)})`)).toBe(true);
    expect(shown).toContain(" … ");
  });

  it("answers from the band by number and by Return", async () => {
    const { actions } = draw(asking(command));
    aMomentLater();
    band().focus();
    fireEvent.keyDown(band(), { key: "2" });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("p1", {
        kind: "choice",
        choiceId: "always",
        text: undefined,
      }),
    );
    fireEvent.keyDown(band(), { key: "Enter" });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("p1", {
        kind: "choice",
        choiceId: "allow-once",
        text: undefined,
      }),
    );
    fireEvent.keyDown(band(), { key: "3" });
    expect(await screen.findByRole("textbox", { name: "Deny" })).toBe(
      document.activeElement,
    );
  });
});

describe("a short command", () => {
  it("shows every label as it is, with no tooltip", () => {
    draw(asking("npm test"));
    expect(
      buttons().map(
        (button) =>
          button.querySelector(".conversation-request-label")!.textContent,
      ),
    ).toEqual(["Always allow Bash(npm test)", "Deny…", "Allow once"]);
    for (const button of buttons())
      expect(
        button.querySelector(".conversation-request-label"),
      ).not.toHaveAttribute("title");
  });
});

describe("shownLabel", () => {
  it("leaves a label that fits alone", () => {
    expect(shownLabel("Always allow Bash(npm test:*)")).toBeUndefined();
  });

  it("puts a label's lines on one", () => {
    expect(shownLabel("Always allow Bash(a\n  b)")).toBe(
      "Always allow Bash(a b)",
    );
  });

  it("keeps the start and the end of a long one, never splitting a character", () => {
    const label = `Always allow Bash(echo ${"日本語😀".repeat(100)}:*)`;
    const shown = shownLabel(label)!;
    expect(shown.startsWith("Always allow Bash(echo 日本語😀")).toBe(true);
    expect(shown.endsWith("日本語😀:*)")).toBe(true);
    expect([...shown].length).toBeLessThanOrEqual(80);
    expect(shown).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
  });
});

describe("the stylesheet", () => {
  it("caps the band at 40% of the view, less in a short window, and scrolls it both ways", () => {
    const band = rule(".conversation-request-scroll");
    expect(band.replaceAll(/\s+/gu, " ")).toContain(
      "max-height: max( 3lh, min( var(--window-share) * var(--window-height), var(--window-height) - 320px ) )",
    );
    expect(band).toContain("overflow: auto");
  });

  it("wraps what the band holds, a token with no break included", () => {
    const block = rule(".conversation-request-command");
    expect(block).toContain("white-space: pre-wrap");
    expect(block).toContain("overflow-wrap: anywhere");
  });

  it("lets an answer shrink to the card and wrap its words, never pushing out of it", () => {
    const button = rule(".conversation-request-choice");
    expect(button).toContain("flex: 0 1 auto");
    expect(button).toContain("min-width: 0");
    expect(button).toContain("max-width: 100%");
    expect(rule(".conversation-request-label")).toContain(
      "overflow-wrap: anywhere",
    );
    // The send key goes under it before a word of it is broken.
    const sent =
      ".conversation-request-choices[data-column] > .conversation-request-choice:not([data-digit])";
    expect(rule(sent)).toContain("flex-wrap: wrap");
    expect(rule(`${sent} > .conversation-request-label`)).toContain(
      "overflow-wrap: break-word",
    );
    expect(rule(".conversation-request-choices")).toContain("flex-wrap: wrap");
  });

  it("keeps a label in the middle of its button, its key drawn or not", () => {
    const css = "src/shell/styles/buttons.css";
    const before = rule(".mac-button[data-key]::before", css);
    for (const side of [before, rule(".mac-button[data-key]::after", css)])
      expect(side).toContain('content: attr(data-key) / ""');
    expect(before).toContain("visibility: hidden");
    // Stacked, a label starts at the edge: no room before it.
    expect(
      rule(
        ".conversation-request-choices[data-column] > .conversation-request-choice::before",
      ),
    ).toContain("content: none");
  });

  it("leaves the answers' look to the one button, and sets them a button's gap apart", () => {
    const button = rule(".conversation-request-choice");
    for (const property of ["padding", "background", "border", "box-shadow"])
      expect(button, property).not.toMatch(
        new RegExp(`(?:^|\\s)${property}:`, "u"),
      );
    // The row is the one row of answers (`Answers.tsx`), which sets both.
    const row = rule(".mac-answers", "src/shell/styles/macos.css");
    expect(row).toContain("gap: var(--space-2)");
    expect(row).toContain("justify-content: flex-end");
    expect(rule(".conversation-request-choices")).not.toMatch(
      /(?:^|\s)(?:gap|justify-content):/u,
    );
  });
});
