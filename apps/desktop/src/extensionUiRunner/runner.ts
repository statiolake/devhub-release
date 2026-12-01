/**
 * The UI part runner's page (`docs/editor-extensions.md`, "Hosts and the
 * one RPC"; XT4): a hidden, sandboxed renderer with no Node and no network
 * (`UI_RUNNER_CSP`), in which each `ui` part is a dedicated Worker.
 *
 * The page holds each part's port to the broker and relays it to the
 * part's Worker, so that it can say why a Worker ended: one that throws (an
 * uncaught error, an unhandled rejection) or stops answering pings for
 * `hangMs` is terminated alone, and the broker is told (`part/exited`, its
 * `stderr` the reason) before the port closes; the broker restarts the
 * part under the restart rule. A part the broker stopped (`part/stop`)
 * ends the same way, with no `part/exited`.
 */

import type { PartExitedParams } from "../ipc/extensionBroker.js";
import type { JsonValue } from "../ipc/extensionHost.js";
import type {
  FromWorker,
  ToWorker,
  UiPartStart,
  UiRunnerWindowMessage,
} from "./protocol.js";

class RunningPart {
  readonly #start: UiPartStart;
  readonly #port: MessagePort;
  readonly #worker: Worker;
  readonly #timer: ReturnType<typeof setInterval>;
  #answered = Date.now();
  #ended = false;

  constructor(start: UiPartStart, port: MessagePort) {
    this.#start = start;
    this.#port = port;
    this.#worker = new Worker(new URL("./worker.js", window.location.href), {
      name: `ui part of ${start.repository}`,
    });
    this.#send({ kind: "start", start });
    this.#worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      switch (data.kind) {
        case "rpc":
          this.#port.postMessage(data.data);
          return;
        case "pong":
          this.#answered = Date.now();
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
    this.#port.onmessage = ({ data }: MessageEvent<JsonValue>) =>
      this.#send({ kind: "rpc", data });
    // The broker let go of the part (Chromium's `close` on a port whose
    // other end closed): nothing is left for the Worker to answer.
    this.#port.addEventListener("close", () => this.end(undefined));
    this.#timer = setInterval(
      () => {
        if (Date.now() - this.#answered > start.hangMs) {
          this.end(
            `was terminated: it did not answer for ${String(start.hangMs / 1000)} s`,
          );
          return;
        }
        this.#send({ kind: "ping" });
      },
      Math.max(50, start.hangMs / 4),
    );
    running.add(this);
  }

  /** Ends the Worker: `reason` is said to the broker, unless it was stopped. */
  end(reason: string | undefined): void {
    if (this.#ended) return;
    this.#ended = true;
    running.delete(this);
    clearInterval(this.#timer);
    this.#worker.terminate();
    if (reason !== undefined) {
      const params: PartExitedParams = {
        extension: this.#start.repository,
        role: "ui",
        code: null,
        signal: null,
        stderr: reason,
      };
      this.#port.postMessage({ jsonrpc: "2.0", method: "part/exited", params });
      console.error(`the ui part of ${this.#start.repository} ${reason}`);
    }
    this.#port.close();
  }

  #send(message: ToWorker): void {
    this.#worker.postMessage(message);
  }
}

const running = new Set<RunningPart>();

window.addEventListener(
  "message",
  (event: MessageEvent<UiRunnerWindowMessage>) => {
    if (event.origin !== window.location.origin) return;
    const message = event.data;
    if (message.devhubUiRunner === "part") {
      const port = event.ports[0];
      if (port === undefined) {
        console.error(
          `the ui part of ${message.start.repository} came with no port`,
        );
        return;
      }
      new RunningPart(message.start, port);
    } else if (message.devhubUiRunner === "endAll") {
      for (const part of [...running]) {
        part.end(`ended with the UI host: ${message.reason}`);
      }
    }
  },
);
