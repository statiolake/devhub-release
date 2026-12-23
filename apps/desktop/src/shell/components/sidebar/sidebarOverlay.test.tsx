// @vitest-environment jsdom

/**
 * Compact mode's floating Sidebar: a browser's vertical tab bar.
 *
 * While the pointer is on the rail the expanded Sidebar floats over the
 * content — the same rows, drawn expanded — and goes when the pointer leaves,
 * after a grace. What is pinned here is *when* it floats, and that it says
 * so to the window's layout (`previewLayout({ sidebarOverlay })`), which owns
 * where the region goes (`windowLayout.test.ts`).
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
import type { AppSnapshotWire } from "../../../ipc/appShell";
import type { LayoutPreviewChange } from "../../window/arrangement";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { SidebarContext } from "../../sidebar/SidebarContext";
import { Sidebar } from "./Sidebar";
import { SCRATCH_ID, scratchWorkspace } from "./scratch.fixture";
import { shedMotion, wearMotion } from "../../motion.testKit";
import { motionMs } from "../../motion";
import { CLOSE_GRACE_MS } from "./useSidebarOverlay";
import { chromeVariables } from "../../../model/windowLayout";
import { fakeOf } from "../../../model/fake.testKit";

/**
 * What the Sidebar told the window's layout, what it asked about the
 * pointer, and what it did to the tooltip, as the modules it calls see it.
 */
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

/** How long the card takes to grow, to retract and to land. */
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
  window.devhub = {
    openModal: vi.fn(() => Promise.resolve("")),
    focusSurface: vi.fn(() => Promise.resolve()),
    onFocusSidebar: () => () => undefined,
    onPromptCaches: () => () => undefined,
    onChordKeys: () => () => undefined,
    lookedAtWorkspace: () => Promise.resolve(),
  } as unknown as typeof window.devhub;
});

afterEach(() => {
  cleanup();
  shedMotion();
  vi.useRealTimers();
  delete window.devhub;
});

function snapshot(collapsed: boolean): AppSnapshotWire {
  return {
    schemaVersion: 1,
    revision: 1,
    readiness: "ready",
    selection: {
      context: { kind: "workspace", workspaceId: "w-1" },
    },
    sidebar: { width: 248, collapsed },
    smartButtons: {},
    scratchWorkspaceId: SCRATCH_ID,
    workspaces: [
      scratchWorkspace(),
      {
        id: "w-1",
        label: "widget",
        location: { kind: "local" },
        root: "/projects/widget",
        displayRoot: "/projects/widget",
        key: "/projects/widget",
        state: { kind: "available" },
        pinned: true,
        close: { kind: "idle" },
        canCreateAgent: true,
        agents: [],
      },
    ],
  } as unknown as AppSnapshotWire;
}

const value = fakeOf<SidebarValue>("SidebarValue", {
  dispatch: vi.fn().mockResolvedValue(undefined),
  openLink: vi.fn(),
  closeWorkspace: vi.fn(),
  reportFailure: vi.fn(),
  agentProfiles: { availability: "available", profiles: [] },
  usageLimits: { clis: [] },
  repositoryStatus: { workspaces: [] },
  appearance: undefined,
  board: undefined,
});

function mount(collapsed: boolean) {
  const view = render(
    <SidebarContext.Provider value={value}>
      <Sidebar snapshot={snapshot(collapsed)} />
    </SidebarContext.Provider>,
  );
  const pane = () =>
    screen.getByRole("complementary", {
      name: "ワークスペースのナビゲーション",
    });
  const setCollapsed = (next: boolean) => {
    view.rerender(
      <SidebarContext.Provider value={value}>
        <Sidebar snapshot={snapshot(next)} />
      </SidebarContext.Provider>,
    );
  };
  return { pane, setCollapsed };
}

/**
 * A pointer move at a place. jsdom's `PointerEvent` drops the coordinates, so
 * it is a `MouseEvent` named `pointermove` — the name is what React listens
 * for, and the coordinates are what this file is about.
 */
