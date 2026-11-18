/**
 * `[orchestrator]` in `settings.toml`: where the orchestrator agent runs, how
 * the window starts it, and what it is told when something happens.
 *
 * DevHub gives the orchestrator a mechanism — tasks, escalations, events —
 * and no rules of its own. What the orchestrator *does* is the person's: a
 * skill in `root` (`.claude/skills/…`, `AGENTS.md`), or whatever `event_prompt`
 * invokes. See `docs/orchestrator.md`.
 *
 * Read through `RunningSettings` like every other setting; this module is
 * the shape, the defaults and the rules, and nothing reads the file here.
 */

import { isSlug } from "./domain.js";
import type { TomlValue } from "./tomlDocument.js";

export interface OrchestratorConfig {
  /**
   * The folder the orchestrator agent runs in: an absolute or `~/` path. Its
   * skills and instructions are the ones that folder has. Defaults to
   * `~/orchestrator`; the window's Start makes the folder when it is missing.
   */
  readonly root: string;
  /** The agent profile the window starts it with; absent: the window's default. */
  readonly profile: string | undefined;
  /** GUI or terminal, for the window; absent: the profile's own default. */
  readonly presentation: "gui" | "tui" | undefined;
  /** What the orchestrator is sent for each event; `{EVENT}` is the event. */
  readonly event_prompt: string;
  /**
   * What it is sent when it starts. Absent: `event_prompt` with the `init`
   * event as `{EVENT}`.
   */
  readonly init_prompt: string | undefined;
  /**
   * Which events reach the orchestrator, as patterns over their type:
   * `task.*`, `gate.stalled`, `*`; a pattern starting with `!` takes
   * matching types back out. `init` always goes. See `eventAllowed`.
   */
  readonly events: readonly string[];
  /**
   * The most often a batch of events goes to the orchestrator: `5m`. The
   * person's words (an answer, a message to a task's agent) are not
   * batched and go at once. A batch is what came up since the last one —
   * the edges: nothing is said again on every batch.
   */
  readonly delivery_interval: string;
  /**
   * How long a subject that needs action (`task.stalled`, `gate.stalled`,
   * …: action required) stands before its line is said again (`30m`), for
   * as long as it stands; and how often the plan review (`plan.review`)
   * goes while a task is open. `off`: neither — each is said once.
   */
  readonly state_resend: string;
  /**
   * The percent of a plan window (Claude's 5-hour or weekly, Codex's) at or
   * over which a full Orchestrator switches to saving by itself, and below
   * which (every window under again, after a reset) a saving it entered that
   * way goes back to full (`main/orchestrator/mode.ts`). Default 80.
   */
  readonly saving_threshold: number;
  /**
   * The most tasks running at once in full (`5`): a task with an agent on
   * it, at work or stopped. The run queue's head starts as a slot frees;
   * saving and off run at most `SAVING_MAX_RUNNING` (2) of them. A task
   * waiting for the person's answer takes no slot.
   */
  readonly max_running: number;
  /**
   * Whether DevHub forks the orchestrator's session for each delivery — an
   * event batch, the person's words, an agent handed over — rather than send
   * it to the orchestrator to hand to a fork subagent
   * (`main/orchestrator/forks.ts`). Default on.
   */
  readonly fork_deliveries: boolean;
  /** `[orchestrator.github]`: the GitHub event source. */
  readonly github: OrchestratorGitHubConfig;
  /**
   * The nightly switch to off (`[orchestrator.auto_off]`): at every hour on
   * the hour from `from` until `until` (local time), a mode that is not off
   * goes off, the way the person switching it does — so turned back on at
   * 21:30 it goes off again at 22:00. A guard against forgetting; it never
   * switches anything on. On by default, 20:00–05:00.
   */
  readonly auto_off: OrchestratorAutoOffConfig;
  /** `[[orchestrator.timers]]`: fixed timers, each a `timer.elapsed`. */
  readonly timers: readonly OrchestratorTimerConfig[];
}

