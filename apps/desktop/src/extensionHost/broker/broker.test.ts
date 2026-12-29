/**
 * The broker on its own: fake hosts, a fake main and a fake page on
 * in-memory ports. What the real hosts show end to end is in
 * `main/extensions/parts.real.test.ts`; here, what only a forged or
 * misbehaving peer can show.
 */

import { nextMoment } from "../../model/waiting.testKit.js";
import { aWorkspaceId } from "../../model/ids.testKit.js";
import type { WorkspaceId } from "../../model/ids.js";
import {
  aBrokerExtension,
  anActiveEditor,
} from "../../ipc/extensionBroker.testKit.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { describe, expect, it } from "vitest";
import type {
  BrokerExtension,
  HostPlaceWire,
  ActiveEditorWire,
} from "../../ipc/extensionBroker.js";
import {
  RPC_ERRORS,
  RpcError,
  RpcPeer,
  type RpcChannel,
  type RpcMessage,
} from "../../ipc/extensionHost.js";
import { effectiveCapabilities } from "../../model/extensions/capabilities.js";
import {
  API_MEMBERS,
  type ApiMember,
} from "../../model/extensions/apiMembers.js";
import { parseManifest } from "../../model/extensions/manifestCheck.js";
import {
  PART_ROLES,
  type ExtensionManifest,
} from "../../model/extensions/manifest.js";
import { localChannels } from "../host.js";
import { Broker } from "./broker.js";
import { Redactions } from "../../model/redactions.js";
import { CallLog, summarizeArguments } from "./callLog.js";
import { manifestText } from "../../model/extensions/manifest.testKit.js";
import type { PartSettingsWire } from "../../model/extensions/extensionSettings.js";

/** The UI part of `repository` as main runs it: its end of the port it has to `broker`. */
function uiPartOf(broker: Broker, repository: string): RpcPeer {
  const [partEnd, brokerEnd] = pair();
  broker.attachUiPart(
    new RpcPeer(brokerEnd, { name: "ui part", anomaly }),
    repository,
  );
  return new RpcPeer(partEnd, { name: "broker", anomaly });
}

/**
 * Messages posted on a `pair` and not yet delivered, across every pair: what
 * `delivered` waits out.
 */
let inFlight = 0;

/**
 * Every message posted so far delivered, and the ones those deliveries posted
 * in turn. Waiting a fixed time instead raced the chain: each hop is a timer
 * set when the previous one ran, so a process descheduled for longer than the
 * wait (every core busy with the other test workers) woke with the wait's own
 * timer due before the chain's next hop.
 */
async function delivered(atLeastMs = 0): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, atLeastMs));
  while (inFlight > 0) await new Promise((resolve) => setTimeout(resolve, 1));
}

/** Two ends of an in-memory port, delivering on a later turn as a port does. */
function pair(): [RpcChannel, RpcChannel] {
  const listeners: ((message: unknown) => void)[] = [];
  const closers: (() => void)[] = [];
  let closed = false;
  const end = (index: 0 | 1): RpcChannel => ({
    post: (message: RpcMessage) => {
      const copy: unknown = JSON.parse(JSON.stringify(message));
      inFlight += 1;
      setTimeout(() => {
        inFlight -= 1;
        if (!closed) listeners[1 - index]?.(copy);
      }, 0);
    },
    listen: (onMessage, onClose) => {
      listeners[index] = onMessage;
      closers[index] = onClose;
    },
    close: () => {
      if (closed) return;
      closed = true;
      for (const closer of closers) closer();
    },
  });
  return [end(0), end(1)];
}

function manifest(activation: readonly string[] = []): ExtensionManifest {
  const parsed = parseManifest(
    manifestText({
      activation,
      command: {
        part: "machine",
        palette: [],
        task: [{ id: "diff", title: "Diff", key: "d" }],
      },
      parts: {
        machine: {
          main: "dist/machine.js",
          capabilities: ["clipboard.read", "ui.notify"],
        },
        toolchain: { main: "dist/toolchain.js", capabilities: [] },
      },
    }),
  );
  if (!parsed.ok) throw new Error("refused");
  return parsed.manifest;
}

/** What the person approved when they said yes to every capability asked. */
function approvedAll(manifest: ExtensionManifest): BrokerExtension["approved"] {
  const out: Partial<Record<(typeof PART_ROLES)[number], string[]>> = {};
  for (const role of PART_ROLES) {
    const part = manifest.parts[role];
    if (part !== undefined) out[role] = [...effectiveCapabilities(role, part)];
  }
  return out as BrokerExtension["approved"];
}

function extension(over: Partial<BrokerExtension> = {}): BrokerExtension {
  return aBrokerExtension({
    repository: "me/sample",
    manifest: manifest(),
    tag: "v1", // What Settings ▸ Extensions' Allow wrote: main configures nothing else.
    approved: { machine: ["clipboard.read", "ui.notify"] },
    directory: "/ext",
    ...over,
  });
}

const anomaly = (): void => undefined;

function setup(config: BrokerExtension) {
  const broker = new Broker({ now: () => 0, log: () => undefined });
  broker.serve("clipboard.read", () => "the clipboard");
  const [mainEnd, brokerMain] = pair();
  const main = new RpcPeer(mainEnd, { name: "broker", anomaly });
  main.handle("ext/deliver", ({ workspace }) => ({
    directory: "/ext",
    root: "/work",
    byTrust: false,
    workspace: {
      id: workspace,
      label: workspace,
      folder: "/work",
      machine: { kind: "local" },
    },
  }));
  // No tree told: none set (a test tells one with `broker/workspaceSettings`).
  main.handle("broker/settingsTree", () => ({}));
  main.handle("ext/workspace", ({ workspace }) => ({
    id: workspace,
    label: workspace,
    folder: "/work",
    machine: { kind: "local" },
  }));
  // Every part reaches /work and nothing else.
  main.handle("ext/files", ({ files }) => ({
    files: files.map((file) =>
      file === "/work" || file.startsWith("/work/")
        ? { file }
        : { beyond: `${file} is beyond this part` },
    ),
  }));
  broker.attachMain(new RpcPeer(brokerMain, { name: "main", anomaly }));
  main.notify("broker/configure", { extensions: [config] });

  /** A host: answers `part/start` for what it is asked to start. */
  const host = (workspace: WorkspaceId, place: HostPlaceWire) => {
    const [hostEnd, brokerEnd] = pair();
    const rpc = new RpcPeer(hostEnd, { name: "broker", anomaly });
    const started: string[] = [];
    rpc.handle("part/start", ({ init }) => {
      started.push(init.role);
      return null;
    });
    broker.attachHost(
      new RpcPeer(brokerEnd, { name: "host", anomaly }),
      workspace,
      ["machine", "toolchain"],
      place,
    );
    return { rpc, started };
  };
  const page = (workspace: WorkspaceId) => {
    const [pageEnd, brokerEnd] = pair();
    broker.attachPage(
      new RpcPeer(brokerEnd, { name: "page", anomaly }),
      workspace,
    );
    return new RpcPeer(pageEnd, { name: "broker", anomaly });
  };
  return { broker, host, page, main };
}

const remote: HostPlaceWire = {
  machine: { kind: "ssh", host: "build-box" },
  container: false,
};

/** What `me/sample`'s part at `rpc` calls of DevHub's API. */
const callsOf =
  (rpc: RpcPeer, role: "machine" | "toolchain" = "machine") =>
  (member: string, ...args: JsonValue[]) =>
    rpc.request("ext/call", { repository: "me/sample", role, member, args });

