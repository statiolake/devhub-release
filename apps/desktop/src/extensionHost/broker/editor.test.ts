/**
 * A Workspace's `editor` in the broker, through a fake part (its
 * calls as the broker's services take them), a fake Editor page on an
 * in-memory port and a fake main mapping a toolchain's paths.
 */

import { describe, expect, it } from "vitest";
import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import {
  RpcPeer,
  type JsonValue,
  type RpcChannel,
  type RpcMessage,
} from "../../ipc/extensionHost.js";
import type { ApiMemberName, PartRole } from "../../ipc/extensionManifest.js";
import type { Caller, Service, SubscriptionView } from "./broker.js";
import { BrokerEditor } from "./editor.js";

function pair(): [RpcChannel, RpcChannel] {
  const listeners: ((message: unknown) => void)[] = [];
  const end = (index: 0 | 1): RpcChannel => ({
    post: (message: RpcMessage) => {
      const copy: unknown = JSON.parse(JSON.stringify(message));
      setTimeout(() => listeners[1 - index]?.(copy), 0);
    },
    listen: (onMessage) => {
      listeners[index] = onMessage;
    },
    close: () => undefined,
  });
  return [end(0), end(1)];
}

const anomaly = (): void => undefined;
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

function caller(role: PartRole, repository = "me/sample"): Caller {
  return {
    extension: { repository } as BrokerExtension,
    role,
    workspace: role === "ui" ? null : "w1",
    place: "local" as never,
    label: role,
  };
}

function world() {
  const services = new Map<string, Service>();
  const pages = new Map<string, RpcPeer>();
  const published: [string, JsonValue[], string][] = [];
  const subscriptions: SubscriptionView[] = [];
  const mainAsked: unknown[] = [];
  const editor = new BrokerEditor({
    serve: (member, service) => services.set(member, service),
    publish: (member, args, filter) => {
      for (const s of subscriptions)
        if (filter(s)) published.push([member, [...args], s.id]);
    },
    subscriptionsOf: (_member, filter) => subscriptions.filter(filter),
    authorize: (one) => {
      if (one.role === "ui") throw new Error("needs workspaces");
    },
    page: (workspace) => pages.get(workspace),
    // The toolchain's /workspace is the machine's /work.
    paths: (_workspace, paths, to) =>
      Promise.resolve(
        paths.map((path) => {
          const [from, into] =
            to === "machine"
              ? ["/workspace", "/work"]
              : ["/work", "/workspace"];
          return path.startsWith(`${from}/`)
            ? into + path.slice(from.length)
            : null;
        }),
      ),
    main: (_caller, member, args) => {
      mainAsked.push([member, ...args]);
      return Promise.resolve({ text: "on disk" });
    },
  });
  /** An Editor page of `workspace`: its handlers, as `extensionEditor.ts` answers. */
  const page = (workspace: string) => {
    const [pageEnd, brokerEnd] = pair();
    const rpc = new RpcPeer(pageEnd, { name: "broker", anomaly });
    const brokerSide = new RpcPeer(brokerEnd, { name: "page", anomaly });
    pages.set(workspace, brokerSide);
    editor.pageAttached(workspace, brokerSide);
    const got: unknown[] = [];
    rpc.handle("editor/documents", () => ({
      documents: [
        { file: "/work/a.rs", languageId: "rust", version: 4, modified: true },
        {
          file: "/elsewhere/b.rs",
          languageId: "rust",
          version: 1,
          modified: false,
        },
      ],
    }));
    rpc.handle("editor/read", ({ file }) => ({
      buffer: file === "/work/a.rs" ? { text: "fn a", version: 4 } : null,
    }));
    rpc.handle("editor/edit", ({ file, version }) => {
      if (version !== 4)
        throw new Error(
          `E: ${file} changed since the edit was made (version ${String(version)}, now 4): nothing was changed`,
        );
      got.push(["edit", file]);
      return null;
    });
    rpc.handle("editor/listBuffer", (params) => {
      got.push(["list", params]);
      return null;
    });
    rpc.handle("editor/listAppend", ({ id, text }) => {
      got.push(["append", id, text]);
      return null;
    });
    rpc.handle("editor/listClose", ({ id }) => {
      got.push(["close", id]);
      return null;
    });
    rpc.handle("editor/setBufferSetting", ({ file, key, value }) => {
      got.push(["setting", file, key, value]);
      return null;
    });
    rpc.on("editor/decorations", (params) => got.push(["decorations", params]));
    rpc.on("editor/diagnostics", (params) => got.push(["diagnostics", params]));
    return { rpc, got };
  };
  const call = (
    who: Caller,
    member: ApiMemberName,
    ...args: unknown[]
  ): Promise<JsonValue> => {
    const service = services.get(member);
    if (service === undefined) throw new Error(`${member} is not served`);
    return Promise.resolve(service(who, args as JsonValue[], undefined));
  };
  return { editor, page, call, published, subscriptions, mainAsked, pages };
}

