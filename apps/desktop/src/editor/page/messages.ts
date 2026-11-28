/**
 * What the message row and the pager show (`docs/editor.md` "The command
 * line, messages and status lines"). An engine keeps its last message until
 * a command says another, so a message is new when it is another object
 * than the one this engine was last seen with. A new one-line message is
 * the row's; a new one of more lines opens the pager (Vim's hit-enter
 * prompt), and the row is empty after it. A command line that ran and said
 * nothing leaves itself on the row (`:noh`, `/foo`), as Vim does.
 */

import type { Engine, Message } from "../core/engine";

export class MessageCenter {
  private readonly seen = new WeakMap<Engine, Message | undefined>();
  /** The row's message. */
  shown: Message | undefined;
  /** The pager's text, while it is open. */
  pager: string | undefined;
  private echo: string | undefined;

  /** The line about to run, shown if it says nothing itself. */
  expectEcho(text: string): void {
    this.echo = text;
  }

  /** Look at `engine`'s message after a command; true when what shows changed. */
  note(engine: Engine): boolean {
    const message = engine.message;
    const echo = this.echo;
    this.echo = undefined;
    const known = this.seen.has(engine) && this.seen.get(engine) === message;
    this.seen.set(engine, message);
    if (known || message === undefined) {
      if (echo === undefined) return false;
      this.shown = { text: echo, error: false };
      return true;
    }
    if (message.text.includes("\n")) {
      this.pager = message.text;
      this.shown = undefined;
    } else {
      this.shown = message;
    }
    return true;
  }

  closePager(): void {
    this.pager = undefined;
  }
}
