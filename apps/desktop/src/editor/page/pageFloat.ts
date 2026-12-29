/**
 * The page's one float (`docs/language-servers.md` "Floats"): `K`'s hover, a
 * diagnostic, signature help, what a key could not do. It sits at a position
 * of the current window and is unfocused at first: the editor keeps the keys.
 * It goes by itself when that window changes, its buffer is edited, its
 * cursor moves or it scrolls elsewhere, and on `<Esc>`; else it stays at its
 * text, wherever its window is moved, resized or zoomed to (`follow`). What a
 * key could not do goes too once the buffer stands otherwise to its file: a
 * save refused is no longer so when its notice's button has saved.
 * Focused, a key it has no use for is the text's (`pass`). One a command opens is there once the
 * command is done, where its cursor ended (`]d`'s). How it is drawn is `Float.tsx`.
 */

import type { LayoutRect } from "../../model/geometry";
import { plainMarkdown } from "../../model/markdownCode";
import type { FloatAsk, FloatAbout } from "../core/languageFeatures";
import { primaryOf, comparePos, type Key, type Pos } from "../core/types";
import { monaco } from "../monaco/load";
import { isModified, type WindowId } from "../session/model";
import type { Mounted, EditorWindows } from "./editorWindows";
import type { FloatPart } from "./floatParts";
import type { EditorController } from "./controller";
import type { PageChromeTarget } from "./pageChrome";

/** What opens a float (`PageFloat.open`). */
export interface FloatRequest extends Omit<FloatAsk, "markdown"> {
  readonly parts: readonly FloatPart[];
  /** What a key could not do (`sayAtCursor`), as the buffer stood to its file. */
  readonly cannot?: true;
}

/** An open float as the page draws it. */
export interface FloatShown
  extends Required<Pick<FloatRequest, "parts" | "prefer">> {
  /** The text cell it is about, in the page's pixels. */
  readonly anchor: LayoutRect;
  /** Where its window's text begins, in the page's pixels: under the window's path. */
  readonly top: number;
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
  /** How its buffer stood to its file, for what a key could not do: another standing closes it. */
  readonly standing: string | undefined;
  focused: boolean;
  readonly scroll: monaco.IDisposable;
}

/** What the float needs of the controller (`EditorController.floatTarget`). */
export interface PageFloatTarget
  extends Pick<EditorController, "session" | "current" | "focus"> {
  readonly mounted: ReadonlyMap<WindowId, Mounted>;
  /** A command runs: its cursors and scroll are not yet where they will be. */
  readonly running: boolean;
  /** Whether `window` is drawn in its place. */
  readonly drawn: EditorWindows["drawn"];
  /** Where `element` is in the page, in its pixels. */
  readonly rectIn: PageChromeTarget["rectIn"];
  changed(): void;
  /** The float is elsewhere in the page: drawn again. */
  redraw(): void;
  /** Keys typed in the float that are the text's. */
  type(keys: readonly Key[]): void;
}

export class PageFloat {
  private now: OpenFloat | undefined;
  /** What the running command opens, once it is done (`check`). */
  private asked: Pick<OpenFloat, "m" | "request"> | undefined;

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
      head: primaryOf(m.engine.cursors).head,
      scrollTo,
      standing: request.cannot === true ? this.standing(m) : undefined,
      focused: false,
      scroll,
    };
    this.editor.changed();
    this.follow(this.now, JSON.stringify(this.shown()?.anchor));
  }

  /** Whether `m`'s buffer has changes, and whether they are in conflict with the disk's. */
  private standing({ buffer }: Mounted): string {
    const entry = this.editor.session.buffers.get(buffer);
    return JSON.stringify([
      entry !== undefined && isModified(entry),
      entry?.conflict !== undefined,
    ]);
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
    const at = primaryOf(set).head;
    if (m.editor.getScrolledVisiblePosition(at) === null) return;
    this.open({
      at,
      parts: [{ kind: "markdown", text: plainMarkdown(text) }],
      cannot: true,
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
   * only while its window, text and cursor are as they were (and, of what a
   * key could not do, how the buffer stands to its file).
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
    const head = primaryOf(set).head;
    if (
      this.editor.mounted.get(open.m.window) !== open.m ||
      this.editor.session.current !== open.m.window ||
      (open.standing !== undefined &&
        open.standing !== this.standing(open.m)) ||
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
