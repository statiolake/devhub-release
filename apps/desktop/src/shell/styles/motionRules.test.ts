/*
 * Only transform and opacity move (docs/motion.md).
 *
 * An animation or transition of a layout property moves everything laid out
 * after the element, every frame, to wherever the curve has it — not to
 * where the layout will put it — and an animation that ends on a value
 * computed before the layout settled ends somewhere else. A change of place
 * or size is laid out at once and shown moving with FLIP (`glide.ts`).
 *
 * The exceptions are few and named, each with why it cannot move anything
 * the person did not ask to move.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

const LAYOUT =
  /\b(?:width|height|min-width|min-height|max-width|max-height|block-size|inline-size|top|left|right|bottom|inset|margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|grid-template-[a-z]+|flex(?:-[a-z]+)?|font-size|line-height|all)\b/;

/** Each allowed exception: the file, the rule's text, and why. */
const EXCEPTIONS: readonly { file: RegExp; text: RegExp }[] = [
  // A disclosure opens to its height under the person's click; only what
  // is under it moves, and only because they asked.
  {
    file: /conversation\/conversation\.css$/,
    text: /block-size var\(--motion-slow\)/,
  },
  // A Sidebar row collapsing as it leaves: it ends at zero, where the
  // layout without it ends too.
  { file: /styles\/shell\.css$/, text: /^row-exit$/ },
  // The Smart Buttons' box gliding onto the spot it was dropped near: it is
  // absolutely placed over the pane, so its own place moves nothing else.
  { file: /agents\/smartButtons\.css$/, text: /right var\(--motion-slow\)/ },
  // A pane's handle widening from its mark: it is absolutely placed over
  // the card's corner, its right edge fixed, and moves nothing else
  // (`docs/design-language.md`, "The handle"; the decisions page).
  { file: /pane\/panePage\.css$/, text: /width var\(--motion-fast\)/ },
];

function stylesheets(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((each) => {
    const path = join(directory, each.name);
    if (each.isDirectory()) return stylesheets(path);
    return each.name.endsWith(".css") ? [path] : [];
  });
}

function allowed(path: string, text: string): boolean {
  return EXCEPTIONS.some(
    (each) => each.file.test(path) && each.text.test(text),
  );
}

/** The body of the block that opens at `start` (just past its `{`). */
function block(css: string, start: number): string {
  let depth = 1;
  let at = start;
  while (depth > 0 && at < css.length) {
    if (css[at] === "{") depth += 1;
    else if (css[at] === "}") depth -= 1;
    at += 1;
  }
  return css.slice(start, at - 1);
}

describe("motion", () => {
  const sheets = stylesheets(ROOT).map((path) => ({
    path: path.slice(ROOT.length),
    css: readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""),
  }));

  it("is never a keyframe of a layout property", () => {
    const offending = sheets.flatMap(({ path, css }) =>
      [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)].flatMap((match) => {
        const name = match[1]!;
        const body = block(css, match.index + match[0].length);
        const properties = [...body.matchAll(/([a-z-]+)\s*:/g)].map(
          (each) => each[1]!,
        );
        const moving = properties.filter(
          (property) =>
            LAYOUT.test(property) && property.replace(LAYOUT, "") === "",
        );
        if (moving.length === 0 || allowed(path, name)) return [];
        return [`${path}: @keyframes ${name} (${moving.join(", ")})`];
      }),
    );
    expect(offending).toEqual([]);
  });

  it("is never a transition of a layout property", () => {
    const offending = sheets.flatMap(({ path, css }) =>
      [...css.matchAll(/transition(?:-property)?\s*:([^;}]*)[;}]/g)].flatMap(
        (match) => {
          const value = match[1]!.replace(/\s+/g, " ").trim();
          const moving = value
            .split(",")
            .map((each) => each.trim().split(" ")[0]!)
            .filter((property) => LAYOUT.test(property) && property !== "none")
            .filter((property) => property.replace(LAYOUT, "") === "");
          if (moving.length === 0 || allowed(path, value)) return [];
          return [`${path}: transition ${value}`];
        },
      ),
    );
    expect(offending).toEqual([]);
  });

  /*
   * A scrollbar never takes room it did not have: a list that can grow
   * keeps the bar's gutter, and none gives it up (`scrollbar-gutter:
   * auto`).
   */
  it("never gives up a scrollbar's gutter", () => {
    const giving = sheets
      .filter(({ css }) => /scrollbar-gutter\s*:\s*auto\b/.test(css))
      .map(({ path }) => path);
    expect(giving).toEqual([]);
  });

  /*
   * Motion made from script (the Web Animations API) is held to the same
   * rule, where this can see it: only the named modules animate, and only
   * the one that moves panes names a layout property or a clip in a
   * keyframe (`docs/pane-motion.md`, "What is not transform and opacity").
   */
  describe("from script", () => {
    const ANIMATORS = [
      "shell/glide.ts",
      "shell/motion.tsx",
      "shell/conversation/followGlide.ts",
      "shell/window/paneGlide.ts",
    ];
    /** The pane edge's box and a region's clip. */
    const GEOMETRY = ["shell/window/paneGlide.ts"];
    const KEYFRAME_LAYOUT =
      /\b(?:width|height|left|top|right|bottom|inset|margin[A-Za-z]*|padding[A-Za-z]*|fontSize|lineHeight|clipPath)\s*:\s*(?:px\(|`|"|\d)/;

    function sources(directory: string): string[] {
      return readdirSync(directory, { withFileTypes: true }).flatMap((each) => {
        const path = join(directory, each.name);
        if (each.isDirectory())
          return each.name === "node_modules" ? [] : sources(path);
        return /\.tsx?$/.test(each.name) && !/\.test\.tsx?$/.test(each.name)
          ? [path]
          : [];
      });
    }
    const animating = sources(ROOT)
      .map((path) => ({
        path: path.slice(ROOT.length).replace(/^\//, ""),
        text: readFileSync(path, "utf8"),
      }))
      .filter(({ text }) => /\.animate\(/.test(text));

    it("is made only by the modules that own motion", () => {
      expect(animating.map(({ path }) => path).sort()).toEqual(
        [...ANIMATORS].sort(),
      );
    });

    // Seen as a window that stopped for good on a split: an animation of
    // `clip-path` beside one of transform or opacity hangs DevHub's
    // Chromium. A clip that moves is written a frame at a time
    // (`paneGlide.ts`, `clipWith`), and no keyframe a module hands to
    // `animate` names one.
    it("never animates a clip", () => {
      const pane = animating.find(({ path }) => GEOMETRY.includes(path));
      expect(pane?.text).toMatch(/const \{ clipPath: _clip, \.\.\.others \}/u);
      for (const { path, text } of animating)
        if (!GEOMETRY.includes(path)) expect(text).not.toMatch(/clipPath/u);
    });

    it("moves only transform and opacity outside the pane motion", () => {
      const offending = animating
        .filter(({ path }) => !GEOMETRY.includes(path))
        .flatMap(({ path, text }) =>
          text
            .split("\n")
            .filter((line) => KEYFRAME_LAYOUT.test(line))
            .map((line) => `${path}: ${line.trim()}`),
        );
      expect(offending).toEqual([]);
    });
  });
});
