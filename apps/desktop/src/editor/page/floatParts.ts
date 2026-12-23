/**
 * The float's pure half (`docs/language-servers.md` "Floats"): what its
 * keys do, where it goes, and what its parts are. `Float.tsx` draws it.
 *
 * The float's content is Markdown, which has no fixed number of lines, so
 * a key does not name a line: it answers an action, and the component
 * applies it to the pixel scroll of its own body (`scrolled`).
 */

import type { Key } from "../core/types";
import type { LayoutRect } from "../../model/geometry";

/** One part of a float: prose as Markdown, or code in a language. */
export type FloatPart =
  | { readonly kind: "markdown"; readonly text: string }
  | { readonly kind: "code"; readonly language: string; readonly text: string };

/**
 * A hover's Markdown as parts: a fenced code block is a code part (Monaco
 * colours it), everything between is Markdown. A fence is three or more
 * backticks or tildes at the start of a line (up to three spaces in), closed
 * by a line of the same character at least as long; one never closed runs to
 * the end, as CommonMark has it. The fence's first word is its language.
 */
export function floatParts(markdown: string): readonly FloatPart[] {
  const parts: FloatPart[] = [];
  const lines = markdown.split("\n");
  let prose: string[] = [];
  const flush = () => {
    const text = prose.join("\n");
    if (text.trim() !== "") parts.push({ kind: "markdown", text });
    prose = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const open = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/u.exec(lines[i]);
    if (open === null) {
      prose.push(lines[i]);
      continue;
    }
    flush();
    const fence = open[1];
    const code: string[] = [];
    i += 1;
    const closing = new RegExp(
      `^ {0,3}${fence[0]}{${String(fence.length)},}\\s*$`,
      "u",
    );
    while (i < lines.length && !closing.test(lines[i])) {
      code.push(lines[i]);
      i += 1;
    }
    parts.push({ kind: "code", language: open[2], text: code.join("\n") });
  }
  flush();
  return parts;
}

/** A thematic break on a line of its own (`---`, `***`, `___`). */
const BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/u;

/**
 * The float's sections, each drawn apart from the next by a hairline (VS
 * Code's hover): a thematic break in the prose separates (it is where a
 * server, or two servers' answers, say "another part"), and so does the end
 * of a signature, a code part the float opens with.
 */
export function sections(
  parts: readonly FloatPart[],
): readonly (readonly FloatPart[])[] {
  const out: FloatPart[][] = [[]];
  const push = (part: FloatPart) => {
    out[out.length - 1].push(part);
  };
  const cut = () => {
    if (out[out.length - 1].length > 0) out.push([]);
  };
  parts.forEach((part, i) => {
    if (part.kind === "code") {
      push(part);
      if (i === 0) cut();
      return;
    }
    let prose: string[] = [];
    const flush = () => {
      const text = prose.join("\n");
      if (text.trim() !== "") push({ kind: "markdown", text });
      prose = [];
    };
    for (const line of part.text.split("\n")) {
      if (BREAK.test(line)) {
        flush();
        cut();
      } else prose.push(line);
    }
    flush();
  });
  if (out.length > 1 && out[out.length - 1].length === 0) out.pop();
  return out;
}

/** What `y` copies: the Markdown as it was given, its code parts fenced again. */
export function floatText(parts: readonly FloatPart[]): string {
  return parts
    .map((part) =>
      part.kind === "markdown"
        ? part.text
        : `\`\`\`${part.language}\n${part.text}\n\`\`\``,
    )
    .join("\n\n");
}

// ---- keys ------------------------------------------------------------------------------

export interface FloatKeyState {
  /** A `g` was typed and a second one would be `gg`. */
  readonly pendingG: boolean;
}

export const FLOAT_KEYS_START: FloatKeyState = { pendingG: false };

export type FloatAction =
  | {
      readonly kind: "scroll";
      readonly by: "line" | "half" | "page";
      readonly direction: 1 | -1;
    }
  | { readonly kind: "scroll"; readonly to: "top" | "bottom" }
  | { readonly kind: "copy" }
  | { readonly kind: "close" }
  /** The float has no use for them: they are the text's (`PageFloat.pass`). */
  | { readonly kind: "pass"; readonly keys: readonly Key[] }
  | { readonly kind: "none" };

const NONE: FloatAction = { kind: "none" };

const line = (direction: 1 | -1): FloatAction => ({
  kind: "scroll",
  by: "line",
  direction,
});
const half = (direction: 1 | -1): FloatAction => ({
  kind: "scroll",
  by: "half",
  direction,
});
const page = (direction: 1 | -1): FloatAction => ({
  kind: "scroll",
  by: "page",
  direction,
});

