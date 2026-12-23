/**
 * Claude's, Codex's and Antigravity's rate limits, at the foot of the Sidebar.
 *
 * One slim row per CLI that has reported: its name, a bar of how much is used
 * of its shortest window (the five-hour one over the seven-day one) and the
 * percentage. When that window resets is the tooltip's to say, not the row's:
 * a parenthesis there took its width from every bar in the grid. A reset that
 * has passed means the window has started again since its last reading, and
 * the row is `0%`, in the ink of what is unavailable. The row is coloured by the strictest of the CLI's
 * windows, and when that is not the shown one a small caption under
 * the bar names it with its figure, *週間枠 81%（上限に接近）* (`usageRow.ts` decides all
 * three). On the rail the names and numbers go and the bars stay, one per
 * CLI, so a limit coming close still shows.
 *
 * The rows share one grid, so every bar has the same edges whatever the
 * width of the words beside it.
 *
 * A CLI whose sign-in has no plan limits (an API key, Bedrock) and no
 * reading of any window has a quiet row saying so, *No plan limits*, and no
 * bar; on the rail it has nothing.
 *
 * The detail is on hover, through the same tooltip every row uses: per CLI,
 * every window it reported (five-hour, seven-day, per-model weeks such as
 * *7-day Opus*, …) as a labelled bar with
 * its reset, and what DevHub's reader of the account said besides — no plan
 * limits, or a command that is not on this Mac — or that nothing has been
 * read yet. The numbers are what DevHub's background reader of each account
 * and the CLIs' GUI Agents last said, merged per window
 * (`main/shell/usageLimits.ts`); a CLI nothing has read is unknown, and says
 * so, rather than zero.
 *
 * The tooltip also says, per CLI, when its limits were last read and by what
 * — DevHub's reader of the account or a live GUI Agent's report — and, when the
 * reader's latest attempt gave nothing, why (the failure or the CLI's own
 * "could not fetch"). A row whose reader cannot read and that nothing has read for
 * `OUTDATED_MS` is in that ink too, as the reset one is, so a number that has
 * stopped moving does not pass for a current one.
 *
 * While `[claude] api_switch` is on, the hover's Claude section ends with an
 * API part below its 7-day bar (`apiUsage.ts`): this month's Console spend
 * against the hard limit `[claude] api_monthly_limit_usd`, as a bar like the
 * windows', with a short line under it — and, where a key is missing, the
 * button that registers it. Never a key.
 *
 * Nothing at all is drawn while neither CLI has anything to say: a readout
 * that only ever says "unknown" is noise in a column that is about Workspaces.
 */

import type { CSSProperties } from "react";
import type { TooltipLine } from "../../tooltip/lines";
import type { UsageLimitsWire } from "../../../ipc/usageLimits";
import { agoWords, clockTime } from "../../../model/clockTime";
import { LIMITED_CLI_NAMES, type CliLimits } from "../../../model/usageClis";
import { resetTime } from "../../resetTime";
import { useNow } from "../../useNow";
import { apiMeter } from "./apiUsage";
import { NO_PLAN_LIMITS, usageWindowWords } from "../../../model/usage";
import { usageRow, type UsageRow } from "./usageRow";

/** What the tooltip says of a CLI besides its windows. */
const NOTES = {
  no_plan_limits: (cli: string) =>
    `この ${cli} のサインインには${NO_PLAN_LIMITS}: API キーまたはクラウドプロバイダー`,
  cli_not_found: (cli: string) =>
    `未取得: 最初の ${cli} プロファイルのコマンドが見つからない`,
} as const;

/**
 * How long the reader may go without a reading, while its attempts give
 * nothing, before the row says its number is old: a few of its attempts, so
 * one that failed once does not flicker the row.
 */
export const OUTDATED_MS = 10 * 60_000;

/** The longest reason the tooltip quotes; a CLI's stderr can run on. */
const PROBLEM_CHARS = 300;

/** Whether nothing has read a CLI's limits for a while and the reader's latest attempt gave nothing. */
function outdated(one: CliLimits, now: number): boolean {
  if (one.problem === undefined) return false;
  return one.read === undefined || now - one.read.at >= OUTDATED_MS;
}

export function UsageLimits({
  limits,
  now,
}: {
  readonly limits: UsageLimitsWire;
  /** When "history" is measured from; the clock, except in a test. */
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
  // Windows are the reading when there are any; the note is what is left.
  const planless = limits.clis.filter(
    (one) =>
      one.note === "no_plan_limits" && !rows.some((row) => row.cli === one.cli),
  );
  if (rows.length === 0 && planless.length === 0) return null;
  const spoken = [
    ...rows.map(
      (row) =>
        `${LIMITED_CLI_NAMES[row.cli]} ${percent(row.usedPercent)}${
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
          <span className="sidebar-usage-track" aria-hidden="true">
            <span
              className="sidebar-usage-fill"
              style={
                {
                  "--usage-fill": `${Math.min(Math.max(row.usedPercent ?? 0, 0), 100)}%`,
                } as CSSProperties
              }
            />
          </span>
          <span className="sidebar-usage-value">
            {percent(row.usedPercent)}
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

/** When the shown window resets, or that it has; nothing when that is unknown. */
function until(shown: UsageRow, now: number): string | undefined {
  if (shown.stale) return "リセット済み";
  return shown.resetsAt === undefined
    ? undefined
    : `${resetTime(shown.resetsAt, now)} まで`;
}

function percent(used: number | undefined): string {
  return used === undefined ? "?" : `${String(Math.round(used))}%`;
}

/**
 * The hover: per CLI, its name and a bar per window. The words about time are
 * the tooltip page's, worked out as it draws (`TooltipMeterLine`).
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
          label: usageWindowWords(window.window),
          ...(window.usedPercent === undefined
            ? {}
            : { usedPercent: window.usedPercent }),
          ...(window.resetsAt === undefined
            ? {}
            : { resetsAt: window.resetsAt }),
        }),
      ),
      // Below the 7-day bar: it is about Claude, and only while api_switch is on.
      ...(one.api === undefined ? [] : [apiMeter(one.api)]),
    ];
  });
}

/**
 * When a CLI's limits were last read and by what, and why the reader's latest
 * attempt gave nothing, when it did.
 */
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
    const text =
      problem.text.length > PROBLEM_CHARS
        ? `${problem.text.slice(0, PROBLEM_CHARS - 1)}…`
        : problem.text;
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
