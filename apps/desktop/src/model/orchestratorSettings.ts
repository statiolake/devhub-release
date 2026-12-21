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
   * The environment of every orchestrator session (the router and its forks): `CLAUDE_CODE_AUTO_COMPACT_WINDOW = "256000"`, say.
   * Over DevHub's own launch environment.
   */
  readonly env: Readonly<Record<string, string>>;
  /**
   * Variables of every orchestrator session whose values are secrets, each
   * by its reference (`model/secretRef.ts`), as a profile's `secret_env`.
   */
  readonly secret_env: Readonly<Record<string, string>>;
  /** What the orchestrator is sent for each event; `{EVENT}` is the event. */
  readonly event_prompt: string;
  /**
   * What it is sent when it starts. Absent: `event_prompt` with the `devhub.init`
   * event as `{EVENT}`.
   */
  readonly init_prompt: string | undefined;
  /**
   * The person's policy, in their own words, for choosing a member's
   * profile (`--profile`, named at every start beside each profile's
   * `description` and what its plan has left): 「残りが同じくらいなら
   * Claude を優先」. Put in the leader's charter (section 14); absent: the
   * charter's short default (`DEFAULT_WORKER_GUIDE`).
   */
  readonly worker_guide: string | undefined;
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
   * `[orchestrator.purposes]`: the profiles each of DevHub's own launches
   * (`PURPOSES`) runs on, by priority (`deliveryPurpose` for gate checks,
   * `quick_text` for its short text steps, `screener` for the screener).
   * A member's profile is never one of these: the leader names it at each
   * start (`--profile`). See `pickPurposeProfile`.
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
 * What DevHub itself starts a session for, where no leader is there to
 * choose: each is mapped to its own profiles, so a cheap profile answers
 * DevHub's quick questions while the person tunes one use without moving
 * the others:
 *
 * - `quick_text`: DevHub's short natural-language steps, each a one-shot
 *   CLI run on a bare profile (`oneShot.ts`; a fresh GUI session on one
 *   that is not, `quickAsk.ts`): the open
 *   escalations a worded answer touches, the wait audit's judgment, the
 *   reading of a report DevHub raised by itself;
 * - `screener`: the screener (`model/screener.ts`), a `quick_text`-like step
 *   that reads a member's escalation before the leader; unset, it runs on
 *   `quick_text`'s profiles;
 * - `gate_checker`: a delivery of `gate.check` events alone — a short fresh
 *   session (not a fork) on a lightweight model, any kind, that only says
 *   whether each gate's condition is met (`orchestratorCharter.ts`, `gate`);
 *   whether a gate is still right is the plan review's.
 *
 * A member's profile is no purpose's: the leader chooses it at each start,
 * from each profile's `description` (what it is good and bad at) and what
 * its plan has left (`profile list`), and names it (`--profile`); DevHub
 * checks it can run a member now (`memberProfileProblem`) and refuses it
 * otherwise. There is no `handler` either: every other delivery — the
 * leader's screening of a member's escalation included — is a fork of the
 * router on `[orchestrator] model` / `effort`.
 *
 * A purpose only chooses the profile; what the profile is (its model, tools,
 * `bare`) is its own, and no purpose changes it.
 */
export const PURPOSES = ["quick_text", "screener", "gate_checker"] as const;
export type Purpose = (typeof PURPOSES)[number];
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
 * Each purpose's chain, the purpose itself first: the purposes whose lists
 * a new session of it picks from. The screener falls to `quick_text`'s
 * profiles; nothing else falls anywhere. When no purpose in the chain
 * names a profile: the quick steps are skipped (`relatedEscalations`, the
 * wait audit; the screener `failed`), and the gate
 * checker runs on the orchestrator's own launch (`[orchestrator] model`).
 */
export const PURPOSE_FALLBACK: Readonly<Record<Purpose, readonly Purpose[]>> = {
  quick_text: ["quick_text"],
  screener: ["screener", "quick_text"],
  gate_checker: ["gate_checker"],
};

/**
 * DevHub's one-shot text steps (`main/orchestrator/oneShot.ts` on a bare
 * profile, `quickAsk.ts` on any other): one text answer, no CLI, so a bare
 * profile is fine for each (they pick from their
 * chain as configured; only the gate checker's leaves bare profiles out,
 * `workingPurposes`).
 */
