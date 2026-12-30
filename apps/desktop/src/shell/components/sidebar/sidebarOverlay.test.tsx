// @vitest-environment jsdom

/**
 * When compact mode's Sidebar floats (`useSidebarOverlay.ts`). Where it then
 * goes is `windowLayout.test.ts`'s.
 */

import { readFileSync } from "node:fs";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutPreviewChange } from "../../model/documentModel";
import { shedMotion, wearMotion } from "../../motion.testKit";
import { hoverAt } from "../../pointer.testKit";
import { motionMs } from "../../motion";
import { CLOSE_GRACE_MS } from "./useSidebarOverlay";
import { chromeVariables } from "../../../model/windowLayout";
import {
  sidebarBridge,
  sidebarValue,
  SidebarOf,
  oneProject,
} from "./mount.testKit.js";
import { bodyFor, uncommented } from "../../../../test/sheet";

const seen = vi.hoisted(() => ({
  previews: [] as LayoutPreviewChange[],
  tooltips: [] as string[],
  /** What the pointer is doing when the Sidebar asks (`sidebarPointer`). */
  cursor: { inside: false, active: true },
  asked: 0,
}));

vi.mock("../../window/arrangement", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../window/arrangement")>()),
  previewLayout: (change: LayoutPreviewChange) => {
    seen.previews.push(change);
  },
  sidebarPointer: () => {
    seen.asked += 1;
    return seen.cursor;
  },
}));

vi.mock("../../tooltip/tooltipState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../tooltip/tooltipState")>()),
  showTooltip: () => seen.tooltips.push("show"),
  hideTooltip: () => seen.tooltips.push("hide"),
  releaseTooltip: () => seen.tooltips.push("release"),
}));

let OPEN_MS = 0;
let CLOSE_MS = 0;
let LAND_MS = 0;

beforeEach(() => {
  vi.useFakeTimers();
  wearMotion("--motion-base", "--motion-exit");
  OPEN_MS = LAND_MS = motionMs("--motion-base");
  CLOSE_MS = motionMs("--motion-exit");
  seen.previews = [];
  seen.tooltips = [];
  seen.cursor = { inside: false, active: true };
  seen.asked = 0;
  window.devhub = sidebarBridge();
});

afterEach(() => {
  cleanup();
  shedMotion();
  vi.useRealTimers();
  delete window.devhub;
});

const value = sidebarValue();

function mount(collapsed: boolean) {
  const view = render(
    <SidebarOf value={value} snapshot={oneProject(collapsed)} />,
  );
  const pane = () =>
    screen.getByRole("complementary", {
      name: "ワークスペースのナビゲーション",
    });
  const setCollapsed = (next: boolean) => {
    view.rerender(<SidebarOf value={value} snapshot={oneProject(next)} />);
  };
  return { pane, setCollapsed };
}

function point(pane: HTMLElement, x = 20, y = 100) {
  fireEvent.pointerEnter(pane);
  hoverAt(pane, x, y);
}

function leave(pane: HTMLElement) {
  fireEvent.pointerLeave(pane);
}

async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const overlays = () =>
  seen.previews
    .filter((preview) => preview.sidebarOverlay !== undefined)
    .map((preview) => preview.sidebarOverlay);