describe("the broker", () => {
  it("starts what main configured, asking the person nothing", async () => {
    const { host, page } = setup(extension());
    const { started } = host(aWorkspaceId("w1"), remote);
    const editor = page(aWorkspaceId("w1"));
    // Main answers no approval: the broker never asks for one.
    const [a, b] = await Promise.all([
      editor.request("ext/activate", { event: "command" }),
      editor.request("ext/activate", { event: "command" }),
    ]);
    expect(a.activated).toEqual([{ repository: "me/sample", role: "machine" }]);
    expect(b.activated).toEqual(a.activated);
    expect(started).toEqual(["machine"]);
  });

  it("starts an extension that lists no activation event at its first command, and not before", async () => {
    const config = extension();
    expect(config.manifest.activation).toEqual([]);
    const { host, page, broker } = setup(config);
    const { started } = host(aWorkspaceId("w1"), remote);
    const editor = page(aWorkspaceId("w1"));
    // Its host is up, and nothing of it runs.
    await editor.request("ext/info", { name: "me/sample" });
    expect(started).toEqual([]);
    expect(
      broker.info("me/sample").parts.flatMap((part) => part.instances),
    ).toEqual([]);
    const { activated } = await editor.request("ext/activate", {
      event: "command",
    });
    expect(activated).toEqual([{ repository: "me/sample", role: "machine" }]);
    expect(started).toEqual(["machine"]);
  });

  it("starts a part a language activates once the Editor has a buffer of it, in its host now or when the host connects", async () => {
    const { host, page } = setup(
      extension({ manifest: manifest(["language:rust"]) }),
    );
    const editor = page(aWorkspaceId("w1"));
    // No host yet: nothing fails, and nothing starts.
    await expect(
      editor.request("ext/activate", { event: "language:rust" }),
    ).resolves.toEqual({ activated: [] });
    // Its host connects: the part the language activates starts there.
    const first = host(aWorkspaceId("w1"), remote);
    await expect.poll(() => first.started).toEqual(["machine", "toolchain"]);
    // Another language starts nothing; on a host already up, the
    // language starts its parts at once.
    const { started } = host(aWorkspaceId("w2"), remote);
    const other = page(aWorkspaceId("w2"));
    await expect(
      other.request("ext/activate", { event: "language:go" }),
    ).resolves.toEqual({ activated: [] });
    expect(started).toEqual([]);
    const { activated } = await other.request("ext/activate", {
      event: "language:rust",
    });
    expect(activated).toHaveLength(2);
    expect([...started].sort()).toEqual(["machine", "toolchain"]);
  });

  it("tells main an extension's parts, and lets a down part start afresh on Retry", async () => {
    const { host, page, main, broker } = setup(extension());
    host(aWorkspaceId("w1"), remote);
    await page(aWorkspaceId("w1")).request("ext/activate", {
      event: "command",
    });
    const info = await main.request("ext/info", { name: "me/sample" });
    expect(
      info.parts.map((part) => part.instances.map((one) => one.state)),
    ).toEqual([["running"], []]);
    await expect(
      main.request("broker/retry", { repository: "me/sample" }),
    ).resolves.toBeNull();
    // Nothing was down: what runs keeps running.
    expect(broker.info("me/sample").parts[0]?.instances).toHaveLength(1);
  });

  it("leaves a part that waits for the folder's trust unstarted, as no failure, and starts and stops it with the trust", async () => {
    const { host, page, main, broker } = setup(
      extension({ manifest: manifest(["language:rust"]) }),
    );
    let untrusted: string | undefined =
      "拡張機能 Sample は、信頼していないため";
    main.handle("ext/deliver", ({ workspace, role }) =>
      role === "machine" && untrusted !== undefined
        ? { untrusted }
        : {
            directory: "/ext",
            root: "/work",
            byTrust: role === "machine",
            workspace: {
              id: workspace,
              label: workspace,
              folder: "/work",
              machine: { kind: "local" as const },
            },
          },
    );
    const { rpc, started } = host(aWorkspaceId("w1"), remote);
    const stopped: string[] = [];
    rpc.handle("part/stop", ({ role }) => {
      stopped.push(role);
      return null;
    });
    const editor = page(aWorkspaceId("w1"));
    // The part that only draws starts; the other is not a failure to tell.
    await expect(
      editor.request("ext/activate", { event: "language:rust" }),
    ).resolves.toEqual({
      activated: [{ repository: "me/sample", role: "toolchain" }],
    });
    expect(started).toEqual(["toolchain"]);
    // What asks for it is told why.
    await expect(
      rpc.request("part/call", {
        repository: "me/sample",
        from: "toolchain",
        to: "machine",
        method: "x",
        args: [],
      }),
    ).rejects.toThrow(untrusted);
    untrusted = undefined;
    main.notify("broker/trustChanged", null);
    await expect.poll(() => started).toEqual(["toolchain", "machine"]);
    // Taken back: it stops, and the other runs on.
    await expect
      .poll(() => broker.info("me/sample").parts[0]?.instances[0]?.state)
      .toBe("running");
    untrusted = "拡張機能 Sample は、信頼していないため";
    main.notify("broker/trustChanged", null);
    await expect.poll(() => stopped).toEqual(["machine"]);
    expect(started).toEqual(["toolchain", "machine"]);
  });

  it("believes a host only about the parts it started there, with that host's grants", async () => {
    const { host, page, broker } = setup(extension());
    const { rpc, started } = host(aWorkspaceId("w1"), remote);
    await page(aWorkspaceId("w1")).request("ext/activate", {
      event: "command",
    });
    expect(started).toEqual(["machine"]);

    // A part it never started there, and the ui role, are refused.
    for (const role of ["toolchain", "ui"] as const) {
      await expect(
        rpc.request("ext/call", {
          repository: "me/sample",
          role,
          member: "ui.notify",
          args: ["info", "hi"],
        }),
      ).rejects.toMatchObject({ code: RPC_ERRORS.refused });
    }
    await expect(
      rpc.request("part/call", {
        repository: "me/sample",
        from: "toolchain",
        to: "machine",
        method: "x",
        args: [],
      }),
    ).rejects.toThrow(/did not start there/u);

    // As the machine part it started: a host-sensitive capability is
    // that host's to grant, and the refusal names the line.
    await expect(
      rpc.request("ext/call", {
        repository: "me/sample",
        role: "machine",
        member: "clipboard.read",
        args: [],
      }),
    ).rejects.toMatchObject({
      code: RPC_ERRORS.permission,
      data: {
        capability: "clipboard.read",
        hostsLine: '"build-box" = ["clipboard.read"]',
      },
    });
    // A grant for another host grants nothing here.
    broker.configure({
      extensions: [
        extension({
          approved: { machine: ["clipboard.read", "ui.notify"] },
          grants: [["other-box", ["clipboard.read"]]],
        }),
      ],
    });
    await expect(
      rpc.request("ext/call", {
        repository: "me/sample",
        role: "machine",
        member: "clipboard.read",
        args: [],
      }),
    ).rejects.toMatchObject({ code: RPC_ERRORS.permission });
    broker.configure({
      extensions: [
        extension({
          approved: { machine: ["clipboard.read", "ui.notify"] },
          grants: [["build-box", ["clipboard.read"]]],
        }),
      ],
    });
    await expect(
      rpc.request("ext/call", {
        repository: "me/sample",
        role: "machine",
        member: "clipboard.read",
        args: [],
      }),
    ).resolves.toBe("the clipboard");
  });

  it("serves workspaces.attach to a local part by approval and to a remote one only by a grant", async () => {
    const attaching = JSON.parse(
      JSON.stringify(manifest()),
    ) as ExtensionManifest & {
      parts: { machine: { capabilities: string[] } };
    };
    attaching.parts.machine.capabilities.push("workspaces.attach");
    const approved = {
      machine: ["clipboard.read", "ui.notify", "workspaces.attach"],
    } as const;
    const attach = (
      rpc: ReturnType<typeof setup>["host"] extends (...a: never[]) => infer H
        ? H extends { rpc: infer R }
          ? R
          : never
        : never,
    ) =>
      rpc.request("ext/call", {
        repository: "me/sample",
        role: "machine",
        member: "workspace.attachContainer",
        args: ["w1", { by: "name", name: "web" }],
      });
    // A local part: granted at approval, the fake part's service answers.
    const local = setup(extension({ manifest: attaching, approved }));
    const attached: unknown[] = [];
    local.broker.serve("workspace.attachContainer", (caller, args) => {
      attached.push([caller.role, args]);
      return null;
    });
    const here = local.host(aWorkspaceId("w1"), {
      machine: { kind: "local" },
      container: false,
    });
    await local
      .page(aWorkspaceId("w1"))
      .request("ext/activate", { event: "command" });
    await expect(attach(here.rpc)).resolves.toBeNull();
    expect(attached).toEqual([
      ["machine", ["w1", { by: "name", name: "web" }]],
    ]);

    // A remote part: refused without the host's grant, served with it.
    const far = setup(extension({ manifest: attaching, approved }));
    far.broker.serve("workspace.attachContainer", () => null);
    const there = far.host(aWorkspaceId("w1"), remote);
    await far
      .page(aWorkspaceId("w1"))
      .request("ext/activate", { event: "command" });
    await expect(attach(there.rpc)).rejects.toMatchObject({
      code: RPC_ERRORS.permission,
      data: {
        capability: "workspaces.attach",
        hostsLine: '"build-box" = ["workspaces.attach"]',
      },
    });
    far.broker.configure({
      extensions: [
        extension({
          manifest: attaching,
          approved,
          grants: [["build-box", ["workspaces.attach"]]],
        }),
      ],
    });
    await expect(attach(there.rpc)).resolves.toBeNull();
  });

  it("keeps one extension's subscriptions apart per Workspace", async () => {
    const { host, page, broker } = setup(
      extension({ approved: approvedAll(manifest()) }),
    );
    const place: HostPlaceWire = {
      machine: { kind: "local" },
      container: false,
    };
    const one = host(aWorkspaceId("w1"), place);
    const two = host(aWorkspaceId("w2"), place);
    await page(aWorkspaceId("w1")).request("ext/activate", {
      event: "command",
    });
    await page(aWorkspaceId("w2")).request("ext/activate", {
      event: "command",
    });
    for (const { rpc } of [one, two]) {
      await rpc.request("ext/call", {
        repository: "me/sample",
        role: "machine",
        member: "commands.register",
        args: ["stop"],
        subscription: "s1",
      });
    }
    const held = broker.subscriptions.subscriptionsOf(
      "commands.register",
      () => true,
    );
    expect(held.map((s) => s.workspace).sort()).toEqual(["w1", "w2"]);
    // Letting one go leaves the other.
    one.rpc.notify("ext/unsubscribe", {
      repository: "me/sample",
      role: "machine",
      subscription: "s1",
    });
    await delivered(5);
    expect(
      broker.subscriptions
        .subscriptionsOf("commands.register", () => true)
        .map((s) => s.workspace),
    ).toEqual(["w2"]);
  });

  it("lists an extension's parts and where each runs (`:ext info`)", async () => {
    const { host, page } = setup(extension());
    host(aWorkspaceId("w1"), remote);
    const editor = page(aWorkspaceId("w1"));
    await editor.request("ext/activate", { event: "command" });
    const info = await editor.request("ext/info", { name: "sample" });
    expect(info.parts.map((part) => [part.role, part.approved])).toEqual([
      ["machine", ["clipboard.read", "ui.notify"]],
      ["toolchain", null],
    ]);
    expect(info.parts[0]?.instances).toEqual([
      { workspace: "w1", place: "build-box", state: "running" },
    ]);
  });

  it("runs and completes the subcommands a part registered (`:Sample stop api`)", async () => {
    const { host, page } = setup(
      extension({ approved: approvedAll(manifest()) }),
    );
    const { rpc, started } = host(aWorkspaceId("w1"), {
      machine: { kind: "local" },
      container: false,
    });
    const events: unknown[] = [];
    rpc.handle("part/event", (event) => {
      events.push([event.message, event.subscription, event.args]);
      return event.message === "commands.complete" ? ["api", "db"] : null;
    });
    const editor = page(aWorkspaceId("w1"));
    expect((await editor.request("ext/commands", null)).commands).toEqual([
      {
        repository: "me/sample",
        name: "sample",
        palette: [],
        task: [{ id: "diff", title: "Diff", key: "d" }],
        fileTree: [],
      },
    ]);
    // The first command starts its part; it has registered nothing yet.
    await expect(
      editor.request("ext/run", { repository: "me/sample", words: ["stop"] }),
    ).rejects.toThrow("Sample has no subcommand stop");
    expect(started).toEqual(["machine"]);
    await rpc.request("ext/call", {
      repository: "me/sample",
      role: "machine",
      member: "commands.register",
      args: ["stop"],
      subscription: "s1",
    });
    await editor.request("ext/run", {
      repository: "me/sample",
      words: ["stop", "api"],
    });
    await expect(
      editor.request("ext/run", { repository: "me/sample", words: [] }),
    ).rejects.toThrow("Sample needs a subcommand: stop");
    expect(
      await editor.request("ext/complete", {
        repository: "me/sample",
        words: [],
      }),
    ).toEqual({ candidates: ["stop"] });
    expect(
      await editor.request("ext/complete", {
        repository: "me/sample",
        words: ["stop"],
      }),
    ).toEqual({ candidates: ["api", "db"] });
    expect(events).toEqual([
      ["commands.run", "s1", [["api"]]],
      ["commands.complete", "s1", [[]]],
    ]);
  });

  it("runs a task entry with the task's context, and refuses a context to any other subcommand", async () => {
    const { host, main } = setup(
      extension({ approved: approvedAll(manifest()) }),
    );
    const { rpc } = host(aWorkspaceId("w1"), {
      machine: { kind: "local" },
      container: false,
    });
    const events: unknown[] = [];
    rpc.handle("part/event", (event) => {
      events.push([event.message, event.subscription, event.args]);
      return null;
    });
    const context = {
      task: {
        id: 7,
        workspace: "w1",
        prs: [{ repo: "o/r", number: 3, url: "https://github.com/o/r/pull/3" }],
      },
    };
    // The first run starts the part, which registers its subcommands.
    await expect(
      main.request("command/run", {
        workspace: aWorkspaceId("w1"),
        repository: "me/sample",
        id: "diff",
        context,
      }),
    ).rejects.toThrow("Sample has no subcommand diff");
    for (const [id, subscription] of [
      ["diff", "s1"],
      ["stop", "s2"],
    ] as const)
      await rpc.request("ext/call", {
        repository: "me/sample",
        role: "machine",
        member: "commands.register",
        args: [id],
        subscription,
      });
    await main.request("command/run", {
      workspace: aWorkspaceId("w1"),
      repository: "me/sample",
      id: "diff",
      context,
    });
    await expect(
      main.request("command/run", {
        workspace: aWorkspaceId("w1"),
        repository: "me/sample",
        id: "stop",
        context,
      }),
    ).rejects.toThrow(
      "Sample stop is not a command.task entry: it takes no task",
    );
    expect(events).toEqual([["commands.run", "s1", [[], context]]]);
  });

  it("runs a file tree entry on the Workspace's files alone, and shows the part no more of the tree than its folder", async () => {
    const plain = manifest();
    const { host, main } = setup(
      extension({
        manifest: {
          ...plain,
          command: {
            ...plain.command!,
            fileTree: [{ id: "pack", title: "Pack" }],
          },
        } as ExtensionManifest,
        approved: approvedAll(plain),
      }),
    );
    const { rpc } = host(aWorkspaceId("w1"), {
      machine: { kind: "local" },
      container: false,
    });
    const events: unknown[] = [];
    rpc.handle("part/event", (event) => {
      events.push(event.args);
      return null;
    });
    const run = (root: string, path: string) =>
      main.request("command/run", {
        workspace: aWorkspaceId("w1"),
        repository: "me/sample",
        id: "pack",
        context: { fileTree: { root, paths: [path] } },
      });
    await expect(run("/work", "/work/a")).rejects.toThrow("no subcommand pack");
    await rpc.request("ext/call", {
      repository: "me/sample",
      role: "machine",
      member: "commands.register",
      args: ["pack"],
      subscription: "s1",
    });
    await run("/work/src", "/work/src/a");
    await run("/", "/work/a");
    await expect(run("/", "/elsewhere/b")).rejects.toThrow(
      "このファイルはワークスペースのフォルダの外にあるため、拡張機能からは使えません: /elsewhere/b",
    );
    expect(events).toEqual([
      [[], { fileTree: { root: "/work/src", paths: ["/work/src/a"] } }],
      [[], { fileTree: { root: "/work", paths: ["/work/a"] } }],
    ]);
  });

  it("completes nothing for a part with nothing approved for its role", async () => {
    const { host, page } = setup(extension({ approved: {} }));
    host(aWorkspaceId("w1"), remote);
    expect(
      await page(aWorkspaceId("w1")).request("ext/complete", {
        repository: "me/sample",
        words: [],
      }),
    ).toEqual({ candidates: [] });
  });
});

describe("the call log", () => {
  it("summarizes arguments: names, origins and programs, never bodies", () => {
    expect(
      summarizeArguments("workspace.editor.edit", [
        "w1",
        "/src/a.ts",
        [{ range: null, text: "the body" }],
        { version: 3 },
      ]),
    ).toBe('"w1", "/src/a.ts", <1 items>, <object, 1 keys>');
    expect(
      summarizeArguments("host.fetch", [
        "https://api.example.com/v1/x?token=abc",
        { body: "secret body" },
      ]),
    ).toBe("https://api.example.com, <object, 1 keys>");
    expect(summarizeArguments("host.exec", [["gh", "auth", "token"]])).toBe(
      '"gh" +2 args',
    );
    // A member the table does not know: types and sizes alone.
    expect(summarizeArguments("clipboard.write", ["pasted text"])).toBe(
      "<text, 11 chars>",
    );
  });

  it("redacts every value handed out, even one handed out later, and keeps its last bytes", () => {
    const redactions = new Redactions();
    const log = new CallLog(redactions, 64);
    log.add("token tok-1 here");
    redactions.add("tok-1");
    expect(log.lines()).toEqual([
      expect.stringMatching(/ token ●●●● \(5 文字\) here$/u),
    ]);
    for (let index = 0; index < 10; index++) log.add(`line ${String(index)}`);
    expect(log.lines().at(-1)).toMatch(/ line 9$/u);
    expect(log.lines().join("").length * 2).toBeLessThanOrEqual(64);
  });
});

