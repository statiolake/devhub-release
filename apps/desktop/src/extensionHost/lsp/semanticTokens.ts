/**
 * Semantic tokens between a server and the page, compactly
 * (`docs/editor-extensions.md`, "As built (LS12)").
 *
 * A server's tokens are re-encoded into DevHub's legend (`semanticTokensOf`,
 * dropping types the legend lacks and rewriting the next token's deltas), so
 * the indices of a server's `full/delta` edits are not the indices of what
 * the page holds. The store keeps, per document, what the server last gave
 * (its `resultId` and its data, in its legend) and what the page was last
 * sent (DevHub's `resultId` and the re-encoded data):
 *
 * - **Server → host.** A server whose provider says `full: { delta: true }`
 *   is asked `textDocument/semanticTokens/full/delta` with its last
 *   `resultId`, and its edits are applied to its last data; one that
 *   answers in full, or offers no delta, gives its data whole. A delta the
 *   server refuses is asked again in full, once, and logged.
 * - **Host → page.** The page names the `resultId` it holds (Monaco's
 *   `lastResultId`). When it is the one the store last sent for that
 *   document, the answer is the difference (`diffTokens`: one edit, the
 *   common prefix and suffix kept) — after a keystroke, a few integers
 *   where the whole file's tokens used to cross; else it is the data whole.
 *
 * Result ids are unique across every server of this process, so a page
 * that names another server's id (routing moved, a server restarted, the
 * page reloaded) is answered in full, never with a wrong difference.
 */

import { ResponseError } from "vscode-languageserver-protocol/node";
import { isObject } from "./connection.js";
import {
  AnswerError,
  legendOf,
  semanticTokensOf,
  type SemanticLegend,
} from "./convert.js";

type Json = unknown;

/** What a server's semantic tokens provider offers, from its options. */
export interface SemanticProvider {
  readonly legend: SemanticLegend;
  /** `full` is asked: `full: true` or `full: {…}`. */
  readonly full: boolean;
  /** `full: { delta: true }`: `full/delta` is asked with the last id. */
  readonly delta: boolean;
  /** `range`: the viewport is asked while the whole is not there yet. */
  readonly range: boolean;
}

/** A provider from a capability's or a registration's options; none without a legend. */
export function semanticProviderOf(
  options: Json,
): SemanticProvider | undefined {
  const legend = legendOf(options);
  if (legend === undefined || !isObject(options)) return undefined;
  const full = options["full"];
  const range = options["range"];
  return {
    legend,
    full: full === true || isObject(full),
    delta: isObject(full) && full["delta"] === true,
    range: range === true || isObject(range),
  };
}

/** One edit of a token array: `deleteCount` integers at `start` replaced by `data`. */
export interface TokenEdit {
  readonly start: number;
  readonly deleteCount: number;
  readonly data: readonly number[];
}

/**
 * The page's answer: the data whole, or the edits from the id it named —
 * the core's `SemanticTokensAnswer` (`editor/core/languageFeatures.ts`), as
 * it crosses.
 */
export type SemanticTokensAnswer =
  | { readonly resultId: string; readonly data: readonly number[] }
  | { readonly resultId: string; readonly edits: readonly TokenEdit[] };

/** `next` as edits of `previous`: none when equal, else one, between their common prefix and suffix. */
export function diffTokens(
  previous: readonly number[],
  next: readonly number[],
): TokenEdit[] {
  const shorter = Math.min(previous.length, next.length);
  let prefix = 0;
  while (prefix < shorter && previous[prefix] === next[prefix]) prefix += 1;
  if (prefix === previous.length && prefix === next.length) return [];
  let suffix = 0;
  while (
    suffix < shorter - prefix &&
    previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]
  )
    suffix += 1;
  return [
    {
      start: prefix,
      deleteCount: previous.length - prefix - suffix,
      data: next.slice(prefix, next.length - suffix),
    },
  ];
}

