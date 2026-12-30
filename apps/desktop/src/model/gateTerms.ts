/**
 * A gate's conditions and who satisfies it (`docs/orchestrator.md`, "Gates").
 *
 * `changed:` is one kind and not one per outcome: a gate on one outcome
 * (`pr-approved`) waits for ever when another comes (changes requested). What
 * changed is said when it is met, and the orchestrator decides whether to wait
 * again. Read off the GitHub poll, which reads the item by URL as it reads a
 * task's links (`taskItems`).
 *
 * Another task is not a condition: it is a plain edge (`task after`).
 *
 * Pure: parsing, words and the reading of facts.
 */

import { SCREENED } from "./ruleCards.js";
import type { Gate } from "./plan.js";
import { lineTo, listed } from "./cutText.js";
import { agentMark, nameOrId } from "./idNames.js";
import type { AgentId, TaskId } from "./ids.js";
import {
  type TaskNumber,
  parseMarkedTaskNumber,
} from "./orchestrationNumbers.js";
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
import { IRREVERSIBLE_IS } from "./irreversibleActs.js";
import { everyOf } from "./everyOf.js";
import { retiredWord } from "./retiredWords.js";
import { dateTime } from "./clockTime.js";
import { findUrls } from "./urlText.js";
import { Refusal } from "./refusal.js";
import { textLength, tooLongWords } from "./textLimits.js";
import { timeLength } from "./amounts.js";

/** The tasks a gate may stand before. */
export const GATEABLE =
  '止まっている (Issue の Project のワークフローの状態が work = "waiting" か "deferred") タスクか、カードのないタスク';

/** Every kind a gate takes, as a refusal lists them. */
export const GATE_KINDS = everyOf<GateTerm["kind"]>()([
  "time",
  "external",
  "changed",
]);

export const KINDS_SAID = GATE_KINDS.map((one) => `${one}:`).join("、");

/** What a refusal of the plan's says (`Plan.gateRefusal`). */
export const GATE_LANE_KINDS = `ゲートに使えるのは ${KINDS_SAID} です。`;

/**
 * What of an item a `changed:` condition compares: everything DevHub reads of
 * it. `updatedAt` is GitHub's (`KnownItem.updatedAt`); the rest say what moved.
 */
export interface ItemChange extends Partial<PullStands> {
  readonly state: Exclude<ItemState, "draft">;
  readonly updatedAt?: string;
  readonly assignees: readonly string[];
  /** `owner/7: In Progress`, each Project it is on. */
  readonly lanes: readonly string[];
}

/**
 * A term of `Gate.conditions`. What is so or not each pass is a `Condition`,
 * another thing.
 */
export type GateTerm =
  | {
      readonly kind: "changed";
      readonly item: GitHubItem;
      /** As read when the gate was armed: what a change is from. */
      readonly since?: ItemChange;
    }
  | {
      readonly kind: "time";
      /** ms since the epoch. */
      readonly at: number;
    }
  | {
      readonly kind: "external";
      /** In words: only its satisfier can say it came. */
      readonly what: string;
    };

/** Who makes a gate true: whom its stalled nudge is about. */
export type Satisfier =
  | { readonly kind: "task"; readonly taskId: TaskId }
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
export const GATE_CONDITIONS_MAX = 8;

/**
 * How often the orchestrator is asked whether a gate DevHub cannot check is
 * met (`gate.check`): one cadence for every such gate, on the same wall-clock
 * slots, so the gates due fall due together. How often to ask is not the
 * orchestrator's to choose.
 */
export const GATE_CHECK_EVERY_MS = 30 * MINUTE_MS;
/** The same, said. */
export const EXTERNAL_ASKED_EVERY = `external: のゲートは ${timeLength(GATE_CHECK_EVERY_MS)}ごと`;

/**
 * Whether DevHub cannot check the gate itself, and so asks the orchestrator
 * about it periodically. Every kind but `external:` DevHub reads itself,
 * whoever its satisfier is.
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
 * `owner/repo#N` says no kind: an Issue until it is read, whose page GitHub
 * gives for a pull request too.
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
export const GATE_NEEDS_BY = `ゲートには満たす者を付けてください。--by に付けるのは ${BY_TAKES}。`;

/** `--by` as it is typed: what it names is not looked for yet. */
export type SatisfierTyped =
  | { readonly kind: "task"; readonly number: TaskNumber }
  | { readonly kind: "agent"; readonly named: string }
  | Extract<Satisfier, { readonly kind: "party" | "clock" }>;

