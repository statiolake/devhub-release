import type { WorkspaceId } from "./ids.js";
import {
  anExtension,
  aPageId,
  aPaneId,
  aSplitId,
  aWorkspaceId,
} from "./ids.testKit.js";
import {
  aNewPane as t,
  laidWith,
  pageOfPane,
  ptyOfPane,
  splitIn,
} from "./layout.testKit.js";
import type { PageContent } from "./page.js";
import { NO_PAGES } from "./workspacePages.js";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  keyboardChild,
  chromeVariables,
  sidebarColumnWidth,
  sidebarOverlayHolds,
  sidebarRect,
  sidebarTrailingEdge,
  surfaceRect,
  tooltipRect,
  trafficLightPosition,
  windowRegions,
  regionKey,
  type LayoutInput,
  type TooltipPlacement,
  type LayoutState,
  type WorkspaceTree,
  onScreenTree,
  TAB_STRIP_HEIGHT,
  PANE_SEAM,
  PANE_INSET,
  SIDEBAR_RAIL_MARGIN,
  ICON_SIZE,
  dividedSizes,
  treePanes,
  statusBarRect,
  statusPage,
  STATUS_BAR_HEIGHT,
} from "./windowLayout.js";
import { focus, newTab, single, split, zoom } from "./layoutTree.js";
import { PANE_LEAST_WIDTH } from "./layoutPlaces.js";
import { takeRendering } from "./layoutRenderings.js";
import type { WorkspaceLayout } from "./layoutShape.js";

const WINDOW = { width: 1440, height: 900 };

function state(overrides: Partial<LayoutState> = {}): LayoutState {
  return {
    titleBar: "shown",
    sidebar: { width: 248, collapsed: false },
    surface: { kind: "editor", editorKey: "/a" },
    keyboard: "editor",
    ...overrides,
  };
}

function tree(editorKey: string): WorkspaceTree {
  return {
    editorKey,
    workspaceId: aWorkspaceId(`ws${editorKey}`),
    ...NO_PAGES,
  };
}

function input(overrides: Partial<LayoutInput> = {}): LayoutInput {
  return {
    windowSize: WINDOW,
    state: state(),
    trees: [tree("/a"), tree("/b")],
    picker: false,
    ...overrides,
  };
}

const EDITOR: PageContent = { kind: "editor" };
const BROWSER: PageContent = { kind: "browser" };
const WEB = aPageId("web");

const kinds = (children: ReturnType<typeof windowRegions>) =>
  children.map((child) => child.identity.kind);

describe("the rectangle the editor is laid into", () => {
  it("is the content area minus the sidebar, the bar and the status bar", () => {
    expect(surfaceRect({ windowSize: WINDOW, state: state() })).toEqual({
      x: 248,
      y: 32,
      width: 1192,
      height: 844,
    });
  });

  it("gives the height back, down to the status bar, when there is no bar of DevHub's own", () => {
    const rect = surfaceRect({
      windowSize: WINDOW,
      state: state({ titleBar: "hidden" }),
    });
    expect(rect.y).toBe(0);
    expect(rect.height).toBe(900 - STATUS_BAR_HEIGHT);
  });

  it("follows the sidebar's width without anything measuring it", () => {
    const wide = surfaceRect({ windowSize: WINDOW, state: state() });
    const wider = surfaceRect({
      windowSize: WINDOW,
      state: state({ sidebar: { width: 400, collapsed: false } }),
    });
    expect(wide.x).toBe(248);
    expect(wider.x).toBe(400);
    expect(wide.width - wider.width).toBe(152);
  });

  it("is a rail's width when the sidebar is collapsed, per chrome", () => {
    // A glyph (`--icon-size`) with one `--space-3` each side of it.
    expect(
      sidebarColumnWidth(state({ sidebar: { width: 248, collapsed: true } })),
    ).toBe(40);
    expect(
      sidebarColumnWidth(
        state({ sidebar: { width: 248, collapsed: true }, titleBar: "hidden" }),
      ),
    ).toBe(76);
  });
});

