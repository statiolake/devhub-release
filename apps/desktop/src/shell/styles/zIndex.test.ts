/*
 * A page stacks by the `--z-*` tokens `styles/tokens.css` declares, and by
 * nothing else (`docs/rendering-layers.md`, "One stacking order"). The
 * control-mode terminal's own table (`--control-z-*`, `stacking.ts`) is a
 * declaration too, inside an element that isolates it.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { withoutComments } from "../../model/sourceImports.testKit";
import { isTestSupport } from "../../model/testSupport.testKit";

const SRC = fileURLToPath(new URL("../../", import.meta.url));
const TOKENS = join(SRC, "shell/styles/tokens.css");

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

function declared(): ReadonlyMap<string, number> {
  const css = withoutComments(readFileSync(TOKENS, "utf8"));
  return new Map(
    [...css.matchAll(/--z-([a-z-]+):\s*(-?\d+)\s*;/g)].map(([, name, n]) => [
      name!,
      Number(n),
    ]),
  );
}

function cssValues(): readonly {
  readonly at: string;
  readonly value: string;
}[] {
  return files(SRC, /\.css$/).flatMap((path) =>
    [
      ...withoutComments(readFileSync(path, "utf8")).matchAll(
        /z-index:\s*([^;}]+)/g,
      ),
    ].map(([, value]) => ({ at: relative(SRC, path), value: value!.trim() })),
  );
}

/** A z a script writes in place. */
const LITERAL =
  /zIndex\s*[:=]\s*(?:-?\d|["'`]-?\d)|z-index:\s*-?\d|setProperty\(\s*["']z-index["']\s*,\s*["'`]?-?\d/;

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
    const stray = files(SRC, /\.tsx?$/).flatMap((path) =>
      withoutComments(readFileSync(path, "utf8"))
        .split("\n")
        .flatMap((line, index) =>
          LITERAL.test(line)
            ? [`${relative(SRC, path)}:${String(index + 1)}: ${line.trim()}`]
            : [],
        ),
    );
    expect(stray).toEqual([]);
  });

  it("catches a bump", () => {
    expect(LITERAL.test('el.style.zIndex = "9999";')).toBe(true);
    expect(LITERAL.test('zIndex: "2147483647",')).toBe(true);
    expect(LITERAL.test("el.style.zIndex = String(PORT_Z.ghost);")).toBe(false);
    expect(LITERAL.test('zIndex: "var(--z-tooltip)",')).toBe(false);
  });
});
