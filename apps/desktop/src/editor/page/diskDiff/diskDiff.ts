/**
 * A file that changed on disk under unsaved changes, compared with what the
 * person has (「差分を見る」 of the question `BufferFiles` asks, `docs/editor.md`
 * "External change"): the disk's text left, the Editor's right, on the
 * `diffView` extension pages have, over the text of the window. The
 * question's answers are in its own row, so the diff is not under them.
 *
 * It is a page of its own surface, with no extension behind it: what its
 * buttons and keys do is `act`. It shows what is there now (the disk read
 * again, the buffer typed in from another window) and ends with the
 * question.
 */

import { stopFrom } from "../../core/stops";
import type { KeyedEntry } from "../../core/keymapTables";
import type {
  ActionItem,
  PageNode,
  ViewPos,
} from "../../../../../../packages/extension-api/devhub";
import { lineChanges, splitLines } from "../../../model/lineDiff";
import type { BoundCommands } from "../../core/services";
import type { Key } from "../../core/types";
import type { monaco } from "../../monaco/load";
import { editBuffer } from "../../session/buffers";
import {
  windowShowing,
  currentWindowIfAny,
  type BufferNumber,
  type Session,
  type SessionStep,
  type WindowId,
} from "../../session/model";
import type { BufferFiles } from "../bufferFiles";
import {
  ExtensionPage,
  PageSurface,
  type ViewStatus,
} from "../extensionPage/surface";
import { lineOf } from "../../core/gitLines";

/** The action of the toolbar's button for the answer at `at`. */
const answerAction = (at: number): string => `answer:${String(at)}`;

/** The diff's region, the page's own. */
const VIEW = "diff";

/** What the diff needs of the page's controller. */
export interface DiskDiffTarget {
  readonly session: Session;
  readonly files: Pick<
    BufferFiles,
    "conflictAnswers" | "diskText" | "conflictOf"
  >;
  readonly commands: BoundCommands;
  readonly ask: PageSurface["ask"];
  modelOf(buffer: BufferNumber): monaco.editor.ITextModel | undefined;
  nameOf(buffer: BufferNumber): string;
  runStep(step: SessionStep): Promise<void>;
  readonly say: PageSurface["say"];
  writeClipboard(text: string): Promise<void>;
  /** The current window leaves insert or visual mode, and what floats over it goes, as `<Esc>` does. */
  toNormal(): void;
  statusChanged(): void;
  focus(): void;
}

/** What is compared: a buffer, in the window it is drawn over. */
interface Compared {
  readonly buffer: BufferNumber;
  readonly window: WindowId;
  readonly page: ExtensionPage;
  /** The disk's text, and the change it was read for (`BufferFiles.conflictOf`). */
  disk: string;
  hash: string;
  readonly typed: monaco.IDisposable;
}

/** The surface of a page with no extension: what happens on it is `heard`'s. */
class OwnSurface extends PageSurface {
  constructor(
    private readonly heard: (name: string, item: ActionItem) => void,
  ) {
    super();
  }

  override hears(): boolean {
    return true;
  }

  override event(
    _page: ExtensionPage,
    event: Parameters<PageSurface["event"]>[1],
  ): void {
    if (event.event === "action") this.heard(event.name, event.item);
  }
}

export class DiskDiff {
  private readonly surface = new OwnSurface((name, item) => {
    this.act(name, item);
  });
  private compared: Compared | undefined;

  constructor(private readonly controller: DiskDiffTarget) {
    this.surface.ask = (request) => controller.ask(request);
    this.surface.say = (said) => {
      controller.say(said);
    };
    this.surface.boundCommands = controller.commands;
    this.surface.viewMoved = () => {
      controller.statusChanged();
    };
    this.surface.writeClipboard = (text) => controller.writeClipboard(text);
  }

  /** The page drawn over `window`'s text while it shows `buffer`, if one is. */
  over(window: WindowId, buffer: BufferNumber): ExtensionPage | undefined {
    const c = this.compared;
    return c?.window === window && c.buffer === buffer ? c.page : undefined;
  }

  /** What `window`'s status line says while it is drawn over it: the view's, not the text's under it. */
  statusOf(window: WindowId, buffer: BufferNumber): ViewStatus | undefined {
    return this.over(window, buffer)?.viewStatus(VIEW);
  }

  /** Whether the current window's text is under it. */
  get shown(): boolean {
    return this.current !== undefined;
  }

  /** The current window's, when the keys are its. */
  private get current(): ExtensionPage | undefined {
    const win = currentWindowIfAny(this.controller.session);
    return win && this.over(win.id, win.buffer);
  }

