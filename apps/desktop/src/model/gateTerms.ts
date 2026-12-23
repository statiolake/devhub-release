/**
 * A gate's conditions and who satisfies it (`task gate new`): a node of
 * the plan (`model/plan.ts`) that is not work but something the work
 * after it waits for, said so DevHub can see it happen
 * (`docs/orchestrator.md`, "The plan").
 *
 * - **An item changed**: `changed:` an Issue or a pull request
 *   (`owner/repo#N` or its URL), met by any change DevHub reads to it after
 *   the gate is armed — its state (closed, reopened, merged), a comment, a
 *   review of any kind, a review thread opened or resolved, a label or an
 *   assignee, commits pushed, its lane on a Project (`ItemChange`, compared
 *   as read). One kind and not one per outcome (the person: 「全部 issue
 *   changed と pr changed にする…無限に待つ可能性があるので」): a gate on
 *   one outcome (`pr-approved`) waited for ever when another came (changes
 *   requested). What changed is said when it is met, and the orchestrator
 *   decides whether to wait again. Read off the GitHub poll, which reads
 *   the item by URL as it reads a task's links (`taskItemLinks`).
 * - **A command**: `cmd:<shell> [every=10m]`, run on the machine of the
 *   gate's satisfier (or this one) every `every` (at least
 *   `CMD_MIN_EVERY_MS`), met when it exits 0.
 * - **A time**: `time:<datetime>`, met when it comes. Its satisfier is the
 *   clock, and it is the one gate whose real time counts in the plan's
 *   path weights.
 * - **Something only its satisfier can say**: `external:<what>` (a reply
 *   on Slack, a review in a meeting): met when the orchestrator says so
 *   (`task gate pass`). DevHub cannot see it happen, so it asks: every
 *   `GATE_CHECK_EVERY_MS` (every gate alike) the orchestrator
 *   is asked whether it came (`gate.check`), and answers `task gate pass`
 *   or `task gate wait --note` (`checkedGate`).
 *
 * Several on one gate are any of: the first one met satisfies it, once.
 * Another task is not a condition: it is a plain edge (`task after`).
 *
 * **Who satisfies it** (`Satisfier`) is required: an agent, a task, or a
 * named party outside DevHub (`upstream maintainer`; never the person by `--by`); a
 * gate of times only is the clock's. It is who a stalled gate's nudge is
 * about (`plan.ts`, root causes).
 *
 * Pure: parsing, words and the reading of facts.
 */

import { type AgentId } from "./ids.js";
import { type TaskId, isNumbered, taskId } from "./orchestrationIds.js";
import {
  gitHubItemUrl,
  issueUrl,
  linkName,
  parseGitHubItemUrl,
  parseIssueName,
} from "./github.js";
import { retiredWord } from "./retiredWords.js";
import { dateTime } from "./clockTime.js";
import { findUrls } from "./urlText.js";
import { Refusal } from "./refusal.js";
import { programWhy } from "./programSaid.js";

/** Every kind a gate takes, as a refusal lists them. */
export const GATE_KINDS = ["cmd", "time", "external", "changed"] as const;

/**
 * Which kinds a gate takes (`Plan.gateRefusal`): what a refusal says.
 */
export const GATE_LANE_KINDS =
  "ゲートに使えるのは cmd:、external:、time:、changed: です。";

/**
 * What of an item a `changed:` condition compares, as read: everything
 * DevHub reads of it. `updatedAt` is GitHub's: a comment, a review, a
 * thread, a label, an assignee or a push moves it; the rest say what moved.
 */
export interface ItemChange {
  readonly state: string;
  readonly updatedAt?: string;
  readonly review?: string;
  readonly unresolved?: number;
  readonly checks?: string;
  readonly assignees: readonly string[];
  /** `owner/7: In Progress`, each Project it is on. */
  readonly lanes: readonly string[];
}

