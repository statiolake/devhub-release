/**
 * The two chromes (`appearance.title_bar`), as the page's stylesheets draw
 * them: two answers that stay two answers, and neither of them "the other one
 * with a rule missing".
 */

import { titleBarShown } from "./appearance";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readSheet } from "../../test/sheet";

const shell = readSheet("src/shell/styles/shell.css");
const tokens = readFileSync("src/shell/styles/tokens.css", "utf8");
const appShell = readFileSync("src/shell/AppShell.tsx", "utf8");

/** What one selector declares a custom property to be, verbatim. */
function declared(selector: string, property: string): string | undefined {
  const block = tokens.slice(tokens.indexOf(`${selector} {`));
  const body = block.slice(0, block.indexOf("\n}"));
  const match = new RegExp(`\\n\\s*${property}:\\s*([^;]+);`).exec(body);
  return match?.[1].replace(/\s+/g, " ").trim();
}

describe("the window's two chromes", () => {
  it("is stamped on the root, and is a bar DevHub draws when nothing says otherwise", () => {
    expect(appShell).toContain("titleBar: titleBarShown(");
    expect(titleBarShown({})).toBe("shown");
    expect(appShell).toContain("data-title-bar={view.titleBar}");
  });

  it("puts the bar above both the Sidebar and the content area", () => {
    // Order in the flow *is* the geometry: nothing measures or offsets
    // anything.
    expect(appShell.indexOf("<TitleBar")).toBeGreaterThan(0);
    expect(appShell.indexOf("<TitleBar")).toBeLessThan(
      appShell.indexOf('<div className="app-shell-content">'),
    );
  });

  it("draws the bar, and no band on the Sidebar, with one", () => {
    expect(
      declared('.app-shell[data-title-bar="shown"]', "--titlebar-bar"),
    ).toBe("var(--titlebar-height)");
  });

  it("draws no bar, and a drag strip of its own instead, with none", () => {
    expect(
      declared('.app-shell[data-title-bar="hidden"]', "--titlebar-bar"),
    ).toBe("0px");
  });

  it("gives the bar the height the lights are placed for, and the room they take", () => {
    // Main places the lights by them and serves both with the page: a
    // declaration here would be a second bar height the lights were not centred
    // in.
    expect(tokens).not.toMatch(/--titlebar-height:/);
    expect(tokens).not.toMatch(/--traffic-light-span:/);
    expect(shell).toContain("height: var(--titlebar-bar);");
    expect(shell).toContain(
      "padding-left: calc(var(--traffic-light-span) + var(--space-2));",
    );
  });

  it("centres the name in the window, between two ends as wide as each other", () => {
    expect(tokens).not.toContain("--titlebar-controls-inset");
    const bar = /\.title-bar \{([^}]*)\}/s.exec(shell)?.[1] ?? "";
    const columns = /grid-template-columns:([^;]*);/s.exec(bar)?.[1];
    expect(columns?.replace(/\s+/g, " ").trim()).toBe(
      "minmax(var(--title-bar-end), 1fr) minmax(0, auto) minmax(var(--title-bar-end), 1fr)",
    );
    // The ends are the only thing inside the bar: a padding would be one
    // side's, and move the centre.
    expect(bar).not.toMatch(/padding/);
    expect(shell).toMatch(
      /\.title-bar-name \{[^}]*min-width: 0;[^}]*overflow: hidden;/s,
    );
    expect(shell).toMatch(
      /\.title-bar-name-head,\s*\.title-bar-name-tail \{[^}]*overflow: hidden;[^}]*min-width: 0;[^}]*text-overflow: ellipsis;/s,
    );
    expect(shell).not.toMatch(/\.title-bar-name \{[^}]*position: absolute/s);
    // The bell never gives way; Keep awake gives its word up.
    expect(shell).toMatch(/\.title-bar-trailing > \* \{[^}]*flex: none;/s);
    expect(shell).toMatch(
      /\.title-bar-keep-awake \{[^}]*flex: 0 1 auto;[^}]*min-width: var\(--control-height\);/s,
    );
  });

  it("makes the bar the handle, and its one control not part of it", () => {
    expect(shell).toMatch(/\.title-bar \{[^}]*-webkit-app-region: drag;/s);
    expect(shell).toMatch(
      /\.title-bar-button \{[^}]*-webkit-app-region: no-drag;/s,
    );
    // The name is not a control, but it must not swallow the drag either.
    expect(shell).toMatch(/\.title-bar-name \{[^}]*pointer-events: none;/s);
  });

  it("takes the bar out of the page entirely in the other chrome", () => {
    expect(shell).toContain(`.app-shell[data-title-bar="hidden"] .title-bar {
  display: none;
}`);
  });

  it("gives the bar the Sidebar's surface, by the Sidebar's own rule", () => {
    // Written the same way, so the two cannot come apart.
    expect(shell).toMatch(/\.title-bar \{[^}]*background: transparent;/s);
    expect(shell).toContain(`:root[data-window-material="none"] .title-bar {
  background: var(--chrome);
}`);
    expect(shell).toContain(`@media (prefers-reduced-transparency: reduce) {
  .title-bar {
    background: var(--chrome);
  }
}`);
  });

  it("draws no line under the bar: the window is one chrome with cards on it", () => {
    expect(shell).not.toMatch(
      /\.app-shell-content \.surface \{[^}]*border-top:/s,
    );
    expect(shell).not.toMatch(/\.title-bar \{[^}]*border-(bottom|top):/s);
    expect(shell).not.toMatch(/\.title-bar \{[^}]*box-shadow:/s);
    expect(shell).not.toMatch(/\.title-bar \{[^}]*border-radius:/s);
  });

  it("collapses the Sidebar to its glyph column with a bar, and to the lights without one", () => {
    // A glyph with a step on each side.
    const step = Number(/--space-3: (\d+)px;/.exec(tokens)?.[1]);
    const glyph = Number(/--icon-size: (\d+)px;/.exec(tokens)?.[1]);
    expect([step, glyph]).toEqual([12, 16]);
    expect(glyph + 2 * step).toBe(40);
    expect(
      declared(
        '.app-shell[data-title-bar="shown"]',
        "--sidebar-rail-collapsed-width",
      ),
    ).toBe("calc(var(--icon-size) + 2 * var(--space-3))");
    expect(
      declared(
        '.app-shell[data-title-bar="hidden"]',
        "--sidebar-rail-collapsed-width",
      ),
    ).toBe("var(--traffic-light-span)");
  });

  it("leaves the rail reading one token, whichever chrome it is in", () => {
    expect(shell).toContain(`.sidebar[data-collapsed="true"] {
  width: var(--sidebar-rail-collapsed-width);
  flex-basis: var(--sidebar-rail-collapsed-width);
}`);
  });

  it("keeps the drag region on the window's own page, in both chromes", () => {
    expect(shell).toContain(
      `.app-shell[data-title-bar="hidden"] .window-drag-strip {`,
    );
    expect(shell).toMatch(
      /\.app-shell\[data-title-bar="hidden"\] \.window-drag-strip \{[^}]*-webkit-app-region: drag;/s,
    );
    expect(appShell).toContain('<div className="window-drag-strip"');
    expect(shell).not.toMatch(
      /\.sidebar[^{]*\{[^}]*-webkit-app-region: drag;/s,
    );
  });

  it("names neither chrome's geometry at the root, where it could apply to both", () => {
    const root = tokens.slice(tokens.indexOf(":root {"));
    const body = root.slice(0, root.indexOf("\n}"));
    expect(body).not.toContain("--sidebar-rail-collapsed-width:");
    expect(body).not.toContain("--titlebar-bar:");
  });
});