describe("the child list", () => {
  it("draws the regions in one order, the same whatever is on screen", () => {
    for (const arrangement of [
      input(),
      input({ picker: true }),
      input({ state: state({ surface: { kind: "agent" } }) }),
      input({ state: state({ surface: { kind: "editor", editorKey: "/b" } }) }),
      input({
        state: state({
          sidebar: { width: 248, collapsed: true, overlay: true },
        }),
      }),
    ]) {
      expect(kinds(windowRegions(arrangement))).toEqual([
        "shell",
        "sidebar",
        "agents",
        "tree",
        "tree",
      ]);
    }
  });

  it("holds exactly one visible editor when a Workspace is selected", () => {
    const children = windowRegions(input());
    const visible = children.filter(
      (child) => child.identity.kind === "tree" && child.visible,
    );
    expect(visible).toHaveLength(1);
    expect(visible[0]?.identity).toEqual({
      kind: "tree",
      editorKey: "/a",
    });
  });

  it("keeps every Workspace's terminal in its place when another is shown", () => {
    const children = windowRegions(
      input({ state: state({ surface: { kind: "editor", editorKey: "/b" } }) }),
    );
    const editors = children.filter((child) => child.identity.kind === "tree");
    expect(editors.map((child) => child.identity)).toEqual([
      { kind: "tree", editorKey: "/a" },
      { kind: "tree", editorKey: "/b" },
    ]);
    expect(editors.map((child) => child.visible)).toEqual([false, true]);
  });

  it("shows no editor when an Agent fills the area, or nothing can be", () => {
    for (const surface of [
      { kind: "agent" } as const,
      { kind: "none" } as const,
    ]) {
      const children = windowRegions(input({ state: state({ surface }) }));
      expect(
        children.filter(
          (child) => child.identity.kind === "tree" && child.visible,
        ),
      ).toHaveLength(0);
      expect(
        children.filter((child) => child.identity.kind === "tree"),
      ).toHaveLength(2);
    }
  });

  it("sizes every editor, shown or not", () => {
    const children = windowRegions(input());
    const editors = children.filter((child) => child.identity.kind === "tree");
    expect(
      new Set(editors.map((child) => JSON.stringify(child.rect))).size,
    ).toBe(1);
  });

  it("keeps the order shell < Sidebar < Agents < trees and pages < Editors in every arrangement", () => {
    const W = aWorkspaceId("w");
    const arrangements: readonly LayoutInput[] = [
      input(),
      input({ picker: true }),
      input({ state: state({ surface: { kind: "agent" } }) }),
      input({ trees: [] }),
      input({ state: state({ surface: { kind: "agent" } }), editors: [W] }),
      input({
        trees: [
          {
            editorKey: "/a",
            workspaceId: W,
            ...laidWith(single(t("e1")), { [pageOfPane("e1")]: EDITOR }),
          },
        ],
        editors: [W],
      }),
    ];
    const rank = {
      shell: 0,
      sidebar: 1,
      agents: 2,
      tree: 3,
      page: 3,
      editor: 4,
      picker: 5,
    } as const;
    for (const arrangement of arrangements) {
      const order = kinds(windowRegions(arrangement));
      expect(order[0]).toBe("shell");
      for (let index = 1; index < order.length; index += 1) {
        expect(rank[order[index]!]).toBeGreaterThanOrEqual(
          rank[order[index - 1]!],
        );
      }
    }
  });
});

describe("where the keyboard goes", () => {
  it("goes to the editor on screen", () => {
    expect(keyboardChild(input())).toEqual({
      kind: "tree",
      editorKey: "/a",
    });
  });

  it("goes to the Sidebar when the Sidebar is what was asked for", () => {
    expect(
      keyboardChild(input({ state: state({ keyboard: "sidebar" }) })),
    ).toEqual({ kind: "sidebar" });
  });

  it("refuses to put the keys in an Agents view that is not drawn", () => {
    expect(
      keyboardChild(
        input({
          state: state({
            surface: { kind: "editor", editorKey: "/a" },
            keyboard: "agents",
          }),
        }),
      ),
    ).toEqual({ kind: "shell" });
  });

  it("goes to a standing question before anything else", () => {
    expect(keyboardChild(input({ picker: true }))).toEqual({
      kind: "picker",
    });
  });
});

describe("the Agents region", () => {
  it("has the keys while the Orchestrator's row is what is on screen", () => {
    expect(
      keyboardChild(
        input({
          state: state({ surface: { kind: "agent" }, keyboard: "agents" }),
        }),
      ),
    ).toEqual({ kind: "agents" });
  });
});