/** A server's `SemanticTokensEdit[]` applied to its last data. */
export function applyServerEdits(
  data: readonly number[],
  edits: Json,
): number[] {
  if (!Array.isArray(edits))
    throw new AnswerError("semantic token edits that are not a list");
  const sorted = edits
    .map((one: Json) => {
      if (
        !isObject(one) ||
        typeof one["start"] !== "number" ||
        typeof one["deleteCount"] !== "number" ||
        (one["data"] !== undefined && !Array.isArray(one["data"]))
      )
        throw new AnswerError("a semantic token edit that is not LSP's");
      return {
        start: one["start"],
        deleteCount: one["deleteCount"],
        data: (one["data"] ?? []) as number[],
      };
    })
    .sort((a, b) => a.start - b.start);
  const out: number[] = [];
  let at = 0;
  for (const edit of sorted) {
    if (edit.start < at || edit.start + edit.deleteCount > data.length)
      throw new AnswerError(
        "semantic token edits that overlap or pass the end of the last data",
      );
    for (let i = at; i < edit.start; i++) out.push(data[i]!);
    for (const n of edit.data) out.push(n);
    at = edit.start + edit.deleteCount;
  }
  for (let i = at; i < data.length; i++) out.push(data[i]!);
  return out;
}

/** Ids unique across every store of this process. */
let nextId = 0;

interface Held {
  /** The server's `resultId` for `raw`, when it gave one. */
  readonly serverId: string | undefined;
  /** What the server gave, in its legend. */
  readonly raw: readonly number[];
  /** DevHub's id for `encoded`, which the page names back. */
  readonly id: string;
  /** What the page was sent, in DevHub's legend. */
  readonly encoded: readonly number[];
}

/** One server's ask: the method, its params, the answer (cancellable by the caller). */
export type AskServer = (method: string, params: Json) => Promise<Json>;

/** One server's documents' last tokens. */
export class SemanticTokenStore {
  readonly #held = new Map<string, Held>();

  constructor(private readonly log: (line: string) => void) {}

  /** A document closed: what was held for it goes. */
  forget(uri: string): void {
    this.#held.delete(uri);
  }

  /** The server stopped or restarted: its ids mean nothing any more. */
  clear(): void {
    this.#held.clear();
  }

  /** How many documents are held (tests). */
  get size(): number {
    return this.#held.size;
  }

  /**
   * The document's tokens for the page, which holds `previousResultId`
   * (Monaco's `lastResultId`), if any.
   */
  async full(
    uri: string,
    previousResultId: string | undefined,
    provider: SemanticProvider,
    ask: AskServer,
    /** Whether the page has stopped waiting (an answer it cancelled is no refusal). */
    cancelled: () => boolean,
  ): Promise<SemanticTokensAnswer> {
    const held = this.#held.get(uri);
    const textDocument = { uri };
    let raw: readonly number[];
    let serverId: string | undefined;
    let result: Json;
    if (provider.delta && held?.serverId !== undefined) {
      try {
        result = await ask("textDocument/semanticTokens/full/delta", {
          textDocument,
          previousResultId: held.serverId,
        });
      } catch (error) {
        // Refused by the server (an id it no longer holds), not cancelled
        // and not lost with the connection: asked again whole.
        if (!(error instanceof ResponseError) || cancelled()) throw error;
        this.log(
          `semantic tokens: the delta from ${held.serverId} was refused (${error instanceof Error ? error.message : String(error)}); asked in full`,
        );
        this.#held.delete(uri);
        result = await ask("textDocument/semanticTokens/full", {
          textDocument,
        });
      }
    } else {
      result = await ask("textDocument/semanticTokens/full", { textDocument });
    }
    if (result === null) {
      raw = [];
      serverId = undefined;
    } else if (!isObject(result)) {
      throw new AnswerError("semantic tokens that are not LSP's");
    } else {
      serverId =
        typeof result["resultId"] === "string" ? result["resultId"] : undefined;
      if (Array.isArray(result["edits"])) {
        if (held === undefined)
          throw new AnswerError("semantic token edits with nothing to edit");
        raw = applyServerEdits(held.raw, result["edits"]);
      } else if (Array.isArray(result["data"])) {
        raw = result["data"] as number[];
      } else {
        throw new AnswerError("semantic tokens with neither data nor edits");
      }
    }
    const encoded = (
      semanticTokensOf({ data: raw }, provider.legend) as { data: number[] }
    ).data;
    nextId += 1;
    const id = String(nextId);
    this.#held.set(uri, { serverId, raw, id, encoded });
    if (held !== undefined && previousResultId === held.id)
      return { resultId: id, edits: diffTokens(held.encoded, encoded) };
    return { resultId: id, data: encoded };
  }
}
