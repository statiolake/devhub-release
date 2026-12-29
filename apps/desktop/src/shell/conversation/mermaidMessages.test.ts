// @vitest-environment jsdom
/**
 * The diagrams frame and the window that holds it hear only each other
 * (`mermaid.ts`, `mermaidAsk.ts`): a message from another window is not
 * the frame's, and the right window speaking from the wrong origin (it was
 * navigated elsewhere) is a fault, in both directions.
 */

import { describe, expect, it, vi } from "vitest";
import { DIAGRAMS_ORIGIN, SHELL_ORIGIN } from "../../model/origins";
import type { DiagramTheme } from "./diagramTheme";
import { frameDrawer, fromTheFrame } from "./mermaid";
import { askOf } from "./mermaidAsk";

const frame = {} as Window;
const parent = {} as Window;
const other = {} as Window;

describe("what the window hears from the diagrams frame", () => {
  it("takes the frame's answer from its origin", () => {
    const data = { id: 1, result: { ok: true, svg: "<svg/>" } };
    expect(
      fromTheFrame({ source: frame, origin: DIAGRAMS_ORIGIN, data }, frame),
    ).toBe(data);
    expect(
      fromTheFrame(
        { source: frame, origin: DIAGRAMS_ORIGIN, data: { ready: true } },
        frame,
      ),
    ).toEqual({ ready: true });
  });

  it("is deaf to another window, even at the frame's origin, and before the frame is there", () => {
    expect(
      fromTheFrame(
        { source: other, origin: DIAGRAMS_ORIGIN, data: { ready: true } },
        frame,
      ),
    ).toBeUndefined();
    expect(
      fromTheFrame(
        { source: null, origin: SHELL_ORIGIN, data: { ready: true } },
        frame,
      ),
    ).toBeUndefined();
    expect(
      fromTheFrame(
        { source: frame, origin: DIAGRAMS_ORIGIN, data: { ready: true } },
        null,
      ),
    ).toBeUndefined();
  });

  it("is a fault when the frame speaks from another origin", () => {
    for (const origin of ["https://example.com", SHELL_ORIGIN, "null"])
      expect(() =>
        fromTheFrame({ source: frame, origin, data: { ready: true } }, frame),
      ).toThrow(`the diagrams frame spoke from ${origin}`);
  });
});

describe("what the diagrams frame hears", () => {
  const ask = { id: 1, source: "graph TD; a-->b", theme: "light" };

  it("answers the window that holds it, from DevHub's origin", () => {
    expect(
      askOf({ source: parent, origin: SHELL_ORIGIN, data: ask }, parent),
    ).toBe(ask);
  });

  it("is a fault for another window, or the holding window from another origin", () => {
    expect(() =>
      askOf({ source: other, origin: SHELL_ORIGIN, data: ask }, parent),
    ).toThrow(`the diagrams frame was asked from ${SHELL_ORIGIN}`);
    expect(() =>
      askOf(
        { source: parent, origin: "https://example.com", data: ask },
        parent,
      ),
    ).toThrow("the diagrams frame was asked from https://example.com");
  });
});

describe("the diagrams frame", () => {
  it("that never loads fails a drawing in time, to be tried again", async () => {
    vi.useFakeTimers();
    try {
      const drawn = frameDrawer()("graph TD; a-->b", {} as DiagramTheme);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await drawn).toMatchObject({ ok: false, unloaded: true });
    } finally {
      vi.useRealTimers();
    }
  });
});