export interface OrchestratorGitHubConfig {
  /**
   * The GitHub Projects (v2) boards the orchestrator's population is read
   * from, as `OWNER/NUMBER` (`my-org/7`): their open Issue and pull request
   * cards assigned to you, each with its lane (`Status`). None: the
   * population is empty. Read only; DevHub never moves a card.
   */
  readonly projects: readonly string[];
  /** The base poll interval (`90s`, `2m`); it only ever backs off from here. */
  readonly interval: string;
  /**
   * The person's quiet lanes, where they park cards: a lane gate
   * (`lane-left:`) waits while its cards are in one, and is refused or met
   * when they are not (`quietLaneOf`). Picked by lane name in
   * the settings; matched by the option's id when stored, so a lane renamed
   * on GitHub still matches, else by name.
   */
  readonly quiet_lanes: readonly QuietLane[];
}

/** A lane of a registered Project the person keeps quiet. */
export interface QuietLane {
  /** The Project, as `projects` names it: `OWNER/NUMBER`. */
  readonly project: string;
  /** The lane's name, as the board shows it (`ほぼ完了`). */
  readonly status: string;
  /** Its option's id in the Status field, when known: survives a rename. */
  readonly option?: string;
}

/**
 * The quiet lane an item's card is in, if any: its lane on a Project the
 * person keeps a lane of quiet, by the option's id when both have one,
 * else by name. Undefined: not quiet.
 */
export function quietLaneOf(
  projects: readonly {
    readonly project: string;
    readonly lane: string | null;
    readonly laneId?: string | null;
  }[],
  lanes: readonly QuietLane[],
): QuietLane | undefined {
  for (const one of projects) {
    if (one.lane === null) continue;
    const found = lanes.find(
      (lane) =>
        lane.project.toLowerCase() === one.project.toLowerCase() &&
        (lane.option !== undefined &&
        one.laneId !== undefined &&
        one.laneId !== null
          ? lane.option === one.laneId
          : lane.status === one.lane),
    );
    if (found !== undefined) return found;
  }
  return undefined;
}

export interface OrchestratorAutoOffConfig {
  readonly enabled: boolean;
  /** `HH:MM`, local: the first hour on the hour at or after it is the first switch. */
  readonly from: string;
  /** `HH:MM`, local, not included: the window ends here (it may wrap midnight). */
  readonly until: string;
}

export const DEFAULT_AUTO_OFF: OrchestratorAutoOffConfig = {
  enabled: true,
  from: "20:00",
  until: "05:00",
};

/** `HH:MM`'s minute of the day; undefined when it is not one. */
export function clockMinutes(text: string): number | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(text.trim());
  return match === null ? undefined : Number(match[1]) * 60 + Number(match[2]);
}

/** Whether the local minute of the day `minute` is in `[from, until)`, wrapping midnight. */
function inWindow(minute: number, from: number, until: number): boolean {
  return from <= until
    ? minute >= from && minute < until
    : minute >= from || minute < until;
}

/**
 * The switch due by `now`: the hour on the hour it is in, when that hour
 * and `now` are both in the window — the switch to make now if it was not
 * made (on time, late, or at a wake inside the window after a missed hour).
 * Undefined outside the window, before its first hour (20:30 with from =
 * 20:30), disabled or malformed.
 */
export function autoOffDue(
  config: OrchestratorAutoOffConfig,
  now: number,
): number | undefined {
  const from = clockMinutes(config.from);
  const until = clockMinutes(config.until);
  if (!config.enabled || from === undefined || until === undefined)
    return undefined;
  const date = new Date(now);
  if (!inWindow(date.getHours() * 60 + date.getMinutes(), from, until))
    return undefined;
  if (!inWindow(date.getHours() * 60, from, until)) return undefined;
  date.setMinutes(0, 0, 0);
  return date.getTime();
}

/** The next hour on the hour after `now` that is in the window. */
export function nextAutoOffAt(
  config: OrchestratorAutoOffConfig,
  now: number,
): number | undefined {
  const from = clockMinutes(config.from);
  const until = clockMinutes(config.until);
  if (!config.enabled || from === undefined || until === undefined)
    return undefined;
  const hour = new Date(now);
  hour.setMinutes(0, 0, 0);
  for (let ahead = 1; ahead <= 25; ahead += 1) {
    const at = new Date(hour.getTime());
    at.setHours(hour.getHours() + ahead);
    if (inWindow(at.getHours() * 60, from, until)) return at.getTime();
  }
  return undefined;
}

