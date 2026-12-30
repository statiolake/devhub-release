/**
 * A `ui` part's Worker (`docs/extensions.md`, "The `ui` part runner"): it
 * answers the broker as a part's process does
 * (`extensionHost/parts/runner.ts`).
 */

import { failureText } from "../model/failure.js";
import type { JsonValue } from "../model/jsonValue.js";
import type { PartModule } from "../../../../packages/extension-api/devhub.js";
import * as stdExec from "../../../../packages/extension-api/std/exec/index.js";
import * as stdLog from "../../../../packages/extension-api/std/log/index.js";
import * as stdPages from "../../../../packages/extension-api/std/pages/index.js";
import * as api from "../extensionHost/parts/api.js";
import {
  PROVIDED_REGISTRY,
  providedSource,
} from "../extensionHost/parts/provided.js";
import { servePart } from "../extensionHost/parts/serve.js";
import { PART_CALL_TIMEOUT_MS } from "../ipc/extensionBroker.js";
import { RpcPeer, partOf } from "../ipc/extensionHost.js";
import {
  ONE_BUNDLED_FILE,
  PART_REQUIRE,
  partRequire,
  rewriteApiImports,
  wrapCommonJs,
} from "./moduleSource.js";
import type { FromWorker, ToWorker, UiPartStart } from "./protocol.js";

/** `std/watch` needs Node, so it is not here. */
export const UI_PROVIDED_MODULES: Readonly<Record<string, object>> = {
  "@devhub/api": api,
  "@devhub/api/std/exec": stdExec,
  "@devhub/api/std/log": stdLog,
  "@devhub/api/std/pages": stdPages,
};

/** The Worker's global, as this file uses it (no WebWorker types here). */
interface WorkerScope {
  postMessage(message: FromWorker): void;
  addEventListener(
    type: "message",
    listener: (event: { readonly data: ToWorker }) => void,
  ): void;
  addEventListener(
    type: "unhandledrejection",
    listener: (event: { readonly reason: unknown }) => void,
  ): void;
}

const scope = globalThis as unknown as WorkerScope;

function blobUrl(source: string): string {
  return URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
}

async function loadPart(start: UiPartStart): Promise<Partial<PartModule>> {
  let module: string;
  if (start.format === "commonjs") {
    module = wrapCommonJs(start.source, start.main);
  } else {
    const urls = new Map<string, string>();
    module = rewriteApiImports(
      start.source,
      UI_PROVIDED_MODULES,
      (specifier) => {
        let url = urls.get(specifier);
        if (url === undefined) {
          url = blobUrl(providedSource(specifier, UI_PROVIDED_MODULES));
          urls.set(specifier, url);
        }
        return url;
      },
    );
  }
  let namespace: Record<string, unknown>;
  try {
    namespace = (await import(/* @vite-ignore */ blobUrl(module))) as Record<
      string,
      unknown
    >;
  } catch (failure: unknown) {
    throw new Error(
      `${start.main} could not be loaded (${ONE_BUNDLED_FILE}): ${failureText(failure)}`,
    );
  }
  return (
    start.format === "commonjs" ? namespace["default"] : namespace
  ) as Partial<PartModule>;
}

function run(start: UiPartStart, first: readonly ToWorker[]): void {
  const listeners: ((data: unknown) => void)[] = [];
  const rpc = new RpcPeer(
    {
      post: (data) =>
        scope.postMessage({ kind: "rpc", data: data as JsonValue }),
      listen: (onMessage) => listeners.push(onMessage),
      // The page closes the port, and ends the Worker.
      close: () => scope.postMessage({ kind: "stopped" }),
    },
    {
      name: "the broker",
      anomaly: (said) => console.error(said),
      timeoutMs: PART_CALL_TIMEOUT_MS,
    },
  );
  const deactivate = servePart(rpc, async (init) => {
    if (init.role !== "ui" || init.extension.repository !== start.repository) {
      throw new Error(
        `${partOf("ui", start.repository)} was asked to activate ${partOf(init.role, init.extension.repository)}`,
      );
    }
    return loadPart(start);
  });
  rpc.handle("part/stop", async () => {
    try {
      await deactivate();
    } finally {
      // After the answer has gone: the page then ends this Worker.
      setTimeout(() => scope.postMessage({ kind: "stopped" }), 0);
    }
    return null;
  });
  const receive = (message: ToWorker): void => {
    switch (message.kind) {
      case "ping":
        scope.postMessage({ kind: "pong" });
        return;
      case "rpc":
        for (const listener of listeners) listener(message.data);
        return;
      case "start":
        scope.postMessage({
          kind: "failed",
          reason: "the Worker was started twice",
        });
        return;
    }
  };
  for (const message of first) receive(message);
  scope.addEventListener("message", ({ data }) => receive(data));
}

(globalThis as Record<symbol, unknown>)[PROVIDED_REGISTRY] =
  UI_PROVIDED_MODULES;
(globalThis as Record<symbol, unknown>)[PART_REQUIRE] =
  partRequire(UI_PROVIDED_MODULES);

// A rejection nobody handles ends the part, as it ends a Node process.
scope.addEventListener("unhandledrejection", ({ reason }) => {
  scope.postMessage({
    kind: "failed",
    reason: `a promise was rejected and not handled: ${failureText(reason)}`,
  });
});

/** What came before `start`, kept for it. */
const early: ToWorker[] = [];
let started = false;
scope.addEventListener("message", ({ data }) => {
  if (started) return;
  if (data.kind === "ping") {
    scope.postMessage({ kind: "pong" });
    return;
  }
  if (data.kind !== "start") {
    early.push(data);
    return;
  }
  started = true;
  run(data.start, early.splice(0));
});
