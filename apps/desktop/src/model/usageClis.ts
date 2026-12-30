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
 * The CLIs whose accounts have plan limits DevHub reads. Claude and Codex are
 * profile kinds of their own, and their GUI Agents report the same limits too.
 * Antigravity is not a kind: it is an ACP profile whose agent says it is
 * (`main/agent/conversation/acp/antigravityUsage.ts`).
 */
export const LIMITED_CLIS = ["claude", "codex", "antigravity"] as const;
export type LimitedCli = (typeof LIMITED_CLIS)[number];

export function limitedCliOf(kind: AgentProfileKind): LimitedCli | undefined {
  return LIMITED_CLIS.find((cli) => cli === kind);
}

/** `readAt`: epoch ms. */
export type ReadExtraUsage = ExtraUsage & { readonly readAt: number };

/** As last reported (`main/shell/usageLimits.ts`). */
export interface CliLimits {
  readonly cli: LimitedCli;
  /**
   * In the order first reported. Absent: nothing has reported one yet, not that
   * nothing is used.
   */
  readonly windows?: readonly UsageWindow[];
  /**
   * What DevHub's own reader of the account last said besides windows;
   * `cli_not_found`: the CLI's command is not on this machine.
   */
  readonly note?: "no_plan_limits" | "cli_not_found";
  /** Claude's, this month. */
  readonly extraUsage?: ReadExtraUsage;
  /**
   * When the limits were last read (epoch ms), and by what. Absent: nothing has
   * read them yet.
   */
  readonly read?: { readonly at: number; readonly by: "reader" | "agent" };
  /**
   * The latest attempt of DevHub's reader, when that gave no reading: when it
   * was (epoch ms), and why, in the person's words.
   */
  readonly problem?: { readonly at: number; readonly text: string };
}

/** Its windows where it has any, whatever the reader noted before them. Undefined: not known. */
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

export type SeenCliLimits = Omit<CliLimits, "windows"> & {
  readonly windows?: readonly SeenUsageWindow[];
};

export const LIMITED_CLI_NAMES: Readonly<Record<LimitedCli, string>> = {
  claude: AGENT_KIND_NAMES.claude,
  codex: AGENT_KIND_NAMES.codex,
  antigravity: "Antigravity",
};

/** With whose it is: 「Claude の週間枠」. */
export function planWindowWords(
  over: PlanLimitWindow & Pick<UsageOver, "cli">,
): string {
  return joined(`${LIMITED_CLI_NAMES[over.cli]} の`, usageWindowWords(over));
}

export interface UsageOver extends UsageWindow {
  readonly cli: LimitedCli;
  readonly usedPercent: number;
  readonly threshold: number;
}

/** The window most over `threshold` now, if any. */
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