describe("the floating Sidebar", () => {
  it("grows the rail into the docked column the moment the pointer moves on it", () => {
    const { pane } = mount(true);
    expect(pane()).toHaveAttribute("data-collapsed", "true");
    point(pane());
    expect(pane()).toHaveAttribute("data-overlay", "open");
    expect(pane()).not.toHaveAttribute("data-collapsed");
    expect(
      screen.getByRole("button", { name: "ワークスペースピッカーを開く" }),
    ).toBeInTheDocument();
    expect(overlays()).toEqual([true]);
  });

  it("never floats over the docked column", () => {
    const { pane } = mount(false);
    point(pane());
    expect(pane()).not.toHaveAttribute("data-overlay");
    expect(overlays()).toEqual([]);
  });

  it("asks after the grace, and retracts once the cursor is off it", async () => {
    const { pane } = mount(true);
    point(pane());
    leave(pane());
    await wait(CLOSE_GRACE_MS - 1);
    expect(seen.asked).toBe(0);
    expect(pane()).toHaveAttribute("data-overlay", "open");
    await wait(1);
    expect(seen.asked).toBe(1);
    expect(pane()).toHaveAttribute("data-overlay", "closing");
    // The region is the card's until it has retracted.
    expect(overlays()).toEqual([true]);
    await wait(CLOSE_MS);
    expect(pane()).not.toHaveAttribute("data-overlay");
    expect(overlays()).toEqual([true, false]);
  });

  it("stays, without flickering, for a pointer that comes back inside the grace", async () => {
    const { pane } = mount(true);
    point(pane());
    leave(pane());
    await wait(CLOSE_GRACE_MS / 2);
    point(pane(), 30, 120);
    await wait(CLOSE_GRACE_MS * 3);
    expect(pane()).toHaveAttribute("data-overlay", "open");
    expect(seen.asked).toBe(0);
    expect(overlays()).toEqual([true]);
  });

  it("comes back out for a pointer that returns while it retracts", async () => {
    const { pane } = mount(true);
    point(pane());
    leave(pane());
    await wait(CLOSE_GRACE_MS);
    expect(pane()).toHaveAttribute("data-overlay", "closing");
    point(pane(), 22, 130);
    expect(pane()).toHaveAttribute("data-overlay", "open");
    await wait(CLOSE_MS * 2);
    expect(pane()).toHaveAttribute("data-overlay", "open");
    expect(overlays()).toEqual([true]);
  });

  /** The tooltip a row raised is outside the card. */
  it("is held while the cursor is on the tooltip, and goes once it leaves", async () => {
    const { pane } = mount(true);
    point(pane());
    seen.cursor = { inside: true, active: true };
    leave(pane());
    await wait(CLOSE_GRACE_MS * 5);
    expect(seen.asked).toBe(5);
    expect(pane()).toHaveAttribute("data-overlay", "open");
    seen.cursor = { inside: false, active: true };
    await wait(CLOSE_GRACE_MS);
    expect(pane()).toHaveAttribute("data-overlay", "closing");
  });

  it("is kept while the window is in the back, and decided once it is in front", async () => {
    const { pane } = mount(true);
    point(pane());
    fireEvent.blur(window);
    seen.cursor = { inside: false, active: false };
    leave(pane());
    await wait(CLOSE_GRACE_MS * 10);
    expect(pane()).toHaveAttribute("data-overlay", "open");
    seen.cursor = { inside: false, active: true };
    await wait(CLOSE_GRACE_MS);
    expect(pane()).toHaveAttribute("data-overlay", "closing");
  });

  it("is held by focus the keyboard put in it", async () => {
    const { pane } = mount(true);
    point(pane());
    const row = screen.getByRole("button", { name: /widget ワークスペース/ });
    fireEvent.keyDown(row, { key: "ArrowDown" });
    act(() => {
      row.focus();
    });
    leave(pane());
    await wait(CLOSE_GRACE_MS * 3);
    expect(pane()).toHaveAttribute("data-overlay", "open");
  });

  it("closes on Escape and stays closed until the pointer has left", async () => {
    const { pane } = mount(true);
    point(pane());
    fireEvent.keyDown(pane(), { key: "Escape" });
    expect(pane()).toHaveAttribute("data-overlay", "closing");
    await wait(CLOSE_MS);
    expect(pane()).not.toHaveAttribute("data-overlay");
    point(pane(), 25, 110);
    expect(pane()).not.toHaveAttribute("data-overlay");
    leave(pane());
    point(pane(), 25, 140);
    expect(pane()).toHaveAttribute("data-overlay", "open");
  });

  it("folds away after a row is chosen, the way a tab bar does", async () => {
    const { pane } = mount(true);
    point(pane());
    fireEvent.click(
      screen.getByRole("button", { name: /^Scratch ワークスペース/ }),
    );
    await wait(CLOSE_MS);
    expect(pane()).not.toHaveAttribute("data-overlay");
    expect(overlays()).toEqual([true, false]);
  });

  it("is gone at once on a press outside the card", () => {
    const { pane } = mount(true);
    point(pane());
    fireEvent.pointerDown(document.body);
    expect(pane()).not.toHaveAttribute("data-overlay");
    expect(overlays()).toEqual([true, false]);
  });

  it("is held while a row is dragged", async () => {
    const { pane } = mount(true);
    point(pane());
    const row = screen
      .getByRole("button", { name: /widget ワークスペース/ })
      .closest<HTMLElement>("[draggable=true]");
    if (!row) throw new Error("the row is not draggable");
    fireEvent.dragStart(row);
    leave(pane());
    await wait(CLOSE_GRACE_MS * 3);
    expect(pane()).toHaveAttribute("data-overlay", "open");
    // Let go outside the card.
    fireEvent.dragOver(document.body);
    fireEvent.dragEnd(row);
    await wait(CLOSE_GRACE_MS + CLOSE_MS);
    expect(pane()).not.toHaveAttribute("data-overlay");
  });

  it("does not float under a pointer compact mode was turned on beneath", () => {
    const { pane, setCollapsed } = mount(false);
    hoverAt(pane(), 30, 200);
    setCollapsed(true);
    hoverAt(pane(), 30, 200);
    expect(pane()).not.toHaveAttribute("data-overlay");
    hoverAt(pane(), 31, 200);
    expect(pane()).toHaveAttribute("data-overlay", "open");
  });

  /** The region stays wide enough for the shadow to fade. */
  it("lands in place when compact mode is turned off under it", async () => {
    const { pane, setCollapsed } = mount(true);
    point(pane());
    setCollapsed(false);
    expect(pane()).toHaveAttribute("data-overlay", "landing");
    expect(pane()).not.toHaveAttribute("data-collapsed");
    expect(pane().style.getPropertyValue("--sidebar-width")).toBe("248px");
    expect(overlays()).toEqual([true]);
    await wait(LAND_MS);
    expect(pane()).not.toHaveAttribute("data-overlay");
    expect(overlays()).toEqual([true, false]);
    expect(screen.getByRole("separator")).toBeInTheDocument();
  });

  it("grows the tree in as it opens, and folds it as it retracts", async () => {
    const { pane } = mount(true);
    expect(pane()).not.toHaveAttribute("data-tree");
    point(pane());
    expect(pane()).toHaveAttribute("data-tree", "growing");
    await wait(OPEN_MS);
    expect(pane()).not.toHaveAttribute("data-tree");
    leave(pane());
    await wait(CLOSE_GRACE_MS);
    expect(pane()).toHaveAttribute("data-overlay", "closing");
    expect(pane()).toHaveAttribute("data-tree", "shrinking");
    await wait(CLOSE_MS);
    expect(pane()).not.toHaveAttribute("data-tree");
    expect(pane()).toHaveAttribute("data-collapsed", "true");
  });

  it("grows the tree in when compact mode is turned off with nothing floating", async () => {
    const { pane, setCollapsed } = mount(true);
    setCollapsed(false);
    expect(pane()).toHaveAttribute("data-tree", "growing");
    await wait(OPEN_MS);
    expect(pane()).not.toHaveAttribute("data-tree");
  });

  it("turns the card and the tree round together, half way", async () => {
    const { pane } = mount(true);
    point(pane());
    await wait(OPEN_MS / 2);
    fireEvent.keyDown(pane(), { key: "Escape" });
    expect(pane()).toHaveAttribute("data-overlay", "closing");
    expect(pane()).toHaveAttribute("data-tree", "shrinking");
    await wait(CLOSE_MS / 2);
    leave(pane());
    point(pane(), 25, 140);
    expect(pane()).toHaveAttribute("data-overlay", "open");
    expect(pane()).toHaveAttribute("data-tree", "growing");
    await wait(OPEN_MS);
    expect(pane()).toHaveAttribute("data-overlay", "open");
    expect(pane()).not.toHaveAttribute("data-tree");
    expect(overlays()).toEqual([true]);
  });

  it("moves nothing in the tree as it lands", async () => {
    const { pane, setCollapsed } = mount(true);
    point(pane());
    await wait(OPEN_MS);
    setCollapsed(false);
    expect(pane()).toHaveAttribute("data-overlay", "landing");
    expect(pane()).not.toHaveAttribute("data-tree");
    await wait(LAND_MS);
    expect(pane()).not.toHaveAttribute("data-tree");
  });

  it("never grows a tree that was docked from the start", () => {
    const { pane } = mount(false);
    point(pane());
    expect(pane()).not.toHaveAttribute("data-tree");
  });

  it("takes down whatever tooltip was up as it opens", () => {
    const { pane } = mount(true);
    point(pane());
    expect(seen.tooltips).toContain("hide");
  });
});