describe("the Sidebar and the Agents as children of their own", () => {
  it("gives the Sidebar the leading column under the bar", () => {
    expect(sidebarRect({ windowSize: WINDOW, state: state() })).toEqual({
      x: 0,
      y: 32,
      width: 248,
      height: 868,
    });
  });

  it("leaves the traffic lights' band to the window's own page", () => {
    expect(
      sidebarRect({ windowSize: WINDOW, state: state({ titleBar: "hidden" }) }),
    ).toEqual({
      x: 0,
      y: 32,
      width: 248,
      height: 868,
    });
  });

  it("narrows it to the rail rather than taking it out of the window", () => {
    const rail = windowRegions(
      input({ state: state({ sidebar: { width: 248, collapsed: true } }) }),
    ).find((child) => child.identity.kind === "sidebar");
    expect(rail?.visible).toBe(true);
    expect(rail?.rect.width).toBe(40);
  });

  it("is always in the window, in every arrangement", () => {
    for (const arrangement of [
      input(),
      input({ trees: [] }),
      input({ state: state({ surface: { kind: "none" } }) }),
      input({ picker: true }),
    ]) {
      expect(kinds(windowRegions(arrangement))).toContain("sidebar");
    }
  });

  it("gives the Agents the whole content area when one covers it", () => {
    expect(
      surfaceRect({
        windowSize: WINDOW,
        state: state({ surface: { kind: "agent" } }),
      }),
    ).toEqual({
      x: 248,
      y: 32,
      width: 1192,
      height: 844,
    });
  });

  it("draws exactly one of the Agents and an editor for a selection", () => {
    const onScreen = (arrangement: LayoutInput) =>
      windowRegions(arrangement)
        .filter((child) => child.visible)
        .map((child) => child.identity.kind)
        .filter((kind) => kind === "tree" || kind === "agents");

    expect(onScreen(input())).toEqual(["tree"]);
    expect(
      onScreen(input({ state: state({ surface: { kind: "agent" } }) })),
    ).toEqual(["agents"]);
    expect(
      onScreen(input({ state: state({ surface: { kind: "none" } }) })),
    ).toEqual([]);
  });

  it("sizes the Agents' view even while it is not drawn", () => {
    const agents = windowRegions(input()).find(
      (child) => child.identity.kind === "agents",
    );
    expect(agents?.visible).toBe(false);
    expect(agents?.rect).toEqual({ x: 248, y: 32, width: 1192, height: 844 });
  });
});

describe("the title bar and the traffic lights", () => {
  const variables = new Map(chromeVariables());
  const bar = Number.parseFloat(variables.get("--titlebar-height") ?? "");
  /** A light's frame, as macOS 26 draws it. */
  const light = 14;

  it("is a plain titled window's bar", () => {
    expect(bar).toBe(32);
  });

  it("centres the lights on the bar's middle line", () => {
    const { y } = trafficLightPosition();
    expect(y + light / 2).toBe(bar / 2);
  });

  it("insets the lights as far from the leading edge as from the top", () => {
    expect(trafficLightPosition()).toEqual({ x: 9, y: 9 });
  });

  it("keeps the lights inside the span the page leaves them", () => {
    // Three lights at the system's 23pt pitch, from the derived inset.
    const reach = trafficLightPosition().x + 2 * 23 + light;
    const span = Number.parseFloat(variables.get("--traffic-light-span") ?? "");
    expect(reach).toBeLessThan(span);
  });

  it("starts the content area and the Sidebar under the bar, with no line between: one chrome", () => {
    expect(surfaceRect({ windowSize: WINDOW, state: state() }).y).toBe(bar);
    expect(sidebarRect({ windowSize: WINDOW, state: state() }).y).toBe(bar);
    expect(
      sidebarRect({ windowSize: WINDOW, state: state({ titleBar: "hidden" }) })
        .y,
    ).toBe(bar);
    expect(
      surfaceRect({ windowSize: WINDOW, state: state({ titleBar: "hidden" }) })
        .y,
    ).toBe(0);
  });
});

describe("a Workspace whose pages are discarded", () => {
  // A terminal, an extension's page right of it, and a browser below.
  const layout = split(
    split(single(t("t1")), aPaneId("t1"), "right", t("p1"), { focus: false }),
    aPaneId("t1"),
    "down",
    t("b1"),
    { focus: false },
  );
  const laid = laidWith(layout, {
    [pageOfPane("p1")]: {
      kind: "extension",
      extension: anExtension("owner/review"),
    },
    [pageOfPane("b1")]: BROWSER,
  });
  const of = (
    children: ReturnType<typeof windowRegions>,
    workspaceId: WorkspaceId,
  ) =>
    children
      .filter(
        (one) =>
          (one.identity.kind === "page" &&
            one.identity.workspaceId === workspaceId) ||
          (one.identity.kind === "tree" &&
            one.identity.editorKey === `/${workspaceId}`),
      )
      .map((one) =>
        one.identity.kind === "page"
          ? one.identity.page.content.kind
          : one.identity.kind,
      );
  const trees = (discarded: boolean): WorkspaceTree[] => [
    { editorKey: "/a", workspaceId: aWorkspaceId("a"), ...laid },
    {
      editorKey: "/b",
      workspaceId: aWorkspaceId("b"),
      ...laid,
      ...(discarded ? { discarded: true as const } : {}),
    },
  ];

  it("lays none of its tree's regions but its extensions' pages, hidden", () => {
    const children = windowRegions(input({ trees: trees(true) }));
    expect(of(children, aWorkspaceId("a")).sort()).toEqual(
      ["browser", "extension", "terminal", "tree"].sort(),
    );
    expect(of(children, aWorkspaceId("b"))).toEqual(["extension"]);
    const kept = children.find(
      (one) => one.identity.kind === "page" && one.identity.workspaceId === "b",
    );
    expect(kept?.visible).toBe(false);
  });

  it("lays it whole again the moment it is on screen, before main says it lives", () => {
    const children = windowRegions(
      input({
        trees: trees(true),
        state: state({ surface: { kind: "editor", editorKey: "/b" } }),
      }),
    );
    expect(of(children, aWorkspaceId("b")).sort()).toEqual(
      ["browser", "extension", "terminal", "tree"].sort(),
    );
    expect(
      children.find(
        (one) =>
          one.identity.kind === "tree" && one.identity.editorKey === "/b",
      )?.visible,
    ).toBe(true);
  });

  it("keeps the extension's page the same region through a discard: its frames are not made again", () => {
    const key = (children: ReturnType<typeof windowRegions>) =>
      children
        .filter(
          (one) =>
            one.identity.kind === "page" &&
            one.identity.workspaceId === "b" &&
            one.identity.page.content.kind === "extension",
        )
        .map((one) => regionKey(one.identity));
    expect(key(windowRegions(input({ trees: trees(true) })))).toEqual(
      key(windowRegions(input({ trees: trees(false) }))),
    );
  });

  it("draws the pages in the same order when the Workspaces change theirs: a frame moved would be loaded again", () => {
    const pages = (all: readonly WorkspaceTree[]) =>
      windowRegions(input({ trees: all }))
        .filter((one) => one.identity.kind === "page")
        .map((one) => regionKey(one.identity));
    expect(pages(trees(false).reverse())).toEqual(pages(trees(false)));
  });
});

