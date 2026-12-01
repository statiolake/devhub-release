/**
 * `:lsp`: the hosts are a fake the test answers.
 */

import { describe, expect, it } from "vitest";
import type { LspHost, LspServerRow } from "../../context";
import { flush } from "../../testing/pending";
import { vim, type Vim } from "../../testing/vim";
import { lsp } from "./lsp";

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
  log(name: string) {
    return this.#answer(`log ${name}`, undefined);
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
    expect(v.engine.message?.table?.title).toBe("Language Servers");
    expect(v.engine.message?.text).toContain(
      "rust-analyzer  machine+toolchain  running  /w  42  2  0",
    );
    host.rows = [];
    v.keys(":lsp info<CR>");
    await flush();
    expect(v.engine.message?.text).toBe(
      "No language server is configured for this Workspace",
    );
  });

  it("restarts and stops by name or all, saying which", async () => {
    const { v, host } = lspVim();
    v.keys(":lsp restart rust-analyzer<CR>");
    await flush();
    expect(v.engine.message?.text).toBe("Restarted rust-analyzer");
    v.keys(":lsp stop<CR>");
    await flush();
    expect(v.engine.message?.text).toBe("Stopped rust-analyzer");
    v.keys(":lsp stop none<CR>");
    await flush();
    expect(v.engine.message?.text).toBe(
      "No language server is running to stop",
    );
    expect(host.asked).toEqual([
      "restart rust-analyzer",
      "stop undefined",
      "stop none",
    ]);
  });

  it("shows a log by name, and needs the name", async () => {
    const { v, host } = lspVim();
    v.keys(":lsp log<CR>");
    expect(v.engine.message?.text).toBe("E471: Argument required");
    v.keys(":lsp log pyright<CR>");
    await flush();
    expect(host.asked).toEqual(["log pyright"]);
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
      "E: :lsp enable: not info, restart, stop, log or format",
    );
    v.keys(":lsp info x<CR>");
    expect(v.engine.message?.text).toBe("E488: Trailing characters");
  });
});
