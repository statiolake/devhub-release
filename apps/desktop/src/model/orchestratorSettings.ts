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

import type { GitHubApiWire } from "../ipc/contract.js";
import { CLAUDE_EFFORTS } from "./cliDefaults.js";
import { MODEL_ALIASES, modelProblem } from "./agentModel.js";
import { apiLimited, rateVerdict } from "./githubBudget.js";
import { isSlug, ORCHESTRATOR_LAUNCH_ID } from "./domain.js";
import {
  DEFAULT_ORCHESTRATOR_PERMISSIONS,
  permissionProblem,
} from "./orchestratorPermissions.js";
import type { TomlValue } from "./tomlDocument.js";
import {
  projectWorkflowsDocument,
  type ProjectWorkflows,
} from "./projectWorkflow.js";

export interface OrchestratorConfig {
  /**
   * The folder the orchestrator agent runs in: an absolute or `~/` path. Its
   * skills and instructions are the ones that folder has. Defaults to
   * `~/orchestrator`; the window's Start makes the folder when it is missing.
   */
  readonly root: string;
  /**
   * The model of the orchestrator's own session (the router, the reviewer):
   * its one `--model`. Absent: `[agents.claude] model`, as for every Claude
   * session DevHub starts (`model/cliDefaults.ts`). The orchestrator always
   * runs Claude Code; there is no profile of its own. It is also what
   * every fork of it runs on: each delivery is a fork of the router's
   * session (`main/orchestrator/forks.ts`), so it shares the router's
   * context, charter and kind, and runs this model and `effort` — except a
   * gate check, a fresh session on `[orchestrator.purposes] gate_checker`.
   */
  readonly model: string | undefined;
  /** Its `--effort` (`CLAUDE_EFFORTS`); absent: `[agents.claude] effort`. */
  readonly effort: string | undefined;
  /**
   * The model the screener runs on (`model/screener.ts`): its one
   * `--model` over the `quick_text` profile its session starts on, when
   * that profile is Claude's (another kind runs its profile's own). Default
   * `DEFAULT_SCREENER_MODEL`, Claude's lightest.
   */
  readonly screener_model: string;
  /**
   * The environment of every orchestrator session (the router and its forks): `CLAUDE_CODE_AUTO_COMPACT_WINDOW = "256000"`, say.
   * Over DevHub's own launch environment.
   */
  readonly env: Readonly<Record<string, string>>;
  /** What the orchestrator is sent for each event; `{EVENT}` is the event. */
  readonly event_prompt: string;
  /**
   * What it is sent when it starts. Absent: `event_prompt` with the `devhub.init`
   * event as `{EVENT}`.
   */
  readonly init_prompt: string | undefined;
  /**
   * The person's policy, in their own words, for choosing a member's purpose
   * or profile (`--purpose`, `--profile`): 「実装は通常は Sonnet、重ければ
   * Opus。レビュー系は Codex が得意」. Put in the leader's charter (section
   * 14); absent: the charter's short default (`DEFAULT_WORKER_GUIDE`).
   */
  readonly worker_guide: string | undefined;
  /**
   * The profiles whose members settle their plan with the leader before a
   * large change (`plan_first = ["claude-haiku", "codex-luna-medium"]`):
   * the person's own list of the models that, left to themselves, may go
   * a long way in a wrong direction. A member started on one of them for a
   * task is told so in its first message (`planFirstProfile`, the injected
   * text `plan_first`): before a large change it raises its plan as a
   * plain escalation and starts only on the leader's LGTM, which the leader gives
   * itself. Every other profile works on by itself. Empty by default.
   */
  readonly plan_first: readonly string[];
  /**
   * `[orchestrator.texts]`: DevHub's injected texts the person replaced, by
   * name (`model/injectedTexts.ts`); each takes only its own placeholders.
   */
  readonly texts: Readonly<Record<string, string>>;
  /**
   * Which events reach the orchestrator, as patterns over their type:
   * `task.*`, `gate.check`, `*`; a pattern starting with `!` takes
   * matching types back out. `devhub.init` always goes. See `eventAllowed`.
   */
  readonly events: readonly string[];
  /**
   * The `devhub --tell` operations the person lets the orchestrator run
   * without asking them each time (`agent stop`, `task`): DevHub says so in
   * their place first in each orchestrator session, and as Claude permission
   * rules. Nothing irreversible is ever granted. See `orchestratorPermissions.ts`.
   */
  readonly permissions: readonly string[];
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
  /**
   * `[orchestrator.purposes]`: the profiles each purpose (`PURPOSES`) runs
   * on, by priority. DevHub fixes which purpose its own launches use
   * (`deliveryPurpose` for gate checks, `quick_text` for its short text steps);
   * the orchestrator names an agent's with `--purpose` (`solver` without
   * one). See `pickPurposeProfile`.
   */
  readonly purposes: OrchestratorPurposes;
  /**
   * At or over this percent of a provider's usage window (Claude's 5-hour
   * or weekly, Codex's), its profiles are skipped by `pickPurposeProfile` until
   * the window resets. Default `DEFAULT_USAGE_LIMIT_PERCENT` (90).
   */
  readonly usage_limit_percent: number;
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

/**
 * What DevHub (or the orchestrator) starts a session for. Each is mapped to
 * its own profiles, so a cheap profile can check gates while a strong one
 * solves, and the person tunes one use without moving the others:
 *
 * - `quick_text`: DevHub's short natural-language steps, each a fresh GUI
 *   session on a (typically bare) profile (`quickAsk.ts`): a decision's
 *   summary, the open escalations a worded answer touches, the wait audit's
 *   judgment; also text-only agents;
 * - `gate_checker`: a delivery of `gate.check` events alone — a short fresh
 *   session (not a fork) on a lightweight model, any kind, that only says
 *   whether each gate's condition is met (`orchestratorCharter.ts`, `gate`);
 *   whether a gate is still right is the plan review's;
 * - `chore`: an agent on a simple, mechanical chore;
 * - `research`: an agent that investigates and reports, changing nothing;
 * - `solver`: an agent that implements (the default agent);
 * - `review_light`: an agent reviewing a change for plain mistakes;
 * - `review_deep`: an agent reviewing at the level of analysis and design.
 *
 * There is no `handler` nor `screener`: every other delivery — the
 * leader's screening of a member's escalation included — is a fork of the
 * router on `[orchestrator] model` / `effort`; the screener before it is a
 * `quick_text` step on `[orchestrator] screener_model`.
 */
export const PURPOSES = [
  "quick_text",
  "gate_checker",
  "chore",
  "research",
  "solver",
  "review_light",
  "review_deep",
] as const;
export type Purpose = (typeof PURPOSES)[number];
/** The purposes the orchestrator may start an agent for (`--purpose`). */
export const AGENT_PURPOSES: readonly Purpose[] = [
  "quick_text",
  "chore",
  "research",
  "solver",
  "review_light",
  "review_deep",
];
/** An agent started without `--purpose` or `--profile`. */
export const DEFAULT_PURPOSE: Purpose = "solver";
/**
 * Each purpose's profiles, by priority: the first usable now is the one a new
 * session starts on (`pickPurposeProfile`). The file takes one id or a list.
 */
export type OrchestratorPurposes = Readonly<
  Partial<Record<Purpose, readonly string[]>>
>;

export function isPurpose(value: string): value is Purpose {
  return (PURPOSES as readonly string[]).includes(value);
}

/**
 * DevHub's fixed fallbacks, the purpose itself first, used when a purpose
 * is unset or every profile of it is unusable. An agent's chain ends at
 * `solver` (`quick_text` and the gate checker's through `chore`); when no
 * purpose in the chain names a profile, the orchestrator's own launch
 * (`[orchestrator] model`). A step that is only an optimisation reads
 * `quick_text` alone and is skipped without it (`relatedEscalations`, the decision summary).
 */
export const PURPOSE_FALLBACK: Readonly<Record<Purpose, readonly Purpose[]>> = {
  quick_text: ["quick_text", "chore", "solver"],
  gate_checker: ["gate_checker", "chore", "solver"],
  chore: ["chore", "solver"],
  research: ["research", "solver"],
  solver: ["solver"],
  review_light: ["review_light", "review_deep", "solver"],
  review_deep: ["review_deep", "solver"],
};

/** Why a profile cannot start a session now. */
export interface Unusable {
  /** `claude`, `codex`, … (its kind): what is exhausted. */
  readonly provider: string;
  /** In words: `5 時間枠 93%`, `usage limit`, `not installed`. */
  readonly why: string;
  /** When it is expected back (epoch ms), when known. */
  readonly until?: number;
}

export type PurposePick =
  /** The first usable profile, of `purpose` (the asked one or a fallback). */
  | {
      readonly kind: "profile";
      readonly profile: string;
      readonly purpose: Purpose;
      /** Picked in the paid pass: the paid route it runs on. */
      readonly route?: "api" | "extra-usage";
    }
  /** No purpose in the chain names a profile: the orchestrator's own launch. */
  | { readonly kind: "unset" }
  /** Every profile named is unusable now, each with why. */
  | {
      readonly kind: "exhausted";
      readonly skipped: readonly {
        readonly profile: string;
        readonly unusable: Unusable;
      }[];
      /** The earliest known `until`. */
      readonly until?: number;
    };

/**
 * The profile a new session of `purpose` starts on, subscriptions before
 * pay-per-use, in two passes over the whole chain (the purpose's list, then
 * each fallback's, `PURPOSE_FALLBACK`):
 *
 * 1. `subscription`: the first profile usable on its own plan;
 * 2. `paid`: else the first usable through a paid route (Claude's API key
 *    or extra usage, `purposeUsability`), with the route.
 *
 * So every fallback purpose's plans are tried before any paid route. Evaluated
 * at each start; a running session is never moved.
 */
export function pickPurposeProfile(
  purposes: OrchestratorPurposes,
  purpose: Purpose,
  unusable: (
    profile: string,
    pass: "subscription" | "paid",
  ) => Unusable | { readonly route: "api" | "extra-usage" } | undefined = () =>
    undefined,
  chain: readonly Purpose[] = PURPOSE_FALLBACK[purpose],
): PurposePick {
  let skipped: { profile: string; unusable: Unusable }[] = [];
  for (const pass of ["subscription", "paid"] as const) {
    skipped = [];
    for (const one of chain)
      for (const profile of purposes[one] ?? []) {
        const why = unusable(profile, pass);
        if (why === undefined)
          return { kind: "profile", profile, purpose: one };
        if ("route" in why)
          return { kind: "profile", profile, purpose: one, route: why.route };
        skipped.push({ profile, unusable: why });
      }
  }
  if (skipped.length === 0) return { kind: "unset" };
  const untils = skipped.flatMap((one) =>
    one.unusable.until === undefined ? [] : [one.unusable.until],
  );
  return {
    kind: "exhausted",
    skipped,
    ...(untils.length === 0 ? {} : { until: Math.min(...untils) }),
  };
}

/**
 * Whether a member on `profile` settles its plan with the leader before a
 * large change: the one place that decides it, `[orchestrator] plan_first`.
 */
export function planFirstProfile(
  config: Pick<OrchestratorConfig, "plan_first">,
  profile: string,
): boolean {
  return config.plan_first.includes(profile);
}

/**
 * `purposes` as an agent that works picks from: every bare profile
 * (`[[agent_profiles]] bare = true`, no tools and so no `devhub` CLI) left
 * out. A member, a gate checker or a reopened agent must use tools and
 * report, so on a purpose whose profiles are all bare it falls to the
 * purpose's fallbacks (`PURPOSE_FALLBACK`), as for an unset purpose. Only
 * DevHub's own quick_text questions run on a bare profile
 * (`docs/agent-gui.md`, "Bare profiles").
 */
export function workingPurposes(
  purposes: OrchestratorPurposes,
  bare: (profile: string) => boolean,
): OrchestratorPurposes {
  return Object.fromEntries(
    Object.entries(purposes).map(([purpose, profiles]) => [
      purpose,
      (profiles ?? []).filter((profile) => !bare(profile)),
    ]),
  );
}

/** The first profile `purpose`'s chain names, usable or not; undefined: none. */
export function purposeProfile(
  purposes: OrchestratorPurposes,
  purpose: Purpose,
): string | undefined {
  const pick = pickPurposeProfile(purposes, purpose);
  return pick.kind === "profile" ? pick.profile : undefined;
}

/** The default of `[orchestrator] usage_limit_percent`. */
export const DEFAULT_USAGE_LIMIT_PERCENT = 90;

/** The loop's turn that screens one member's escalation (`events.ts`). */
export const SCREENING_KIND = "devhub.screening";

/**
 * The purpose a delivery of these kinds is handled on, fixed by DevHub:
 * `gate_checker` when every one is a `gate.check` (reading whether a
 * condition is met, with the CLI, acts for nobody), a fresh session; else
 * none — the router's own model, `[orchestrator] model` / `effort`, as a
 * fork of the router's session (the screening of a member's escalation
 * included).
 */
export function deliveryPurpose(
  kinds: readonly string[],
): "gate_checker" | undefined {
  if (kinds.length > 0 && kinds.every((kind) => kind === "gate.check"))
    return "gate_checker";
  return undefined;
}

export interface OrchestratorGitHubConfig {
  /**
   * The GitHub Projects (v2) boards the orchestrator's population is read
   * from, as `OWNER/NUMBER` (`my-org/7`): their open Issue and pull request
   * cards assigned to you, each with its lane (`Status`). None: the
   * population is empty. Project workflow entry and correction can change
   * the placement of a task's Issue.
   */
  readonly projects: readonly string[];
  /** The base poll interval (`90s`, `2m`); it only ever backs off from here. */
  readonly interval: string;
  readonly workflows?: ProjectWorkflows;
  /**
   * The workflow (one of `workflows`, by its `OWNER/N`) of a task whose
   * controlling Issue is on no Project with one (docs/orchestrator.md,
   * "Workflows"). Absent: such a task has none, and its work is free.
   */
  readonly default_workflow?: string;
}

/** The same Project, as `OWNER/NUMBER` ignoring case. */
export function sameProject(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export interface OrchestratorAutoOffConfig {
  readonly enabled: boolean;
  /** `HH:MM`, local: the first hour on the hour at or after it is the first switch. */
  readonly from: string;
  /** `HH:MM`, local, not included: the window ends here (it may wrap midnight). */
  readonly until: string;
}

export const DEFAULT_AUTO_OFF: OrchestratorAutoOffConfig = {
  enabled: false,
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
  "orchestrator.auto_off.from and until are clock times like 20:00 and 05:00, not the same (the window may wrap midnight); at every hour on the hour in it, the Orchestrator goes off. enabled = true turns it on (off by default).";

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
 * filter (`docs/orchestrator.md`, "What goes to the leader, and how").
 */
export const DEFAULT_ORCHESTRATOR_EVENTS: readonly string[] = ["*"];

/** Why an agent taken back from the orchestrator is said no more. */
const NO_TAKING_BACK =
  "the person no longer takes an agent back from the orchestrator: a task freed is another agent's, and the person talks to a member directly (`direct_talk`)";

/**
 * Event types a past DevHub said and this one does not, with the families
 * that have nothing left in them. A pattern in `events` naming one (or `!`
 * one) is refused, saying this, as a retired key is (`config.ts`,
 * `REFUSED_KEYS`).
 */
export const RETIRED_EVENT_TYPES: Readonly<Record<string, string>> = {
  init: "renamed `devhub.init`",
  escalation_answered: "renamed `person.answered`",
  request: "renamed `person.new_request`",
  agent_managed: "renamed `person.manage_agent`",
  agent_unmanaged: NO_TAKING_BACK,
  "human.unmanage_agent": NO_TAKING_BACK,
  "human.answered": "renamed `person.answered`",
  "human.new_request": "renamed `person.new_request`",
  "human.manage_agent": "renamed `person.manage_agent`",
  "human.*": "renamed `person.*`: the person's own words and acts",
  "plan.review": "renamed `timer.review_plan`",
  "task.idle":
    "a task nobody moves goes through the loop: its member is told it is not moving (`no_progress`), or the leader that it has no member (`start_member`), each climbing the one ladder (member, leader, a bug report to the master)",
  "task.maybe_done":
    "a task whose Issue and pull requests are closed or merged is closed by DevHub's completion evaluator, with its cleanup: nothing is said",
  "gate.stalled":
    "a gate past its expected time is said to the leader once, by a turn of its own about the gate (`devhub.gate_overdue`), naming the tasks it holds",
  "task.human_direct":
    "the person talking to a task's member raises `direct_talk` on the task, a rule kind for the leader: catch up on the conversation, then answer it",
  "escalation.withdrawn":
    "DevHub withdraws an agent's escalation when its member runs or when the person re-checks them all (「一括再確認」), telling its raiser to look again; the premise is checked when the answer arrives",
  "task.unowned":
    "a task nobody moves goes through the loop: its member is told it is not moving (`no_progress`), or the leader that it has no member (`start_member`), each climbing the one ladder (member, leader, a bug report to the master)",
  "task.stalled":
    "a task nobody moves goes through the loop: its member is told it is not moving (`no_progress`), or the leader that it has no member (`start_member`), each climbing the one ladder (member, leader, a bug report to the master)",
  "task.runnable":
    "a task freed in the plan goes through the loop: with nobody on it, the leader is asked for a member (`task.notice`)",
  "task.obsolete":
    "a task whose Issue and pull requests are closed or merged is closed by DevHub's completion evaluator, with its cleanup: nothing is said",
  "usage.threshold":
    "the orchestrator is not woken over usage any more: saving switches by itself at `saving_threshold`, and `devhub --tell usage` reads the windows",
  "plan.unplaced":
    "there are no unplaced tasks any more: a deadline is optional, set only when one is explicitly given, and a task with none is neither refused nor flagged",
  "plan.scope_conflict":
    "an unordered overlap of scopes is refused by `task new` / `task edit --scope`: order them with an edge",
  "escalation.stale":
    "DevHub no longer withdraws a question whose premise moved: the premise is checked when the answer arrives, and an answer on a moved one is `person.answered`, saying what moved",
  triage:
    "each thing that needs action is said once, as its own line, on its onset; the plan review is `timer.review_plan`; a gate's check is `gate.check`",
  needs_action:
    "split into one type per thing that needs action, each said once, on its onset: `agent.untasked`, `gate.check`; what the leader settles about a task is a rule kind of escalation",
  escalation_withdrawn:
    "DevHub no longer withdraws a question whose premise moved: the premise is checked when the answer arrives, and an answer on a moved one is `person.answered`, saying what moved",
  "task.integration":
    "an integration is an ordinary task now (`task new … --after A --before B`), made by whoever found the conflict: there is nothing to echo",
  unsettled:
    "split into one type per change (`agent.untasked`, `gate.check`): each line names the subject and what to do; what the leader settles about a task is a rule kind of escalation",
  "escalation.stalled":
    "a managed agent that stops with nothing settling it is the loop's: its task's `no_progress` or `start_member`; with no task, `agent.untasked`",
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
    "an open Issue assigned to you with nobody on it gets a task of its own, made by DevHub",
  "github.unattended":
    "an open Issue assigned to you with nobody on it gets a task of its own, made by DevHub",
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
    "a pull request assigned to you is an item like an Issue: one no task covers gets a task of its own, made by DevHub",
  "github.reply":
    "a pull request assigned to you is an item like an Issue: one no task covers gets a task of its own, made by DevHub",
  "github.*":
    "nothing is said by GitHub itself: an item no task covers gets a task made by DevHub, its state is `devhub --tell status`",
  "item.unowned":
    "gone: an open item assigned to you on a registered Project that no task's cards cover gets a task of its own, made by DevHub (its title, the item linked)",
  "workspace.*": "a Workspace's state is read with `workspace status`",
  "workspace.opened": "a Workspace's state is read with `workspace status`",
  "workspace.closed": "a Workspace's state is read with `workspace status`",
  "workspace.issue_assigned":
    "a Workspace's state is read with `workspace status`",
  "workspace.branch_changed":
    "a Workspace's state is read with `workspace status`",
  "workspace.pr_linked": "a Workspace's state is read with `workspace status`",
  "agent.turn_ended":
    "a managed agent that stops with nothing settling it is the loop's: its task's `no_progress` or `start_member`; with no task, `agent.untasked`",
  "agent.asked":
    "a managed agent that stops with nothing settling it is the loop's: its task's `no_progress` or `start_member`; with no task, `agent.untasked`",
  "agent.permission_requested":
    "a managed agent that stops with nothing settling it is the loop's: its task's `no_progress` or `start_member`; with no task, `agent.untasked`",
  "agent.started":
    "a managed agent that stops with nothing settling it is the loop's: its task's `no_progress` or `start_member`; with no task, `agent.untasked`",
  "agent.exited":
    "a task left with no agent on it goes through the loop: the leader is asked for a member (`task.notice`)",
  "agent.failed":
    "a managed agent that stops with nothing settling it is the loop's: its task's `no_progress` or `start_member`; with no task, `agent.untasked`",
  "task.needs_handling":
    "gone: a task's facts are told one at a time on one ladder (`task.notice` to the leader: `wait_unrecorded`, `workflow_unmatched`, `no_progress` after its member, …), and a gate past its expected time is `devhub.gate_overdue`",
  "task.start_member":
    "renamed `task.notice`: the loop's notices to the leader (`start_member` among them), which `events` does not filter",
  "custom.escalation_screening":
    "renamed `devhub.screening`: DevHub's own lines are `devhub.*`, which `events` does not filter (`custom.*` is a script's, `orchestrator emit`)",
  "custom.member_question":
    "renamed `devhub.member_question`: DevHub's own lines are `devhub.*`, which `events` does not filter (`custom.*` is a script's, `orchestrator emit`)",
  "custom.untracked_issues":
    "renamed `devhub.untracked_issues`: DevHub's own lines are `devhub.*`, which `events` does not filter (`custom.*` is a script's, `orchestrator emit`)",
  "custom.dependency_sync":
    "renamed `devhub.dependency_sync`: DevHub's own lines are `devhub.*`, which `events` does not filter (`custom.*` is a script's, `orchestrator emit`)",
  "custom.gate_removed":
    "renamed `devhub.gate_removed`: DevHub's own lines are `devhub.*`, which `events` does not filter (`custom.*` is a script's, `orchestrator emit`)",
  "custom.workflow_reset":
    "renamed `devhub.workflow_reset`: DevHub's own lines are `devhub.*`, which `events` does not filter (`custom.*` is a script's, `orchestrator emit`)",
  "custom.links_changed":
    "renamed `devhub.links_changed`: DevHub's own lines are `devhub.*`, which `events` does not filter (`custom.*` is a script's, `orchestrator emit`)",
  "custom.escalation_leader":
    "gone: what was held for the leader is a notice (`task.notice`), and a member's escalation is screened by a leader turn (`devhub.screening`)",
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
/** The fastest DevHub polls GitHub for events, whatever the settings say. */
export const MIN_GITHUB_INTERVAL_MS = 30_000;
/** The fastest a timer may fire. */
export const MIN_TIMER_INTERVAL_MS = 10_000;

export const DEFAULT_EVENT_PROMPT = "{EVENT}";

/** Where the orchestrator runs when `[orchestrator] root` is not set. */
export const DEFAULT_ORCHESTRATOR_ROOT = "~/orchestrator";

/**
 * What the orchestrator's sessions run: Claude Code — the command of the
 * first Claude profile (where the person's Claude is), else `claude` —
 * with `--model` / `--effort` from `[orchestrator]` and its `env`, in
 * DevHub's conversation view. Nothing else of a profile is needed: what
 * `[orchestrator]` leaves out is filled in from `[agents.claude]` at the
 * launch, as for every profile (`withCliDefaults`).
 */
export function orchestratorLaunchProfile(
  config: Pick<OrchestratorConfig, "model" | "effort" | "env">,
  profiles: readonly {
    readonly kind: string;
    readonly command: string;
  }[],
): {
  readonly id: string;
  readonly display_name: string;
  readonly kind: "claude";
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly presentation: "gui";
} {
  return {
    id: ORCHESTRATOR_LAUNCH_ID,
    display_name: "Orchestrator",
    kind: "claude",
    command: profiles.find((one) => one.kind === "claude")?.command ?? "claude",
    args: [
      ...(config.model === undefined ? [] : ["--model", config.model]),
      ...(config.effort === undefined ? [] : ["--effort", config.effort]),
    ],
    env: { ...config.env },
    presentation: "gui",
  };
}

/** The screener's model unless set: Claude's lightest alias (`MODEL_ALIASES`, cheapest first). */
export const DEFAULT_SCREENER_MODEL: string = MODEL_ALIASES[0];

export const DEFAULT_ORCHESTRATOR: OrchestratorConfig = {
  root: DEFAULT_ORCHESTRATOR_ROOT,
  model: undefined,
  effort: undefined,
  screener_model: DEFAULT_SCREENER_MODEL,
  env: {},
  event_prompt: DEFAULT_EVENT_PROMPT,
  init_prompt: undefined,
  worker_guide: undefined,
  plan_first: [],
  texts: {},
  events: DEFAULT_ORCHESTRATOR_EVENTS,
  permissions: DEFAULT_ORCHESTRATOR_PERMISSIONS,
  saving_threshold: DEFAULT_SAVING_THRESHOLD,
  max_running: DEFAULT_MAX_RUNNING,
  fork_deliveries: true,
  purposes: {},
  usage_limit_percent: DEFAULT_USAGE_LIMIT_PERCENT,
  github: {
    projects: [],
    interval: DEFAULT_GITHUB_INTERVAL,
  },
  auto_off: DEFAULT_AUTO_OFF,
  timers: [],
};

export const ORCHESTRATOR_KEYS = [
  "root",
  "model",
  "effort",
  "screener_model",
  "env",
  "event_prompt",
  "init_prompt",
  "worker_guide",
  "plan_first",
  "texts",
  "events",
  "permissions",
  "saving_threshold",
  "max_running",
  "fork_deliveries",
  "purposes",
  "usage_limit_percent",
  "github",
  "auto_off",
  "timers",
] as const;

export const ORCHESTRATOR_GITHUB_KEYS = [
  "projects",
  "interval",
  "workflows",
  "default_workflow",
] as const;
export const ORCHESTRATOR_TIMER_KEYS = ["name", "interval"] as const;

export type OrchestratorKey = (typeof ORCHESTRATOR_KEYS)[number];

/** Why a field cannot be what it is, as the key it is about; undefined when all is well. */
export function orchestratorProblem(
  config: OrchestratorConfig,
): string | undefined {
  if (orchestratorRootProblem(config.root)) return "root";
  if (config.model !== undefined && config.model.trim() === "") return "model";
  if (
    config.effort !== undefined &&
    !(CLAUDE_EFFORTS as readonly string[]).includes(config.effort)
  )
    return "effort";
  if (modelProblem(config.screener_model) !== undefined)
    return "screener_model";
  if (promptProblem(config.event_prompt)) return "event_prompt";
  if (config.init_prompt !== undefined && promptProblem(config.init_prompt))
    return "init_prompt";
  if (config.events.some(eventPatternProblem)) return "events";
  if (config.permissions.some((one) => permissionProblem(one) !== undefined))
    return "permissions";
  if (savingThresholdProblem(config.saving_threshold))
    return "saving_threshold";
  if (maxRunningProblem(config.max_running)) return "max_running";
  if (config.plan_first.some((one) => !isSlug(one))) return "plan_first";
  for (const [purpose, profiles] of Object.entries(config.purposes))
    if (
      !isPurpose(purpose) ||
      profiles === undefined ||
      profiles.length === 0 ||
      profiles.some((one) => !isSlug(one))
    )
      return `purposes.${purpose}`;
  if (
    !Number.isFinite(config.usage_limit_percent) ||
    config.usage_limit_percent <= 0 ||
    config.usage_limit_percent > 100
  )
    return "usage_limit_percent";
  if (config.github.projects.some((one) => projectRefProblem(one)))
    return "github.projects";
  if (intervalProblem(config.github.interval, MIN_GITHUB_INTERVAL_MS))
    return "github.interval";
  const workflowProjects = new Set<string>();
  for (const project of Object.keys(config.github.workflows ?? {})) {
    if (
      !config.github.projects.some((registered) =>
        sameProject(registered, project),
      ) ||
      workflowProjects.has(project.trim().toLowerCase())
    )
      return `github.workflows.${project}`;
    workflowProjects.add(project.trim().toLowerCase());
  }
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
 * An event pattern: a type (`gate.check`), a family (`timer.*`), `*`,
 * any of them after `!` to take them out again.
 */
export function eventPatternProblem(pattern: string): boolean {
  const body = pattern.startsWith("!") ? pattern.slice(1) : pattern;
  return !/^(\*|[a-z][a-z0-9_]*(\.([a-z0-9_-]+|\*))*)$/u.test(body);
}

/**
 * Whether an event of `type` reaches the orchestrator under `patterns`: the
 * last pattern that matches decides (`!` excludes), and none matching is no.
 * `devhub.init` always does: it is what starts the orchestrator off.
 */
export function eventAllowed(
  type: string,
  patterns: readonly string[],
): boolean {
  // DevHub's own lines (its start, the loop's turns) are never filtered.
  if (type.startsWith("devhub.")) return true;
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
export type GitHubHealth = "active" | "idle" | "backing_off";

/**
 * The polling's health: its mode, except that an active one which last
 * failed, whose GitHub API refuses for a rate limit (`apiLimited`), or
 * whose live GraphQL budget is low, is backing off — with why. The same
 * thresholds the poller slows down by (`nextDelay`). A reading that is not
 * live (`rateVerdict`) is never read as budget.
 */
export function githubHealth(
  github: {
    readonly state: "active" | "idle";
    readonly problem?: string;
    readonly apis?: {
      readonly rest: GitHubApiWire;
      readonly graphql: GitHubApiWire;
    };
  },
  now = Date.now(),
): { readonly health: GitHubHealth; readonly why?: string } {
  if (github.state !== "active") return { health: github.state };
  if (github.problem !== undefined)
    return { health: "backing_off", why: github.problem };
  const apis = github.apis;
  if (apis === undefined) return { health: "active" };
  for (const [name, api] of [
    ["GraphQL", apis.graphql],
    ["REST", apis.rest],
  ] as const) {
    const limited = apiLimited(api, now);
    if (limited !== undefined)
      return {
        health: "backing_off",
        why: `${name} rate limit: ${limited.reason}`,
      };
  }
  const rate = apis.graphql.rates.find((one) => one.resource === "graphql");
  if (
    rate !== undefined &&
    rateVerdict(apis.graphql, rate, now).kind === "live"
  ) {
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
  readonly state: "active" | "idle";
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
  "orchestrator.events lists event types (gate.check), families (timer.*) or *, each optionally after ! to exclude it.";

export const ORCHESTRATOR_GITHUB_RULE = `orchestrator.github.projects lists Projects boards as OWNER/NUMBER (my-org/7); orchestrator.github.interval is like 90s or 2m, at least ${String(MIN_GITHUB_INTERVAL_MS / 1000)}s; a lane means something only through orchestrator.github.workflows.`;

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
  "orchestrator.saving_threshold is a whole percent from 1 to 100 (80): at or over it, in any account window (not a per-model week), a full Orchestrator switches to saving.";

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
    "model",
    "effort",
    "event_prompt",
    "init_prompt",
    "worker_guide",
  ] as const) {
    const value = config[key];
    if (value !== undefined) document[key] = value;
  }
  if (config.screener_model !== DEFAULT_SCREENER_MODEL)
    document["screener_model"] = config.screener_model;
  if (Object.keys(config.env).length > 0) document["env"] = { ...config.env };
  if (config.plan_first.length > 0)
    document["plan_first"] = [...config.plan_first];
  if (Object.keys(config.texts).length > 0)
    document["texts"] = { ...config.texts };
  if (
    config.events.length !== DEFAULT_ORCHESTRATOR_EVENTS.length ||
    config.events.some(
      (one, index) => one !== DEFAULT_ORCHESTRATOR_EVENTS[index],
    )
  )
    document["events"] = [...config.events];
  if (
    config.permissions.length !== DEFAULT_ORCHESTRATOR_PERMISSIONS.length ||
    config.permissions.some(
      (one, index) => one !== DEFAULT_ORCHESTRATOR_PERMISSIONS[index],
    )
  )
    document["permissions"] = [...config.permissions];
  if (config.saving_threshold !== DEFAULT_SAVING_THRESHOLD)
    document["saving_threshold"] = config.saving_threshold;
  if (config.max_running !== DEFAULT_MAX_RUNNING)
    document["max_running"] = config.max_running;
  if (!config.fork_deliveries) document["fork_deliveries"] = false;
  const purposes = PURPOSES.flatMap((purpose) => {
    const profiles = config.purposes[purpose];
    if (profiles === undefined || profiles.length === 0) return [];
    // One profile is the plain form, a list the ordered one.
    return [
      [purpose, profiles.length === 1 ? profiles[0]! : [...profiles]] as const,
    ];
  });
  if (purposes.length > 0) document["purposes"] = Object.fromEntries(purposes);
  if (config.usage_limit_percent !== DEFAULT_USAGE_LIMIT_PERCENT)
    document["usage_limit_percent"] = config.usage_limit_percent;
  const github: Record<string, TomlValue> = {};
  if (config.github.projects.length > 0)
    github["projects"] = [...config.github.projects];
  if (config.github.interval !== DEFAULT_GITHUB_INTERVAL)
    github["interval"] = config.github.interval;
  if (config.github.workflows !== undefined)
    github["workflows"] = projectWorkflowsDocument(config.github.workflows);
  if (config.github.default_workflow !== undefined)
    github["default_workflow"] = config.github.default_workflow;
  if (Object.keys(github).length > 0) document["github"] = github;
  const autoOff: Record<string, TomlValue> = {};
  if (config.auto_off.enabled !== DEFAULT_AUTO_OFF.enabled)
    autoOff["enabled"] = config.auto_off.enabled;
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