describe("a Workspace's Editor at its tree's place", () => {
  const W = aWorkspaceId("11111111-1111-4111-8111-111111111111");
  // An Editor window right of a terminal, the keys in it.
  const layout = split(single(t("t1")), aPaneId("t1"), "right", t("e1"), {
    focus: true,
  });
  const laid = laidWith(layout, { [pageOfPane("e1")]: EDITOR });
  const withEditor = (more: Partial<LayoutInput> = {}): LayoutInput =>
    input({
      trees: [{ editorKey: "/a", workspaceId: W, ...laid }],
      editors: [W],
      ...more,
    });
  const editorOf = (children: ReturnType<typeof windowRegions>) =>
    children.find((one) => one.identity.kind === "editor");

  it("lays each Editor window as a page at its place, and the page over the whole tree", () => {
    const children = windowRegions(withEditor());
    const tree = children.find((one) => one.identity.kind === "tree")!;
    const window = children.find(
      (one) =>
        one.identity.kind === "page" &&
        one.identity.page.content.kind === "editor",
    );
    expect(window).toEqual({
      identity: {
        kind: "page",
        workspaceId: W,
        paneId: "e1",
        page: { id: pageOfPane("e1"), content: EDITOR },
      },
      rect: treePanes(layout, tree.rect)[0]!.panes.get(aPaneId("e1")),
      visible: true,
    });
    expect(editorOf(children)).toEqual({
      identity: { kind: "editor", workspaceId: W },
      rect: tree.rect,
      visible: true,
    });
    // What the page draws (a float) is over its windows.
    expect(children.indexOf(editorOf(children)!)).toBeGreaterThan(
      children.indexOf(window!),
    );
  });

  it("keeps an Editor page whose tree is not mounted hidden, at the content area's size", () => {
    const children = windowRegions(withEditor({ trees: [] }));
    expect(editorOf(children)?.visible).toBe(false);
    expect(editorOf(children)?.rect).toEqual(
      windowRegions(input()).find((one) => one.identity.kind === "tree")!.rect,
    );
  });

  it("gives the keys at a window's place to that window, as to any page", () => {
    expect(keyboardChild(withEditor())).toEqual({
      kind: "page",
      workspaceId: W,
      paneId: "e1",
      page: { id: pageOfPane("e1"), content: EDITOR },
    });
  });
});