describe("pages", () => {
  function pageManifest(): ExtensionManifest {
    const parsed = parseManifest(
      manifestText({
        name: "pager",
        title: "Pager",
        page: { title: "Pager" },
        parts: { ui: { main: "dist/ui.js", capabilities: ["page"] } },
      }),
    );
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    return parsed.manifest;
  }

  /**
   * A broker with one page extension, a fake runner's `ui` part, and the
   * part's view of it; the surface is a Workspace's pages' port, or with
   * `editor` its Editor's, which opens none.
   */
  function pages(
    port: "pages" | "editor" = "pages",
    parts: ReturnType<typeof pageManifest>["parts"] = {},
  ) {
    const its = pageManifest();
    const declared = { ...its, parts: { ...its.parts, ...parts } };
    const broker = new Broker({ now: () => 0, log: () => undefined });
    const [mainEnd, brokerMain] = pair();
    const main = new RpcPeer(mainEnd, { name: "broker", anomaly });
    main.handle("ext/workspace", ({ workspace }) => ({
      id: workspace,
      label: "Work",
      folder: "/work",
      machine: { kind: "local" },
    }));
    /** What main was asked to do for the part (`ext/service`). */
    const asked: unknown[] = [];
    main.handle("ext/service", (params) => {
      asked.push(params);
      return null;
    });
    const events: { message: string; args: unknown[] }[] = [];
    let part: RpcPeer | undefined;
    let activations = 0;
    let next = 0;
    /** The part's subscriptions: id → member. */
    const subscribed = new Map<string, string>();
    const call = (member: string, args: JsonValue[], subscribe = false) => {
      const subscription = subscribe ? `s${String(next++)}` : undefined;
      if (subscription !== undefined) subscribed.set(subscription, member);
      return (part as RpcPeer).request(
        "ext/call",
        {
          repository: "me/pager",
          role: "ui",
          member,
          args,
          ...(subscription === undefined ? {} : { subscription }),
        },
        1000,
      );
    };
    main.handle("part/runUi", () => {
      const rpc = uiPartOf(broker, "me/pager");
      part = rpc;
      rpc.handle("part/activate", async () => {
        activations += 1;
        await call("pages.onOpen", [], true);
        return null;
      });
      rpc.handle("part/event", ({ message, args }) => {
        events.push({ message, args: [...args] });
        return null;
      });
      return null;
    });
    main.handle("broker/settingsTree", () => ({}));
    broker.attachMain(new RpcPeer(brokerMain, { name: "main", anomaly }));
    main.notify("broker/configure", {
      extensions: [
        extension({
          repository: "me/pager",
          manifest: declared,
          approved: approvedAll(declared),
        }),
      ],
    });
    const [surfaceEnd, brokerEnd] = pair();
    const brokerPeer = new RpcPeer(brokerEnd, { name: "surface", anomaly });
    if (port === "pages") broker.attachSide(brokerPeer, aWorkspaceId("w1"));
    else broker.attachPage(brokerPeer, aWorkspaceId("w1"));
    const surface = new RpcPeer(surfaceEnd, { name: "broker", anomaly });
    const drawn: unknown[] = [];
    surface.on("page/render", (params) => drawn.push(["render", params]));
    surface.on("page/badge", (params) => drawn.push(["badge", params]));
    surface.on("page/notices", (params) => drawn.push(["notices", params]));
    surface.on("page/failed", (params) => drawn.push(["failed", params]));
    surface.on("page/reveal", (params) => drawn.push(["reveal", params]));
    surface.on("frame/post", (params) => drawn.push(["frame", params]));
    return {
      broker,
      main,
      surface,
      drawn,
      asked,
      events,
      call,
      /** The part's `onOpen` is refused with `reason` from now on, once it has done `first`. */
      failOpens: (reason: string, first?: () => Promise<unknown>) => {
        (part as RpcPeer).handle("part/event", async () => {
          await first?.();
          throw new RpcError({ code: RPC_ERRORS.refused, message: reason });
        });
      },
      part: () => part as RpcPeer,
      activations: () => activations,
    };
  }

  const settle = () => delivered(20);

  it("opens a page: the part is started and told, its trees and badge reach the surface", async () => {
    const t = pages();
    await t.surface.request(
      "page/open",
      { repository: "me/pager", surfacePage: "tab" },
      1000,
    );
    await settle();
    expect(t.activations()).toBe(1);
    const opened = t.events.find((e) => e.message === "pages.open");
    expect(opened?.args).toEqual([
      "p1",
      { id: "w1", label: "Work", folder: "/work", machine: { kind: "local" } },
    ]);
    await t.call("page.render", ["p1", [{ type: "text", text: "hi" }]]);
    await t.call("page.setBadge", ["p1", 3]);
    await settle();
    expect(t.drawn).toEqual([
      [
        "render",
        { surfacePage: "tab", regions: [{ type: "text", text: "hi" }] },
      ],
      ["badge", { surfacePage: "tab", badge: 3 }],
    ]);
  });

  it("forgets a page closed while its Workspace was asked for, and refuses a second open of it meanwhile", async () => {
    const t = pages();
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    t.main.handle("ext/workspace", async ({ workspace }) => {
      await answered;
      return {
        id: workspace,
        label: "Work",
        folder: "/work",
        machine: { kind: "local" },
      };
    });
    const open = () =>
      t.surface.request(
        "page/open",
        { repository: "me/pager", surfacePage: "tab" },
        1000,
      );
    const first = open();
    await expect(open()).rejects.toThrow("open already");
    t.surface.notify("page/event", { surfacePage: "tab", event: "close" });
    await settle();
    answer();
    await expect(first).resolves.toBeNull();
    await settle();
    expect(t.activations()).toBe(0);
    // Its place is free again.
    await open();
    await settle();
    expect(t.events.filter((e) => e.message === "pages.open")).toHaveLength(1);
  });

  it("tells the surface why its page's part failed on it, unless the page is drawn", async () => {
    const t = pages();
    const open = (surfacePage: string) =>
      t.surface.request(
        "page/open",
        { repository: "me/pager", surfacePage },
        1000,
      );
    await open("first");
    await settle();
    t.failOpens("the host is down");
    await open("tab");
    await settle();
    expect(t.drawn).toEqual([
      [
        "failed",
        { surfacePage: "tab", message: "the host is down", refused: true },
      ],
    ]);
    t.drawn.length = 0;
    t.failOpens("too late", () => t.call("page.render", ["p3", []]));
    await open("drawn");
    await settle();
    expect(t.drawn).toEqual([
      ["render", { surfacePage: "drawn", regions: [] }],
    ]);
  });

  it("sends a page's notices to its surface, checked whole, and refuses a set it cannot draw", async () => {
    const t = pages();
    await t.surface.request(
      "page/open",
      { repository: "me/pager", surfacePage: "tab" },
      1000,
    );
    await settle();
    await t.call("page.setNotices", [
      "p1",
      [
        {
          key: "sync",
          level: "error",
          summary: "同期できませんでした。",
          detail: "",
          actions: [{ label: "再試行", action: "retry" }],
          close: "dismiss",
        },
      ],
    ]);
    await settle();
    expect(t.drawn).toEqual([
      [
        "notices",
        {
          surfacePage: "tab",
          notices: [
            {
              key: "sync",
              level: "error",
              summary: "同期できませんでした。",
              actions: [{ label: "再試行", action: "retry" }],
              close: "dismiss",
            },
          ],
        },
      ],
    ]);
    for (const bad of [
      "not a list",
      [{ key: "a", level: "warning", summary: "x" }],
      [{ key: "a", level: "info" }],
      [
        { key: "a", level: "info", summary: "x" },
        { key: "a", level: "info", summary: "y" },
      ],
      [{ key: "a", level: "info", summary: "x", actions: [{ label: "x" }] }],
    ])
      await expect(t.call("page.setNotices", ["p1", bad])).rejects.toThrow(
        /page\.setNotices takes a list of notices/u,
      );
  });

  it("sends a page's events to its own subscriptions, and says shown at once to a late onDidShow", async () => {
    const t = pages();
    await t.surface.request(
      "page/open",
      { repository: "me/pager", surfacePage: "b7" },
      1000,
    );
    await t.call("page.onAction", ["p1"], true);
    t.surface.notify("page/event", { surfacePage: "b7", event: "show" });
    t.surface.notify("page/event", {
      surfacePage: "b7",
      event: "action",
      name: "open",
      item: { node: "files", row: "a.ts" },
    });
    await settle();
    await t.call("page.onDidShow", ["p1"], true);
    await settle();
    expect(
      t.events.filter((e) => e.message !== "pages.open").map((e) => e.message),
    ).toEqual(["page.action", "page.show"]);
    expect(t.events.find((e) => e.message === "page.action")?.args).toEqual([
      "open",
      { node: "files", row: "a.ts" },
    ]);
  });

  it("says a page on screen shown again once the part it asked in vain may run, and not one off it", async () => {
    const t = pages("pages", { machine: manifest([]).parts.machine });
    let trusted = false;
    t.main.handle("ext/deliver", ({ workspace }) =>
      trusted
        ? {
            directory: "/ext",
            root: "/work",
            byTrust: true,
            workspace: {
              id: workspace,
              label: "Work",
              folder: "/work",
              machine: { kind: "local" as const },
            },
          }
        : { untrusted: "信頼していないため" },
    );
    const [hostEnd, brokerEnd] = pair();
    new RpcPeer(hostEnd, { name: "broker", anomaly }).handle(
      "part/start",
      () => null,
    );
    t.broker.attachHost(
      new RpcPeer(brokerEnd, { name: "host", anomaly }),
      aWorkspaceId("w1"),
      ["machine"],
      remote,
    );
    for (const surfacePage of ["seen", "hidden"])
      await t.surface.request(
        "page/open",
        { repository: "me/pager", surfacePage },
        1000,
      );
    t.surface.notify("page/event", { surfacePage: "seen", event: "show" });
    await t.call("page.onDidShow", ["p1"], true);
    await t.call("page.onDidShow", ["p2"], true);
    await settle();
    const shows = () => t.events.filter((e) => e.message === "page.show");
    expect(shows()).toHaveLength(1);
    await expect(
      t.part().request("part/call", {
        repository: "me/pager",
        from: "ui",
        to: "machine",
        workspace: "w1",
        method: "follow",
        args: [],
      }),
    ).rejects.toThrow("信頼していないため");
    // Another folder's trust: this one still waits.
    t.main.notify("broker/trustChanged", null);
    await settle();
    expect(shows()).toHaveLength(1);
    trusted = true;
    t.main.notify("broker/trustChanged", null);
    await expect.poll(() => shows().length).toBe(2);
    // Told once: it follows now.
    t.main.notify("broker/trustChanged", null);
    await settle();
    expect(shows()).toHaveLength(2);
  });

  it("reveals an open page by main, as the member it is, then focuses the target; one over a status item is on screen", async () => {
    const t = pages();
    const open = (surfacePage: string) =>
      t.surface.request(
        "page/open",
        { repository: "me/pager", surfacePage },
        1000,
      );
    await open("me/pager");
    await open("status:me/pager");
    await t.call("page.reveal", ["p1", { node: "files", row: "a" }]);
    expect(t.asked).toEqual([
      {
        repository: "me/pager",
        role: "ui",
        workspace: null,
        reach: ["w1"],
        member: "page.reveal",
        args: ["w1"],
      },
    ]);
    await t.call("page.reveal", ["p2"]);
    await settle();
    expect(t.asked).toHaveLength(1);
    expect(t.drawn).toEqual([
      [
        "reveal",
        { surfacePage: "me/pager", target: { node: "files", row: "a" } },
      ],
      ["reveal", { surfacePage: "status:me/pager", target: null }],
    ]);
  });

  it("carries a page's frame messages both ways, each to its own frame", async () => {
    const t = pages();
    await t.surface.request(
      "page/open",
      { repository: "me/pager", surfacePage: "tab" },
      1000,
    );
    await t.call("frame.onMessage", ["p1", "vis"], true);
    await t.call("frame.post", ["p1", "vis", { seed: 3 }]);
    t.surface.notify("frame/message", {
      surfacePage: "tab",
      frame: "other",
      message: "not for vis",
    });
    t.surface.notify("frame/message", {
      surfacePage: "tab",
      frame: "vis",
      message: { score: 10 },
    });
    await settle();
    expect(t.drawn).toEqual([
      ["frame", { surfacePage: "tab", frame: "vis", message: { seed: 3 } }],
    ]);
    expect(t.events.filter((e) => e.message === "frame.message")).toEqual([
      { message: "frame.message", args: [{ score: 10 }] },
    ]);
    // A file of the extension's `page/` never leaves it.
    await expect(
      t.surface.request(
        "frame/read",
        {
          surfacePage: "tab",
          source: { page: "index.html" },
          path: "../dist/ui.js",
        },
        1000,
      ),
    ).rejects.toThrow("is not a path inside the frame's directory");
  });

  it("closes the surface's pages when its port closes", async () => {
    const t = pages();
    await t.surface.request(
      "page/open",
      { repository: "me/pager", surfacePage: "b7" },
      1000,
    );
    await t.call("page.onDidClose", ["p1"], true);
    t.surface.close();
    await settle();
    expect(t.events.map((e) => e.message)).toContain("page.close");
    await expect(t.call("page.render", ["p1", []])).rejects.toMatchObject({
      code: RPC_ERRORS.refused,
    });
  });

  it("opens no page on an Editor's port: a page is a pane of its own", async () => {
    const t = pages("editor");
    await expect(
      t.surface.request(
        "page/open",
        { repository: "me/pager", surfacePage: "x" },
        1000,
      ),
    ).rejects.toMatchObject({ code: RPC_ERRORS.methodNotFound });
    expect(t.activations()).toBe(0);
  });
});

