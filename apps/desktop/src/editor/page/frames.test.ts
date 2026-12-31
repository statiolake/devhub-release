// @vitest-environment jsdom
/** What the Editor's chrome says of a window: its status line. */

import { withOwnBuffer } from "../session/ownBuffers";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../session/model";
import { addList, updateBuffer } from "../session/buffers";
import { setModified } from "../session/session.testKit";
import { addEntry } from "../session/model";
import { openPath } from "../session/open";
import { oneWindow, aWindow } from "../core/tree.testKit";
import { statusItems } from "./Chrome";
import { statusLine } from "./frames";

const start = (): Session => oneWindow();

describe("a container file's marks", () => {
  it("is `api:` before its path and `コンテナ` in the status", () => {
    const s = openPath(start(), {
      file: { on: "toolchain", path: "/usr/lib/rustlib/src/lib.rs" },
    }).session;
    const state = { mode: "normal", cursors: 1, line: 1, column: 1 } as const;
    expect(statusLine(s, aWindow(1), state, "api")).toMatchObject({
      name: "api:/usr/lib/rustlib/src/lib.rs",
      flags: ["コンテナ"],
    });
    // Before main has said the container's name.
    expect(statusLine(s, aWindow(1), state).name).toBe(
      "container:/usr/lib/rustlib/src/lib.rs",
    );
  });
});

describe("the status bar's 未信頼", () => {
  it("says why, and its press asks about the folder that waits", () => {
    const asked: (string | null)[] = [];
    const none = () => undefined;
    for (const folder of [null, "/home/user/lib"]) {
      const item = statusItems(
        {
          ...statusLine(start(), aWindow(1), {
            mode: "normal",
            cursors: 1,
            line: 1,
            column: 1,
          }),
          untrusted: { reason: "信頼していないため", folder },
        },
        none,
        none,
        (one) => asked.push(one),
      ).find((one) => one.id === "editor.untrusted");
      expect(item).toMatchObject({
        text: "未信頼",
        tooltip: "信頼していないため（クリックで信頼を確認）",
      });
      item?.press?.();
    }
    expect(asked).toEqual([null, "/home/user/lib"]);
  });
});

describe("a window's status", () => {
  it("says the name, modified, the flags in words, the mode, the cursors and the position", () => {
    const s = setModified(start(), 1, true);
    expect(
      statusLine(s, aWindow(1), {
        mode: "insert",
        cursors: 3,
        line: 4,
        column: 2,
      }),
    ).toEqual({
      name: "[無名]",
      modified: true,
      flags: [],
      mode: "挿入",
      cursors: "カーソル 3 個",
      position: "4 行、2 列",
    });
    expect(
      statusLine(start(), aWindow(1), {
        mode: "visualLine",
        cursors: 1,
        line: 1,
        column: 1,
      }),
    ).toEqual({
      name: "[無名]",
      modified: false,
      flags: [],
      mode: "ビジュアル 行",
      position: "1 行、1 列",
    });
  });

  it("says a read-only buffer, and what stands about its file as an item that is pressed", () => {
    const s = updateBuffer(start(), 1, { readOnly: true });
    const state = { mode: "normal", cursors: 1, line: 1, column: 1 } as const;
    const press = vi.fn();
    const line = statusLine(s, aWindow(1), state, undefined, {
      text: "競合",
      detail: "a.txt がディスク上で変更されました",
      press,
    });
    expect(line.flags).toEqual(["読み取り専用"]);
    const none = () => undefined;
    const item = statusItems(line, none, none, none).find(
      (one) => one.id === "editor.file",
    );
    expect(item).toMatchObject({ text: "競合", tone: "warning" });
    item?.press?.();
    expect(press).toHaveBeenCalledOnce();
  });
});

describe("what is not a text", () => {
  const none = () => undefined;
  const ids = (line: Parameters<typeof statusItems>[0]) =>
    statusItems(line, none, none, none).map(
      (one) => `${one.id} ${one.text ?? ""}`,
    );
  const at = {
    mode: "normal",
    cursors: 1,
    line: 3,
    column: 7,
    rows: 40,
  } as const;

  const showing = ({ session, bufferId }: ReturnType<typeof addList>) => ({
    ...session,
    windows: new Map(
      [...session.windows].map(([id, w]) => [id, { ...w, bufferId }]),
    ),
  });

  it("a list says its mode and its line of how many, not that it is read-only", () => {
    const list = addList(start(), { title: "診断", text: "a\nb" });
    expect(ids(statusLine(showing(list), aWindow(1), at))).toEqual([
      "editor.mode ノーマル",
      "editor.position 3/40",
    ]);
  });

  it("a Markdown preview says its name and nothing of the editor under it", () => {
    const session = start();
    const preview = addEntry(session, {
      kind: "preview",
      previewOf: aWindow(1),
    });
    expect(
      ids(statusLine(showing(preview), aWindow(1), { ...at, rows: 1 })),
    ).toEqual(["editor.page Markdown プレビュー"]);
  });

  it("the LSP trace says its name and nothing of the editor under it", () => {
    const shown = showing(withOwnBuffer(start(), "lspTrace"));
    expect(ids(statusLine(shown, aWindow(1), { ...at, rows: 1 }))).toEqual([
      "editor.page LSP トレース",
    ]);
  });

  it("the file tree says what it is and its row, and has no mode; none while it is empty", () => {
    const shown = showing(withOwnBuffer(start(), "files"));
    expect(ids(statusLine(shown, aWindow(1), at))).toEqual([
      "editor.page ファイルツリー",
      "editor.position 3/40",
    ]);
    expect(ids(statusLine(shown, aWindow(1), { ...at, rows: 0 }))).toEqual([
      "editor.page ファイルツリー",
    ]);
  });
});
