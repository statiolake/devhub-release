/**
 * `:diagnostics`: every file's diagnostics as a result list, through a
 * fake `LspHost`.
 */

import { nextMoment } from "../../../../model/waiting.testKit";
import { aDiagnostic } from "../../../../model/languageRequests.testKit";
import { machineFile } from "../../../../model/workspaceFile";
import { must, FakeTree, oneWindow } from "../../tree.testKit";
import { describe, expect, it } from "vitest";
import type { FileDiagnostics } from "../../../../model/languageRequests";
import type { LspHost } from "../../context";
import { editBuffer } from "../../../session/buffers";
import { currentBuffer } from "../../../session/model";
import { openPath } from "../../../session/open";
import { listedPlace } from "../../listLine";
import { vim } from "../../vim.testKit";
import { diagnostics } from "./diagnostics";

function setup(files: readonly FileDiagnostics[] | Error) {
  let s = must(
    openPath(oneWindow(undefined, "/w"), { file: machineFile("a.rs") }),
  );
  s = must(editBuffer(s, { buffer: 1 }));
  const tree = new FakeTree(s);
  const session = tree.store;
  const v = vim("fn é() {}\n|x", { entries: [diagnostics], session });
  const asked: string[] = [];
  const host: LspHost = {
    info: () => {
      throw new Error("not asked");
    },
    restart: () => Promise.reject(new Error("not asked")),
    stop: () => Promise.reject(new Error("not asked")),
    trace: () => Promise.reject(new Error("not asked")),
    add: () => Promise.reject(new Error("not asked")),
    diagnostics: () => {
      asked.push("diagnostics");
      return files instanceof Error
        ? Promise.reject(files)
        : Promise.resolve(files);
    },
  };
  Object.assign(v.services as object, { lsp: host });
  return { v, session, asked, tree };
}

describe(":diagnostics", () => {
  it("lists every file's as a result list: severity, one-line message, who said it", async () => {
    const { v, session, asked, tree } = setup([
      {
        file: { on: "machine", path: "/w/a.rs" },
        diagnostics: [
          aDiagnostic(1, 6, "error", "mismatched types\nexpected i32", {
            source: "rustc",
            code: "E0308",
          }),
        ],
      },
      {
        file: { on: "machine", path: "/w/b.rs" },
        diagnostics: [aDiagnostic(3, 2, "warning", "unused")],
      },
    ]);
    v.keys(":diagnostics<CR>");
    expect(v.engine.waiting).toBe(true);
    await nextMoment();
    expect(asked).toEqual(["diagnostics"]);
    await tree.made();
    const list = currentBuffer(session.state).list;
    expect(list?.title).toBe("診断: 2 件");
    expect(list?.text).toBe(
      [
        "/w/a.rs:1:6:エラー: mismatched types expected i32 (rustc(E0308))",
        "/w/b.rs:3:2:警告: unused",
      ].join("\n"),
    );
    // `<CR>` on a line goes to its diagnostic, not to a place in its message.
    expect(list?.text.split("\n").map((one) => listedPlace(one))).toEqual([
      { file: machineFile("/w/a.rs"), line: 1, column: 6 },
      { file: machineFile("/w/b.rs"), line: 3, column: 2 },
    ]);
  });

  it("says when there are none, and a host's failure is the command's error", async () => {
    const none = setup([]);
    none.v.keys(":diagnostics<CR>");
    await nextMoment();
    expect(none.v.engine.message?.text).toBe(
      "ワークスペースに診断はありません",
    );
    const failing = setup(new Error("host gone"));
    failing.v.keys(":diagnostics<CR>");
    await nextMoment();
    expect(failing.v.engine.message).toMatchObject({
      text: "DevHub: host gone",
      error: true,
    });
  });
});
