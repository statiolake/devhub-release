import { sharedEnds } from "../../model/lineDiff.js";
import { isRecord } from "../../model/record.js";
import {
  ResponseError,
  SemanticTokensDeltaRequest,
  SemanticTokensRequest,
} from "vscode-languageserver-protocol/node";
import { failureText } from "../../model/failure.js";
import type {
  SemanticTokensAnswer,
  SemanticTokensEdit,
} from "../../model/languageRequests.js";
import {
  AnswerError,
  legendOf,
  semanticTokensOf,
  type SemanticLegend,
} from "./convert.js";

export interface SemanticProvider {
  readonly legend: SemanticLegend;
  readonly delta: boolean;
}

export function semanticProviderOf(
  options: unknown,
): SemanticProvider | undefined {
  const legend = legendOf(options);
  if (legend === undefined || !isRecord(options)) return undefined;
  const full = options["full"];
  return {
    legend,
    delta: isRecord(full) && full["delta"] === true,
  };
}

export function diffTokens(
  previous: readonly number[],
  next: readonly number[],
): SemanticTokensEdit[] {
  const { head: prefix, tail: suffix } = sharedEnds(previous, next);
  if (prefix === previous.length && prefix === next.length) return [];
  return [
    {
      start: prefix,
      deleteCount: previous.length - prefix - suffix,
      data: next.slice(prefix, next.length - suffix),
    },
  ];
}

export function applyServerEdits(
  data: readonly number[],
  edits: unknown,
): number[] {
  if (!Array.isArray(edits))
    throw new AnswerError("semantic token edits that are not a list");
  const sorted = edits
    .map((one: unknown) => {
      if (
        !isRecord(one) ||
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

/**
 * Ids are unique across every server of this process, so a page that names
 * another server's (routing moved, a server restarted, the page reloaded) is
 * answered in full, never with a wrong difference.
 */
let nextId = 0;

interface Held {
  /** The server's `resultId` for `raw`, when it gave one. */
  readonly serverId: string | undefined;
  /** What the server gave, in its legend. */
  readonly raw: readonly number[];
  /**
   * DevHub's id for `encoded`, which the page names back (Monaco's
   * `lastResultId`).
   */
  readonly id: string;
  /** What the page was sent, in DevHub's legend. */
  readonly encoded: readonly number[];
}

export type AskServer = (method: string, params: unknown) => Promise<unknown>;

export class SemanticTokenStore {
  readonly #held = new Map<string, Held>();

  constructor(private readonly log: (line: string) => void) {}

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
    const whole = () => ask(SemanticTokensRequest.method, { textDocument });
    let raw: readonly number[];
    let serverId: string | undefined;
    let result: unknown;
    if (provider.delta && held?.serverId !== undefined) {
      try {
        result = await ask(SemanticTokensDeltaRequest.method, {
          textDocument,
          previousResultId: held.serverId,
        });
      } catch (error) {
        // Refused by the server (an id it no longer holds), not cancelled
        // and not lost with the connection: asked again whole.
        if (!(error instanceof ResponseError) || cancelled()) throw error;
        this.log(
          `semantic tokens: the delta from ${held.serverId} was refused (${failureText(error)}); asked in full`,
        );
        this.#held.delete(uri);
        result = await whole();
      }
    } else {
      result = await whole();
    }
    if (result === null) {
      raw = [];
      serverId = undefined;
    } else if (!isRecord(result)) {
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
    const { data: encoded } = semanticTokensOf({ data: raw }, provider.legend);
    nextId += 1;
    const id = String(nextId);
    this.#held.set(uri, { serverId, raw, id, encoded });
    if (held !== undefined && previousResultId === held.id)
      return {
        kind: "delta",
        resultId: id,
        edits: diffTokens(held.encoded, encoded),
      };
    return { kind: "whole", resultId: id, data: encoded };
  }
}
