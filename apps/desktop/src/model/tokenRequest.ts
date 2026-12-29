/**
 * One request to a model and what it used: what is kept of each, whoever
 * made it and whatever paid for it (`main/tokenUsage/usageStore.ts`), and
 * what the reports add up (`tokenReport.ts`).
 */

import type { SessionId } from "./ids.js";
import type { MachineId } from "./machineId.js";
import type { TokenCounts } from "./tokenPrices.js";
import type { TokenCli } from "./tokenTranscripts.js";

/** What one request to a model used: all a sum of tokens or of cost needs of it. */
export interface UsedTokens {
  /** When, in ms since the epoch. */
  readonly at: number;
  readonly model: string;
  readonly counts: TokenCounts;
  /** Fast mode (`usage.speed`). */
  readonly fast?: true;
}

/** A request, as a CLI's transcript or its live output says it. */
export interface UsageEvent extends UsedTokens {
  /** What makes it this request: every saying of it shares it. */
  readonly key: string;
  /**
   * A subagent's: its id in a transcript (`agentId`, else `sidechain`); live,
   * the call that started it, until the transcript says the id.
   */
  readonly subagent?: string;
}

/** A request an Agent's CLI made, as DevHub heard it when it was answered. */
export interface LiveRequest extends UsageEvent {
  readonly session: SessionId;
}

/** A request as it is kept. */
export interface UsageRecord extends UsageEvent {
  readonly machine: MachineId;
  readonly cli: TokenCli;
  /** The session it counts toward: for a subagent's, the one that started it. */
  readonly session: SessionId;
  /** The folder that session ran in. */
  readonly cwd?: string;
  /** What the subagent was asked to do. */
  readonly subagentLabel?: string;
  /** Paid for by DevHub's API key. */
  readonly api?: true;
}

/** Which session of which CLI, where. */
export type SessionKey = Pick<UsageRecord, "machine" | "cli" | "session">;
