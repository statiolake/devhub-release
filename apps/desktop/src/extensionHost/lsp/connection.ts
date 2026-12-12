/**
 * One language server's JSON-RPC: Microsoft's `vscode-jsonrpc` over the
 * server's stdin and stdout (`StreamMessageReader`/`StreamMessageWriter`,
 * `createMessageConnection`), with what DevHub needs of it on top
 * (`docs/editor-extensions.md`, "Microsoft's wire, DevHub's client"):
 *
 * - **A server's death** fails every call waiting with `LSP_GONE` and
 *   `"<why> before it answered <method>"`, and a call or notification after
 *   it is refused (a call) or dropped (a notification), never thrown.
 * - **Anomalies are said**: a request nothing here answers (refused with
 *   MethodNotFound), a notification nothing hears (but `$/`, which LSP lets a
 *   client ignore), a write that failed, and whatever the library's logger
 *   says. Stdout that is not LSP ends the server (`notLsp`).
 * - **Handlers get the params as sent** (one star handler each way, so a
 *   request without params is not handed a cancellation token instead).
 * - **Cancellation** is the library's: a request's `CancellationToken`
 *   sends `$/cancelRequest` when it is cancelled.
 * - **The one recording point** of the LSP trace (`trace.ts`): each
 *   message as it is read from stdout or written to stdin, whatever sent
 *   or answers it (DevHub, the library, a part).
 */

import type { Readable, Writable } from "node:stream";
import {
  CancellationTokenSource,
  ConnectionError,
  createMessageConnection,
  ErrorCodes,
  ParameterStructures,
  ResponseError,
  StreamMessageReader,
  StreamMessageWriter,
  type CancellationToken,
  type DataCallback,
  type Disposable,
  type Message,
  type MessageConnection,
} from "vscode-jsonrpc/node";

import type { TraceSink } from "./trace.js";

export { CancellationTokenSource, ResponseError };
export type { CancellationToken };

type Json = unknown;

/** DevHub's error code: the server went away before it answered. */
export const LSP_GONE = -32099;

type RequestHandler = (params: Json) => Json | Promise<Json>;

export interface LspConnectionOptions {
  /** The server's stdout. */
  readonly input: Readable;
  /** The server's stdin. */
  readonly output: Writable;
  /** Something the server sent that is not LSP, or answers nothing: said. */
  readonly anomaly: (text: string) => void;
  /** A request the server sent that nothing here answers: said, and refused. */
  readonly unhandled: (method: string) => void;
  /** Its stdout cannot be read as LSP: the server is ended. */
  readonly notLsp: (why: string) => void;
  /** Where each message is recorded as it is read or written (`trace.ts`). */
  readonly trace?: TraceSink;
}

/** The server's stdout, each message recorded as it is read. */
class TracedReader extends StreamMessageReader {
  readonly #trace: TraceSink;

  constructor(input: Readable, trace: TraceSink) {
    super(input);
    this.#trace = trace;
  }

  override listen(callback: DataCallback): Disposable {
    return super.listen((message) => {
      this.#trace.message("in", message);
      callback(message);
    });
  }
}

/** The server's stdin, each message recorded as it is written. */
class TracedWriter extends StreamMessageWriter {
  readonly #trace: TraceSink;

  constructor(output: Writable, trace: TraceSink) {
    super(output);
    this.#trace = trace;
  }

  override write(message: Message): Promise<void> {
    this.#trace.message("out", message);
    return super.write(message);
  }
}

/** The arguments `vscode-jsonrpc` sends `params` with, exactly as given. */
function paramsArgs(params: Json): unknown[] {
  if (params === null || params === undefined) return [];
  if (Array.isArray(params)) return [ParameterStructures.byPosition, ...params];
  if (typeof params === "object") return [ParameterStructures.byName, params];
  return [params];
}

