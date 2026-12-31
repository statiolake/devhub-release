/**
 * What is typed at a file still being read, told apart (`page/heldTyping.ts`):
 * a command that is apart from the text (`apart` in the registry) runs at once;
 * everything else waits for the text. Nothing runs here: the page gives the
 * engine the keys that run now, and keeps the others to be typed on the text
 * once it is there, where the engine reads them anew. So of what is kept only
 * one thing is followed: whether it started an insert (`inserts`), because what
 * is typed after that is text until `<Esc>`, a `:q` too.
 */

import type { CmdlineState, CmdlineKind } from "./cmdline";
import { ESCAPE_KEYS, keyChar } from "./keys";
import {
  awaitedLine,
  goesOn,
  INITIAL,
  step,
  type Command,
  type FeedPart,
  type Keymap,
  type ParserState,
} from "./parser";
import { readExLine } from "./ex/parse";
import type { Registry } from "./registry";
import type { Key } from "./types";

export interface UnreadKeys {
  readonly registry: Registry;
  readonly keymap: Keymap;
  option(name: string): unknown;
  devhubLine(line: string): boolean;
}

/** `apart`: a command apart from the text. `text`: one on it, or none at all. */
type Read = "more" | "apart" | "text" | CmdlineKind;

export class UnreadReader {
  private parser: ParserState = INITIAL;
  private typing = false;

  constructor(private readonly from: UnreadKeys) {}

  /** An insert was started and not left. */
  get inserting(): boolean {
    return this.typing;
  }

  /** The file is another, or what was kept has been given to it. */
  reset(): void {
    this.parser = INITIAL;
    this.typing = false;
  }

  /**
   * How many of the keys typed last run now, `key` the last of them: those
   * of a command apart from the text, or those that open a command line
   * (whose own keys are the line's: `line` tells what it comes to). None
   * for a key that waits.
   */
  key(key: Key): number {
    const typed = this.parser.typed.length + 1;
    const read = this.read(key, false);
    return read === "more" || read === "text" ? 0 : typed;
  }

  /** An IME's commit is text, or a character of a command on it: it waits. */
  commit(): void {
    this.parser = INITIAL;
  }

  /** Every command of a `:` line is; never a search. */
  line(kind: CmdlineKind, line: string): boolean {
    if (kind !== ":") return false;
    const read = readExLine(line, this.from.registry, (one) =>
      this.from.devhubLine(one),
    );
    if (read.kind === "devhub") return true;
    if (read.kind === "action") {
      if (read.action.kind === "refused") return true;
      const entry = this.from.registry.findNamed(read.action.value);
      return entry?.kind === "action" && entry.apart === true;
    }
    // One that is no command is refused, which needs no text either.
    return read.commands.every(
      ({ entry, error, range }) =>
        error !== undefined ||
        entry === undefined ||
        (entry.apart === true &&
          (range === undefined || entry.range === "number")),
    );
  }

  private read(key: Key, noremap: boolean): Read {
    if (ESCAPE_KEYS.includes(key)) {
      this.reset();
      return "text";
    }
    const result = step(
      this.parser,
      key,
      this.typing ? "insert" : "normal",
      this.from.keymap,
      {
        recording: false,
        noremap,
        option: (name) => this.from.option(name),
      },
    );
    this.parser = result.state;
    const line = awaitedLine(result.state);
    if (line !== undefined) {
      this.parser = INITIAL;
      return line;
    }
    if (goesOn(result)) return "more";
    return result.command === undefined ? "text" : this.command(result.command);
  }

  private command(command: Command): Read {
    const { registry } = this.from;
    switch (command.kind) {
      case "action": {
        const { apart, inserts } = registry.action(command.id);
        if (apart === true) return "apart";
        if (inserts === true) this.typing = true;
        return "text";
      }
      case "operator":
        if (registry.operator(command.id).inserts === true) this.typing = true;
        return "text";
      case "feed":
        return this.feed(command.parts);
      default:
        return "text";
    }
  }

  /** A binding of the person's: apart when all it runs and types is. */
  private feed(parts: readonly FeedPart[]): Read {
    const inner = new UnreadReader(this.from);
    inner.typing = this.typing;
    // Every part is read, for what the last of them leaves (`typing`).
    const apart = parts.map(
      (part) => part.kind === "command" || inner.all(part.keys, part.noremap),
    );
    this.typing = inner.typing;
    return apart.every(Boolean) ? "apart" : "text";
  }

  /** Whether all that `keys` type is apart from the text, the lines among them included. */
  private all(keys: readonly Key[], noremap: boolean): boolean {
    let line: Pick<CmdlineState, "kind" | "text"> | undefined;
    let apart = true;
    let whole = true;
    for (const key of keys) {
      if (line === undefined) {
        const read = this.read(key, noremap);
        whole = read === "apart";
        if (read === "text") apart = false;
        else if (read !== "more" && read !== "apart")
          line = { kind: read, text: "" };
      } else if (key === "<CR>") {
        if (!this.line(line.kind, line.text)) apart = false;
        line = undefined;
        whole = true;
      } else {
        const char = keyChar(key);
        // A key that edits the line: what it comes to is not followed.
        if (char === undefined) return false;
        line = { kind: line.kind, text: line.text + char };
      }
    }
    return apart && whole;
  }
}
