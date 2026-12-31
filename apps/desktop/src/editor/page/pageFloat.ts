/**
 * The page's one float (`docs/language-servers.md` "Floats").
 *
 * What a key could not do goes too once the buffer stands otherwise to its
 * file: a save refused is no longer so when its notice's button has saved.
 */

import type { LayoutRect } from "../../model/geometry";
import { plainMarkdown } from "../../model/markdownCode";
import type { FloatAsk, FloatAbout } from "../core/languageFeatures";
import { primaryOf, posEquals, type Key, type Pos } from "../core/types";
import { monaco } from "../monaco/load";
import { isModified } from "../session/model";
import type { PageId } from "../../model/ids";
import type { Mounted, EditorWindows } from "./editorWindows";
import type { FloatPart } from "./floatParts";
import type { EditorController } from "./controller";
import type { PageChromeTarget } from "./pageChrome";

export interface FloatRequest extends Omit<FloatAsk, "markdown"> {
  readonly parts: readonly FloatPart[];
  /** It says what a key could not do (`sayAtCursor`). */
  readonly cannot?: true;
}

export interface FloatShown
  extends Required<Pick<FloatRequest, "parts" | "prefer">> {
  /** The text cell it is about, in the page's pixels. */
  readonly anchor: LayoutRect;
  /**
   * Where its window's text begins, under the window's path, in the page's
   * pixels.
   */
  readonly top: number;
  readonly focused: boolean;
}

/**
 * From the top of its own window's text down: the float never stands over the
 * window's path.
 */
export function floatArea(page: LayoutRect, shown: FloatShown): LayoutRect {
  const y = Math.max(page.y, shown.top);
  return { ...page, y, height: Math.max(0, page.y + page.height - y) };
}

interface OpenFloat {
  readonly request: FloatRequest;
  readonly m: Mounted;
  /** Of its window's text and cursor when it opened. */
  readonly version: number;
  readonly head: Pos;
  /** Where its window was scrolling to when it opened. */
  readonly scrollTo: number;
  /**
   * Of what a key could not do only: how its buffer stood to its file when it
   * opened.
   */
  readonly standing: string | undefined;
  focused: boolean;
  readonly scroll: monaco.IDisposable;
}

export interface PageFloatTarget
  extends Pick<EditorController, "session" | "current" | "focus"> {
  readonly mounted: ReadonlyMap<PageId, Mounted>;
  /** A command runs: its cursors and scroll are not yet where they will be. */
  readonly running: boolean;
  readonly drawn: EditorWindows["drawn"];
  readonly rectIn: PageChromeTarget["rectIn"];
  changed(): void;
  redraw(): void;
  type(keys: readonly Key[]): void;
}

export class PageFloat {
  private now: OpenFloat | undefined;
  /** What the running command opens once it is done. */
  private asked: Pick<OpenFloat, "m" | "request"> | undefined;

  constructor(private readonly editor: PageFloatTarget) {}

  get focused(): boolean {
    return this.now?.focused === true;
  }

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

  private standing({ bufferId: buffer }: Mounted): string {
    const entry = this.editor.session.buffers.get(buffer);
    return JSON.stringify([
      entry !== undefined && isModified(entry),
      entry?.conflict !== undefined,
    ]);
  }

  /**
   * Looks each frame while the float is open: a pane that glides to its place,
   * is zoomed, resized or moved, and the scroll that is still bringing the text
   * all move it, and no event tells of every one of them. Text no longer in its
   * window takes it along: it closes.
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

  sayAtCursor(m: Mounted, text: string): void {
    if (this.editor.session.current !== m.windowId) return;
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
   * Only a float of one of `about` (`K` again), or whatever it is (a press in
   * it). False when it is not one, or none is open.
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

  close(): void {
    this.asked = undefined;
    const open = this.now;
    if (open === undefined) return;
    this.now = undefined;
    open.scroll.dispose();
    this.editor.changed();
    if (open.focused) this.editor.focus();
  }

  pass(keys: readonly Key[]): void {
    this.close();
    this.editor.type(keys);
  }

  /**
   * After a command: the float it asked for opens; one there before stays only
   * while its window, text and cursor are as they were.
   */
  check(): void {
    const { asked } = this;
    this.asked = undefined;
    if (asked !== undefined) {
      if (this.editor.session.current === asked.m.windowId)
        this.openOn(asked.m, asked.request);
      return;
    }
    const open = this.now;
    if (open === undefined) return;
    const set = open.m.engine.cursors;
    const head = primaryOf(set).head;
    if (
      this.editor.mounted.get(open.m.windowId) !== open.m ||
      this.editor.session.current !== open.m.windowId ||
      (open.standing !== undefined &&
        open.standing !== this.standing(open.m)) ||
      (open.request.follows !== true &&
        (open.m.model.getVersionId() !== open.version ||
          !posEquals(head, open.head)))
    )
      this.close();
  }

  /** None when its window is not drawn. */
  shown(): FloatShown | undefined {
    const open = this.now;
    if (open === undefined || !this.editor.drawn(open.m.windowId))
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
