import { describe, expect, it } from "vitest";
import type { EditorNoticeWire } from "../../ipc/editor";
import { EditorNotices, errorNotice } from "./notices";

function board() {
  const reported: EditorNoticeWire[] = [];
  const resolved: string[] = [];
  const notices = new EditorNotices({
    report: (notice) => reported.push(notice),
    resolve: (key) => resolved.push(key),
  });
  return { notices, reported, resolved };
}

describe("the Editor's notices", () => {
  it("an answer asked for is said at the info level, an event with no buttons", () => {
    const { notices, reported } = board();
    notices.report({ summary: "全 3 行", level: "info" });
    expect(reported).toEqual([{ summary: "全 3 行", level: "info" }]);
  });

  it("a fact is said under its key with its buttons' words; a press runs its closure; resolve closes it once", () => {
    const { notices, reported, resolved } = board();
    const ran: string[] = [];
    notices.report({
      key: "held:1",
      summary: "a.txt の何かが続いています",
      actions: [
        { label: "再読み込み", run: () => ran.push("reload") },
        { label: "上書き保存", run: () => ran.push("overwrite") },
      ],
    });
    expect(reported).toEqual([
      {
        key: "held:1",
        summary: "a.txt の何かが続いています",
        actions: [{ label: "再読み込み" }, { label: "上書き保存" }],
        handle: "held:1",
      },
    ]);
    notices.act("held:1", 1);
    expect(ran).toEqual(["overwrite"]);
    notices.resolve("held:1");
    notices.resolve("held:1");
    expect(resolved).toEqual(["held:1"]);
    // a press that crossed the resolve does nothing
    notices.act("held:1", 0);
    expect(ran).toEqual(["overwrite"]);
  });

  it("an event has no key; its buttons get a handle of their own", () => {
    const { notices, reported } = board();
    const ran: string[] = [];
    notices.report({ summary: "b.txt はありません" });
    notices.report({
      summary: "c.txt は既にあります",
      actions: [{ label: "上書き", run: () => ran.push("overwrite") }],
    });
    expect(reported[0]).toEqual({ summary: "b.txt はありません" });
    const handle = reported[1].handle;
    expect(reported[1].key).toBeUndefined();
    expect(handle).toMatch(/^event:/u);
    notices.act(handle ?? "", 0);
    expect(ran).toEqual(["overwrite"]);
  });

  it("an error as a notice: its first line, the rest of its lines the detail", () => {
    expect(errorNotice("ファイル名がありません")).toEqual({
      summary: "ファイル名がありません",
    });
    expect(errorNotice("one\ntwo")).toEqual({
      summary: "one",
      detail: "two",
    });
    expect(errorNotice("\none\ntwo")).toEqual({
      summary: "one",
      detail: "two",
    });
  });
});