/** One thing a gate waits for: a term of `Gate.conditions`. What is so or not each pass is a `Condition`, another thing. */
export type GateTerm =
  | {
      readonly kind: "changed";
      /** Its GitHub URL, canonical (`https://github.com/o/r/issues/N`). */
      readonly item: string;
      /** The item as read when the gate was armed: what a change is from. */
      readonly since?: ItemChange;
    }
  | {
      readonly kind: "cmd";
      readonly command: string;
      readonly everyMs: number;
    }
  | {
      readonly kind: "time";
      /** ms since the epoch. */
      readonly at: number;
    }
  | {
      readonly kind: "external";
      /** What is waited for, in words: only its satisfier can say it came. */
      readonly what: string;
    };

/** Who makes a gate true: whom its stalled nudge is about. */
export type Satisfier =
  | { readonly kind: "task"; readonly task: TaskId }
  | {
      readonly kind: "agent";
      readonly agentId: AgentId;
      readonly name?: string;
    }
  | {
      /** Outside DevHub: `upstream maintainer`; never the person. */
      readonly kind: "party";
      readonly name: string;
    }
  | { readonly kind: "clock" };

/** The least a command waits between two runs. */
export const CMD_MIN_EVERY_MS = 60_000;
/** A command's interval when none is given. */
export const CMD_DEFAULT_EVERY_MS = 10 * 60_000;
/** How long one run may take before it is stopped (and counts as unmet). */
export const CMD_TIMEOUT_MS = 60_000;

/**
 * How one run of a gate's `cmd:` condition ended: it exited (0 meets the
 * gate), ran past `CMD_TIMEOUT_MS`, or did not run to an exit at all
 * (could not start, killed by a signal) — `reason` says which.
 */
export type CommandRun =
  | {
      readonly kind: "exited";
      readonly code: number;
      /** What it said on stderr (`commandSaid`); "" nothing. */
      readonly stderr: string;
    }
  | { readonly kind: "timed_out" }
  | { readonly kind: "not_run"; readonly reason: string };

/** A `cmd:` condition's last run that did not meet its gate: when, and why (`commandRunWords`). */
export interface UnmetRun {
  readonly at: number;
  readonly words: string;
}

/**
 * Why a run of a `cmd:` condition did not meet its gate, as the board and
 * `task plan` say it: the command not found
 * (exit 127, the shell's), found but not runnable (126), another exit code,
 * a run past its time, or one that never ran — with what it said on stderr,
 * its own words. Undefined: it met the gate (exit 0).
 */
export function commandRunWords(run: CommandRun): string | undefined {
  switch (run.kind) {
    case "timed_out":
      return `${String(Math.round(CMD_TIMEOUT_MS / 1000))} 秒で終わらず止めた`;
    case "not_run":
      return `実行できなかった（${run.reason}）`;
    case "exited": {
      if (run.code === 0) return undefined;
      const what =
        run.code === 127
          ? "コマンドが見つからない（終了コード 127）"
          : run.code === 126
            ? "コマンドを実行できない（終了コード 126）"
            : `終了コード ${String(run.code)}`;
      const said = run.stderr.trim();
      return said === "" ? what : `${what}「${said}」`;
    }
  }
}

/** Why a command failed, by its stderr (`programWhy`), cut to 200 characters. */
export function commandSaid(stderr: string): string {
  const line = programWhy(stderr);
  return line.length <= 200 ? line : `${line.slice(0, 199)}…`;
}
export const CMD_LIMIT = 2_000;
export const EXTERNAL_LIMIT = 500;
export const PARTY_LIMIT = 120;
/** How many conditions one gate takes (any of). */
export const GATE_CONDITIONS_MAX = 8;

/**
 * How often the orchestrator is asked whether a gate DevHub cannot check
 * is met (`gate.check`): one cadence for every such gate, on the same
 * wall-clock slots (:00 and :30), so the gates due fall due together. No
 * gate sets its own: how often to ask is not the orchestrator's to choose.
 */
export const GATE_CHECK_EVERY_MS = 30 * 60_000;

/**
 * Whether DevHub cannot check the gate itself, and so asks the orchestrator
 * about it periodically: one with an `external:` condition — what only its
 * satisfier, a party outside DevHub, can say. Every other kind (an item, a
 * command, a time) DevHub reads itself, whoever its satisfier is.
 */
