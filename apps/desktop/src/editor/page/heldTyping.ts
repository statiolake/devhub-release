/**
 * What is typed at a file still being read (`docs/editor.md` "Files on the
 * Workspace's machine"). A command apart from the text runs at once
 * (`core/unread.ts`), so a file that does not come can always be left.
 */

import type { InputTarget } from "../monaco/input";
import type { ParserState } from "../core/parser";
import { oneNormalCommand } from "../core/insert/keys";
import type { CmdlineKind } from "../core/cmdline";
import { droppedKeys } from "../core/engine";
import type { InsertLogItem } from "../core/repeat";
import { type BufferId } from "../core/types";
import { UnreadReader, type UnreadKeys } from "../core/unread";
import { currentWindowIfAny } from "../session/model";
import type { EditorController } from "./controller";

/**
 * A line has the command it was typed into (`3:`, `d/`), and whether that was
 * opened from insert mode, for one command.
 */
type HeldInput =
  | InsertLogItem
  | {
      readonly kind: "line";
      readonly line: string;
      readonly into: ParserState;
      readonly inserting: boolean;
    };

export interface HeldTypingTarget
  extends Pick<
      EditorController,
      "session" | "beingRead" | "current" | "run" | "say"
    >,
    Pick<InputTarget, "handleKey" | "handleCommit"> {
  /** The buffer's file was not opened: no text of its is to come. */
  notOpened(bufferId: BufferId): boolean;
  /** A command line open over the current window has the keys. */
  lineOpen(): boolean;
  /** Runs `f`, which changes a model outside the engines. */
  outside<T>(f: () => T): T;
  handleLine(line: string): void;
}

export class HeldTyping {
  private readonly held: HeldInput[] = [];
  /** The window and the buffer the keys are typed at. */
  private heldAt: string | undefined;
  private giving = false;
  private readonly unread: UnreadReader;

  constructor(
    private readonly editor: HeldTypingTarget,
    keys: UnreadKeys,
  ) {
    this.unread = new UnreadReader(keys);
  }

  private reading(): boolean {
    const win = currentWindowIfAny(this.editor.session);
    return win !== undefined && this.editor.beingRead(win.bufferId);
  }

  /**
   * Takes `input`, typed at the current window's file while it is being read.
   * False where the window's engine takes it.
   */
  typed(input: InsertLogItem): boolean {
    if (this.giving || !this.reading()) return false;
    this.held.push(input);
    if (input.kind === "commit") {
      this.unread.commit();
      return true;
    }
    const now = this.unread.key(input.key);
    if (now === 0) return true;
    const m = this.editor.current();
    for (const one of this.held.splice(-now))
      if (one.kind === "key")
        this.editor.run(m, () => {
          m.engine.handleKey(one.key);
        });
    return true;
  }

  /**
   * A line of `kind` waits as a key does: for the current window's file, still
   * being read, unless it is apart from the text; for what was typed before the
   * line opened, once that file is there.
   */
  lineWaits(kind: CmdlineKind, line: string): boolean {
    if (this.giving) return false;
    return this.reading()
      ? !this.unread.line(kind, line)
      : this.held.length > 0;
  }

  holdLine(into: ParserState, line: string): void {
    // Opened by a chord while text was typed: from insert mode, as there.
    this.held.push({
      kind: "line",
      line,
      into,
      inserting: this.unread.inserting,
    });
    this.give();
  }

  /**
   * Once the current window's buffer is another, what was held for the one
   * before is dropped, because the person left it. While it is given, what is
   * left of it follows the command that led to the next (`gd`, `:w | e other`).
   */
  follow(): void {
    const win = currentWindowIfAny(this.editor.session);
    const at =
      win === undefined
        ? undefined
        : `${String(win.id)}:${String(win.bufferId)}`;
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
   * While a command line is open the keys are its: what was typed before it is
   * given once it is left or submitted.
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
    if (input.kind === "line") {
      const m = this.editor.current();
      this.editor.run(m, () => {
        if (input.inserting) m.engine.act(oneNormalCommand);
        m.engine.goOnWith(input.into);
      });
      this.editor.handleLine(input.line);
      return;
    }
    if (input.kind === "key") {
      this.editor.handleKey(input.key);
      return;
    }
    // Monaco types a commit in insert mode before it is heard here; one
    // held came while the window's input took nothing.
    const m = this.editor.current();
    if (m.engine.typesText)
      this.editor.outside(() => m.view.insert.type(input.text));
    this.editor.handleCommit(input.text);
  }

  fileAnswered(): void {
    const win = currentWindowIfAny(this.editor.session);
    if (win === undefined || !this.editor.notOpened(win.bufferId)) {
      this.give();
      return;
    }
    const n = this.held.length;
    if (n === 0) return;
    this.drop();
    this.editor.say(droppedKeys(n));
  }
}