describe("the editor area's terminal page", () => {
  const showing = (overrides: Partial<LayoutState> = {}) =>
    input({ state: state(overrides) });

  it("lays the selected Workspace's terminal in the editor's rectangle", () => {
    const children = windowRegions(showing());
    const terminals = children.filter(
      (child) => child.identity.kind === "tree",
    );
    expect(terminals.map((child) => [child.identity, child.visible])).toEqual([
      [{ kind: "tree", editorKey: "/a" }, true],
      [{ kind: "tree", editorKey: "/b" }, false],
    ]);
    for (const child of terminals) {
      expect(child.rect).toEqual(
        surfaceRect({ windowSize: WINDOW, state: state() }),
      );
    }
    expect(keyboardChild(showing())).toEqual({
      kind: "tree",
      editorKey: "/a",
    });
  });

  it("is not drawn under a full Agent, but stays sized", () => {
    const children = windowRegions(showing({ surface: { kind: "agent" } }));
    expect(
      children.filter(
        (child) => child.identity.kind === "tree" && child.visible,
      ),
    ).toEqual([]);
    expect(onScreenTree(showing())).toBe("/a");
  });

  it("draws nothing for a Workspace whose terminal has no view yet", () => {
    const children = windowRegions(
      showing({
        surface: { kind: "editor", editorKey: "/c" },
      }),
    );
    expect(
      children.some((child) => child.identity.kind === "tree" && child.visible),
    ).toBe(false);
  });

  it("takes the keyboard, and gives none to an Agents view that is not drawn", () => {
    expect(keyboardChild(showing())).toEqual({
      kind: "tree",
      editorKey: "/a",
    });
    expect(keyboardChild(showing({ keyboard: "agents" }))).toEqual({
      kind: "shell",
    });
  });
});

/**
 * Compact mode's (`useSidebarOverlay.ts`): the expanded Sidebar on a card over
 * the content.
 */
describe("the floating Sidebar", () => {
  const floating = (overrides: Partial<LayoutState> = {}) =>
    state({
      sidebar: { width: 248, collapsed: true, overlay: true },
      ...overrides,
    });
  const variables = new Map(chromeVariables());
  const shadow = Number.parseFloat(
    variables.get("--sidebar-overlay-shadow") ?? "",
  );

  it("tells every page the room its shadow is drawn in", () => {
    expect(shadow).toBeGreaterThan(0);
  });

  it("widens the Sidebar's view from the rail's own edge: expanded width, shadow", () => {
    expect(sidebarRect({ windowSize: WINDOW, state: floating() })).toEqual({
      x: 0,
      y: 32,
      width: 248 + shadow,
      height: 868,
    });
  });

  it("moves nothing in the content area: it is laid out from the rail", () => {
    const rail = state({ sidebar: { width: 248, collapsed: true } });
    expect(surfaceRect({ windowSize: WINDOW, state: floating() })).toEqual(
      surfaceRect({ windowSize: WINDOW, state: rail }),
    );
    const board = { kind: "agent" } as const;
    expect(
      surfaceRect({ windowSize: WINDOW, state: floating({ surface: board }) }),
    ).toEqual(
      surfaceRect({
        windowSize: WINDOW,
        state: state({
          sidebar: { width: 248, collapsed: true },
          surface: board,
        }),
      }),
    );
  });

  it("is lifted over the content by its tier, never moved", () => {
    const order = kinds(
      windowRegions(
        input({
          state: floating({ surface: { kind: "agent" } }),
          editors: [aWorkspaceId("w")],
        }),
      ),
    );
    expect(order.indexOf("sidebar")).toBe(1);
    expect(order.filter((kind) => kind === "sidebar")).toHaveLength(1);
  });

  it("stays under the content when it is docked or a rail", () => {
    for (const collapsed of [false, true]) {
      const order = kinds(
        windowRegions(
          input({ state: state({ sidebar: { width: 248, collapsed } }) }),
        ),
      );
      expect(order.indexOf("sidebar")).toBe(1);
    }
  });

  /** Compact mode turned off under the card, until the page says it has landed. */
  it("lands: docked content, the card's view, until the page lets go", () => {
    const landing = state({
      sidebar: { width: 248, collapsed: false, overlay: true },
    });
    const docked = state({ sidebar: { width: 248, collapsed: false } });
    expect(surfaceRect({ windowSize: WINDOW, state: landing })).toEqual(
      surfaceRect({ windowSize: WINDOW, state: docked }),
    );
    expect(surfaceRect({ windowSize: WINDOW, state: landing }).x).toBe(248);
    expect(sidebarRect({ windowSize: WINDOW, state: landing }).width).toBe(
      248 + shadow,
    );
    expect(sidebarRect({ windowSize: WINDOW, state: docked }).width).toBe(248);
  });

  it("is the rail's own rectangle, grown", () => {
    const rail = sidebarRect({
      windowSize: WINDOW,
      state: state({ sidebar: { width: 248, collapsed: true } }),
    });
    const card = sidebarRect({ windowSize: WINDOW, state: floating() });
    expect({ x: card.x, y: card.y, height: card.height }).toEqual({
      x: rail.x,
      y: rail.y,
      height: rail.height,
    });
  });

  it("is held by a cursor on the card or on its tooltip, and nowhere else", () => {
    const tooltip: TooltipPlacement = {
      anchor: { x: 8, y: 100, width: 232, height: 26 },
      size: { width: 200, height: 60 },
    };
    const holds = (x: number, y: number, raised = tooltip) =>
      sidebarOverlayHolds(
        { x, y },
        { windowSize: WINDOW, state: floating() },
        raised,
      );
    expect(holds(10, 300)).toBe(true);
    expect(holds(247, 300)).toBe(true);
    // The shadow's room.
    expect(holds(248 + shadow / 2, 300)).toBe(false);
    // The tooltip's box.
    const box = tooltipRect(WINDOW, tooltip, 248);
    expect(box.x).toBeGreaterThan(248);
    expect(holds(box.x + 5, box.y + 5)).toBe(true);
    expect(
      sidebarOverlayHolds(
        { x: box.x + 5, y: box.y + 5 },
        { windowSize: WINDOW, state: floating() },
        undefined,
      ),
    ).toBe(false);
    expect(holds(800, 300)).toBe(false);
    // The window's band, above the card.
    expect(holds(10, 10)).toBe(false);
  });

  it("is never wider than the window", () => {
    const narrow = { width: 200, height: 600 };
    expect(sidebarRect({ windowSize: narrow, state: floating() }).width).toBe(
      200,
    );
  });
});

