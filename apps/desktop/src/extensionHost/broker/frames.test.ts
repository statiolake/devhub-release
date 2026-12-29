import { aWorkspaceId } from "../../model/ids.testKit.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { describe, expect, it } from "vitest";
import type { Caller } from "../../ipc/extensionAccess.js";
import type { Service } from "./access.js";
import type { SubscriptionView } from "./subscriptions.js";
import { BrokerFrames } from "./frames.js";

function caller(role: Caller["role"], workspace: WorkspaceId | null): Caller {
  return {
    extension: {
      repository: "me/vis",
      manifest: { name: "vis" },
    } as unknown as Caller["extension"],
    role,
    workspace,
    place: { kind: "local" },
    label: `${role}@local`,
  };
}

function frames() {
  let serve: Service | undefined;
  const suspended = new Set<string>();
  const asked: { args: readonly JsonValue[]; subscription: string }[] = [];
  const subscriptions: SubscriptionView[] = [];
  const brokerFrames = new BrokerFrames({
    serve: (_member, service) => {
      serve = service;
    },
    ask: (_member, _message, args, filter, what) => {
      const one = subscriptions.find(filter);
      if (one === undefined) {
        return Promise.reject(new Error(`${what} is not registered`));
      }
      asked.push({ args, subscription: one.id });
      return Promise.resolve("Ynl0ZXM=");
    },
    suspended: (workspace) => suspended.has(workspace),
  });
  const callServe = (who: Caller, directory: string, id: string) => {
    subscriptions.push({
      repository: who.extension.repository,
      role: who.role,
      id,
      args: [directory],
      workspace: who.workspace,
    });
    return (serve as Service)(who, [directory], id);
  };
  return { brokerFrames, callServe, suspended, asked, subscriptions };
}

describe("served directories", () => {
  it("answers one source per directory, the same id when served again, read through the latest subscription", async () => {
    const t = frames();
    const machine = caller("machine", aWorkspaceId("w1"));
    expect(await t.callServe(machine, ".vis", "s1")).toEqual({
      served: "f1",
      path: "index.html",
    });
    expect(
      await t.callServe(caller("toolchain", aWorkspaceId("w1")), ".vis", "s1"),
    ).toEqual({
      served: "f2",
      path: "index.html",
    });
    // The part started again serves it under the same id.
    expect(await t.callServe(machine, ".vis", "s7")).toEqual({
      served: "f1",
      path: "index.html",
    });
    await expect(
      t.brokerFrames.read("me/vis", aWorkspaceId("w1"), "f1", "a.js"),
    ).resolves.toBe("Ynl0ZXM=");
    expect(t.asked).toEqual([{ args: ["a.js"], subscription: "s7" }]);
  });

  it("refuses another Workspace, another extension and a ui part", async () => {
    const t = frames();
    await t.callServe(caller("machine", aWorkspaceId("w1")), ".vis", "s1");
    await expect(
      t.brokerFrames.read("me/vis", aWorkspaceId("w2"), "f1", "index.html"),
    ).rejects.toThrow(
      "f1 is not a directory served to this Workspace's pages of me/vis",
    );
    await expect(
      t.brokerFrames.read("me/other", aWorkspaceId("w1"), "f1", "index.html"),
    ).rejects.toThrow("is not a directory served");
    expect(() => t.callServe(caller("ui", null), ".vis", "s2")).toThrow(
      "a ui part has no files",
    );
  });

  it("says a part stopped with its Workspace, and one not running, never waits", async () => {
    const t = frames();
    await t.callServe(caller("machine", aWorkspaceId("w1")), ".vis", "s1");
    t.suspended.add("w1");
    await expect(
      t.brokerFrames.read("me/vis", aWorkspaceId("w1"), "f1", "index.html"),
    ).rejects.toThrow(
      "the machine part of vis that serves this frame is stopped while its Workspace is inactive",
    );
    t.suspended.clear();
    t.subscriptions.length = 0;
    await expect(
      t.brokerFrames.read("me/vis", aWorkspaceId("w1"), "f1", "index.html"),
    ).rejects.toThrow(
      ".vis/index.html could not be read: the machine part of vis serving .vis is not registered",
    );
  });
});
