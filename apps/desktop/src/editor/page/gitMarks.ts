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

import { isLargeModel } from "../monaco/options";
import { ownBuffer } from "../session/ownBuffers";
import type { GitBaseWire } from "../../ipc/editorGit";
import {
  GitStates,
  type GitFileState,
  type GitReading,
} from "../../model/gitChanges";
import { lineChanges, splitLines, type LineChange } from "../../model/lineDiff";
import { failureWords } from "../../shell/failure";
import type { GitLinesNow } from "../core/gitLines";
import { monaco } from "../monaco/load";
import { machinePath, type BufferNumber, type Session } from "../session/model";
import type { BufferTexts } from "./bufferTexts";
import type { EditorWindows } from "./editorWindows";
import type { Loaded } from "./loaded";

/** What this needs of the controller (`EditorController.gitTarget`). */
export interface GitMarksTarget {
  readonly session: Session;
  readonly texts: BufferTexts;
  readonly windows: Pick<EditorWindows, "mounted" | "drawn">;
  readonly ports: {
    followGit(follow: boolean): void;
    readGitBase(path: string): Promise<GitBaseWire>;
  };
  /** What is drawn of it changed. */
  changed(): void;
}

/** The lines are compared once typing has rested this long. */
const COMPARE_MS = 150;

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

const NOT_KNOWN_YET = { reason: "Git の状態を読み込み中です" } as const;

export class GitMarks {
  private reading: GitReading | undefined;
  private following = false;
  private readonly marked = new Map<BufferNumber, Marked>();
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
  stateOf(buffer: BufferNumber): GitFileState | undefined {
    const path = this.pathOf(buffer);
    return path === undefined ? undefined : this.states.of(path);
  }

  private pathOf(buffer: BufferNumber): string | undefined {
    return machinePath(this.editor.session.buffers.get(buffer));
  }

  /** The windows, their buffers or a text changed: what is drawn follows. */
  sync(): void {
    const { windows, session, texts } = this.editor;
    const shown = new Set<BufferNumber>();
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
      this.ask(marked, key, this.pathOf(buffer) ?? "");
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
    }, COMPARE_MS);
  }

  /** Which text of the index the buffer is compared with; none: it differs from none, or there is none. */
  private keyOf({
    number: buffer,
    model,
    modified,
  }: Loaded): string | undefined {
    const path = this.pathOf(buffer);
    if (
      path === undefined ||
      this.reading?.kind !== "changes" ||
      isLargeModel(model)
    )
      return undefined;
    const file = this.states.file(path);
    if (file === undefined) {
      // Compared once, it stays so while git says the same: an undo back to
      // the saved text is a comparison, not another question.
      if (!modified && this.marked.get(buffer)?.key === undefined)
        return undefined;
    } else if (file.state === "untracked" || file.state === "conflict")
      return undefined;
    return `${path}\n${this.reading.head ?? ""}\n${file?.index ?? ""}`;
  }

  private ask(marked: Marked, key: string, path: string): void {
    void this.editor.ports
      .readGitBase(path)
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
            ? // A byte-order mark is the file's encoding, not its text.
              splitLines(base.text.replace(/^\uFEFF/u, ""))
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
    const lines = model.getLinesContent();
    this.draw(
      marked,
      // An empty text has no line; its buffer has an empty one.
      lineChanges(base, lines.length === 1 && lines[0] === "" ? [] : lines),
    );
  }

  private draw(marked: Marked, changes: readonly LineChange[]): void {
    marked.changes = changes;
    if (marked.model.isDisposed()) return;
    if (changes.length === 0 && marked.drawn.length === 0) return;
    marked.drawn = marked.model.deltaDecorations(
      marked.drawn,
      changes.map(({ start, count, was }) => ({
        range: {
          startLineNumber: Math.max(1, start),
          startColumn: 1,
          endLineNumber: Math.max(1, start, start + count - 1),
          endColumn: 1,
        },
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
      })),
    );
  }

  /** The changes of `buffer`, of the text as it is now (`GitLines.changes`). */
  changesOf(buffer: BufferNumber): GitLinesNow {
    const path = this.pathOf(buffer);
    const loaded = this.editor.texts.models.get(buffer);
    if (path === undefined || loaded === undefined)
      return { reason: "このマシンのファイルではありません" };
    if (this.reading === undefined) return NOT_KNOWN_YET;
    if (this.reading.kind === "unread") return { reason: this.reading.reason };
    if (this.reading.kind === "none")
      return { reason: "Git のリポジトリの中のファイルではありません" };
    if (isLargeModel(loaded.model)) return { reason: "ファイルが大きすぎます" };
    const state = this.states.of(path);
    if (state === "untracked")
      return { reason: "Git が管理していないファイルです" };
    if (state === "conflict")
      return {
        reason:
          "マージが衝突しています。衝突を直して git add すると表示されます",
      };
    this.sync();
    const marked = this.marked.get(buffer);
    if (marked?.key === undefined) return [];
    if (marked.base === undefined) return NOT_KNOWN_YET;
    if ("reason" in marked.base) return marked.base;
    if (marked.version !== marked.model.getVersionId()) this.compare(marked);
    return marked.changes;
  }
}
