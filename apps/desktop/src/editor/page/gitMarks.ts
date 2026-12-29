/**
 * What git says of the Workspace, as the Editor shows it (`docs/editor.md`
 * "Git"): the marks beside a file's changed lines, which `]c` `[c` and `do`
 * go by (`core/gitLines.ts`), and how each file stands, for the file tree
 * and the status bar.
 *
 * Main reads it, once for everyone (`main/shell/checkoutChanges.ts`), and
 * only while a window drawn here shows a file or the tree (`follow`). A
 * file's lines are compared with git's index as they stand in the buffer,
 * saved or not; the index's text is asked for only of a file that differs
 * from it: one git lists, or one changed here.
 */

import { SETTLED_MS } from "../../model/hand";
import type { EditorPagePorts } from "./controller";
import type { BufferId } from "../core/types";
import { isLargeModel } from "../monaco/options";
import { ownBuffer } from "../session/ownBuffers";
import type { GitBaseWire } from "../../ipc/editorGit";
import {
  GitStates,
  type GitFileChange,
  type GitFileState,
  type GitReading,
} from "../../model/gitChanges";
import { lineChanges, splitLines, type LineChange } from "../../model/lineDiff";
import { failureWords } from "../../shell/failure";
import { hasNoLine, spanOf, type GitLinesNow } from "../core/gitLines";
import { monaco } from "../monaco/load";
import { machinePath } from "../session/model";
import type { EditorWindows } from "./editorWindows";
import type { Loaded } from "./loaded";
import type { EditorController } from "./controller";
import { FALLBACK_ENCODINGS, type Decoding } from "../../model/textEncoding";

/** What this needs of the controller (`EditorController.gitTarget`). */
export interface GitMarksTarget
  extends Pick<EditorController, "session" | "texts"> {
  readonly windows: Pick<EditorWindows, "mounted" | "drawn">;
  readonly ports: Pick<EditorPagePorts, "followGit" | "readGitBase">;
  /** How a file's bytes are read as text (`BufferFiles.decoding`). */
  decoding(): Decoding;
  /** What is drawn of it changed. */
  changed(): void;
}

/** One buffer's marks. */
interface Marked {
  model: monaco.editor.ITextModel;
  /** Which text of the index `base` is, or was asked for. */
  key?: string;
  base?: readonly string[] | { readonly reason: string };
  /** The version of the model `changes` is of. */
  version?: number;
  changes: readonly LineChange[];
  drawn: string[];
  timer?: ReturnType<typeof setTimeout>;
}

const NOT_OF_MACHINE = {
  reason: "このマシンのファイルではありません",
} as const;
const NOT_KNOWN_YET = { reason: "Git の状態を読み込み中です" } as const;

export class GitMarks {
  private reading: GitReading | undefined;
  private following = false;
  private readonly marked = new Map<BufferId, Marked>();
  /** How each file and folder stands: a new one with each reading. */
  states = new GitStates(undefined);

  constructor(private readonly editor: GitMarksTarget) {}

  /** Main's reading. */
  heard(reading: GitReading): void {
    this.reading = reading;
    this.states = new GitStates(reading);
    this.sync();
    this.editor.changed();
  }

  /** Why nothing is shown, when git could not be read. */
  get unread(): string | undefined {
    return this.reading?.kind === "unread" ? this.reading.reason : undefined;
  }

  /** How buffer `buffer`'s file stands. */
  stateOf(buffer: BufferId): GitFileState | undefined {
    const path = this.pathOf(buffer);
    return path === undefined ? undefined : this.states.of(path);
  }

  private pathOf(buffer: BufferId): string | undefined {
    return machinePath(this.editor.session.buffers.get(buffer));
  }

  /** The windows, their buffers or a text changed: what is drawn follows. */
  sync(): void {
    const { windows, session, texts } = this.editor;
    const shown = new Set<BufferId>();
    for (const m of windows.mounted.values())
      if (windows.drawn(m.window)) shown.add(m.buffer);
    const tree = ownBuffer(session, "files");
    const follow = [...shown].some(
      (buffer) => buffer === tree || this.pathOf(buffer) !== undefined,
    );
    if (follow !== this.following) {
      this.following = follow;
      this.editor.ports.followGit(follow);
    }
    for (const buffer of this.marked.keys())
      if (!texts.models.has(buffer)) {
        clearTimeout(this.marked.get(buffer)?.timer);
        this.marked.delete(buffer);
      }
    for (const buffer of shown) {
      const loaded = texts.models.get(buffer);
      if (loaded !== undefined) this.follow(loaded);
    }
  }

