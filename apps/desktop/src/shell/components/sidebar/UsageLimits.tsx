/**
 * Claude's and Codex's rate limits, at the foot of the Sidebar.
 *
 * One slim row per CLI that has reported: its name, a bar of how much is used
 * of its shortest window (the five-hour one over the seven-day one) and the
 * percentage. When that window resets is the tooltip's to say, not the row's:
 * a parenthesis there took its width from every bar in the grid. A reset that
 * has passed means the window has started again since its last reading, and
 * the row is faded, `0%`. The row is coloured by the strictest of the CLI's
 * windows, and when that is not the shown one a small caption under
 * the bar names it, *Approaching 7-day limit* (`usageRow.ts` decides all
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
 * every window it reported (five-hour, seven-day, …) as a labelled bar with
 * its reset, and what DevHub's reader of the account said besides — no plan
 * limits, or a command that is not on this Mac — or that nothing has been
 * read yet. The numbers are what DevHub's background reader of each account
 * and the CLIs' GUI Agents last said, merged per window
 * (`main/shell/usageLimits.ts`); a CLI nothing has read is unknown, and says
 * so, rather than zero.
 *
 * The tooltip also says, per CLI, when DevHub's reader last read the account
 * (*Updated 14:02 · 3 min ago*) and, when its latest attempt gave nothing, why
 * (*Not refreshed since: …*, the failure or the CLI's own "could not fetch"). A
 * row whose reader has not managed to read for `OUTDATED_MS` is faded a
 * little, as the reset one is, so a number that has stopped moving does not
 * pass for a current one.
 *
 * Under Claude's rows, the API line (`ApiUsageLine`): this month's Console
 * spend against the hard limit `[claude] api_monthly_limit_usd`
 * (*API $23.40 / $100 (今月)*), *API: off (monthly limit $0)*, *API: Unknown
 * (Admin key refused) — not used*, or *API: Unavailable* when no API key is
 * registered. Unavailable and *Unknown (Register Admin Key)* are buttons: they
 * open a small popover with the command that registers the key on this
 * platform, a Copy button, and where in the Console the key is made. Never a
 * key: main sends the figures and fixed words only.
 *
 * Nothing at all is drawn while neither CLI has anything to say: a readout
 * that only ever says "unknown" is noise in a column that is about Workspaces.
 */

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import type {
  ApiUsageLineWire,
  RegisterKeyWire,
  TooltipLineWire,
  UsageLimitsWire,
} from "../../../ipc/contract";
import { clockTime, resetTime } from "../../resetTime";
import { usageRow, type UsageRow } from "./usageRow";

const CLI_NAMES = { claude: "Claude", codex: "Codex" } as const;

const NO_PLAN_LIMITS = "No plan limits";

/** What the tooltip says of a CLI besides its windows. */
const NOTES = {
  no_plan_limits: (cli: string) =>
    `No plan limits for this ${cli} sign-in: an API key or a cloud provider`,
  cli_not_found: (cli: string) =>
    `Not read: the first ${cli} profile's command is not on this Mac`,
} as const;

/**
 * How long the reader may go without a reading, while its attempts give
 * nothing, before the row says its number is old: a few of its attempts, so
 * one that failed once does not flicker the row.
 */
export const OUTDATED_MS = 10 * 60_000;

/** The longest reason the tooltip quotes; a CLI's stderr can run on. */
const PROBLEM_CHARS = 300;

type CliLimits = UsageLimitsWire["clis"][number];

/** Whether a CLI's reader has not read for a while and its latest attempt gave nothing. */
function outdated(one: CliLimits, now: number): boolean {
  const reader = one.reader;
  if (reader?.problem === undefined) return false;
  return reader.readAt === undefined || now - reader.readAt >= OUTDATED_MS;
}

