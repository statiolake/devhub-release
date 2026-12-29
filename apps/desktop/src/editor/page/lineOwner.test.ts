// @vitest-environment jsdom
/**
 * The command line (`lineOwner.ts`), in the Editor's page driven whole
 * (`controller.testKit.ts`).
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  settled,
  A,
  B,
  editor,
  ONE,
  pageUnderJsdom,
  type TestEditor,
} from "./controller.testKit";
import { forgetPersonBindings, setPersonBindings } from "./personKeymap";
import { placeTables } from "./placeTables.testKit";

pageUnderJsdom();
afterEach(() => {
  forgetPersonBindings();
});

/** The person has these keys of the Editor's for something else. */
function rebound(...rows: readonly (readonly [string, string, string])[]) {
  setPersonBindings({
    bindings: rows.map(([place, key, command], at) => ({
      keys: [key],
      place,
      command,
      args: [],
      source: ["keybindings", at],
    })),
    taken: [],
    places: placeTables(),
  } as Parameters<typeof setPersonBindings>[0]);
}

/** What stands over `buffer`'s text, and its answers. */
function asked(e: TestEditor, buffer: number): readonly string[] {
  return e
    .asks(buffer)
    .flatMap((one) => [
      one.summary,
      ...(one.actions ?? []).map((action) => action.label),
    ]);
}

describe("the line's own acts, with the person's `:` and `<C-o>` for something else", () => {
  it("a line that failed opens again", async () => {
    const e = await editor();
    e.keys(":");
    const line = e.drawLine();
    rebound(["normal", ":", "motion:right"]);
    line.submit("nosuch");
    expect(e.controller.chrome.now()).toMatchObject({
      awaited: ":",
      lineStart: "nosuch",
    });
  });

  it("a notice's answer runs its line", async () => {
    const e = await editor();
    e.keys("x");
    e.line("q");
    e.take();
    rebound(["normal", ":", "motion:right"]);
    e.press("破棄して閉じる");
    await settled();
    expect(e.take()).toContain("pane close editor:1 --top --force");
  });

  it("and only from the command that asked: what came before it on its line was done", async () => {
    for (const answer of ["破棄して閉じる", "保存して閉じる"]) {
      const e = await editor();
      e.keys("x");
      e.line("s/$/!/ | q");
      await settled();
      e.take();
      e.press(answer);
      await settled();
      const did = e.take().join("\n");
      expect(did).toContain("pane close editor:1");
      expect(did).not.toContain("!!");
    }
  });

  it("given with its !, where its name ends", async () => {
    const e = await editor();
    e.keys("x");
    e.line("1bd | s/$/?/");
    e.press("破棄して閉じる");
    await settled();
    expect(e.controller.session.buffers.get(1)?.listed ?? false).toBe(false);
  });

  it("the chord opens it, from insert mode too, one command and back", async () => {
    const e = await editor();
    rebound(
      ["normal", ":", "motion:right"],
      ["insert", "<C-o>", "insert:deleteWordBefore"],
    );
    e.controller.line.openCommandLine();
    expect(e.controller.chrome.now().awaited).toBe(":");
    e.drawLine().cancel();
    e.keys("i");
    e.controller.line.openCommandLine();
    expect(e.controller.chrome.now().awaited).toBe(":");
    e.drawLine().submit("2");
    expect(e.controller.target.mode).toBe("insert");
  });
});