/** `auto_off`: two clock times, not the same. */
export function autoOffProblem(
  config: OrchestratorAutoOffConfig,
): "auto_off.from" | "auto_off.until" | undefined {
  const from = clockMinutes(config.from);
  if (from === undefined) return "auto_off.from";
  const until = clockMinutes(config.until);
  if (until === undefined || until === from) return "auto_off.until";
  return undefined;
}

export const ORCHESTRATOR_AUTO_OFF_RULE =
  "orchestrator.auto_off.from and until are clock times like 20:00 and 05:00, not the same (the window may wrap midnight); at every hour on the hour in it, the Orchestrator goes off. enabled = false turns it off.";

export const ORCHESTRATOR_AUTO_OFF_KEYS = ["enabled", "from", "until"] as const;

export interface OrchestratorTimerConfig {
  readonly name: string;
  /** `30s`, `5m`, `1h30m`. */
  readonly interval: string;
}

export const EVENT_PLACEHOLDER = "{EVENT}";
/** The same events as JSON: an array of `{ "type": …, …fields }`. */
export const EVENT_JSON_PLACEHOLDER = "{EVENT_JSON}";

/**
 * What reaches the orchestrator unless the settings say otherwise:
 * everything. Each kind left is a signal it acts on; there is no chatter to
 * filter (`docs/orchestrator.md`, "Events").
 */
export const DEFAULT_ORCHESTRATOR_EVENTS: readonly string[] = ["*"];

/**
 * Event types a past DevHub said and this one does not, with the families
 * that have nothing left in them. A pattern in `events` naming one (or `!`
 * one) loads, is left out, and is said once as a retired setting
 * (`retiredEventPatterns`), as a retired key is (`config.ts`).
 */