/**
 * `--by`. An agent is named by its id or name (the caller finds it); `clock` is
 * for a gate of times only; anything else is a named party outside DevHub.
 */
export function parseSatisfier(text: string): SatisfierTyped {
  const trimmed = text.trim();
  if (trimmed === "") refuse(GATE_NEEDS_BY);
  const number = parseMarkedTaskNumber(trimmed);
  if (number !== undefined) return { kind: "task", number };
  const agent = /^agent=(\S+)$/u.exec(trimmed);
  if (agent !== null) return { kind: "agent", named: agent[1]! };
  if (trimmed === "clock") return { kind: "clock" };
  if (textLength(trimmed) > PARTY_LIMIT)
    refuse(tooLongWords("--by ", PARTY_LIMIT));
  const party = { kind: "party" as const, name: trimmed };
  if (isPerson(party)) refuse(PERSON_GATE_REFUSAL);
  return party;
}

export const PERSON_GATE_REFUSAL = `ゲートでマスターを待つことはできません。あなたはマスターの代わりで、マスターが自分の作業を自分で止めることはありません。ゲートはマスターのボードに出ないので、待たれていることにも気づきません。自分で決めるか、マスターにしかできないこと (ログイン、シークレット、${IRREVERSIBLE_IS}判断) なら、メンバーにエスカレーションを上げさせてください (${SCREENED})。`;

/** As a line to an Agent says it. */
export function satisfierWords(
  by: Satisfier,
  markOf: (id: TaskId) => string,
): string {
  switch (by.kind) {
    case "task":
      return markOf(by.taskId);
    case "agent":
      return agentMark(by.agentId, by.name);
    case "party":
      return by.name;
    case "clock":
      return "clock";
  }
}

/** Who satisfies it, on the board, in the person's words. */
export function satisfierLabel(
  by: Satisfier,
  markOf: (id: TaskId) => string,
): string {
  switch (by.kind) {
    case "agent":
      return nameOrId(by.name, by.agentId);
    case "clock":
      return "DevHub";
    case "party":
      return by.name;
    case "task":
      return markOf(by.taskId);
  }
}

export const GATE_OVERDUE = "予定超過";

/** `human`, `human: review`, `人`, `マスター`. */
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

/** As a line to an Agent says it. */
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
 * Uncut, for a gate's popover: `termShort` and `termWords` cut a long party's
 * word.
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

/** A condition on the board's card. */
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

export function termsShort(conditions: readonly GateTerm[]): string {
  return joinedShort(conditions.map(termShort));
}

function joinedShort(shorts: readonly string[]): string {
  return shorts.join(" / ");
}

export function termsWords(conditions: readonly GateTerm[]): string {
  return conditions.map(termWords).join("; ");
}

/** The two answers to whether a gate's condition came, as whoever is asked gives them. */
const CHECKED = '--note "<何を確かめ、何が分かったか>"';
export const GATE_CAME = `task gate pass G ${CHECKED}`;
export const GATE_NOT_YET = `task gate wait G ${CHECKED}`;

export function awaitedWords(
  gate: Pick<Gate, "conditions" | "by">,
  markOf: (id: TaskId) => string,
): string {
  return `${termsShort(gate.conditions)}; 満たすのは ${satisfierWords(gate.by, markOf)}`;
}

/** Any URL in what an `external:` waits for; none for a time. */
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
 * 「PR #9: レビュー 承認→変更要求、未解決 0→2」; undefined when nothing did.
 * Where only GitHub's `updatedAt` moved (a comment, a push, a label), DevHub
 * does not read the comment, the agent does (`gh`).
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
  // Only where both readings read them: not read (absent) is not none.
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

/** The title of a gate whose conditions are said already (`GateWire`). */
export const gateTitle = (gate: {
  readonly conditions: readonly { readonly short: string }[];
}): string => joinedShort(gate.conditions.map((one) => one.short));

export const gateUrls = (gate: {
  readonly conditions: readonly { readonly urls?: readonly string[] }[];
}): readonly string[] => [
  ...new Set(gate.conditions.flatMap((one) => one.urls ?? [])),
];