/**
 * A layer reaching past the room the layout leaves for it is cut off in a
 * straight line.
 */
describe("the floating Sidebar's shadow", () => {
  it("shows only its trailing side for as long as it floats, not only while it grows", () => {
    const css = uncommented(
      readFileSync("src/shell/sidebar/sidebarPage.css", "utf8"),
    );
    const rule = bodyFor(css, ".sidebar-page > .sidebar[data-overlay]");
    expect(rule).toContain(
      "clip-path: inset( 0 calc( var(--sidebar-fold) * (100% - var(--sidebar-rail-collapsed-width)) - (1 - var(--sidebar-fold)) * var(--sidebar-overlay-shadow) ) 0 0 );",
    );
    expect(css.match(/clip-path:/gu)).toHaveLength(1);
  });

  it("fits the room the layout leaves for it", () => {
    expect(readFileSync("src/shell/sidebar/sidebarPage.css", "utf8")).toContain(
      "box-shadow: var(--elevation-float);",
    );
    const css = readFileSync("src/shell/styles/tokens.css", "utf8");
    const declaration = /--elevation-float:([^;]+);/.exec(css)?.[1];
    if (declaration === undefined) throw new Error("no float elevation");
    const room = Number.parseFloat(
      new Map(chromeVariables()).get("--sidebar-overlay-shadow") ?? "",
    );
    // The colours go first (a function may hold commas and numbers), then
    // the layers part at the commas left.
    let lengthsOnly = declaration;
    for (
      let next = lengthsOnly.replace(/[\w-]+\([^()]*\)/g, "");
      next !== lengthsOnly;
      next = lengthsOnly.replace(/[\w-]+\([^()]*\)/g, "")
    )
      lengthsOnly = next;
    const layers = lengthsOnly.split(",");
    expect(layers.length).toBeGreaterThan(1);
    for (const layer of layers) {
      // `x y blur spread colour`: the lengths are the words before the colour.
      const lengths = layer
        .trim()
        .split(/\s+/)
        .filter((word) => /^-?\d+(\.\d+)?(px)?$/.test(word))
        .map((word) => Number.parseFloat(word));
      expect(lengths.length).toBeGreaterThanOrEqual(3);
      const [x = 0, , blur = 0, spread = 0] = lengths;
      expect(x + blur + spread).toBeLessThanOrEqual(room);
    }
  });
});
