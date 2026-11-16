/**
 * A 待機 task's wake conditions (`task status T waiting --until COND`): what
 * it is waiting for, said so DevHub can see it happen, so that it wakes the
 * orchestrator for that and nothing else (`docs/orchestrator.md`, "待機").
 *
 * - **An item's state**: `issue-closed:`, `issue-reopened:`, `pr-merged:`,
 *   `pr-closed:` (closed unmerged), `pr-approved:` (review decision
 *   APPROVED), `checks-passed:` / `checks-failed:` (the pull request's head
 *   checks settled one way) — each of an Issue or a pull request, as
 *   `owner/repo#N` or its URL. Read off the GitHub poll, which reads the
 *   item by URL as it reads a task's links (`taskItemLinks`).
 * - **A command**: `cmd:<shell> [every=10m]`, run on the machine of the
 *   task's agent (or this one) every `every` (at least `CMD_MIN_EVERY_MS`),
 *   met when it exits 0.
 * - **A time** is `--check-at` (`time:<datetime>` is the same thing, said
 *   the same way): it wakes as `due`, once.
 *
 * Several are any of: the first one met wakes the task, once (`met`).
 *
 * Pure: parsing, words and the reading of facts.
 */

/** The item conditions. */
export const WAIT_ITEM_KINDS = [
  "issue-closed",
  "issue-reopened",
  "pr-merged",
  "pr-closed",
  "pr-approved",
  "checks-passed",
  "checks-failed",
] as const;

export type WaitItemKind = (typeof WAIT_ITEM_KINDS)[number];

/** Every kind `--until` takes, as a refusal lists them. */
export const WAIT_KINDS = [...WAIT_ITEM_KINDS, "time", "cmd"] as const;

export type WaitCondition =
  | {
      readonly kind: WaitItemKind;
      /** Its GitHub URL, canonical (`https://github.com/o/r/issues/N`). */
      readonly item: string;
    }
  | {
      readonly kind: "cmd";
      readonly command: string;
      readonly everyMs: number;
    };

/** The least a command waits between two runs. */
export const CMD_MIN_EVERY_MS = 60_000;
/** A command's interval when none is given. */
export const CMD_DEFAULT_EVERY_MS = 10 * 60_000;
/** How long one run may take before it is stopped (and counts as unmet). */
export const CMD_TIMEOUT_MS = 60_000;
export const CMD_LIMIT = 2_000;
/** How many conditions one wait takes. */
export const WAIT_CONDITIONS_MAX = 8;

export class WaitConditionError extends Error {
  override readonly name = "WaitConditionError";
}

function refuse(message: string): never {
  throw new WaitConditionError(message);
}

/** `30s`, `10m`, `2h`: milliseconds, or undefined. */
function duration(text: string): number | undefined {
  const match = /^(\d+)(s|m|h)$/u.exec(text.trim());
  if (match === null) return undefined;
  const n = Number(match[1]);
  return n * (match[2] === "s" ? 1_000 : match[2] === "m" ? 60_000 : 3_600_000);
}

const PULL_KINDS: ReadonlySet<WaitItemKind> = new Set([
  "pr-merged",
  "pr-closed",
  "pr-approved",
  "checks-passed",
  "checks-failed",
]);

/**
 * An item as a condition names it — `owner/repo#N` or a GitHub Issue or
 * pull request URL — as its canonical URL: an Issue's `issues/N`, a pull
 * request's `pull/N` (by the kind, for `owner/repo#N`).
 */
