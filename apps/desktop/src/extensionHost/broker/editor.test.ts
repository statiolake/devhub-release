/**
 * A Workspace's `editor` in the broker, through a fake part (its
 * calls as the broker's services take them), a fake Editor page on an
 * in-memory port and a fake main that says which files a part reaches.
 */

import { aWorkspaceId } from "../../model/ids.testKit.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { PartRole } from "../../../../../packages/extension-api/devhub.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { describe, expect, it } from "vitest";
import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import {
  RpcPeer,
  type RpcChannel,
  type RpcMessage,
} from "../../ipc/extensionHost.js";
import type { ApiMemberName } from "../../model/extensions/apiMembers.js";
import type { Caller } from "../../ipc/extensionAccess.js";
import type { Service } from "./access.js";
import type { SubscriptionView } from "./subscriptions.js";
import { BrokerEditor } from "./editor.js";
import { PartFiles } from "./partFiles.js";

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
    workspace: role === "ui" ? null : aWorkspaceId("w1"),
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
  const filesAsked: unknown[] = [];
  const clock = { now: 0 };
  const editor = new BrokerEditor({
    serve: (member, service) => services.set(member, service),
    publish: (member, args, filter) => {
      for (const s of subscriptions)
        if (filter(s)) published.push([member, [...args], s.id]);
    },
    subscriptionsOf: (_member, filter) => subscriptions.filter(filter),
    page: (workspace) => pages.get(workspace),
    // Every part reaches /work, which a toolchain names /workspace.
    files: new PartFiles({
      now: () => clock.now,
      ask: (_workspace, role, files, to) => {
        filesAsked.push([role, to, ...files]);
        const place = role === "toolchain" ? "/workspace" : "/work";
        const [from, into] =
          to === "machine" ? [place, "/work"] : ["/work", place];
        return Promise.resolve(
          files.map((file) =>
            file.startsWith(`${from}/`)
              ? { file: into + file.slice(from.length) }
              : { beyond: `${file} is beyond this part` },
          ),
        );
      },
    }),
    main: (_caller, member, args) => {
      mainAsked.push([member, ...args]);
      return Promise.resolve({ text: "on disk" });
    },
  });
  /** An Editor page of `workspace`: its handlers, as `extensionEditor.ts` answers. */
  const page = (workspace: WorkspaceId) => {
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
      buffer:
        file === "/work/a.rs"
          ? { text: "fn a", version: 4 }
          : file === "/elsewhere/b.rs"
            ? { text: "the person's own", version: 1 }
            : null,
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
  return {
    editor,
    page,
    call,
    published,
    subscriptions,
    mainAsked,
    filesAsked,
    clock,
    pages,
  };
}

