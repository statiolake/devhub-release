/**
 * Claude's, Codex's and Antigravity's rate limits, at the foot of the Sidebar,
 * and the detail of each on its tooltip (`docs/agent-gui.md`, "Usage limits in
 * the Sidebar"). `usageRow.ts` decides what a row says.
 */

import { UsageBar } from "../UsageBar";
import { cutTo } from "../../../model/cutText";
import type { TooltipLine } from "../../tooltip/lines";
import type { UsageLimitsWire } from "../../../ipc/usageLimits";
import { agoWords, clockTime } from "../../../model/clockTime";
import {
  LIMITED_CLI_NAMES,
  planReading,
  type CliLimits,
} from "../../../model/usageClis";
import { resetTime } from "../../resetTime";
import { useNow } from "../../useNow";
import { apiMeter } from "./apiUsage";
import {
  NO_PLAN_LIMITS,
  usageShareWords,
  usageWindowWords,
} from "../../../model/usage";
import { PROFILE_COMMAND_MISSING } from "../../../model/runtimeMissing";
import { usageRow, type UsageRow } from "./usageRow";

const NOTES = {
  no_plan_limits: (cli: string) =>
    `この ${cli} のサインインには${NO_PLAN_LIMITS}: API キーまたはクラウドプロバイダー`,
  cli_not_found: (cli: string) =>
    `未取得: 最初の ${cli} プロファイルの${PROFILE_COMMAND_MISSING}`,
} as const;

/**
 * How long the reader may go without a reading, while its attempts give
 * nothing, before the row is faded so that a number that has stopped moving
 * does not pass for a current one: a few of its attempts, so one that failed
 * once does not flicker the row.
 */
export const OUTDATED_MS = 10 * 60_000;

/** A CLI's stderr can run on. */
const PROBLEM_CHARS = 300;

function outdated(one: CliLimits, now: number): boolean {
  if (one.problem === undefined) return false;
  return one.read === undefined || now - one.read.at >= OUTDATED_MS;
}

export function UsageLimits({
  limits,
  now,
}: {
  readonly limits: UsageLimitsWire;
  /** The clock, except in a test. */
  readonly now?: number;
}) {
  const clock = useNow(60_000);
  const at = now ?? clock;
  const rows = limits.clis.flatMap((one) => {
    const shown = usageRow(one.windows ?? [], at);
    return shown === undefined
      ? []
      : [
          {
            cli: one.cli,
            ...shown,
            until: until(shown, at),
            outdated: outdated(one, at),
            readAt: one.read?.at,
          },
        ];
  });
  const planless = limits.clis.filter(
    (one) => planReading(one)?.kind === "no_plan_limits",
  );
  if (rows.length === 0 && planless.length === 0) return null;
  const spoken = [
    ...rows.map(
      (row) =>
        `${LIMITED_CLI_NAMES[row.cli]} ${usageShareWords(row.usedPercent)}${
          row.until === undefined ? "" : ` ${row.until}`
        }${row.caption === undefined ? "" : `、${row.caption}`}${
          row.outdated
            ? row.readAt === undefined
              ? "、未更新"
              : `、${clockTime(row.readAt, at)} 以降未更新`
            : ""
        }`,
    ),
    ...planless.map((one) => `${LIMITED_CLI_NAMES[one.cli]} ${NO_PLAN_LIMITS}`),
  ].join("、");
  return (
    <div
      className="sidebar-usage"
      role="status"
      aria-label={`使用上限: ${spoken}`}
      data-tooltip-lines={JSON.stringify(tooltipLines(limits, at))}
    >
      {rows.map((row) => (
        <div
          key={row.cli}
          className="sidebar-usage-cli"
          data-level={row.level}
          data-stale={row.stale || undefined}
          data-outdated={row.outdated || undefined}
        >
          <span className="sidebar-usage-name">
            {LIMITED_CLI_NAMES[row.cli]}
          </span>
          <span className="mac-progress sidebar-usage-track" aria-hidden="true">
            <UsageBar percent={row.usedPercent} />
          </span>
          <span className="sidebar-usage-value">
            {usageShareWords(row.usedPercent)}
          </span>
          {row.caption === undefined ? null : (
            <span className="sidebar-usage-caption">{row.caption}</span>
          )}
        </div>
      ))}
      {planless.map((one) => (
        <div key={one.cli} className="sidebar-usage-cli" data-planless="true">
          <span className="sidebar-usage-name">
            {LIMITED_CLI_NAMES[one.cli]}
          </span>
          <span className="sidebar-usage-note">{NO_PLAN_LIMITS}</span>
        </div>
      ))}
    </div>
  );
}

function until(shown: UsageRow, now: number): string | undefined {
  if (shown.stale) return "リセット済み";
  return shown.resetsAt === undefined
    ? undefined
    : `${resetTime(shown.resetsAt, now)} まで`;
}

/**
 * The words about time are worked out as the tooltip draws
 * (`TooltipMeterLine`).
 */
function tooltipLines(
  limits: UsageLimitsWire,
  now: number,
): readonly TooltipLine[] {
  return limits.clis.flatMap((one): TooltipLine[] => {
    const name: TooltipLine = {
      text: LIMITED_CLI_NAMES[one.cli],
      style: "name",
    };
    const windows = one.windows ?? [];
    const note: TooltipLine[] =
      one.note !== undefined
        ? [{ text: NOTES[one.note](LIMITED_CLI_NAMES[one.cli]), style: "note" }]
        : windows.length === 0
          ? [{ text: "未取得", style: "note" }]
          : [];
    return [
      name,
      ...note,
      ...readerLines(one, now),
      ...windows.map(
        (window): TooltipLine => ({
          kind: "meter",
          label: usageWindowWords(window),
          ...(window.usedPercent === undefined
            ? {}
            : { usedPercent: window.usedPercent }),
          ...(window.resetsAt === undefined
            ? {}
            : { resetsAt: window.resetsAt }),
        }),
      ),
      // Below the 7-day bar.
      ...(one.api === undefined ? [] : [apiMeter(one.api)]),
    ];
  });
}

function readerLines(one: CliLimits, now: number): TooltipLine[] {
  const { read, problem } = one;
  const lines: TooltipLine[] = [];
  if (read !== undefined) {
    lines.push({
      text: `${clockTime(read.at, now)} に${read.by === "agent" ? "エージェントが" : ""}更新 · ${agoWords(now - read.at)}`,
      style: "muted",
    });
  }
  if (problem !== undefined) {
    const text = cutTo(problem.text, PROBLEM_CHARS);
    const lead =
      read === undefined
        ? "取得できませんでした"
        : read.at > problem.at
          ? "DevHub の読み取りに失敗"
          : "この時刻以降未更新";
    lines.push({
      text: `${lead}（${clockTime(problem.at, now)} に試行）: ${text}`,
      style: "note",
    });
  }
  return lines;
}
