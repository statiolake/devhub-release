/**
 * The host's side of a link (`StreamRequest.link`, `main/terminal/streamLink.ts`
 * is the other): its numbered ports, framed on its own stdin and stdout by
 * `ipc/frames.ts`.
 *
 * - A message posted on a port here is a frame on stdout; a frame on stdin
 *   is a message on the port it names.
 * - A port closed here sends its `end`; an `end` from DevHub closes the port
 *   here. A frame for a port already closed here crossed its `end`, and is
 *   dropped.
 * - EOF on stdin is DevHub letting go: every port still open closes, and the
 *   host ends (`entry.ts`).
 * - A frame that breaks the rules, or names a port this link does not have,
 *   is a fault: the link is over and says why.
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

interface LinkEnd {
  onMessage: ((message: unknown) => void) | undefined;
  onClose: (() => void) | undefined;
  /** Messages that came before `listen`: a port's queue, as a real port's is. */
  readonly early: unknown[];
  open: boolean;
}

export class StdioLink {
  readonly #write: (bytes: Uint8Array) => void;
  readonly #fault: (reason: string) => void;
  readonly #reader = new LinkFrameReader();
  readonly #ends = new Map<number, LinkEnd>();
  #over = false;

  /**
   * `write` puts bytes on stdout. `fault` is told once, when the link
   * breaks; every port is closed by then.
   */
  constructor(
    ports: readonly number[],
    write: (bytes: Uint8Array) => void,
    fault: (reason: string) => void,
  ) {
    this.#write = write;
    this.#fault = fault;
    for (const port of ports) {
      this.#ends.set(port, {
        onMessage: undefined,
        onClose: undefined,
        early: [],
        open: true,
      });
    }
  }

  /** Port `port` as a channel. */
  channel(port: number): RpcChannel {
    const end = this.#ends.get(port);
    if (end === undefined) {
      throw new Error(`this link has no port ${String(port)}`);
    }
    return {
      post: (message: RpcMessage) => {
        if (!end.open || this.#over) return;
        this.#write(encodeLinkFrame({ port, message }));
      },
      listen: (onMessage, onClose) => {
        end.onMessage = onMessage;
        end.onClose = onClose;
        if (!end.open) {
          onClose();
          return;
        }
        for (const message of end.early.splice(0)) onMessage(message);
      },
      close: () => {
        if (!end.open) return;
        if (!this.#over) this.#write(encodeLinkFrame({ port, end: true }));
        this.#closed(end);
      },
    };
  }

  /** Bytes from stdin. */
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
      if (!end.open) continue;
      if ("end" in frame) {
        this.#closed(end);
      } else if (end.onMessage === undefined) {
        end.early.push(frame.message);
      } else {
        end.onMessage(frame.message);
      }
    }
  }

  /**
   * Stdin is over: DevHub let go. A frame cut off by it is said; every
   * port closes either way.
   */
  ended(): void {
    if (this.#over) return;
    const pending = this.#reader.pendingBytes;
    this.#over = true;
    for (const end of this.#ends.values()) this.#closed(end);
    if (pending > 0) {
      this.#fault(
        `stdin ended inside a frame (${String(pending)} bytes of it had come)`,
      );
    }
  }

  #broken(reason: string): void {
    this.#over = true;
    for (const end of this.#ends.values()) this.#closed(end);
    this.#fault(reason);
  }

  #closed(end: LinkEnd): void {
    if (!end.open) return;
    end.open = false;
    end.early.length = 0;
    end.onClose?.();
  }
}