describe("a tooltip beside the Sidebar, never over its rows", () => {
  /** An Issue mark half way along a row: 20 wide at x 150, the row at y 140. */
  const mark: TooltipPlacement = {
    anchor: { x: 150, y: 140, width: 20, height: 26 },
    size: { width: 240, height: 64 },
  };
  const placed = (sidebar: LayoutState["sidebar"], size = WINDOW) => {
    const at = state({ sidebar });
    const edge = sidebarTrailingEdge({ windowSize: size, state: at });
    return { rect: tooltipRect(size, mark, edge), edge };
  };

  it("starts past the docked column, level with the row", () => {
    const { rect, edge } = placed({ width: 248, collapsed: false });
    expect(edge).toBe(248);
    expect(rect.x).toBe(248 + 6);
    expect(rect.y).toBe(140);
  });

  it("starts past the floating card, at the card's full width", () => {
    const { rect, edge } = placed({
      width: 300,
      collapsed: true,
      overlay: true,
    });
    expect(edge).toBe(300);
    expect(rect.x).toBe(306);
    expect(rect.y).toBe(140);
  });

  it("starts past the rail, and past its own mark", () => {
    const rail = placed({ width: 248, collapsed: true });
    expect(rail.edge).toBe(40);
    // The mark is further right than the rail here.
    expect(rail.rect.x).toBe(150 + 20 + 6);
    const glyph = tooltipRect(
      WINDOW,
      {
        anchor: { x: 12, y: 100, width: 16, height: 26 },
        size: { width: 240, height: 64 },
      },
      sidebarTrailingEdge({
        windowSize: WINDOW,
        state: state({ sidebar: { width: 248, collapsed: true } }),
      }),
    );
    expect(glyph.x).toBe(40 + 6);
  });

  it("never flips back over the rows; only the window's edge clamps it", () => {
    const narrow = { width: 420, height: 600 };
    const { rect } = placed({ width: 248, collapsed: false }, narrow);
    // No room past the column.
    expect(rect.x).toBe(420 - 240 - 4);
    expect(rect.x).toBeGreaterThan(150 - 240);
  });

  it("ends a box too wide against the window's edge, never larger than it", () => {
    const at = (size: TooltipPlacement["size"]) =>
      tooltipRect(WINDOW, { ...mark, size }, 248);
    const wide = { width: WINDOW.width - 20, height: 40 };
    expect(at(wide)).toEqual({ x: 16, y: 140, ...wide });
    expect(at({ width: 4000, height: 3000 })).toEqual({
      x: 0,
      y: 0,
      ...WINDOW,
    });
  });

  it("moves up, and only up, at the foot of the window", () => {
    const low: TooltipPlacement = {
      ...mark,
      anchor: { ...mark.anchor, y: 880 },
    };
    const rect = tooltipRect(
      WINDOW,
      low,
      sidebarTrailingEdge({ windowSize: WINDOW, state: state() }),
    );
    expect(rect.y).toBe(900 - 64 - 4);
  });
});