export const RETIRED_EVENT_TYPES: Readonly<Record<string, string>> = {
  "task.runnable":
    "a task freed in the plan with nobody on it is the state `task.unowned`, its first line saying what freed it",
  "task.obsolete":
    "a task whose linked Issues and pull requests are all closed is the state `task.maybe_done`, its first line saying which closed",
  "usage.threshold":
    "the orchestrator is not woken over usage any more: saving switches by itself at `saving_threshold`, and `devhub --tell usage` reads the windows",
  "plan.unplaced":
    "an unplaced task is refused by `task new`: it needs a deadline, or a place before a task that has one",
  "plan.scope_conflict":
    "an unordered overlap of scopes is refused by `task new` / `task edit --scope`: order them with an edge",
  "escalation.stale":
    "DevHub withdrawing a question is the event `escalation.withdrawn`; the task, nobody moving it, is `task.unowned` / `task.stalled`",
  triage:
    "each thing that needs action is said again, as its own line, every `state_resend` while it stands; the plan review is `plan.review`; a gate's check is `gate.check`",
  needs_action:
    "split into one type per thing that needs action, each said when it starts and again every `state_resend` while it stands: `task.unowned`, `task.stalled`, `gate.stalled`, `agent.untasked`, `item.unowned`, `plan.unplaced`, `plan.behind`, `plan.scope_conflict`, `escalation.stale`, `gate.check`",
  escalation_withdrawn:
    "DevHub withdraws a question whose premise moved before the person answers it (`escalation.stale`); an answer that came in the race is `escalation_answered`, saying what moved",
  "task.integration":
    "an integration is an ordinary task now (`task new … --after A --before B`), made by whoever found the conflict: there is nothing to echo",
  unsettled:
    "split into one type per change (`task.stalled`, `item.unowned`, …): each line names the subject and what to do",
  "escalation.stalled":
    "an agent stopped with nothing settling it is `task.stalled` now",
  "escalation.waiting_reminder":
    "waiting is the plan's now: a task freed when what is before it is satisfied is `task.runnable`",
  "escalation.wait_due":
    "a time is a gate of the plan now: what it frees is `task.runnable`",
  "waiting.changed":
    "waiting is the plan's now: a task freed when what is before it is satisfied is `task.runnable`",
  "task.changed":
    "waiting is the plan's now: a task freed when what is before it is satisfied is `task.runnable`",
  "escalation.human_direct":
    "the person's words to an agent the orchestrator runs are `task.human_direct`",
  "github.assigned":
    "an open Issue assigned to you with nobody on it is `item.unowned`",
  "github.unattended":
    "an open Issue assigned to you with nobody on it is `item.unowned`",
  "github.lane_changed": "`devhub --tell status` gives an item's lane",
  "github.pr_opened": "`devhub --tell status` gives an item's pull request",
  "github.pr_ready": "`devhub --tell status` gives an item's pull request",
  "github.pr_approved":
    "`devhub --tell status` gives an item's review decision",
  "github.changes_requested":
    "`devhub --tell status` gives an item's review decision",
  "github.review_comment":
    "`devhub --tell status` gives an item's unresolved conversations",
  "github.checks": "`devhub --tell status` gives an item's checks",
  "github.pr_merged": "`devhub --tell status` gives an item's pull request",
  "github.pr_closed": "`devhub --tell status` gives an item's pull request",
  "github.review_requested":
    "a pull request assigned to you is an item like an Issue: one nobody settles is `item.unowned`",
  "github.reply":
    "a pull request assigned to you is an item like an Issue: one nobody settles is `item.unowned`",
  "github.*":
    "nothing is said by GitHub itself: an item that needs action is `item.unowned`, its state is `devhub --tell status`",
  "workspace.*": "a Workspace's state is read with `workspace status`",
  "workspace.opened": "a Workspace's state is read with `workspace status`",
  "workspace.closed": "a Workspace's state is read with `workspace status`",
  "workspace.issue_assigned":
    "a Workspace's state is read with `workspace status`",
  "workspace.branch_changed":
    "a Workspace's state is read with `workspace status`",
  "workspace.pr_linked": "a Workspace's state is read with `workspace status`",
  "agent.turn_ended":
    "a managed agent that stops with nothing settling it is `task.stalled` (or `agent.untasked`, with no task)",
  "agent.asked":
    "a managed agent that stops with nothing settling it is `task.stalled` (or `agent.untasked`, with no task)",
  "agent.permission_requested":
    "a managed agent that stops with nothing settling it is `task.stalled` (or `agent.untasked`, with no task)",
  "agent.started":
    "a managed agent that stops with nothing settling it is `task.stalled` (or `agent.untasked`, with no task)",
  "agent.exited": "a task left with no agent on it is `task.unowned`",
  "agent.failed":
    "a managed agent that stops with nothing settling it is `task.stalled` (or `agent.untasked`, with no task)",
};

/** Whether an `events` pattern names a retired type (or an emptied family). */
export function retiredEventPattern(pattern: string): boolean {
  const body = pattern.startsWith("!") ? pattern.slice(1) : pattern;
  return Object.hasOwn(RETIRED_EVENT_TYPES, body);
}

export const DEFAULT_GITHUB_INTERVAL = "90s";
/** `[orchestrator] max_running` when it is not set. */
export const DEFAULT_MAX_RUNNING = 5;
/** The most tasks running at once in saving (and off), at most `max_running`. */
export const SAVING_MAX_RUNNING = 2;
/** `[orchestrator] saving_threshold` when it is not set. */
export const DEFAULT_SAVING_THRESHOLD = 80;

/** `[orchestrator] delivery_interval` when it is not set. */
export const DEFAULT_DELIVERY_INTERVAL = "5m";
/** `[orchestrator] state_resend` when it is not set: every half hour. */
export const DEFAULT_STATE_RESEND = "30m";
/** The shortest `state_resend` (`off` aside): each re-send is a forked turn. */
export const MIN_STATE_RESEND_MS = 10 * 60_000;
/** The most often a batch may go. */
export const MIN_DELIVERY_INTERVAL_MS = 10_000;
/** The fastest DevHub polls GitHub for events, whatever the settings say. */
export const MIN_GITHUB_INTERVAL_MS = 30_000;
/** The fastest a timer may fire. */
export const MIN_TIMER_INTERVAL_MS = 10_000;

