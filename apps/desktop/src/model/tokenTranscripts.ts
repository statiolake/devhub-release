/**
 * The token usage in Claude's and Codex's transcripts, line by line.
 *
 * Each CLI writes its own JSONL, and both say a request's usage more than once:
 *
 * - **Claude** (`<config>/projects/<cwd>/<session>.jsonl`, and a subagent's
 *   own file under `<session>/subagents/agent-<id>.jsonl`) writes one
 *   `assistant` line per content block of a response, every one of them with
 *   the whole response's `message.usage`. So a request is its `message.id`
 *   (else its `requestId`, else the line's `uuid`), and its usage is the
 *   largest of each count across its lines — a stream that wrote an early
 *   block with a smaller `output_tokens` is not counted twice nor short. A
 *   resumed or forked session's file copies the earlier lines with their ids,
 *   so the id is kept across files too (`main/tokenUsage/usageStore.ts`). Lines marked
 *   `isSidechain` (a subagent's, written inline by older versions, or in its
 *   own file) are the subagent's. `<synthetic>` lines, which no request
 *   made, carry no usage.
 * - **Codex** (`<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*-<thread>.jsonl`)
 *   writes `event_msg` lines of type `token_count`, each with the thread's
 *   running total and the last request's usage — and writes it again when
 *   only the rate limits changed. So a request is the thread and the running
 *   total it brought the thread to: one key per new total, a repeat is the
 *   same key. Codex's `input_tokens` includes its `cached_input_tokens`;
 *   here input is the uncached part. Codex has no cache writes. The model is
 *   the latest `turn_context`'s.
 *
 * Pure: text in, usage out. What a file has been read up to is the caller's.
 */

import { finiteNumber } from "./jsonValue.js";
import { isOneOf } from "./oneOf.js";
import { momentIn } from "./clockTime.js";
import { asRecord } from "./record.js";
import { allTokens, type TokenCounts } from "./tokenPrices.js";
import type { UsageEvent } from "./tokenRequest.js";

/** What a message Claude Code wrote itself (an error, an interruption) names as its model. */
export const SYNTHETIC_MODEL = "<synthetic>";

/** The model of a request Codex named none for. */
export const CODEX_MODEL_UNSAID = "codex";

/** One request of Codex's: the thread, and the running total it brought it to. */
export function codexRequestKey(thread: string, total: number): string {
  return `${thread}:${String(total)}`;
}

/** A request's counts as Codex says them: its input includes what was cached, and it has no cache writes. */
export function codexCounts(said: {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
}): TokenCounts {
  return {
    input: Math.max(0, said.inputTokens - said.cachedInputTokens),
    output: said.outputTokens,
    cacheRead: said.cachedInputTokens,
    cacheWrite5m: 0,
    cacheWrite1h: 0,
  };
}

/** The CLIs whose transcripts say what tokens they used. */
const TOKEN_CLIS = ["claude", "codex"] as const;
export type TokenCli = (typeof TOKEN_CLIS)[number];

/** Whether the CLI of `kind` keeps transcripts tokens are counted from. */
export function isTokenCli(kind: string): kind is TokenCli {
  return isOneOf(TOKEN_CLIS, kind);
}

/** What a file's lines say besides usage, kept with how far it was read. */
export interface TranscriptState {
  /** The folder the CLI ran in, from the first line that says it. */
  readonly cwd?: string;
  /** Claude's `sessionId`, Codex's thread id. */
  readonly session?: string;
  /** Codex: the model of the latest `turn_context`. */
  readonly model?: string;
  /** A line longer than a read was being passed over: skip to its end. */
  readonly skipToLine?: true;
}

const count = (value: unknown): number =>
  Math.max(0, Math.floor(finiteNumber(value) ?? 0));

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

function parse(line: string): Record<string, unknown> | undefined {
  if (line.length === 0 || line.charCodeAt(0) !== 123) return undefined;
  try {
    return asRecord(JSON.parse(line));
  } catch {
    // A line cut short or not JSON says nothing about usage.
    return undefined;
  }
}

/**
 * What Claude calls each count of a `usage`. A conversation reads them
 * strictly, off a live line (`claude/decode.ts`); a transcript's are counted
 * as far as they can be read (`claudeCounts`).
 */
export const CLAUDE_USAGE = {
  input: "input_tokens",
  output: "output_tokens",
  cacheRead: "cache_read_input_tokens",
  cacheWrite: "cache_creation_input_tokens",
  /** The write's split by how long it is kept: an object of the two below. */
  split: "cache_creation",
  write5m: "ephemeral_5m_input_tokens",
  write1h: "ephemeral_1h_input_tokens",
} as const;

