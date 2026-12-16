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
 * - **A pull request's checks** (`checks-passed:` / `checks-failed:`):
 *   gone. Refused at `--until`; a stored gate with one is removed
 *   (`OrchestratorService.#keepGatesConsistent`).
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

import { findUrls } from "./urlText.js";

/** A pull request's checks, settled one way: gone, still read to be removed. */
export const GATE_ITEM_KINDS = ["checks-passed", "checks-failed"] as const;

export type GateItemKind = (typeof GATE_ITEM_KINDS)[number];

/**
 * The item kinds there were, one per outcome: a gate with one is
 * converted to `changed:` once, with version 6 (`migrateTasksV5`), and
 * `--until` refuses them.
 */
export const OLD_ITEM_KINDS = [
  "issue-closed",
  "issue-reopened",
  "pr-merged",
  "pr-closed",
  "pr-approved",
] as const;

/** Every kind a gate takes, as a refusal lists them. */
export const GATE_KINDS = ["cmd", "time", "external", "changed"] as const;

/**
 * Which kinds a gate takes (`Plan.gateRefusal`): what a refusal says.
 */
export const GATE_LANE_KINDS =
  "A gate takes cmd:, external:, time: and changed:.";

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
    };

/** Who makes a gate true: whom its stalled nudge is about. */
export type Satisfier =
  | { readonly kind: "task"; readonly task: number }
  | { readonly kind: "agent"; readonly agentId: string; readonly name?: string }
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
      /** The last line it wrote to stderr; "" none. */
      readonly stderr: string;
    }
  | { readonly kind: "timed_out" }
  | { readonly kind: "not_run"; readonly reason: string };

/**
 * Why a run of a `cmd:` condition did not meet its gate, as the board and
 * `task plan` say it (statiolake/project-items#315): the command not found
 * (exit 127, the shell's), found but not runnable (126), another exit code,
 * a run past its time, or one that never ran — with the last line it wrote
 * to stderr, its own words. Undefined: it met the gate (exit 0).
 */
export function commandRunWords(run: CommandRun): string | undefined {
  switch (run.kind) {
    case "timed_out":
      return `${String(Math.round(CMD_TIMEOUT_MS / 1000))} 秒で終わらず止めた`;
    case "not_run":
      return `実行できなかった (${run.reason})`;
    case "exited": {
      if (run.code === 0) return undefined;
      const what =
        run.code === 127
          ? "コマンドが見つからない (終了コード 127)"
          : run.code === 126
            ? "コマンドを実行できない (終了コード 126)"
            : `終了コード ${String(run.code)}`;
      const said = run.stderr.trim();
      return said === "" ? what : `${what}「${said}」`;
    }
  }
}

/** The last non-empty line of a command's stderr, cut to 200 characters. */
export function lastErrorLine(stderr: string): string {
  const line =
    stderr
      .split("\n")
      .map((one) => one.trim())
      .filter((one) => one !== "")
      .at(-1) ?? "";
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
  kind: GateItemKind | "changed",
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
  if (kind === "lane-left")
    refuse(
      `--until ${JSON.stringify(text)}: lane-left: is gone. A task whose Issue's workflow state is waiting (work = "waiting") waits on its gates; one in a paused state is waiting by itself, with no gate. ${GATE_LANE_KINDS}`,
    );
  if (kind === "changed") {
    if (rest.trim() === "")
      refuse("changed: needs an item (changed:owner/repo#N, or its URL).");
    return { kind: "changed", item: gateItemUrl(rest, "changed") };
  }
  if (kind === "checks-passed" || kind === "checks-failed")
    refuse(
      `--until ${JSON.stringify(text)}: ${kind}: is gone. A pull request's checks are notified as they settle, with or without a gate: do not wait for them. ${GATE_LANE_KINDS}`,
    );
  if ((OLD_ITEM_KINDS as readonly string[]).includes(kind))
    refuse(
      `--until ${JSON.stringify(text)}: ${kind}: is gone. A change to an Issue or a pull request (closed, merged, a review) is notified as it is, with or without a gate: do not wait for it.`,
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
  refuse(
    `--until ${JSON.stringify(text)}: not a gate condition. It takes ${GATE_KINDS.map((one) => `${one}:`).join(", ")} (e.g. cmd:'curl -fsS https://…' every=10m, time:2026-11-20T09:00, external:'Bob の返事').`,
  );
}

/**
 * `--by`: who satisfies a gate. `%7` (`#7`, `t7`) a task; `agent=<id>`
 * an agent (the caller resolves the id or name); `clock` the clock (a gate
 * of times only); anything else a named party outside DevHub.
 */
export function parseSatisfier(text: string): Satisfier {
  const trimmed = text.trim();
  if (trimmed === "")
    refuse(
      "--by names who satisfies the gate: an agent (agent=<id>), a task (%7) or a party outside DevHub ('upstream maintainer', 'acme security team').",
    );
  const task = /^(?:task=|%|#|t)(\d{1,9})$/u.exec(trimmed);
  if (task !== null) return { kind: "task", task: Number(task[1]) };
  const agent = /^agent=(\S+)$/u.exec(trimmed);
  if (agent !== null) return { kind: "agent", agentId: agent[1]! };
  if (trimmed === "clock") return { kind: "clock" };
  if ([...trimmed].length > PARTY_LIMIT)
    refuse(`--by is at most ${String(PARTY_LIMIT)} characters.`);
  const party: Satisfier = { kind: "party", name: trimmed };
  if (isPerson(party)) refuse(PERSON_GATE_REFUSAL);
  return party;
}

/**
 * Why `--by human` is refused: the orchestrator is the person's stand-in and
 * judges as they would, and nobody waits on their own work. A gate is not on
 * the person's board, so it would wait on them without their knowing
 * (project-items#49). Work only the person can do is asked for with an
 * escalation (`--secret` for a credential, project-items#48).
 */
export const PERSON_GATE_REFUSAL =
  "a gate does not wait on the person: you are their stand-in, and they would never gate their own work on themselves. A gate is not on their board, so they would never know they were waited on. Decide it yourself, or — if only the person can do it (a login, a secret, a judgement that cannot be undone) — have the member raise an escalation (a login, an API key or any secret only they have), which the leader's screening puts on their board.";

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
    default:
      return `${condition.kind}:${itemRef(condition.item)}`;
  }
}

/** A satisfier as `--by` takes it, one shell word. */
export function satisfierArg(by: Satisfier): string {
  switch (by.kind) {
    case "task":
      return `%${String(by.task)}`;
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
 * か url にできるのはして」): an Issue or a pull request (`changed:`), a pull request's checks page (`checks-*:`), any URL in what
 * an `external:` waits for. None for a command or a time.
 */
export function conditionUrls(condition: GateCondition): readonly string[] {
  switch (condition.kind) {
    case "changed":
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
  const item = record["item"];
  if (typeof item !== "string" || !/^https:\/\/github\.com\//u.test(item))
    return undefined;
  // Its change counted from the first reading of the item once it is armed.
  if (kind === "changed") {
    const since = changeFrom(record["since"]);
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
