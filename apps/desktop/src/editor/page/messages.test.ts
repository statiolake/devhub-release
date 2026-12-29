import { describe, expect, it } from "vitest";
import type { Engine } from "../core/engine";
import type { EngineMessage } from "../core/engineCore";
import { MESSAGES_OUTPUT, MessageCenter } from "./messages";
import { fakeOf } from "../../model/fake.testKit";

/** An engine as the message center reads it: its last message. */
function engine(): { engine: Engine; say(message: EngineMessage): void } {
  const held: { message: EngineMessage | undefined } = { message: undefined };
  return {
    engine: fakeOf<Engine>("Engine", held),
    say: (message) => {
      held.message = message;
    },
  };
}

describe("what a command said in one line", () => {
  it("is taken once as an info notice's words, never an error: that is taken for where it belongs", () => {
    const center = new MessageCenter();
    const e = engine();
    e.say({ text: "全 120 行", error: false });
    expect(center.note(e.engine)).toBe(true);
    expect(center.takeInfo()).toBe("全 120 行");
    expect(center.takeInfo()).toBeUndefined();
    expect(center.takeError()).toBeUndefined();
    e.say({
      text: "frob というコマンドはありません",
      code: "E492",
      error: true,
    });
    center.note(e.engine);
    expect(center.takeInfo()).toBeUndefined();
    expect(center.takeError()?.text).toBe("frob というコマンドはありません");
    expect(center.takeError()).toBeUndefined();
  });

  it("a failure Vim says as a plain message (E385 with 'nowrapscan') is an error all the same", () => {
    const center = new MessageCenter();
    const e = engine();
    e.say({
      text: "末尾まで検索しましたが見つかりません: x",
      code: "E385",
      error: false,
    });
    center.note(e.engine);
    expect(center.takeInfo()).toBeUndefined();
    expect(center.takeError()?.code).toBe("E385");
  });
});

describe("a command that said nothing", () => {
  it("says nothing again: the engine's last message is not new", () => {
    const center = new MessageCenter();
    const e = engine();
    expect(center.note(e.engine)).toBe(false);
    e.say({ text: "全 120 行", error: false });
    center.note(e.engine);
    expect(center.takeInfo()).toBe("全 120 行");
    // `:noh` after it says nothing: the same message object is not said twice
    expect(center.note(e.engine)).toBe(false);
    expect(center.takeInfo()).toBeUndefined();
  });
});

describe("a command's output", () => {
  it("of more than one line goes to its command's output buffer; one line is an info notice", () => {
    const center = new MessageCenter();
    const e = engine();
    e.say({ text: "a\nb", error: false, output: ":ls" });
    center.note(e.engine);
    expect(center.takeInfo()).toBeUndefined();
    expect(center.takeOutput()).toEqual({ command: ":ls", text: "a\nb" });
    expect(center.takeOutput()).toBeUndefined();
    // One line of the same command: a notice, no buffer.
    e.say({ text: "a", error: false, output: ":ls" });
    center.note(e.engine);
    expect(center.takeInfo()).toBe("a");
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