describe("a ui part's port", () => {
  function uiExtension(activation: readonly string[] = []): BrokerExtension {
    const parsed = parseManifest(
      manifestText({
        activation,
        command: { part: "ui", palette: [] },
        parts: { ui: { main: "dist/ui.js", capabilities: [] } },
      }),
    );
    if (!parsed.ok) throw new Error("refused");
    return extension({
      manifest: parsed.manifest,
      approved: approvedAll(parsed.manifest),
    });
  }

  /** Main answering `part/runUi` as `hosts.ts` does: a new port, a Worker on it. */
  function withRunner(activation: readonly string[] = []) {
    const logged: string[] = [];
    const broker = new Broker({
      now: () => 0,
      log: (_level, text) => logged.push(text),
    });
    const [mainEnd, brokerMain] = pair();
    const main = new RpcPeer(mainEnd, { name: "broker", anomaly });
    const workers: RpcPeer[] = [];
    let refuse = false;
    main.handle("part/runUi", ({ repository }) => {
      if (refuse) throw new Error("the UI part runner is down");
      const worker = uiPartOf(broker, repository);
      worker.handle("part/activate", () => null);
      worker.handle("part/stop", () => null);
      workers.push(worker);
      return null;
    });
    main.handle("broker/settingsTree", () => ({}));
    broker.attachMain(new RpcPeer(brokerMain, { name: "main", anomaly }));
    main.notify("broker/configure", { extensions: [uiExtension(activation)] });
    const [pageEnd, brokerPage] = pair();
    broker.attachPage(
      new RpcPeer(brokerPage, { name: "page", anomaly }),
      aWorkspaceId("w1"),
    );
    const page = new RpcPeer(pageEnd, { name: "broker", anomaly });
    const state = async () =>
      (await page.request("ext/info", { name: "sample" })).parts[0]
        ?.instances[0]?.state;
    return {
      broker,
      page,
      workers,
      logged,
      state,
      refuse: () => {
        refuse = true;
      },
    };
  }
  /**
   * Hops until `holds` (a restart is a few hops: the port closed, the
   * runner asked, answered), never a fixed wait; a bound so a broken
   * broker fails here rather than hanging.
   */
  const until = async (holds: () => boolean | Promise<boolean>) => {
    for (let hops = 0; hops < 1_000; hops += 1) {
      if (await holds()) return;
      await nextMoment();
    }
    throw new Error("the broker never got there");
  };

  it("starts a ui part declared with startup when DevHub starts, before any page or command", async () => {
    const { workers, state } = withRunner(["startup"]);
    await until(
      async () => workers.length === 1 && (await state()) === "running",
    );
  });

  it("starts a ui part that lists no activation event only when it is used", async () => {
    const { page, workers, state } = withRunner();
    // As long as a start at configure would take.
    for (let hops = 0; hops < 20; hops += 1) await nextMoment();
    expect(workers).toHaveLength(0);
    expect(await state()).toBeUndefined();
    await page.request("ext/activate", { event: "language:rust" });
    expect(workers).toHaveLength(0);
    await page.request("ext/activate", { event: "command" });
    expect(await state()).toBe("running");
  });

  it("starts a ui part declared with language:<id> when the Editor has a buffer of that language", async () => {
    const { page, workers, state } = withRunner(["language:rust"]);
    await expect(
      page.request("ext/activate", { event: "language:go" }),
    ).resolves.toEqual({ activated: [] });
    expect(workers).toHaveLength(0);
    await expect(
      page.request("ext/activate", { event: "language:rust" }),
    ).resolves.toEqual({
      activated: [{ repository: "me/sample", role: "ui" }],
    });
    expect(await state()).toBe("running");
  });

  it("restarts a Worker the runner ended, is down past the rule, and starts afresh on Retry", async () => {
    const { page, workers, state, broker } = withRunner();
    await page.request("ext/activate", { event: "command" });
    expect(await state()).toBe("running");
    for (let crash = 1; crash <= 6; crash += 1) {
      const worker = workers.at(-1)!;
      worker.notify("part/exited", {
        repository: "me/sample",
        role: "ui",
        code: null,
        signal: null,
        stderr: "was terminated: it did not answer for 10 s",
      });
      // This fake drops what is in flight at a close; a real port does not.
      await nextMoment();
      worker.close();
      // Each of the first five is started again on a port of its own, and
      // runs there again; the sixth is down at once (the close is read
      // where it happens).
      if (crash <= 5)
        await until(
          async () =>
            workers.length === crash + 1 && (await state()) === "running",
        );
      else expect(await state()).toBe("down");
      expect(workers).toHaveLength(Math.min(crash, 5) + 1);
    }
    expect(await state()).toBe("down");
    const info = await page.request("ext/info", { name: "sample" });
    expect(info.parts[0]?.instances[0]?.message).toContain(
      "did not answer for 10 s",
    );
    // Settings ▸ Extensions' Retry: let go, and the next event starts it.
    broker.retry("me/sample");
    expect(await state()).toBeUndefined();
    await page.request("ext/activate", { event: "command" });
    expect(await state()).toBe("running");
  });

  it("starts a stopped part on a new port, and leaves no waiter when the runner refuses", async () => {
    const { page, workers, refuse, state } = withRunner();
    await page.request("ext/activate", { event: "command" });
    // The port closing with no word from the runner (the runner died).
    workers[0]!.close();
    await until(
      async () => workers.length === 2 && (await state()) === "running",
    );
    refuse();
    workers[1]!.close();
    // Its start again refused: no instance left starting.
    await until(async () => (await state()) === undefined);
    await expect(
      page.request("ext/activate", { event: "command" }),
    ).rejects.toThrow(/down|refused|runner/u);
  });

  it("takes a port that closes in answer to part/stop as the part stopped, and starts the next on a new one", async () => {
    const { broker, page, workers, logged, state } = withRunner();
    await page.request("ext/activate", { event: "command" });
    // As the runner ends a Worker whose deactivate never does.
    let asked = false;
    workers[0]!.handle("part/stop", () => {
      asked = true;
      workers[0]!.close();
      return null;
    });
    broker.configure({ extensions: [{ ...uiExtension([]), tag: "v2" }] });
    await page.request("ext/activate", { event: "command" });
    expect(asked).toBe(true);
    expect(workers).toHaveLength(2);
    expect(await state()).toBe("running");
    expect(logged.filter((line) => line.includes("did not stop"))).toEqual([]);
  });
});

