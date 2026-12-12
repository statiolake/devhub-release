/**
 * The Markdown preview (`docs/editor.md` "Markdown preview"): which
 * Markdown buffer it draws, its toggle, and its keys. The window is the
 * session's `preview` buffer (`session/preview.ts`); what is drawn in it is
 * `PreviewWindows.tsx`'s.
 *
 * It follows the file being edited: the Markdown buffer of the window that
 * was last current (a buffer whose model's language is `markdown`: a `.md`
 * file, or any buffer after `:set editor.language markdown`). Until there is one, or once
 * that buffer is gone, it draws the first Markdown buffer the current tab
 * page shows, else nothing.
 */

import type { Key, Pos } from "../../core/types";
import type { monaco } from "../../monaco/load";
import {
  andThen,
  bufferName,
  bufferOf,
  currentTabPage,
  currentWindow,
  currentWindowId,
  failed,
  ok,
  tabWindows,
  windowOf,
  type BufferNumber,
  type Session,
  type Step,
  type WindowId,
} from "../../session/model";
import { openPath } from "../../session/open";
import { goToWindow } from "../../session/windows";
import {
  previewBuffer,
  previewWindow,
  togglePreview,
} from "../../session/preview";
import type { Mounted } from "../controller";
import {
  FLOAT_KEYS_START,
  floatKey,
  scrolled,
  type FloatKeyState,
} from "../floatParts";

/** What the preview needs of the page's controller. */
export interface PreviewController {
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
  /** The line its window's cursor is on, while a window of this tab page shows it. */
  readonly line: number | undefined;
}

export const NOT_MARKDOWN =
  "E: Markdown バッファではありません: プレビューは Markdown ファイルを描画します";

export class MarkdownPreview {
  private following:
    | { readonly window: WindowId; readonly buffer: BufferNumber }
    | undefined;
  private keyState: FloatKeyState = FLOAT_KEYS_START;
  /** The drawn preview's scrolling element, while it is on screen. */
  scroller: HTMLElement | undefined;

  constructor(private readonly controller: PreviewController) {
    controller.subscribe(() => {
      this.follow();
    });
    this.follow();
  }

  private isMarkdown(buffer: BufferNumber): boolean {
    return this.controller.modelOf(buffer)?.getLanguageId() === "markdown";
  }

  /** The current window's buffer, when it is Markdown, is the one drawn. */
  private follow(): void {
    const s = this.controller.session;
    const window = currentWindowId(s);
    const buffer = windowOf(s, window).buffer;
    if (this.isMarkdown(buffer)) this.following = { window, buffer };
  }

  /**
   * The command line's and the chord's toggle: close the current tab page's
   * preview window, or open one beside the current window, which must show
   * Markdown.
   */
  toggle(): void {
    const s = this.controller.session;
    if (
      previewWindow(s) === undefined &&
      !this.isMarkdown(currentWindow(s).buffer)
    ) {
      this.controller.runStep(failed(s, NOT_MARKDOWN));
      return;
    }
    this.controller.runStep(togglePreview(s));
  }

  /**
   * A file a link in the preview names (relative to its file's folder, found
   * on the machine), opened in the window of the buffer it draws, which
   * takes the keys; with that window gone, in the current one.
   */
  open(path: string, at: Pos | undefined): void {
    const s = this.controller.session;
    const followed = this.following?.window;
    const window =
      followed !== undefined && tabWindows(currentTabPage(s)).includes(followed)
        ? followed
        : currentWindowId(s);
    this.controller.runStep(
      andThen(
        openPath(s, { path, window, ...(at === undefined ? {} : { at }) }),
        (t) => (t.windows.has(window) ? goToWindow(t, window) : ok(t)),
      ),
    );
  }

  /** Whether the current window is the preview's: its keys are `key`'s first. */
  get current(): boolean {
    const s = this.controller.session;
    const buffer = previewBuffer(s);
    return buffer !== undefined && currentWindow(s).buffer === buffer;
  }

  /** What the preview draws now. */
  source(): PreviewSource | undefined {
    const s = this.controller.session;
    const mounted = this.controller.mountedWindows();
    let at = this.following;
    if (
      at === undefined ||
      s.buffers.get(at.buffer)?.loaded !== true ||
      !this.isMarkdown(at.buffer)
    ) {
      at = undefined;
      for (const m of mounted.values()) {
        if (this.isMarkdown(m.buffer)) {
          at = { window: m.window, buffer: m.buffer };
          break;
        }
      }
    }
    if (at === undefined) return undefined;
    const model = this.controller.modelOf(at.buffer);
    if (model === undefined) return undefined;
    const entry = bufferOf(s, at.buffer);
    const m = mounted.get(at.window);
    const cursors = m?.buffer === at.buffer ? m.engine.cursors : undefined;
    const line =
      cursors === undefined
        ? undefined
        : cursors.cursors[cursors.primary]?.head.lineNumber;
    return {
      buffer: at.buffer,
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
    const el = this.scroller;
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
