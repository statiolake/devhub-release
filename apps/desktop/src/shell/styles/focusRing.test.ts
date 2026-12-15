/*
 * The keyboard's focus, on every page DevHub draws, is on the control's own
 * edge or inside it — never a ring standing off it with a gap between
 * (DevHub's design rule; `docs/orchestrator.md`, "One edge, no rings").
 *
 * One rule in `styles/tokens.css` draws it, with no offset; a stylesheet may
 * draw its own inside the edge (a negative offset) and never outside.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

function stylesheets(directory: string): readonly string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return stylesheets(path);
    return name.endsWith(".css") ? [path] : [];
  });
}

/** Every `outline-offset` a stylesheet sets, comments dropped. */
function offsets(css: string): readonly string[] {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...bare.matchAll(/outline-offset:\s*([^;}]+)/g)].map(([, value]) =>
    value!.trim(),
  );
}

describe("the focus ring", () => {
  it("is drawn by tokens.css on the control's own edge, 2px inward", () => {
    const css = readFileSync(join(SRC, "shell/styles/tokens.css"), "utf8");
    const rule = /(?:^|\})\s*:focus-visible\s*\{([^}]*)\}/.exec(
      css.replace(/\/\*[\s\S]*?\*\//g, ""),
    )?.[1];
    expect(rule).toMatch(/outline:\s*2px solid var\(--focus-ring\)/);
    expect(offsets(rule ?? "")).toEqual(["-2px"]);
  });

  it("never stands off a control, on any page", () => {
    const gapped = stylesheets(SRC).flatMap((path) =>
      offsets(readFileSync(path, "utf8"))
        .filter((value) => !/^(0|-\d+(\.\d+)?px)$/.test(value))
        .map((value) => `${relative(SRC, path)}: ${value}`),
    );
    expect(gapped).toEqual([]);
  });
});
