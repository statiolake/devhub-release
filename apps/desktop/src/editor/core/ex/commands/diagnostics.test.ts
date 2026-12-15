/**
 * `:diagnostics`: every file's diagnostics as a result list, through a
 * fake `LspHost`.
 */

import { FakeTree, oneWindow } from "../../testing/tree";
import { describe, expect, it } from "vitest";
import type { FileDiagnostics, LspHost } from "../../context";
import type { Diagnostic } from "../../languageFeatures";
import { editBuffer } from "../../../session/buffers";
import { currentBuffer, type Session, type Step } from "../../../session/model";
import { openPath } from "../../../session/open";
import { vim } from "../../testing/vim";
import { diagnostics } from "./diagnostics";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

const d = (
  line: number,
  column: number,
  severity: Diagnostic["severity"],
  message: string,
  extra: Partial<Diagnostic> = {},
): Diagnostic => ({
  range: {
    startLineNumber: line,
    startColumn: column,
    endLineNumber: line,
    endColumn: column + 1,
  },
  severity,
  message,
  ...extra,
});

function setup(files: readonly FileDiagnostics[] | Error) {
  let s = must(openPath(oneWindow(undefined, "/w"), { path: "a.rs" }));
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
          d(1, 6, "error", "mismatched types\nexpected i32", {
            source: "rustc",
            code: "E0308",
          }),
        ],
      },
      {
        file: { on: "machine", path: "/w/b.rs" },
        diagnostics: [d(3, 2, "warning", "unused")],
      },
    ]);
    v.keys(":diagnostics<CR>");
    expect(v.engine.waiting).toBe(true);
    await flush();
    expect(asked).toEqual(["diagnostics"]);
    await tree.made();
    const list = currentBuffer(session.state).list;
    expect(list?.title).toBe("診断: 2 件");
    // The current buffer's column is the line's bytes (`é` is two), as grep's.
    expect(list?.text).toBe(
      [
        "/w/a.rs:1:7:エラー: mismatched types expected i32 (rustc(E0308))",
        "/w/b.rs:3:2:警告: unused",
      ].join("\n"),
    );
  });

  it("says when there are none, and a host's failure is the command's error", async () => {
    const none = setup([]);
    none.v.keys(":diagnostics<CR>");
    await flush();
    expect(none.v.engine.message?.text).toBe(
      "ワークスペースに診断はありません",
    );
    const failing = setup(new Error("host gone"));
    failing.v.keys(":diagnostics<CR>");
    await flush();
    expect(failing.v.engine.message).toMatchObject({
      text: "E: DevHub: host gone",
      error: true,
    });
  });
});
