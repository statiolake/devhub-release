import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isTestSupport } from "../../model/testSupport.testKit";

/*
 * While anything is shown in the float layer, every browser page is a
 * still (`floats.ts`), so a float drawn anywhere else hides behind a live
 * page. What makes a thing a float is its tier: every rule of the
 * document's stylesheets that sets a popup's tier (`--z-pane-popover` and
 * up, but `--z-status-bar`, the bar's own) is written for the layer
 * (`:where(#floats) …`), so a float mounted outside it is not drawn at its
 * tier at all. The exceptions say where they are instead.
 */

const FLOAT_TIER =
  /z-index:\s*var\(--z-(pane-popover|pane-menu|status-bar-popover|sidebar|sheet|toast|tooltip)\)/u;

/** How a rule written for the layer starts. */
const IN_LAYER = ":where(#floats) ";

/**
 * Not in the layer, and why:
 * - the notices stand beside the live pages, so a page the person works
 *   in is never a still for one (`toasts/besidePages.ts`); where no room is
 *   left, the stack itself is moved into the layer (`ToastStack.tsx`);
 * - the Sidebar is a region, never moved: the pages are stills while it
 *   is lifted over them (`ShellDocument.tsx`, `lifted`);
 * - the handles offered over a group's field are in the group's own pane,
 *   whose region clips them (`.region`, `document.css`), as a conversation's
 *   are in theirs.
 */
const BESIDE = [
  ".toast-stack",
  '.region[data-region="sidebar"]',
  ".group-offers",
];

/**
 * The surfaces drawn inside one frame: a float of theirs (`position:
 * absolute`) is clipped by its region to that frame and never reaches
 * another pane's page. A float of a surface that spans frames (a tree, an
 * Editor's page) or is in none (the status bar, a sheet) is the window's.
 */
const IN_FRAME = [
  "src/shell/conversation/composer.css",
  "src/shell/conversation/settingPicker.css",
  "src/shell/agents/smartButtons.css",
  "src/shell/agents/taskPage.css",
  "src/shell/agents/taskPopover.css",
];

function stylesheets(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return stylesheets(path);
    return name.endsWith(".css") ? [path] : [];
  });
}

interface Rule {
  readonly file: string;
  readonly selector: string;
  readonly body: string;
}

/** Every rule of the document's stylesheets at a float's tier. */
function floatRules(): Rule[] {
  const found: Rule[] = [];
  for (const file of [
    ...stylesheets("src/shell"),
    ...stylesheets("src/editor/page"),
  ]) {
    const css = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
    for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
      if (!FLOAT_TIER.test(body!)) continue;
      for (const selector of selectors!.split(","))
        found.push({
          file,
          selector: selector.split(/\s+/u).filter(Boolean).join(" "),
          body: body!,
        });
    }
  }
  return found;
}

describe("a float of the window's", () => {
  it("has its tier only in the float layer", () => {
    const rules = floatRules();
    expect(rules.length).toBeGreaterThan(0);
    expect(
      rules
        .filter(({ selector }) => !selector.startsWith(IN_LAYER))
        .filter(({ selector }) => !BESIDE.includes(selector))
        .filter(
          ({ file, body }) =>
            !(IN_FRAME.includes(file) && /position:\s*absolute;/u.test(body)),
        )
        .map(({ file, selector }) => `${selector} (${file})`),
    ).toEqual([]);
  });

  it("is placed by its own rule, and given only its tier by the layer's", () => {
    for (const { selector, body } of floatRules().filter((rule) =>
      rule.selector.startsWith(IN_LAYER),
    ))
      expect(body.trim(), selector).toMatch(/^z-index: var\(--z-[a-z-]+\);$/u);
  });

  it("is given a tier by a script only where it is put in the layer", () => {
    const scripts = (directory: string): string[] =>
      readdirSync(directory).flatMap((name) => {
        const path = join(directory, name);
        if (statSync(path).isDirectory()) return scripts(path);
        return /\.tsx?$/u.test(name) && !isTestSupport(name) ? [path] : [];
      });
    const tier =
      /var\(--z-(pane-popover|pane-menu|status-bar-popover|sidebar|sheet|toast|tooltip)\)/u;
    const setting = [
      ...scripts("src/shell"),
      ...scripts("src/editor/page"),
    ].filter((path) => tier.test(readFileSync(path, "utf8")));
    expect(setting.length).toBeGreaterThan(0);
    for (const path of setting)
      expect(readFileSync(path, "utf8"), path).toContain("floatLayer(");
  });

  it("is Monaco's too: its layout service, which its context views (a menu, a hover) are shown in, is a box of the layer", () => {
    // Monaco draws a context view in the focused editor's box, or the
    // body, by default: clipped to a frame, or under a browser page.
    // `monaco/load.ts`, the one place Monaco is configured, gives it the
    // layer before any of its services is made, and says it if one was.
    const load = readFileSync("src/editor/monaco/load.ts", "utf8");
    const services = /StandaloneServices\.initialize\(\{([^}]*)\}\);/u.exec(
      load,
    )?.[1];
    expect(services).toContain("[String(ILayoutService)]: floatsLayout");
    expect(services).toContain(
      "[String(IContextViewService)]: new SyncDescriptor(ContextViewService)",
    );
    expect(load).toMatch(
      /if \(StandaloneServices\.get\(ILayoutService\) !== floatsLayout\)\s*throw/u,
    );
    expect(load).toContain("const layer = floatLayer(document);");
    // Its box has its tier only in the layer, like every float's.
    expect(floatRules().map(({ selector }) => selector)).toContain(
      `${IN_LAYER}.devhub-monaco-floats`,
    );
  });

  it("keeps the layer out of the stacking order: it is a box of no size that isolates nothing", () => {
    const css = readFileSync("src/shell/window/floats.css", "utf8");
    const layer = /\n#floats \{([^}]*)\}/u.exec(css)?.[1] ?? "";
    expect(layer).toContain("width: 0;");
    expect(layer).toContain("height: 0;");
    expect(layer).not.toMatch(
      /z-index|isolation|transform|contain|opacity|filter|position: fixed/u,
    );
    // After the document's root, so a float is drawn over every region.
    const page = readFileSync("index.html", "utf8");
    expect(page.indexOf('<div id="floats">')).toBeGreaterThan(
      page.indexOf('<div id="root">'),
    );
  });
});
