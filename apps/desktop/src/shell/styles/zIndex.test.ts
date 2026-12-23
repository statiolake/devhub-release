/*
 * One stacking order (`docs/rendering-layers.md`, "One stacking order"): a
 * page stacks by the `--z-*` tokens `styles/tokens.css` declares, and by
 * nothing else. A number written in place — a `z-index: 9999` to win this
 * once — is the ad-hoc bump the scale replaced, and fails here. The
 * control-mode terminal's own table (`--control-z-*`, `stacking.ts`) is a
 * declaration too, inside an element that isolates it; script sets a z from
 * a table (`PORT_Z`, `CONTROL_Z`) or a token, never a literal.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isTestSupport } from "../../model/testSupport.testKit";

const SRC = fileURLToPath(new URL("../../", import.meta.url));
const TOKENS = join(SRC, "shell/styles/tokens.css");

/**
 * The tiers, lowest first, as `tokens.css` must declare them: a
 * component's own, then the layers — the panes, the status bar, the
 * Sidebar — each with the popups it opens, then the window's.
 */
const TIERS = [
  "behind",
  "raised",
  "sticky",
  "chrome",
  "pane-popover",
  "pane-menu",
  "status-bar",
  "status-bar-popover",
  "sidebar",
  "toast",
  "sheet",
  "tooltip",
] as const;

function files(directory: string, ends: RegExp): readonly string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return files(path, ends);
    return ends.test(name) && !isTestSupport(name) ? [path] : [];
  });
}

function bare(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** Every `--z-<tier>: <n>` tokens.css declares. */
function declared(): ReadonlyMap<string, number> {
  const css = bare(readFileSync(TOKENS, "utf8"));
  return new Map(
    [...css.matchAll(/--z-([a-z-]+):\s*(-?\d+)\s*;/g)].map(([, name, n]) => [
      name!,
      Number(n),
    ]),
  );
}

/** Every z-index value a stylesheet sets, with where. */
function cssValues(): readonly {
  readonly at: string;
  readonly value: string;
}[] {
  return files(SRC, /\.css$/).flatMap((path) =>
    [...bare(readFileSync(path, "utf8")).matchAll(/z-index:\s*([^;}]+)/g)].map(
      ([, value]) => ({ at: relative(SRC, path), value: value!.trim() }),
    ),
  );
}

describe("the stacking order", () => {
  it("is declared once, in tokens.css, in the documented order", () => {
    const tiers = declared();
    expect([...tiers.keys()]).toEqual([...TIERS]);
    const values = TIERS.map((tier) => tiers.get(tier)!);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(new Set(values).size).toBe(values.length);
  });

  it("is the only z-index any stylesheet sets", () => {
    const tiers = declared();
    const stray = cssValues()
      .filter(({ at, value }) => {
        const token = /^var\(--z-([a-z-]+)\)$/.exec(value)?.[1];
        if (token !== undefined) return !tiers.has(token);
        if (/^var\(--control-z-[a-zA-Z]+\)$/.test(value))
          return !at.startsWith("shell/terminal/control/");
        return value !== "auto";
      })
      .map(({ at, value }) => `${at}: ${value}`);
    expect(stray).toEqual([]);
  });

  it("is never a number a script writes in place", () => {
    const literal =
      /zIndex\s*[:=]\s*(?:-?\d|["'`]-?\d)|z-index:\s*-?\d|setProperty\(\s*["']z-index["']\s*,\s*["'`]?-?\d/;
    const stray = files(SRC, /\.tsx?$/).flatMap((path) =>
      bare(readFileSync(path, "utf8"))
        .split("\n")
        .flatMap((line, index) =>
          literal.test(line)
            ? [`${relative(SRC, path)}:${String(index + 1)}: ${line.trim()}`]
            : [],
        ),
    );
    expect(stray).toEqual([]);
  });

  it("catches a bump", () => {
    const literal = /zIndex\s*[:=]\s*(?:-?\d|["'`]-?\d)/;
    expect(literal.test('el.style.zIndex = "9999";')).toBe(true);
    expect(literal.test('zIndex: "2147483647",')).toBe(true);
    expect(literal.test("el.style.zIndex = String(PORT_Z.ghost);")).toBe(false);
    expect(literal.test('zIndex: "var(--z-tooltip)",')).toBe(false);
  });
});