export const DEFAULT_EVENT_PROMPT =
  'DevHub からの通知です (対象ごとに 1 行)。各行をそれぞれバックグラウンドの fork サブエージェント (Agent ツールの subagent_type: "fork") に渡して処理し、すぐに戻ってください。\n{EVENT}';

/** Where the orchestrator runs when `[orchestrator] root` is not set. */
export const DEFAULT_ORCHESTRATOR_ROOT = "~/orchestrator";

export const DEFAULT_ORCHESTRATOR: OrchestratorConfig = {
  root: DEFAULT_ORCHESTRATOR_ROOT,
  profile: undefined,
  presentation: undefined,
  event_prompt: DEFAULT_EVENT_PROMPT,
  init_prompt: undefined,
  events: DEFAULT_ORCHESTRATOR_EVENTS,
  delivery_interval: DEFAULT_DELIVERY_INTERVAL,
  state_resend: DEFAULT_STATE_RESEND,
  saving_threshold: DEFAULT_SAVING_THRESHOLD,
  max_running: DEFAULT_MAX_RUNNING,
  fork_deliveries: true,
  github: { projects: [], interval: DEFAULT_GITHUB_INTERVAL, quiet_lanes: [] },
  auto_off: DEFAULT_AUTO_OFF,
  timers: [],
};

export const ORCHESTRATOR_KEYS = [
  "root",
  "profile",
  "presentation",
  "event_prompt",
  "init_prompt",
  "events",
  "delivery_interval",
  "state_resend",
  "saving_threshold",
  "max_running",
  "fork_deliveries",
  "github",
  "auto_off",
  "timers",
] as const;

export const ORCHESTRATOR_GITHUB_KEYS = [
  "projects",
  "interval",
  "quiet_lanes",
] as const;
export const ORCHESTRATOR_QUIET_LANE_KEYS = [
  "project",
  "status",
  "option",
] as const;
export const ORCHESTRATOR_TIMER_KEYS = ["name", "interval"] as const;

export type OrchestratorKey = (typeof ORCHESTRATOR_KEYS)[number];

/** Why a field cannot be what it is, as the key it is about; undefined when all is well. */
export function orchestratorProblem(
  config: OrchestratorConfig,
): string | undefined {
  if (orchestratorRootProblem(config.root)) return "root";
  if (config.profile !== undefined && !isSlug(config.profile)) return "profile";
  if (
    config.presentation !== undefined &&
    config.presentation !== "gui" &&
    config.presentation !== "tui"
  )
    return "presentation";
  if (promptProblem(config.event_prompt)) return "event_prompt";
  if (config.init_prompt !== undefined && promptProblem(config.init_prompt))
    return "init_prompt";
  if (config.events.some(eventPatternProblem)) return "events";
  if (intervalProblem(config.delivery_interval, MIN_DELIVERY_INTERVAL_MS))
    return "delivery_interval";
  if (offOrIntervalProblem(config.state_resend)) return "state_resend";
  if (savingThresholdProblem(config.saving_threshold))
    return "saving_threshold";
  if (maxRunningProblem(config.max_running)) return "max_running";
  if (config.github.projects.some((one) => projectRefProblem(one)))
    return "github.projects";
  if (intervalProblem(config.github.interval, MIN_GITHUB_INTERVAL_MS))
    return "github.interval";
  for (const [index, lane] of config.github.quiet_lanes.entries())
    if (projectRefProblem(lane.project) || lane.status.trim() === "")
      return `github.quiet_lanes[${String(index)}]`;
  const autoOff = autoOffProblem(config.auto_off);
  if (autoOff !== undefined) return autoOff;
  const names = new Set<string>();
  for (const [index, timer] of config.timers.entries()) {
    if (!isTimerName(timer.name) || names.has(timer.name))
      return `timers[${String(index)}].name`;
    names.add(timer.name);
    if (intervalProblem(timer.interval, MIN_TIMER_INTERVAL_MS))
      return `timers[${String(index)}].interval`;
  }
  return undefined;
}

/** `tick`, `review-sweep`: letters, digits, `-` and `_`, at most 40. */
export function isTimerName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/u.test(name);
}

/**
 * An event pattern: a type (`task.stalled`), a family (`escalation.*`), `*`,
 * any of them after `!` to take them out again.
 */
