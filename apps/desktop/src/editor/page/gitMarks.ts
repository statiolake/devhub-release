/**
 * What git says of the Workspace, as the Editor shows it (`docs/editor.md`
 * "Git"): the marks beside a file's changed lines, which `]c` `[c` and `do` go
 * by (`core/gitLines.ts`), and how each file stands, for the file tree and the
 * status bar.
 */

import { ok, refused, type Result } from "../../model/result";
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

export interface GitMarksTarget
  extends Pick<EditorController, "session" | "texts"> {
  readonly windows: Pick<EditorWindows, "mounted" | "drawn">;
  readonly ports: Pick<EditorPagePorts, "followGit" | "readGitBase">;
  decoding(): Decoding;
  changed(): void;
}

interface Marked {
  model: monaco.editor.ITextModel;
  /** Which text of the index `base` is, or was asked for. */
  key?: string;
  base?: Result<readonly string[]>;
  /** The version of the model `changes` is of. */
  version?: number;
  changes: readonly LineChange[];
  drawn: string[];
  timer?: ReturnType<typeof setTimeout>;
}

const NOT_OF_MACHINE = refused("このマシンのファイルではありません");
const NOT_KNOWN_YET = refused("Git の状態を読み込み中です");

export class GitMarks {
  private reading: GitReading | undefined;
  private following = false;
  private readonly marked = new Map<BufferId, Marked>();
  /** A reading makes a new one, never changes this one. */
  states = new GitStates(undefined);

  constructor(private readonly editor: GitMarksTarget) {}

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

  stateOf(bufferId: BufferId): GitFileState | undefined {
    const path = this.pathOf(bufferId);
    return path === undefined ? undefined : this.states.of(path);
  }

  private pathOf(bufferId: BufferId): string | undefined {
    return machinePath(this.editor.session.buffers.get(bufferId));
  }

  sync(): void {
    const { windows, session, texts } = this.editor;
    const shown = new Set<BufferId>();
    for (const m of windows.mounted.values())
      if (windows.drawn(m.windowId)) shown.add(m.bufferId);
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

  /** What the buffer's lines are compared with, or why they can not be. */
  private comparable({ number: buffer, model }: Loaded): Result<{
    readonly path: string;
    readonly head: string | undefined;
    readonly file: GitFileChange | undefined;
  }> {
    const path = this.pathOf(buffer);
    if (path === undefined) return NOT_OF_MACHINE;
    const { reading } = this;
    if (reading === undefined) return NOT_KNOWN_YET;
    if (reading.kind === "unread") return refused(reading.reason);
    if (reading.kind === "none")
      return refused("Git のリポジトリの中のファイルではありません");
    if (isLargeModel(model)) return refused("ファイルが大きすぎます");
    const file = this.states.file(path);
    if (file?.state === "untracked")
      return refused("Git が管理していないファイルです");
    if (file?.state === "conflict")
      return refused(
        "マージが衝突しています。衝突を直して git add すると表示されます",
      );
    return ok({ path, head: reading.head, file });
  }

  /**
   * Which text of the index the buffer is compared with; none where it differs
   * from none, or there is none.
   */
  private keyOf(loaded: Loaded): string | undefined {
    const compared = this.comparable(loaded);
    if (compared.kind === "refused") return undefined;
    const its = compared.value;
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
            ? ok(splitLines(base.text))
            : refused(base.reason);
        delete marked.version;
        this.compare(marked);
        this.editor.changed();
      });
  }

  private compare(marked: Marked): void {
    const { model, base } = marked;
    if (base === undefined || model.isDisposed()) return;
    marked.version = model.getVersionId();
    if (base.kind === "refused") {
      this.draw(marked, []);
      return;
    }
    this.draw(
      marked,
      lineChanges(base.value, hasNoLine(model) ? [] : model.getLinesContent()),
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

  /** The changes are of the text as it is now. */
  changesOf(bufferId: BufferId): GitLinesNow {
    const loaded = this.editor.texts.models.get(bufferId);
    if (loaded === undefined) return NOT_OF_MACHINE;
    const its = this.comparable(loaded);
    if (its.kind === "refused") return its;
    this.sync();
    const marked = this.marked.get(bufferId);
    if (marked?.key === undefined) return ok([]);
    if (marked.base === undefined) return NOT_KNOWN_YET;
    if (marked.base.kind === "refused") return marked.base;
    if (marked.version !== marked.model.getVersionId()) this.compare(marked);
    return ok(marked.changes);
  }
}
