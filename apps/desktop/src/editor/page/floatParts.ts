/**
 * The float's pure half (`docs/language-servers.md` "Floats"): what its
 * keys do, where it goes, and what its parts are. `Float.tsx` draws it.
 *
 * The float's content is Markdown, which has no fixed number of lines, so
 * a key does not name a line: it answers an action, and the component
 * applies it to the pixel scroll of its own body (`scrolled`).
 */

import { CLIPBOARD_WORDS } from "../../model/clipboardWords";
import { fencedCode } from "../../model/markdownCode";
import type { FloatSide } from "../core/languageFeatures";
import type { Key } from "../core/types";
import { MOVE_KEYS, actOf, begins, type KeyRow } from "./rowKeys";
import { fencedBlocks } from "../../model/markdownCode";
import type { LayoutRect, Size } from "../../model/geometry";
import { clamp } from "../../model/clamp";
import { ESCAPE_KEYS } from "../../model/vimKeys";

/** One part of a float: prose as Markdown, or code in a language. */
export type FloatPart =
  | { readonly kind: "markdown"; readonly text: string }
  | CodePart;

export interface CodePart {
  readonly kind: "code";
  readonly language: string;
  readonly text: string;
}

/**
 * A hover's Markdown as parts: a fenced code block is a code part (Monaco
 * colours it), everything between is Markdown.
 */
export function floatParts(markdown: string): readonly FloatPart[] {
  const parts: FloatPart[] = [];
  const prose = (text: string) => {
    if (text.trim() !== "") parts.push({ kind: "markdown", text });
  };
  let last = 0;
  for (const { from, to, language, text } of fencedBlocks(markdown)) {
    prose(markdown.slice(last, Math.max(last, from - 1)));
    parts.push({ kind: "code", language, text });
    last = to + 1;
  }
  prose(markdown.slice(last));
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
        : fencedCode(part.text, part.language),
    )
    .join("\n\n");
}

// ---- keys ------------------------------------------------------------------------------

/** What was typed toward a longer key (`g` of `gg`). */
export interface FloatKeyState {
  readonly pending: readonly Key[];
}

export const FLOAT_KEYS_START: FloatKeyState = { pending: [] };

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

/** The keys that move in rows, and a float's own. */
const FLOAT_KEYS = [
  ...MOVE_KEYS,
  { act: "pageDown", keys: ["<C-f>", "<PageDown>"], label: "ページ" },
  { act: "pageUp", keys: ["<C-b>", "<PageUp>"], label: "ページ" },
  { act: "copy", keys: ["y"], label: CLIPBOARD_WORDS.copy },
  { act: "close", keys: ["q", ...ESCAPE_KEYS], label: "閉じる" },
] as const satisfies readonly KeyRow[];

const FLOAT_ACTS: Readonly<
  Record<(typeof FLOAT_KEYS)[number]["act"], FloatAction>
> = {
  down: { kind: "scroll", by: "line", direction: 1 },
  up: { kind: "scroll", by: "line", direction: -1 },
  halfDown: { kind: "scroll", by: "half", direction: 1 },
  halfUp: { kind: "scroll", by: "half", direction: -1 },
  pageDown: { kind: "scroll", by: "page", direction: 1 },
  pageUp: { kind: "scroll", by: "page", direction: -1 },
  first: { kind: "scroll", to: "top" },
  last: { kind: "scroll", to: "bottom" },
  copy: { kind: "copy" },
  close: { kind: "close" },
};

/**
 * One key of the focused float (`FLOAT_KEYS`). Any other key is the text's,
 * what was typed toward a longer one before it too; an escape closes all
 * the same.
 */
export function floatKey(
  state: FloatKeyState,
  key: Key,
): { readonly state: FloatKeyState; readonly action: FloatAction } {
  const typed = ESCAPE_KEYS.includes(key) ? [key] : [...state.pending, key];
  const act = actOf<keyof typeof FLOAT_ACTS>(FLOAT_KEYS, typed);
  if (act !== undefined)
    return { state: FLOAT_KEYS_START, action: FLOAT_ACTS[act] };
  if (begins(FLOAT_KEYS, typed))
    return { state: { pending: typed }, action: NONE };
  return { state: FLOAT_KEYS_START, action: { kind: "pass", keys: typed } };
}

/** How far one `j` or `k` scrolls, in pixels: a line of the float's prose (`--leading`). */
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
  return clamp(top, 0, last);
}

// ---- placement -------------------------------------------------------------------------

/** VS Code's hover: at most this wide and this tall, then it scrolls. */
export const FLOAT_MAX_WIDTH = 500;
export const FLOAT_MAX_HEIGHT = 250;
/** The gap between the position and the float. */
export const FLOAT_GAP = 2;

export interface FloatPlacement extends LayoutRect {
  /** Which side of the position it is on. */
  readonly side: FloatSide;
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
  size: Size,
  area: LayoutRect,
  prefer: FloatSide,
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

/** Scrolls `body` as `action` says. */
export function scrollBody(
  body: HTMLElement,
  action: Extract<FloatAction, { readonly kind: "scroll" }>,
): void {
  body.scrollTop = scrolled(action, {
    top: body.scrollTop,
    viewport: body.clientHeight,
    content: body.scrollHeight,
  });
}
