/**
 * `:lsp`: the hosts are a fake the test answers.
 */

import type { FileDiagnostics } from "../../../../model/languageRequests";
import { loopTurn } from "../../../../model/waiting.testKit";
import { describe, expect, it } from "vitest";
import type { LspHost, LspInfoView, LspServerRow } from "../../context";
import { lspInfoText } from "../../lspInfo";
import { vim, type Vim } from "../../vim.testKit";
import { lsp, lspWords } from "./lsp";

const RUNNING: LspServerRow = {
  name: "rust-analyzer",
  host: "machine+toolchain",
  state: "running",
  root: "/w",
  pid: 42,
  documents: 2,
  restarts: 0,
  forLanguage: true,
};

class FakeServers implements LspHost {
  readonly asked: string[] = [];
  rows: readonly LspServerRow[] = [RUNNING];
  problems: readonly string[] = [];
  waits: readonly string[] = [];
  refuse: string | undefined;
  #answer<T>(what: string, value: T): Promise<T> {
    this.asked.push(what);
    return this.refuse === undefined
      ? Promise.resolve(value)
      : Promise.reject(new Error(this.refuse));
  }
  info(): LspInfoView {
    this.asked.push("info");
    return {
      buffer: "a.rs",
      language: "rust",
      rows: this.rows,
      problems: this.problems,
      waits: this.waits,
    };
  }
  add(language: string) {
    return this.#answer(`add ${language}`, undefined);
  }
  restart(name: string | undefined) {
    return this.#answer(`restart ${String(name)}`, ["rust-analyzer"]);
  }
  stop(name: string | undefined) {
    return this.#answer(
      `stop ${String(name)}`,
      name === "none" ? [] : ["rust-analyzer"],
    );
  }
  trace(name: string | undefined) {
    return this.#answer(`trace ${String(name)}`, undefined);
  }
  files: readonly FileDiagnostics[] = [];
  diagnostics() {
    return this.#answer("diagnostics", this.files);
  }
}

function lspVim(): { v: Vim; host: FakeServers } {
  const v = vim("|a", { entries: [lsp] });
  const host = new FakeServers();
  Object.assign(v.services as object, { lsp: host });
  return { v, host };
}

