/** The page's side of the LSP client: a server's messages, and its edit given to the applier. */

import { describe, expect, it } from "vitest";
import type { Diagnostic } from "../../model/languageRequests";
import { joinFileDiagnostics, pageServerPorts } from "./languageServers";

describe("the page's side of the LSP client", () => {
  it("gives a server's edit to the applier, a refusal with its label DevHub's notice; opens a URI as a link, a failure a notice", async () => {
    const said: string[] = [];
    const failed: string[] = [];
    const opened: string[] = [];
    const ports = pageServerPorts({
      get session(): never {
        throw new Error("not read");
      },
      apply: () => undefined,
      runStep: () => undefined,
      textWindow: () => undefined,
      markJump: () => undefined,
      extensionDiagnostics: () => new Map(),
      lspInfo: () => {
        throw new Error("not asked");
      },
      say: (text) => said.push(text),
      report: (notice) => failed.push(notice.summary),
      ask: () => Promise.resolve(-1),
      focus: () => undefined,
      applyEdit: (edit) =>
        Promise.resolve(
          (edit as unknown[]).length === 0 ? undefined : "E: moved",
        ),
      openLink: (url) => {
        opened.push(url);
        return url === "https://x"
          ? Promise.resolve()
          : Promise.reject(new Error("no Workspace to show it in"));
      },
    });
    expect(await ports.applyEdit({ server: "ra", edit: [] })).toEqual({
      applied: true,
    });
    expect(
      await ports.applyEdit({
        server: "ra",
        label: "Fix",
        edit: [{ kind: "delete", file: { on: "machine", path: "/w/a" } }],
      }),
    ).toEqual({ applied: false, failureReason: "E: moved" });
    expect(
      await ports.showDocument({
        server: "ra",
        target: { kind: "external", uri: "https://x" },
        takeFocus: true,
      }),
    ).toBe(true);
    expect(
      await ports.showDocument({
        server: "copilot",
        target: { kind: "external", uri: "https://y" },
        takeFocus: true,
      }),
    ).toBe(false);
    expect(opened).toEqual(["https://x", "https://y"]);
    expect(
      await ports.ask({
        server: "ra",
        severity: "info",
        text: "?",
        actions: ["a"],
      }),
    ).toBeNull();
    // What failed, in a sentence; the program's own words are not in it.
    expect(failed).toEqual([
      "言語サーバー ra の編集を適用できませんでした。",
      "言語サーバー copilot が求めたリンクを開けませんでした。",
    ]);
    expect(said).toEqual([]);
  });

  it("says a server's error and warning as DevHub's notices, and its other messages in the status bar", () => {
    const said: string[] = [];
    const failed: string[] = [];
    const ports = pageServerPorts({
      get session(): never {
        throw new Error("not read");
      },
      apply: () => undefined,
      runStep: () => undefined,
      textWindow: () => undefined,
      markJump: () => undefined,
      extensionDiagnostics: () => new Map(),
      lspInfo: () => {
        throw new Error("not asked");
      },
      say: (text) => said.push(text),
      report: (notice) => failed.push(`${notice.summary} / ${notice.detail}`),
      ask: () => Promise.resolve(-1),
      focus: () => undefined,
      applyEdit: () => Promise.resolve(undefined),
      openLink: () => Promise.resolve(),
    });
    ports.message({ server: "ra", severity: "error", text: "crashed" });
    ports.message({ server: "ra", severity: "warning", text: "no Cargo.toml" });
    ports.message({ server: "ra", severity: "info", text: "indexing" });
    // The server's words are the sentence; whose they are is under it.
    expect(failed).toEqual([
      "crashed / 言語サーバー ra からの通知です。",
      "no Cargo.toml / 言語サーバー ra からの通知です。",
    ]);
    // An info is one line: the words alone.
    expect(said).toEqual(["indexing"]);
  });
});

describe("joinFileDiagnostics", () => {
  const d = (
    line: number,
    severity: Diagnostic["severity"],
    message: string,
  ): Diagnostic => ({
    range: {
      startLineNumber: line,
      startColumn: 1,
      endLineNumber: line,
      endColumn: 2,
    },
    severity,
    message,
  });

  it("joins the servers' and the extensions' by file, each file's sorted, the files by place and path", () => {
    expect(
      joinFileDiagnostics(
        [
          {
            file: { on: "toolchain", path: "/usr/lib/x.rs" },
            diagnostics: [d(1, "error", "x")],
          },
          {
            file: { on: "machine", path: "/w/b.rs" },
            diagnostics: [d(3, "warning", "late"), d(1, "hint", "early")],
          },
        ],
        new Map([
          ["/w/b.rs", [d(2, "error", "from an extension")]],
          ["/w/a.rs", [d(1, "info", "a")]],
        ]),
      ),
    ).toEqual([
      {
        file: { on: "machine", path: "/w/a.rs" },
        diagnostics: [d(1, "info", "a")],
      },
      {
        file: { on: "machine", path: "/w/b.rs" },
        diagnostics: [
          d(1, "hint", "early"),
          d(2, "error", "from an extension"),
          d(3, "warning", "late"),
        ],
      },
      {
        file: { on: "toolchain", path: "/usr/lib/x.rs" },
        diagnostics: [d(1, "error", "x")],
      },
    ]);
  });
});
