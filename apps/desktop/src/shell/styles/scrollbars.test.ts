/*
 * One scrollbar for every page DevHub draws (`docs/design-language.md`,
 * "Scrolling").
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readSheet, stylesheets } from "../../../test/sheet";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

const read = (relative: string): string => readSheet(join(SRC, relative));

/** The window's one document, and each other window's. */
const PAGES = [
  "shell/start.ts",
  "settings/SettingsApp.tsx",
  "taskManager/TaskManagerApp.tsx",
  "tokenManager/TokenManagerApp.tsx",
] as const;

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
    expect(rule("::-webkit-scrollbar")).toMatch(/width:\s*var\(--inset\)/);
    expect(rule("::-webkit-scrollbar-thumb")).toMatch(
      /border:\s*2px solid transparent/,
    );
    expect(rule("::-webkit-scrollbar-thumb:hover")).toMatch(
      /border-width:\s*1px/,
    );
    expect(tokens).toMatch(/> \.slider,\n::-webkit-scrollbar-thumb \{/);
    expect(tokens).toMatch(
      /\.slider\.active\),\n::-webkit-scrollbar-thumb:hover \{/,
    );
  });

  it("are not drawn in compact mode's rail, which has no room for one", () => {
    const tokens = read("shell/styles/tokens.css");
    const rail = '.sidebar[data-collapsed="true"] .sidebar-scroll-region';
    expect(tokens).toContain(`\n${rail} {\n  scrollbar-width: none;\n}`);
    expect(tokens).toContain(
      `\n${rail}::-webkit-scrollbar {\n  display: none;\n}`,
    );
  });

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