export type QuickStep = "quick_text" | "screener";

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
 * `purposes` as an agent that works picks from: every bare profile
 * (`[[agent_profiles]] bare = true`, no tools and so no `devhub` CLI) left
 * out. The gate checker must use the CLI to answer (`task gate pass`), so
 * on a list whose profiles are all bare it is as unset. Only DevHub's own
 * one-shot steps (`QuickStep`: quick_text, the screener) run on a bare
 * profile (`docs/agent-gui.md`, "Bare profiles").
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
  "orchestrator.auto_off.from と until は 20:00 や 05:00 のような時刻で、同じにはできません (日をまたいでもよい)。その間の毎正時に Orchestrator をオフにします。enabled = true で有効になります (既定はオフ)。";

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
  "マスターがエージェントを Orchestrator から取り戻すことはなくなりました: 空いたタスクは別のエージェントのもので、マスターはメンバーと直接話します (`direct_talk`)";

/** What a renamed event type is called now. */
const renamed = (now: string): string => `\`${now}\` に改名されました`;

/** The task loop's notices, which replaced the old idle and stalled types. */
const THE_LOOP =
  "誰も動かしていないタスクはループが扱います: メンバーには動いていないこと (`no_progress`)、リーダーにはメンバーがいないこと (`start_member`) を伝え、どれも同じ段 (メンバー、リーダー、マスターへの困りごと) を上がります";
const CLOSED_BY_DEVHUB =
  "Issue と PR が閉じたかマージされたタスクは、DevHub の完了判定が後片付けとともに閉じます (何も知らせません)";
const MANAGED_STOPS =
  "管理下のエージェントが何も片付かないまま止まったときはループが扱います: タスクがあれば `no_progress` か `start_member`、なければ `agent.untasked`";
const WAITING_IS_THE_PLAN =
  "待つのは計画の役目になりました: 前にあるものが満たされて空いたタスクは `task.runnable` です";
const PREMISE_AT_ANSWER =
  "前提が変わった質問を DevHub が取り下げることはなくなりました: 前提は答えが届いたときに確かめ、変わったものへの答えは何が変わったかを添えた `person.answered` です";
const UNTRACKED_GETS_A_TASK =
  "あなたに割り当てられた、誰も担当していない開いた Issue には、DevHub が専用のタスクを作ります";
const PR_IS_AN_ITEM =
  "あなたに割り当てられた PR は Issue と同じ項目です: どのタスクにも入っていないものには DevHub が専用のタスクを作ります";
const WORKSPACE_SHOW = "ワークスペースの状態は `workspace show` で読みます";
const DEVHUB_LINE = (now: string): string =>
  `${renamed(now)}: DevHub 自身の行は \`devhub.*\` で、\`events\` では絞れません (\`custom.*\` はスクリプトの \`orchestrator emit\` のもの)`;
const STATUS_GIVES = (what: string): string =>
  `項目の${what}はタスクのカードに出ます`;

/**
 * Event types a past DevHub said and this one does not, with the families
 * that have nothing left in them. A pattern in `events` naming one (or `!`
 * one) is refused, saying this, as a retired key is (`config.ts`,
 * `REFUSED_KEYS`).
 */