  /** One shown buffer: the index's text asked for if it is needed and not here, its lines compared if they changed. */
  private follow(loaded: Loaded): void {
    const { number: buffer, model } = loaded;
    let marked = this.marked.get(buffer);
    if (marked?.model !== model) {
      clearTimeout(marked?.timer);
      // The same object: the index's text still being read is this one's too.
      marked = Object.assign(marked ?? {}, { model, changes: [], drawn: [] });
      delete marked.timer;
      delete marked.version;
      this.marked.set(buffer, marked);
    }
    const key = this.keyOf(loaded);
    if (key === undefined) {
      delete marked.key;
      delete marked.base;
      this.draw(marked, []);
      return;
    }
    if (marked.key !== key) {
      marked.key = key;
      this.ask(marked, key, this.pathOf(buffer) ?? "", loaded);
      return;
    }
    if (
      marked.version === model.getVersionId() ||
      marked.base === undefined ||
      marked.timer !== undefined
    )
      return;
    const typed = marked;
    marked.timer = setTimeout(() => {
      delete typed.timer;
      this.compare(typed);
      this.editor.changed();
    }, SETTLED_MS);
  }

  /** The file of the index the buffer's lines can be compared with, and how git has it; or why they can not. */
  private comparable({ number: buffer, model }: Loaded):
    | {
        readonly path: string;
        readonly head: string | undefined;
        readonly file: GitFileChange | undefined;
      }
    | { readonly reason: string } {
    const path = this.pathOf(buffer);
    if (path === undefined) return NOT_OF_MACHINE;
    const { reading } = this;
    if (reading === undefined) return NOT_KNOWN_YET;
    if (reading.kind === "unread") return { reason: reading.reason };
    if (reading.kind === "none")
      return { reason: "Git のリポジトリの中のファイルではありません" };
    if (isLargeModel(model)) return { reason: "ファイルが大きすぎます" };
    const file = this.states.file(path);
    if (file?.state === "untracked")
      return { reason: "Git が管理していないファイルです" };
    if (file?.state === "conflict")
      return {
        reason:
          "マージが衝突しています。衝突を直して git add すると表示されます",
      };
    return { path, head: reading.head, file };
  }

  /** Which text of the index the buffer is compared with; none: it differs from none, or there is none. */
  private keyOf(loaded: Loaded): string | undefined {
    const its = this.comparable(loaded);
    if ("reason" in its) return undefined;
    // Compared once, it stays so while git says the same: an undo back to
    // the saved text is a comparison, not another question.
    if (
      its.file === undefined &&
      !loaded.modified &&
      this.marked.get(loaded.number)?.key === undefined
    )
      return undefined;
    return `${its.path}\n${its.head ?? ""}\n${its.file?.index ?? ""}`;
  }

  /** Two encodings may both read the index's bytes: the one the buffer's file is in does, where it is one of them. */
  private decodingOf({ file }: Loaded): Decoding {
    const { fallback } = this.editor.decoding();
    return {
      fallback:
        FALLBACK_ENCODINGS.find((one) => one === file?.encoding) ?? fallback,
    };
  }

  private ask(marked: Marked, key: string, path: string, loaded: Loaded): void {
    void this.editor.ports
      .readGitBase(path, this.decodingOf(loaded))
      .catch(
        (error: unknown): GitBaseWire => ({
          kind: "none",
          reason: failureWords(error),
        }),
      )
      .then((base) => {
        // Another text is wanted by now, or the buffer is another's.
        if (marked.key !== key || marked.model.isDisposed()) return;
        marked.base =
          base.kind === "text"
            ? splitLines(base.text)
            : { reason: base.reason };
        delete marked.version;
        this.compare(marked);
        this.editor.changed();
      });
  }

  /** The buffer's lines as they are now, against the index's. */
  private compare(marked: Marked): void {
    const { model, base } = marked;
    if (base === undefined || model.isDisposed()) return;
    marked.version = model.getVersionId();
    if ("reason" in base) {
      this.draw(marked, []);
      return;
    }
    this.draw(
      marked,
      lineChanges(base, hasNoLine(model) ? [] : model.getLinesContent()),
    );
  }

  private draw(marked: Marked, changes: readonly LineChange[]): void {
    marked.changes = changes;
    if (marked.model.isDisposed()) return;
    if (changes.length === 0 && marked.drawn.length === 0) return;
    marked.drawn = marked.model.deltaDecorations(
      marked.drawn,
      changes.map((change) => {
        const { start, count, was } = change;
        const lines = spanOf(change);
        return {
          range: new monaco.Range(lines.start, 1, lines.end, 1),
          options: {
            linesDecorationsClassName: `devhub-git-mark devhub-git-mark-${
              count === 0
                ? start === 0
                  ? "removed-above"
                  : "removed"
                : was.length === 0
                  ? "added"
                  : "changed"
            }`,
            stickiness:
              monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          },
        };
      }),
    );
  }

  /** The changes of `buffer`, of the text as it is now (`GitLines.changes`). */
  changesOf(buffer: BufferId): GitLinesNow {
    const loaded = this.editor.texts.models.get(buffer);
    if (loaded === undefined) return NOT_OF_MACHINE;
    const its = this.comparable(loaded);
    if ("reason" in its) return its;
    this.sync();
    const marked = this.marked.get(buffer);
    if (marked?.key === undefined) return [];
    if (marked.base === undefined) return NOT_KNOWN_YET;
    if ("reason" in marked.base) return marked.base;
    if (marked.version !== marked.model.getVersionId()) this.compare(marked);
    return marked.changes;
  }
}