export function eventPatternProblem(pattern: string): boolean {
  const body = pattern.startsWith("!") ? pattern.slice(1) : pattern;
  return !/^(\*|[a-z][a-z0-9_]*(\.([a-z0-9_-]+|\*))*)$/u.test(body);
}

/**
 * Whether an event of `type` reaches the orchestrator under `patterns`: the
 * last pattern that matches decides (`!` excludes), and none matching is no.
 * `init` always does: it is what starts the orchestrator off.
 */
export function eventAllowed(
  type: string,
  patterns: readonly string[],
): boolean {
  if (type === "init") return true;
  let allowed = false;
  for (const pattern of patterns) {
    const negated = pattern.startsWith("!");
    const body = negated ? pattern.slice(1) : pattern;
    if (patternMatches(body, type)) allowed = !negated;
  }
  return allowed;
}

function patternMatches(pattern: string, type: string): boolean {
  if (pattern === "*") return true;
  if (pattern.endsWith(".*")) return type.startsWith(pattern.slice(0, -1));
  return pattern === type;
}

/** `my-org/7`: a Projects (v2) board, by its owner's login and its number. */
export function projectRefProblem(ref: string): boolean {
  return parseProjectRef(ref) === undefined;
}

export function parseProjectRef(
  ref: string,
): { readonly owner: string; readonly number: number } | undefined {
  const match = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/(\d{1,9})$/u.exec(
    ref.trim(),
  );
  if (match === null) return undefined;
  const number = Number(match[2]);
  return number > 0 ? { owner: match[1]!, number } : undefined;
}

/** A board's page on GitHub: `https://github.com/orgs/OWNER/projects/N`. */
export function projectUrl(ref: string): string | undefined {
  const parsed = parseProjectRef(ref);
  return parsed === undefined
    ? undefined
    : `https://github.com/orgs/${parsed.owner}/projects/${String(parsed.number)}`;
}

/** How GitHub polling stands, as the board and `orchestrator status` say it. */
export type GitHubHealth = "active" | "suspended" | "idle" | "backing_off";

/**
 * The polling's health: its mode, except that an active one which last
 * failed, or is slowed or paused by a low rate limit, is backing off — with
 * why. The same thresholds the poller slows down by (`nextDelay`).
 */
export function githubHealth(github: {
  readonly state: "active" | "suspended" | "idle";
  readonly problem?: string;
  readonly rateLimit?: { readonly remaining: number; readonly limit: number };
}): { readonly health: GitHubHealth; readonly why?: string } {
  if (github.state !== "active") return { health: github.state };
  if (github.problem !== undefined)
    return { health: "backing_off", why: github.problem };
  const rate = github.rateLimit;
  if (rate !== undefined) {
    if (rate.remaining <= 100)
      return {
        health: "backing_off",
        why: `rate limit low (${String(rate.remaining)} left)`,
      };
    const share = rate.limit > 0 ? rate.remaining / rate.limit : 1;
    if (share < 0.5)
      return {
        health: "backing_off",
        why: `rate limit at ${String(Math.round(share * 100))}%: polling slower`,
      };
  }
  return { health: "active" };
}

/**
 * The last and the next poll, as the board's GitHub card and `orchestrator
 * status` say them: the last request's send time and how it went, and when
 * the next is to be sent — never shown before the last: while one is out,
 * or when the next follows it at once, "right after this one".
 */
export function pollTimes(github: {
  readonly state: "active" | "suspended" | "idle";
  readonly lastAt?: number;
  readonly lastOutcome?: "ok" | "failed" | "in_flight";
  readonly nextAt?: number;
}): {
  readonly last?: {
    readonly at: number;
    readonly outcome: "ok" | "failed" | "in flight";
  };
  /** A time, or `"right after this one"`. */
  readonly next?: number | "right after this one";
} {
  const { lastAt, lastOutcome, nextAt } = github;
  const last =
    lastAt === undefined
      ? undefined
      : {
          at: lastAt,
          outcome:
            lastOutcome === "in_flight"
              ? ("in flight" as const)
              : (lastOutcome ?? "ok"),
        };
  const next =
    github.state !== "active"
      ? undefined
      : lastOutcome === "in_flight"
        ? ("right after this one" as const)
        : nextAt === undefined
          ? undefined
          : lastAt !== undefined && nextAt <= lastAt
            ? ("right after this one" as const)
            : nextAt;
  return {
    ...(last === undefined ? {} : { last }),
    ...(next === undefined ? {} : { next }),
  };
}