export const RETIRED_EVENT_TYPES: Readonly<Record<string, string>> = {
  init: renamed("devhub.init"),
  escalation_answered: renamed("person.answered"),
  request: renamed("person.new_request"),
  agent_managed: renamed("person.manage_agent"),
  agent_unmanaged: NO_TAKING_BACK,
  "human.unmanage_agent": NO_TAKING_BACK,
  "human.answered": renamed("person.answered"),
  "human.new_request": renamed("person.new_request"),
  "human.manage_agent": renamed("person.manage_agent"),
  "human.*": `${renamed("person.*")}: マスター自身の言葉と操作です`,
  "plan.review": renamed("timer.review_plan"),
  "task.idle": THE_LOOP,
  "task.maybe_done": CLOSED_BY_DEVHUB,
  "gate.stalled":
    "予定の時刻を過ぎたゲートは、そのゲートについての専用の番 (`devhub.gate_overdue`) で、止めているタスクを添えてリーダーに 1 度伝えます",
  "task.human_direct":
    "マスターがタスクのメンバーと話すと、タスクにリーダー向けの規則の種類 `direct_talk` が立ちます: 会話に追いついてから答えます",
  "escalation.withdrawn":
    "DevHub は、メンバーが動き出したときやマスターが一括で確かめ直したとき (「一括再確認」) にエージェントのエスカレーションを取り下げ、上げた者に見直すよう伝えます。前提は答えが届いたときに確かめます",
  "task.unowned": THE_LOOP,
  "task.stalled": THE_LOOP,
  "task.runnable":
    "計画で空いたタスクはループが扱います: 誰も担当していなければ、リーダーにメンバーを求めます (`task.notice`)",
  "task.obsolete": CLOSED_BY_DEVHUB,
  "usage.threshold":
    "使用量で Orchestrator を起こすことはなくなりました: `saving_threshold` で節約にひとりでに切り替わり",
  "plan.unplaced":
    "未配置のタスクはなくなりました: 期限は任意で、はっきり与えられたときだけ設定し、期限のないタスクを断ることも印を付けることもありません",
  "plan.scope_conflict":
    "順序のない範囲の重なりは `task new` / `task edit --scope` が断ります: 辺で順序を付けてください",
  "escalation.stale": PREMISE_AT_ANSWER,
  triage:
    "対応の要ることは、起きたときに 1 度、それぞれ 1 行で伝えます。計画の見直しは `timer.review_plan`、ゲートの確認は `gate.check` です",
  needs_action:
    "対応の要ることごとに 1 つの種類に分かれ、起きたときに 1 度伝えます: `agent.untasked`、`gate.check`。タスクについてリーダーが決めることは規則の種類のエスカレーションです",
  escalation_withdrawn: PREMISE_AT_ANSWER,
  "task.integration":
    "統合はふつうのタスクになりました (`task new … --after A --before B`)。衝突を見つけた者が作ります: 知らせることはありません",
  unsettled:
    "変化ごとに 1 つの種類に分かれました (`agent.untasked`、`gate.check`): どの行も対象とすることを言います。タスクについてリーダーが決めることは規則の種類のエスカレーションです",
  "escalation.stalled": MANAGED_STOPS,
  "escalation.waiting_reminder": WAITING_IS_THE_PLAN,
  "escalation.wait_due":
    "時刻は計画のゲートになりました: それで空くものは `task.runnable` です",
  "waiting.changed": WAITING_IS_THE_PLAN,
  "task.changed": WAITING_IS_THE_PLAN,
  "escalation.human_direct":
    "Orchestrator が動かすエージェントへのマスターの言葉は `task.human_direct` です",
  "github.assigned": UNTRACKED_GETS_A_TASK,
  "github.unattended": UNTRACKED_GETS_A_TASK,
  "github.lane_changed": STATUS_GIVES("レーン"),
  "github.pr_opened": STATUS_GIVES(" PR "),
  "github.pr_ready": STATUS_GIVES(" PR "),
  "github.pr_approved": STATUS_GIVES("レビュー判定"),
  "github.changes_requested": STATUS_GIVES("レビュー判定"),
  "github.review_comment": STATUS_GIVES("未解決の会話"),
  "github.checks": STATUS_GIVES("チェック"),
  "github.pr_merged": STATUS_GIVES(" PR "),
  "github.pr_closed": STATUS_GIVES(" PR "),
  "github.review_requested": PR_IS_AN_ITEM,
  "github.reply": PR_IS_AN_ITEM,
  "github.*":
    "GitHub 自体からは何も知らせません: どのタスクにも入っていない項目には DevHub がタスクを作り、その状態はタスクのカードに出ます",
  "item.unowned":
    "なくなりました: 登録した Project にある、あなたに割り当てられた開いた項目で、どのタスクのカードにも入っていないものには、DevHub が専用のタスクを作ります (その題で、項目を結びつけて)",
  "workspace.*": WORKSPACE_SHOW,
  "workspace.opened": WORKSPACE_SHOW,
  "workspace.closed": WORKSPACE_SHOW,
  "workspace.issue_assigned": WORKSPACE_SHOW,
  "workspace.branch_changed": WORKSPACE_SHOW,
  "workspace.pr_linked": WORKSPACE_SHOW,
  "agent.turn_ended": MANAGED_STOPS,
  "agent.asked": MANAGED_STOPS,
  "agent.permission_requested": MANAGED_STOPS,
  "agent.started": MANAGED_STOPS,
  "agent.exited":
    "エージェントのいなくなったタスクはループが扱います: リーダーにメンバーを求めます (`task.notice`)",
  "agent.failed": MANAGED_STOPS,
  "task.needs_handling":
    "なくなりました: タスクの事実は 1 つずつ同じ段で伝えます (リーダーへの `task.notice`: `wait_unrecorded`、`workflow_unmatched`、メンバーのあとの `no_progress` …)。予定の時刻を過ぎたゲートは `devhub.gate_overdue` です",
  "task.start_member": `${renamed("task.notice")}: リーダーへのループの知らせ (\`start_member\` もその 1 つ) で、\`events\` では絞れません`,
  "custom.escalation_screening": DEVHUB_LINE("devhub.screening"),
  "custom.member_question": DEVHUB_LINE("devhub.member_question"),
  "custom.untracked_issues": DEVHUB_LINE("devhub.untracked_issues"),
  "custom.dependency_sync": DEVHUB_LINE("devhub.dependency_sync"),
  "custom.gate_removed": DEVHUB_LINE("devhub.gate_removed"),
  "custom.workflow_reset": DEVHUB_LINE("devhub.workflow_reset"),
  "custom.links_changed": DEVHUB_LINE("devhub.links_changed"),
  "custom.escalation_leader":
    "なくなりました: リーダーのために保っていたものは知らせ (`task.notice`) になり、メンバーのエスカレーションはスクリーナーが読み、リーダーの番 (`devhub.screening`) が代理回答します",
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
  config: Pick<OrchestratorConfig, "model" | "effort" | "env" | "secret_env">,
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
  readonly secret_env: Readonly<Record<string, string>>;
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
    secret_env: { ...config.secret_env },
    presentation: "gui",
  };
}