export function waitItemUrl(text: string, kind: WaitItemKind): string {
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

/**
 * One `--until` as given: a condition, or a time (`time:` — the wait's
 * `--check-at`, read by `parseTime`). Refused, with the kinds it takes,
 * when it does not read.
 */
export function parseWaitCondition(
  text: string,
  parseTime: (text: string) => number,
): { readonly condition: WaitCondition } | { readonly checkAt: number } {
  const at = text.indexOf(":");
  const kind = at < 0 ? text.trim() : text.slice(0, at).trim();
  const rest = at < 0 ? "" : text.slice(at + 1);
  if (kind === "time") return { checkAt: parseTime(rest.trim()) };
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
    return { condition: { kind: "cmd", command: unquoted, everyMs } };
  }
  if ((WAIT_ITEM_KINDS as readonly string[]).includes(kind)) {
    if (rest.trim() === "")
      refuse(`${kind}: needs an item (${kind}:owner/repo#N).`);
    return {
      condition: {
        kind: kind as WaitItemKind,
        item: waitItemUrl(rest, kind as WaitItemKind),
      },
    };
  }
  refuse(
    `--until ${JSON.stringify(text)}: not a condition. It takes ${WAIT_KINDS.map((one) => `${one}:`).join(", ")} (e.g. issue-closed:acme/web#123, cmd:'curl -fsS https://…' every=10m, time:2026-11-20T09:00).`,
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

/** A condition as a line says it: `issue-closed acme/web#123`. */
export function conditionWords(condition: WaitCondition): string {
  if (condition.kind === "cmd")
    return `cmd '${cmdWords(condition.command)}' every=${everyWords(condition.everyMs)}`;
  return `${condition.kind} ${itemRef(condition.item)}`;
}

function everyWords(ms: number): string {
  if (ms % 3_600_000 === 0) return `${String(ms / 3_600_000)}h`;
  if (ms % 60_000 === 0) return `${String(ms / 60_000)}m`;
  return `${String(Math.round(ms / 1_000))}s`;
}

const SHORT_WORDS: Record<WaitItemKind, string> = {
  "issue-closed": "が閉じたら",
  "issue-reopened": "が開き直したら",
  "pr-merged": "がマージされたら",
  "pr-closed": "がマージされずに閉じたら",
  "pr-approved": "が承認されたら",
  "checks-passed": "の checks が通ったら",
  "checks-failed": "の checks が落ちたら",
};

/** A condition on the board's card, short: 「#123 が閉じたら」. */
export function conditionShort(condition: WaitCondition): string {
  if (condition.kind === "cmd")
    return `「${cmdWords(condition.command).slice(0, 24)}」が成功したら`;
  const number = /\/(\d+)$/u.exec(condition.item)?.[1] ?? "";
  return `#${number} ${SHORT_WORDS[condition.kind]}`;
}

/** An item's facts, as a condition reads them. */
export interface WaitItemFacts {
  readonly state: "open" | "closed" | "merged";
  /** The pull request's: its own for a pull request. */
  readonly review?: string;
  readonly checks?: string;
}

/** Whether an item condition is met by `facts` (undefined: not read yet). */
export function itemConditionMet(
  kind: WaitItemKind,
  facts: WaitItemFacts | undefined,
): boolean {
  if (facts === undefined) return false;
  switch (kind) {
    case "issue-closed":
      return facts.state !== "open";
    case "issue-reopened":
      return facts.state === "open";
    case "pr-merged":
      return facts.state === "merged";
    case "pr-closed":
      return facts.state === "closed";
    case "pr-approved":
      return facts.review === "approved";
    case "checks-passed":
      return facts.checks === "passing";
    case "checks-failed":
      return facts.checks === "failing";
  }
}

/** The same condition twice is once. */
export function sameCondition(a: WaitCondition, b: WaitCondition): boolean {
  if (a.kind === "cmd" || b.kind === "cmd")
    return (
      a.kind === "cmd" &&
      b.kind === "cmd" &&
      a.command === b.command &&
      a.everyMs === b.everyMs
    );
  return a.kind === b.kind && a.item === b.item;
}

/** Conditions read back from the file; any that does not read is left out. */
export function conditionsFrom(value: unknown): readonly WaitCondition[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((one): WaitCondition[] => {
    if (typeof one !== "object" || one === null) return [];
    const record = one as Record<string, unknown>;
    const kind = record["kind"];
    if (kind === "cmd") {
      const command = record["command"];
      const everyMs = record["everyMs"];
      return typeof command === "string" &&
        command.trim() !== "" &&
        typeof everyMs === "number" &&
        everyMs >= CMD_MIN_EVERY_MS
        ? [{ kind, command, everyMs }]
        : [];
    }
    const item = record["item"];
    return (WAIT_ITEM_KINDS as readonly unknown[]).includes(kind) &&
      typeof item === "string" &&
      /^https:\/\/github\.com\//u.test(item)
      ? [{ kind: kind as WaitItemKind, item }]
      : [];
  });
}
