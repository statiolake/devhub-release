/**
 * The one RPC (`ipc/extensionHost.ts`): `RpcPeer` over a direct port (Node's
 * `MessageChannel`, shaped as Electron's) and over a link (two of the host's
 * `StdioLink`s joined back to back, so every message is a frame of JSON),
 * the same tests on both.
 */

import { MessageChannel, type MessagePort } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { StdioLink } from "./stdioLink.js";
import {
  channelOfPort,
  RPC_ERRORS,
  RpcError,
  RpcPeer,
  type HostIdentity,
  type EventPort,
  type RpcChannel,
} from "../ipc/extensionHost.js";

/** Node's port in Electron's shape: a listener is handed `{ data }`. */
function electronShaped(port: MessagePort): EventPort {
  return {
    postMessage: (message) => port.postMessage(message),
    on(event: "message" | "close", listener: (event: never) => void) {
      if (event === "message") {
        port.on("message", (data: unknown) =>
          (listener as (event: { data: unknown }) => void)({ data }),
        );
      } else {
        port.on("close", listener as () => void);
      }
      return this;
    },
    start: () => port.start(),
    close: () => port.close(),
  };
}

interface Pair {
  readonly a: RpcChannel;
  readonly b: RpcChannel;
  close(): void;
}

function directPair(): Pair {
  const { port1, port2 } = new MessageChannel();
  return {
    a: channelOfPort(electronShaped(port1)),
    b: channelOfPort(electronShaped(port2)),
    close: () => {
      port1.close();
      port2.close();
    },
  };
}

/** Two links whose stdouts are each other's stdin: port 7 on both. */
function linkPair(): Pair {
  const links: { a?: StdioLink; b?: StdioLink } = {};
  const fault = (reason: string): void => {
    throw new Error(`the link broke: ${reason}`);
  };
  // Asynchronous, as a pipe is: a frame never arrives inside the post.
  const a = new StdioLink(
    [7],
    (bytes) => queueMicrotask(() => links.b?.received(bytes)),
    fault,
  );
  const b = new StdioLink(
    [7],
    (bytes) => queueMicrotask(() => links.a?.received(bytes)),
    fault,
  );
  links.a = a;
  links.b = b;
  return {
    a: a.channel(7),
    b: b.channel(7),
    close: () => {
      a.ended();
      b.ended();
    },
  };
}

const IDENTITY: HostIdentity = {
  roles: ["machine"],
  pid: 1,
  node: "v24.0.0",
  protocol: 3,
};

const pairs: Pair[] = [];
afterEach(() => {
  for (const pair of pairs.splice(0)) pair.close();
});

describe.each([
  ["a direct port", directPair],
  ["a link", linkPair],
])("RpcPeer over %s", (_name, make) => {
  function peers(anomalies: string[] = []): { a: RpcPeer; b: RpcPeer } {
    const pair = make();
    pairs.push(pair);
    return {
      // Each is named for who is at its other end.
      a: new RpcPeer(pair.a, {
        name: "b",
        anomaly: (text) => anomalies.push(text),
      }),
      b: new RpcPeer(pair.b, {
        name: "a",
        anomaly: (text) => anomalies.push(text),
        timeoutMs: 200,
      }),
    };
  }

  it("answers a request with its result", async () => {
    const { a, b } = peers();
    a.handle("host/ping", () => IDENTITY);
    await expect(b.request("host/ping", null)).resolves.toEqual(IDENTITY);
  });

  it("hears a notification", async () => {
    const { a, b } = peers();
    const heard = new Promise((resolve) => a.on("host/log", resolve));
    b.notify("host/log", { level: "info", text: "hello" });
    await expect(heard).resolves.toEqual({ level: "info", text: "hello" });
  });

  it("says a method it does not have, and a handler's failure, as errors", async () => {
    const { a, b } = peers();
    await expect(b.request("host/ping", null)).rejects.toMatchObject({
      code: RPC_ERRORS.methodNotFound,
    });
    a.handle("host/ping", () => {
      throw new Error("not today");
    });
    await expect(b.request("host/ping", null)).rejects.toMatchObject({
      name: "RpcError",
      code: RPC_ERRORS.internal,
      message: "not today",
    });
  });

  it("fails a call waiting when the port closes", async () => {
    const { a, b } = peers();
    a.handle("host/ping", () => new Promise<HostIdentity>(() => undefined));
    const call = b.request("host/ping", null);
    a.close();
    await expect(call).rejects.toMatchObject({ code: RPC_ERRORS.closed });
    await expect(b.request("host/ping", null)).rejects.toBeInstanceOf(RpcError);
  });

  it("fails a call not answered in time, and says the late answer", async () => {
    const anomalies: string[] = [];
    const { a, b } = peers(anomalies);
    let answer: (identity: HostIdentity) => void = () => undefined;
    a.handle(
      "host/ping",
      () => new Promise<HostIdentity>((resolve) => (answer = resolve)),
    );
    await expect(b.request("host/ping", null)).rejects.toMatchObject({
      code: RPC_ERRORS.timedOut,
    });
    answer(IDENTITY);
    await expect
      .poll(() => anomalies)
      .toEqual([
        "a answered call 1, which is not waiting (it timed out, or was never made)",
      ]);
  });

  it("says a notification nothing hears", async () => {
    const anomalies: string[] = [];
    const { b } = peers(anomalies);
    b.notify("host/hello", IDENTITY);
    await expect
      .poll(() => anomalies)
      .toEqual([
        "b sent the notification host/hello, which nothing here hears",
      ]);
  });
});

describe("RpcPeer", () => {
  it("says a message that is not JSON-RPC, and answers a request whose id is not a number", async () => {
    const { port1, port2 } = new MessageChannel();
    const anomalies: string[] = [];
    new RpcPeer(channelOfPort(electronShaped(port1)), {
      name: "the page",
      anomaly: (text) => anomalies.push(text),
    });
    const answers: unknown[] = [];
    port2.on("message", (message) => answers.push(message));
    port2.postMessage({ hello: true });
    port2.postMessage({ jsonrpc: "2.0", id: "x", method: "host/ping" });
    await expect.poll(() => answers.length).toBe(1);
    expect(anomalies).toEqual([
      'the page sent a message that is not JSON-RPC 2.0: {"hello":true}',
      'the page: a request\'s id is a number, not "x"',
    ]);
    expect(answers[0]).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: {
        code: RPC_ERRORS.invalidRequest,
        message: 'a request\'s id is a number, not "x"',
      },
    });
    port1.close();
  });
});
