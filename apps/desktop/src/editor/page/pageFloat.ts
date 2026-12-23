/**
 * The page's one float (`docs/language-servers.md` "Floats"): `K`'s hover, a
 * diagnostic, signature help, what a key could not do. It sits at a position
 * of the current window and is unfocused at first: the editor keeps the keys.
 * It goes by itself when that window changes, its buffer is edited, its
 * cursor moves or it scrolls elsewhere, and on `<Esc>`; else it stays at its
 * text, wherever its window is moved, resized or zoomed to (`follow`).
 * Focused, a key it has no use for is the text's (`pass`). One a command opens is there once the
 * command is done, where its cursor ended (`]d`'s). How it is drawn is `Float.tsx`.
 */

import type { LayoutRect } from "../../model/geometry";
import { plainMarkdown } from "../core/actions/diagnostic";
import type { FloatAbout } from "../core/languageFeatures";
import { comparePos, type Key, type Pos } from "../core/types";
import { monaco } from "../monaco/load";
import type { Session, WindowId } from "../session/model";
import type { Mounted } from "./editorWindows";
import type { FloatPart } from "./floatParts";

/** What opens a float (`PageFloat.open`). */
export interface FloatRequest {
  /** The text it is about: it sits at this position of the current window. */
  readonly at: Pos;
  readonly parts: readonly FloatPart[];
  /** Above the position (a hover, the default) or below it. */
  readonly prefer?: "above" | "below";
  /** It stays while the text and the cursor change (signature help while typing). */
  readonly follows?: boolean;
  /** What it tells: the command of that asked again gives it the keys. */
  readonly about?: FloatAbout;
}

/** An open float as the page draws it. */
export interface FloatShown {
  readonly parts: readonly FloatPart[];
  /** The text cell it is about, in the page's pixels. */
  readonly anchor: LayoutRect;
  /** Where its window's text begins, in the page's pixels: under the window's path. */
  readonly top: number;
  readonly prefer: "above" | "below";
  readonly focused: boolean;
}

/**
 * Where a float may go: the page, from the top of its own window's text
 * down. A line with no room over it has its float under it; the float never
 * stands over the window's path.
 */
export function floatArea(page: LayoutRect, shown: FloatShown): LayoutRect {
  const y = Math.max(page.y, shown.top);
  return { ...page, y, height: Math.max(0, page.y + page.height - y) };
}

/** The open float: where it was opened and what closes it. */
interface OpenFloat {
  readonly request: FloatRequest;
  readonly m: Mounted;
  /** What the window was when it opened: an edit or a move of the cursor closes it. */
  readonly version: number;
  readonly head: Pos;
  /** Where its window was scrolling to when it opened: a scroll to anywhere else closes it. */
  readonly scrollTo: number;
  focused: boolean;
  readonly scroll: monaco.IDisposable;
}

/** What the float needs of the controller (`EditorController.floatTarget`). */
export interface PageFloatTarget {
  readonly session: Session;
  readonly mounted: ReadonlyMap<WindowId, Mounted>;
  /** The current window; it throws where there is none on screen. */
  current(): Mounted;
  /** A command runs: its cursors and scroll are not yet where they will be. */
  readonly running: boolean;
  /** Whether `window` is drawn in its place. */
  drawn(window: WindowId): boolean;
  /** Where `element` is in the page, in its pixels. */
  rectIn(element: Element): LayoutRect;
  changed(): void;
  /** The float is elsewhere in the page: drawn again. */
  redraw(): void;
  /** Keys typed in the float that are the text's. */
  type(keys: readonly Key[]): void;
  /** The keys back to the current window's editor. */
  focus(): void;
}

export class PageFloat {
  private now: OpenFloat | undefined;
  /** What the running command opens, once it is done (`check`). */
  private asked:
    | { readonly m: Mounted; readonly request: FloatRequest }
    | undefined;

  constructor(private readonly editor: PageFloatTarget) {}

  /** Whether an open float has the keys. */
  get focused(): boolean {
    return this.now?.focused === true;
  }

  /**
   * Open a float at a position of the current window, unfocused, in place
   * of an open one.
   */
  open(request: FloatRequest): void {
    this.close();
    const m = this.editor.current();
    if (this.editor.running) this.asked = { m, request };
    else this.openOn(m, request);
  }

