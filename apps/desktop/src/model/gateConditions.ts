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
 * - **A pull request's checks**: `checks-passed:` / `checks-failed:` (its
 *   head checks settled one way): CI, not the item's conversation.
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
 * - **A card in a quiet lane**: `lane-left:` an item on a registered
 *   Project (`owner/repo#N` or its URL), met whenever it is not in one of
 *   the person's quiet lanes (`[orchestrator.github] quiet_lanes`) as
 *   read: it left, it never was, it is off the Project, or it closed. A
 *   **lane gate** (`lane-left:` alone) parks a task the person parked on
 *   the board: refused when an item is not in a quiet lane as last read,
 *   and met on the next read when one slipped through. Its satisfier is
 *   the person (the default `--by`); it is never asked about or stalled.
 *
 * Several on one gate are any of: the first one met satisfies it, once.
 * Another task is not a condition: it is a plain edge (`task after`).
 *
 * **Who satisfies it** (`Satisfier`) is required: an agent, a task, or a
 * named party outside DevHub (`human: review`, `upstream maintainer`); a
 * gate of times only is the clock's. It is who a stalled gate's nudge is
 * about (`plan.ts`, root causes).
 *
 * Pure: parsing, words and the reading of facts.
 */

import { findUrls } from "./urlText.js";

/** A pull request's checks, settled one way. */
export const GATE_ITEM_KINDS = ["checks-passed", "checks-failed"] as const;

export type GateItemKind = (typeof GATE_ITEM_KINDS)[number];

/**
 * The item kinds there were, one per outcome: a stored gate with one is
 * read as `changed:` (`conditionFrom`), and `--until` refuses them.
 */
const OLD_ITEM_KINDS = [
  "issue-closed",
  "issue-reopened",
  "pr-merged",
  "pr-closed",
  "pr-approved",
] as const;

/** Every kind a gate takes, as a refusal lists them. */
export const GATE_KINDS = [
  "changed",
  ...GATE_ITEM_KINDS,
  "cmd",
  "time",
  "external",
  "lane-left",
] as const;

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

export type GateCondition =
  | {
      readonly kind: "changed";
      /** Its GitHub URL, canonical (`https://github.com/o/r/issues/N`). */
      readonly item: string;
      /** The item as read when the gate was armed: what a change is from. */
      readonly since?: ItemChange;
    }
  | {
      readonly kind: GateItemKind;
      /** Its GitHub URL, canonical (`https://github.com/o/r/pull/N`). */
      readonly item: string;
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
    }
  | {
      /** A lane gate's: the item is not in a quiet lane (left, or never was). */
      readonly kind: "lane-left";
      /** Its GitHub URL, canonical. */
      readonly item: string;
      /** The quiet lane it was in when the gate was made, by name (`ほぼ完了`). */
      readonly lane?: string;
    };