describe("a Workspace's tree: its own UI, and each page at its live place", () => {
  // Two terminals side by side on tab 1, a browser on tab 2 also shown,
  // dimmed, at a place on tab 1 under them.
  const web = (pane: string) => ({ id: aPaneId(pane), pageId: WEB });
  const shown = (pane: string) => ({
    kind: "page",
    workspaceId: "wa",
    paneId: pane,
    page: {
      id: pageOfPane(pane),
      content: { kind: "terminal", ptyId: ptyOfPane(pane) },
    },
  });
  const base = split(single(t("t1")), aPaneId("t1"), "right", t("t2"), {
    focus: false,
  });
  const tabbed = newTab(base, web("p1"), false);
  const layout = split(tabbed, aPaneId("t1"), "down", web("p2"), {
    focus: false,
  });
  const withTree = (
    tree: WorkspaceLayout,
    more: Partial<LayoutInput> = {},
  ): LayoutInput =>
    input({
      trees: [
        {
          editorKey: "/a",
          workspaceId: aWorkspaceId("wa"),
          ...laidWith(tree, { [WEB]: BROWSER }),
        },
      ],
      ...more,
    });
  const pages = (children: ReturnType<typeof windowRegions>) =>
    children.filter((one) => one.identity.kind === "page");

  it("lays each page at its live place, under the strip, by the one placement", () => {
    const children = windowRegions(withTree(layout));
    const treeRegion = children.find((one) => one.identity.kind === "tree")!;
    expect(treeRegion.visible).toBe(true);
    const places = treePanes(layout, treeRegion.rect);
    const drawn = pages(children);
    // The browser's once, at its live place.
    expect(drawn.map((one) => one.identity)).toEqual([
      shown("t1"),
      shown("t2"),
      {
        kind: "page",
        workspaceId: "wa",
        paneId: "p2",
        page: { id: WEB, content: BROWSER },
      },
    ]);
    const [t1, t2, browser] = drawn;
    // The browser was given its rendering last at p2, on the tab on screen.
    expect(browser!.rect).toEqual(places[0]!.panes.get(aPaneId("p2")));
    expect(browser!.visible).toBe(true);
    expect(t1!.rect).toEqual(places[0]!.panes.get(aPaneId("t1")));
    expect(t1!.rect.y).toBe(treeRegion.rect.y + TAB_STRIP_HEIGHT);
    expect(t1!.rect.x).toBe(treeRegion.rect.x + PANE_INSET);
    expect(t2!.rect.x).toBe(t1!.rect.x + t1!.rect.width + PANE_SEAM);
    expect(t2!.rect.x + t2!.rect.width).toBe(
      treeRegion.rect.x + treeRegion.rect.width - PANE_INSET,
    );
    for (const one of [t1!, t2!])
      expect(one.rect.y + one.rect.height).toBeLessThanOrEqual(
        treeRegion.rect.y + treeRegion.rect.height - PANE_INSET,
      );
    expect(t2!.visible).toBe(true);
  });

  it("keeps a page on another tab hidden, at its place there", () => {
    // Shown by no pane of the tab on screen.
    const children = windowRegions(withTree(tabbed));
    const treeRect = children.find((one) => one.identity.kind === "tree")!.rect;
    const browser = pages(children).find(
      (one) =>
        one.identity.kind === "page" &&
        one.identity.page.content.kind === "browser",
    )!;
    expect(browser.visible).toBe(false);
    expect(browser.rect).toEqual(
      treePanes(tabbed, treeRect)[1]!.panes.get(aPaneId("p1")),
    );
    // Given last to a pane in another tab.
    const still = pages(
      windowRegions(withTree(takeRendering(layout, aPaneId("p1")))),
    );
    expect(
      still.find(
        (one) =>
          one.identity.kind === "page" &&
          one.identity.page.content.kind === "browser",
      )!.visible,
    ).toBe(true);
  });

  it("shows only the zoomed place's page", () => {
    const children = windowRegions(withTree(zoom(layout, aPaneId("t2"))));
    const visible = pages(children)
      .filter((one) => one.visible)
      .map((one) => one.identity.kind === "page" && one.identity.page.id);
    expect(visible).toEqual([pageOfPane("t2")]);
  });

  it("follows a seam being dragged", () => {
    const treeRect = windowRegions(withTree(base)).find(
      (one) => one.identity.kind === "tree",
    )!.rect;
    const room = treeRect.width - 2 * PANE_INSET - PANE_SEAM;
    const children = windowRegions(
      withTree(base, {
        dividing: {
          workspaceId: aWorkspaceId("wa"),
          splitId: splitIn(base, 0),
          sizes: [300, room - 300],
        },
      }),
    );
    expect(pages(children)[0]!.rect.width).toBe(300);
  });

  it("tells main the sizes a dragged seam was drawn with, a fixed pane leaving the others their least", () => {
    const rect = { x: 0, y: 0, width: 1000 + 2 * PANE_INSET, height: 600 };
    const room = 1000 - PANE_SEAM;
    const asked = {
      workspaceId: aWorkspaceId("wa"),
      splitId: splitIn(base, 0),
      sizes: [880, room - 880],
    };
    // Nothing is fixed.
    expect(dividedSizes(base, rect, asked)).toEqual(asked.sizes);
    const [tab] = base.tabs;
    const root = tab!.root;
    if (root.kind !== "split") throw new Error("the tree is one split");
    const [first, ...others] = root.children;
    if (first!.node.kind !== "pane") throw new Error("its first is a pane");
    const fixed: WorkspaceLayout = {
      ...base,
      tabs: [
        {
          ...tab!,
          root: {
            ...root,
            children: [
              { ...first!, node: { ...first!.node, fixed: { width: 500 } } },
              ...others,
            ],
          },
        },
      ],
    };
    const left = [room - PANE_LEAST_WIDTH, PANE_LEAST_WIDTH];
    expect(dividedSizes(fixed, rect, asked)).toEqual(left);
    // Laid by those sizes.
    expect(dividedSizes(fixed, rect, { ...asked, sizes: left })).toEqual(left);
    // Gone from under the drag: main refuses it.
    expect(
      dividedSizes(fixed, rect, { ...asked, splitId: aSplitId("gone") }),
    ).toEqual(asked.sizes);
  });

  it("gives the keys to the page of the focused place, or to the tree at a placeholder", () => {
    expect(keyboardChild(withTree(base))).toEqual(shown("t1"));
    // Two panes of the tab on screen show the browser.
    const twice = split(layout, aPaneId("t2"), "down", web("p3"), {
      focus: false,
    });
    const atPlaceholder = focus(twice, aPaneId("p2"));
    expect(keyboardChild(withTree(atPlaceholder))).toEqual({
      kind: "tree",
      editorKey: "/a",
    });
  });
});

