/**
 * A switch of profile, as the agent page offers it: the profiles of the
 * Agent's own CLI (`AppController.agentProfileChoices`), each with what it
 * is for and what its CLI's plan has left as last read — what
 * `devhub --tell profile list` says of it, in the page's words. Another
 * CLI's profiles are never offered: a session goes on only under the CLI
 * that keeps it, so a profile of another CLI is a new Agent.
 *
 * Pure.
 */

/** One profile the Agent can be switched to. */
export interface AgentProfileChoice {
  readonly id: string;
  readonly label: string;
  /** The profile the Agent runs from now. */
  readonly current: boolean;
  /** `[[agent_profiles]] description`: what it is good and bad at. */
  readonly description?: string;
  /** What its CLI's plan has left, as last read (`profileLeftWords`); absent: not known. */
  readonly left?: string;
}

/** What `profile list` reads of a profile's plan (`TellProfile.left`, `limited`). */
export interface ProfileLeft {
  readonly left?:
    | {
        readonly kind: "windows";
        readonly windows: readonly {
          readonly window: string;
          readonly percent: number | null;
          readonly resetsAt: number | null;
        }[];
      }
    | { readonly kind: "none" };
  readonly limited?: { readonly why: string; readonly until?: number };
}

/** The time of day `at` is, as the page says a reset. */
function clock(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/**
 * What a profile's plan has left, in the page's words: each window's share
 * left and when it resets, no limits on an API key, and why it cannot start
 * now when it cannot. Undefined: nothing is known.
 */
export function profileLeftWords(
  read: ProfileLeft,
  now: number,
): string | undefined {
  const parts: string[] = [];
  const left = read.left;
  if (left?.kind === "none") parts.push("使用上限なし");
  if (left?.kind === "windows")
    for (const one of left.windows)
      parts.push(
        `${one.window} 残り${one.percent === null ? "不明" : ` ${String(Math.round(one.percent))}%`}${one.resetsAt === null || one.resetsAt <= now ? "" : `（${clock(one.resetsAt)} にリセット）`}`,
      );
  if (read.limited !== undefined)
    parts.push(
      `いまは使えない: ${read.limited.why}${read.limited.until === undefined ? "" : `（${clock(read.limited.until)} まで）`}`,
    );
  return parts.length === 0 ? undefined : parts.join("、");
}
