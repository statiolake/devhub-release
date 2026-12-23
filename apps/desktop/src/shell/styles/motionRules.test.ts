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
import { isTestSupport } from "../../model/testSupport.testKit";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

const LAYOUT =
  /\b(?:width|height|min-width|min-height|max-width|max-height|block-size|inline-size|top|left|right|bottom|inset|margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|grid-template-[a-z]+|flex(?:-[a-z]+)?|font-size|line-height|all)\b/;

/** Each allowed exception: the file, the rule's text, and why. */
const EXCEPTIONS: readonly { file: RegExp; text: RegExp }[] = [
  // A disclosure opens to its height under the person's click; only what
  // is under it moves, and only because they asked.
  {
    file: /conversation\/transcript\.css$/,
    text: /block-size calc\(var\(--motion-slow\)/,
  },
  // A Sidebar row collapsing as it leaves: it ends at zero, where the
  // layout without it ends too.
  { file: /sidebar\/sidebar\.css$/, text: /^row-exit$/ },
  // The Smart Buttons' box gliding onto the spot it was dropped near: it is
  // absolutely placed over the pane, so its own place moves nothing else.
  {
    file: /agents\/smartButtons\.css$/,
    text: /right calc\(var\(--motion-slow\)/,
  },
  // A pane's handle widening from its mark: it is absolutely placed over
  // the card's corner, its right edge fixed, and moves nothing else
  // (`docs/design-language.md`, "The handle"; the decisions page).
  { file: /pane\/panePage\.css$/, text: /width calc\(var\(--motion-fast\)/ },
];

function stylesheets(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((each) => {
    const path = join(directory, each.name);
    if (each.isDirectory()) return stylesheets(path);
    return each.name.endsWith(".css") ? [path] : [];
  });
}

/** Every module of the app, tests and what only they use apart. */
function scripts(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((each) => {
    const path = join(directory, each.name);
    if (each.isDirectory())
      return each.name === "node_modules" ? [] : scripts(path);
    return /\.tsx?$/.test(each.name) && !isTestSupport(each.name) ? [path] : [];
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
   * `translate`, `scale` and `rotate` are motion's: an arrival and a leaving
   * animate them (`mac-arrive`, `mac-leave`), and a thing placed by one is
   * taken out of its place as it leaves. A thing is placed by its box
   * (insets, margins, alignment).
   */
  it("places nothing by a property the arrival and the leaving animate", () => {
    /** The look something leaves in, and a picture that never leaves. */
    const RESTING = [
      /:not\((?::popover-open|\[open\])\)$/,
      /\.agent-row::(?:before|after)$/,
    ];
    const offending = sheets.flatMap(({ path, css }) => {
      let still = css;
      for (const match of [...css.matchAll(/@keyframes\s+[\w-]+\s*\{/g)])
        still = still.replace(
          block(css, match.index + match[0].length),
          () => "}",
        );
      return [...still.matchAll(/([^{};]+)\{([^{}]*)\}/g)].flatMap(
        ([, selector, body]) =>
          /(?:^|[;\s])(?:translate|scale|rotate)\s*:(?!\s*none)/.test(body!) &&
          !RESTING.some((each) => each.test(selector!.trim()))
            ? [`${path}: ${selector!.trim().replace(/\s+/g, " ")}`]
            : [],
      );
    });
    expect(offending).toEqual([]);
  });

  /*
   * Reduce Motion is said once, by the tokens (`tokens.css`, its end): what
   * travels, turns, changes size or repeats multiplies its time or its
   * distance by `--motion-travel`, or is drawn with a distance or scale token,
   * and everything else fades as ever.
   */
  describe("under Reduce Motion", () => {
    const flat = (value: string) => value.replace(/\s+/g, " ").trim();
    const TRAVELS =
      /^(?:transform|translate|scale|rotate|--[\w-]+|content-visibility)$/;
    /** Transforms eased at full length because their distance is a token's. */
    const TOKEN_DISTANCE = [
      ".conversation-activity",
      ".conversation-transcript[data-settled] :is(.conversation-request, .conversation-notice)",
      ".smart-button, .smart-buttons-auto",
      // An extension's floats, leaving by half a rise as DevHub's do.
      ".mac-float[popover], dialog.mac-dialog",
    ];
    /** Each declaration of `property`, with the selector it is under. */
    const declared = (property: RegExp) =>
      sheets.flatMap(({ path, css }) =>
        [
          ...css.matchAll(
            new RegExp(
              `(?<![\\w-])(?:${property.source})\\s*:([^;}]*)[;}]`,
              "g",
            ),
          ),
        ].map((match) => {
          const open = css.lastIndexOf("{", match.index);
          const before = Math.max(
            css.lastIndexOf("}", open),
            css.lastIndexOf(";", open),
            css.lastIndexOf("{", open - 1),
          );
          return {
            path,
            selector: flat(css.slice(before + 1, open)),
            value: flat(match[1]!),
          };
        }),
      );

    it("is asked for in one sheet, and for the two pictures that turn by themselves", () => {
      const asking = sheets.flatMap(({ path, css }) =>
        [...css.matchAll(/@media[^{]*prefers-reduced-motion[^{]*\{/g)].map(
          (match) => ({
            path,
            body: block(css, match.index + match[0].length),
          }),
        ),
      );
      expect(asking.map(({ path }) => path).sort()).toEqual([
        "shell/conversation/toolCalls.css",
        "shell/styles/buttons.css",
        "shell/styles/tokens.css",
      ]);
      for (const { path, body } of asking)
        if (!path.endsWith("tokens.css"))
          for (const [, property] of body.matchAll(/([\w-]+)\s*:[^;{]*;/g))
            expect(property, path).toMatch(/^mask/);
    });

    it("leaves no time to what travels", () => {
      const offending = declared(/transition/).flatMap(
        ({ path, selector, value }) =>
          value
            .split(",")
            .map((each) => each.trim())
            .filter((each) => {
              const property = each.split(" ")[0]!;
              return (
                TRAVELS.test(property) ||
                (LAYOUT.test(property) && property.replace(LAYOUT, "") === "")
              );
            })
            .filter(
              (each) =>
                !each.includes("var(--motion-travel)") &&
                !TOKEN_DISTANCE.includes(selector),
            )
            .map((each) => `${path}: ${selector} { transition: ${each} }`),
      );
      expect(offending).toEqual([]);
    });

    it("stops what repeats, and moves nothing in a keyframe but by the tokens", () => {
      const animations = declared(/animation/).flatMap(({ path, value }) =>
        value.split(/,(?![^(]*\))/).map((each) => ({
          path,
          each: each.trim(),
          still: each.includes("var(--motion-travel)"),
        })),
      );
      expect(
        animations.filter(
          ({ each, still }) => /\binfinite\b/.test(each) && !still,
        ),
      ).toEqual([]);
      const names = (which: boolean) =>
        animations
          .filter(({ still }) => still === which)
          .map(({ each }) => each.split(" ")[0]!);
      const moving = new Set(names(false));
      const stands = new Set(names(true).filter((name) => !moving.has(name)));
      const offending = sheets.flatMap(({ path, css }) =>
        [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)].flatMap((match) => {
          const name = match[1]!;
          if (stands.has(name)) return [];
          const body = block(css, match.index + match[0].length);
          return [
            ...body.matchAll(
              /(?<![\w-])(transform|translate|scale|rotate|max-height)\s*:([^;}]*)/g,
            ),
          ]
            .filter(
              ([, property, value]) =>
                !value!.includes("var(--motion-") &&
                !/^(?:none|(?:translate[XY]?|scale)\([01]\))$/.test(
                  flat(value!),
                ) &&
                // The height a leaving row starts from is where it stands.
                !(property === "max-height" && flat(value!) === "6rem"),
            )
            .map(([text]) => `${path}: @keyframes ${name} { ${flat(text)} }`);
        }),
      );
      expect(offending).toEqual([]);
    });

    it("is asked for by script in one module", () => {
      const asking = scripts(ROOT)
        .filter((path) =>
          readFileSync(path, "utf8").includes("prefers-reduced-motion"),
        )
        .map((path) => path.slice(ROOT.length));
      expect(asking).toEqual(["shell/reducedMotion.ts"]);
    });
  });

  /*
   * A scrollbar never takes room it did not have: a list that can grow
   * keeps the bar's gutter, and none gives it up (`scrollbar-gutter:
   * auto`). A box that never scrolls (`overflow: hidden`) has no bar to
   * keep room for.
   */
  it("never gives up a scrollbar's gutter", () => {
    const giving = sheets
      .filter(({ css }) =>
        [...css.matchAll(/\{([^{}]*)\}/g)].some(
          ([, rule = ""]) =>
            /scrollbar-gutter\s*:\s*auto\b/.test(rule) &&
            !/overflow\s*:\s*hidden\b/.test(rule),
        ),
      )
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

    const animating = scripts(ROOT)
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
    // (`paneGlide.ts`, `runTogether`), and no keyframe a module hands to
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
