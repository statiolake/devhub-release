// @vitest-environment jsdom

/**
 * Once the person has paused on the chord prefix, a row wears the digit that selects it in
 * place of its folder: Scratch 0, the workspaces below it 1 to 9, and the rows
 * after the ninth keep their mark. Disarming puts every mark back.
 */

import { nextMoment } from "../../../model/waiting.testKit";
import { bareSnapshot } from "../../snapshot.fixture";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChordKeysWire } from "../../../ipc/window";
import { modelCommitted } from "../../model/model.fixture";
import { workspaceRow, scratchWorkspace } from "../../../ipc/appShell.testKit";
import { sidebarBridge, sidebarValue, SidebarOf } from "./mount.testKit.js";
import { rootedAt } from "../../../ipc/appShell.testKit.js";

// The document's Model hears the prefix once, for every test of the file.
let pushKeys: ((keys: ChordKeysWire | undefined) => void) | undefined;

window.devhub = sidebarBridge({
  onChordKeys: (listener: (keys: ChordKeysWire | undefined) => void) => {
    pushKeys = listener;
    return () => undefined;
  },
});

const PREFIX: ChordKeysWire = {
  keys: "⌘Q",
  digits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
};

afterEach(async () => {
  cleanup();
  // Disarmed for the next test: the Model outlives the render.
  act(() => pushKeys?.(undefined));
  await modelCommitted();
});

function workspace(n: number) {
  const name = `ws${String(n).padStart(2, "0")}`;
  return workspaceRow(`w-${name}`, name, {
    ...rootedAt(`/home/example/${name}`, `~/${name}`),
  });
}

function mount(count: number) {
  const snapshot = bareSnapshot({
    workspaces: [
      scratchWorkspace({}),
      ...Array.from({ length: count }, (_u, i) => workspace(i + 1)),
    ],
  });
  const context = sidebarValue();
  return render(<SidebarOf value={context} snapshot={snapshot} />);
}

/** The digits are said after a pause on the prefix: none long here, without the tokens. */
const paused = () => act(() => nextMoment());

/** Each top-level row's mark: its digit, or "glyph" for a drawn one. */
function marks(container: HTMLElement): string[] {
  return [
    ...container.querySelectorAll<HTMLElement>(
      "[role=treeitem][aria-level='1']:not([data-orchestrator]) .row-head > .row-glyph",
    ),
  ].map(
    (slot) =>
      slot.querySelector<HTMLElement>("[data-chord-digit]")?.textContent ??
      (slot.querySelector("svg") ? "glyph" : "none"),
  );
}

describe("the digits the armed prefix puts on the rows", () => {
  it("shows no digits until the prefix is armed", () => {
    const { container } = mount(3);
    expect(marks(container)).toEqual(["glyph", "glyph", "glyph", "glyph"]);
  });

  it("numbers Scratch 0 and the workspaces from 1, then reverts", async () => {
    const { container } = mount(3);
    act(() => pushKeys?.(PREFIX));
    await modelCommitted();
    await paused();
    expect(marks(container)).toEqual(["0", "1", "2", "3"]);
    act(() => pushKeys?.(undefined));
    await modelCommitted();
    expect(marks(container)).toEqual(["glyph", "glyph", "glyph", "glyph"]);
  });

  it("takes them back once the next key is not one of them", async () => {
    const { container } = mount(2);
    act(() => pushKeys?.(PREFIX));
    await modelCommitted();
    await paused();
    expect(marks(container)).toEqual(["0", "1", "2"]);
    act(() => pushKeys?.({ keys: "⌘Q W", digits: [] }));
    await modelCommitted();
    expect(marks(container)).toEqual(["glyph", "glyph", "glyph"]);
  });

  it("stops at 9 and leaves later rows with their folder", async () => {
    const { container } = mount(11);
    act(() => pushKeys?.(PREFIX));
    await modelCommitted();
    await paused();
    const armed = marks(container);
    expect(armed.slice(0, 10)).toEqual([
      "0",
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
    ]);
    expect(armed.slice(10)).toEqual(["glyph", "glyph"]);
  });
});
