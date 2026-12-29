/**
 * Where a conversation's heavy drawing work is done: Markdown parsed to its
 * tree (KaTeX and DevHub's links included, `markdownHast.ts`) and code
 * coloured (Shiki, `colourCode.ts`). Never on the window's thread while it
 * can be elsewhere: the window's one document draws the terminals, the
 * Editor and every conversation, and a parse there is a key the person typed
 * that waits for it (`docs/decisions/window.md`: three conversations
 * streaming put a terminal's key→paint at p50 117 ms with the parse on the
 * thread, 46 ms with it in workers).
 *
 * A pool of two workers (`renderWorker.ts`), each request to the one with
 * less to do; every answer is kept (bounded, oldest out first), so a block
 * drawn again — an answer that finished streaming, a conversation scrolled
 * back to — is drawn from its tree at once. Where no worker can run (vitest's
 * document) the same work is done in place, synchronously, and the drawing
 * is the same.
 *
 * The service is the drawing's to ask (`RenderContext`), not a module's to
 * import: a document of its own — a conversation in a frame of its own one
 * day — brings its own.
 */

import { ANSWERS_KEPT } from "./answersKept";
import type { Root } from "hast";
import { createContext } from "react";
import type { Colouring, GrammarId } from "../highlight";
import { KeptByKey } from "../../../model/keptByKey";
import { markdownToHast, type MarkdownMode } from "./markdownHast";

/** What a worker is asked. */
export type RenderRequest =
  | {
      readonly kind: "markdown";
      readonly source: string;
      readonly mode: MarkdownMode;
    }
  | {
      readonly kind: "colour";
      readonly code: string;
      readonly grammar: GrammarId;
    };

/** A request as it is sent, with the id its answer has. */
export interface RenderAsk {
  readonly id: number;
  readonly request: RenderRequest;
}

/** What it answers, by request id. */
export type RenderAnswer =
  | { readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly id: number; readonly ok: false; readonly error: string };

export interface RenderService {
  /** The tree of `source`, now if it is known, else a promise of it. */
  markdown(source: string, mode: MarkdownMode): Root | Promise<Root>;
  /** `code`'s colouring, now if it is known, else a promise of it. */
  colour(code: string, grammar: GrammarId): Colouring | Promise<Colouring>;
}

/** What the tree of `source` is kept, and waited for, by. */
export function markdownKey(source: string, mode: MarkdownMode): string {
  return `${mode}\0${source}`;
}

/** The same of a colouring. */
export function colourKey(code: string, grammar: GrammarId): string {
  return `${grammar}\0${code}`;
}

/** One worker and what it has been asked and not answered. */
/** What the pool asks of a worker (`renderWorker.ts`). */
type RenderWorker = Pick<Worker, "postMessage" | "addEventListener">;

interface Lane {
  readonly worker: RenderWorker;
  readonly waiting: Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >;
}

/** The two workers, and the answers kept. */
export class WorkerRenderService implements RenderService {
  /** The workers asked: one that failed is not. */
  private lanes: readonly Lane[];
  /** How the last of them failed, once none is left. */
  private failed: Error | undefined;
  private next = 0;
  private readonly trees = new KeptByKey<Root>(ANSWERS_KEPT);
  private readonly colourings = new KeptByKey<Colouring>(ANSWERS_KEPT);
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(makeWorker: () => RenderWorker, size = 2) {
    this.lanes = Array.from({ length: size }, () => {
      const lane: Lane = { worker: makeWorker(), waiting: new Map() };
      lane.worker.addEventListener(
        "message",
        (event: MessageEvent<RenderAnswer>) => {
          const answer = event.data;
          const waiter = lane.waiting.get(answer.id);
          if (waiter === undefined) return;
          lane.waiting.delete(answer.id);
          if (answer.ok) waiter.resolve(answer.value);
          else waiter.reject(new Error(answer.error));
        },
      );
      // A worker that failed to start or threw outside a request: every
      // request it holds fails, said, it is asked nothing more, and none is
      // left waiting for ever.
      lane.worker.addEventListener("error", (event) => {
        const error = new Error(
          `A conversation render worker failed: ${event.message || "it could not start"}`,
        );
        this.lanes = this.lanes.filter((one) => one !== lane);
        this.failed = error;
        for (const waiter of lane.waiting.values()) waiter.reject(error);
        lane.waiting.clear();
      });
      return lane;
    });
  }

  /** One question to the least busy worker; asked again while in flight, the same promise. */
  private ask<T>(
    key: string,
    request: RenderRequest,
    keep: (value: T) => void,
  ): Promise<T> {
    const known = this.inFlight.get(key);
    if (known !== undefined) return known as Promise<T>;
    const lane = this.lanes.reduce<Lane | undefined>(
      (least, one) =>
        least === undefined || one.waiting.size < least.waiting.size
          ? one
          : least,
      undefined,
    );
    if (lane === undefined) return Promise.reject(this.failed!);
    const id = (this.next += 1);
    const answer = new Promise<unknown>((resolve, reject) => {
      lane.waiting.set(id, { resolve, reject });
    })
      .then((value) => {
        keep(value as T);
        return value as T;
      })
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, answer);
    lane.worker.postMessage({ id, request } satisfies RenderAsk);
    return answer;
  }

  markdown(source: string, mode: MarkdownMode): Root | Promise<Root> {
    const key = markdownKey(source, mode);
    return (
      this.trees.get(key) ??
      this.ask<Root>(key, { kind: "markdown", source, mode }, (tree) => {
        this.trees.set(key, tree);
      })
    );
  }

  colour(code: string, grammar: GrammarId): Colouring | Promise<Colouring> {
    const key = colourKey(code, grammar);
    return (
      this.colourings.get(key) ??
      this.ask<Colouring>(
        key,
        { kind: "colour", code, grammar },
        (colouring) => {
          this.colourings.set(key, colouring);
        },
      )
    );
  }
}

/**
 * The same work in place, for a document with no workers: Markdown at once;
 * colouring once its grammar has loaded (`colourCode.ts`).
 */
export class InPlaceRenderService implements RenderService {
  private readonly trees = new KeptByKey<Root>(ANSWERS_KEPT);
  private readonly colourings = new KeptByKey<Colouring>(ANSWERS_KEPT);

  markdown(source: string, mode: MarkdownMode): Root {
    const key = markdownKey(source, mode);
    let tree = this.trees.get(key);
    if (tree === undefined) {
      tree = markdownToHast(source, mode);
      this.trees.set(key, tree);
    }
    return tree;
  }

  colour(code: string, grammar: GrammarId): Colouring | Promise<Colouring> {
    const key = colourKey(code, grammar);
    const kept = this.colourings.get(key);
    if (kept !== undefined) return kept;
    return import("./colourCode").then(async ({ colourCode }) => {
      const colouring = await colourCode(code, grammar);
      this.colourings.set(key, colouring);
      return colouring;
    });
  }
}

/** The window's own: its workers, or in place where none can run. */
export function windowRenderService(): RenderService {
  if (typeof Worker === "undefined") return new InPlaceRenderService();
  return new WorkerRenderService(
    () =>
      new Worker(new URL("./renderWorker.ts", import.meta.url), {
        type: "module",
        name: "conversation-render",
      }),
  );
}

let shared: RenderService | undefined;

/** One per document, made when first asked. */
export function documentRenderService(): RenderService {
  shared ??= windowRenderService();
  return shared;
}

/**
 * The service a drawing asks. Its default is the document's own; a provider
 * gives another (a test, a frame of its own).
 */
export const RenderContext = createContext<RenderService | undefined>(
  undefined,
);
