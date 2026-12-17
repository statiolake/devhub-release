/**
 * The Markdown preview (`docs/editor.md` "Markdown preview"): which
 * Markdown buffer it draws, its toggle, and its keys. The window is the
 * session's `preview` buffer (`session/preview.ts`); what is drawn in it is
 * `PreviewWindows.tsx`'s.
 *
 * A preview draws the Markdown buffer it was opened for (a buffer whose
 * model's language is `markdown`: a `.md` file, or any buffer after
 * `:set editor.language markdown`), whichever window is current; it ends
 * when that buffer does (`session/preview.ts`).
 */

import type { Key, Pos } from "../../core/types";
import type { monaco } from "../../monaco/load";
import {
  currentWindowIfAny,
  bufferName,
  bufferOf,
  failed,
  type BufferNumber,
  type Session,
  type Step,
  windowsShowing,
  type WindowId,
} from "../../session/model";
import { openOutside, type OutsideOpener } from "../openOutside";
import { previewOf, previewWindow, togglePreview } from "../../session/preview";
import type { Mounted } from "../controller";
import {
  FLOAT_KEYS_START,
  floatKey,
  scrolled,
  type FloatKeyState,
} from "../floatParts";

/** What the preview needs of the page's controller. */
export interface PreviewController extends OutsideOpener {
  readonly session: Session;
  modelOf(buffer: BufferNumber): monaco.editor.ITextModel | undefined;
  mountedWindows(): ReadonlyMap<WindowId, Mounted>;
  subscribe(listener: () => void): () => void;
  runStep(step: Step): void;
}

/** The Markdown buffer the preview draws. */
export interface PreviewSource {
  readonly buffer: BufferNumber;
  readonly model: monaco.editor.ITextModel;
  /** As `:ls` names it. */
  readonly name: string;
  /**
   * What a relative link or picture in it is relative to: its file's
   * folder on the Workspace's machine, the Workspace's folder for an
   * untitled buffer; none for a container file, whose pictures are not
   * read (it is not on the machine).
   */
  readonly folder: string | undefined;
  /** The line its window's cursor is on, while a window drawn shows it. */
  readonly line: number | undefined;
}

export const NOT_MARKDOWN =
  "E: Markdown バッファではありません: プレビューは Markdown ファイルを描画します";

export class MarkdownPreview {
  private keyState: FloatKeyState = FLOAT_KEYS_START;
  /** The scrolling element of each preview drawn, by its window. */
  readonly scrollers = new Map<WindowId, HTMLElement>();
  /**
   * The Markdown buffer each preview drew last: kept on screen while its
   * window shows a buffer it cannot draw.
   */
  private readonly last = new Map<BufferNumber, BufferNumber>();

  constructor(private readonly controller: PreviewController) {}

  private isMarkdown(buffer: BufferNumber): boolean {
    return this.controller.modelOf(buffer)?.getLanguageId() === "markdown";
  }

  private isPreview(buffer: BufferNumber): boolean {
    return this.controller.session.buffers.get(buffer)?.kind === "preview";
  }

  /**
   * The command line's and the chord's toggle (`togglePreview`): the
   * current window must show Markdown, or be a preview's own, or have its
   * preview on screen to close.
   */
  toggle(): void {
    const s = this.controller.session;
    const win = currentWindowIfAny(s);
    if (
      win === undefined ||
      (!this.isPreview(win.buffer) &&
        previewWindow(s, win.id) === undefined &&
        !this.isMarkdown(win.buffer))
    ) {
      this.controller.runStep(failed(s, NOT_MARKDOWN));
      return;
    }
    this.controller.runStep(togglePreview(s));
  }

  /**
   * A file a link in a preview names (relative to its file's folder, found
   * on the machine): in the Editor window last used (`openOutside`), which
   * switches its buffer and takes the keys; the preview itself is never
   * replaced (it draws what its bound window shows when that is Markdown,
   * else what it drew last: `source`). With no Editor window in the
   * tab, the window that shows the file, else a new one right of the
   * preview.
   */
  open(preview: BufferNumber, path: string, at: Pos | undefined): void {
    const own = windowsShowing(this.controller.session, preview)[0];
    this.controller.runStep(
      openOutside(this.controller, {
        path,
        ...(own === undefined ? {} : { beside: own }),
        ...(at === undefined ? {} : { at }),
      }),
    );
  }

  /** Whether the current window is a preview's: its keys are `key`'s first. */
  get current(): boolean {
    const s = this.controller.session;
    const win = currentWindowIfAny(s);
    return win !== undefined && this.isPreview(win.buffer);
  }

  /**
   * What the preview buffer `preview` draws now: the buffer its bound
   * window shows, when that is Markdown; else the one it drew last.
   */
  source(preview: BufferNumber): PreviewSource | undefined {
    const s = this.controller.session;
    const bound = previewOf(s, preview);
    const drawable = (buffer: BufferNumber | undefined) =>
      buffer !== undefined &&
      s.buffers.get(buffer)?.loaded === true &&
      this.isMarkdown(buffer);
    const shown =
      bound === undefined ? undefined : s.windows.get(bound)?.buffer;
    const of = drawable(shown) ? shown : this.last.get(preview);
    if (of === undefined || !drawable(of)) return undefined;
    this.last.set(preview, of);
    const model = this.controller.modelOf(of);
    if (model === undefined) return undefined;
    const entry = bufferOf(s, of);
    // The cursor of its bound window, while that shows what is drawn.
    const m = [...this.controller.mountedWindows().values()].find(
      (one) => one.window === bound && one.buffer === of,
    );
    const cursors = m?.engine.cursors;
    const line =
      cursors === undefined
        ? undefined
        : cursors.cursors[cursors.primary]?.head.lineNumber;
    return {
      buffer: of,
      model,
      name: bufferName(s, entry),
      folder:
        entry.on !== undefined
          ? undefined
          : entry.path === undefined
            ? s.root
            : entry.path.slice(0, entry.path.lastIndexOf("/")) || "/",
      line,
    };
  }

  /**
   * A key in the preview's window: `j k <C-d> <C-u> <C-f> gg G`, the
   * arrows, `<PageDown>` and `<PageUp>` scroll it, and are taken (true);
   * every other key is the engine's (`CTRL-W`, `:`), as in any window.
   */
  key(key: Key): boolean {
    const { state, action } = floatKey(this.keyState, key);
    this.keyState = state;
    if (state.pendingG) return true;
    if (action.kind !== "scroll") return false;
    const at = this.controller.session.current;
    const el = at === undefined ? undefined : this.scrollers.get(at);
    if (el !== undefined) {
      el.scrollTop = scrolled(action, {
        top: el.scrollTop,
        viewport: el.clientHeight,
        content: el.scrollHeight,
      });
    }
    return true;
  }
}
