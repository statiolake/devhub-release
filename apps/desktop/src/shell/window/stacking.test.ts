import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readSheet } from "../../../test/sheet";

/*
 * One document draws every region, and a region drawn later (the
 * Conversations region over a GUI orchestrator's pane, the Workspace's
 * terminal over the board's Terminal tab) paints over an earlier one. A
 * popup still shows whole over those regions because it sits in the one
 * stacking order (`tokens.css`) and no region isolates its content: what
 * main once did by lifting the popup's view over the others.
 */

function rule(file: string, selector: string): string {
  const css = readSheet(file);
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const found = new RegExp(`(?:^|\\n)${escaped}\\s*\\{[^}]*\\}`, "u").exec(css);
  if (found === null) throw new Error(`${selector} is not in ${file}`);
  return found[0];
}

/*
 * The popups drawn in a frame: clipped by their region to it, over what
 * the region draws. A float of the window's is in the float layer, and its
 * tier only there (`floats.test.ts`).
 */
const POPUPS: readonly (readonly [string, string, string])[] = [
  [
    "src/shell/agents/orchestrator.css",
    ".orchestrator-graph-popover",
    "pane-popover",
  ],
  [
    "src/shell/agents/orchestrator.css",
    ".orchestrator-request-composer",
    "pane-menu",
  ],
  ["src/shell/agents/smartButtons.css", ".smart-buttons-menu", "pane-menu"],
  [
    "src/shell/conversation/conversation.css",
    ".conversation-setting-menu",
    "pane-menu",
  ],
];

describe("a popup over the regions drawn over its own", () => {
  it.each(POPUPS)("%s %s is positioned at its tier", (file, selector, tier) => {
    const body = rule(file, selector);
    expect(body).toMatch(/position:\s*absolute;/u);
    expect(body).toContain(`z-index: var(--z-${tier});`);
  });

  it("is not trapped by its region: a region makes no stacking context", () => {
    const body = rule("src/shell/window/document.css", ".region");
    expect(body).not.toMatch(
      /z-index|isolation|transform|contain|opacity|filter/u,
    );
  });
});

describe("what is over a browser's page", () => {
  it("is never the shell region's ground: it lies under the pages, and its layout box takes no pointer", () => {
    expect(rule("src/shell/styles/shell.css", ".surface:empty")).toContain(
      "z-index: var(--z-behind);",
    );
    expect(rule("src/shell/styles/shell.css", ".app-shell-content")).toContain(
      "pointer-events: none;",
    );
    // What it draws for the person takes the pointer back, and is not under
    // the window's own boxes, where no press would reach it.
    const says = rule("src/shell/styles/shell.css", ".surface");
    expect(says).toContain("pointer-events: auto;");
    expect(says).not.toContain("z-index");
    const tokens = readFileSync("src/shell/styles/tokens.css", "utf8");
    const tier = (name: string) =>
      Number(new RegExp(`--z-${name}: (-?\\d+);`, "u").exec(tokens)?.[1]);
    // The ground under a page's still (z auto).
    expect(tier("behind")).toBeLessThan(0);
  });

  it("is never a tree's ground: the tree, a browser's pane and the Editor's region paint nothing under their places and take no pointer there, and what they draw takes it back", () => {
    const passThrough = rule(
      "src/shell/window/document.css",
      `.region[data-region="tree"],\n.region[data-region="page"][data-of="browser"],\n.region[data-region="editor"]`,
    );
    expect(passThrough).toContain("pointer-events: none;");
    // A pane is a card: its page paints the card's ground, and a browser's
    // pane takes that back (below), by a rule that is the more specific one.
    // What is inside the card paints no ground of its own under a place.
    expect(rule("src/shell/pane/panePage.css", ".pane-body")).not.toContain(
      "background",
    );
    expect(
      rule("src/shell/pane/panePage.css", `.pane-page[data-of="browser"]`),
    ).toContain("background: transparent;");
    expect(
      rule(
        "src/shell/pane/panePage.css",
        ".pane-tree .devhub-tabs,\n.pane-placeholder,\n.pane-border,\n.pane-handle",
      ),
    ).toContain("pointer-events: auto;");
    expect(
      rule("src/shell/pageHost/pageHost.css", ".browser-pane"),
    ).not.toContain("background");
    // The Editor's page over the tree: the pointer through. What it draws
    // over the places is in the float layer (`floats.ts`).
    expect(rule("src/editor/page/editor.css", ".devhub-editor-root")).toContain(
      "pointer-events: none;",
    );
  });

  it("is never the window's drag band on macOS: a shown region's empty cover says no-drag", () => {
    expect(
      rule(
        "src/shell/window/document.css",
        ".region:not([data-hidden]) > .region-no-drag",
      ),
    ).toContain("-webkit-app-region: no-drag;");
    const cover = rule("src/shell/window/document.css", ".region-no-drag");
    expect(cover).toContain("inset: 0;");
    expect(cover).toContain("pointer-events: none;");
  });

  /*
   * `-webkit-app-region` is inherited, and since Electron 44 a descendant's
   * unclipped box counts where its region clips it (electron/electron#55476):
   * a region that says it has every scrolled row it holds say it over the
   * title bar. So the one declaration a region makes is its cover's, and
   * the only others that say it at all are the shell region's band: the bar
   * and its controls (`titleBar.css`), and the strip (`layout.css`).
   */
  it("declares app-region on no region itself, only on its cover", () => {
    const declaring = (file: string): string[] => {
      const css = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
      return [...css.matchAll(/([^{}]+)\{([^}]*)\}/gu)]
        .filter((m) => m[2]?.includes("app-region") === true)
        .map((m) => (m[1] ?? "").trim());
    };
    expect(declaring("src/shell/window/document.css")).toEqual([
      ".region:not([data-hidden]) > .region-no-drag",
    ]);
    const sheets = readdirSync("src/shell", { recursive: true })
      .map(String)
      .filter((path) => path.endsWith(".css"))
      .filter((path) =>
        readFileSync(`src/shell/${path}`, "utf8").includes("app-region"),
      )
      .sort();
    const band = ["components/shell/titleBar.css", "styles/layout.css"];
    expect(sheets).toEqual([...band, "window/document.css"]);
    for (const selector of band.flatMap((one) => declaring(`src/shell/${one}`)))
      expect(selector).toMatch(/title-bar|window-drag-strip/u);
  });
});

