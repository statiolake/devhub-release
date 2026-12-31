import { aNumberedWorkspaceId } from "../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { encodeLinkFrame, LinkFrameReader } from "../ipc/frames.js";
import { parseHostArguments } from "./args.js";
import { StdioLink } from "./stdioLink.js";

function link(ports: readonly number[] = [0, 1]) {
  const written = new LinkFrameReader();
  const out: unknown[] = [];
  const faults: string[] = [];
  const stdio = new StdioLink(
    ports,
    (bytes) => out.push(...written.push(bytes)),
    (reason) => faults.push(reason),
  );
  return { stdio, out, faults };
}

function listen(channel: ReturnType<StdioLink["channel"]>) {
  const heard: unknown[] = [];
  let closed = false;
  channel.listen(
    (message) => heard.push(message),
    () => (closed = true),
  );
  return { heard, closed: () => closed };
}

describe("StdioLink", () => {
  it("frames what a port posts, and gives each frame to the port it names", () => {
    const { stdio, out } = link();
    const zero = listen(stdio.channel(0));
    const one = listen(stdio.channel(1));
    stdio.channel(1).post({ jsonrpc: "2.0", method: "host/log", params: null });
    expect(out).toEqual([
      {
        kind: "message",
        port: 1,
        message: { jsonrpc: "2.0", method: "host/log", params: null },
      },
    ]);
    stdio.received(
      encodeLinkFrame({ kind: "message", port: 0, message: "to zero" }),
    );
    stdio.received(
      encodeLinkFrame({ kind: "message", port: 1, message: "to one" }),
    );
    expect(zero.heard).toEqual(["to zero"]);
    expect(one.heard).toEqual(["to one"]);
  });

  it("keeps what came before a port listened, as a port's queue does", () => {
    const { stdio } = link();
    const bytes = encodeLinkFrame({
      kind: "message",
      port: 1,
      message: "early",
    });
    stdio.received(bytes.subarray(0, 3));
    stdio.received(bytes.subarray(3));
    expect(listen(stdio.channel(1)).heard).toEqual(["early"]);
  });

  it("closes a port on its end, sends its end when it closes here, and drops a frame that crossed it", () => {
    const { stdio, out, faults } = link();
    const zero = listen(stdio.channel(0));
    const one = listen(stdio.channel(1));
    stdio.received(encodeLinkFrame({ kind: "end", port: 0 }));
    expect(zero.closed()).toBe(true);
    stdio.channel(1).close();
    expect(one.closed()).toBe(true);
    expect(out).toEqual([{ kind: "end", port: 1 }]);
    stdio.received(
      encodeLinkFrame({ kind: "message", port: 1, message: "crossed" }),
    );
    expect(one.heard).toEqual([]);
    expect(faults).toEqual([]);
  });

  it("is over, every port closed, at EOF; a frame cut off by it is a fault", () => {
    const { stdio, faults } = link();
    const zero = listen(stdio.channel(0));
    stdio.received(
      encodeLinkFrame({ kind: "message", port: 0, message: "whole" }).subarray(
        0,
        5,
      ),
    );
    stdio.ended();
    expect(zero.closed()).toBe(true);
    expect(faults).toEqual([
      "stdin ended inside a frame (5 bytes of it had come)",
    ]);
  });

  it("breaks on a frame for a port it does not have", () => {
    const { stdio, faults } = link();
    const one = listen(stdio.channel(1));
    stdio.received(
      encodeLinkFrame({ kind: "message", port: 9, message: null }),
    );
    expect(one.closed()).toBe(true);
    expect(faults).toEqual([
      "a frame named port 9, which this host does not have",
    ]);
  });
});

describe("the host's arguments", () => {
  it("are its roles, with a Workspace for a link host", () => {
    const workspaceId = aNumberedWorkspaceId(1);
    expect(parseHostArguments(["--ui"])).toEqual({ kind: "ui" });
    expect(
      parseHostArguments([
        "--toolchain",
        "--machine",
        `--workspace=${workspaceId}`,
      ]),
    ).toEqual({
      kind: "link",
      roles: ["machine", "toolchain"],
      workspaceId: workspaceId,
    });
    expect(parseHostArguments(["--machine"])).toMatchObject({
      kind: "refused",
    });
    expect(parseHostArguments(["--ui", "--machine"])).toMatchObject({
      kind: "refused",
    });
    expect(parseHostArguments(["--network"])).toEqual({
      kind: "refused",
      reason: "unknown argument --network",
    });
  });
});