/**
 * `90s`, `5m`, `1h30m`, `2h` as milliseconds; undefined when it is none of
 * those. Bare numbers are refused: a unit is what makes `5` mean something.
 */
export function parseInterval(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^(\d+(ms|s|m|h))+$/u.test(trimmed)) return undefined;
  let total = 0;
  for (const match of trimmed.matchAll(/(\d+)(ms|s|m|h)/gu)) {
    const value = Number(match[1]);
    const unit = match[2];
    total +=
      unit === "h"
        ? value * 3_600_000
        : unit === "m"
          ? value * 60_000
          : unit === "s"
            ? value * 1000
            : value;
  }
  return total;
}

export function intervalProblem(text: string, minimumMs: number): boolean {
  const ms = parseInterval(text);
  return ms === undefined || ms < minimumMs || ms > 7 * 24 * 3_600_000;
}

/** `state_resend`: `off`, or ten minutes to a week. */
export function offOrIntervalProblem(text: string): boolean {
  return text.trim() !== "off" && intervalProblem(text, MIN_STATE_RESEND_MS);
}

/** An `off`-or-interval setting in ms; undefined: off. */
export function offOrInterval(text: string): number | undefined {
  return text.trim() === "off" ? undefined : parseInterval(text);
}

/** `90s`, `5m`, `1h30m`: an interval as a person writes one. */
export function formatInterval(ms: number): string {
  if (ms % 1000 !== 0) return `${String(ms)}ms`;
  let seconds = ms / 1000;
  const hours = Math.floor(seconds / 3600);
  seconds -= hours * 3600;
  const minutes = Math.floor(seconds / 60);
  seconds -= minutes * 60;
  return (
    [
      hours > 0 ? `${String(hours)}h` : "",
      minutes > 0 ? `${String(minutes)}m` : "",
      seconds > 0 ? `${String(seconds)}s` : "",
    ].join("") || "0s"
  );
}

export const ORCHESTRATOR_EVENTS_RULE =
  "orchestrator.events lists event types (task.stalled), families (escalation.*) or *, each optionally after ! to exclude it.";

export const ORCHESTRATOR_GITHUB_RULE = `orchestrator.github.projects lists Projects boards as OWNER/NUMBER (my-org/7); orchestrator.github.interval is like 90s or 2m, at least ${String(MIN_GITHUB_INTERVAL_MS / 1000)}s.`;

export const ORCHESTRATOR_DELIVERY_RULE = `orchestrator.delivery_interval is like 5m or 90s, at least ${String(MIN_DELIVERY_INTERVAL_MS / 1000)}s: the most often a batch of events goes.`;

export const ORCHESTRATOR_RESEND_RULE =
  "orchestrator.state_resend is off, or like 30m: at least 10m, at most 7 days.";

export const ORCHESTRATOR_TIMER_RULE = `Each [[orchestrator.timers]] has a name (letters, digits, - and _; each once) and an interval like 5m or 1h, at least ${String(MIN_TIMER_INTERVAL_MS / 1000)}s.`;

/** `max_running`: a whole number from 1 to 20. */
export function maxRunningProblem(count: number): boolean {
  return !Number.isInteger(count) || count < 1 || count > 20;
}

export const ORCHESTRATOR_MAX_RUNNING_RULE =
  "orchestrator.max_running is a whole number from 1 to 20 (5): the most tasks running at once in full; saving and off: at most 2. A task awaiting an answer takes no slot.";

/** `saving_threshold`: a whole percent from 1 to 100. */
export function savingThresholdProblem(threshold: number): boolean {
  return !Number.isInteger(threshold) || threshold < 1 || threshold > 100;
}

export const ORCHESTRATOR_SAVING_THRESHOLD_RULE =
  "orchestrator.saving_threshold is a whole percent from 1 to 100 (80): at or over it, in any plan window, a full Orchestrator switches to saving.";

