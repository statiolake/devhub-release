/**
 * Who used how many tokens: the token index's requests, added up by Agent,
 * task, Workspace, role or model, over a time range.
 *
 * **Who a request is.** A request belongs to the transcript file that said it
 * first, a file to a CLI session (a subagent's file to the session that
 * started it), and a session to whoever ran it (`SessionOwner`): an Agent of
 * DevHub's, by what DevHub has known of it — the session an Agent runs now,
 * the sessions a task's binding recorded, the sessions DevHub wrote metadata
 * for. A session none of those name was run outside DevHub (or before it kept
 * track), and is said as its folder.
 *
 * **Tasks** count what their bound Agents used while bound: a request of a
 * session the binding recorded, or of the bound Agent, from its `boundAt` up
 * to its `stoppedAt`. One Agent bound to two tasks at once counts toward
 * both, so the task rows can add up to more than the total, which is said.
 *
 * **Two views.** Raw: what was processed — input, cache reads, cache writes
 * and output, each as it was counted. Cache-aware: each request weighted by
 * its model's list price (`tokenPrices.ts`) — the input as tokens at base
 * input price, and the estimated cost; and the cache hit rate, cache reads of
 * all input. A request on a model with no pinned price counts in the raw view
 * and is said as unpriced in the other, with the model's name.
 *
 * Pure: no clock, no I/O.
 */

import { DAY_MS, HOUR_MS } from "./clock.js";
import type { Sent } from "../ipc/sent.js";
import type { Workspace } from "./workspace.js";
import type { SessionId } from "./ids.js";
import type { TaskId } from "./orchestrationIds.js";
import type {
  TokenGrouping,
  TokenRangeKind,
  TokenReportWire,
  TokenRole,
  TokenRowKind,
  TokenRowWire,
  TokenTotalsWire,
} from "../ipc/tokenUsage.js";
import {
  type IndexedRecord,
  type UsedTokens,
  TOKEN_RETENTION_MS,
} from "./tokenIndex.js";
import {
  CACHE_WRITE_1H,
  CACHE_WRITE_5M,
  canonicalModel,
  costOf,
  limitRatesFor,
  modelLabel,
  PRICE_TABLE,
  PRICES_AS_OF,
  ratesFor,
  unpricedName,
  weightedInput,
} from "./tokenPrices.js";
import { reportText, type ReportText } from "./tokenReportWords.js";
import { nearestHolding } from "./pathWithin.js";
import { baseName, stripSlashes } from "./pathNames.js";
import { sshHostOf, type MachineId } from "./machineId.js";

/** Whoever ran a session, as DevHub knows them. */
export interface SessionOwner {
  readonly agentId?: string;
  readonly name: string;
  /** The profile's name. */
  readonly profile?: string;
  readonly machine: MachineId;
  readonly workspaceId?: string;
  readonly workspaceLabel?: string;
  readonly role: Exclude<TokenRole, "outside">;
}

/** A task, with who was bound to it and when. */
export interface TokenTask {
  readonly id: TaskId;
  readonly title: string;
  readonly done?: boolean;
  readonly agents: readonly {
    readonly agentId: string;
    readonly sessions: readonly string[];
    readonly boundAt: number;
    readonly stoppedAt?: number;
  }[];
}

/** An open Workspace, to place a session run outside DevHub by its folder. */
export interface TokenWorkspace
  extends Sent<Workspace, Record<"id" | "machine" | "root", true>> {
  readonly label: string;
}

export interface TokenReportInput {
  readonly records: Iterable<IndexedRecord>;
  readonly ownerOf: (
    machine: MachineId,
    cli: string,
    session: SessionId,
  ) => SessionOwner | undefined;
  readonly tasks: readonly TokenTask[];
  readonly workspaces: readonly TokenWorkspace[];
  readonly range: ResolvedRange;
  readonly by: TokenGrouping;
  readonly takenAt: number;
  readonly buckets?: number;
  readonly sources?: TokenReportWire["sources"];
}

export interface ResolvedRange {
  readonly kind: TokenRangeKind;
  readonly from: number;
  readonly to: number;
  readonly source: ReportText;
  /** A plan window's: when it resets. */
  readonly resetsAt?: number;
}

// ---------------------------------------------------------------------------
// Ranges.

/** Claude's plan windows, as the usage readout last had them. */
export interface PlanWindows {
  /** The 5-hour window's reset, ms since the epoch. */
  readonly fiveHourResetsAt?: number;
  /** The 7-day window's reset. */
  readonly weekResetsAt?: number;
}