/** One server's JSON-RPC, both ways. */
export class LspConnection {
  readonly #options: LspConnectionOptions;
  readonly #connection: MessageConnection;
  readonly #requests = new Map<string, RequestHandler>();
  readonly #notifications = new Map<string, (params: Json) => void>();
  #otherNotification: (method: string, params: Json) => boolean = () => false;
  #otherRequest: (method: string, params: Json) => Promise<Json> | undefined =
    () => undefined;
  readonly #pending = new Set<{
    readonly method: string;
    readonly reject: (error: Error) => void;
  }>();
  #over = false;

  constructor(options: LspConnectionOptions) {
    this.#options = options;
    const trace = options.trace;
    const reader =
      trace === undefined
        ? new StreamMessageReader(options.input)
        : new TracedReader(options.input, trace);
    const writer =
      trace === undefined
        ? new StreamMessageWriter(options.output)
        : new TracedWriter(options.output, trace);
    reader.onError((error) => {
      if (!this.#over) options.notLsp(error.message);
    });
    writer.onError(([error]) => {
      if (!this.#over) options.anomaly(`a write failed: ${error.message}`);
    });
    const said = (message: string): void => {
      if (!this.#over) options.anomaly(message);
    };
    this.#connection = createMessageConnection(reader, writer, {
      error: said,
      warn: said,
      info: said,
      log: said,
    });
    this.#connection.onRequest((method, params) =>
      this.#answer(method, params),
    );
    this.#connection.onNotification((method, params) => {
      const listener = this.#notifications.get(method);
      // `$/` notifications a client may ignore (LSP's rule); any other
      // unheard one is said.
      if (listener !== undefined) listener(params ?? null);
      else if (this.#otherNotification(method, params ?? null)) return;
      else if (!method.startsWith("$/"))
        said(`the notification ${method}, which nothing here hears`);
    });
    // `$/progress` the library takes for its own; a token of the server's
    // is "unhandled" there, and heard here.
    this.#connection.onUnhandledProgress((params) => {
      this.#notifications.get("$/progress")?.(params);
    });
    this.#connection.listen();
  }

  get over(): boolean {
    return this.#over;
  }

  /** Answer the server's request `method`. A handler that throws answers with its message. */
  onRequest(method: string, handler: RequestHandler): void {
    this.#requests.set(method, handler);
  }

  onNotification(method: string, listener: (params: Json) => void): void {
    this.#notifications.set(method, listener);
  }

  /**
   * What hears a notification and answers a request no handler here takes
   * (a part's): `false` and `undefined` when it does not.
   */
  onOther(
    notification: (method: string, params: Json) => boolean,
    request: (method: string, params: Json) => Promise<Json> | undefined,
  ): void {
    this.#otherNotification = notification;
    this.#otherRequest = request;
  }

  /** Ask the server; cancelling `token` sends `$/cancelRequest`. */
  request(
    method: string,
    params: Json,
    token?: CancellationToken,
  ): Promise<Json> {
    if (this.#over)
      return Promise.reject(
        new ResponseError(LSP_GONE, `the server had ended before ${method}`),
      );
    return new Promise<Json>((resolve, reject) => {
      const call = { method, reject };
      this.#pending.add(call);
      const failed = (failure: unknown): void => {
        // The library closed with the server's pipes, which can come before
        // its exit: the call waits for `end`, and fails as the did.
        if (failure instanceof ConnectionError) return;
        if (this.#pending.delete(call))
          reject(
            failure instanceof Error ? failure : new Error(String(failure)),
          );
      };
      let sent: Promise<Json>;
      try {
        sent = this.#connection.sendRequest<Json>(
          method,
          ...paramsArgs(params),
          ...(token ? [token] : []),
        );
      } catch (failure: unknown) {
        failed(failure);
        return;
      }
      sent.then((result) => {
        if (this.#pending.delete(call)) resolve(result ?? null);
      }, failed);
    });
  }

  /** Resolves once it is written (or could not be: said), never rejecting. */
  notify(method: string, params: Json): Promise<void> {
    if (this.#over) return Promise.resolve();
    const said = (failure: unknown): void => {
      if (!this.#over)
        this.#options.anomaly(
          `${method} could not be sent: ${failure instanceof Error ? failure.message : String(failure)}`,
        );
    };
    try {
      return this.#connection
        .sendNotification(method, ...paramsArgs(params))
        .catch(said);
    } catch (failure: unknown) {
      // Closed with the server's pipes, before its exit.
      said(failure);
      return Promise.resolve();
    }
  }

  /** The server is gone: every call waiting fails with `why`. */
  end(why: string): void {
    if (this.#over) return;
    this.#over = true;
    for (const call of [...this.#pending]) {
      this.#pending.delete(call);
      call.reject(
        new ResponseError(LSP_GONE, `${why} before it answered ${call.method}`),
      );
    }
    this.#connection.dispose();
  }

  async #answer(method: string, params: Json): Promise<Json> {
    const handler = this.#requests.get(method);
    const answer =
      handler === undefined
        ? this.#otherRequest(method, params ?? null)
        : undefined;
    if (handler === undefined && answer === undefined) {
      this.#options.unhandled(method);
      throw new ResponseError(
        ErrorCodes.MethodNotFound,
        `DevHub does not answer ${method}`,
      );
    }
    try {
      return (await (answer ?? handler!(params ?? null))) ?? null;
    } catch (failure: unknown) {
      if (failure instanceof ResponseError) throw failure;
      throw new ResponseError(
        ErrorCodes.InternalError,
        failure instanceof Error ? failure.message : String(failure),
      );
    }
  }
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
