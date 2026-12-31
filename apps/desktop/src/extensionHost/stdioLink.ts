/**
 * The host's side of a link (`main/terminal/streamLink.ts` is the other): its
 * numbered ports, framed on its own stdin and stdout (`docs/extensions.md`,
 * "Hosts and the one RPC").
 *
 * Pure: the bytes come and go through the two functions it is given, so the
 * tests drive it without a process.
 */

import {
  encodeLinkFrame,
  LinkFrameError,
  LinkFrameReader,
} from "../ipc/frames.js";
import type { RpcChannel, RpcMessage } from "../ipc/extensionHost.js";
import { failureText } from "../model/failure.js";
import { ChannelEnd } from "./channelEnd.js";

export class StdioLink {
  readonly #write: (bytes: Uint8Array) => void;
  readonly #fault: (reason: string) => void;
  readonly #reader = new LinkFrameReader();
  readonly #ends = new Map<number, ChannelEnd>();
  #over = false;

  /**
   * `fault` is told once, when the link breaks; every port is closed by then.
   */
  constructor(
    ports: readonly number[],
    write: (bytes: Uint8Array) => void,
    fault: (reason: string) => void,
  ) {
    this.#write = write;
    this.#fault = fault;
    for (const port of ports) {
      this.#ends.set(port, new ChannelEnd());
    }
  }

  channel(port: number): RpcChannel {
    const end = this.#ends.get(port);
    if (end === undefined) {
      throw new Error(`this link has no port ${String(port)}`);
    }
    return {
      post: (message: RpcMessage) => {
        if (!end.open || this.#over) return;
        this.#write(encodeLinkFrame({ kind: "message", port, message }));
      },
      listen: (onMessage, onClose) => {
        end.listen(onMessage, onClose);
      },
      close: () => {
        if (!end.open) return;
        if (!this.#over) this.#write(encodeLinkFrame({ kind: "end", port }));
        end.closed();
      },
    };
  }

  received(chunk: Uint8Array): void {
    if (this.#over) return;
    let frames;
    try {
      frames = this.#reader.push(chunk);
    } catch (error: unknown) {
      this.#broken(
        error instanceof LinkFrameError ? error.message : failureText(error),
      );
      return;
    }
    for (const frame of frames) {
      const end = this.#ends.get(frame.port);
      if (end === undefined) {
        this.#broken(
          `a frame named port ${String(frame.port)}, which this host does not have`,
        );
        return;
      }
      if (frame.kind === "end") end.closed();
      else end.received(frame.message);
    }
  }

  /** Stdin is over: DevHub let go. A frame cut off by it is said. */
  ended(): void {
    if (this.#over) return;
    const pending = this.#reader.pendingBytes;
    this.#over = true;
    for (const end of this.#ends.values()) end.closed();
    if (pending > 0) {
      this.#fault(
        `stdin ended inside a frame (${String(pending)} bytes of it had come)`,
      );
    }
  }

  #broken(reason: string): void {
    this.#over = true;
    for (const end of this.#ends.values()) end.closed();
    this.#fault(reason);
  }
}
