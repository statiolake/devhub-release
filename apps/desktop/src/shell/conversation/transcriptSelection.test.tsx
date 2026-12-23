// @vitest-environment jsdom

/**
 * A GUI Agent's transcript is text to read and quote: the page's selection
 * guard lets a selection start anywhere in it — an answer, a code block, a
 * subagent's pane — and nowhere in the chrome around it.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { isSelectable } from "../selection";
import { draw, entry, installResizeObserver } from "./surface.testKit";
import {
  assistant,
  entryEvent,
  tool,
  foldedTranscript,
} from "./transcripts.fixture";

beforeAll(installResizeObserver);
afterEach(cleanup);

const SESSION = foldedTranscript([
  entryEvent(assistant("a1", "Some prose.\n\n```ts\nconst answer = 42;\n```")),
  entryEvent(
    tool("task", "Task: look", {
      name: "タスク",
      status: "running",
      spawns: {
        label: "Look",
        prompt: "look around",
        model: undefined,
        state: "running",
        takesMessages: false,
      },
    }),
  ),
  entryEvent(assistant("inner", "found it", { parent: "task" })),
]);

describe("selecting text in a GUI Agent", () => {
  it("starts in an answer's prose and in its code", () => {
    draw(SESSION);
    const prose = entry("a1").querySelector("p")!.firstChild!;
    const code = entry("a1").querySelector("pre code")!;
    expect(isSelectable(prose)).toBe(true);
    expect(isSelectable(code)).toBe(true);
  });

  it("starts in a subagent's work, whether inline or filling the pane", () => {
    draw(SESSION);
    expect(isSelectable(entry("inner"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Look を最大化" }));
    expect(isSelectable(entry("inner"))).toBe(true);
  });

  it("does not start in the chrome around it", () => {
    draw(SESSION);
    expect(
      isSelectable(document.querySelector(".conversation-composer-toolbar")),
    ).toBe(false);
  });
});
