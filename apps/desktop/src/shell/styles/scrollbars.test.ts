/*
 * One scrollbar for every page DevHub draws.
 *
 * The thin thumb is written once, in `styles/tokens.css`, which every page
 * imports; no other stylesheet draws a scrollbar of its own, so a new panel
 * that scrolls gets the same one without asking.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readSheet } from "../../../test/sheet";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

const read = (relative: string): string => readSheet(join(SRC, relative));

/** Every page's entry: the window's one document, and each other window's. */
const PAGES = [
  "shell/start.ts",
  "settings/SettingsApp.tsx",
  "taskManager/TaskManagerApp.tsx",
  "tokenManager/TokenManagerApp.tsx",
] as const;

function stylesheets(directory: string): readonly string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return stylesheets(path);
    return name.endsWith(".css") ? [path] : [];
  });
}

describe("scrollbars", () => {
  it("are drawn by the one stylesheet every page imports", () => {
    for (const page of PAGES) {
      expect(read(page), page).toMatch(/^import "[^"]*styles\/tokens\.css";$/m);
    }
  });

  it("are a thin thumb with no track, wider under the pointer", () => {
    const tokens = read("shell/styles/tokens.css");
    const rule = (selector: string) =>
      new RegExp(`\\n${selector.replaceAll(":", "\\:")} \\{([^}]*)\\}`).exec(
        tokens,
      )?.[1] ?? "";
    // The bar's room is the inset: a list that keeps it is as far from its
    // trailing edge as from its leading one.
    expect(rule("::-webkit-scrollbar")).toMatch(/width:\s*var\(--inset\)/);
    expect(rule("::-webkit-scrollbar-thumb")).toMatch(
      /border:\s*2px solid transparent/,
    );
    expect(rule("::-webkit-scrollbar-thumb:hover")).toMatch(
      /border-width:\s*1px/,
    );
    // Monaco's slider is the same thumb, by the same two rules.
    expect(tokens).toMatch(/> \.slider,\n::-webkit-scrollbar-thumb \{/);
    expect(tokens).toMatch(
      /\.slider\.active\),\n::-webkit-scrollbar-thumb:hover \{/,
    );
  });

  /*
   * Compact mode's rail is one 26px entry in a 40px pane: a kept 10px gutter
   * left its rows 16px, and the bar stood over the trailing half of every
   * mark. The rail draws no bar (the pointer on it grows it into the floating
   * Sidebar, which has one), and keeps no room for it.
   */
  it("are not drawn in compact mode's rail, which has no room for one", () => {
    const tokens = read("shell/styles/tokens.css");
    const rail = '.sidebar[data-collapsed="true"] .sidebar-scroll-region';
    expect(tokens).toContain(`\n${rail} {\n  scrollbar-width: none;\n}`);
    expect(tokens).toContain(
      `\n${rail}::-webkit-scrollbar {\n  display: none;\n}`,
    );
  });

  /*
   * A drawn bar takes its 8px; a list that grew past its box narrowed by
   * that much the moment it did, and what was right-aligned in it stepped
   * left. Every list that can grow keeps the room (docs/motion.md).
   */
  it("keep their room in every list that can grow", () => {
    const lists: readonly (readonly [string, string])[] = [
      ["shell/styles/shell.css", ".sidebar-scroll-region"],
      ["shell/styles/macos.css", ".mac-list"],
      ["shell/styles/macos.css", ".picker-aside"],
      ["shell/agents/orchestrator.css", ".orchestrator-graph"],
      ["shell/agents/orchestrator.css", ".orchestrator-thread"],
      ["shell/conversation/conversation.css", ".conversation-scroll"],
      ["shell/conversation/conversation.css", ".conversation-background-list"],
      ["settings/settings.css", ".sf-form"],
      ["settings/settings.css", ".sf-list"],
      ["settings/settings.css", ".sf-detail"],
      ["taskManager/taskManager.css", ".tm-table"],
    ];
    for (const [file, selector] of lists) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const body = new RegExp(`\\n${escaped} \\{([^}]*)\\}`).exec(
        read(file),
      )?.[1];
      expect(body, `${file} ${selector}`).toMatch(/scrollbar-gutter:\s*stable/);
    }
  });

  it("are drawn nowhere else", () => {
    for (const path of stylesheets(SRC)) {
      if (path.endsWith(join("styles", "tokens.css"))) continue;
      expect(readFileSync(path, "utf8"), path).not.toMatch(
        /::-webkit-scrollbar|scrollbar-width|scrollbar-color/,
      );
    }
  });
});