describe("the status bar", () => {
  const state = (surface: LayoutState["surface"]): LayoutState => ({
    titleBar: "shown",
    sidebar: { width: 240, collapsed: false },
    surface,
    keyboard: "editor",
  });
  const size = { width: 1200, height: 800 };
  const layout = split(single(t("a")), aPaneId("a"), "right", t("t"), {
    focus: true,
  });
  const input = (keyboard: LayoutState["keyboard"], picker = false) => ({
    windowSize: size,
    state: { ...state({ kind: "editor", editorKey: "k" }), keyboard },
    picker,
    trees: [
      {
        editorKey: "k",
        workspaceId: aWorkspaceId("w"),
        ...laidWith(layout, { [pageOfPane("a")]: EDITOR }),
      },
    ],
  });

  it("is 24 across the content area, centred between the cards' bottom and the window's, whatever is shown", () => {
    for (const surface of [
      { kind: "editor", editorKey: "k" },
      { kind: "agent" },
      { kind: "none" },
    ] as const) {
      const content = surfaceRect({ windowSize: size, state: state(surface) });
      const bar = statusBarRect({ windowSize: size, state: state(surface) });
      expect(bar).toEqual({
        x: content.x,
        y: size.height - STATUS_BAR_HEIGHT - PANE_INSET / 2,
        width: content.width,
        height: STATUS_BAR_HEIGHT,
      });
      // The lowest card ends the gap above the content area's foot.
      const cards = content.y + content.height - PANE_INSET;
      expect(bar.y - cards).toBe(size.height - (bar.y + bar.height));
    }
  });

  it("shows the top page of the pane with the keys, and keeps it while the Sidebar or a picker has them", () => {
    expect(statusPage(input("editor"))).toBe(`page:${pageOfPane("t")}`);
    expect(statusPage(input("sidebar"))).toBe(`page:${pageOfPane("t")}`);
    expect(statusPage(input("editor", true))).toBe(`page:${pageOfPane("t")}`);
    expect(
      statusPage({
        windowSize: size,
        state: state({ kind: "none" }),
        picker: false,
      }),
    ).toBeUndefined();
  });

  it("lays every pane's card to end the gap above the bar: 32 from the window's edge", () => {
    const rect = surfaceRect({
      windowSize: size,
      state: state({ kind: "editor", editorKey: "k" }),
    });
    const panes = treePanes(layout, rect)[0]!.panes;
    for (const one of panes.values())
      expect(size.height - (one.y + one.height)).toBe(
        STATUS_BAR_HEIGHT + PANE_INSET,
      );
  });
});

it("counts in the sizes the pages draw: its numbers are tokens.css's", () => {
  const tokens = readFileSync(
    new URL("../shell/styles/tokens.css", import.meta.url),
    "utf8",
  );
  const size = (name: string): number => {
    const value = new RegExp(`^\\s*${name}:\\s*([^;]+);`, "mu").exec(
      tokens,
    )?.[1];
    const other = /^var\((--[\w-]+)\)$/u.exec(value ?? "")?.[1];
    return other === undefined ? Number.parseFloat(value ?? "") : size(other);
  };
  expect({
    inset: PANE_INSET,
    strip: TAB_STRIP_HEIGHT,
    status: STATUS_BAR_HEIGHT,
    railMargin: SIDEBAR_RAIL_MARGIN,
    icon: ICON_SIZE,
  }).toEqual({
    inset: size("--inset"),
    strip: size("--strip-height"),
    status: size("--statusline-height"),
    railMargin: size("--space-3"),
    icon: size("--icon-size"),
  });
});