describe(":lsp", () => {
  it("shows the servers as they stand for the buffer in its output, `:lsp` alone too", () => {
    const { v, host } = lspVim();
    v.keys(":lsp<CR>");
    // What the page holds now: nothing is waited for.
    expect(v.engine.waiting).toBe(false);
    expect(host.asked).toEqual(["info"]);
    expect(v.engine.message?.output).toBe(":lsp info");
    expect(v.engine.message?.text).toBe(
      [
        "言語サーバー: a.rs (rust)",
        "Name           Host               From  State    Root  Pid  Documents  Restarts  Reason",
        "rust-analyzer  machine+toolchain  -     running  /w    42   2          0",
      ].join("\n"),
    );
    // The notifications a server's part does not hear, each with why.
    host.rows = [
      {
        ...RUNNING,
        name: "copilot",
        host: "ui",
        ignored: [
          { method: "statusNotification", reason: "the legacy form" },
          { method: "didChangeStatus/v2", reason: "the same change again" },
        ],
      },
    ];
    v.keys(":lsp info<CR>");
    expect(v.engine.message?.text.split("\n")[1]).toMatch(/Reason +Ignored$/u);
    expect(v.engine.message?.text).toContain(
      "statusNotification (the legacy form); didChangeStatus/v2 (the same change again)",
    );
    host.rows = [];
    v.keys(":lsp info<CR>");
    expect(v.engine.message?.text).toBe(
      "このワークスペースには言語サーバーが設定されていません。:lsp add で、このファイルの言語のものを設定に追加できます",
    );
    expect(v.engine.lastFailed).toBe(false);
  });

  it("says why each server is not serving the buffer, its language's first, then what keeps others away", () => {
    const view: LspInfoView = {
      buffer: "main.go",
      language: "go",
      rows: [
        {
          name: "pyright",
          host: "machine+toolchain",
          from: "settings",
          state: "none",
          reason: "it is not for go (it takes python)",
          forLanguage: false,
        },
        {
          name: "gopls",
          host: "machine+toolchain",
          from: "settings",
          state: "none",
          reason:
            "root_required: none of go.work, go.mod is in /w/x or a folder above it",
          forLanguage: true,
        },
      ],
      problems: ["machine+toolchain: settings.toml: refused"],
      waits: ["ui: ホストを起動しています"],
    };
    expect(lspInfoText(view).split("\n")).toEqual([
      "言語サーバー: main.go (go)",
      "Name     Host               From      State  Root  Pid  Documents  Restarts  Reason",
      "gopls    machine+toolchain  settings  none   -     -    -          -         root_required: none of go.work, go.mod is in /w/x or a folder above it",
      "pyright  machine+toolchain  settings  none   -     -    -          -         it is not for go (it takes python)",
      "",
      "問題:",
      "  machine+toolchain: settings.toml: refused",
      "",
      "待っているもの:",
      "  ui: ホストを起動しています",
    ]);
    // Nothing but what keeps servers away is still said, never "none configured".
    expect(lspInfoText({ ...view, rows: [] })).toContain(
      "machine+toolchain: settings.toml: refused",
    );
  });

  it("opens Settings at the server to add for the buffer's language", async () => {
    const { v, host } = lspVim();
    v.keys(":lsp add<CR>");
    await loopTurn();
    expect(host.asked).toEqual(["add plaintext"]);
    expect(v.engine.message).toBeUndefined();
  });

  it("restarts and stops by name or all, saying which", async () => {
    const { v, host } = lspVim();
    v.keys(":lsp restart rust-analyzer<CR>");
    await loopTurn();
    // Done: the status bar shows it, nothing is said.
    expect(v.engine.message).toBeUndefined();
    v.keys(":lsp stop<CR>");
    await loopTurn();
    expect(v.engine.message).toBeUndefined();
    // Nothing to act on is not on screen: it is said.
    v.keys(":lsp stop none<CR>");
    await loopTurn();
    expect(v.engine.message?.text).toBe("停止する言語サーバーが動いていません");
    expect(host.asked).toEqual([
      "restart rust-analyzer",
      "stop undefined",
      "stop none",
    ]);
  });

  it("shows the trace, every server's or one's by name", async () => {
    const { v, host } = lspVim();
    v.keys(":lsp trace<CR>");
    await loopTurn();
    v.keys(":lsp trace pyright<CR>");
    await loopTurn();
    expect(host.asked).toEqual(["trace undefined", "trace pyright"]);
    v.keys(":lsp log<CR>");
    expect(v.engine.message?.text).toBe(
      ":lsp log: info、add、restart、stop、trace、format のいずれでもありません",
    );
  });

  it("completes its subcommands, then a server's name for those that take one", () => {
    expect(lspWords([], ["gopls"])).toEqual([
      "info",
      "add",
      "restart",
      "stop",
      "trace",
      "format",
    ]);
    expect(lspWords(["trace"], ["gopls", "pyright"])).toEqual([
      "gopls",
      "pyright",
    ]);
    expect(lspWords(["info"], ["gopls"])).toEqual([]);
    expect(lspWords(["trace", "gopls"], ["gopls"])).toEqual([]);
  });

  it("is an error in the hosts' words, and for what it does not know", async () => {
    const { v, host } = lspVim();
    host.refuse = "no server is named x here";
    v.keys(":lsp stop x<CR>");
    await loopTurn();
    expect(v.engine.message).toMatchObject({
      text: "DevHub: no server is named x here",
      error: true,
    });
    v.keys(":lsp enable<CR>");
    expect(v.engine.message?.text).toBe(
      ":lsp enable: info、add、restart、stop、trace、format のいずれでもありません",
    );
    v.keys(":lsp info x<CR>");
    expect(v.engine.message?.text).toBe("余分な文字があります");
  });
});
