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
 *   the item by URL as it reads a task's links (`taskItems`).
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

import { SCREENED } from "./ruleCards.js";
import type { Gate } from "./plan.js";
import { lineTo, listed } from "./cutText.js";
import { agentMark, nameOrId } from "./idNames.js";
import { type AgentId } from "./ids.js";
import {
  taskMark,
  type TaskId,
  parseMarkedTaskId,
} from "./orchestrationIds.js";
import {
  type GitHubItem,
  type ItemState,
  type PullStands,
  ITEM_KIND_WORDS,
  gitHubItemUrl,
  issueName,
  parseGitHubItemUrl,
  parseIssueName,
} from "./github.js";
import { MINUTE_MS } from "./clock.js";
import { everyOf } from "./everyOf.js";
import { retiredWord } from "./retiredWords.js";
import { dateTime } from "./clockTime.js";
import { findUrls } from "./urlText.js";
import { Refusal } from "./refusal.js";
import { textLength, tooLongWords } from "./textLimits.js";

/** The tasks a gate may stand before. */
export const GATEABLE =
  '止まっている (Issue の Project のワークフローの状態が work = "waiting" か "deferred") タスクか、カードのないタスク';

/** Every kind a gate takes, as a refusal lists them. */
export const GATE_KINDS = everyOf<GateTerm["kind"]>()([
  "time",
  "external",
  "changed",
]);

/** `GATE_KINDS` as they are typed, in a refusal. */
export const KINDS_SAID = GATE_KINDS.map((one) => `${one}:`).join("、");

/**
 * Which kinds a gate takes (`Plan.gateRefusal`): what a refusal says.
 */
export const GATE_LANE_KINDS = `ゲートに使えるのは ${KINDS_SAID} です。`;

/**
 * What of an item a `changed:` condition compares, as read: everything
 * DevHub reads of it. `updatedAt` is GitHub's: a comment, a review, a
 * thread, a label, an assignee or a push moves it; the rest say what moved.
 */
export interface ItemChange extends Partial<PullStands> {
  readonly state: Exclude<ItemState, "draft">;
  readonly updatedAt?: string;
  readonly assignees: readonly string[];
  /** `owner/7: In Progress`, each Project it is on. */
  readonly lanes: readonly string[];
}

/** One thing a gate waits for: a term of `Gate.conditions`. What is so or not each pass is a `Condition`, another thing. */
export type GateTerm =
  | {
      readonly kind: "changed";
      readonly item: GitHubItem;
      /** The item as read when the gate was armed: what a change is from. */
      readonly since?: ItemChange;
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
export const GATE_CHECK_EVERY_MS = 30 * MINUTE_MS;

/**
 * Whether DevHub cannot check the gate itself, and so asks the orchestrator
 * about it periodically: one with an `external:` condition — what only its
 * satisfier, a party outside DevHub, can say. Every other kind (an item, a
 * time) DevHub reads itself, whoever its satisfier is.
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

/**
 * An item as a condition names it — `owner/repo#N` or a GitHub Issue or
 * pull request URL (`owner/repo#N` says no kind: an Issue until it is
 * read, whose page GitHub gives for a pull request too).
 */
function gateItem(text: string): GitHubItem {
  const named = parseIssueName(text);
  if (named !== undefined) return { ...named, kind: "issue" };
  const item = parseGitHubItemUrl(text);
  if (item === undefined)
    refuse(
      `changed: ${JSON.stringify(text)} は Issue でも PR でもありません (owner/repo#N か GitHub の URL)。`,
    );
  return item;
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
    if (textLength(unquoted) > EXTERNAL_LIMIT)
      refuse(tooLongWords("external: ", EXTERNAL_LIMIT));
    return { kind: "external", what: unquoted };
  }
  if (kind === "changed") {
    if (rest.trim() === "")
      refuse(
        "changed: には項目を付けてください (changed:owner/repo#N か、その URL)。",
      );
    return { kind: "changed", item: gateItem(rest) };
  }
  const gone = retiredWord("gate --until", kind);
  if (gone !== undefined)
    refuse(`--until ${JSON.stringify(text)}: ${gone}${GATE_LANE_KINDS}`);
  refuse(
    `--until ${JSON.stringify(text)} はゲートの条件ではありません。${KINDS_SAID} のどれかを使ってください (例: changed:owner/repo#123、time:2026-11-20T09:00、external:'Bob の返事')。`,
  );
}

/** What `--by` takes besides `clock`, as every refusal says it. */
export const BY_TAKES =
  "agent=<id>、%<t>、DevHub の外の誰か ('upstream maintainer')";

/**
 * `--by`: who satisfies a gate. a task as it is typed with its
 * mark (`%7`, `parseMarkedTaskId`); `agent=<id>`
 * an agent, by its id or name (the caller finds it); `clock` the clock (a gate
 * of times only); anything else a named party outside DevHub.
 */
