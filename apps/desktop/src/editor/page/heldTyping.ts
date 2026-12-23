/**
 * What is typed at a file still being read (`docs/editor.md` "Files on the
 * Workspace's machine"): held, in order, and given to the file once its text
 * is there, but for a command apart from the text, which runs at once
 * (`core/unread.ts`), so a file that does not come can always be left. What
 * was typed at it goes with it then, and is said to be when it did not come.
 */

import type { ParserState } from "../core/parser";
import { oneNormalCommand } from "../core/insert/keys";
import type { CmdlineKind } from "../core/cmdline";
import { droppedKeys } from "../core/engine";
import type { InsertLogItem } from "../core/repeat";
import { isTyping, type Key } from "../core/types";
import { UnreadReader, type UnreadKeys } from "../core/unread";
import {
  currentWindowIfAny,
  type BufferNumber,
  type Session,
} from "../session/model";
import type { Mounted } from "./editorWindows";

/**
 * One thing typed at a file being read: a key, an IME's commit, or a line
 * submitted, with the command it was typed into (`3:`, `d/`) and whether
 * that was opened from insert mode, for one command.
 */
type HeldInput =
  | InsertLogItem
  | {
      readonly line: string;
      readonly into: ParserState;
      readonly inserting: boolean;
    };

/** What the held typing needs of the controller (`EditorController.heldTarget`). */
export interface HeldTypingTarget {
  readonly session: Session;
  beingRead(buffer: BufferNumber): boolean;
  /** Whether buffer `buffer`'s file was not opened: no text of its is to come. */
  notOpened(buffer: BufferNumber): boolean;
  /** The current window; it throws where there is none on screen. */
  current(): Mounted;
  /** Whether a command line is open over the current window: the keys are its. */
  lineOpen(): boolean;
  /** Run `f` as one engine call of `m`'s. */
  run<T>(m: Mounted, f: () => T): T;
  /** Run `f`, which changes a model outside the engines. */
  outside<T>(f: () => T): T;
  /** A key, a commit or a line, as it is typed at the page. */
  handleKey(key: Key): void;
  handleCommit(text: string): void;
  handleLine(line: string): void;
  say(text: string): void;
}

export class HeldTyping {
  /** What was typed at the current window's file while it is read (`heldAt`): given to it once it is. */
  private readonly held: HeldInput[] = [];
  /** The window and the buffer the keys are typed at. */
  private heldAt: string | undefined;
  private giving = false;
  /** Which of what is typed there runs at once. */
  private readonly unread: UnreadReader;

  constructor(
    private readonly editor: HeldTypingTarget,
    keys: UnreadKeys,
  ) {
    this.unread = new UnreadReader(keys);
  }

  /** Whether the current window's file is being read. */
  private reading(): boolean {
    const win = currentWindowIfAny(this.editor.session);
    return win !== undefined && this.editor.beingRead(win.buffer);
  }

  /**
   * Take `input`, typed at the current window's file while it is being
   * read: what is apart from the text runs at once, the rest is held for
   * it. False where the window's engine takes it.
   */
  typed(input: InsertLogItem): boolean {
    if (this.giving || !this.reading()) return false;
    this.held.push(input);
    if ("commit" in input) {
      this.unread.commit();
      return true;
    }
    const now = this.unread.key(input.key);
    if (now === 0) return true;
    const m = this.editor.current();
    for (const one of this.held.splice(-now))
      if ("key" in one)
        this.editor.run(m, () => {
          m.engine.handleKey(one.key);
        });
    return true;
  }

  /**
   * Whether a line of `kind` waits as a key does: for the current window's
   * file, still being read, unless it is apart from the text; for what was
   * typed before the line opened, once that file is there.
   */
  lineWaits(kind: CmdlineKind, line: string): boolean {
    if (this.giving) return false;
    return this.reading()
      ? !this.unread.line(kind, line)
      : this.held.length > 0;
  }

  /** `line`, typed into the command `into`, given once what it waits for is there. */
  holdLine(into: ParserState, line: string): void {
    // Opened by a chord while text was typed: from insert mode, as there.
    this.held.push({ line, into, inserting: this.unread.inserting });
    this.give();
  }

  /**
   * The keys are typed at the current window's buffer: once that is
   * another, what was held for the one before is dropped, because the
   * person left it. While it is given, what is left of it follows the
   * command that led to the next (`gd`, `:w | e other`).
   */
  follow(): void {
    const win = currentWindowIfAny(this.editor.session);
    const at =
      win === undefined ? undefined : `${String(win.id)}:${String(win.buffer)}`;
    if (at === this.heldAt) return;
    this.heldAt = at;
    if (this.giving) return;
    this.drop();
  }

  private drop(): void {
    this.held.length = 0;
    this.unread.reset();
  }

  /**
   * Give what is held, in order, until one makes a window current whose
   * file is being read. While a command line is open the keys are its:
   * what was typed before it is given once it is left or submitted.
   */
  give(): void {
    if (this.giving || this.reading()) return;
    if (this.editor.lineOpen()) return;
    this.giving = true;
    try {
      while (this.held.length > 0 && !this.reading())
        this.giveOne(this.held.shift() as HeldInput);
    } finally {
      this.giving = false;
    }
    if (this.held.length === 0) this.unread.reset();
  }

  private giveOne(input: HeldInput): void {
    if ("line" in input) {
      const m = this.editor.current();
      this.editor.run(m, () => {
        if (input.inserting) m.engine.act(oneNormalCommand);
        m.engine.goOnWith(input.into);
      });
      this.editor.handleLine(input.line);
      return;
    }
    if ("key" in input) {
      this.editor.handleKey(input.key);
      return;
    }
    // Monaco types a commit in insert mode before it is heard here; one
    // held came while the window's input took nothing.
    const m = this.editor.current();
    if (isTyping(m.engine.mode) && !m.engine.awaitsChar)
      this.editor.outside(() => m.view.insert.type(input.commit));
    this.editor.handleCommit(input.commit);
  }

  /** A file was read, or was not opened: its text takes what is held, or there is none to type it on. */
  fileAnswered(): void {
    const win = currentWindowIfAny(this.editor.session);
    if (win === undefined || !this.editor.notOpened(win.buffer)) {
      this.give();
      return;
    }
    const n = this.held.length;
    if (n === 0) return;
    this.drop();
    this.editor.say(droppedKeys(n));
  }
}
