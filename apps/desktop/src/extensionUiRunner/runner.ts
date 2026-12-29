/**
 * The UI part runner's page (`docs/extensions.md`, "Hosts and the
 * one RPC"): a hidden, sandboxed renderer with no Node and no network
 * (`UI_RUNNER_CSP`), in which each `ui` part is a dedicated Worker.
 *
 * The page holds each part's port to the broker and relays it to the
 * part's Worker, so that it can say why a Worker ended: one that throws (an
 * uncaught error, an unhandled rejection) or stops answering pings for
 * `hangMs` is terminated alone, and the broker is told (`part/exited`, its
 * `stderr` the reason) before the port closes; the broker restarts the
 * part under the restart rule. A part the broker stopped (`part/stop`) ends
 * the same way with no `part/exited`: when its `deactivate` has ended, or
 * `DEACTIVATE_MS` after it was asked, as a part's process is killed
 * (`extensionHost/parts/processes.ts`).
 */

import { limitLength } from "../model/amounts.js";
import { partOf } from "../ipc/extensionHost.js";
import type { JsonValue } from "../model/jsonValue.js";
import {
  DEACTIVATE_MS,
  type PartExitedParams,
} from "../ipc/extensionBroker.js";
import type {
  FromWorker,
  ToWorker,
  UiPartStart,
  UiRunnerWindowMessage,
} from "./protocol.js";

class PartProcess {
  readonly #start: UiPartStart;
  readonly #port: MessagePort;
  readonly #worker: Worker;
  readonly #timer: ReturnType<typeof setInterval>;
  /** By the clock that stops while the machine sleeps: a Worker cannot answer then. */
  #answered = performance.now();
  /** Set once the broker asked it to stop: what ends it if its `deactivate` does not. */
  #stopping: ReturnType<typeof setTimeout> | undefined;
  #ended = false;

  constructor(start: UiPartStart, port: MessagePort) {
    this.#start = start;
    this.#port = port;
    this.#worker = new Worker(new URL("./worker.js", window.location.href), {
      name: partOf("ui", start.repository),
    });
    this.#send({ kind: "start", start });
    this.#worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      switch (data.kind) {
        case "rpc":
          this.#port.postMessage(data.data);
          return;
        case "pong":
          this.#answered = performance.now();
          return;
        case "stopped":
          this.end(undefined);
          return;
        case "failed":
          this.end(`was terminated: ${data.reason}`);
          return;
      }
    };
    this.#worker.onerror = (event) => {
      event.preventDefault();
      this.end(
        `was terminated: it threw ${event.message}${event.filename === "" ? "" : ` (${event.filename}:${String(event.lineno)})`}`,
      );
    };
    this.#port.onmessage = ({ data }: MessageEvent<JsonValue>) => {
      if (asksToStop(data)) {
        this.#stopping ??= setTimeout(
          () =>
            this.end(
              `was terminated: its deactivate had not ended ${limitLength(DEACTIVATE_MS, "en")} after it was asked to stop`,
            ),
          DEACTIVATE_MS,
        );
      }
      this.#send({ kind: "rpc", data });
    };
    // The broker let go of the part (Chromium's `close` on a port whose
    // other end closed): nothing is left for the Worker to answer.
    this.#port.addEventListener("close", () => this.end(undefined));
    this.#timer = setInterval(
      () => {
        if (performance.now() - this.#answered > start.hangMs) {
          this.end(
            `was terminated: it did not answer for ${limitLength(start.hangMs, "en")}`,
          );
          return;
        }
        this.#send({ kind: "ping" });
      },
      Math.max(50, start.hangMs / 4),
    );
    running.add(this);
  }

  /**
   * Ends the Worker. `reason`, when it did not end as it should, is logged,
   * and said to the broker unless the broker is stopping it.
   */
  end(reason: string | undefined): void {
    if (this.#ended) return;
    this.#ended = true;
    running.delete(this);
    clearInterval(this.#timer);
    clearTimeout(this.#stopping);
    this.#worker.terminate();
    if (reason !== undefined) {
      console.error(`${partOf("ui", this.#start.repository)} ${reason}`);
    }
    if (reason !== undefined && this.#stopping === undefined) {
      const params: PartExitedParams = {
        repository: this.#start.repository,
        role: "ui",
        code: null,
        signal: null,
        stderr: reason,
      };
      this.#port.postMessage({ jsonrpc: "2.0", method: "part/exited", params });
    }
    this.#port.close();
  }

  #send(message: ToWorker): void {
    this.#worker.postMessage(message);
  }
}

/** Whether what the broker sent a part is its `part/stop`. */
function asksToStop(data: JsonValue): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    "method" in data &&
    data.method === "part/stop"
  );
}

const running = new Set<PartProcess>();

window.addEventListener(
  "message",
  (event: MessageEvent<UiRunnerWindowMessage>) => {
    if (event.origin !== window.location.origin) return;
    const message = event.data;
    if (message.devhubUiRunner === "part") {
      const port = event.ports[0];
      if (port === undefined) {
        console.error(
          `${partOf("ui", message.start.repository)} came with no port`,
        );
        return;
      }
      new PartProcess(message.start, port);
    } else if (message.devhubUiRunner === "endAll") {
      for (const part of [...running]) {
        part.end(`ended with the UI host: ${message.reason}`);
      }
    }
  },
);