/** Who makes a gate true: whom its stalled nudge is about. */
export type Satisfier =
  | { readonly kind: "task"; readonly task: number }
  | { readonly kind: "agent"; readonly agentId: string; readonly name?: string }
  | {
      /** Outside DevHub: `human: review`, `upstream maintainer`. */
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
export function checkedGate(conditions: readonly GateCondition[]): boolean {
  return conditions.some((one) => one.kind === "external");
}

export class GateConditionError extends Error {
  override readonly name = "GateConditionError";
}

function refuse(message: string): never {
  throw new GateConditionError(message);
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

const PULL_KINDS: ReadonlySet<string> = new Set([
  "checks-passed",
  "checks-failed",
]);

/**
 * An item as a condition names it — `owner/repo#N` or a GitHub Issue or
 * pull request URL — as its canonical URL: an Issue's `issues/N`, a pull
 * request's `pull/N` (by the kind, for `owner/repo#N`).
 */
export function gateItemUrl(
  text: string,
  kind: GateItemKind | "changed" | "lane-left",
): string {
  const trimmed = text.trim();
  const short = /^([\w.-]+)\/([\w.-]+)#(\d+)$/u.exec(trimmed);
  if (short !== null)
    return `https://github.com/${short[1]!}/${short[2]!}/${PULL_KINDS.has(kind) ? "pull" : "issues"}/${short[3]!}`;
  const url =
    /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(issues|pull)\/(\d+)(?:[/?#].*)?$/u.exec(
      trimmed,
    );
  if (url === null)
    refuse(
      `${kind}: ${JSON.stringify(text)} is not an Issue or a pull request (owner/repo#N, or its GitHub URL).`,
    );
  if (PULL_KINDS.has(kind) && url[3] !== "pull")
    refuse(`${kind}: ${JSON.stringify(text)} is an Issue, not a pull request.`);
  return `https://github.com/${url[1]!}/${url[2]!}/${url[3]!}/${url[4]!}`;
}

/** A `lane-left:` item's canonical URL: `owner/repo#N` is read as an Issue. */
function laneItemUrl(text: string): string {
  return gateItemUrl(text, "lane-left");
}

/** One `--until` of `task gate new`, as given; refused, with the kinds, when it does not read. */
export function parseGateCondition(
  text: string,
  parseTime: (text: string) => number,
): GateCondition {
  const at = text.indexOf(":");
  const kind = at < 0 ? text.trim() : text.slice(0, at).trim();
  const rest = at < 0 ? "" : text.slice(at + 1);
  if (kind === "time") return { kind: "time", at: parseTime(rest.trim()) };
  if (kind === "external") {
    const what = rest.trim();
    if (what === "")
      refuse("external: says what is waited for (external:'Bob の返事').");
    const unquoted = /^'(.*)'$/su.exec(what)?.[1] ?? what;
    if (unquoted.length > EXTERNAL_LIMIT)
      refuse(`external: is at most ${String(EXTERNAL_LIMIT)} characters.`);
    return { kind: "external", what: unquoted };
  }
  if (kind === "lane-left") {
    if (rest.trim() === "")
      refuse("lane-left: needs an item (lane-left:owner/repo#N, or its URL).");
    return { kind: "lane-left", item: laneItemUrl(rest) };
  }
  if (kind === "changed") {
    if (rest.trim() === "")
      refuse("changed: needs an item (changed:owner/repo#N, or its URL).");
    return { kind: "changed", item: gateItemUrl(rest, "changed") };
  }
  if ((OLD_ITEM_KINDS as readonly string[]).includes(kind))
    refuse(
      `--until ${JSON.stringify(text)}: ${kind}: is gone. An Issue or a pull request is waited on by changed:<item>, met by any change to it — closed, merged, a review of any kind, a comment, a thread, a push, a label, its lane — and what changed is said when it is met: then decide whether to wait again. One outcome alone (approved, merged) could be waited for for ever.`,
    );
  if (kind === "task-done")
    refuse(
      `${JSON.stringify(text)}: another task is not a gate's condition but an edge of the plan: task after <this task> <that task>.`,
    );
  if (kind === "cmd") {
    const every = /\s+every=(\S+)\s*$/u.exec(rest);
    const command = (every === null ? rest : rest.slice(0, every.index)).trim();
    const unquoted = /^'(.*)'$/su.exec(command)?.[1] ?? command;
    if (unquoted.trim() === "") refuse("cmd: needs a command (cmd:'<shell>').");
    if (unquoted.length > CMD_LIMIT)
      refuse(`cmd: a command is at most ${String(CMD_LIMIT)} characters.`);
    const everyMs = every === null ? CMD_DEFAULT_EVERY_MS : duration(every[1]!);
    if (everyMs === undefined)
      refuse(`cmd: every=${every![1]!} is not a duration (30s, 10m, 2h).`);
    if (everyMs < CMD_MIN_EVERY_MS)
      refuse(
        `cmd: every= is at least ${String(CMD_MIN_EVERY_MS / 60_000)}m (a command is run on a machine: not a busy loop).`,
      );
    return { kind: "cmd", command: unquoted, everyMs };
  }
  if ((GATE_ITEM_KINDS as readonly string[]).includes(kind)) {
    if (rest.trim() === "")
      refuse(`${kind}: needs an item (${kind}:owner/repo#N).`);
    return {
      kind: kind as GateItemKind,
      item: gateItemUrl(rest, kind as GateItemKind),
    };
  }
  refuse(
    `--until ${JSON.stringify(text)}: not a gate condition. It takes ${GATE_KINDS.map((one) => `${one}:`).join(", ")} (e.g. changed:acme/web#123, cmd:'curl -fsS https://…' every=10m, time:2026-11-20T09:00, external:'Bob の返事').`,
  );
}

/**
 * `--by`: who satisfies a gate. `task=7` (`#7`, `t7`) a task; `agent=<id>`
 * an agent (the caller resolves the id or name); `clock` the clock (a gate
 * of times only); anything else a named party outside DevHub.
 */
export function parseSatisfier(text: string): Satisfier {
  const trimmed = text.trim();
  if (trimmed === "")
    refuse(
      "--by names who satisfies the gate: an agent (agent=<id>), a task (task=7) or a party outside DevHub ('human: review', 'upstream maintainer').",
    );
  const task = /^(?:task=|#|t)(\d{1,9})$/u.exec(trimmed);
  if (task !== null) return { kind: "task", task: Number(task[1]) };
  const agent = /^agent=(\S+)$/u.exec(trimmed);
  if (agent !== null) return { kind: "agent", agentId: agent[1]! };
  if (trimmed === "clock") return { kind: "clock" };
  if ([...trimmed].length > PARTY_LIMIT)
    refuse(`--by is at most ${String(PARTY_LIMIT)} characters.`);
  return { kind: "party", name: trimmed };
}

/** `task=7`, `agent=1a2b3c4d`, `human: review`, `clock`: as a line says it. */
export function satisfierWords(by: Satisfier): string {
  switch (by.kind) {
    case "task":
      return `task=${String(by.task)}`;
    case "agent":
      return `agent=${by.agentId.slice(0, 8)}${by.name === undefined ? "" : ` (${by.name})`}`;
    case "party":
      return by.name;
    case "clock":
      return "clock";
  }
}

/** Whether a party is the person (`human`, `human: review`, `人`). */
export function isPerson(by: Satisfier): boolean {
  return by.kind === "party" && /^(?:human|person|人)\b/iu.test(by.name);
}

/** `acme/web#123`: an item URL as a line names it. */
export function itemRef(url: string): string {
  const match = /github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)/u.exec(
    url,
  );
  return match === null ? url : `${match[1]!}#${match[2]!}`;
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

/** A shell word: as is when plain, else double-quoted, else single-quoted. */
function shellWord(text: string): string {
  if (/^[\w@%+=:,./#-]+$/u.test(text)) return text;
  if (!/["$`\\!]/u.test(text)) return `"${text}"`;
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/** A condition as `--until` takes it, one shell word: `issue-closed:acme/web#123`. */
export function conditionArg(condition: GateCondition): string {
  switch (condition.kind) {
    case "cmd":
      return shellWord(
        `cmd:'${condition.command}' every=${everyWords(condition.everyMs)}`,
      );
    case "time":
      return `time:${new Date(condition.at).toISOString()}`;
    case "external":
      return shellWord(`external:'${condition.what}'`);
    case "lane-left":
      return `lane-left:${itemRef(condition.item)}`;
    default:
      return `${condition.kind}:${itemRef(condition.item)}`;
  }
}

/** A satisfier as `--by` takes it, one shell word. */
export function satisfierArg(by: Satisfier): string {
  switch (by.kind) {
    case "task":
      return `task=${String(by.task)}`;
    case "agent":
      return `agent=${by.agentId}`;
    case "party":
      return shellWord(by.name);
    case "clock":
      return "clock";
  }
}

/** A condition as a line says it: `issue-closed acme/web#123`. */
export function conditionWords(condition: GateCondition): string {
  switch (condition.kind) {
    case "cmd":
      return `cmd '${cmdWords(condition.command)}' every=${everyWords(condition.everyMs)}`;
    case "time":
      return `time ${new Date(condition.at).toISOString()}`;
    case "external":
      return `external '${cmdWords(condition.what)}'`;
    case "lane-left":
      return `lane-left ${itemRef(condition.item)}${condition.lane === undefined ? "" : ` (${condition.lane})`}`;
    default:
      return `${condition.kind} ${itemRef(condition.item)}`;
  }
}

const SHORT_WORDS: Record<GateItemKind | "changed", string> = {
  changed: "が変わったら",
  "checks-passed": "の checks が通ったら",
  "checks-failed": "の checks が落ちたら",
};

/**
 * A condition in full, uncut: what a gate's popover says. `conditionShort`
 * and `conditionWords` cut a long command or party's word for a node's
 * label and a line; this never does.
 */
export function conditionFull(condition: GateCondition): string {
  switch (condition.kind) {
    case "cmd":
      return `「${condition.command}」が成功したら (every=${everyWords(condition.everyMs)})`;
    case "external":
      return `「${condition.what}」`;
    case "time":
      return `${conditionShort(condition)} (${new Date(condition.at).toISOString()})`;
    default:
      return `${conditionShort(condition)} (${conditionWords(condition)})`;
  }
}

/** A condition on the board's card, short: 「#123 が閉じたら」. */
export function conditionShort(condition: GateCondition): string {
  switch (condition.kind) {
    case "cmd":
      return `「${cmdWords(condition.command).slice(0, 24)}」が成功したら`;
    case "time": {
      const at = new Date(condition.at);
      const two = (n: number) => String(n).padStart(2, "0");
      return `${String(at.getMonth() + 1)}/${String(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())} になったら`;
    }
    case "external":
      return `「${cmdWords(condition.what).slice(0, 24)}」`;
    case "lane-left": {
      const number = /\/(\d+)$/u.exec(condition.item)?.[1] ?? "";
      return `#${number} が${condition.lane === undefined ? "静観レーン" : `「${condition.lane}」`}から外れたら`;
    }
    default: {
      const number = /\/(\d+)$/u.exec(condition.item)?.[1] ?? "";
      return `#${number} ${SHORT_WORDS[condition.kind]}`;
    }
  }
}

/** An item's facts, as a condition reads them. */
export interface GateItemFacts {
  readonly state: "open" | "closed" | "merged";
  /** The pull request's: its own for a pull request. */
  readonly review?: string;
  readonly checks?: string;
}

/** Whether an item condition is met by `facts` (undefined: not read yet). */
export function itemConditionMet(
  kind: GateItemKind,
  facts: GateItemFacts | undefined,
): boolean {
  if (facts === undefined) return false;
  switch (kind) {
    case "checks-passed":
      return facts.checks === "passing";
    case "checks-failed":
      return facts.checks === "failing";
  }
}

/**
 * Where a condition's target can be opened (the person: 「待つものの対象と
 * か url にできるのはして」): an Issue or a pull request (`changed:`,
 * `lane-left:`), a pull request's checks page (`checks-*:`), any URL in what
 * an `external:` waits for. None for a command or a time.
 */
export function conditionUrls(condition: GateCondition): readonly string[] {
  switch (condition.kind) {
    case "changed":
    case "lane-left":
      return [condition.item];
    case "checks-passed":
    case "checks-failed":
      return [`${condition.item}/checks`];
    case "external":
      return findUrls(condition.what).map((one) => one.href);
    default:
      return [];
  }
}

/** The same condition twice is once. */
export function sameCondition(a: GateCondition, b: GateCondition): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** One condition read back from the file; undefined when it does not read. */
export function conditionFrom(value: unknown): GateCondition | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const kind = record["kind"];
  if (kind === "cmd") {
    const command = record["command"];
    const everyMs = record["everyMs"];
    return typeof command === "string" &&
      command.trim() !== "" &&
      typeof everyMs === "number" &&
      everyMs >= CMD_MIN_EVERY_MS
      ? { kind, command, everyMs }
      : undefined;
  }
  if (kind === "time") {
    const at = record["at"];
    return typeof at === "number" && Number.isFinite(at)
      ? { kind, at }
      : undefined;
  }
  if (kind === "external") {
    const what = record["what"];
    return typeof what === "string" && what.trim() !== ""
      ? { kind, what }
      : undefined;
  }
  if (kind === "lane-left") {
    const item = record["item"];
    const lane = record["lane"];
    return typeof item === "string" && /^https:\/\/github\.com\//u.test(item)
      ? {
          kind,
          item,
          ...(typeof lane === "string" && lane !== "" ? { lane } : {}),
        }
      : undefined;
  }
  const item = record["item"];
  if (typeof item !== "string" || !/^https:\/\/github\.com\//u.test(item))
    return undefined;
  // One kind per outcome, from before `changed:`: read as `changed:`, its
  // change counted from the first reading of the item once it is armed.
  if (
    kind === "changed" ||
    (OLD_ITEM_KINDS as readonly unknown[]).includes(kind)
  ) {
    const since = kind === "changed" ? changeFrom(record["since"]) : undefined;
    return { kind: "changed", item, ...(since === undefined ? {} : { since }) };
  }
  return (GATE_ITEM_KINDS as readonly unknown[]).includes(kind)
    ? { kind: kind as GateItemKind, item }
    : undefined;
}

function changeFrom(value: unknown): ItemChange | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const strings = (one: unknown) =>
    Array.isArray(one) ? one.filter((each) => typeof each === "string") : [];
  if (typeof record["state"] !== "string") return undefined;
  return {
    state: record["state"],
    ...(typeof record["updatedAt"] === "string"
      ? { updatedAt: record["updatedAt"] }
      : {}),
    ...(typeof record["review"] === "string"
      ? { review: record["review"] }
      : {}),
    ...(typeof record["unresolved"] === "number"
      ? { unresolved: record["unresolved"] }
      : {}),
    ...(typeof record["checks"] === "string"
      ? { checks: record["checks"] }
      : {}),
    assignees: strings(record["assignees"]),
    lanes: strings(record["lanes"]),
  };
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
  if ((before.review ?? "none") !== (now.review ?? "none"))
    parts.push(
      `レビュー ${from(REVIEW_WORDS[before.review ?? "none"] ?? before.review, REVIEW_WORDS[now.review ?? "none"] ?? now.review)}`,
    );
  if ((before.unresolved ?? 0) !== (now.unresolved ?? 0))
    parts.push(`未解決 ${from(before.unresolved ?? 0, now.unresolved ?? 0)}`);
  if ((before.checks ?? "none") !== (now.checks ?? "none"))
    parts.push(`checks ${from(before.checks ?? "none", now.checks ?? "none")}`);
  if (before.lanes.join(", ") !== now.lanes.join(", "))
    parts.push(
      `レーン ${from(before.lanes.join(", ") || "なし", now.lanes.join(", ") || "なし")}`,
    );
  if (
    [...before.assignees].sort().join(",") !==
    [...now.assignees].sort().join(",")
  )
    parts.push(
      `アサイン ${from(before.assignees.join(",") || "なし", now.assignees.join(",") || "なし")}`,
    );
  if (parts.length === 0 && before.updatedAt !== now.updatedAt)
    parts.push("更新あり (コメント・コミット・ラベルなど)");
  if (parts.length === 0) return undefined;
  const kind = /\/pull\//u.test(item) ? "PR" : "Issue";
  const number = /\/(\d+)$/u.exec(item)?.[1] ?? "";
  return `${kind} #${number}: ${parts.join("、")}`;
}

/** A satisfier read back; undefined when it does not read. */
export function satisfierFrom(value: unknown): Satisfier | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  switch (record["kind"]) {
    case "task":
      return typeof record["task"] === "number" &&
        Number.isInteger(record["task"]) &&
        record["task"] >= 1
        ? { kind: "task", task: record["task"] }
        : undefined;
    case "agent":
      return typeof record["agentId"] === "string" && record["agentId"] !== ""
        ? {
            kind: "agent",
            agentId: record["agentId"],
            ...(typeof record["name"] === "string"
              ? { name: record["name"] }
              : {}),
          }
        : undefined;
    case "party":
      return typeof record["name"] === "string" && record["name"].trim() !== ""
        ? { kind: "party", name: record["name"] }
        : undefined;
    case "clock":
      return { kind: "clock" };
    default:
      return undefined;
  }
}
