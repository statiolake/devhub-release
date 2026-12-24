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

import { machineFile } from "../../../model/workspaceFile";
import type { FindAct } from "../../../ipc/window";
import type { Key, Pos } from "../../core/types";
import { languageForPath } from "../../monaco/languageConfig";
import type { monaco } from "../../monaco/load";
import {
  currentWindowIfAny,
  bufferName,
  bufferOf,
  failed,
  type BufferNumber,
  type Session,
  type SessionStep,
  windowsShowing,
  type WindowId,
} from "../../session/model";
import { openOutside, type OutsideOpener } from "../openOutside";
import { previewOf, previewWindow, togglePreview } from "../../session/preview";
import type { EditorWindows } from "../editorWindows";
import {
  FLOAT_KEYS_START,
  floatKey,
  scrolled,
  type FloatKeyState,
} from "../floatParts";
import { parentPath } from "../../../model/pathNames";

/** What the preview needs of the page's controller. */
export interface PreviewController extends OutsideOpener {
  readonly session: Session;
  modelOf(buffer: BufferNumber): monaco.editor.ITextModel | undefined;
  readonly windows: Pick<EditorWindows, "mounted" | "current">;
  readonly line: { cancelLine(): void };
  subscribe(listener: () => void): () => void;
  runStep(step: SessionStep): void;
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

/** What it draws has no text to show: its file is being read, or was not opened (`UnreadWindows.tsx`). */
export interface PreviewUnread {
  readonly unread: BufferNumber;
}

export const NOT_MARKDOWN =
  "E: Markdown バッファではありません: プレビューは Markdown ファイルを描画します";

export class PreviewWindowsModel {
  private keyState: FloatKeyState = FLOAT_KEYS_START;
  /** The scrolling element of each preview drawn, by its window. */
  readonly scrollers = new Map<WindowId, HTMLElement>();
  /** The find bar of each preview drawn, by its window (`shell/find`). */
  readonly finds = new Map<WindowId, (act: FindAct) => void>();
  /**
   * The Markdown buffer each preview drew last: kept on screen while its
   * window shows a buffer it cannot draw.
   */
  private readonly last = new Map<BufferNumber, BufferNumber>();

  constructor(private readonly controller: PreviewController) {}

  /** Whether `buffer` is Markdown: as its model says, or its name while its file is not read. */
  private isMarkdown(buffer: BufferNumber): boolean {
    const language =
      this.controller.modelOf(buffer)?.getLanguageId() ??
      languageForPath(bufferOf(this.controller.session, buffer).file?.path);
    return language === "markdown";
  }

  /** Whether `buffer` is a preview's own. */
  isPreview(buffer: BufferNumber): boolean {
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
        file: machineFile(path),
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
  source(preview: BufferNumber): PreviewSource | PreviewUnread | undefined {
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
    const entry = bufferOf(s, of);
    const model = this.controller.modelOf(of);
    if (model === undefined) return { unread: of };
    // The cursor of its bound window, while that shows what is drawn.
    const m = [...this.controller.windows.mounted.values()].find(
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
        entry.file === undefined
          ? s.root
          : entry.file.on === "machine"
            ? parentPath(entry.file.path)
            : undefined,
      line,
    };
  }

  /**
   * The engine asked for a search's line (`/`, `?`, or whatever key the
   * person has for them) with the preview current: what is searched is the
   * drawing, by the find bar. False when it did not.
   */
  search(): boolean {
    const { session, line: asked } = this.controller;
    const line = this.controller.windows.current?.engine.awaitedLine;
    if (!this.current || (line !== "/" && line !== "?")) return false;
    asked.cancelLine();
    if (session.current !== undefined)
      this.finds.get(session.current)?.("open");
    return true;
  }

  /**
   * A key in the preview's window: `j k <C-d> <C-u> <C-f> <C-b> gg G`,
   * the arrows, `<PageDown>` and `<PageUp>` scroll it; every other key is
   * the engine's (`CTRL-W`, `:`), as in any window. Answers what the engine
   * is typed now: nothing for a key that scrolls or a `g` that may, and
   * that `g` with the key after it when they were not `gg`. The find bar's
   * own keys are the table's (`find_in_page`, in
   * `preview`), which main takes before the page.
   */
  key(key: Key): readonly Key[] {
    const current = this.controller.session.current;
    const { state, action } = floatKey(this.keyState, key);
    this.keyState = state;
    if (action.kind === "none") return [];
    if (action.kind === "pass") return action.keys;
    // What copies or closes a float does neither here.
    if (action.kind !== "scroll") return [key];
    const el = current === undefined ? undefined : this.scrollers.get(current);
    if (el !== undefined) {
      el.scrollTop = scrolled(action, {
        top: el.scrollTop,
        viewport: el.clientHeight,
        content: el.scrollHeight,
      });
    }
    return [];
  }
}
