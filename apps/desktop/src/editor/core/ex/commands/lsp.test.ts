/**
 * `:lsp`: the hosts are a fake the test answers.
 */

import { describe, expect, it } from "vitest";
import type { FileDiagnostics, LspHost, LspServerRow } from "../../context";
import { flush } from "../../testing/pending";
import { vim, type Vim } from "../../testing/vim";
import { lsp, lspWords } from "./lsp";

const RUNNING: LspServerRow = {
  name: "rust-analyzer",
  host: "machine+toolchain",
  state: "running",
  root: "/w",
  pid: 42,
  documents: 2,
  restarts: 0,
};

class FakeServers implements LspHost {
  readonly asked: string[] = [];
  rows: readonly LspServerRow[] = [RUNNING];
  refuse: string | undefined;
  #answer<T>(what: string, value: T): Promise<T> {
    this.asked.push(what);
    return this.refuse === undefined
      ? Promise.resolve(value)
      : Promise.reject(new Error(this.refuse));
  }
  info() {
    return this.#answer("info", this.rows);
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
  it("lists the servers as a table, `:lsp` alone too", async () => {
    const { v, host } = lspVim();
    v.keys(":lsp<CR>");
    expect(v.engine.waiting).toBe(true);
    await flush();
    expect(host.asked).toEqual(["info"]);
    expect(v.engine.message?.table?.title).toBe("言語サーバー");
    expect(v.engine.message?.text).toContain(
      "rust-analyzer  machine+toolchain  running  /w  42  2  0",
    );
    host.rows = [];
    v.keys(":lsp info<CR>");
    await flush();
    expect(v.engine.message?.text).toBe(
      "このワークスペースには言語サーバーが設定されていません",
    );
  });

  it("restarts and stops by name or all, saying which", async () => {
    const { v, host } = lspVim();
    v.keys(":lsp restart rust-analyzer<CR>");
    await flush();
    expect(v.engine.message?.text).toBe("rust-analyzer を再起動しました");
    v.keys(":lsp stop<CR>");
    await flush();
    expect(v.engine.message?.text).toBe("rust-analyzer を停止しました");
    v.keys(":lsp stop none<CR>");
    await flush();
    expect(v.engine.message?.text).toBe(
      "stop する言語サーバーが動いていません",
    );
    expect(host.asked).toEqual([
      "restart rust-analyzer",
      "stop undefined",
      "stop none",
    ]);
  });

  it("shows the trace, every server's or one's by name", async () => {
    const { v, host } = lspVim();
    v.keys(":lsp trace<CR>");
    await flush();
    v.keys(":lsp trace pyright<CR>");
    await flush();
    expect(host.asked).toEqual(["trace undefined", "trace pyright"]);
    v.keys(":lsp log<CR>");
    expect(v.engine.message?.text).toBe(
      "E: :lsp log: info、restart、stop、trace、format のいずれでもありません",
    );
  });

  it("completes its subcommands, then a server's name for those that take one", () => {
    expect(lspWords([], ["gopls"])).toEqual([
      "info",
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
    await flush();
    expect(v.engine.message).toMatchObject({
      text: "E: DevHub: no server is named x here",
      error: true,
    });
    v.keys(":lsp enable<CR>");
    expect(v.engine.message?.text).toBe(
      "E: :lsp enable: info、restart、stop、trace、format のいずれでもありません",
    );
    v.keys(":lsp info x<CR>");
    expect(v.engine.message?.text).toBe("E488: 余分な文字があります");
  });
});