describe("UI services", () => {
  const wide = (): BrokerExtension => {
    const parsed = parseManifest(
      manifestText({
        command: { part: "machine", palette: [] },
        parts: {
          machine: {
            main: "dist/machine.js",
            capabilities: [
              "ui.read",
              "ui.notify",
              "ui.ask",
              "terminal",
              "editor.read",
            ],
          },
        },
      }),
    );
    if (!parsed.ok) throw new Error("refused");
    return extension({
      manifest: parsed.manifest,
      approved: approvedAll(parsed.manifest),
    });
  };
  const local = { machine: { kind: "local" as const }, container: false };

  async function started() {
    const world = setup(wide());
    const { rpc } = world.host(aWorkspaceId("w1"), local);
    const editor = world.page(aWorkspaceId("w1"));
    await editor.request("ext/activate", { event: "command" });
    const forwarded: unknown[] = [];
    world.main.handle("ext/service", (params) => {
      forwarded.push(params);
      return null;
    });
    const call = callsOf(rpc);
    return { ...world, rpc, editor, forwarded, call };
  }

  it("forwards what main answers, with the part's own Workspace", async () => {
    const { call, forwarded } = await started();
    await call("ui.notify", "info", "hello");
    expect(forwarded).toEqual([
      {
        repository: "me/sample",
        role: "machine",
        workspace: "w1",
        reach: ["w1"],
        member: "ui.notify",
        args: ["info", "hello"],
      },
    ]);
  });

  it("answers ui.active from what the Editor page said, with the Workspace's facts", async () => {
    const { call, editor } = await started();
    await expect(call("ui.active")).resolves.toBeNull();
    const active: ActiveEditorWire = {
      file: "/work/a.rs",
      languageId: "rust",
      version: 3,
      selections: [],
      mode: "normal",
      settings: {
        "sample.interval": { value: 9, from: "rust, editor-settings.toml" },
        "other.interval": { value: 1, from: "the default" },
      },
    };
    editor.notify("ui/active", { active });
    await delivered(20);
    // Its own settings, by name; another extension's are not its to read.
    await expect(call("ui.active")).resolves.toEqual({
      ...active,
      workspace: {
        id: "w1",
        label: "w1",
        folder: "/work",
        machine: { kind: "local" },
      },
      settings: {
        interval: { value: 9, from: "rust, editor-settings.toml" },
      },
    });
  });

  it("has no current window for a part while the person is in a file from outside, and says so once", async () => {
    const { call, editor, rpc } = await started();
    const told: unknown[] = [];
    rpc.handle("part/event", (event) => {
      told.push((event.args[0] as { file?: string } | null)?.file ?? null);
      return null;
    });
    await rpc.request("ext/call", {
      repository: "me/sample",
      role: "machine",
      member: "ui.onDidChangeActive",
      args: [],
      subscription: "s1",
    });
    const go = async (file: string, line: number) => {
      editor.notify("ui/active", {
        active: anActiveEditor(file, {
          selections: [
            {
              startLineNumber: line,
              startColumn: 1,
              endLineNumber: line,
              endColumn: 1,
            },
          ],
        }),
      });
      await delivered(20);
    };
    await go("/work/a.rs", 1);
    await go("/elsewhere/b.rs", 1);
    await expect(call("ui.active")).resolves.toBeNull();
    // The cursor moving there is not heard.
    await go("/elsewhere/b.rs", 2);
    await go("/elsewhere/b.rs", 3);
    await go("/work/a.rs", 2);
    expect(told).toEqual(["/work/a.rs", null, "/work/a.rs"]);
  });

  it("tells a Workspace's window and buffers to that Workspace's part alone, whatever ids the parts gave", async () => {
    const world = setup(wide());
    const told: Record<string, unknown[]> = { w1: [], w2: [] };
    const editors: RpcPeer[] = [];
    for (const workspace of ["w1", "w2"]) {
      const { rpc } = world.host(aWorkspaceId(workspace), local);
      rpc.handle("part/event", (event) => {
        told[workspace]?.push([event.message, event.args[0]]);
        return null;
      });
      const editor = world.page(aWorkspaceId(workspace));
      editors.push(editor);
      await editor.request("ext/activate", { event: "command" });
      // Each part counts its own subscriptions, so both say `s1` and `s2`.
      for (const [subscription, member, args] of [
        ["s1", "ui.onDidChangeActive", []],
        ["s2", "workspace.editor.onDidChange", [workspace]],
      ] as const)
        await rpc.request("ext/call", {
          repository: "me/sample",
          role: "machine",
          member,
          args: [...args],
          subscription,
        });
    }
    const change = { file: "/work/a.rs", version: 2, changes: [] };
    editors[1]?.notify("ui/active", { active: anActiveEditor("/work/a.rs") });
    editors[1]?.notify("editor/changed", change);
    await delivered(20);
    expect(told["w1"]).toEqual([]);
    expect(told["w2"]).toHaveLength(2);
    expect(told["w2"]).toEqual(
      expect.arrayContaining([
        [
          "ui.didChangeActive",
          expect.objectContaining({
            file: "/work/a.rs",
            workspace: expect.objectContaining({ id: "w2" }) as unknown,
          }),
        ],
        ["editor.didChange", change],
      ]),
    );
  });

  it("tells a part that the Agents of its own Workspace changed, and no other's", async () => {
    const world = setup(wide());
    const told: unknown[] = [];
    for (const workspace of ["w1", "w2"]) {
      const { rpc } = world.host(aWorkspaceId(workspace), local);
      rpc.handle("part/event", (event) => {
        told.push([workspace, event.message, event.args]);
        return null;
      });
      await world
        .page(aWorkspaceId(workspace))
        .request("ext/activate", { event: "command" });
      await rpc.request("ext/call", {
        repository: "me/sample",
        role: "machine",
        member: "agents.onDidChange",
        args: [],
        subscription: "s1",
      });
    }
    world.main.notify("broker/agentsChanged", {
      workspace: aWorkspaceId("w2"),
    });
    await delivered(20);
    expect(told).toEqual([["w2", "agents.didChange", ["w2"]]]);
  });

  it("keeps the other Workspaces' subscriptions when a part of one crashes", async () => {
    const world = setup(wide());
    const hosts: RpcPeer[] = [];
    for (const workspace of ["w1", "w2"]) {
      const { rpc } = world.host(aWorkspaceId(workspace), local);
      hosts.push(rpc);
      await world
        .page(aWorkspaceId(workspace))
        .request("ext/activate", { event: "command" });
      await rpc.request("ext/call", {
        repository: "me/sample",
        role: "machine",
        member: "ui.onDidChangeActive",
        args: [],
        subscription: "s1",
      });
    }
    hosts[0]?.notify("part/exited", {
      repository: "me/sample",
      role: "machine",
      code: 1,
      signal: null,
      stderr: "",
    });
    await delivered(20);
    expect(
      world.broker.subscriptions
        .subscriptionsOf("ui.onDidChangeActive", () => true)
        .map((s) => s.workspace),
    ).toEqual(["w2"]);
  });

  it("asks the Workspace's Editor page for a buffer", async () => {
    const { call, editor } = await started();
    editor.handle("editor/read", ({ file }) => ({
      buffer: { text: `text of ${file}`, version: 2, finalLineEnd: false },
    }));
    await expect(
      call("workspace.editor.read", "w1", "/work/a.rs"),
    ).resolves.toEqual({
      text: "text of /work/a.rs",
      version: 2,
      finalLineEnd: false,
    });
    await expect(
      call("workspace.editor.edit", "w1", "/work/a.rs", [], { version: 2 }),
    ).rejects.toMatchObject({ code: RPC_ERRORS.permission });
  });

  /**
   * A `machine` or `toolchain` part with `capabilities`, in the host at
   * `place`, serving `w1`; `w2` is open beside it, on this Mac, and `w3` on
   * `build-box`.
   */
  async function partAt(
    role: "machine" | "toolchain",
    place: HostPlaceWire,
    capabilities: readonly string[],
    more: {
      readonly host?: object;
      readonly grants?: BrokerExtension["grants"];
    } = {},
  ) {
    const parsed = parseManifest(
      manifestText({
        command: { part: role, palette: [] },
        parts: {
          [role]: {
            main: `dist/${role}.js`,
            capabilities,
            ...(more.host === undefined ? {} : { host: more.host }),
          },
        },
      }),
    );
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    const world = setup(
      extension({
        manifest: parsed.manifest,
        approved: approvedAll(parsed.manifest),
        grants: more.grants ?? [],
      }),
    );
    world.main.handle("ext/workspace", ({ workspace }) => ({
      id: workspace,
      label: workspace,
      folder: "/work",
      machine:
        workspace === "w3"
          ? { kind: "ssh", host: "build-box" }
          : { kind: "local" },
    }));
    // As main reads the lines below (`main/extensions/paneLine.test.ts`).
    world.main.handle("ext/paneLine", ({ words }) => {
      const program = words[words.indexOf("--") + 1];
      const named = words.indexOf("--workspace");
      return {
        workspace: named < 0 ? null : (words[named + 1] ?? null),
        wholeWindow: words[0] === "asks",
        starts:
          words.includes("--kind") || words.includes("--same")
            ? { program: null }
            : words.includes("--")
              ? { program: program ?? null }
              : null,
      };
    });
    /** What reached main: what would have been done. */
    const done: unknown[] = [];
    world.main.handle("ext/service", ({ member, args, workspace }) => {
      done.push([member, workspace, args]);
      return null;
    });
    const { rpc } = world.host(aWorkspaceId("w1"), place);
    await world
      .page(aWorkspaceId("w1"))
      .request("ext/activate", { event: "command" });
    const call = callsOf(rpc, role);
    return { call, done, page: world.page };
  }

  const localContainer: HostPlaceWire = {
    machine: { kind: "local" },
    container: true,
  };
  const permission = { code: RPC_ERRORS.permission };

  describe("a program is started where the part runs, or by a grant", () => {
    it("a container's part starts one in its container, and none on the machine", async () => {
      const { call, done } = await partAt("toolchain", localContainer, [
        "terminal",
        "layout",
      ]);
      await call("workspace.terminal.run", "w1", ["make"], { title: "t" });
      await call("workspace.terminal.run", "w1", ["make"], {
        in: "toolchain",
      });
      expect(done).toEqual([
        [
          "workspace.terminal.run",
          "w1",
          ["w1", ["make"], { title: "t", in: "container" }],
        ],
        ["workspace.terminal.run", "w1", ["w1", ["make"], { in: "container" }]],
      ]);
      done.length = 0;
      await expect(
        call("workspace.terminal.run", "w1", ["marker"], { in: "machine" }),
      ).rejects.toMatchObject(permission);
      for (const words of [
        ["split", "right", "--", "marker"],
        ["tab", "new", "--", "marker"],
        ["split", "down", "--kind", "agent", "--profile", "claude"],
        ["split", "down", "--same"],
      ])
        await expect(call("layout.pane", words)).rejects.toMatchObject(
          permission,
        );
      expect(done).toEqual([]);
    });

    it("what does not name a program and a place is refused before main hears of it", async () => {
      const { call, done } = await partAt("toolchain", localContainer, [
        "terminal",
        "layout",
      ]);
      const run = (...args: JsonValue[]) =>
        call("workspace.terminal.run", "w1", ...args);
      await expect(run([])).rejects.toThrow(/needs a program/u);
      await expect(run("make")).rejects.toThrow(/the argv must be a list/u);
      await expect(run(["make", 1])).rejects.toThrow(
        /an argument must be text/u,
      );
      await expect(run(["make"], { in: "moon" })).rejects.toThrow(
        /machine or toolchain/u,
      );
      await expect(call("layout.pane", "list")).rejects.toThrow(
        /the words of the pane line must be a list/u,
      );
      expect(done).toEqual([]);
    });

    it("a grant for that place lets it run what its manifest declares, and nothing else", async () => {
      const { call, done } = await partAt(
        "toolchain",
        localContainer,
        ["terminal", "layout", "host.exec"],
        {
          host: { exec: ["docker"] },
          grants: [["local/toolchain", ["host.exec"]]],
        },
      );
      await call("workspace.terminal.run", "w1", ["docker", "ps"], {
        in: "machine",
      });
      await call("layout.pane", ["split", "right", "--", "docker", "ps"]);
      expect(done).toHaveLength(2);
      await expect(
        call("workspace.terminal.run", "w1", ["marker"], { in: "machine" }),
      ).rejects.toThrow(/docker.*not marker/u);
      await expect(
        call("layout.pane", ["tab", "new", "--kind", "agent"]),
      ).rejects.toThrow(/no Agent/u);
      expect(done).toHaveLength(2);
    });

    it("an ssh host's part starts one on that host as ever, and none on another machine", async () => {
      const { call, done } = await partAt(
        "machine",
        remote,
        ["terminal", "layout", "workspaces"],
        { grants: [["build-box", ["workspaces"]]] },
      );
      // docker.devhub's shell in a container of that host.
      await call("workspace.terminal.run", "w1", ["docker", "exec"], {
        title: "docker: web",
      });
      await call("workspace.terminal.run", "w3", ["make"]);
      await call("layout.pane", ["split", "right", "--", "make"]);
      expect(done).toHaveLength(3);
      await expect(
        call("workspace.terminal.run", "w2", ["marker"]),
      ).rejects.toMatchObject(permission);
      await expect(
        call("layout.pane", [
          "tab",
          "new",
          "--workspace",
          "w2",
          "--",
          "marker",
        ]),
      ).rejects.toMatchObject(permission);
      expect(done).toHaveLength(3);
    });

    it("`layout` alone arranges, on this Mac too: a command needs `terminal`", async () => {
      const { call, done } = await partAt("machine", local, ["layout"]);
      await call("layout.pane", ["list"]);
      await call("layout.pane", ["split", "right", "--size", "40%"]);
      expect(done).toHaveLength(2);
      await expect(
        call("layout.pane", ["split", "right", "--", "marker"]),
      ).rejects.toThrow(/"terminal"/u);
      expect(done).toHaveLength(2);
    });

    it("a local part with both starts one in any of its places", async () => {
      const { call, done } = await partAt("machine", local, [
        "terminal",
        "layout",
        "workspaces",
      ]);
      await call("workspace.terminal.run", "w1", ["make"], {
        in: "toolchain",
      });
      await call("workspace.terminal.run", "w3", ["make"]);
      await call("layout.pane", ["split", "right", "--kind", "agent"]);
      expect(done).toHaveLength(3);
    });
  });

  it("refuses each Workspace's member it answers, or begins, for a Workspace the part does not serve without `workspaces`, before anything is done", async () => {
    // What main alone answers, main refuses (`main/extensions/services.test.ts`).
    const named = Object.entries<ApiMember>(API_MEMBERS).filter(
      ([, one]) => one.takes[0] === "workspace" && !one.byMain,
    );
    const { call, done, page } = await partAt("machine", local, [
      ...new Set(
        named.flatMap(([, { capability }]) =>
          capability === null ? [] : [capability],
        ),
      ),
    ]);
    const members = named.map(([member]) => member);
    expect(members).toContain("workspace.editor.read");
    // Its Editor page is there, with the file open: nothing of it is told.
    const asked: string[] = [];
    const editor = page(aWorkspaceId("w2"));
    editor.handle("editor/documents", () => {
      asked.push("documents");
      return { documents: [] };
    });
    editor.handle("editor/read", () => {
      asked.push("read");
      return {
        buffer: { text: "the other's", version: 1, finalLineEnd: true },
      };
    });
    for (const member of members)
      await expect(
        call(
          member,
          "w2",
          member === "workspace.terminal.run" ? ["make"] : "/work/a.ts",
          "x",
        ),
        member,
      ).rejects.toMatchObject({
        code: RPC_ERRORS.permission,
        message: expect.stringMatching(/ in w2 needs "workspaces"/u) as string,
      });
    expect(asked).toEqual([]);
    expect(done).toEqual([]);
  });

  it("refuses a Workspace's member for another Workspace without `workspaces`", async () => {
    const { call, forwarded } = await started();
    await call("workspace.terminal.run", "w1", ["make"]);
    expect(forwarded).toHaveLength(1);
    await expect(
      call("workspace.terminal.run", "w2", ["make"]),
    ).rejects.toMatchObject({ code: RPC_ERRORS.permission });
    expect(forwarded).toHaveLength(1);
  });
});