/** How long ago, in the largest two units: `3 min ago`, `2 h 5 min ago`. */
function ago(epochMs: number, now: number): string {
  const minutes = Math.floor((now - epochMs) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0
    ? `${String(hours)} h ago`
    : `${String(hours)} h ${String(rest)} min ago`;
}

/** The clock, a minute at a time: a reading turns into history on its own. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function UsageLimits({
  limits,
  now,
  copy,
  openUrl,
  onFailure,
}: {
  readonly limits: UsageLimitsWire;
  /** When "history" is measured from; the clock, except in a test. */
  readonly now?: number;
  /** Put the register command on the clipboard. */
  readonly copy?: (text: string) => Promise<void>;
  /** Open the docs or the Console. */
  readonly openUrl?: (url: string) => void;
  readonly onFailure?: (error: unknown) => void;
}) {
  const clock = useMinuteClock();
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
            readAt: one.reader?.readAt,
          },
        ];
  });
  // Windows are the reading when there are any; the note is what is left.
  const planless = limits.clis.filter(
    (one) =>
      one.note === "no_plan_limits" && !rows.some((row) => row.cli === one.cli),
  );
  const api = limits.clis.find((one) => one.cli === "claude")?.api;
  if (rows.length === 0 && planless.length === 0 && api === undefined)
    return null;
  const spoken = [
    ...rows.map(
      (row) =>
        `${CLI_NAMES[row.cli]} ${percent(row.usedPercent)}${
          row.until === undefined ? "" : ` ${row.until}`
        }${row.caption === undefined ? "" : `, ${row.caption.toLowerCase()}`}${
          row.outdated
            ? row.readAt === undefined
              ? ", not refreshed"
              : `, not refreshed since ${clockTime(row.readAt, at)}`
            : ""
        }`,
    ),
    ...planless.map((one) => `${CLI_NAMES[one.cli]} ${NO_PLAN_LIMITS}`),
    ...(api === undefined ? [] : [`Claude ${apiText(api)}`]),
  ].join(", ");
  return (
    <div
      className="sidebar-usage"
      role="status"
      aria-label={`Usage limits: ${spoken}`}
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
          <span className="sidebar-usage-name">{CLI_NAMES[row.cli]}</span>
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
          <span className="sidebar-usage-name">{CLI_NAMES[one.cli]}</span>
          <span className="sidebar-usage-note">{NO_PLAN_LIMITS}</span>
        </div>
      ))}
      {api === undefined ? null : (
        <ApiUsageLine
          line={api}
          copy={copy}
          openUrl={openUrl}
          onFailure={onFailure}
        />
      )}
    </div>
  );
}

export const CLAUDE_BILLING_DOCS =
  "https://github.com/statiolake/devhub/blob/main/docs/claude-billing.md";

function usd(value: number): string {
  return Number.isInteger(value) ? `$${String(value)}` : `$${value.toFixed(2)}`;
}

/** The API line's words. */
export function apiText(line: ApiUsageLineWire): string {
  switch (line.kind) {
    case "unavailable":
      return "API: Unavailable";
    case "off":
      return "API: off (monthly limit $0)";
    case "spend":
      return `API $${line.spendUsd.toFixed(2)} / ${usd(line.limitUsd)} (今月)${
        line.reached === true ? " — limit reached" : ""
      }`;
    case "unknown":
      return `API: Unknown (${line.reason}) — not used`;
  }
}

