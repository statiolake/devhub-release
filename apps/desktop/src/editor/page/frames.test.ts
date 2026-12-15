/** What the Editor's chrome says of a window: its place's label and its status line. */

import { describe, expect, it } from "vitest";
import type { Session } from "../session/model";
import { setModified, updateBuffer } from "../session/buffers";
import { openPath } from "../session/open";
import { oneWindow } from "../core/testing/tree";
import { CONFLICT_FLAG, paneLabel, statusLine } from "./frames";

const start = (): Session => oneWindow();

describe("a container file's marks (CW6)", () => {
  it("is `[コンテナ]` in its place's label, `api:` before its path and `コンテナ` in the status", () => {
    const s = openPath(start(), {
      path: "/usr/lib/rustlib/src/lib.rs",
      on: "toolchain",
    }).session;
    expect(paneLabel(s, 1)).toBe("[コンテナ] /usr/lib/rustlib/src/lib.rs");
    expect(paneLabel(openPath(start(), { path: "a.ts" }).session, 1)).toBe(
      "a.ts",
    );
    const state = { mode: "normal", cursors: 1, line: 1, column: 1 } as const;
    expect(statusLine(s, 1, state, "api")).toMatchObject({
      name: "api:/usr/lib/rustlib/src/lib.rs",
      flags: ["コンテナ"],
    });
    // Before main has said the container's name.
    expect(statusLine(s, 1, state).name).toBe(
      "container:/usr/lib/rustlib/src/lib.rs",
    );
  });
});

describe("a window's status", () => {
  it("says the name, modified, the flags in words, the mode, the cursors and the position", () => {
    const s = setModified(start(), 1, true);
    expect(
      statusLine(s, 1, { mode: "insert", cursors: 3, line: 4, column: 2 }),
    ).toEqual({
      name: "[無名]",
      modified: true,
      flags: [],
      mode: "挿入",
      cursors: "カーソル 3 個",
      position: "4 行、2 列",
    });
    expect(
      statusLine(start(), 1, {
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

  it("says a read-only buffer and a conflict in Japanese, the conflict as the flag the status bar warns of", () => {
    const s = updateBuffer(start(), 1, {
      readOnly: true,
      conflict: { diskHash: "h" },
    });
    const state = { mode: "normal", cursors: 1, line: 1, column: 1 } as const;
    expect(statusLine(s, 1, state).flags).toEqual([
      "読み取り専用",
      CONFLICT_FLAG,
    ]);
  });
});
