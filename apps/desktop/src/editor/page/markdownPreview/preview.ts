/**
 * What a Markdown preview draws, its toggle and its keys (`docs/editor.md`
 * "Markdown preview"). Its window is the session's (`session/preview.ts`).
 */

import { uncoded } from "../../../model/vimErrors";
import type { EditorController } from "../controller";
import type { LineOwner } from "../lineOwner";
import { machineFile } from "../../../model/workspaceFile";
import type { FindAct } from "../../../ipc/window";
import { type BufferId, primaryOf, type Key, type Pos } from "../../core/types";
import { languageForPath } from "../../monaco/languageConfig";
import {
  isLoaded,
  windowShowing,
  currentWindowIfAny,
  bufferName,
  bufferOf,
  failed,
} from "../../session/model";
import type { PageId } from "../../../model/ids";
import { openOutside, type OutsideOpener } from "../openOutside";
import { previewOf, previewWindow, togglePreview } from "../../session/preview";
import type { Mounted, EditorWindows } from "../editorWindows";
import {
  FLOAT_KEYS_START,
  floatKey,
  type FloatKeyState,
  scrollBody,
} from "../floatParts";
import { parentPath } from "../../../model/pathNames";
import { isSearchLine } from "../../core/cmdline";

export interface PreviewController
  extends OutsideOpener,
    Pick<EditorController, "modelOf" | "subscribe" | "runStep"> {
  readonly windows: Pick<EditorWindows, "mounted" | "current">;
  readonly line: Pick<LineOwner, "cancelLine">;
}

export interface DrawnSource extends Pick<Mounted, "bufferId" | "model"> {
  /** As `:ls` names it. */
  readonly name: string;
  /**
   * What a relative link or picture in it is relative to; none for a container
   * file, which is not on the machine.
   */
  readonly folder: string | undefined;
  /** The line its window's cursor is on, while a window drawn shows it. */
  readonly line: number | undefined;
}

export type PreviewSource =
  | ({ readonly kind: "drawn" } & DrawnSource)
  /** The file is being read, or was not opened (`UnreadWindows.tsx`). */
  | { readonly kind: "unread"; readonly bufferId: BufferId };

export const NOT_MARKDOWN = uncoded(
  "Markdown バッファではありません: プレビューは Markdown ファイルを描画します",
);

export class PreviewWindowsModel {
  private keyState: FloatKeyState = FLOAT_KEYS_START;
  /** The scrolling element of each preview drawn, by its window. */
  readonly scrollers = new Map<PageId, HTMLElement>();
  /** The find bar of each preview drawn, by its window. */
  readonly finds = new Map<PageId, (act: FindAct) => void>();
  /** The Markdown buffer each preview drew last. */
  private readonly last = new Map<BufferId, BufferId>();

  constructor(private readonly controller: PreviewController) {}

  /** By its name while its file is not read. */
  private isMarkdown(bufferId: BufferId): boolean {
    const language =
      this.controller.modelOf(bufferId)?.getLanguageId() ??
      languageForPath(bufferOf(this.controller.session, bufferId).file?.path);
    return language === "markdown";
  }

  isPreview(bufferId: BufferId): boolean {
    return this.controller.session.buffers.get(bufferId)?.kind === "preview";
  }

  toggle(): void {
    const s = this.controller.session;
    const win = currentWindowIfAny(s);
    if (
      win === undefined ||
      (!this.isPreview(win.bufferId) &&
        previewWindow(s, win.id) === undefined &&
        !this.isMarkdown(win.bufferId))
    ) {
      this.controller.runStep(failed(s, NOT_MARKDOWN));
      return;
    }
    this.controller.runStep(togglePreview(s));
  }

  /** A file a link in `preview` names. */
  open(preview: BufferId, path: string, at: Pos | undefined): void {
    const own = windowShowing(this.controller.session, preview);
    this.controller.runStep(
      openOutside(this.controller, {
        file: machineFile(path),
        ...(own === undefined ? {} : { beside: own }),
        ...(at === undefined ? {} : { at }),
      }),
    );
  }

  get current(): boolean {
    const s = this.controller.session;
    const win = currentWindowIfAny(s);
    return win !== undefined && this.isPreview(win.bufferId);
  }

  /**
   * What `preview` draws now: what its bound window shows when that is
   * Markdown, else what it drew last.
   */
  source(preview: BufferId): PreviewSource | undefined {
    const s = this.controller.session;
    const bound = previewOf(s, preview);
    const drawable = (bufferId: BufferId | undefined) =>
      bufferId !== undefined &&
      isLoaded(s, bufferId) &&
      this.isMarkdown(bufferId);
    const shown =
      bound === undefined ? undefined : s.windows.get(bound)?.bufferId;
    const of = drawable(shown) ? shown : this.last.get(preview);
    if (of === undefined || !drawable(of)) return undefined;
    this.last.set(preview, of);
    const entry = bufferOf(s, of);
    const model = this.controller.modelOf(of);
    if (model === undefined) return { kind: "unread", bufferId: of };
    const m = [...this.controller.windows.mounted.values()].find(
      (one) => one.windowId === bound && one.bufferId === of,
    );
    const cursors = m?.engine.cursors;
    const line =
      cursors === undefined ? undefined : primaryOf(cursors)?.head.lineNumber;
    return {
      kind: "drawn",
      bufferId: of,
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
   * The engine asked for a search's line with the preview current: the find bar
   * searches the drawing instead. Answers whether it did.
   */
  search(): boolean {
    const { session, line: asked } = this.controller;
    const line = this.controller.windows.current?.engine.awaitedLine;
    if (!this.current || !isSearchLine(line)) return false;
    asked.cancelLine();
    if (session.current !== undefined)
      this.finds.get(session.current)?.("open");
    return true;
  }

  /**
   * Answers what the engine is typed now: nothing for a key that scrolls or a
   * `g` that may, and that `g` with the key after it when they were not `gg`.
   * The find bar's own keys are taken by main before the page.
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
    if (el !== undefined) scrollBody(el, action);
    return [];
  }
}
