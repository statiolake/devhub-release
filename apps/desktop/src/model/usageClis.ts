import { AGENT_KIND_NAMES, type AgentProfileKind } from "./agentProfile.js";
import { joined } from "./japaneseSpacing.js";
import {
  accountWindows,
  type ExtraUsage,
  type PlanLimitWindow,
  planLimitWindow,
  type UsageReading,
  type UsageWindow,
  usageWindowWords,
  usedUpTo,
  type SeenUsageWindow,
} from "./usage.js";

/**
 * The CLIs whose accounts have plan limits DevHub reads: one fact, read by
 * main's readers and readout (`main/shell/usageLimits.ts`,
 * `main/shell/usageReaders.ts`), the wire and the Sidebar.
 *
 * Claude and Codex are profile kinds of their own, and their GUI Agents
 * report the same limits too. Antigravity is not a kind: it is an ACP
 * profile (`kind = "acp"`) whose agent says, in ACP's `initialize`, that it
 * is Antigravity (`main/agent/conversation/acp/antigravityUsage.ts`).
 */
export const LIMITED_CLIS = ["claude", "codex", "antigravity"] as const;
export type LimitedCli = (typeof LIMITED_CLIS)[number];

/** The CLI an Agent of `kind` runs, where its plan limits are read; none for any other kind. */
export function limitedCliOf(kind: AgentProfileKind): LimitedCli | undefined {
  return LIMITED_CLIS.find((cli) => cli === kind);
}

/** Extra usage, and when it was read (epoch ms). */
export type ReadExtraUsage = ExtraUsage & { readonly readAt: number };

/**
 * What is known of one CLI's plan limits, as DevHub's background reader and
 * its GUI Agents last reported them (`main/shell/usageLimits.ts`).
 */
export interface CliLimits {
  readonly cli: LimitedCli;
  /**
   * One per limit the CLI keeps (`5-hour`, `7-day`, …), in the order first
   * reported. Absent: nothing has reported one yet, not that nothing is used.
   */
  readonly windows?: readonly UsageWindow[];
  /**
   * What DevHub's own reader of the account last said besides windows: the
   * sign-in has no plan limits (an API key, Bedrock), or the CLI's command is
   * not on this machine, so it cannot be asked.
   */
  readonly note?: "no_plan_limits" | "cli_not_found";
  /** Claude's extra usage this month, as its usage endpoint last said it. */
  readonly extraUsage?: ReadExtraUsage;
  /**
   * When the limits were last read (epoch ms), and by what: DevHub's own
   * reader of the account, or a GUI Agent's rate-limit report that moved the
   * readout. The one freshness of the readout, whichever source it came from.
   * Absent: nothing has read them yet.
   */
  readonly read?: { readonly at: number; readonly by: "reader" | "agent" };
  /**
   * DevHub's reader's latest attempt, when that gave no reading: when it was
   * (epoch ms), and why, in the person's words. Absent once it reads again.
   */
  readonly problem?: { readonly at: number; readonly text: string };
}

/**
 * What a CLI's plan has left, as last read: its windows where it has any,
 * whatever the reader noted before them, else that its sign-in has none.
 * Undefined: not known.
 */
export function planReading<W extends UsageWindow>({
  windows = [],
  note,
}: {
  readonly windows?: readonly W[] | undefined;
  readonly note?: CliLimits["note"] | undefined;
}):
  | { readonly kind: "windows"; readonly windows: readonly W[] }
  | Extract<UsageReading, { kind: "no_plan_limits" }>
  | undefined {
  if (windows.length > 0) return { kind: "windows", windows };
  return note === "no_plan_limits" ? { kind: note } : undefined;
}

/** The same, each window with when it was last read or confirmed. */
export type SeenCliLimits = Omit<CliLimits, "windows"> & {
  readonly windows?: readonly SeenUsageWindow[];
};

/** Each one's name as the person reads it. */
export const LIMITED_CLI_NAMES: Readonly<Record<LimitedCli, string>> = {
  claude: AGENT_KIND_NAMES.claude,
  codex: AGENT_KIND_NAMES.codex,
  antigravity: "Antigravity",
};

/** A plan's window as the person reads it, with whose it is: 「Claude の週間枠」. */
export function planWindowWords(
  over: PlanLimitWindow & Pick<UsageOver, "cli">,
): string {
  return joined(`${LIMITED_CLI_NAMES[over.cli]} の`, usageWindowWords(over));
}

/** A window at or over the threshold: why saving was entered automatically. */
export interface UsageOver extends UsageWindow {
  readonly cli: LimitedCli;
  readonly usedPercent: number;
  readonly threshold: number;
}

/**
 * The window most over `threshold` now, if any: the highest use, in its
 * current period (one whose reset has passed is the last period's, and says
 * nothing).
 */
export function usageOver(
  clis: readonly CliLimits[],
  threshold: number,
  now: number,
): UsageOver | undefined {
  let best: UsageOver | undefined;
  for (const one of clis)
    for (const window of accountWindows(one.windows)) {
      if (!usedUpTo(window, threshold, now)) continue;
      const used = window.usedPercent;
      if (best !== undefined && best.usedPercent >= used) continue;
      best = {
        cli: one.cli,
        ...planLimitWindow(window),
        usedPercent: used,
        threshold,
        ...(window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }),
      };
    }
  return best;
}