/** Claude's `message.usage`, as counts. */
export function claudeCounts(usage: Record<string, unknown>): TokenCounts {
  const write = count(usage[CLAUDE_USAGE.cacheWrite]);
  const split = asRecord(usage[CLAUDE_USAGE.split]);
  const write1h = split ? count(split[CLAUDE_USAGE.write1h]) : 0;
  // The split, when given, says which TTL; what it does not account for is
  // the default, five minutes.
  const write5m = split
    ? Math.max(count(split[CLAUDE_USAGE.write5m]), write - write1h)
    : write;
  return {
    input: count(usage[CLAUDE_USAGE.input]),
    output: count(usage[CLAUDE_USAGE.output]),
    cacheRead: count(usage[CLAUDE_USAGE.cacheRead]),
    cacheWrite5m: write5m,
    cacheWrite1h: write1h,
  };
}

/** Whether nothing was used. */
export const emptyCounts = (counts: TokenCounts): boolean =>
  allTokens(counts) === 0;

/** The model of what was used with none named: it has no price, and counts at the dearest. */
export const UNNAMED_MODEL = "unknown";

/** What one `usage` of Claude's says was used, at the speed it says; undefined: nothing. */
export function claudeUsed(
  usage: Record<string, unknown>,
): Pick<UsageEvent, "counts" | "fast"> | undefined {
  const counts = claudeCounts(usage);
  if (emptyCounts(counts)) return undefined;
  return { counts, ...(usage["speed"] === "fast" ? { fast: true } : {}) };
}

/** The usage lines said, and where the reading stands after them. */
export interface UsageRead {
  readonly events: UsageEvent[];
  readonly state: TranscriptState;
}

/** The usage in a chunk of Claude's lines (whole lines only). */
export function claudeUsage(lines: string, state: TranscriptState): UsageRead {
  const events: UsageEvent[] = [];
  let next = state;
  for (const line of lines.split("\n")) {
    if (!line.includes('"usage"') && next.cwd !== undefined) continue;
    const entry = parse(line);
    if (entry === undefined) continue;
    if (next.cwd === undefined && text(entry["cwd"]) !== undefined)
      next = { ...next, cwd: text(entry["cwd"]) };
    if (next.session === undefined && text(entry["sessionId"]) !== undefined)
      next = { ...next, session: text(entry["sessionId"]) };
    if (entry["type"] !== "assistant") continue;
    const message = asRecord(entry["message"]);
    const usage = message ? asRecord(message["usage"]) : undefined;
    if (!message || !usage) continue;
    const model = text(message["model"]) ?? UNNAMED_MODEL;
    if (model === SYNTHETIC_MODEL) continue;
    const used = claudeUsed(usage);
    if (used === undefined) continue;
    const key =
      text(message["id"]) ?? text(entry["requestId"]) ?? text(entry["uuid"]);
    const at = momentIn(entry["timestamp"]);
    if (key === undefined || at === undefined) continue;
    events.push({
      key,
      at,
      model,
      ...used,
      ...(entry["isSidechain"] === true
        ? { subagent: text(entry["agentId"]) ?? "sidechain" }
        : {}),
    });
  }
  return { events, state: next };
}

/** The usage in a chunk of a Codex rollout's lines (whole lines only). */
export function codexUsage(lines: string, state: TranscriptState): UsageRead {
  const events: UsageEvent[] = [];
  let next = state;
  for (const line of lines.split("\n")) {
    const entry = parse(line);
    if (entry === undefined) continue;
    const payload = asRecord(entry["payload"]);
    if (!payload) continue;
    switch (entry["type"]) {
      case "session_meta":
        next = {
          ...next,
          ...(text(payload["id"]) === undefined
            ? {}
            : { session: text(payload["id"]) }),
          ...(text(payload["cwd"]) === undefined
            ? {}
            : { cwd: text(payload["cwd"]) }),
        };
        continue;
      case "turn_context":
        if (text(payload["model"]) !== undefined)
          next = { ...next, model: text(payload["model"]) };
        continue;
      case "event_msg": {
        if (payload["type"] !== "token_count") continue;
        const info = asRecord(payload["info"]);
        const total = info ? asRecord(info["total_token_usage"]) : undefined;
        const last = info ? asRecord(info["last_token_usage"]) : undefined;
        const at = momentIn(entry["timestamp"]);
        if (!total || !last || at === undefined) continue;
        const counts = codexCounts({
          inputTokens: count(last["input_tokens"]),
          cachedInputTokens: count(last["cached_input_tokens"]),
          outputTokens: count(last["output_tokens"]),
        });
        if (emptyCounts(counts)) continue;
        const running =
          count(total["total_tokens"]) ||
          count(total["input_tokens"]) + count(total["output_tokens"]);
        events.push({
          key: codexRequestKey(next.session ?? "thread", running),
          at,
          model: next.model ?? CODEX_MODEL_UNSAID,
          counts,
        });
        continue;
      }
      default:
        continue;
    }
  }
  return { events, state: next };
}

/**
 * The whole lines of a chunk read from a file, and how many of its bytes
 * they are: a last line not yet ended is left for the next read.
 */
export function wholeLines(chunk: Uint8Array): {
  readonly text: string;
  readonly bytes: number;
} {
  const end = chunk.lastIndexOf(10);
  if (end < 0) return { text: "", bytes: 0 };
  return {
    text: new TextDecoder().decode(chunk.subarray(0, end)),
    bytes: end + 1,
  };
}