export const DEFAULT_ORCHESTRATOR: OrchestratorConfig = {
  root: DEFAULT_ORCHESTRATOR_ROOT,
  model: undefined,
  effort: undefined,
  env: {},
  secret_env: {},
  event_prompt: DEFAULT_EVENT_PROMPT,
  init_prompt: undefined,
  worker_guide: undefined,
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
  "env",
  "secret_env",
  "event_prompt",
  "init_prompt",
  "worker_guide",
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
  if (promptProblem(config.event_prompt)) return "event_prompt";
  if (config.init_prompt !== undefined && promptProblem(config.init_prompt))
    return "init_prompt";
  if (config.events.some(eventPatternProblem)) return "events";
  if (config.permissions.some((one) => permissionProblem(one) !== undefined))
    return "permissions";
  if (savingThresholdProblem(config.saving_threshold))
    return "saving_threshold";
  if (maxRunningProblem(config.max_running)) return "max_running";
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
  "orchestrator.events には、イベントの種類 (gate.check)、ファミリー (timer.*)、または * を並べます。前に ! を付けるとそれを除きます。";

export const ORCHESTRATOR_GITHUB_RULE = `orchestrator.github.projects には Projects のボードを OWNER/NUMBER (my-org/7) で並べます。orchestrator.github.interval は 90s や 2m のような間隔で、${String(MIN_GITHUB_INTERVAL_MS / 1000)}s 以上です。レーンは orchestrator.github.workflows を通してだけ意味を持ちます。`;

export const ORCHESTRATOR_TIMER_RULE = `[[orchestrator.timers]] にはそれぞれ名前 (英数字、- と _。重複なし) と、5m や 1h のような ${String(MIN_TIMER_INTERVAL_MS / 1000)}s 以上の間隔を書きます。`;

/** `max_running`: a whole number from 1 to 20. */
export function maxRunningProblem(count: number): boolean {
  return !Number.isInteger(count) || count < 1 || count > 20;
}

export const ORCHESTRATOR_MAX_RUNNING_RULE =
  "orchestrator.max_running は 1 から 20 の整数 (既定 5) で、フルのときに同時に動かすタスクの上限です。節約とオフでは 2 まで。答えを待っているタスクは数えません。";

/** `saving_threshold`: a whole percent from 1 to 100. */
export function savingThresholdProblem(threshold: number): boolean {
  return !Number.isInteger(threshold) || threshold < 1 || threshold > 100;
}

export const ORCHESTRATOR_SAVING_THRESHOLD_RULE =
  "orchestrator.saving_threshold は 1 から 100 の整数のパーセント (既定 80) で、アカウントのどれかの枠 (モデルごとの週ではない) がそれ以上になると、フルの Orchestrator が節約に切り替わります。";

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
  "orchestrator.root は絶対パスか ~/ で始まるパス (または ~ だけ) で、Orchestrator のエージェントが動くフォルダーです。";

export const ORCHESTRATOR_PROMPT_RULE =
  "Orchestrator のプロンプトは空でなく、ヌル文字を含みません。{EVENT} はイベントに、{EVENT_JSON} は同じものの JSON に置き換わります。";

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
  if (Object.keys(config.env).length > 0) document["env"] = { ...config.env };
  if (Object.keys(config.secret_env).length > 0)
    document["secret_env"] = { ...config.secret_env };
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