/** `root` is an absolute path, `~`, or one starting with `~/`. */
export function orchestratorRootProblem(root: string): boolean {
  return (
    root.includes("\0") ||
    !(root.startsWith("/") || root === "~" || root.startsWith("~/"))
  );
}

/** A prompt has some text in it, and no null character. */
export function promptProblem(prompt: string): boolean {
  return prompt.trim().length === 0 || prompt.includes("\0");
}

export const ORCHESTRATOR_ROOT_RULE =
  "orchestrator.root is an absolute path, or one starting with ~/ (or ~ on its own): the folder the orchestrator agent runs in.";

export const ORCHESTRATOR_PROMPT_RULE =
  "An orchestrator prompt has some text in it, and no null character. {EVENT} is replaced by the event, {EVENT_JSON} by the same as JSON.";

/**
 * `template` with every `{EVENT}` replaced by `event`, and every
 * `{EVENT_JSON}` by `json`; one with neither gets the event after it.
 */
export function renderEventPrompt(
  template: string,
  event: string,
  json?: string,
): string {
  const hasText = template.includes(EVENT_PLACEHOLDER);
  const hasJson = template.includes(EVENT_JSON_PLACEHOLDER);
  if (!hasText && !hasJson) return `${template}\n\n${event}`;
  return template
    .split(EVENT_JSON_PLACEHOLDER)
    .map((part) => part.split(EVENT_PLACEHOLDER).join(event))
    .join(json ?? "[]");
}

/**
 * `[orchestrator]` as the document writes it: what is set, and the event
 * filter, the GitHub table and the timers only when they are not the
 * defaults, so a file nobody customised stays short.
 */
export function orchestratorDocument(
  config: OrchestratorConfig,
): Record<string, TomlValue> {
  const document: Record<string, TomlValue> = {};
  if (config.root !== DEFAULT_ORCHESTRATOR_ROOT) document["root"] = config.root;
  for (const key of [
    "profile",
    "presentation",
    "event_prompt",
    "init_prompt",
  ] as const) {
    const value = config[key];
    if (value !== undefined) document[key] = value;
  }
  if (
    config.events.length !== DEFAULT_ORCHESTRATOR_EVENTS.length ||
    config.events.some(
      (one, index) => one !== DEFAULT_ORCHESTRATOR_EVENTS[index],
    )
  )
    document["events"] = [...config.events];
  if (config.delivery_interval !== DEFAULT_DELIVERY_INTERVAL)
    document["delivery_interval"] = config.delivery_interval;
  if (config.state_resend !== DEFAULT_STATE_RESEND)
    document["state_resend"] = config.state_resend;
  if (config.saving_threshold !== DEFAULT_SAVING_THRESHOLD)
    document["saving_threshold"] = config.saving_threshold;
  if (config.max_running !== DEFAULT_MAX_RUNNING)
    document["max_running"] = config.max_running;
  if (!config.fork_deliveries) document["fork_deliveries"] = false;
  const github: Record<string, TomlValue> = {};
  if (config.github.projects.length > 0)
    github["projects"] = [...config.github.projects];
  if (config.github.interval !== DEFAULT_GITHUB_INTERVAL)
    github["interval"] = config.github.interval;
  if (config.github.quiet_lanes.length > 0)
    github["quiet_lanes"] = config.github.quiet_lanes.map((lane) => ({
      project: lane.project,
      status: lane.status,
      ...(lane.option === undefined ? {} : { option: lane.option }),
    }));
  if (Object.keys(github).length > 0) document["github"] = github;
  const autoOff: Record<string, TomlValue> = {};
  if (!config.auto_off.enabled) autoOff["enabled"] = false;
  if (config.auto_off.from !== DEFAULT_AUTO_OFF.from)
    autoOff["from"] = config.auto_off.from;
  if (config.auto_off.until !== DEFAULT_AUTO_OFF.until)
    autoOff["until"] = config.auto_off.until;
  if (Object.keys(autoOff).length > 0) document["auto_off"] = autoOff;
  if (config.timers.length > 0)
    document["timers"] = config.timers.map((timer) => ({
      name: timer.name,
      interval: timer.interval,
    }));
  return document;
}