export function checkedGate(conditions: readonly GateTerm[]): boolean {
  return conditions.some((one) => one.kind === "external");
}

export class GateTermError extends Refusal {
  override readonly name = "GateTermError";
}

function refuse(message: string): never {
  throw new GateTermError(message);
}

/** `30s`, `10m`, `2h`, `3d`: milliseconds, or undefined. */
export function duration(text: string): number | undefined {
  const match = /^(\d+)(s|m|h|d)$/u.exec(text.trim());
  if (match === null) return undefined;
  const n = Number(match[1]);
  const unit = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[
    match[2] as "s" | "m" | "h" | "d"
  ];
  return n * unit;
}

/**
 * An item as a condition names it — `owner/repo#N` or a GitHub Issue or
 * pull request URL — as its canonical URL (`owner/repo#N`: `issues/N`,
 * which GitHub gives for a pull request too).
 */
function gateItemUrl(text: string): string {
  const named = parseIssueName(text);
  if (named !== undefined) return issueUrl(named);
  const item = parseGitHubItemUrl(text);
  if (item === undefined)
    refuse(
      `changed: ${JSON.stringify(text)} は Issue でも PR でもありません (owner/repo#N か GitHub の URL)。`,
    );
  return gitHubItemUrl(item);
}

/** One `--until` of `task gate new`, as given; refused, with the kinds, when it does not read. */
export function parseGateTerm(
  text: string,
  parseTime: (text: string) => number,
): GateTerm {
  const at = text.indexOf(":");
  const kind = at < 0 ? text.trim() : text.slice(0, at).trim();
  const rest = at < 0 ? "" : text.slice(at + 1);
  if (kind === "time") return { kind: "time", at: parseTime(rest.trim()) };
  if (kind === "external") {
    const what = rest.trim();
    if (what === "")
      refuse(
        "external: には待つものを書いてください (external:'Bob の返事')。",
      );
    const unquoted = /^'(.*)'$/su.exec(what)?.[1] ?? what;
    if (unquoted.length > EXTERNAL_LIMIT)
      refuse(`external: は ${String(EXTERNAL_LIMIT)} 文字までにしてください。`);
    return { kind: "external", what: unquoted };
  }
  if (kind === "changed") {
    if (rest.trim() === "")
      refuse(
        "changed: には項目を付けてください (changed:owner/repo#N か、その URL)。",
      );
    return { kind: "changed", item: gateItemUrl(rest) };
  }
  const gone = retiredWord("gate --until", kind);
  if (gone !== undefined)
    refuse(`--until ${JSON.stringify(text)}: ${gone}${GATE_LANE_KINDS}`);
  if (kind === "cmd") {
    const every = /\s+every=(\S+)\s*$/u.exec(rest);
    const command = (every === null ? rest : rest.slice(0, every.index)).trim();
    const unquoted = /^'(.*)'$/su.exec(command)?.[1] ?? command;
    if (unquoted.trim() === "")
      refuse("cmd: にはコマンドを付けてください (cmd:'<shell>')。");
    if (unquoted.length > CMD_LIMIT)
      refuse(`cmd: のコマンドは ${String(CMD_LIMIT)} 文字までにしてください。`);
    const everyMs = every === null ? CMD_DEFAULT_EVERY_MS : duration(every[1]!);
    if (everyMs === undefined)
      refuse(
        `cmd: every=${every![1]!} は時間の長さではありません (30s、10m、2h)。`,
      );
    if (everyMs < CMD_MIN_EVERY_MS)
      refuse(
        `cmd: every= は ${String(CMD_MIN_EVERY_MS / 60_000)}m 以上にしてください (コマンドはマシンで動くので、忙しいループにしません)。`,
      );
    return { kind: "cmd", command: unquoted, everyMs };
  }
  refuse(
    `--until ${JSON.stringify(text)} はゲートの条件ではありません。${GATE_KINDS.map((one) => `${one}:`).join("、")} のどれかを使ってください (例: cmd:'curl -fsS https://…' every=10m、time:2026-11-20T09:00、external:'Bob の返事')。`,
  );
}