function move(pane: HTMLElement, x: number, y: number) {
  fireEvent(
    pane,
    new MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: y }),
  );
}

/** The pointer arrives on the pane and moves on it. */
function point(pane: HTMLElement, x = 20, y = 100) {
  fireEvent.pointerEnter(pane);
  move(pane, x, y);
}

function leave(pane: HTMLElement) {
  fireEvent.pointerLeave(pane);
}

/** Time passes. */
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
  /**
   * The rail grows into the docked column: drawn as the docked column, which
   * is the rail's arrangement with more of it shown (`tokens.css`), so no row
   * moves as it grows and it lands as what it already is.
   */
  it("grows the rail into the docked column the moment the pointer moves on it", () => {
    const { pane } = mount(true);
    expect(pane()).toHaveAttribute("data-collapsed", "true");
    point(pane());
    expect(pane()).toHaveAttribute("data-overlay", "open");
    expect(pane()).not.toHaveAttribute("data-collapsed");
    // The docked column's own controls are there, as docked.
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
    // The view is the card's until it has retracted.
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

  /**
   * The tooltip a row raised is outside the card: the pointer on it has left
   * the card, and only the window's layout (`sidebarPointer`, which knows
   * where the box is) can say it is still the overlay's.
   */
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
    // Let go outside the card: it goes, after the grace.
    fireEvent.dragOver(document.body);
    fireEvent.dragEnd(row);
    await wait(CLOSE_GRACE_MS + CLOSE_MS);
    expect(pane()).not.toHaveAttribute("data-overlay");
  });

  /**
   * Compact mode turned on with the pointer on what is now the rail. The
   * pointer did not ask for anything, and Chromium sends a move for a page
   * laid out under a resting pointer at the same place.
   */
  it("does not float under a pointer compact mode was turned on beneath", () => {
    const { pane, setCollapsed } = mount(false);
    move(pane(), 30, 200);
    setCollapsed(true);
    move(pane(), 30, 200);
    expect(pane()).not.toHaveAttribute("data-overlay");
    move(pane(), 31, 200);
    expect(pane()).toHaveAttribute("data-overlay", "open");
  });

  /**
   * Compact mode turned off under the card: it is already where the docked
   * column goes, so it stays — docked at once at the same width, while the
   * region stays wide enough for the shadow to fade, and then lets it go.
   */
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
    // The docked column, resize handle and all.
    expect(screen.getByRole("separator")).toBeInTheDocument();
  });

  /**
   * The Agents' tree grows in with the width, out of the rail, and folds back
   * with the retract; a Sidebar that is simply there never moves.
   */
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

  /**
   * The number that moves is the card's and the tree's at once, and it is a
   * transition: turned round, it goes on from where it is drawn. What says
   * which way it goes is the two attributes, changed in one commit.
   */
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

  /** Landing is already the docked column: nothing grows, nothing moves. */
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
 * The card's shadow is drawn inside the room the layout leaves for it past the
 * card's edge; a layer reaching further is cut off in a straight line.
 */
describe("the floating Sidebar's shadow", () => {
  it("shows only its trailing side for as long as it floats, not only while it grows", () => {
    // The growth's clip alone let the ring and the shadow over the card's
    // top in when the growth ended: a line across the title band after
    // everything else had arrived.
    const css = readFileSync(
      "src/shell/sidebar/sidebarPage.css",
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].find(
      ([, selector]) =>
        selector?.trim() === ".sidebar-page > .sidebar[data-overlay]",
    )?.[2];
    // One clip in every phase, at every step of the growth: at the shadow's
    // edge once it is out, at the rail's while it is folded.
    expect(rule?.replace(/\s+/gu, " ")).toContain(
      "clip-path: inset( 0 calc( var(--sidebar-fold) * (100% - var(--sidebar-rail-collapsed-width)) - (1 - var(--sidebar-fold)) * var(--sidebar-overlay-shadow) ) 0 0 );",
    );
    expect(css.match(/clip-path:/gu)).toHaveLength(1);
  });

  it("fits the room the layout leaves for it", () => {
    // The overlay is a float: it takes the one float elevation.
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
