/** The page's side of the LSP client: `:lsp info`'s rows, and a server's edit given to the applier. */

import { describe, expect, it } from "vitest";
import { pageServerPorts, serverRows } from "./languageServers";

describe("the page's side of the LSP client", () => {
  it("lists one row per (name, root), and a server with none idle", () => {
    expect(
      serverRows([
        {
          host: "machine+toolchain",
          info: {
            servers: [
              { name: "ra", languages: ["rust"], state: "running" },
              { name: "py", languages: ["python"], state: "idle" },
            ],
            instances: [
              {
                name: "ra",
                root: "/w",
                state: "running",
                pid: 9,
                command: ["/bin/ra"],
                documents: ["/w/a.rs", "/w/b.rs"],
                restarts: 1,
              },
            ],
          },
        },
      ]),
    ).toEqual([
      {
        name: "ra",
        host: "machine+toolchain",
        state: "running",
        root: "/w",
        pid: 9,
        documents: 2,
        restarts: 1,
      },
      {
        name: "py",
        host: "machine+toolchain",
        state: "idle",
        documents: 0,
        restarts: 0,
      },
    ]);
  });

  it("gives a server's edit to the applier, a refusal with its label DevHub's notice; opens a URI as a link, a failure a notice", async () => {
    const said: string[] = [];
    const failed: string[] = [];
    const opened: string[] = [];
    const ports = pageServerPorts({
      get session(): never {
        throw new Error("not read");
      },
      apply: () => undefined,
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
      await ports.applyEdit({ server: "ra", label: "Fix", edit: [{}] }),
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
    expect(failed).toEqual([
      "ra (Fix): E: moved",
      "copilot が https://y を開くよう求めました: no Workspace to show it in",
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
      say: (text) => said.push(text),
      report: (notice) => failed.push(notice.summary),
      ask: () => Promise.resolve(-1),
      focus: () => undefined,
      applyEdit: () => Promise.resolve(undefined),
      openLink: () => Promise.resolve(),
    });
    ports.message({ server: "ra", severity: "error", text: "crashed" });
    ports.message({ server: "ra", severity: "warning", text: "no Cargo.toml" });
    ports.message({ server: "ra", severity: "info", text: "indexing" });
    expect(failed).toEqual(["ra: crashed", "ra: no Cargo.toml"]);
    expect(said).toEqual(["ra: indexing"]);
  });
});