describe("a pane's furniture over its page", () => {
  // The tree's own UI is drawn in a region under the pages' regions: what
  // it lays over a pane is at the chrome tier, over whatever the page
  // draws inside (an extension's page is a raised box, its headings
  // sticky), whatever the kind.
  it.each([".pane-edge", ".pane-dim", ".pane-handle"])(
    "%s is at the chrome tier",
    (selector) => {
      // Every rule of its own (`.pane-handle` is also in a list above).
      const css = readFileSync("src/shell/pane/panePage.css", "utf8");
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      const body = [
        ...css.matchAll(new RegExp(`\\n${escaped}\\s*\\{[^}]*\\}`, "gu")),
      ]
        .map((found) => found[0])
        .join("\n");
      expect(body).toMatch(/position:\s*absolute;/u);
      expect(body).toContain("z-index: var(--z-chrome);");
    },
  );

  it("no page draws at the chrome tier or over it but its floats", () => {
    const page = readFileSync("src/editor/page/extensionPage/page.css", "utf8");
    expect(page).not.toMatch(
      /z-index:\s*var\(--z-(chrome|pane-[a-z]+|status-bar[a-z-]*|sidebar)\)/u,
    );
  });
});

/*
 * The layers (`tokens.css`): the panes, then the status bar, then the
 * Sidebar, each popup in the layer of what opened it. A pane's popup is
 * never over the status bar or its card, and nothing but the window's
 * sheet, toasts and tooltip is over the Sidebar.
 */
describe("the layers: panes, then the status bar, then the Sidebar", () => {
  const tokens = readFileSync("src/shell/styles/tokens.css", "utf8");
  const tier = (name: string) =>
    Number(new RegExp(`--z-${name}: (-?\\d+);`, "u").exec(tokens)?.[1]);

  it("stacks them in that order, popups with their owner", () => {
    const order = [
      "chrome",
      "pane-popover",
      "pane-menu",
      "status-bar",
      "status-bar-popover",
      "sidebar",
      "toast",
      "sheet",
    ].map(tier);
    expect(order.every(Number.isFinite)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it.each([
    ["src/shell/statusBar/statusBar.css", ".status-bar", "status-bar"],
    [
      "src/shell/statusBar/statusBar.css",
      ":where(#floats) .status-bar-card",
      "status-bar-popover",
    ],
    [
      "src/shell/pageHost/pageHost.css",
      ":where(#floats) .browser-question",
      "pane-popover",
    ],
    [
      "src/shell/window/document.css",
      '.region[data-region="sidebar"]',
      "sidebar",
    ],
  ])("%s %s is in the %s layer", (file, selector, layer) => {
    expect(rule(file, selector)).toContain(`z-index: var(--z-${layer});`);
  });
});
