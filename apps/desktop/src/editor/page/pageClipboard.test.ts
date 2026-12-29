import { nextMoment } from "../../model/waiting.testKit";
import { describe, expect, it } from "vitest";
import type { Notice } from "../../model/notice";
import { Refusal } from "../../model/refusal";
import { PageClipboard } from "./pageClipboard";

describe("a use of the system clipboard that fails", () => {
  const refused = () => Promise.reject(new Refusal("使用中です"));
  const made = (fails: "readClipboard" | "writeClipboard") => {
    const said: Notice[] = [];
    const clipboard = new PageClipboard(
      {
        readClipboard: () => Promise.resolve("system"),
        writeClipboard: () => Promise.resolve(),
        [fails]: refused,
      },
      (notice) => said.push(notice),
    );
    return { clipboard, said };
  };

  it("a yank is said not to be on it", async () => {
    const { clipboard, said } = made("writeClipboard");
    clipboard.write("text");
    expect(clipboard.read()).toBe("text");
    await nextMoment();
    expect(said).toEqual([
      {
        key: "clipboard",
        level: "error",
        summary: "クリップボードに書き込めませんでした",
        detail: "使用中です",
      },
    ]);
  });

  it("a reading is said to have failed, and the copy stays", async () => {
    const { clipboard, said } = made("readClipboard");
    await clipboard.put("text");
    await clipboard.refresh();
    expect(clipboard.read()).toBe("text");
    expect(said.at(-1)?.summary).toBe("クリップボードを読み込めませんでした");
  });
});