  private openOn(m: Mounted, request: FloatRequest): void {
    if (m.editor.getScrolledVisiblePosition(request.at) === null)
      throw new Error(
        `a float at ${String(request.at.lineNumber)}:${String(request.at.column)} was asked for where the window shows no text`,
      );
    const scrollTo = m.view.geometry.targetScrollTop();
    const scroll = m.editor.onDidScrollChange((event) => {
      if (!event.scrollTopChanged && !event.scrollLeftChanged) return;
      // The jump that brought the cursor here is still arriving: it goes
      // along (`follow`).
      if (
        event.scrollLeftChanged ||
        m.view.geometry.targetScrollTop() !== scrollTo
      )
        this.close();
    });
    this.now = {
      request,
      m,
      version: m.model.getVersionId(),
      head: m.engine.cursors.cursors[m.engine.cursors.primary].head,
      scrollTo,
      focused: false,
      scroll,
    };
    this.editor.changed();
    this.follow(this.now, JSON.stringify(this.shown()?.anchor));
  }

  /**
   * Each frame while it is open: it is drawn where its text is now. A pane
   * that glides to its place, is zoomed, resized or moved, and the scroll
   * that is still bringing the text all move it, and no event tells of every
   * one of them. Text no longer in its window takes it along: it closes.
   */
  private follow(open: OpenFloat, was: string | undefined): void {
    const view = open.m.host.ownerDocument.defaultView;
    view?.requestAnimationFrame(() => {
      if (this.now !== open || open.m.editor.getModel() === null) return;
      const { m } = open;
      const anchor = this.shown()?.anchor;
      if (anchor !== undefined) {
        const area = this.editor.rectIn(m.host);
        const arriving =
          m.editor.getScrollTop() !== m.view.geometry.targetScrollTop();
        const inside =
          anchor.y + anchor.height > area.y &&
          anchor.y < area.y + area.height &&
          anchor.x >= area.x &&
          anchor.x < area.x + area.width;
        if (area.height > 0 && !inside && !arriving) {
          this.close();
          return;
        }
      }
      const now = JSON.stringify(anchor);
      if (now !== was) this.editor.redraw();
      this.follow(open, now);
    });
  }

  /** What a key could not do, said at `m`'s cursor, as VS Code says "No definition found". */
  sayAtCursor(m: Mounted, text: string): void {
    if (this.editor.session.current !== m.window) return;
    const set = m.engine.cursors;
    const at = set.cursors[set.primary].head;
    if (m.editor.getScrolledVisiblePosition(at) === null) return;
    this.open({
      at,
      parts: [{ kind: "markdown", text: plainMarkdown(text) }],
    });
  }

  /**
   * Give the open float the keys: `K` again, only one of `about`; a press in
   * it, whatever it is. False when it is not one, or none is open.
   */
  focus(about?: readonly FloatAbout[]): boolean {
    const open = this.now;
    if (open === undefined) return false;
    const is = open.request.about;
    if (about !== undefined && (is === undefined || !about.includes(is)))
      return false;
    open.focused = true;
    this.editor.changed();
    return true;
  }

  /** Close the float, if one is open; the keys go back to the editor. */
  close(): void {
    this.asked = undefined;
    const open = this.now;
    if (open === undefined) return;
    this.now = undefined;
    open.scroll.dispose();
    this.editor.changed();
    if (open.focused) this.editor.focus();
  }

  /** Keys the focused float has no use for: it goes, and they are typed in the text. */
  pass(keys: readonly Key[]): void {
    this.close();
    this.editor.type(keys);
  }

  /**
   * After a command: the float it asked for opens; one there before stays
   * only while its window, text and cursor are as they were.
   */
  check(): void {
    const { asked } = this;
    this.asked = undefined;
    if (asked !== undefined) {
      if (this.editor.session.current === asked.m.window)
        this.openOn(asked.m, asked.request);
      return;
    }
    const open = this.now;
    if (open === undefined) return;
    const set = open.m.engine.cursors;
    const head = set.cursors[set.primary].head;
    if (
      this.editor.mounted.get(open.m.window) !== open.m ||
      this.editor.session.current !== open.m.window ||
      (open.request.follows !== true &&
        (open.m.model.getVersionId() !== open.version ||
          comparePos(head, open.head) !== 0))
    )
      this.close();
  }

  /** The open float with its anchor in the page, or none when its window is not drawn. */
  shown(): FloatShown | undefined {
    const open = this.now;
    if (open === undefined || !this.editor.drawn(open.m.window))
      return undefined;
    const at = open.m.editor.getScrolledVisiblePosition(open.request.at);
    if (at === null) return undefined;
    const editor = this.editor.rectIn(open.m.host);
    const fonts = open.m.editor.getOption(monaco.editor.EditorOption.fontInfo);
    return {
      parts: open.request.parts,
      anchor: {
        x: editor.x + at.left,
        y: editor.y + at.top,
        width: Math.ceil(fonts.typicalHalfwidthCharacterWidth),
        height: at.height,
      },
      top: editor.y,
      prefer: open.request.prefer ?? "above",
      focused: open.focused,
    };
  }
}