/** The start of the local day `now` is in. */
export function startOfDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

function planWindow(
  kind: "window5h" | "week",
  length: number,
  resetsAt: number | undefined,
  now: number,
): ResolvedRange {
  if (resetsAt === undefined)
    return {
      kind,
      from: now - length,
      to: now,
      source: { word: kind === "window5h" ? "unread5h" : "unreadWeek" },
    };
  if (resetsAt > now)
    return {
      kind,
      from: Math.max(resetsAt - length, now - length),
      to: now,
      source: { word: "planWindow" },
      resetsAt,
    };
  // The window it last read has ended; the next starts with the next use.
  return {
    kind,
    from: resetsAt,
    to: now,
    source: { word: "sinceReset" },
  };
}

/** The range a query names, now. */
export function resolveRange(
  kind: TokenRangeKind,
  now: number,
  windows: PlanWindows,
  custom?: { readonly from?: number; readonly to?: number },
): ResolvedRange {
  switch (kind) {
    case "window5h":
      return planWindow(kind, 5 * HOUR_MS, windows.fiveHourResetsAt, now);
    case "week":
      return planWindow(kind, 7 * DAY_MS, windows.weekResetsAt, now);
    case "today":
      return {
        kind,
        from: startOfDay(now),
        to: now,
        source: { word: "sinceMidnight" },
      };
    case "days7":
      return {
        kind,
        from: now - 7 * DAY_MS,
        to: now,
        source: { word: "hours168" },
      };
    case "custom": {
      const to = Math.min(custom?.to ?? now, now);
      const earliest = now - TOKEN_RETENTION_MS;
      const from = Math.max(custom?.from ?? to - DAY_MS, earliest);
      return {
        kind,
        from: Math.min(from, to),
        to,
        source:
          (custom?.from ?? from) < earliest
            ? { word: "askedKept", of: [String(TOKEN_RETENTION_MS / DAY_MS)] }
            : { word: "asked" },
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Totals.

interface Tally {
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  weightedInput: number;
  weightedParts: InputParts;
  weightedOutput: number;
  cost: number;
  unpricedTokens: number;
  readonly unpricedModels: Set<string>;
}

type InputParts = {
  input: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
};

const noParts = (): InputParts => ({
  input: 0,
  cacheRead: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
});

const tally = (): Tally => ({
  requests: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  weightedInput: 0,
  weightedParts: noParts(),
  weightedOutput: 0,
  cost: 0,
  unpricedTokens: 0,
  unpricedModels: new Set(),
});

/** What one request adds: its counts, and what they weigh. */
interface Weighed {
  readonly record: UsedTokens;
  readonly total: number;
  readonly weightedInput: number;
  readonly weightedParts: InputParts;
  readonly weightedOutput: number;
  readonly cost: number;
  /** What it ran on that has no price; absent: priced. */
  readonly unpriced?: string;
}

function weigh(record: UsedTokens): Weighed {
  const { counts } = record;
  const total =
    counts.input +
    counts.output +
    counts.cacheRead +
    counts.cacheWrite5m +
    counts.cacheWrite1h;
  const fast = record.fast === true;
  const at = ratesFor(record.model, counts, fast);
  if (at === undefined)
    return {
      record,
      total,
      weightedInput: 0,
      weightedParts: noParts(),
      weightedOutput: 0,
      cost: 0,
      unpriced: unpricedName(record.model, fast),
    };
  return {
    record,
    total,
    weightedInput: weightedInput(counts, at),
    // Each part as weightedInput weighs it, at this request's own read price.
    weightedParts: {
      input: counts.input,
      cacheRead: (counts.cacheRead * at.cacheRead) / at.input,
      cacheWrite5m: counts.cacheWrite5m * CACHE_WRITE_5M,
      cacheWrite1h: counts.cacheWrite1h * CACHE_WRITE_1H,
    },
    weightedOutput: (counts.output * at.output) / at.input,
    cost: costOf(counts, at),
  };
}

function add(into: Tally, one: Weighed): void {
  const { counts } = one.record;
  into.requests += 1;
  into.input += counts.input;
  into.output += counts.output;
  into.cacheRead += counts.cacheRead;
  into.cacheWrite5m += counts.cacheWrite5m;
  into.cacheWrite1h += counts.cacheWrite1h;
  into.weightedInput += one.weightedInput;
  into.weightedParts.input += one.weightedParts.input;
  into.weightedParts.cacheRead += one.weightedParts.cacheRead;
  into.weightedParts.cacheWrite5m += one.weightedParts.cacheWrite5m;
  into.weightedParts.cacheWrite1h += one.weightedParts.cacheWrite1h;
  into.weightedOutput += one.weightedOutput;
  into.cost += one.cost;
  if (one.unpriced === undefined) return;
  into.unpricedTokens += one.total;
  into.unpricedModels.add(one.unpriced);
}

export function totalsOf(t: Tally): TokenTotalsWire {
  const processedInput =
    t.input + t.cacheRead + t.cacheWrite5m + t.cacheWrite1h;
  return {
    requests: t.requests,
    input: t.input,
    output: t.output,
    cacheRead: t.cacheRead,
    cacheWrite5m: t.cacheWrite5m,
    cacheWrite1h: t.cacheWrite1h,
    processedInput,
    total: processedInput + t.output,
    weightedInput: t.weightedInput,
    weightedParts: { ...t.weightedParts },
    weightedOutput: t.weightedOutput,
    cost: t.cost,
    unpricedTokens: t.unpricedTokens,
    unpricedModels: [...t.unpricedModels].sort(),
    hitRate: processedInput > 0 ? t.cacheRead / processedInput : null,
  };
}

// ---------------------------------------------------------------------------
// Rows.

interface Group {
  readonly id: string;
  readonly kind: TokenRowKind;
  label: ReportText;
  detail?: readonly ReportText[];
  role?: TokenRole;
  agentId?: string;
  workspaceId?: string;
  taskId?: TaskId;
  readonly tally: Tally;
  readonly models: Map<string, number>;
  readonly machines: Set<MachineId>;
  readonly series: number[];
  readonly costSeries: number[];
  readonly children: Map<string, Group>;
}

/** What a group is, before any request is in it. */
interface GroupHead {
  readonly id: string;
  readonly kind: TokenRowKind;
  readonly label: ReportText;
  readonly detail?: readonly ReportText[];
  readonly role?: TokenRole;
  readonly agentId?: string;
  readonly workspaceId?: string;
  readonly taskId?: TaskId;
}

/** The open Workspace a folder is in, the deepest one, on its machine. */
function workspaceAt(
  workspaces: readonly TokenWorkspace[],
  machine: MachineId,
  cwd: string | undefined,
): TokenWorkspace | undefined {
  if (cwd === undefined) return undefined;
  return nearestHolding(
    cwd,
    workspaces.filter((one) => one.machine === machine),
    (one) => stripSlashes(one.root),
  );
}

export function buildTokenReport(input: TokenReportInput): TokenReportWire {
  const { range, by } = input;
  const buckets = Math.max(1, input.buckets ?? 24);
  const span = Math.max(1, range.to - range.from);
  const bucketMs = span / buckets;
  const groups = new Map<string, Group>();
  const all = tally();
  let overlapping = false;

  const group = (into: Map<string, Group>, head: GroupHead): Group => {
    const known = into.get(head.id);
    if (known) return known;
    const made: Group = {
      ...head,
      tally: tally(),
      models: new Map(),
      machines: new Set(),
      series: Array.from({ length: buckets }, () => 0),
      costSeries: Array.from({ length: buckets }, () => 0),
      children: new Map(),
    };
    into.set(head.id, made);
    return made;
  };

  const put = (target: Group, one: Weighed, machine: MachineId) => {
    add(target.tally, one);
    const model = canonicalModel(one.record.model);
    target.models.set(model, (target.models.get(model) ?? 0) + one.total);
    target.machines.add(machine);
    const bucket = Math.min(
      buckets - 1,
      Math.max(0, Math.floor((one.record.at - range.from) / bucketMs)),
    );
    target.series[bucket] = (target.series[bucket] ?? 0) + one.total;
    target.costSeries[bucket] = (target.costSeries[bucket] ?? 0) + one.cost;
  };

  for (const record of input.records) {
    if (record.at < range.from || record.at > range.to) continue;
    const { file } = record;
    const one = weigh(record);
    add(all, one);
    const owner = input.ownerOf(file.machine, file.cli, file.session);
    const cwd = file.state.cwd;
    const machine = sshHostOf(file.machine);
    const placed =
      owner?.workspaceId === undefined
        ? workspaceAt(input.workspaces, file.machine, cwd)
        : undefined;
    const agentHead: GroupHead =
      owner === undefined
        ? {
            id: `outside:${file.machine}:${cwd ?? file.session}`,
            kind: "agent",
            label:
              cwd === undefined
                ? { word: "session", of: [file.session.slice(0, 8)] }
                : baseName(cwd),
            detail: [
              { word: "outside" },
              machine === undefined
                ? file.cli
                : { word: "cliOn", of: [file.cli, machine] },
              ...(cwd === undefined ? [] : [cwd]),
            ],
            role: "outside",
          }
        : {
            id:
              owner.agentId === undefined
                ? `named:${file.machine}:${owner.name}`
                : `agent:${owner.agentId}`,
            kind: "agent",
            label: owner.name,
            detail: [
              owner.profile,
              owner.workspaceLabel,
              sshHostOf(owner.machine),
            ].filter((part): part is string => (part ?? "") !== ""),
            role: owner.role,
            ...(owner.agentId === undefined ? {} : { agentId: owner.agentId }),
            ...(owner.workspaceId === undefined
              ? {}
              : { workspaceId: owner.workspaceId }),
          };
    const heads: GroupHead[] = (() => {
      switch (by) {
        case "agent":
          return [agentHead];
        case "role": {
          const role = owner?.role ?? "outside";
          return [
            { id: `role:${role}`, kind: "role", label: { word: role }, role },
          ];
        }
        case "model": {
          const model = canonicalModel(record.model);
          return [
            {
              id: `model:${model}`,
              kind: "model",
              label: modelLabel(record.model),
              detail: [model],
            },
          ];
        }
        case "workspace": {
          if (owner?.workspaceId !== undefined)
            return [
              {
                id: `workspace:${owner.workspaceId}`,
                kind: "workspace",
                label: owner.workspaceLabel ?? owner.workspaceId,
                workspaceId: owner.workspaceId,
              },
            ];
          if (placed !== undefined)
            return [
              {
                id: `workspace:${placed.id}`,
                kind: "workspace",
                label: placed.label,
                workspaceId: placed.id,
              },
            ];
          return [
            {
              id: `folder:${file.machine}:${cwd ?? "?"}`,
              kind: "workspace",
              label:
                cwd === undefined ? { word: "unknownFolder" } : baseName(cwd),
              detail: [
                machine === undefined
                  ? { word: "notOpen" }
                  : { word: "notOpenOn", of: [machine] },
                ...(cwd === undefined ? [] : [cwd]),
              ],
            },
          ];
        }
        case "task": {
          const matched = input.tasks.filter((task) =>
            task.agents.some(
              (entry) =>
                (entry.sessions.includes(file.session) ||
                  (owner?.agentId !== undefined &&
                    entry.agentId === owner.agentId)) &&
                record.at >= entry.boundAt &&
                (entry.stoppedAt === undefined || record.at <= entry.stoppedAt),
            ),
          );
          if (matched.length > 1) overlapping = true;
          if (matched.length === 0)
            return [
              { id: "task:none", kind: "none", label: { word: "noTask" } },
            ];
          return matched.map((task) => ({
            id: `task:${String(task.id)}`,
            kind: "task" as const,
            label: `#${String(task.id)} ${task.title}`,
            ...(task.done === true
              ? { detail: [{ word: "done" as const }] }
              : {}),
            taskId: task.id,
          }));
        }
      }
    })();
    for (const head of heads) {
      const row = group(groups, head);
      put(row, one, file.machine);
      // Agents break their usage out by conversation; every other row
      // by the Agents in it.
      const subagent = record.subagent;
      const child: GroupHead =
        by === "agent"
          ? subagent === undefined
            ? {
                id: `${head.id}/main`,
                kind: "main",
                label: { word: "mainConversation" },
              }
            : {
                id: `${head.id}/sub:${subagent}`,
                kind: "subagent",
                label: (file.subagent === subagent
                  ? file.subagentLabel
                  : undefined) ?? {
                  word: "subagentNamed",
                  of: [subagent.slice(0, 8)],
                },
                detail: [{ word: "subagent" }],
              }
          : { ...agentHead, id: `${head.id}/${agentHead.id}` };
      put(group(row.children, child), one, file.machine);
    }
  }

  const rowOf = (one: Group): TokenRowWire => ({
    id: one.id,
    kind: one.kind,
    label: one.label,
    ...(one.detail === undefined || one.detail.length === 0
      ? {}
      : { detail: one.detail }),
    models: [...one.models.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([model]) => model),
    machines: [...one.machines].sort(),
    ...(one.role === undefined ? {} : { role: one.role }),
    ...(one.agentId === undefined ? {} : { agentId: one.agentId }),
    ...(one.workspaceId === undefined ? {} : { workspaceId: one.workspaceId }),
    ...(one.taskId === undefined ? {} : { taskId: one.taskId }),
    totals: totalsOf(one.tally),
    series: one.series,
    costSeries: one.costSeries,
    children:
      // One child that is all of the row says nothing the row does not.
      one.children.size === 1 && by === "agent"
        ? []
        : heaviestFirst([...one.children.values()].map(rowOf)),
  });

  return {
    takenAt: input.takenAt,
    range,
    by,
    bucketMs,
    totals: totalsOf(all),
    rows: heaviestFirst([...groups.values()].map(rowOf)),
    ...(overlapping ? { overlapping: true as const } : {}),
    prices: {
      asOf: PRICES_AS_OF,
      rows: PRICE_TABLE.map((row) => ({
        model: row.model,
        label: row.label,
        input: row.input,
        output: row.output,
        cacheRead: row.cacheRead,
        cacheWrite5m: row.input * CACHE_WRITE_5M,
        cacheWrite1h: row.input * CACHE_WRITE_1H,
      })),
    },
    sources: input.sources ?? [],
    retentionMs: TOKEN_RETENTION_MS,
  };
}

/** Most tokens first; a tie by label, as the CLI says it. */
export function heaviestFirst(rows: readonly TokenRowWire[]): TokenRowWire[] {
  return [...rows].sort(
    (a, b) =>
      b.totals.total - a.totals.total ||
      reportText(a.label, "en").localeCompare(reportText(b.label, "en")),
  );
}

/**
 * Whether a request of `session` on `machine` at `at` was API-billed: the
 * periods an Agent ran on API, each with the session it ran
 * (`main/agent/claudeBilling.ts`).
 */
export type ApiBilled = (
  machine: MachineId,
  session: SessionId,
  at: number,
) => boolean;

/** What DevHub's own Agents used on API billing. */
export interface ApiUse {
  /** Which requests of the transcripts. */
  readonly billed: ApiBilled;
  /** The side questions', which are in no transcript (`main/agent/apiAsides.ts`). */
  readonly asides: () => Iterable<UsedTokens>;
}

interface ApiBilledAsk {
  readonly records: Iterable<IndexedRecord>;
  readonly use: ApiUse;
  readonly from: number;
  readonly to: number;
}

/**
 * The requests DevHub's own Agents ran on API billing between `from` and
 * `to`: each Claude request whose session `billed` says was on API at its
 * time (`[claude] api_switch`), and each side question answered on it. One
 * that several sessions' files hold (one gone on with, a fork) was asked by
 * one of them: it counts once, whichever that was. The session is the period's own record, so a
 * request counts whether or not its Agent is still open or was ever seen by
 * a report.
 */
function* apiBilledRecords(ask: ApiBilledAsk): Generator<UsedTokens> {
  const within = ({ at }: UsedTokens) => at >= ask.from && at <= ask.to;
  for (const record of ask.records) {
    if (!within(record) || record.file.cli !== "claude") continue;
    if (
      [record.file, ...(record.copies ?? [])].some(({ machine, session }) =>
        ask.use.billed(machine, session, record.at),
      )
    )
      yield record;
  }
  for (const aside of ask.use.asides()) if (within(aside)) yield aside;
}

/** Those requests added up. */
export function apiBilledTotals(ask: ApiBilledAsk): TokenTotalsWire {
  const all = tally();
  for (const record of apiBilledRecords(ask)) add(all, weigh(record));
  return totalsOf(all);
}

/** What those requests cost, in US dollars. */
export interface BilledCost {
  /** The priced ones'. */
  readonly cost: number;
  /**
   * What all of them count for against the monthly limit: `cost`, and those
   * with no price at the dearest rates (`limitRatesFor`).
   */
  readonly countedCost: number;
  /** What the ones with no price ran on (`unpricedName`). */
  readonly unpricedModels: readonly string[];
}

/**
 * Why a sum of the transcripts is not whole: they are being read still, or
 * some of them cannot be. What it says is then so far, and may be less than
 * was spent.
 */
export type SpendUnread =
  | { readonly kind: "reading" }
  | { readonly kind: "failed"; readonly why: string };

export function apiBilledCost(ask: ApiBilledAsk): BilledCost {
  const all = tally();
  let countedCost = 0;
  for (const record of apiBilledRecords(ask)) {
    add(all, weigh(record));
    const { model, counts } = record;
    countedCost += costOf(
      counts,
      limitRatesFor(model, counts, record.fast === true),
    );
  }
  const { cost, unpricedModels } = totalsOf(all);
  return { cost, countedCost, unpricedModels };
}

/** The start of `now`'s month, UTC: the month the API bills by. */
export function startOfMonthUtc(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}