describe("the command line", () => {
  it("runs a line in the window it was opened in, with what it opened with", async () => {
    const e = await editor();
    e.keys("Vj:");
    expect(e.controller.chrome.now()).toMatchObject({
      awaited: ":",
      lineStart: "'<,'>",
      lineNote: undefined,
    });
    e.drawLine("d").submit();
    expect(e.text).toBe("three");
    expect(e.controller.chrome.now().awaited).toBeUndefined();
  });

  it("each line is a new one", async () => {
    const e = await editor();
    e.keys(":");
    const first = e.controller.chrome.now().lineSerial;
    e.drawLine().submit("2");
    e.keys(":");
    expect(e.controller.chrome.now().lineSerial).toBe(first + 1);
  });

  it("a line naming DevHub's command before its commands have come is run once they have, not refused", async () => {
    let name = () => {};
    const e = await editor({
      named: new Promise((resolve) => {
        name = resolve;
      }),
    });
    e.keys(":");
    e.drawLine().submit("new_workspace");
    expect(e.controller.chrome.now().awaited).toBeUndefined();
    expect(e.take()).toEqual([]);
    // The Editor's own waits for nothing.
    e.keys(":");
    e.drawLine().submit("nohlsearch");
    expect(e.controller.chrome.now().lineNote).toBeUndefined();
    name();
    await settled();
    expect(e.take()).toContain("devhub new_workspace");
    e.keys(":");
    e.drawLine().submit("nosuch");
    expect(e.controller.chrome.now().lineNote).toMatchObject({ error: true });
  });

  it("a line that failed opens again with what was typed and why, until it is edited", async () => {
    const e = await editor();
    e.keys(":");
    const before = e.controller.chrome.now().lineSerial;
    e.drawLine().submit("nosuch");
    expect(e.controller.chrome.now()).toMatchObject({
      awaited: ":",
      lineStart: "nosuch",
      lineNote: { text: "nosuch というコマンドはありません", error: true },
    });
    expect(e.controller.chrome.now().lineSerial).toBeGreaterThan(before);
    expect(e.take()).toEqual([]);
    const again = e.drawLine();
    again.type(":", "nosuc");
    expect(e.controller.chrome.now().lineNote).toBeUndefined();
    again.cancel();
    expect(e.controller.chrome.now()).toMatchObject({
      awaited: undefined,
      lineStart: "",
    });
  });

  it("a close with unsaved changes asks, its answers the line again after `:w` or with `!`", async () => {
    const e = await editor();
    e.keys("x");
    e.take();
    e.line("q");
    expect(e.take()).toEqual([]);
    expect(asked(e, 1)).toEqual([
      '"a.txt" に保存していない変更があります',
      "保存して閉じる",
      "破棄して閉じる",
    ]);
    expect(e.controller.chrome.now().awaited).toBeUndefined();
    e.press("保存して閉じる");
    await settled();
    expect(e.take()).toEqual([
      `write ${A} "ne\\ntwo\\nthree\\n" over #one|two|three|`,
      "host save",
      "windows a.txt",
      "modified ",
      "pane close editor:1 --top",
    ]);
  });

  it("to save writes the buffer the question names, not the current one", async () => {
    const e = await editor({ files: { [A]: ONE, [B]: ONE } });
    e.keys("x");
    e.line(`e ${B}`);
    await settled();
    e.take();
    e.line("bd 1");
    // No window shows it: its page says it, wherever the person is.
    expect(e.take()).toEqual(["notices 1: unsaved:1"]);
    e.press("保存して閉じる");
    await settled();
    const did = e.take();
    expect(did[0]).toMatch(new RegExp(`^write ${A} `, "u"));
    expect(did.filter((one) => one.startsWith("write "))).toHaveLength(1);
    expect(did.some((one) => one.startsWith("report "))).toBe(false);
  });

  it("the question goes with its reason: the changes saved, dropped or undone, its ×, or the window moved on", async () => {
    const e = await editor({ files: { [A]: ONE, [B]: ONE } });
    const ask = () => {
      e.keys("x");
      e.line("q");
      expect(asked(e, 1)).toHaveLength(3);
    };
    ask();
    e.line("e!");
    await settled();
    expect(asked(e, 1)).toEqual([]);
    ask();
    e.line("w");
    await settled();
    expect(asked(e, 1)).toEqual([]);
    ask();
    e.keys("u");
    expect(asked(e, 1)).toEqual([]);
    ask();
    e.asks()[0]?.close?.();
    expect(asked(e, 1)).toEqual([]);
    e.line("q");
    expect(asked(e, 1)).toHaveLength(3);
    e.line(`e ${B}`);
    await settled();
    expect(asked(e, 1)).toEqual([]);
  });

  it("what a key cannot do is said at the cursor, not under a line", async () => {
    const e = await editor({
      files: { [A]: { kind: "refused", reason: "バイナリファイルです" } },
    });
    e.keys("x");
    expect(e.controller.chrome.now().awaited).toBeUndefined();
    expect(e.reported).toEqual([]);
  });

  it("the keys are the line's: held until it is drawn, then typed in it", async () => {
    const e = await editor();
    e.keys(":se");
    expect(e.text).toBe("one\ntwo\nthree");
    const line = e.drawLine();
    expect(line.taken).toEqual(["s", "e"]);
    e.keys("t");
    e.controller.target.handleCommit("あい");
    expect(line.taken).toEqual(["s", "e", "t", "あ", "い"]);
    expect(e.text).toBe("one\ntwo\nthree");
    line.cancel();
    e.keys("x");
    expect(e.text).toBe("ne\ntwo\nthree");
  });

  it("stays, with its text, when its window's text is reloaded under it", async () => {
    const e = await editor();
    e.keys(":");
    const line = e.drawLine("nosuch");
    const serial = e.controller.chrome.now().lineSerial;
    e.changeOnDisk(A, "zero\none\n");
    expect(e.text).toBe("zero\none");
    expect(e.controller.chrome.now()).toMatchObject({
      awaited: ":",
      lineSerial: serial,
    });
    e.keys("x");
    expect(line.text).toBe("nosuchx");
    line.submit("1d");
    expect(e.text).toBe("one");
  });

  it("goes with its window's change to another", async () => {
    const e = await editor({ files: { [A]: ONE, [B]: "bee\nsea\n" } });
    const second = await e.open(B);
    e.place(1);
    e.keys(":");
    const line = e.drawLine();
    e.place(second);
    expect(e.controller.chrome.now().awaited).toBe(":");
    line.submit("1d");
    expect(e.text).toBe("sea");
  });

  it("a line naming DevHub's command is main's to run", async () => {
    const e = await editor();
    e.line("new_workspace");
    await settled();
    expect(e.take()).toEqual(["devhub new_workspace"]);
    expect(e.controller.chrome.now().awaited).toBeUndefined();
  });

  it("a line main refused opens again with why", async () => {
    const e = await editor({
      answer: () => ({ kind: "refused", reason: "いまは実行できません" }),
    });
    e.line("new_workspace");
    await settled();
    expect(e.controller.chrome.now()).toMatchObject({
      awaited: ":",
      lineStart: "new_workspace",
      lineNote: { text: "いまは実行できません", error: true },
    });
  });

  it("a DevHub command's usage is an output buffer", async () => {
    const e = await editor({
      answer: () => ({
        kind: "help",
        command: "new_workspace",
        text: "使い方",
      }),
    });
    e.line("new_workspace --help");
    await settled();
    expect(e.take()[1]).toMatch(/^pane /u);
    expect(
      [...e.controller.session.buffers.values()].map((one) => one.list?.text),
    ).toContain("使い方");
  });

  it("the file tree's command is refused where there is no tree", async () => {
    const e = await editor();
    e.line("files:copy");
    await settled();
    expect(e.controller.chrome.now()).toMatchObject({
      awaited: ":",
      lineStart: "files:copy",
    });
    expect(e.controller.chrome.now().lineNote?.error).toBe(true);
  });

  it("a search counts what it finds as it is typed; leaving it goes back", async () => {
    const e = await editor();
    e.keys("/");
    const line = e.drawLine();
    line.type("/", "t");
    expect(e.controller.chrome.now().lineNote).toEqual({
      text: "1/2",
      error: false,
    });
    line.type("/", "tx");
    expect(e.controller.chrome.now().lineNote).toEqual({
      text: "0/0",
      error: true,
    });
    line.cancel();
    expect(e.controller.chrome.now().lineNote).toBeUndefined();
    expect(e.cursor).toEqual([1, 1]);
    e.keys("/");
    e.drawLine().submit("th");
    expect(e.cursor).toEqual([3, 1]);
    // No match is said by the line as it is typed: nothing after.
    e.keys("/");
    e.drawLine().submit("nosuch");
    expect(e.controller.chrome.now().awaited).toBeUndefined();
    expect(e.take()).toEqual([]);
  });

  it("`<D-q>:` from insert mode runs one command and goes back to it", async () => {
    const e = await editor();
    e.keys("i");
    e.openLine();
    expect(e.controller.chrome.now().awaited).toBe(":");
    e.drawLine().submit("2");
    expect(e.mode).toBe("insert");
    expect(e.cursor).toEqual([2, 1]);
  });

  it("completes what the Editor's own commands take: a directory is listed", async () => {
    const e = await editor();
    e.keys(":");
    const complete = e.drawLine().target.lineCompletion?.();
    const done = await complete?.("e ", 2);
    expect(done).toMatchObject({ from: 2, to: 2 });
    expect(done?.items.map((one) => one.label)).toEqual(
      expect.arrayContaining(["a.txt", "src/"]),
    );
  });

  it("offers the lines typed before, DevHub's commands and the Editor's", async () => {
    const e = await editor();
    e.keys(":");
    const context = e.lineContext(":");
    expect((await context.entries()).map((one) => one.name)).toEqual([
      "new_workspace",
    ]);
    expect(context.editorCommands.some((one) => one.name === "write")).toBe(
      true,
    );
    // A search line has none of DevHub's.
    expect(await e.lineContext("/").entries()).toEqual([]);
  });

  it("a mapping's or a register's `:` line is run by who owns it", async () => {
    const e = await editor();
    e.line("normal :new_workspace\r");
    await settled();
    expect(e.text).toBe("one\ntwo\nthree");
  });
});
