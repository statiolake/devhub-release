import { describe, expect, it } from "vitest";
import type { Engine, Message } from "../core/engine";
import { MESSAGES_OUTPUT, MessageCenter } from "./messages";

/** An engine as the message center reads it: its last message. */
function engine(): { engine: Engine; say(message: Message): void } {
  const held: { message: Message | undefined } = { message: undefined };
  return {
    engine: held as unknown as Engine,
    say: (message) => {
      held.message = message;
    },
  };
}

describe("the status bar's message", () => {
  it("shows what a command said, never an error: that is taken for where it belongs", () => {
    const center = new MessageCenter();
    const e = engine();
    e.say({ text: '"a.txt" 2L, 7B 書込み', error: false });
    center.note(e.engine);
    expect(center.shown).toBe('"a.txt" 2L, 7B 書込み');
    expect(center.takeError()).toBeUndefined();
    e.say({
      text: "E492: そのコマンドはありません: frob",
      error: true,
    });
    center.note(e.engine);
    // the last thing said was not that write: the status bar is empty
    expect(center.shown).toBeUndefined();
    expect(center.takeError()).toBe("E492: そのコマンドはありません: frob");
    expect(center.takeError()).toBeUndefined();
  });

  it("a failure Vim says as a plain message (E385 with 'nowrapscan') is an error all the same", () => {
    const center = new MessageCenter();
    const e = engine();
    e.say({
      text: "E385: 末尾まで検索しましたが見つかりません: x",
      error: false,
    });
    center.note(e.engine);
    expect(center.shown).toBeUndefined();
    expect(center.takeError()).toMatch(/^E385:/u);
  });
});

describe("a command line that said nothing", () => {
  it("leaves the status bar as it was: what was typed is not echoed", () => {
    const center = new MessageCenter();
    const e = engine();
    center.note(e.engine);
    expect(center.shown).toBeUndefined();
    e.say({ text: '"a.txt" 2L, 7B 書込み', error: false });
    center.note(e.engine);
    // `:noh` after it says nothing: the message stays what it was
    expect(center.note(e.engine)).toBe(false);
    expect(center.shown).toBe('"a.txt" 2L, 7B 書込み');
  });
});

describe("a command's output", () => {
  it("of more than one line goes to its command's output buffer; one line stays the message line", () => {
    const center = new MessageCenter();
    const e = engine();
    e.say({ text: "a\nb", error: false, output: ":ls" });
    center.note(e.engine);
    expect(center.shown).toBeUndefined();
    expect(center.takeOutput()).toEqual({ command: ":ls", text: "a\nb" });
    expect(center.takeOutput()).toBeUndefined();
    // One line of the same command: the message line, no buffer.
    e.say({ text: "a", error: false, output: ":ls" });
    center.note(e.engine);
    expect(center.shown).toBe("a");
    expect(center.takeOutput()).toBeUndefined();
    // More than one line no command named: the messages' buffer.
    e.say({ text: "x\ny", error: false });
    center.note(e.engine);
    expect(center.takeOutput()).toEqual({
      command: MESSAGES_OUTPUT,
      text: "x\ny",
    });
  });
});