/**
 * `--by`: who satisfies a gate. `%7` (`#7`, `t7`) a task; `agent=<id>`
 * an agent, by its id or name (the caller finds it); `clock` the clock (a gate
 * of times only); anything else a named party outside DevHub.
 */
export function parseSatisfier(
  text: string,
): Exclude<Satisfier, { kind: "agent" }> | { kind: "agent"; named: string } {
  const trimmed = text.trim();
  if (trimmed === "")
    refuse(
      "--by にはゲートを満たす者を付けてください: エージェント (agent=<id>)、タスク (%7)、DevHub の外の誰か ('upstream maintainer'、'acme security team')。",
    );
  const task = /^(?:task=|%|#|t)(\d{1,9})$/u.exec(trimmed);
  const number = Number(task?.[1]);
  if (isNumbered(number)) return { kind: "task", task: taskId(number) };
  const agent = /^agent=(\S+)$/u.exec(trimmed);
  if (agent !== null) return { kind: "agent", named: agent[1]! };
  if (trimmed === "clock") return { kind: "clock" };
  if ([...trimmed].length > PARTY_LIMIT)
    refuse(`--by は ${String(PARTY_LIMIT)} 文字までにしてください。`);
  const party = { kind: "party" as const, name: trimmed };
  if (isPerson(party)) refuse(PERSON_GATE_REFUSAL);
  return party;
}

/**
 * Why `--by human` is refused: the orchestrator is the person's stand-in and
 * judges as they would, and nobody waits on their own work. A gate is not on
 * the person's board, so it would wait on them without their knowing.
 * Work only the person can do is asked for with an
 * escalation (`--secret` for a credential).
 */
export const PERSON_GATE_REFUSAL =
  "ゲートでマスターを待つことはできません。あなたはマスターの代わりで、マスターが自分の作業を自分で止めることはありません。ゲートはマスターのボードに出ないので、待たれていることにも気づきません。自分で決めるか、マスターにしかできないこと (ログイン、シークレット、取り返しのつかない判断) なら、メンバーにエスカレーションを上げさせてください。スクリーナーが読み、マスターのものはマスターのボードに出ます。";

/** `%7`, `agent=1a2b3c4d`, `upstream maintainer`, `clock`: as a line says it. */
export function satisfierWords(by: Satisfier): string {
  switch (by.kind) {
    case "task":
      return `%${String(by.task)}`;
    case "agent":
      return `agent=${by.agentId.slice(0, 8)}${by.name === undefined ? "" : ` (${by.name})`}`;
    case "party":
      return by.name;
    case "clock":
      return "clock";
  }
}

/** Whether a party is the person (`human`, `human: review`, `人`, `マスター`). */
export function isPerson(by: Satisfier): boolean {
  return (
    by.kind === "party" &&
    /^(?:(?:human|person|人)(?![a-z0-9_])|(?:master$|マスター(?!ブランチ)))/iu.test(
      by.name,
    )
  );
}

function cmdWords(command: string): string {
  const one = command.replace(/\s+/gu, " ").trim();
  return one.length > 60 ? `${one.slice(0, 59)}…` : one;
}

export function everyWords(ms: number): string {
  if (ms % 3_600_000 === 0) return `${String(ms / 3_600_000)}h`;
  if (ms % 60_000 === 0) return `${String(ms / 60_000)}m`;
  return `${String(Math.round(ms / 1_000))}s`;
}

/** A condition as a line says it: `issue-closed acme/web#123`. */
export function termWords(condition: GateTerm): string {
  switch (condition.kind) {
    case "cmd":
      return `cmd '${cmdWords(condition.command)}' every=${everyWords(condition.everyMs)}`;
    case "time":
      return `time ${new Date(condition.at).toISOString()}`;
    case "external":
      return `external '${cmdWords(condition.what)}'`;
    default:
      return `${condition.kind} ${linkName(condition.item)}`;
  }
}

/**
 * A condition in full, uncut: what a gate's popover says. `termShort`
 * and `termWords` cut a long command or party's word for a node's
 * label and a line; this never does.
 */
export function termFull(condition: GateTerm): string {
  switch (condition.kind) {
    case "cmd":
      return `「${condition.command}」が成功したら（every=${everyWords(condition.everyMs)}）`;
    case "external":
      return `「${condition.what}」`;
    case "time":
      return termShort(condition);
    default:
      return `${termShort(condition)}（${termWords(condition)}）`;
  }
}

/** A condition on the board's card, short: 「#123 が閉じたら」. */
export function termShort(condition: GateTerm): string {
  switch (condition.kind) {
    case "cmd":
      return `「${cmdWords(condition.command).slice(0, 24)}」が成功したら`;
    case "time":
      return `${dateTime(condition.at)} になったら`;
    case "external":
      return `「${cmdWords(condition.what).slice(0, 24)}」`;
    default: {
      const number = parseGitHubItemUrl(condition.item)?.number;
      return `#${String(number ?? "")} が変わったら`;
    }
  }
}

/**
 * Where a condition's target can be opened (the person: 「待つものの対象と
 * か url にできるのはして」): an Issue or a pull request (`changed:`), any URL in what
 * an `external:` waits for. None for a command or a time.
 */
export function termUrls(condition: GateTerm): readonly string[] {
  switch (condition.kind) {
    case "changed":
      return [condition.item];
    case "external":
      return findUrls(condition.what).map((one) => one.href);
    default:
      return [];
  }
}

const REVIEW_WORDS: Record<string, string> = {
  approved: "承認",
  changes_requested: "変更要求",
  review_required: "レビュー待ち",
  none: "なし",
};

/**
 * What changed between two readings of an item, in words — 「PR #9: レビュー
 * 承認→変更要求、未解決 0→2」 — or undefined when nothing did. A change only
 * GitHub's `updatedAt` saw (a comment, a push, a label) is 「更新あり
 * (コメント・コミット・ラベルなど)」: DevHub does not read the comment, the
 * agent does (`gh`).
 */
export function changeWords(
  item: string,
  before: ItemChange,
  now: ItemChange,
): string | undefined {
  const parts: string[] = [];
  const from = (a: unknown, b: unknown) => `${String(a)}→${String(b)}`;
  if (before.state !== now.state)
    parts.push(`状態 ${from(before.state, now.state)}`);
  // A pull request's details compare only where both readings read them:
  // not read (absent) is not none.
  if (
    before.review !== undefined &&
    now.review !== undefined &&
    before.review !== now.review
  )
    parts.push(
      `レビュー ${from(REVIEW_WORDS[before.review] ?? before.review, REVIEW_WORDS[now.review] ?? now.review)}`,
    );
  if (
    before.unresolved !== undefined &&
    now.unresolved !== undefined &&
    before.unresolved !== now.unresolved
  )
    parts.push(`未解決 ${from(before.unresolved, now.unresolved)}`);
  if (
    before.checks !== undefined &&
    now.checks !== undefined &&
    before.checks !== now.checks
  )
    parts.push(`checks ${from(before.checks, now.checks)}`);
  if (before.lanes.join(", ") !== now.lanes.join(", "))
    parts.push(
      `レーン ${from(before.lanes.join(", ") || "なし", now.lanes.join(", ") || "なし")}`,
    );
  if (
    [...before.assignees].sort().join(",") !==
    [...now.assignees].sort().join(",")
  )
    parts.push(
      `担当者 ${from(before.assignees.join(",") || "なし", now.assignees.join(",") || "なし")}`,
    );
  if (parts.length === 0 && before.updatedAt !== now.updatedAt)
    parts.push("更新あり（コメント・コミット・ラベルなど）");
  if (parts.length === 0) return undefined;
  const read = parseGitHubItemUrl(item);
  const kind = read?.kind === "pull" ? "PR" : "Issue";
  return `${kind} #${String(read?.number ?? "")}: ${parts.join("、")}`;
}