export function parseSatisfier(
  text: string,
): Exclude<Satisfier, { kind: "agent" }> | { kind: "agent"; named: string } {
  const trimmed = text.trim();
  if (trimmed === "")
    refuse(`--by にはゲートを満たす者を付けてください: ${BY_TAKES}。`);
  const task = parseMarkedTaskId(trimmed);
  if (task !== undefined) return { kind: "task", task };
  const agent = /^agent=(\S+)$/u.exec(trimmed);
  if (agent !== null) return { kind: "agent", named: agent[1]! };
  if (trimmed === "clock") return { kind: "clock" };
  if (textLength(trimmed) > PARTY_LIMIT)
    refuse(tooLongWords("--by ", PARTY_LIMIT));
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
export const PERSON_GATE_REFUSAL = `ゲートでマスターを待つことはできません。あなたはマスターの代わりで、マスターが自分の作業を自分で止めることはありません。ゲートはマスターのボードに出ないので、待たれていることにも気づきません。自分で決めるか、マスターにしかできないこと (ログイン、シークレット、取り返しのつかない判断) なら、メンバーにエスカレーションを上げさせてください (${SCREENED})。`;

/** `%7`, `agent=1a2b3c4d`, `upstream maintainer`, `clock`: as a line says it. */
export function satisfierWords(by: Satisfier): string {
  switch (by.kind) {
    case "task":
      return taskMark(by.task);
    case "agent":
      return agentMark(by.agentId, by.name);
    case "party":
      return by.name;
    case "clock":
      return "clock";
  }
}

/** The same on the board, in the person's words: an Agent by its name, and DevHub itself for a time. */
export function satisfierLabel(by: Satisfier): string {
  switch (by.kind) {
    case "agent":
      return nameOrId(by.name, by.agentId);
    case "clock":
      return "DevHub";
    default:
      return satisfierWords(by);
  }
}

/** What is said of a gate past the time it was expected by. */
export const GATE_OVERDUE = "予定超過";

/** Whether a party is the person (`human`, `human: review`, `人`, `マスター`). */
export function isPerson(by: Satisfier): boolean {
  return (
    by.kind === "party" &&
    /^(?:(?:human|person|人)(?![a-z0-9_])|(?:master$|マスター(?!ブランチ)))/iu.test(
      by.name,
    )
  );
}

function whatWords(what: string): string {
  return lineTo(what, 60);
}

/** A condition as a line says it: `issue-closed acme/web#123`. */
export function termWords(condition: GateTerm): string {
  switch (condition.kind) {
    case "time":
      return `time ${new Date(condition.at).toISOString()}`;
    case "external":
      return `external '${whatWords(condition.what)}'`;
    default:
      return `${condition.kind} ${issueName(condition.item)}`;
  }
}

/**
 * A condition in full, uncut: what a gate's popover says. `termShort`
 * and `termWords` cut a long party's word for a node's
 * label and a line; this never does.
 */
export function termFull(condition: GateTerm): string {
  switch (condition.kind) {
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
    case "time":
      return `${dateTime(condition.at)} になったら`;
    case "external":
      return `「${lineTo(whatWords(condition.what), 24)}」`;
    default:
      return `#${String(condition.item.number)} が変わったら`;
  }
}

/** What a gate waits for, any one of its conditions, short: as the board and a line to the leader name it. */
export function termsShort(conditions: readonly GateTerm[]): string {
  return joinedShort(conditions.map(termShort));
}

/** Conditions already said short (a `PlanGateWire`'s), as one title. */
export function joinedShort(shorts: readonly string[]): string {
  return shorts.join(" / ");
}

/** The same, each as `termWords` says it. */
export function termsWords(conditions: readonly GateTerm[]): string {
  return conditions.map(termWords).join("; ");
}

/** The two answers to whether a gate's condition came, as whoever is asked gives them. */
const CHECKED = '--note "<何を確かめ、何が分かったか>"';
export const GATE_CAME = `task gate pass G ${CHECKED}`;
export const GATE_NOT_YET = `task gate wait G ${CHECKED}`;

/** What a gate waits for and who satisfies it. */
export function awaitedWords(gate: Pick<Gate, "conditions" | "by">): string {
  return `${termsShort(gate.conditions)}; 満たすのは ${satisfierWords(gate.by)}`;
}

/**
 * Where a condition's target can be opened (the person: 「待つものの対象と
 * か url にできるのはして」): an Issue or a pull request (`changed:`), any URL in what
 * an `external:` waits for. None for a time.
 */
export function termUrls(condition: GateTerm): readonly string[] {
  switch (condition.kind) {
    case "changed":
      return [gitHubItemUrl(condition.item)];
    case "external":
      return findUrls(condition.what).map((one) => one.href);
    default:
      return [];
  }
}

const REVIEW_WORDS: Readonly<Record<PullStands["review"], string>> = {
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
  item: GitHubItem,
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
      `レビュー ${from(REVIEW_WORDS[before.review], REVIEW_WORDS[now.review])}`,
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
    parts.push(`レーン ${from(listed(before.lanes), listed(now.lanes))}`);
  if (
    [...before.assignees].sort().join(",") !==
    [...now.assignees].sort().join(",")
  )
    parts.push(
      `担当者 ${from(listed(before.assignees), listed(now.assignees))}`,
    );
  if (parts.length === 0 && before.updatedAt !== now.updatedAt)
    parts.push("更新あり（コメント・コミット・ラベルなど）");
  if (parts.length === 0) return undefined;
  return `${ITEM_KIND_WORDS[item.kind]} #${String(item.number)}: ${parts.join("、")}`;
}

/** Every link a gate's conditions are about, in their order, each once. */
export const gateUrls = (gate: {
  readonly conditions: readonly { readonly urls?: readonly string[] }[];
}): readonly string[] => [
  ...new Set(gate.conditions.flatMap((one) => one.urls ?? [])),
];
