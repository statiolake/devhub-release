/**
 * What an engine says, sorted by where it goes (`docs/editor.md` "What a
 * command says"). An engine keeps its last message until a command says
 * another, so a message is new when it is another object than the one this
 * engine was last seen with.
 */

import type { CommandOutput } from "../../model/commandLine";
import type { Engine } from "../core/engine";
import { saysError, type EngineMessage } from "../core/engineCore";

/** For messages of more than one line that no command named. */
export const MESSAGES_OUTPUT = "メッセージ";

export class MessageCenter {
  private readonly seen = new WeakMap<Engine, EngineMessage | undefined>();
  /** Each of the three is what was said since its `take` last took it. */
  private info: string | undefined;
  private output: CommandOutput | undefined;
  private error: EngineMessage | undefined;

  /** True when the engine said something new. */
  note(engine: Engine): boolean {
    const message = engine.message;
    const known = this.seen.has(engine) && this.seen.get(engine) === message;
    this.seen.set(engine, message);
    if (known || message === undefined) return false;
    if (saysError(message)) {
      this.error = message;
    } else if (isOutput(message)) {
      this.output = {
        command: message.output ?? MESSAGES_OUTPUT,
        text: message.text,
      };
    } else if (message.text !== "") {
      this.info = message.text;
    }
    return true;
  }

  takeError(): EngineMessage | undefined {
    const error = this.error;
    this.error = undefined;
    return error;
  }

  takeOutput(): CommandOutput | undefined {
    const output = this.output;
    this.output = undefined;
    return output;
  }

  takeInfo(): string | undefined {
    const info = this.info;
    this.info = undefined;
    return info;
  }
}

export function isOutput(message: EngineMessage): boolean {
  return message.text.includes("\n");
}