/**
 * One key of the focused float. `j k <C-d> <C-u> <C-f> <C-b> gg G` scroll
 * (and the arrows, `<PageDown>`, `<PageUp>`), `y` copies, `<Esc>` `q` and
 * `<C-c>` close; any other key is the text's, a `g` typed before it too.
 */
export function floatKey(
  state: FloatKeyState,
  key: Key,
): { readonly state: FloatKeyState; readonly action: FloatAction } {
  const to = (action: FloatAction) => ({ state: FLOAT_KEYS_START, action });
  if (state.pendingG) {
    return key === "g"
      ? to({ kind: "scroll", to: "top" })
      : key === "<Esc>" || key === "<C-c>"
        ? to({ kind: "close" })
        : to({ kind: "pass", keys: ["g", key] });
  }
  switch (key) {
    case "g":
      return { state: { pendingG: true }, action: NONE };
    case "G":
      return to({ kind: "scroll", to: "bottom" });
    case "j":
    case "<Down>":
      return to(line(1));
    case "k":
    case "<Up>":
      return to(line(-1));
    case "<C-d>":
      return to(half(1));
    case "<C-u>":
      return to(half(-1));
    case "<C-f>":
    case "<PageDown>":
      return to(page(1));
    case "<C-b>":
    case "<PageUp>":
      return to(page(-1));
    case "y":
      return to({ kind: "copy" });
    case "<Esc>":
    case "<C-c>":
    case "q":
      return to({ kind: "close" });
  }
  return to({ kind: "pass", keys: [key] });
}

/** How far one `j` or `k` scrolls, in pixels (a line of the float's prose). */
export const FLOAT_LINE = 20;

/** The scroll position a scroll action leads to, kept inside the content. */
export function scrolled(
  action: Extract<FloatAction, { readonly kind: "scroll" }>,
  at: {
    readonly top: number;
    readonly viewport: number;
    readonly content: number;
  },
): number {
  const last = Math.max(0, at.content - at.viewport);
  let top: number;
  if ("to" in action) top = action.to === "top" ? 0 : last;
  else {
    const step =
      action.by === "line"
        ? FLOAT_LINE
        : action.by === "half"
          ? Math.max(FLOAT_LINE, Math.floor(at.viewport / 2))
          : Math.max(FLOAT_LINE, at.viewport - FLOAT_LINE);
    top = at.top + action.direction * step;
  }
  return Math.max(0, Math.min(last, top));
}

// ---- placement -------------------------------------------------------------------------

/** VS Code's hover: at most this wide and this tall, then it scrolls. */
export const FLOAT_MAX_WIDTH = 500;
export const FLOAT_MAX_HEIGHT = 250;
/** The gap between the position and the float. */
export const FLOAT_GAP = 2;

export interface FloatPlacement extends LayoutRect {
  /** Which side of the position it is on. */
  readonly side: "above" | "below";
}

/**
 * Where a float of `size` goes for the text cell `anchor`, inside `area`
 * (all in the page's pixels). It goes on the `prefer`red side of the cell if
 * it fits there, else on the other if it fits, else on the side with more
 * room and shortened to it (it scrolls). Horizontally its left edge is the
 * cell's, moved left as far as it must to stay inside `area`.
 */
export function placeFloat(
  anchor: LayoutRect,
  size: { readonly width: number; readonly height: number },
  area: LayoutRect,
  prefer: "above" | "below",
): FloatPlacement {
  const width = Math.min(size.width, FLOAT_MAX_WIDTH, area.width);
  const wanted = Math.min(size.height, FLOAT_MAX_HEIGHT);
  const above = Math.max(0, anchor.y - FLOAT_GAP - area.y);
  const below = Math.max(
    0,
    area.y + area.height - (anchor.y + anchor.height + FLOAT_GAP),
  );
  const room = { above, below };
  const other = prefer === "above" ? "below" : "above";
  const side =
    room[prefer] >= wanted
      ? prefer
      : room[other] >= wanted
        ? other
        : room.above >= room.below
          ? "above"
          : "below";
  const height = Math.min(wanted, room[side]);
  const x = Math.max(area.x, Math.min(anchor.x, area.x + area.width - width));
  const y =
    side === "above"
      ? anchor.y - FLOAT_GAP - height
      : anchor.y + anchor.height + FLOAT_GAP;
  return { x, y, width, height, side };
}