describe("a Workspace's editor (XT15)", () => {
  it("sets a setting in a file's buffer on the Workspace's Editor page, a toolchain's file as the machine names it, and refuses without a page", async () => {
    const w = world();
    await expect(
      w.editor.setBufferSetting(
        caller("ui"),
        "w1",
        "/work/a.rs",
        "sample.enabled",
        false,
      ),
    ).rejects.toThrow("w1 has no Editor page");
    const { got } = w.page("w1");
    await w.editor.setBufferSetting(
      caller("ui"),
      "w1",
      "/work/a.rs",
      "sample.enabled",
      false,
    );
    await w.editor.setBufferSetting(
      caller("toolchain"),
      "w1",
      "/workspace/a.rs",
      "sample.enabled",
      null,
    );
    expect(got).toEqual([
      ["setting", "/work/a.rs", "sample.enabled", false],
      ["setting", "/work/a.rs", "sample.enabled", null],
    ]);
  });

  it("lists, reads and edits through the Editor page, and refuses another version", async () => {
    const { page, call } = world();
    const { got } = page("w1");
    const machine = caller("machine");
    expect(
      await call(machine, "workspace.editor.documents", "w1"),
    ).toHaveLength(2);
    expect(
      await call(machine, "workspace.editor.read", "w1", "/work/a.rs"),
    ).toEqual({
      text: "fn a",
      version: 4,
    });
    const edits = [
      {
        range: {
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 1,
        },
        text: "pub ",
      },
    ];
    await call(machine, "workspace.editor.edit", "w1", "/work/a.rs", edits, {
      version: 4,
    });
    await expect(
      call(machine, "workspace.editor.edit", "w1", "/work/a.rs", edits, {
        version: 3,
      }),
    ).rejects.toThrow("changed since the edit was made (version 3, now 4)");
    await expect(
      call(machine, "workspace.editor.edit", "w1", "/work/a.rs", edits, {}),
    ).rejects.toThrow("needs the version");
    expect(got).toEqual([["edit", "/work/a.rs"]]);
  });

  it("names a toolchain part's files in its place: mapped in, mapped out, refused off a mount", async () => {
    const { page, call } = world();
    const { got } = page("w1");
    const toolchain = caller("toolchain");
    expect(await call(toolchain, "workspace.editor.documents", "w1")).toEqual([
      {
        file: "/workspace/a.rs",
        languageId: "rust",
        version: 4,
        modified: true,
      },
    ]);
    expect(
      await call(toolchain, "workspace.editor.read", "w1", "/workspace/a.rs"),
    ).toEqual({ text: "fn a", version: 4 });
    await call(
      toolchain,
      "workspace.editor.edit",
      "w1",
      "/workspace/a.rs",
      [],
      { version: 4 },
    );
    expect(got).toEqual([["edit", "/work/a.rs"]]);
    await expect(
      call(toolchain, "workspace.editor.read", "w1", "/etc/passwd"),
    ).rejects.toThrow("/etc/passwd is not under a mount of the toolchain");
  });

  it("with no Editor page: no documents, the disk read by main, an edit and a list refused", async () => {
    const { call, mainAsked } = world();
    const machine = caller("machine");
    expect(await call(machine, "workspace.editor.documents", "w1")).toEqual([]);
    expect(
      await call(machine, "workspace.editor.read", "w1", "/work/c.rs"),
    ).toEqual({
      text: "on disk",
    });
    expect(mainAsked).toEqual([["workspace.editor.read", "w1", "/work/c.rs"]]);
    await expect(
      call(machine, "workspace.editor.edit", "w1", "/work/c.rs", [], {
        version: 1,
      }),
    ).rejects.toThrow("the Editor of w1 is not open");
    await expect(
      call(machine, "workspace.editor.listBuffer", "w1", "Logs", ""),
    ).rejects.toThrow("the Editor of w1 is not open");
  });

  it("refuses a relative file name", async () => {
    const { page, call } = world();
    page("w1");
    await expect(
      call(caller("machine"), "workspace.editor.read", "w1", "src/a.rs"),
    ).rejects.toThrow("src/a.rs is not an absolute path");
  });

  it("reads a file with no buffer from the disk", async () => {
    const { page, call, mainAsked } = world();
    page("w1");
    await call(caller("machine"), "workspace.editor.read", "w1", "/work/z.rs");
    expect(mainAsked).toHaveLength(1);
  });

  it("refuses another Workspace's editor to a part without workspaces", async () => {
    const { page, call } = world();
    page("w2");
    await expect(
      call(caller("ui"), "workspace.editor.documents", "w2"),
    ).rejects.toThrow("needs workspaces");
  });

  it("keeps decorations and diagnostics for a page attached later, and clears them when the extension goes", async () => {
    const { page, call, editor } = world();
    const machine = caller("machine");
    const items = [
      {
        range: {
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 3,
        },
        role: "added",
      },
    ];
    await call(machine, "decorations.set", "w1", "review", "/work/a.rs", items);
    await call(machine, "diagnostics.set", "w1", "lint", "/work/a.rs", [
      { range: items[0].range, severity: "warning", message: "x" },
    ]);
    const { got } = page("w1");
    await tick();
    expect(got).toEqual([
      [
        "decorations",
        { extension: "me/sample", name: "review", file: "/work/a.rs", items },
      ],
      [
        "diagnostics",
        expect.objectContaining({ name: "lint", file: "/work/a.rs" }),
      ],
    ]);
    editor.extensionGone("me/sample");
    await tick();
    expect(got.slice(2)).toEqual([
      [
        "decorations",
        {
          extension: "me/sample",
          name: "review",
          file: "/work/a.rs",
          items: [],
        },
      ],
      ["diagnostics", expect.objectContaining({ name: "lint", items: [] })],
    ]);
    // Nothing left to give a page attached after.
    const again = page("w1");
    await tick();
    expect(again.got).toEqual([]);
  });

  it("tells a change to each subscriber of the Workspace in its place", async () => {
    const { page, published, subscriptions } = world();
    subscriptions.push(
      {
        repository: "me/sample",
        role: "machine",
        id: "m",
        args: ["w1"],
        workspace: "w1",
      },
      {
        repository: "me/sample",
        role: "toolchain",
        id: "t",
        args: ["w1"],
        workspace: "w1",
      },
      {
        repository: "me/sample",
        role: "machine",
        id: "other",
        args: ["w2"],
        workspace: "w2",
      },
    );
    const { rpc } = page("w1");
    const change = {
      file: "/work/a.rs",
      version: 5,
      changes: [
        {
          range: {
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 1,
          },
          text: "x",
        },
      ],
    };
    rpc.notify("editor/changed", change);
    rpc.notify("editor/changed", { ...change, file: "/elsewhere/b.rs" });
    await tick();
    expect(published).toHaveLength(3);
    expect(published).toEqual(
      expect.arrayContaining([
        ["workspace.editor.onDidChange", [change], "m"],
        [
          "workspace.editor.onDidChange",
          [{ ...change, file: "/workspace/a.rs" }],
          "t",
        ],
        [
          "workspace.editor.onDidChange",
          [{ ...change, file: "/elsewhere/b.rs" }],
          "m",
        ],
      ]),
    );
  });

  it("makes a list buffer the extension appends to and closes; another extension's is refused", async () => {
    const { page, call } = world();
    const { got } = page("w1");
    const machine = caller("machine");
    const id = await call(
      machine,
      "workspace.editor.listBuffer",
      "w1",
      "Logs",
      "one\n",
      {
        follow: true,
        language: "log",
      },
    );
    expect(typeof id).toBe("string");
    await call(machine, "listBuffer.append", id, "two\n");
    await expect(
      call(caller("machine", "someone/else"), "listBuffer.append", id, "x"),
    ).rejects.toThrow("is not a list buffer of this extension");
    await call(machine, "listBuffer.close", id);
    await expect(call(machine, "listBuffer.append", id, "x")).rejects.toThrow(
      "is not a list buffer",
    );
    expect(got).toEqual([
      [
        "list",
        { id, title: "Logs", text: "one\n", language: "log", follow: true },
      ],
      ["append", id, "two\n"],
      ["close", id],
    ]);
  });
});