  /** Compare `buffer` with its file: over the window that shows it, the current one first. */
  async show(buffer: BufferNumber): Promise<void> {
    const { controller } = this;
    const hash = controller.files.conflictOf(buffer);
    if (hash === undefined) return;
    const disk = await controller.files.diskText(buffer);
    if (disk === undefined || controller.files.conflictOf(buffer) !== hash)
      return;
    const current = currentWindowIfAny(controller.session);
    const window =
      current?.buffer === buffer
        ? current.id
        : (windowShowing(controller.session, buffer) ?? current?.id);
    if (window === undefined) return;
    // The view is read-only: its keys are normal mode's.
    if (window === current?.id) controller.toNormal();
    if (controller.session.windows.get(window)?.buffer !== buffer)
      await controller.runStep(
        editBuffer(controller.session, { buffer, window }),
      );
    const model = controller.modelOf(buffer);
    if (model === undefined) return;
    this.end();
    this.compared = {
      buffer,
      window,
      page: this.surface.open(`disk:${String(buffer)}`, "ディスクとの差分"),
      disk,
      hash,
      typed: model.onDidChangeContent(() => {
        this.draw();
      }),
    };
    this.compared.page.takeKeys = () => {
      controller.focus();
    };
    this.draw();
    this.compared.page.clickView(VIEW);
    controller.statusChanged();
  }

  /** Put away: the text is under it. */
  close(): void {
    if (this.compared === undefined) return;
    this.end();
    this.controller.statusChanged();
    this.controller.focus();
  }

  /** After anything changed: it ends with the question, and reads a file that changed once more again. */
  sync(): void {
    const c = this.compared;
    if (c === undefined) return;
    const { files, session } = this.controller;
    const hash = files.conflictOf(c.buffer);
    if (hash === undefined || !session.windows.has(c.window)) {
      this.end();
      return;
    }
    if (hash === c.hash) return;
    c.hash = hash;
    void files.diskText(c.buffer).then((disk) => {
      // The answer to an earlier change may come after a later one's.
      if (this.compared !== c || c.hash !== hash || disk === undefined) return;
      c.disk = disk;
      this.draw();
    });
  }

  /**
   * A key in its window: the view's (its read-only Vim), but for `:` and
   * `CTRL-W`, which are the window's (`:w!`, `:e!`, another window).
   * Whether it was taken.
   */
  key(key: Key): boolean {
    const page = this.current;
    if (page === undefined || key === ":" || key === "<C-w>") return false;
    page.key(key);
    return true;
  }

  /** `entry` asked for in its window, by no key: the view does it. Whether there is one. */
  does(entry: KeyedEntry): boolean {
    const page = this.current;
    page?.inView((engine) => {
      engine.act(entry);
    });
    return page !== undefined;
  }

  private end(): void {
    const c = this.compared;
    if (c === undefined) return;
    this.compared = undefined;
    c.typed.dispose();
    this.surface.close(c.page.id);
  }

  private draw(): void {
    const c = this.compared;
    const model = c && this.controller.modelOf(c.buffer);
    if (c === undefined || model === undefined) return;
    const regions: PageNode[] = [
      {
        type: "toolbar",
        items: [
          { kind: "text", text: "左: ディスク、右: エディタ" },
          ...this.answers(c).map(({ label }, i) => ({
            kind: "button" as const,
            action: answerAction(i),
            label,
          })),
          { kind: "button", action: "close", label: "閉じる", key: "q" },
        ],
      },
      {
        type: "diffView",
        id: VIEW,
        layout: "sideBySide",
        old: { text: c.disk },
        new: { text: model.getValue() },
        language: model.getLanguageId(),
        actions: [
          { name: "next", label: "次の変更", key: "]c" },
          { name: "previous", label: "前の変更", key: "[c" },
          { name: "close", label: "差分を閉じる", key: "q" },
        ],
      },
    ];
    c.page.rendered(regions);
  }

  private answers(c: Compared) {
    return this.controller.files.conflictAnswers(c.buffer);
  }

  private act(name: string, item: ActionItem): void {
    const c = this.compared;
    if (c === undefined) return;
    const answer = this.answers(c).find((_, i) => name === answerAction(i));
    if (answer !== undefined) {
      answer.run();
      return;
    }
    switch (name) {
      case "close":
        this.close();
        break;
      case "next":
      case "previous":
        if (item.view !== undefined)
          this.go(c, name === "next" ? 1 : -1, item.view.cursor);
        break;
    }
  }

  /** Drawn, its lines compared: the cursor is on the first change. */
  begin(): void {
    const c = this.compared;
    if (c !== undefined) this.go(c, 1, { line: 0 });
  }

  /** To the next change from the cursor, or the previous, on its side; round at the ends, as `]c` in the text. */
  private go(
    c: Compared,
    by: 1 | -1,
    at: Pick<ViewPos, "line" | "side">,
  ): void {
    const mine = this.controller.modelOf(c.buffer)?.getValue();
    if (mine === undefined) return;
    const [here, there] = at.side === "old" ? [mine, c.disk] : [c.disk, mine];
    const lines = lineChanges(splitLines(here), splitLines(there)).map(lineOf);
    if (lines.length === 0) return;
    const line = stopFrom(lines, at.line, by, 1, (a, b) => a - b);
    c.page.inView((engine) => {
      engine.feed([...`${String(line)}Gzz`]);
    });
  }
}