describe("secrets and storage", () => {
  const withSlot = (mapped: Record<string, string>): BrokerExtension => {
    const parsed = parseManifest(
      manifestText({
        command: { part: "machine", palette: [] },
        parts: {
          machine: { main: "dist/machine.js", capabilities: ["secrets"] },
          toolchain: { main: "dist/toolchain.js", capabilities: [] },
        },
        secrets: [{ slot: "token", description: "its token", part: "machine" }],
      }),
    );
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    return extension({
      manifest: parsed.manifest,
      approved: approvedAll(parsed.manifest),
      secrets: mapped,
    });
  };

  async function started(mapped: Record<string, string>) {
    const world = setup(withSlot(mapped));
    const { rpc } = world.host(aWorkspaceId("w1"), {
      machine: { kind: "local" },
      container: false,
    });
    await world
      .page(aWorkspaceId("w1"))
      .request("ext/activate", { event: "command" });
    const forwarded: unknown[] = [];
    world.main.handle("ext/service", (params) => {
      forwarded.push(params);
      return params.member === "secrets.get" ? "hunter2-value" : null;
    });
    const call = callsOf(rpc);
    return { ...world, forwarded, call };
  }

  it("gives the mapped reference to main, and redacts the value from every line", async () => {
    const { call, forwarded, broker } = await started({
      token: "devhub://local/hub-token",
    });
    await expect(call("secrets.get", "token")).resolves.toBe("hunter2-value");
    expect(forwarded).toEqual([
      expect.objectContaining({
        member: "secrets.get",
        args: ["devhub://local/hub-token"],
      }),
    ]);
    await call("secrets.set", "token", "brand-new-secret");
    const lines = broker.logLines("me/sample").join("\n");
    expect(lines).not.toContain("hunter2-value");
    expect(lines).not.toContain("brand-new-secret");
  });

  it("refuses an unmapped or undeclared slot, saying what to write", async () => {
    const unmapped = await started({});
    await expect(unmapped.call("secrets.get", "token")).rejects.toThrow(
      /not mapped: add secrets = \{ token = "devhub:\/\/<namespace>\/<name>" \}/u,
    );
    await expect(unmapped.call("secrets.get", "other")).rejects.toThrow(
      /declares no secret slot "other"/u,
    );
    expect(unmapped.forwarded).toEqual([]);
  });
});

describe("agents and links", () => {
  const holder = (
    repository: string,
    name: string,
    more: readonly string[] = [],
  ): BrokerExtension => {
    const parsed = parseManifest(
      manifestText({
        name,
        title: name,
        command: { part: "machine", palette: [] },
        parts: {
          machine: {
            main: "dist/machine.js",
            capabilities: ["links", "agents.send", "ui.read", ...more],
          },
        },
      }),
    );
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    return extension({
      repository,
      manifest: parsed.manifest,
      approved: approvedAll(parsed.manifest),
    });
  };
  const local = { machine: { kind: "local" as const }, container: false };

  async function started() {
    const world = setup(
      holder("me/sample", "sample", ["links.open", "browser.pick"]),
    );
    const { rpc } = world.host(aWorkspaceId("w1"), local);
    await delivered(20);
    world.broker.configure({
      extensions: [
        holder("me/sample", "sample", ["links.open", "browser.pick"]),
        holder("me/other", "other"),
      ],
    });
    await world
      .page(aWorkspaceId("w1"))
      .request("ext/activate", { event: "command" });
    const forwarded: unknown[] = [];
    world.main.handle("ext/service", (params) => {
      forwarded.push(params);
      return null;
    });
    world.main.handle("ext/workspace", ({ workspace }) => ({
      id: workspace,
      label: "app",
      folder: "/work",
      machine: { kind: "local" },
    }));
    const offered: unknown[][] = [];
    let answer = true;
    rpc.handle("part/event", ({ message, args }) => {
      offered.push([message, ...args]);
      return answer;
    });
    const call = (
      extension: string,
      member: string,
      subscription?: string,
      ...args: JsonValue[]
    ) =>
      rpc.request("ext/call", {
        repository: extension,
        role: "machine",
        member,
        args,
        ...(subscription === undefined ? {} : { subscription }),
      });
    return {
      ...world,
      forwarded,
      offered,
      call,
      say: (taken: boolean) => (answer = taken),
    };
  }

  it("offers a file link to the extension that takes them and passes it on when it declines", async () => {
    const { call, main, offered, say } = await started();
    await call("me/sample", "links.handleFile", "s1");
    await expect(
      main.request("link/file", {
        workspace: aWorkspaceId("w1"),
        file: "/work/a.ts",
        line: 3,
      }),
    ).resolves.toEqual({ taken: true });
    expect(offered).toEqual([
      ["links.file", expect.objectContaining({ id: "w1" }), "/work/a.ts", 3],
    ]);
    say(false);
    await expect(
      main.request("link/file", {
        workspace: aWorkspaceId("w1"),
        file: "/work/b.ts",
      }),
    ).resolves.toEqual({ taken: false });
  });

  it("offers no link to a file from outside the holder's reach", async () => {
    const { call, main, offered } = await started();
    await call("me/sample", "links.handleFile", "s1");
    await expect(
      main.request("link/file", {
        workspace: aWorkspaceId("w1"),
        file: "/elsewhere/b.ts",
      }),
    ).resolves.toEqual({ taken: false });
    expect(offered).toEqual([]);
  });

  it("offers nothing when no one holds file links", async () => {
    const { main } = await started();
    await expect(
      main.request("link/file", {
        workspace: aWorkspaceId("w1"),
        file: "/work/a.ts",
      }),
    ).resolves.toEqual({ taken: false });
  });

  it("hands a devhub: link to main for an extension that declares links.open, and refuses one that does not", async () => {
    const { call, forwarded, broker } = await started();
    await call("me/sample", "links.open", undefined, "devhub:agent/3f2a9c1e");
    expect(forwarded).toEqual([
      expect.objectContaining({
        repository: "me/sample",
        member: "links.open",
        args: ["devhub:agent/3f2a9c1e"],
      }),
    ]);
    expect(broker.logLines("me/sample").join("\n")).toContain(
      "devhub:agent/3f2a9c1e",
    );
    await expect(
      call("me/other", "links.open", undefined, "devhub:agent/3f2a9c1e"),
    ).rejects.toMatchObject({ code: RPC_ERRORS.permission });
    expect(forwarded).toHaveLength(1);
  });

  it("asks main for a pick in the caller's Workspace for an extension that declares browser.pick, and refuses one that does not", async () => {
    const { call, forwarded, broker } = await started();
    await call("me/sample", "browser.pickElement", undefined, "w1");
    expect(forwarded).toEqual([
      expect.objectContaining({
        repository: "me/sample",
        member: "browser.pickElement",
        args: ["w1"],
        reach: ["w1"],
      }),
    ]);
    expect(broker.logLines("me/sample").join("\n")).toContain(
      "browser.pickElement",
    );
    await expect(
      call("me/other", "browser.pickElement", undefined, "w1"),
    ).rejects.toMatchObject({ code: RPC_ERRORS.permission });
    expect(forwarded).toHaveLength(1);
  });

  it("tells main which Workspaces the caller may reach with its Agents", async () => {
    const { call, forwarded } = await started();
    await call("me/sample", "agents.send", undefined, "a1", "hello");
    expect(forwarded).toEqual([
      expect.objectContaining({ member: "agents.send", reach: ["w1"] }),
    ]);
  });
});

describe("a ui part reaching a Workspace's part", () => {
  it("reaches the machine part of the Workspace it names, one with its page open", async () => {
    const parsed = parseManifest(
      manifestText({
        name: "pager",
        title: "Pager",
        page: { title: "Pager" },
        parts: {
          ui: { main: "dist/ui.js", capabilities: ["page"] },
          machine: { main: "dist/machine.js", capabilities: [] },
        },
      }),
    );
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    const broker = new Broker({ now: () => 0, log: () => undefined });
    const [mainEnd, brokerMain] = pair();
    const main = new RpcPeer(mainEnd, { name: "broker", anomaly });
    main.handle("ext/workspace", ({ workspace }) => ({
      id: workspace,
      label: workspace,
      folder: "/work",
      machine: { kind: "local" },
    }));
    main.handle("ext/deliver", ({ workspace }) => ({
      directory: "/ext",
      root: "/work",
      byTrust: false,
      workspace: {
        id: workspace,
        label: workspace,
        folder: "/work",
        machine: { kind: "local" },
      },
    }));
    let ui: RpcPeer | undefined;
    main.handle("part/runUi", () => {
      ui = uiPartOf(broker, "me/pager");
      ui.handle("part/activate", () => null);
      return null;
    });
    main.handle("broker/settingsTree", () => ({}));
    broker.attachMain(new RpcPeer(brokerMain, { name: "main", anomaly }));
    main.notify("broker/configure", {
      extensions: [
        extension({
          repository: "me/pager",
          manifest: parsed.manifest,
          approved: approvedAll(parsed.manifest),
        }),
      ],
    });
    const joins = (workspace: WorkspaceId) => {
      const [hostEnd, brokerEnd] = pair();
      const host = new RpcPeer(hostEnd, { name: "broker", anomaly });
      host.handle("part/start", () => null);
      host.handle("part/call", ({ method }) => `${workspace}:${method}`);
      broker.attachHost(
        new RpcPeer(brokerEnd, { name: "host", anomaly }),
        workspace,
        ["machine", "toolchain"],
        { machine: { kind: "local" }, container: false },
      );
    };
    for (const workspace of ["w1", "w2", "w3"]) joins(aWorkspaceId(workspace));
    // Pages open beside w1, then w2: w2's page activated the part last.
    const opens = async (workspace: WorkspaceId) => {
      const [surfaceEnd, brokerEnd] = pair();
      broker.attachSide(
        new RpcPeer(brokerEnd, { name: "surface", anomaly }),
        workspace,
      );
      await new RpcPeer(surfaceEnd, { name: "broker", anomaly }).request(
        "page/open",
        { repository: "me/pager", surfacePage: "tab" },
        1000,
      );
    };
    for (const workspace of ["w1", "w2"]) await opens(aWorkspaceId(workspace));
    const call = (workspace?: string) =>
      (ui as RpcPeer).request(
        "part/call",
        {
          repository: "me/pager",
          from: "ui",
          to: "machine",
          method: "files",
          args: [],
          ...(workspace === undefined ? {} : { workspace }),
        },
        1000,
      );
    await expect(call("w1")).resolves.toBe("w1:files");
    await expect(call("w2")).resolves.toBe("w2:files");
    await expect(call()).resolves.toBe("w2:files");
    await expect(call("w3")).rejects.toThrow(
      /w3, which has none of its pages open/u,
    );
    // No host of w4 has joined: main says why it is not coming, then that it is up.
    await opens(aWorkspaceId("w4"));
    let down: string | null = "w4 のホストとの接続が切れました";
    const asked: unknown[] = [];
    main.handle("ext/host", (params) => {
      asked.push(params);
      if (down === null) joins(aWorkspaceId("w4"));
      return { down };
    });
    await expect(call("w4")).rejects.toMatchObject({
      code: RPC_ERRORS.refused,
      message: down,
    });
    down = null;
    await expect(call("w4")).resolves.toBe("w4:files");
    expect(asked).toEqual([
      { workspace: "w4", role: "machine" },
      { workspace: "w4", role: "machine" },
    ]);
  });
});

