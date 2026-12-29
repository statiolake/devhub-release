// @vitest-environment jsdom

/**
 * DevHub's one monospace face is the terminal's.
 *
 * There is no second setting: `[appearance] terminal_font_family` is what
 * xterm draws with, and it is what every fixed-width line in DevHub's own
 * pages is set in — a GUI Agent's code blocks, diffs and command output
 * included. Every stylesheet reads `--font-mono`; the page sets it from the
 * appearance and keeps it current. What this pins is both halves: the variable
 * is fed from the setting, live, and no stylesheet names a monospace family of
 * its own that the setting would never reach.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AppAppearanceWire } from "../ipc/appShell";
import { APPEARANCE } from "../model/configTables/appearance";
import { applyMonoFont, applyMonoLeading, installMonoFont } from "./appearance";
import { measureFont } from "./grid/painter";
import { terminalFontStack } from "./terminal/theme";
import { isTestSupport } from "../model/testSupport.testKit";
import { readSheet } from "../../test/sheet";
import { shellBridgeOf } from "./bridge.testKit.js";

// Vitest runs from the package root, and the stylesheets are files, not
// modules a test can import.
const read = (path: string): string => readSheet(path);

function sources(directory: string, extensions: readonly string[]): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sources(path, extensions);
    return extensions.some((extension) => name.endsWith(extension))
      ? [path]
      : [];
  });
}

const mono = () =>
  document.documentElement.style.getPropertyValue("--font-mono");

function appearance(family: string, lineHeight = 1): AppAppearanceWire {
  return {
    terminalFontFamily: family,
    terminalFontSize: 13,
    terminalLineHeight: lineHeight,
  } as AppAppearanceWire;
}

const leading = () =>
  document.documentElement.style.getPropertyValue("--leading-code");

/** A page's bridge with the appearance on it, pushed by hand. */
function stubBridge(initial: AppAppearanceWire) {
  const listeners = new Set<(next: AppAppearanceWire) => void>();
  window.devhub = shellBridgeOf({
    onAppearance: (listener: (next: AppAppearanceWire) => void) => {
      listeners.add(listener);
      queueMicrotask(() => {
        if (listeners.has(listener)) listener(initial);
      });
      return () => listeners.delete(listener);
    },
  });
  return {
    push: (next: AppAppearanceWire) => {
      for (const listener of listeners) listener(next);
    },
    listening: () => listeners.size,
  };
}

afterEach(() => {
  document.documentElement.removeAttribute("style");
  delete window.devhub;
});

describe("the monospace family", () => {
  it("is the terminal's stack, the configured family first", () => {
    applyMonoFont(document.documentElement, "Example Mono");
    expect(mono()).toBe(terminalFontStack("Example Mono"));
    expect(mono().startsWith('"Example Mono"')).toBe(true);
  });

  it("is read from the appearance and follows every change to it", async () => {
    const bridge = stubBridge(appearance("Example Mono"));
    const dispose = installMonoFont(document);

    await expect.poll(mono).toBe(terminalFontStack("Example Mono"));

    bridge.push(appearance("Other Mono"));
    expect(mono()).toBe(terminalFontStack("Other Mono"));

    dispose();
    expect(bridge.listening()).toBe(0);
  });

  it("is installed on every page that draws monospace text from the appearance", () => {
    // One document draws every part of the window that does.
    expect(read("src/shell/main.tsx")).toMatch(
      /^installMonoFont\(document\);$/m,
    );
    // Settings is its own window with its own config: it applies the family
    // DevHub is on from its snapshot (see `settings/fontField.test.tsx`).
    expect(read("src/settings/SettingsApp.tsx")).toContain(
      "applyMonoFont(document.documentElement, monoFamily)",
    );
  });

  it("is declared at the default setting's stack before a page is told", () => {
    const tokens = read("src/shell/styles/tokens.css");
    const declared = /\n\s*--font-mono:\s*([^;]+);/.exec(tokens)?.[1];
    expect(declared).toBe(
      terminalFontStack(APPEARANCE.keys.terminal_font_family.default),
    );
  });

  it("is the only monospace family any DevHub stylesheet names", () => {
    for (const path of sources("src", [".css"])) {
      // Declarations, not the prose around them.
      const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const [, value] of css.matchAll(/font-family:\s*([^;]+);/g)) {
        const family = value.replace(/\s+/g, " ").trim();
        expect(
          family === "var(--font-mono)" ||
            // The grid's bundled icon font, whose `unicode-range` is
            // the Nerd Font icons only: every other character is still the
            // terminal's family.
            family === '"DevHub Nerd Symbols", var(--font-mono)' ||
            family === "inherit" ||
            !/mono|Menlo|Consolas|Courier/i.test(family),
          `${path}: font-family: ${family}`,
        ).toBe(true);
      }
      const outsideTheToken = css.replace(/\n\s*--font-mono:[^;]+;/, "");
      expect(outsideTheToken, path).not.toMatch(/monospace/);
    }
  });

  it("is never spelled inline by a component", () => {
    for (const path of sources("src/shell", [".tsx"]).concat(
      sources("src/settings", [".tsx"]),
    )) {
      if (isTestSupport(path)) continue;
      expect(read(path), path).not.toMatch(/fontFamily\s*:/);
    }
  });
});

describe("the monospace line height", () => {
  it("is the terminal's row as a multiple of its size, from terminal_line_height", () => {
    applyMonoLeading(document.documentElement, {
      family: "Example Mono",
      size: 13,
      lineHeight: 1.5,
    });
    const row = measureFont(
      { family: terminalFontStack("Example Mono"), size: 13, lineHeight: 1.5 },
      window.devicePixelRatio || 1,
    );
    expect(Number(leading())).toBeCloseTo(row.height / 13, 3);
    const tall = Number(leading());
    applyMonoLeading(document.documentElement, {
      family: "Example Mono",
      size: 13,
      lineHeight: 1,
    });
    expect(Number(leading())).toBeLessThan(tall);
  });

  it("is read from the appearance and follows every change to it", async () => {
    const bridge = stubBridge(appearance("Example Mono", 1));
    const dispose = installMonoFont(document);
    await expect.poll(leading).not.toBe("");
    const before = Number(leading());
    bridge.push(appearance("Example Mono", 1.6));
    expect(Number(leading())).toBeGreaterThan(before);
    dispose();
  });

  it("is declared as the font's line box before a page is told", () => {
    const tokens = read("src/shell/styles/tokens.css");
    expect(/\n\s*--leading-code:\s*([^;]+);/.exec(tokens)?.[1]).toBe("normal");
  });

  it("is what every block of code in a conversation is set at", () => {
    const css = read("src/shell/conversation/conversation.css").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    // A `pre` has the face from `tokens.css` and says only its line.
    const blocks = new Set([
      ".conversation-code pre, .conversation-json, .conversation-output, .conversation-request-command",
      ".conversation-command-output",
      ".conversation-well",
    ]);
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const name = selector!.replace(/\s+/g, " ").trim();
      if (blocks.delete(name)) expect(body, name).toMatch(/line-height:/);
      else if (!/font-family:\s*var\(--font-mono\)/.test(body!)) continue;
      const height = /line-height:\s*([^;]+);/.exec(body!)?.[1];
      if (height === undefined) continue;
      expect(height, name).toBe("var(--leading-code)");
    }
    expect([...blocks]).toEqual([]);
  });
});