/** The API line under Claude's rows, with its register popover. */
function ApiUsageLine({
  line,
  copy,
  openUrl,
  onFailure,
}: {
  readonly line: ApiUsageLineWire;
  readonly copy: ((text: string) => Promise<void>) | undefined;
  readonly openUrl: ((url: string) => void) | undefined;
  readonly onFailure: ((error: unknown) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const register =
    line.kind === "unavailable" || line.kind === "unknown"
      ? line.register
      : undefined;
  const text = apiText(line);
  const close = () => {
    setOpen(false);
    opener.current?.focus();
  };
  return (
    <div
      className="sidebar-usage-cli sidebar-usage-api"
      data-api={line.kind}
      data-level={
        line.kind === "spend" && line.reached === true ? "at" : undefined
      }
    >
      {register === undefined ? (
        <span className="sidebar-usage-note">{text}</span>
      ) : (
        <button
          ref={opener}
          type="button"
          className="sidebar-usage-note sidebar-usage-api-button"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((was) => !was)}
        >
          {text}
        </button>
      )}
      {open && register !== undefined ? (
        <RegisterPopover
          register={register}
          copy={copy}
          openUrl={openUrl}
          onFailure={onFailure}
          onClose={close}
        />
      ) : null}
    </div>
  );
}

function RegisterPopover({
  register,
  copy,
  openUrl,
  onFailure,
  onClose,
}: {
  readonly register: RegisterKeyWire;
  readonly copy: ((text: string) => Promise<void>) | undefined;
  readonly openUrl: ((url: string) => void) | undefined;
  readonly onFailure: ((error: unknown) => void) | undefined;
  readonly onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus();
  }, []);
  const name = register.key === "api" ? "API key" : "Admin key";
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
    }
  };
  return (
    <div
      className="sidebar-usage-popover"
      role="dialog"
      aria-label={`Register the ${name}`}
      onKeyDown={onKeyDown}
    >
      <p>
        Copy your {name} from the Console first ({register.console}), then run:
      </p>
      <code className="sidebar-usage-command">{register.command}</code>
      {register.stdin === true ? (
        <p>Paste the key, then Enter and Ctrl-D.</p>
      ) : null}
      <div className="sidebar-usage-popover-actions">
        <button
          ref={first}
          type="button"
          onClick={() => {
            const write =
              copy ?? ((text: string) => navigator.clipboard.writeText(text));
            void write(register.command).then(
              () => setCopied(true),
              (error: unknown) => onFailure?.(error),
            );
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" onClick={() => openUrl?.(register.consoleUrl)}>
          Console
        </button>
        <button type="button" onClick={() => openUrl?.(CLAUDE_BILLING_DOCS)}>
          Docs
        </button>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

/** When the shown window resets, or that it has; nothing when that is unknown. */
function until(shown: UsageRow, now: number): string | undefined {
  if (shown.stale) return "reset";
  return shown.resetsAt === undefined
    ? undefined
    : `until ${resetTime(shown.resetsAt, now)}`;
}

function percent(used: number | undefined): string {
  return used === undefined ? "?" : `${String(Math.round(used))}%`;
}

/**
 * The hover: per CLI, its name and a bar per window. The words about time are
 * the tooltip page's, worked out as it draws (`TooltipMeterLineWire`).
 */
function tooltipLines(
  limits: UsageLimitsWire,
  now: number,
): readonly TooltipLineWire[] {
  return limits.clis.flatMap((one): TooltipLineWire[] => {
    const name: TooltipLineWire = { text: CLI_NAMES[one.cli], style: "name" };
    const windows = one.windows ?? [];
    const note: TooltipLineWire[] =
      one.note !== undefined
        ? [{ text: NOTES[one.note](CLI_NAMES[one.cli]), style: "note" }]
        : windows.length === 0
          ? [{ text: "Not read yet", style: "note" }]
          : [];
    return [
      name,
      ...note,
      ...readerLines(one, now),
      ...windows.map(
        (window): TooltipLineWire => ({
          kind: "meter",
          label: window.window,
          ...(window.usedPercent === undefined
            ? {}
            : { usedPercent: window.usedPercent }),
          ...(window.resetsAt === undefined
            ? {}
            : { resetsAt: window.resetsAt }),
        }),
      ),
    ];
  });
}

/**
 * When the reader last read a CLI's account, and why its latest attempt gave
 * nothing, when it did.
 */
function readerLines(one: CliLimits, now: number): TooltipLineWire[] {
  const reader = one.reader;
  if (reader === undefined) return [];
  const lines: TooltipLineWire[] = [];
  if (reader.readAt !== undefined) {
    lines.push({
      text: `Updated ${clockTime(reader.readAt, now)} · ${ago(reader.readAt, now)}`,
      style: "muted",
    });
  }
  if (reader.problem !== undefined) {
    const text =
      reader.problem.text.length > PROBLEM_CHARS
        ? `${reader.problem.text.slice(0, PROBLEM_CHARS - 1)}…`
        : reader.problem.text;
    lines.push({
      text: `${
        reader.readAt === undefined ? "Could not read" : "Not refreshed since"
      } (tried ${clockTime(reader.problem.at, now)}): ${text}`,
      style: "note",
    });
  }
  return lines;
}