describe("a part's own servers (decision 14)", () => {
  function serverExtension(): BrokerExtension {
    const parsed = parseManifest(
      manifestText({
        command: { part: "machine", palette: [] },
        parts: {
          machine: {
            main: "dist/machine.js",
            capabilities: ["languages"],
            servers: [{ id: "ra", command: ["ra"], languages: ["rust"] }],
          },
          toolchain: {
            main: "dist/toolchain.js",
            capabilities: [],
            servers: [{ id: "clangd", command: ["clangd"], languages: ["c"] }],
          },
        },
      }),
    );
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    return extension({
      manifest: parsed.manifest,
      approved: approvedAll(parsed.manifest),
    });
  }

  const call = (
    rpc: RpcPeer,
    member: string,
    args: JsonValue[],
    subscription?: string,
  ) =>
    rpc.request("ext/call", {
      repository: "me/sample",
      role: "machine",
      member,
      args,
      ...(subscription === undefined ? {} : { subscription }),
    });

  it("reaches only the part's own servers, on its host, and tells the host what it hears and hooks", async () => {
    const { host, page, broker } = setup(serverExtension());
    const { rpc } = host(aWorkspaceId("w1"), {
      machine: { kind: "local" },
      container: false,
    });
    await page(aWorkspaceId("w1")).request("ext/activate", {
      event: "command",
    });
    const sent: unknown[] = [];
    rpc.handle("lsp/part/request", (message) => {
      sent.push(message);
      return { expanded: "fn x() {}" };
    });
    const hooks: unknown[] = [];
    rpc.on("lsp/part/hooks", (set) => hooks.push(set));
    const events: unknown[] = [];
    rpc.handle("part/event", (event): JsonValue => {
      events.push(event);
      return event.message === "languages.send"
        ? { changed: event.args[1] }
        : { answered: event.args[0] };
    });

    await expect(
      call(rpc, "languages.sendRequest", [
        "ra",
        "rust-analyzer/expandMacro",
        { position: 1 },
      ]),
    ).resolves.toEqual({ expanded: "fn x() {}" });
    expect(sent).toEqual([
      {
        repository: "me/sample",
        server: "ra",
        method: "rust-analyzer/expandMacro",
        params: { position: 1 },
      },
    ]);
    // Another part's server, and one nobody declares, are refused.
    for (const server of ["clangd", "nope"])
      await expect(
        call(rpc, "languages.sendRequest", [server, "x", null]),
      ).rejects.toThrow(
        `${server} is not a server the machine part of sample declares`,
      );
    // The lifecycle takes no hook, and the refused subscription is not held.
    await expect(
      call(rpc, "languages.middleware", ["ra", ["exit"], ["send"]], "s0"),
    ).rejects.toThrow("exit take no middleware");
    expect(
      broker.subscriptions.subscriptionsOf("languages.middleware", () => true),
    ).toEqual([]);

    await call(rpc, "languages.onNotification", ["ra", "x/status"], "s1");
    await call(rpc, "languages.onRequest", ["ra", "x/ask"], "s2");
    await call(
      rpc,
      "languages.middleware",
      ["ra", ["textDocument/hover"], ["send"]],
      "s3",
    );
    await expect
      .poll(() => hooks.at(-1))
      .toEqual({
        repository: "me/sample",
        server: "ra",
        notifications: ["x/status"],
        requests: ["x/ask"],
        send: ["textDocument/hover"],
        receive: [],
        status: null,
        ignored: {},
      });
    // Its word on the server: sent with the hooks, checked.
    rpc.notify("ext/notify", {
      repository: "me/sample",
      role: "machine",
      member: "languages.setStatus",
      args: ["ra", { text: "Not signed in", tone: "warning", serving: false }],
    });
    await expect
      .poll(() => (hooks.at(-1) as { status: unknown }).status)
      .toEqual({ text: "Not signed in", tone: "warning", serving: false });
    rpc.notify("ext/notify", {
      repository: "me/sample",
      role: "machine",
      member: "languages.setStatus",
      args: ["ra", { text: "Ready" }],
    });
    await expect
      .poll(() => (hooks.at(-1) as { status: unknown }).status)
      .toEqual({ text: "Ready", tone: "info", serving: true });
    // The notifications it does not hear, each with why: sent with the hooks.
    rpc.notify("ext/notify", {
      repository: "me/sample",
      role: "machine",
      member: "languages.ignoreNotifications",
      args: ["ra", { "x/legacy": "the old form of x/status" }],
    });
    await expect
      .poll(() => (hooks.at(-1) as { ignored: unknown }).ignored)
      .toEqual({ "x/legacy": "the old form of x/status" });
    // One without a reason is refused: the last set stands.
    rpc.notify("ext/notify", {
      repository: "me/sample",
      role: "machine",
      member: "languages.ignoreNotifications",
      args: ["ra", { "x/other": "" }],
    });
    rpc.notify("ext/notify", {
      repository: "me/sample",
      role: "machine",
      member: "languages.setStatus",
      args: ["ra", { text: "Ready again" }],
    });
    await expect
      .poll(() => (hooks.at(-1) as { status: { text: string } }).status.text)
      .toBe("Ready again");
    expect((hooks.at(-1) as { ignored: unknown }).ignored).toEqual({
      "x/legacy": "the old form of x/status",
    });
    // Back from the host: to the part's subscriptions.
    rpc.notify("lsp/part/notification", {
      repository: "me/sample",
      server: "ra",
      method: "x/status",
      params: { ok: true },
    });
    await expect(
      rpc.request("lsp/part/asked", {
        repository: "me/sample",
        server: "ra",
        method: "x/ask",
        params: 1,
      }),
    ).resolves.toEqual({ answered: 1 });
    await expect(
      rpc.request("lsp/part/hook", {
        repository: "me/sample",
        server: "ra",
        method: "textDocument/hover",
        params: { p: 1 },
        hook: "send",
      }),
    ).resolves.toEqual({ changed: { p: 1 } });
    // A server no part on the host declares is not believed.
    await expect(
      rpc.request("lsp/part/asked", {
        repository: "me/sample",
        server: "clangd",
        method: "x/ask",
        params: 1,
      }),
    ).rejects.toThrow("which no part it runs declares");
    expect(events).toContainEqual(
      expect.objectContaining({
        message: "languages.notification",
        subscription: "s1",
        args: [{ ok: true }],
      }),
    );
    // A subscription let go of: the host is told the smaller set.
    rpc.notify("ext/unsubscribe", {
      repository: "me/sample",
      role: "machine",
      subscription: "s1",
    });
    await expect
      .poll(() => (hooks.at(-1) as { notifications: string[] }).notifications)
      .toEqual([]);
    // The part ended: its hooks and its word go with it, told to the host it ran on.
    rpc.notify("part/exited", {
      repository: "me/sample",
      role: "machine",
      code: 1,
      signal: null,
      stderr: "",
    });
    await expect
      .poll(() => hooks.at(-1))
      .toEqual({
        repository: "me/sample",
        server: "ra",
        notifications: [],
        requests: [],
        send: [],
        receive: [],
        status: null,
        ignored: {},
      });
  });

  it("runs a server's message through the hook of its own Workspace's part", async () => {
    const { host, page } = setup(serverExtension());
    const rpcs: RpcPeer[] = [];
    for (const workspace of ["w1", "w2"]) {
      const { rpc } = host(aWorkspaceId(workspace), {
        machine: { kind: "local" },
        container: false,
      });
      rpc.on("lsp/part/hooks", () => undefined);
      rpc.handle("part/event", () => ({ by: workspace }));
      await page(aWorkspaceId(workspace)).request("ext/activate", {
        event: "command",
      });
      // Both parts' first subscription: the same id.
      await call(
        rpc,
        "languages.middleware",
        ["ra", ["textDocument/hover"], ["send"]],
        "s1",
      );
      rpcs.push(rpc);
    }
    await expect(
      rpcs[1]?.request("lsp/part/hook", {
        repository: "me/sample",
        server: "ra",
        method: "textDocument/hover",
        params: null,
        hook: "send",
      }),
    ).resolves.toEqual({ by: "w2" });
  });
});

describe("a part resolves its server's launch, and reads and writes its Workspace's settings (decision 23)", () => {
  function settingsExtension(capabilities: string[]): BrokerExtension {
    const parsed = parseManifest(
      manifestText({
        name: "python",
        title: "Python",
        command: { part: "toolchain", palette: [] },
        parts: {
          toolchain: {
            main: "dist/toolchain.js",
            capabilities,
            servers: [
              {
                id: "ruff",
                package: "ruff",
                command: ["ruff", "server"],
                languages: ["python"],
                initOptionsSection: "ruff",
              },
            ],
          },
        },
      }),
    );
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    expect(parsed.manifest.parts.toolchain?.servers[0]).toEqual({
      id: "ruff",
      package: "ruff",
      command: ["ruff", "server"],
      languages: ["python"],
      initOptionsSection: "ruff",
      initializationOptions: {},
      settings: {},
    });
    return extension({
      manifest: parsed.manifest,
      approved: approvedAll(parsed.manifest),
    });
  }

  async function started(capabilities: string[]) {
    const world = setup(settingsExtension(capabilities));
    const { rpc } = world.host(aWorkspaceId("w1"), {
      machine: { kind: "local" },
      container: false,
    });
    await world
      .page(aWorkspaceId("w1"))
      .request("ext/activate", { event: "command" });
    const call = (member: string, args: JsonValue[], subscription?: string) =>
      rpc.request("ext/call", {
        repository: "me/sample",
        role: "toolchain",
        member,
        args,
        ...(subscription === undefined ? {} : { subscription }),
      });
    return { ...world, rpc, call };
  }

  it("starts the declaring part before a launch, so a hook its activate registers is asked the first time, and checks what it returns", async () => {
    const world = setup(settingsExtension(["languages"]));
    const { rpc } = world.host(aWorkspaceId("w1"), {
      machine: { kind: "local" },
      container: false,
    });
    const started: string[] = [];
    // The part registers its hook while it activates, as a real one does.
    rpc.handle("part/start", async ({ init }) => {
      started.push(init.role);
      await rpc.request("ext/call", {
        repository: "me/sample",
        role: "toolchain",
        member: "languages.resolveLaunch",
        args: ["ruff"],
        subscription: "s1",
      });
      return null;
    });
    let answer: JsonValue = {
      command: ["/work/.venv/bin/ruff", "server"],
      env: { VIRTUAL_ENV: "/work/.venv" },
    };
    const events: unknown[] = [];
    rpc.handle("part/event", (event): JsonValue => {
      events.push(event);
      return answer;
    });
    const launch = {
      command: ["/delivered/ruff", "server"],
      env: {},
      root: "/work",
      settings: { ruff: { lineLength: 100 } },
    };
    const ask = () =>
      rpc.request("lsp/part/launch", {
        repository: "me/sample",
        server: "ruff",
        launch,
      });
    // Nothing started it before: the launch does, and its hook answers.
    await expect(ask()).resolves.toEqual({
      command: ["/work/.venv/bin/ruff", "server"],
      env: { VIRTUAL_ENV: "/work/.venv" },
    });
    expect(started).toEqual(["toolchain"]);
    expect(events).toContainEqual(
      expect.objectContaining({
        message: "languages.launch",
        subscription: "s1",
        args: [launch],
      }),
    );
    // Nothing returned: the launch as given.
    answer = null;
    await expect(ask()).resolves.toBeNull();
    answer = { command: "ruff" };
    await expect(ask()).rejects.toThrow(
      "has a command that is not a list of words",
    );
    // A server no part declares is refused.
    await expect(
      rpc.request("lsp/part/launch", {
        repository: "me/sample",
        server: "nope",
        launch,
      }),
    ).rejects.toThrow("which no part it serves declares");
    expect(started).toEqual(["toolchain"]);
  });

  it("forwards get and set to main with the part's Workspace, refuses them without the capability, and tells onDidChange", async () => {
    const { call, main, rpc } = await started([
      "settings.read",
      "settings.write",
      "workspaces",
    ]);
    const forwarded: unknown[] = [];
    main.handle("ext/service", (params) => {
      forwarded.push(params);
      return params.member === "workspace.settings.get" ? "basic" : null;
    });
    await expect(
      call("workspace.settings.get", [
        "w1",
        "python.analysis.typeCheckingMode",
      ]),
    ).resolves.toBe("basic");
    await call("workspace.settings.set", ["w1", "ruff.path", ["/x/ruff"]]);
    expect(forwarded).toEqual([
      expect.objectContaining({
        workspace: "w1",
        member: "workspace.settings.get",
        args: ["w1", "python.analysis.typeCheckingMode"],
      }),
      expect.objectContaining({
        member: "workspace.settings.set",
        args: ["w1", "ruff.path", ["/x/ruff"]],
      }),
    ]);
    const events: unknown[] = [];
    rpc.handle("part/event", (event): JsonValue => {
      events.push(event);
      return null;
    });
    await call("workspace.settings.onDidChange", ["w1"], "s9");
    main.notify("broker/workspaceSettings", {
      workspace: aWorkspaceId("w2"),
      settings: { other: true },
    });
    main.notify("broker/workspaceSettings", {
      workspace: aWorkspaceId("w1"),
      settings: { ruff: { path: ["/x/ruff"] } },
    });
    await expect
      .poll(() => events)
      .toEqual([
        expect.objectContaining({
          message: "workspace.settings.didChange",
          subscription: "s9",
          args: [{ ruff: { path: ["/x/ruff"] } }],
        }),
      ]);
    // The first tree told of a Workspace changes nothing a part had: only
    // the one after it is a change.
    await call("workspace.settings.onDidChange", ["w3"], "s10");
    main.notify("broker/workspaceSettings", {
      workspace: aWorkspaceId("w3"),
      settings: { first: true },
    });
    main.notify("broker/workspaceSettings", {
      workspace: aWorkspaceId("w3"),
      settings: { second: true },
    });
    await expect
      .poll(() => events.slice(1))
      .toEqual([
        expect.objectContaining({
          subscription: "s10",
          args: [{ second: true }],
        }),
      ]);
    const bare = await started(["languages"]);
    await expect(
      bare.call("workspace.settings.get", ["w1", "x"]),
    ).rejects.toMatchObject({ code: RPC_ERRORS.permission });
    await expect(
      bare.call("workspace.settings.set", ["w1", "x", 1]),
    ).rejects.toMatchObject({ code: RPC_ERRORS.permission });
  });
});