describe("a Workspace's editor", () => {
  it("sets a setting in a file's buffer on the Workspace's Editor page, a toolchain's file as the machine names it, and refuses without a page", async () => {
    const w = world();
    await expect(
      w.editor.setBufferSetting(
        caller("ui"),
        aWorkspaceId("w1"),
        "/work/a.rs",
        "sample.enabled",
        false,
      ),
    ).rejects.toThrow("w1 has no Editor page");
    const { got } = w.page(aWorkspaceId("w1"));
    await w.editor.setBufferSetting(
      caller("ui"),
      aWorkspaceId("w1"),
      "/work/a.rs",
      "sample.enabled",
      false,
    );
    await w.editor.setBufferSetting(
      caller("toolchain"),
      aWorkspaceId("w1"),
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
    const { got } = page(aWorkspaceId("w1"));
    const machine = caller("machine");
    expect(await call(machine, "workspace.editor.documents", "w1")).toEqual([
      { file: "/work/a.rs", languageId: "rust", version: 4, modified: true },
    ]);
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
    const { got } = page(aWorkspaceId("w1"));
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
    ).rejects.toThrow("/etc/passwd is beyond this part");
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

  it.each(["machine", "toolchain"] as const)(
    "reaches no buffer the person opened from outside: a %s part neither opens, reads, edits, marks nor sets one, and hears nothing of it",
    async (role) => {
      const w = world();
      const { rpc, got } = w.page(aWorkspaceId("w1"));
      const who = caller(role);
      const outside = "/elsewhere/b.rs";
      for (const [member, ...args] of [
        ["workspace.editor.open", "w1", outside, { reveal: true }],
        ["workspace.editor.read", "w1", outside],
        ["workspace.editor.edit", "w1", outside, [], { version: 4 }],
        ["decorations.set", "w1", "review", outside, []],
        ["diagnostics.set", "w1", "lint", outside, []],
      ] as const)
        await expect(w.call(who, member, ...args), member).rejects.toThrow(
          `${outside} is beyond this part`,
        );
      await expect(
        w.editor.setBufferSetting(
          who,
          aWorkspaceId("w1"),
          outside,
          "sample.enabled",
          true,
        ),
      ).rejects.toThrow(`${outside} is beyond this part`);
      expect(
        JSON.stringify(await w.call(who, "workspace.editor.documents", "w1")),
      ).not.toContain("elsewhere");
      w.subscriptions.push({
        repository: "me/sample",
        role,
        id: "s1",
        args: ["w1"],
        workspace: aWorkspaceId("w1"),
      });
      rpc.notify("editor/changed", { file: outside, version: 2, changes: [] });
      await tick();
      expect(w.published).toEqual([]);
      expect(w.mainAsked).toEqual([]);
      expect(got).toEqual([]);
    },
  );

  it("has main open a file by its name on the machine", async () => {
    const { call, mainAsked } = world();
    await call(
      caller("toolchain"),
      "workspace.editor.open",
      "w1",
      "/workspace/a.rs",
      { reveal: true },
    );
    expect(mainAsked).toEqual([
      ["workspace.editor.open", "w1", "/work/a.rs", { reveal: true }],
    ]);
  });

  it("asks where a buffer is once for the changes that follow each other, and again later", async () => {
    const w = world();
    const { rpc } = w.page(aWorkspaceId("w1"));
    w.subscriptions.push({
      repository: "me/sample",
      role: "machine",
      id: "s1",
      args: ["w1"],
      workspace: aWorkspaceId("w1"),
    });
    const change = (version: number) => {
      rpc.notify("editor/changed", {
        file: "/work/a.rs",
        version,
        changes: [],
      });
    };
    change(5);
    change(6);
    await tick();
    expect(w.published).toHaveLength(2);
    expect(w.filesAsked).toHaveLength(1);
    w.clock.now += 5_000;
    change(7);
    await tick();
    expect(w.published).toHaveLength(3);
    expect(w.filesAsked).toHaveLength(2);
  });

  it("refuses a relative file name", async () => {
    const { page, call } = world();
    page(aWorkspaceId("w1"));
    await expect(
      call(caller("machine"), "workspace.editor.read", "w1", "src/a.rs"),
    ).rejects.toThrow("src/a.rs is not an absolute path");
  });

  it("reads a file with no buffer from the disk", async () => {
    const { page, call, mainAsked } = world();
    page(aWorkspaceId("w1"));
    await call(caller("machine"), "workspace.editor.read", "w1", "/work/z.rs");
    expect(mainAsked).toHaveLength(1);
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
    const { got } = page(aWorkspaceId("w1"));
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
    const again = page(aWorkspaceId("w1"));
    await tick();
    expect(again.got).toEqual([]);
  });

  it("refuses an edit, a decoration or a diagnostic that is none by its place and field, and keeps what was", async () => {
    const { page, call } = world();
    const { got } = page(aWorkspaceId("w1"));
    const machine = caller("machine");
    const range = {
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 3,
    };
    const edit = (edits: JsonValue) =>
      call(machine, "workspace.editor.edit", "w1", "/work/a.rs", edits, {
        version: 4,
      });
    const decorate = (items: JsonValue) =>
      call(machine, "decorations.set", "w1", "review", "/work/a.rs", items);
    const report = (items: JsonValue) =>
      call(machine, "diagnostics.set", "w1", "lint", "/work/a.rs", items);
    await expect(edit("x")).rejects.toThrow("the edits must be a list");
    await expect(edit([{ range, text: "a" }, { range }])).rejects.toThrow(
      "edits[1].text must be text",
    );
    await expect(
      edit([{ range: { ...range, startColumn: 0 }, text: "a" }]),
    ).rejects.toThrow(
      "edits[0].range.startColumn must be a whole number of 1 or more",
    );
    await expect(decorate([{ range, role: "red" }])).rejects.toThrow(
      "decorations[0].role must be one of error, warning, info, hint, added, removed, changed, accent",
    );
    await expect(
      decorate([{ range, role: "added", hover: 1 }]),
    ).rejects.toThrow("decorations[0].hover must be text");
    await expect(report([null])).rejects.toThrow(
      "diagnostics[0] must be an object",
    );
    await expect(
      report([{ range, severity: "fatal", message: "x" }]),
    ).rejects.toThrow(
      "diagnostics[0].severity must be one of error, warning, info, hint",
    );
    await tick();
    expect(got).toEqual([]);
  });

  it("tells a change to each subscriber of the Workspace in its place", async () => {
    const { page, published, subscriptions } = world();
    subscriptions.push(
      {
        repository: "me/sample",
        role: "machine",
        id: "m",
        args: ["w1"],
        workspace: aWorkspaceId("w1"),
      },
      {
        repository: "me/sample",
        role: "toolchain",
        id: "t",
        args: ["w1"],
        workspace: aWorkspaceId("w1"),
      },
      {
        repository: "me/sample",
        role: "machine",
        id: "other",
        args: ["w2"],
        workspace: aWorkspaceId("w2"),
      },
    );
    const { rpc } = page(aWorkspaceId("w1"));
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
    // The change to a file from outside is told to nobody.
    expect(published).toHaveLength(2);
    expect(published).toEqual(
      expect.arrayContaining([
        ["workspace.editor.onDidChange", [change], "m"],
        [
          "workspace.editor.onDidChange",
          [{ ...change, file: "/workspace/a.rs" }],
          "t",
        ],
      ]),
    );
  });

  it("makes a list buffer the extension appends to and closes; another extension's is refused", async () => {
    const { page, call } = world();
    const { got } = page(aWorkspaceId("w1"));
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
