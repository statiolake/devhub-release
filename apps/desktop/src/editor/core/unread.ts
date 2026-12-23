/**
 * What is typed at a file still being read, told apart (`docs/editor.md`
 * "Files on the Workspace's machine"): a command that is apart from the
 * text (`apart` in the registry) runs at once, so a file that does not come
 * can always be left; everything else waits for the text.
 *
 * The keys are read as the engine reads them (`parser.ts`, over the page's
 * keymap), and nothing runs here: the page gives the engine the keys that
 * run now, and keeps the others to be typed on the text once it is there,
 * where the engine reads them anew. So of what is kept only one thing is
 * followed: whether it started an insert (`inserts`), because what is typed
 * after that is text until `<Esc>`, a `:q` too.
 */

import type { CmdlineKind } from "./cmdline";
import { ESCAPE_KEYS, keyChar } from "./keys";
import {
  awaitedLine,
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

/** What the keys are read with. */
export interface UnreadKeys {
  readonly registry: Registry;
  readonly keymap: Keymap;
  /** An option's value, for the entries bound only while one is on. */
  option(name: string): unknown;
  /** Whether a line names DevHub's command, not the Editor's. */
  devhubLine(line: string): boolean;
}

/**
 * What a key came to: the start of a command, one apart from the text, one
 * on it (or none at all), or the command line it opens.
 */
type Read = "more" | "apart" | "text" | CmdlineKind;

export class UnreadReader {
  private parser: ParserState = INITIAL;
  private typing = false;

  constructor(private readonly from: UnreadKeys) {}

  /** Whether what is typed now is text: an insert was started and not left. */
  get inserting(): boolean {
    return this.typing;
  }

  /** Nothing typed: the file is another, or what was kept has been given to it. */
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

  /** Whether a line of `kind` is apart from the text: every command of a `:` line; never a search. */
  line(kind: CmdlineKind, line: string): boolean {
    if (kind !== ":") return false;
    const read = readExLine(line, this.from.registry, (one) =>
      this.from.devhubLine(one),
    );
    if (read.kind === "devhub") return true;
    if (read.kind === "action")
      return (
        "error" in read.action ||
        (read.action.kind === "action" &&
          this.from.registry.findAction(read.action.id)?.apart === true)
      );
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
    if (result.command === undefined)
      return result.cancelled === true ? "text" : "more";
    return this.command(result.command);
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
    let line: { readonly kind: CmdlineKind; readonly text: string } | undefined;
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