describe("a part's settings, from its Workspace's settings tree", () => {
  it("gives each part its extension's settings under the extension's name, and tells it a change", async () => {
    const declared = parseManifest(
      JSON.stringify({
        ...JSON.parse(JSON.stringify(manifest())),
        settings: {
          interval: {
            type: "integer",
            default: 5,
            description: "d",
          },
        },
      }),
    );
    if (!declared.ok) throw new Error(JSON.stringify(declared.problems));
    const world = setup(
      extension({
        manifest: declared.manifest,
        approved: approvedAll(declared.manifest),
      }),
    );
    // The broker asks for w1's tree before the part starts (never told it).
    const asked: (string | null)[] = [];
    world.main.handle("broker/settingsTree", ({ workspace }) => {
      asked.push(workspace);
      return { sample: { interval: 9 }, other: { interval: 1 } };
    });
    const { rpc } = world.host(aWorkspaceId("w1"), {
      machine: { kind: "local" },
      container: false,
    });
    const given: PartSettingsWire[] = [];
    rpc.handle("part/start", ({ init }) => {
      given.push(init.settings);
      return null;
    });
    await world
      .page(aWorkspaceId("w1"))
      .request("ext/activate", { event: "command" });
    expect(given).toEqual([{ global: { interval: 9 }, languages: {} }]);
    expect(asked).toEqual(["w1"]);

    const events: unknown[] = [];
    rpc.handle("part/event", (event): JsonValue => {
      events.push(event);
      return null;
    });
    await rpc.request("ext/call", {
      repository: "me/sample",
      role: "machine",
      member: "settings.onDidChange",
      args: [],
      subscription: "s1",
    });
    // A value that is not of the type the manifest declares: refused by it.
    await expect(
      rpc.request("ext/call", {
        repository: "me/sample",
        role: "machine",
        member: "settings.set",
        args: ["interval", "9"],
      }),
    ).rejects.toThrow('sample.interval: "9" は整数ではありません');
    // Another Workspace's tree, and one that gives the part the same: nothing.
    world.main.notify("broker/workspaceSettings", {
      workspace: aWorkspaceId("w2"),
      settings: { sample: { interval: 3 } },
    });
    world.main.notify("broker/workspaceSettings", {
      workspace: aWorkspaceId("w1"),
      settings: { sample: { interval: 9 } },
    });
    world.main.notify("broker/workspaceSettings", {
      workspace: aWorkspaceId("w1"),
      settings: {},
    });
    await expect
      .poll(() => events)
      .toEqual([
        expect.objectContaining({
          subscription: "s1",
          args: [{ global: { interval: 5 }, languages: {} }],
        }),
      ]);
  });
});

describe("a ui part's own servers", () => {
  it("reaches the UI host's own server over its in-process port, and hears it back", async () => {
    const parsed = parseManifest(
      manifestText({
        name: "ghost",
        title: "Ghost",
        command: { part: "ui", palette: [] },
        parts: {
          ui: {
            main: "dist/ui.js",
            capabilities: ["languages"],
            servers: [{ id: "ghost", command: ["ghost"], languages: ["*"] }],
          },
          machine: {
            main: "dist/machine.js",
            capabilities: [],
            servers: [{ id: "ra", command: ["ra"], languages: ["rust"] }],
          },
        },
      }),
    );
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    const broker = new Broker({ now: () => 0, log: () => undefined });
    const [mainEnd, brokerMain] = pair();
    const main = new RpcPeer(mainEnd, { name: "broker", anomaly });
    let ui: RpcPeer | undefined;
    const events: unknown[] = [];
    main.handle("part/runUi", () => {
      ui = uiPartOf(broker, "me/ghost");
      ui.handle("part/activate", () => null);
      ui.handle("part/event", (event): JsonValue => {
        events.push(event);
        return { answered: event.args[0] ?? null };
      });
      return null;
    });
    main.handle("broker/settingsTree", () => ({}));
    broker.attachMain(new RpcPeer(brokerMain, { name: "main", anomaly }));
    main.notify("broker/configure", {
      extensions: [
        extension({
          repository: "me/ghost",
          manifest: parsed.manifest,
          approved: approvedAll(parsed.manifest),
        }),
      ],
    });
    const call = (member: string, args: JsonValue[], subscription?: string) =>
      (ui as RpcPeer).request(
        "ext/call",
        {
          repository: "me/ghost",
          role: "ui",
          member,
          args,
          ...(subscription === undefined ? {} : { subscription }),
        },
        1000,
      );
    const [pageEnd, brokerPage] = pair();
    broker.attachPage(
      new RpcPeer(brokerPage, { name: "page", anomaly }),
      aWorkspaceId("w1"),
    );
    await new RpcPeer(pageEnd, { name: "broker", anomaly }).request(
      "ext/activate",
      { event: "command" },
    );
    await expect.poll(() => ui).toBeDefined();
    // No UI host LSP client yet: said, not hung.
    await expect(
      call("languages.sendRequest", ["ghost", "signIn", {}]),
    ).rejects.toThrow("the UI host's language servers are not reachable");

    const [lspEnd, brokerLsp] = localChannels();
    const lsp = new RpcPeer(lspEnd, { name: "broker", anomaly });
    broker.attachUiServers(
      new RpcPeer(brokerLsp, { name: "the UI host's servers", anomaly }),
    );
    const sent: unknown[] = [];
    lsp.handle("lsp/part/request", (message) => {
      sent.push(message);
      return { userCode: "ABCD" };
    });
    const hooks: unknown[] = [];
    lsp.on("lsp/part/hooks", (set) => hooks.push(set));
    await expect(
      call("languages.sendRequest", ["ghost", "signIn", {}]),
    ).resolves.toEqual({ userCode: "ABCD" });
    expect(sent).toEqual([
      { repository: "me/ghost", server: "ghost", method: "signIn", params: {} },
    ]);
    // The machine part's server is not the ui part's.
    await expect(
      call("languages.sendRequest", ["ra", "x", null]),
    ).rejects.toThrow("ra is not a server the ui part of ghost declares");
    await call("languages.onNotification", ["ghost", "didChangeStatus"], "s1");
    await expect
      .poll(() => hooks.at(-1))
      .toEqual({
        repository: "me/ghost",
        server: "ghost",
        notifications: ["didChangeStatus"],
        requests: [],
        send: [],
        receive: [],
        status: null,
        ignored: {},
      });
    lsp.notify("lsp/part/notification", {
      repository: "me/ghost",
      server: "ghost",
      method: "didChangeStatus",
      params: { kind: "Normal" },
    });
    await expect
      .poll(() => events)
      .toContainEqual(
        expect.objectContaining({
          message: "languages.notification",
          subscription: "s1",
          args: [{ kind: "Normal" }],
        }),
      );
    // The UI host's port speaks for no machine part's server.
    await expect(
      lsp.request("lsp/part/asked", {
        repository: "me/ghost",
        server: "ra",
        method: "x/ask",
        params: 1,
      }),
    ).rejects.toThrow("which no part it runs declares");
  });
});

describe("a Workspace's activity (decision 16)", () => {
  it("stops its parts when it is inactive, starts them again when it is active, and says one that did not come back", async () => {
    const { host, page, main } = setup(
      extension({ approved: approvedAll(manifest()) }),
    );
    const { rpc, started } = host(aWorkspaceId("w1"), {
      machine: { kind: "local" },
      container: false,
    });
    const stopped: string[] = [];
    rpc.handle("part/stop", ({ role }) => {
      stopped.push(role);
      return null;
    });
    await page(aWorkspaceId("w1")).request("ext/activate", {
      event: "command",
    });
    expect(started).toEqual(["machine"]);
    const clipboard = () =>
      rpc.request("ext/call", {
        repository: "me/sample",
        role: "machine",
        member: "clipboard.read",
        args: [],
      });
    await expect(clipboard()).resolves.toBe("the clipboard");

    main.notify("broker/suspend", { workspace: aWorkspaceId("w1") });
    await expect.poll(() => stopped).toEqual(["machine"]);
    await expect(clipboard()).rejects.toMatchObject({
      code: RPC_ERRORS.refused,
    });

    await expect(
      main.request("broker/resume", { workspace: aWorkspaceId("w1") }),
    ).resolves.toEqual({ failures: [] });
    expect(started).toEqual(["machine", "machine"]);
    // The part answers again.
    await expect(clipboard()).resolves.toBe("the clipboard");

    // One that cannot start again is said.
    main.notify("broker/suspend", { workspace: aWorkspaceId("w1") });
    await expect.poll(() => stopped).toEqual(["machine", "machine"]);
    rpc.handle("part/start", () => {
      throw new Error("node is gone");
    });
    const { failures } = await main.request("broker/resume", {
      workspace: aWorkspaceId("w1"),
    });
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(
      "the machine part of sample did not start again for w1",
    );
    expect(failures[0]).toContain("node is gone");
  });

  it("leaves its parts stopped when it is inactive again before they had stopped", async () => {
    const { host, page, main } = setup(
      extension({ approved: approvedAll(manifest()) }),
    );
    const { rpc, started } = host(aWorkspaceId("w1"), {
      machine: { kind: "local" },
      container: false,
    });
    let stops = 0;
    let end!: () => void;
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    rpc.handle("part/stop", async () => {
      stops += 1;
      await ended;
      return null;
    });
    await page(aWorkspaceId("w1")).request("ext/activate", {
      event: "command",
    });
    main.notify("broker/suspend", { workspace: aWorkspaceId("w1") });
    await expect.poll(() => stops).toBe(1);
    const resumed = main.request("broker/resume", {
      workspace: aWorkspaceId("w1"),
    });
    main.notify("broker/suspend", { workspace: aWorkspaceId("w1") });
    await delivered(20);
    end();
    await expect(resumed).resolves.toEqual({ failures: [] });
    expect(started).toEqual(["machine"]);
    // Active again, they come back.
    await main.request("broker/resume", { workspace: aWorkspaceId("w1") });
    expect(started).toEqual(["machine", "machine"]);
  });
});

describe("an extension updated, or turned off and on again", () => {
  // `parts.real.test.ts` under load: turned on again before its host had seen
  // the end of the part before, the start was refused as already running, and
  // nothing asked for it again.
  it("starts its part once the one before it has stopped", async () => {
    const config = extension({ approved: approvedAll(manifest()) });
    const { host, page, broker } = setup(config);
    const { rpc } = host(aWorkspaceId("w1"), {
      machine: { kind: "local" },
      container: false,
    });
    // A host as it is: one process of a part, its place free once it ended.
    const said: string[] = [];
    let there = false;
    let end: (() => void) | undefined;
    rpc.handle("part/start", ({ init }) => {
      if (there) throw new Error(`the ${init.role} part is already running`);
      there = true;
      said.push(`start ${init.role}`);
      return null;
    });
    rpc.handle(
      "part/stop",
      ({ role }) =>
        new Promise<null>((resolve) => {
          said.push(`stop ${role}`);
          end = () => {
            there = false;
            said.push(`ended ${role}`);
            resolve(null);
          };
        }),
    );
    const editor = page(aWorkspaceId("w1"));
    await editor.request("ext/activate", { event: "command" });
    broker.configure({ extensions: [{ ...config, tag: "v2" }] });
    const again = editor.request("ext/activate", { event: "command" });
    await expect.poll(() => end !== undefined).toBe(true);
    // Room for a start that does not wait to reach the host, and be refused.
    await new Promise((resolve) => setTimeout(resolve, 50));
    end!();
    await again;
    expect(said).toEqual([
      "start machine",
      "stop machine",
      "ended machine",
      "start machine",
    ]);
  });
});

describe("an extension configured away", () => {
  // `parts.real.test.ts` under load: disabled while its toolchain part's
  // `part/start` was still under way, the part was forgotten without a stop
  // and its process outlived the disable.
  it("stops a part that was still starting, once it has started", async () => {
    const { host, page, broker } = setup(
      extension({ approved: approvedAll(manifest()) }),
    );
    const { rpc } = host(aWorkspaceId("w1"), {
      machine: { kind: "local" },
      container: false,
    });
    let answer: (() => void) | undefined;
    rpc.handle(
      "part/start",
      () =>
        new Promise<null>((resolve) => {
          answer = () => resolve(null);
        }),
    );
    const stopped: string[] = [];
    rpc.handle("part/stop", ({ role }) => {
      stopped.push(role);
      return null;
    });
    const activating = page(aWorkspaceId("w1")).request("ext/activate", {
      event: "command",
    });
    // The host holds the start: the part's process runs, its activate not
    // yet answered.
    await expect.poll(() => answer !== undefined).toBe(true);
    broker.configure({ extensions: [] });
    expect(stopped).toEqual([]);
    answer!();
    await activating.catch(() => undefined);
    await expect.poll(() => stopped).toEqual(["machine"]);
  });
});
