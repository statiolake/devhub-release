/**
 * The extension host program (`out/extension-host/host.js`, one bundled
 * file, `scripts/build-extension-host.mjs`): its roles from its arguments,
 * and its ports from where it was started.
 *
 * - `--ui`: the UI host, an Electron utility process on this Mac. Its ports
 *   come on its parent port, each with who is at the other end
 *   (`UiHostConnect`); the first is main's.
 * - `--machine`, `--toolchain` (or both), with `--workspace=<id>`: a
 *   Workspace's host, started by main through the place's `nodeProgram` and
 *   `spawnStream`. Its ports are a link on its own stdin and stdout
 *   (`HOST_LINK_PORTS`); EOF on stdin is DevHub letting go, and it ends.
 *
 * It imports neither `electron` nor `main/` (`purity.test.ts`): the same
 * file runs under Electron as Node here, the delivered Node on a host, and
 * in a container.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  type HostLogLevel,
  channelOfPort,
  describePeer,
  HOST_LINK_PORTS,
  RpcPeer,
  type EventPort,
  type HostPeer,
  type UiHostConnect,
} from "../ipc/extensionHost.js";
import { failureText, failureStack } from "../model/failure.js";
import { parseHostArguments } from "./args.js";
import { Broker } from "./broker/broker.js";
import { PartProcesses } from "./parts/processes.js";
import { runPart } from "./parts/runner.js";
import { ExtensionHost, localChannels } from "./host.js";
import { WriteGate } from "./lsp/writeGate.js";
import { StdioLink } from "./stdioLink.js";

// On a link host stdout is the frames, and one stray line breaks every
// port: whatever logs goes to stderr instead, first of all.
const toStderr = (...words: unknown[]): void => {
  console.error(...words);
};
console.log = toStderr;
console.info = toStderr;
console.debug = toStderr;

// Electron as Node is how this Mac starts the host; what the host starts
// (a language server, a part's Node) is not Electron's to run as Node.
delete process.env["ELECTRON_RUN_AS_NODE"];

/** Electron's `process.parentPort` in a utility process, as the UI host uses it. */
interface ParentPort {
  on(
    event: "message",
    listener: (event: {
      readonly data: unknown;
      readonly ports: readonly EventPort[];
    }) => void,
  ): unknown;
}

function main(): void {
  const parsed = parseHostArguments(process.argv.slice(2));
  if (parsed.kind === "refused") {
    process.stderr.write(`extension host: ${parsed.reason}\n`);
    process.exit(2);
  }
  process.on("uncaughtException", (error) => {
    process.stderr.write(`extension host: ${failureStack(error)}\n`);
    process.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    process.stderr.write(
      `extension host: a promise failed and nothing heard it: ${failureStack(reason)}\n`,
    );
    process.exit(1);
  });

  if (parsed.kind === "part") {
    runPart();
    return;
  }

  // The UI host's broker, or a link host's parts: each takes its ports'
  // peers as they connect.
  let log: (level: HostLogLevel, text: string) => void = () => undefined;
  const broker =
    parsed.kind === "ui"
      ? new Broker({ now: () => performance.now(), log: (l, t) => log(l, t) })
      : undefined;
  const parts =
    parsed.kind === "link"
      ? new PartProcesses({
          hostProgram: process.argv[1] ?? "",
          execPath: process.execPath,
          electron: process.versions["electron"] !== undefined,
          environment: process.env,
          log: (l, t) => log(l, t),
        })
      : undefined;
  // A link host's stdout is the way out of every server's volume: while
  // it is full, the servers' stdout is not read (`WriteGate`). The UI
  // host's ports have no such signal.
  const stdout = new WriteGate();
  process.stdout.on("drain", () => stdout.drained());
  const host = new ExtensionHost({
    roles: parsed.kind === "ui" ? ["ui"] : parsed.roles,
    ...(parsed.kind === "ui" ? {} : { outbound: stdout }),
    pid: process.pid,
    node: process.version,
    // This file, the bundle (`__filename`: it is CommonJS): the build it is.
    digest: createHash("sha256").update(readFileSync(__filename)).digest("hex"),
    now: () => performance.now(),
    stderr: (line) => process.stderr.write(`${line}\n`),
    ...(broker === undefined
      ? {}
      : { redact: (text: string) => broker.redactions.masked(text) }),
    attach: (peer, rpc, place) => {
      if (parts !== undefined) {
        if (peer.kind === "ui") parts.attachBroker(rpc);
        return;
      }
      broker?.attach(peer, rpc, place);
    },
  });
  log = (level, text) => host.log(level, text);
  // However it ends, its servers end with it.
  process.on("exit", () => host.endServers());

  if (parsed.kind === "ui") {
    // The `ui` parts' servers are this process's own: the broker
    // reaches its LSP client over an in-process port.
    if (broker !== undefined) {
      const [lsp, brokers] = localChannels();
      host.connectBroker(lsp);
      broker.attachUiServers(
        new RpcPeer(brokers, {
          name: "the UI host's language servers",
          anomaly: (text) => host.log("warn", text),
        }),
      );
    }
    const parentPort = (process as unknown as { parentPort?: ParentPort })
      .parentPort;
    if (parentPort === undefined) {
      process.stderr.write(
        "extension host: --ui runs as an Electron utility process, and this is not one\n",
      );
      process.exit(2);
    }
    parentPort.on("message", ({ data, ports }) => {
      const connect = data as UiHostConnect;
      const port = ports[0];
      if (connect.type !== "connect" || port === undefined) {
        host.log(
          "error",
          `main sent the UI host something that is not a port to connect: ${JSON.stringify(data)}`,
        );
        return;
      }
      host.connect(connect.peer, channelOfPort(port), connect.place);
    });
    return;
  }

  const { roles, workspace } = parsed;
  const link = new StdioLink(
    Object.values(HOST_LINK_PORTS),
    (bytes) => {
      if (!process.stdout.write(bytes)) stdout.full();
    },
    (reason) => {
      process.stderr.write(`extension host: the link broke: ${reason}\n`);
      process.exit(1);
    },
  );
  const peers: Record<keyof typeof HOST_LINK_PORTS, HostPeer> = {
    main: { kind: "main" },
    page: { kind: "page", workspace },
    ui: { kind: "ui" },
  };
  for (const [name, number] of Object.entries(HOST_LINK_PORTS)) {
    host.connect(
      peers[name as keyof typeof HOST_LINK_PORTS],
      link.channel(number),
    );
  }
  host.log(
    "info",
    `${describePeer({ kind: "host", workspace, roles })} started`,
  );
  process.stdout.on("error", (error) => {
    // EPIPE: the far end of stdout is gone, which is DevHub letting go.
    process.stderr.write(`extension host: stdout: ${failureText(error)}\n`);
    process.exit(0);
  });
  process.stdin.on("data", (chunk: Uint8Array) => link.received(chunk));
  // DevHub ending the host's process group (a page closed, `:restart`):
  // each part's deactivate first, as at EOF. The parts are in groups of
  // their own, so the signal reaches only the host.
  process.on("SIGTERM", () => {
    void (parts?.stopAll() ?? Promise.resolve()).finally(() => process.exit(0));
  });
  process.stdin.on("end", () => {
    // DevHub let go (or its `ssh`/`docker exec` dropped): end the
    // parts and the servers (on `exit` below), and exit.
    link.ended();
    // Each part's deactivate, and its kill 5 s later, before the host goes.
    void (parts?.stopAll() ?? Promise.resolve()).finally(() => process.exit(0));
  });
}

main();
