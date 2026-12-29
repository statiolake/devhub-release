/**
 * The ledger (`docs/orchestrator.md`, "The ledger"): every event DevHub
 * observes — about a task, or about an Issue, an agent or a gate no task
 * holds — is one row, kept in the tasks file (`TasksFile.rows`) while
 * its condition holds, with the rungs of its ladder told so far. A restart
 * of DevHub reads the rows back, so nothing is told twice and no rung is
 * forgotten.
 *
 * - **Rules** are pure functions of the facts: each returns the conditions
 *   holding now within what it looked at (its scope). `rowsNow` turns
 *   them into rows: the same condition (subject, kind, marks) keeps its
 *   rungs, a new one starts with none, one that no longer holds is gone.
 * - **Marks.** Other marks are another event: its ladder starts again. A
 *   kind with a count (`count`: unresolved threads, comments) is the same
 *   event while the count only grows: its rungs are kept.
 * - **The kinds** differ only by their row in `ROW_RULES`: the first
 *   responder (`first`) and what tells it (`via`). There is no count and
 *   no "then": **the ladder** is fixed — member, leader, master — and an
 *   event starts on its first responder's rung (`nextRung`). Each rung is
 *   told once (`rungs`); the master's is a blocking trouble DevHub
 *   raises on the task (`model/troubles.ts`).
 *   - `event` kinds are the task's events: **one in flight per task**
 *     (`eventInFlight`), the rest waiting in its queue.
 *   - `screening` and `question` are an escalation's and a request's own
 *     handling, each by a leader turn of its own.
 *   - `own` kinds are told by a turn or message their rule sends itself
 *     (`untracked_issue`, `gate_check`, `illegal_wait`, …).
 *   - A **one-off** (`direct_talk`, `report_withdrawn`, `card_held`, and
 *     DevHub's own to the main leader: `gate_removed`, `links_changed`,
 *     `workflow_reset`, and a script's `emitted` while off) is told once
 *     and gone: it has no condition that stands. The member's `comment`,
 *     `mention`, `pr_closed`, `issue_closed`, `review_approved` and
 *     `changes_requested` are one-off occurrences too, each waiting its
 *     turn in the task's queue.
 * - **A task has one member** (`Task.member`): what is the member's goes to
 *   it; a task with none it can reach has `start_member` (the leader has an
 *   earlier one go on, or starts one).
 * - **GitHub on a task's cards goes to its member**:
 *   every event observed on its Issues and pull requests (CI, reviews and
 *   their verdicts, comments, conflicts, mentions, a pull request merged or
 *   closed, an Issue closed) starts on the member's rung, saying what to do
 *   next. A task with no member it can reach keeps its event waiting
 *   (`eventInFlight`; the leader is asked for one by `start_member`). A comment
 *   by the viewer (the person, or an agent on their token) is no event.
 *
 * Pure.
 */

import type { AgentProfileKind } from "./agentProfile.js";
import { mutes, type EventSuppression } from "./escalationKinds.js";
import { fencedCode } from "./markdownCode.js";
import { quoted } from "./markdownQuote.js";
import { DEVHUB_SUBJECT, subjectKey, isTask } from "./subject.js";
import type { Task } from "./tasks.js";
import { headOf, tailOf, cutTo, endTo, firstSaid } from "./cutText.js";
import type { AgentId } from "./ids.js";
import { limitOver } from "./conversationReadings.js";
import {
  type Condition,
  conditionAlone,
  conditionOn,
  type MarksOf,
  marksText,
  ROW_KINDS,
  isRowKind,
  type RowKind,
  isAmong,
  sameCondition,
} from "./condition.js";
import { taskMark, type TaskId } from "./orchestrationIds.js";
import { table } from "./ruleCards.js";
import { joined } from "./japaneseSpacing.js";
import { TITLE_LIMIT } from "./escalationChecks.js";
import { clockTime } from "./clockTime.js";
import { DIRECT_TALK } from "./directTalk.js";
import { markdownDevhubLink } from "./devhubLink.js";
import type { Reason } from "./refusal.js";
import { TROUBLE_BUTTONS, type Trouble, BAR_REACHES } from "./troubles.js";
import { failedInARow } from "./amounts.js";

const LEADER_TURN = "a leader turn of its own";

export const CAN_HEADING = "## できること";

/** A rung of the ladder: whom an event is told to (the master's is a trouble). */
export type Rung = "member" | "leader" | "master";
/**
 * Who of the Orchestrator's side is told a thing: a row's rung, or the
 * master's words about a task. The master is never one: what comes to them
 * is a trouble or an escalation.
 */
export type Addressee = Exclude<Rung, "master">;

export function isRung(value: unknown): value is Rung {
  return isAddressee(value) || value === "master";
}

export function isAddressee(value: unknown): value is Addressee {
  return value === "member" || value === "leader";
}

/** Whom a rung reaches, as the person reads it. */
export const RUNG_WORDS: Readonly<Record<Rung, string>> = {
  member: "メンバー",
  leader: "リーダー",
  master: "マスター",
};

/** Who an event is told to first, and how. */
export interface KindRule {
  /** Its words, as a line. */
  readonly title: string;
  /** What changed on the task's cards, in a word: for a kind DevHub observes on them (`CHANGES_TOLD`). */
  readonly change?: string;
  /**
   * Its first responder: the rung it starts on. Absent: nobody is told, by
   * any rung — it waits on something nobody settles (a usage limit's reset).
   */
  readonly first?: Addressee;
  /**
   * What tells it: the task's ladder (`event`, one at a time per task), a
   * leader turn of its own (`screening`, `question`), or a turn or an act
   * its rule sends or does itself (`own`). Nothing of the ledger goes to the
   * person: the master's rung is a trouble, and what needs the person's
   * decision is an escalation (`model/escalations.ts`).
   */
  readonly via: "event" | "screening" | "question" | "own";
  /** Told once and gone: it has no condition that stands. */
  readonly oneOff?: true;
  /**
   * What writes its rows: the observations of the task's cards (`cards`,
   * `Ledger.recordEvents`), or the act it follows from (`act`: a start that
   * failed, a member found stopped at its limit), which takes it off too.
   * Absent: a rule that reads what holds now.
   */
  readonly writer?: "cards" | "act";
  /**
   * Whether a turn that tells it goes stale while it waits (a fork's slot,
   * a failed fork's hold): `false`, never — a one-off is off the ledger
   * once told, so nothing there tells whether it still holds.
   */
  readonly stale?: false;
  /**
   * Told once per marks, no ladder past it: a duty on a clock (`gate_check`,
   * `illegal_wait`), or an occurrence that stands for nothing to make
   * untrue (`comment`, `mention`, `pr_closed`, `issue_closed`, a review's
   * verdict: a member that does nothing about one leaves the task not
   * moving, which is `no_progress`).
   */
  readonly once?: true;
  /**
   * The report its ladder ran out on, closed while it holds, is raised again
   * by the next pass, the ladder left where it was: what stands is DevHub's
   * own act, which it cannot carry out (a cleanup held at what it may not
   * discard), no news to tell again from the first responder.
   */
  readonly reportAgain?: true;
}

const leaderEvent = (title: string): KindRule => ({
  title,
  first: "leader",
  via: "event",
});
const memberEvent = (title: string): KindRule => ({
  title,
  first: "member",
  via: "event",
});
const cardEvent = (title: string, change: string, once = false): KindRule => ({
  ...memberEvent(title),
  change,
  writer: "cards",
  ...(once ? { once: true as const } : {}),
});
/** The change of a kind that tells of a card closed. */
const CLOSED = "PR・Issue が閉じた";
const leaderOneOff = (title: string, via: KindRule["via"]): KindRule => ({
  title,
  first: "leader",
  via,
  oneOff: true,
  stale: false,
});

/** Every kind's rule: the one place a kind's handling is read from. */
export const ROW_RULES: Readonly<Record<RowKind, KindRule>> = {
  start_member: leaderEvent("動ける担当がいない"),
  no_progress: memberEvent("前のターンから何も動いていない"),
  start_failed: { ...leaderEvent("起動に失敗した"), writer: "act" },
  usage_limit: {
    title: "メンバーが CLI の使用上限で止まり、リセットを待っている",
    via: "own",
    writer: "act",
  },
  wait_unrecorded: leaderEvent("待ちが記録されていない"),
  workflow_unmatched: leaderEvent("ワークフローの工程に当てはまらない"),
  cleanup_leftovers: {
    ...leaderEvent(
      "完了・外すときの後片付けが worktree に残った作業で止まった",
    ),
    reportAgain: true,
  },
  gate_overdue: { title: "ゲートが予定を過ぎた", first: "leader", via: "own" },
  direct_talk: leaderOneOff(`マスターとの${DIRECT_TALK}が終わった`, "event"),
  report_withdrawn: leaderOneOff(
    "リーダーの報告を取り下げた（マスターが一括で再確認した、またはメンバーが動き出した）",
    "event",
  ),
  card_held: leaderOneOff("カードが保留・外す工程に移った", "event"),
  screening: {
    title: "メンバーのエスカレーションにリーダーの代理判断が出ない",
    first: "leader",
    via: "screening",
  },
  question: {
    title: "メンバーの質問に答えが出ない",
    first: "leader",
    via: "question",
  },
  untracked_issue: {
    title: "担当になった未追跡の Issue",
    first: "leader",
    via: "own",
  },
  shared_issue: {
    title: "同じ Issue のタスクが 2 つ以上開いている",
    first: "leader",
    via: "own",
  },
  dependency_sync: {
    title: "依存の GitHub 同期で取り込めないもの",
    first: "leader",
    via: "own",
  },
  illegal_wait: {
    title: "待たないように言った",
    first: "member",
    via: "own",
    once: true,
  },
  agent_untasked: {
    title: "管理下のエージェントがどのタスクにも紐づいていない",
    first: "leader",
    via: "own",
  },
  gate_check: {
    title: "外のことを待つゲートの確認の時期",
    first: "leader",
    via: "own",
    once: true,
  },
  gate_removed: leaderOneOff("DevHub がゲートを外した", "own"),
  links_changed: leaderOneOff("タスクのリンクを DevHub が直した", "own"),
  workflow_reset: leaderOneOff("起動時にワークフローの入口へ入れた", "own"),
  emitted: leaderOneOff(
    "off の間にスクリプトが送った知らせ（orchestrator emit）",
    "own",
  ),
  ci_failing: cardEvent("CI が落ちている", "CI"),
  review_comments: cardEvent("未解決のレビュー", "レビュー"),
  pr_under_closed_issue: cardEvent("閉じた Issue の下の PR", CLOSED),
  comment: cardEvent("新しいコメント", "コメント", true),
  conflict: cardEvent("PR が衝突している", "競合"),
  mention: cardEvent("メンション・レビュー依頼", "メンション", true),
  pr_closed: cardEvent("PR が閉じた・マージされた", CLOSED, true),
  issue_closed: cardEvent("Issue が閉じた", CLOSED, true),
  review_approved: cardEvent("レビューで承認された", "レビュー", true),
  changes_requested: cardEvent("レビューで修正を求められた", "レビュー", true),
  cards_closed: cardEvent("カードがすべて閉じた", CLOSED, true),
};

/** The spec's table of the rules ("Who is told first: one table"). */
export function rowRulesTable(): string {
  const told: Readonly<Record<KindRule["via"], string>> = {
    event: "the task's ladder",
    screening: LEADER_TURN,
    question: LEADER_TURN,
    own: "its rule itself",
  };
  return table(
    ["kind", "what", "first responder", "told by", "once"],
    ROW_KINDS.map((kind) => {
      const { title, first, via } = ROW_RULES[kind];
      return [
        `\`${kind}\``,
        title,
        first ?? "nobody",
        told[via],
        isToldOnce(kind) ? "once" : "",
      ];
    }),
  );
}

/** What the row of a start (`verb`) that failed `count` times in a row says. */
export function startFailedText(
  verb: string,
  count: number,
  reason: Reason,
): Required<Pick<Row, "text" | "shown" | "count">> {
  const times = failedInARow(count);
  return {
    text: `${verb} が ${times}: ${reason.message}`,
    shown: `エージェントの起動が ${times}: ${reason.shown}`,
    count,
  };
}

/** What the row of a member stopped at `cli`'s usage limit says. */
export function usageLimitText(cli: AgentProfileKind): string {
  return `メンバーが ${cli} の使用上限で止まり、リセットを待っています`;
}

/**
 * The event, or the screening given no verdict, whose ladder ran out into
 * report `one` (the master's rung, `unsettledEvent`): told again from its first responder once the report
 * ends. Undefined: any other report.
 */
export function ranOut(one: Pick<Trouble, "condition">): Condition | undefined {
  const { condition } = one;
  if (condition === undefined || !isRowKind(condition.kind)) return undefined;
  const rule = ROW_RULES[condition.kind];
  return (rule.via === "event" || rule.via === "screening") &&
    rule.reportAgain !== true
    ? condition
    : undefined;
}

/** The kinds DevHub observes on a task's cards (`KindRule.writer`). */
export const OBSERVED_KINDS: ReadonlySet<RowKind> = new Set(
  ROW_KINDS.filter((kind) => ROW_RULES[kind].writer === "cards"),
);

/** The changes DevHub tells a member of, as its skill lists them. */
export const CHANGES_TOLD = [
  ...new Set(ROW_KINDS.flatMap((kind) => ROW_RULES[kind].change ?? [])),
].join("、");

/** The notices of a task's ladder that start on the leader: no member can settle them. */
export const LEADER_FIRST = ROW_KINDS.filter(
  (kind) =>
    ROW_RULES[kind].first === "leader" && ROW_RULES[kind].via === "event",
).join("、");

/** One row of the ledger. */
export type Row<K extends RowKind = RowKind> = Condition<K> & RowSaid;

/** What a row records beside its condition. */
export interface RowSaid {
  /** What it says: the condition and its evidence, in a few lines. */
  readonly text: string;
  /** The person's words of `text`, where that quotes a failure (`Reason`). */
  readonly shown?: string;
  /** When the condition was first recorded with these marks. */
  readonly at: number;
  /**
   * A count where more is new (unresolved threads, comments): the highest
   * recorded while it holds — only a count past it is a new condition.
   * Of a start that failed: how many in a row.
   */
  readonly count?: number;
  /** When it ends by itself, where something said when (a usage limit's reset). */
  readonly until?: number;
  /** The rungs of its ladder told so far, oldest first (`nextRung`). */
  readonly rungs?: readonly RungTold[];
  /**
   * Not news, never told: DevHub's side or the person (the viewer) wrote
   * it, or a card's comments first read (a baseline).
   */
  readonly quiet?: true;
}

/**
 * A rung told: to whom, when, and what was said (the leader's audit quotes
 * the member's). The master's rung is no telling but the trouble DevHub
 * raises (`unsettledEvent`), and it is never recorded here: a report
 * handled, by either button, starts the ladder again (`TroubleHandling`).
 */
export interface RungTold {
  readonly to: Addressee;
  readonly at: number;
  readonly text: string;
  /**
   * The leader turn that carried it failed (its words lost, or never acted
   * on): told to nobody. The ladder waits on it — no rung after it — until
   * it is taken off and the event is told on this rung again: at the time of
   * the task's failed act (`failedAct.ts`, `leader_turn`), or on the
   * person's 「再試行」.
   */
  readonly failed?: true;
  /**
   * The agent that took it: the member's,
   * or the leader turn's — its fork, or the router that carried it. What
   * that agent said back is quoted when the ladder runs out
   * (`lastWordsSection`). Absent: the turn was let go before an agent
   * took it (what it said no longer stood).
   */
  readonly agentId?: AgentId;
  /**
   * The last words of the turn that took it, read when that turn was over
   * (a leader's fork, whose conversation closes with it; cut at
   * `SAID_KEPT_CHARS`); "" when it ended saying nothing. Absent: not read
   * then — read from the agent's conversation when needed.
   */
  readonly said?: string;
  /**
   * What that turn did — its words and its calls, in order
   * (`accountAfter`) — read with `said`, for the same reason: a fork's
   * conversation closes with its turn, so the account cannot be read when
   * the ladder runs out. Absent: not read then —
   * read from the agent's conversation when needed, up to that moment.
   */
  readonly did?: string;
}

/** The most of a told agent's last words, and of its account, a rung keeps (`RungTold.said`, `did`). */
export const SAID_KEPT_CHARS = 20_000;

/** Whether `row` was told at all. */
export function told(row: Pick<Row, "rungs">): boolean {
  return (row.rungs?.length ?? 0) > 0;
}

/**
 * The rung `row` is told on next: its first responder's when it was told
 * nothing; the leader after the member; the master after the leader.
 */
export function nextRung(
  row: Pick<Row, "kind" | "rungs" | "quiet">,
): Rung | undefined {
  if (row.quiet === true) return undefined;
  if (lastRungFailed(row)) return undefined;
  const last = row.rungs?.at(-1)?.to;
  if (last === undefined) return ROW_RULES[row.kind].first;
  if (isToldOnce(row.kind)) return undefined;
  return last === "member" ? "leader" : "master";
}

/** `row` told on rung `to` at `at`, saying `text`. */
export function withRung(
  row: Row,
  to: Addressee,
  at: number,
  text: string,
  failed = false,
  by?: RungTaker,
): Row {
  return {
    ...row,
    rungs: [
      ...(row.rungs ?? []),
      {
        to,
        at,
        text,
        ...(failed ? { failed: true as const } : {}),
        ...(by === undefined ? {} : { agentId: by.agentId }),
        ...(by?.said === undefined
          ? {}
          : { said: headOf(by.said, SAID_KEPT_CHARS) }),
        ...(by?.did === undefined
          ? {}
          : { did: tailOf(by.did, SAID_KEPT_CHARS) }),
      },
    ],
  };
}

/** Who took a rung, and what its turn said and did if that is known already (`RungTold`). */
export interface RungTaker extends Pick<RungTold, "said" | "did"> {
  readonly agentId: AgentId;
}

/** Whether the last rung `row` was told on is a leader turn that failed: told by nobody since. */
export function lastRungFailed(row: Pick<Row, "rungs">): boolean {
  return row.rungs?.at(-1)?.failed === true;
}

/** `row` without the rungs a failed leader turn recorded (`RungTold.failed`): told on that rung again. */
export function withoutFailedRungs(row: Row): Row {
  return withRungs(
    row,
    (row.rungs ?? []).filter((one) => one.failed !== true),
  );
}

/** `row` with `rungs` and no other. */
export function withRungs(row: Row, rungs: readonly RungTold[]): Row {
  const { rungs: _rungs, ...rest } = row;
  void _rungs;
  return rungs.length === 0 ? rest : { ...rest, rungs };
}

/** What a one-off to the main leader about no task is of. */
export type OneOffKind =
  | "gate_removed"
  | "links_changed"
  | "workflow_reset"
  | "emitted";

/**
 * `rows` with a one-off to the main leader about no task for `each`, kept
 * until it is said: its marks are its words, so the same words kept twice
 * are one row.
 */
export function withOneOffs<K extends OneOffKind>(
  rows: readonly Row[],
  kind: K,
  each: readonly MarksOf[K][],
  at: number,
): readonly Row[] {
  const out = [...rows];
  for (const marks of each) {
    const one = conditionOn<OneOffKind>(DEVHUB_SUBJECT, kind, marks);
    const row: Row = { ...one, text: marksText(one), at };
    if (!isAmong(out, row)) out.push(row);
  }
  return out;
}

/** Of `rows`, those of `kind`. */
export function rowsOfKind<K extends RowKind>(
  rows: readonly Row[],
  kind: K,
): readonly Row<K>[] {
  // Each one kept is of `kind`, so of its row.
  return rows.filter((one) => one.kind === kind) as unknown as Row<K>[];
}

/** What a rule finds holding now: what a row says, before anyone is told. */
export type Finding<K extends RowKind = RowKind> = Condition<K> &
  Omit<RowSaid, "at" | "rungs" | "quiet">;

/** A row's condition, as a line that says it carries it (`conditions`). */
export function conditionOf(row: Row): Finding {
  return {
    ...conditionAlone(row),
    text: row.text,
    ...(row.count === undefined ? {} : { count: row.count }),
  };
}

/**
 * What a rule could not read now, as a test on a row's condition: a row it
 * covers stands as it is — its count, its turns, its number on the board —
 * neither cleared nor said afresh, until the rule reads it. NotRead is not
 * false: a row is cleared only when its rule read the condition false.
 * Every rule says it (`rowsNow`); one that read everything in its
 * scope says `READ_IN_FULL`.
 */
export type NotRead = (row: Condition<RowKind>) => boolean;

/** A rule that read every condition in its scope now. */
export const READ_IN_FULL: NotRead = () => false;

/**
 * The rows a rule looked at (`before`, its scope), after it found
 * `holding` and could not read `notRead`: each condition holding now kept
 * (with its count when its marks are the same, else afresh), a one-off
 * kept until it was said, a row it could not read kept as it stands,
 * everything else — read and false — gone. `added`: one-offs raised since
 * (direct talk ended).
 */
export function rowsNow(
  before: readonly Row[],
  holding: readonly Finding[],
  notRead: NotRead,
  now: number,
  added: readonly Finding[] = [],
): readonly Row[] {
  const out: Row[] = [];
  for (const one of before)
    if (ROW_RULES[one.kind].oneOff === true && !told(one)) out.push(one);
  for (const one of added)
    if (!isAmong(out, one)) out.push({ ...one, at: now });
  for (const one of holding) {
    if (ROW_RULES[one.kind].oneOff === true) continue;
    const was = before.find((old) => sameCondition(old, one));
    // A count past the highest recorded (a new comment, more threads
    // waiting on us) is a new fact: told afresh, from its first rung.
    const more = (one.count ?? 0) > (was?.count ?? 0);
    if (was === undefined || more) {
      out.push({ ...one, at: now });
      continue;
    }
    // What it says is what holds now.
    const { shown: _said, ...kept } = was;
    void _said;
    out.push({
      ...kept,
      text: one.text,
      ...(one.shown === undefined ? {} : { shown: one.shown }),
    });
  }
  for (const one of before)
    if (notRead(one) && !isAmong(out, one)) out.push(one);
  return out;
}

/**
 * The rows of `via` not told yet: a one-off, a duty, a screening, a
 * question, or an event of no task — each told on its own first rung.
 */
export function rowsUntold(
  rows: readonly Row[],
  via: KindRule["via"],
): readonly Row[] {
  return rows.filter((one) => ROW_RULES[one.kind].via === via && !told(one));
}

/**
 * The task's event in flight (docs/orchestrator.md, "One event at a
 * time"), of its rows `rows`: **one at a time**, at whatever rung. The one
 * already told is in flight until its condition is read false; with none,
 * the queue's head — the leader's events before the member's (a member
 * cannot settle a CI failure while the task has no member, or while its
 * step is wrong), then the oldest (`at`), `no_progress` last and only when
 * nothing else waits. **Reach first**: an event in flight for the member
 * while the task has no member (`member` false) waits at the queue's
 * head, its rung kept, and the leader's (`start_member`) is taken.
 */
export function eventInFlight(
  rows: readonly Row[],
  member: boolean,
): Row | undefined {
  const events = rows.filter(isEvent);
  const rung = (one: Row) => nextRung(one);
  const reachable = (one: Row) =>
    rung(one) !== undefined && (member || rung(one) !== "member");
  const flying = events
    .filter((one) => told(one))
    .sort((a, b) => (a.rungs?.[0]?.at ?? 0) - (b.rungs?.[0]?.at ?? 0))
    .find(reachable);
  if (flying !== undefined) return flying;
  const queue = events
    .filter((one) => !told(one) && reachable(one))
    .sort((a, b) => rank(a) - rank(b) || a.at - b.at);
  return queue[0];
}

/** Whether `row` is an event: told up its ladder, one rung after another. */
export function isEvent(row: Row): boolean {
  return ROW_RULES[row.kind].via === "event";
}

/** Its place in a task's queue: the leader's first, `no_progress` last. */
function rank(row: Row): number {
  if (row.kind === "no_progress") return 2;
  return ROW_RULES[row.kind].first === "leader" ? 0 : 1;
}

/**
 * Whether `row` waits for a member of its task to be told it: an event of
 * the member's first, on no rung yet. One counted without telling (`quiet`)
 * and a task standing still (`no_progress`) wait for nobody.
 */
export function waitsForMember(row: Row): boolean {
  const rule = ROW_RULES[row.kind];
  return (
    rule.first === "member" &&
    isEvent(row) &&
    !told(row) &&
    row.quiet !== true &&
    row.kind !== "no_progress"
  );
}

/**
 * Whether `row`, as it now stands after `was` (absent: it is new), is not
 * told though it moved: it was read so (`readQuiet`), or it is the first of
 * a card's comments, whose earlier ones were there before it was read.
 */
export function movedQuietly(
  row: Row,
  was: Row | undefined,
  readQuiet: boolean,
): boolean {
  const moved = was === undefined || (row.count ?? 0) > (was.count ?? 0);
  return moved && (readQuiet || (row.kind === "comment" && was === undefined));
}

/** A member's stop at a usage limit, as the ledger keeps it. */
export type LimitRow = Row<"usage_limit">;

/** Of `rows`, the usage limits (`usage_limit`). */
export function limitRows(rows: readonly Row[]): readonly LimitRow[] {
  return rowsOfKind(rows, "usage_limit");
}

/** Of `rows`, the usage limit that ends last: what a task whose rows they are waits on. One with no reset known ends after any that has one. */
export function lastLimit(rows: readonly Row[]): LimitRow | undefined {
  const end = (one: Row) => one.until ?? Infinity;
  return limitRows(rows).reduce<LimitRow | undefined>(
    (last, one) => (last === undefined || end(one) > end(last) ? one : last),
    undefined,
  );
}

/** The usage limit of `rows` still waited on at `at`: its reset ahead, or not known. */
export function limitAhead(
  rows: readonly Row[],
  at: number,
): LimitRow | undefined {
  const limit = lastLimit(rows);
  return limit === undefined || limitOver(limit.until, at) ? undefined : limit;
}

/** `rows` without those about a task that is not one of `tasks`, the open ones: a task done or dropped takes its rows with it. */
export function rowsStanding(
  rows: readonly Row[],
  tasks: readonly Task[],
): readonly Row[] {
  const open = new Set(tasks.map((one) => one.id));
  return rows.filter((one) => {
    const { subject } = one;
    return subject.kind !== "task" || open.has(subject.id);
  });
}

/** Task `id`'s rows of `rows`. */
export function rowsOf(rows: readonly Row[], id: TaskId): readonly Row[] {
  return rows.filter((one) => isTask(one.subject, id));
}

/** Whether an event of task `id` that `mute` mutes stands in `rows`. */
export function mutedStands(
  rows: readonly Row[],
  id: TaskId,
  mute: EventSuppression,
): boolean {
  return rowsOf(rows, id).some((row) => mutes(mute, row));
}

/**
 * The trouble DevHub raises on event `row` nobody on its ladder made
 * untrue (the master's rung): titled 「誰も解消できなかった: …」. Its body is
 * what the person needs: what stands, whom DevHub told, and what they can do
 * (`can`). Its record is what it rests on: the event as an agent is told it,
 * the facts DevHub believes (`facts`: each with where and when it was read),
 * every rung told and when, and what each agent told on its ladder said back
 * (`words`) — so whoever looks can spot the wrong one.
 */
export function unsettledEvent(
  row: Row,
  facts: readonly string[],
  /** What each rung's agent said back (`lastWordsSection`); absent: not quoted. */
  words: readonly (ToldWords | undefined)[] | undefined,
  shown: ReportWords,
  /** What the person can do, a line each, where the report's buttons do not tell the event again. */
  can?: readonly string[],
): Pick<Trouble, "title" | "markdown" | "record" | "reason"> {
  const rule = ROW_RULES[row.kind];
  const on = row.subject;
  const about = on.kind === "task" ? `${taskMark(on.id)} の` : "";
  const when = (at: number) => clockTime(at, shown.now);
  const told = [...new Set((row.rungs ?? []).map((one) => RUNG_WORDS[one.to]))];
  return {
    ...(row.shown === undefined
      ? {}
      : { reason: { message: row.text, shown: row.shown } }),
    title: cutTo(
      `誰も解消できなかった: ${joined(about, rule.title)}`,
      TITLE_LIMIT,
    ),
    markdown: [
      "## 問題",
      `「${joined(about, rule.title)}」が、${told.length === 0 ? "" : `${told.join("と")}に伝えたあとも`}続いています。DevHub の読み違いのこともあります。`,
      ...(row.shown === undefined ? [] : ["", quoted(row.shown)]),
      "",
      CAN_HEADING,
      ...(can ?? [
        `- ${BAR_REACHES}`,
        `- 「${TROUBLE_BUTTONS.retry}」: いま読み直し、まだ続いていれば${RUNG_WORDS[rule.first ?? "leader"]}からもう一度伝える。`,
        `- 「${TROUBLE_BUTTONS.close}」: この報告を閉じる。まだ続いていれば、DevHub がまた初めから伝える。`,
        "- 何もしなくても、続かなくなれば、この報告はひとりでに閉じる。",
      ]),
    ].join("\n"),
    record: [
      "## DevHub が見ている事実",
      `- ${rule.title}: ${row.shown ?? row.text}`,
      ...facts.map((one) => `- ${one}`),
      "",
      // What each was told, its first line, as the ledger's file keeps it: in
      // the words of the person's own template (`leader_notice`), so without
      // the kind's id that may head a line to an agent; that it was told, where the line quotes a
      // failure in an agent's words.
      "## 通知",
      ...(row.rungs ?? []).map(
        (one) =>
          `- ${RUNG_WORDS[one.to]} (${when(one.at)}): ${row.shown === undefined ? firstSaid(one.text).replace(/^\[[a-z_.]+\] /u, "") : rule.title}`,
      ),
      ...(words === undefined
        ? []
        : ["", lastWordsSection(row.rungs ?? [], words, shown)]),
    ].join("\n"),
  };
}

/**
 * What a report's words to the person need of the moment it is written:
 * when "now" is (times are said on the person's clock, `clockTime`) and
 * what an agent is called. The report is the person's to read: no kind's
 * id, no agent's id, no UTC stamp in it — those are the journal's.
 */
export interface ReportWords {
  readonly now: number;
  /** An agent's name; undefined: not known any more (closed, never named). */
  readonly name: (agentId: AgentId) => string | undefined;
}

/**
 * What an agent told on a rung said back (`lastWordsSection`): the last
 * words of the turn that took it ("" — it ended that turn saying nothing;
 * `cut` — the turn did not end by itself: stopped, or its program ended);
 * or why there are none — no turn on it has ended (`no_turn`: not taken
 * yet, or still at it), its conversation carries no such message
 * (`not_found`), there is no conversation to read any more (`gone`), or it
 * could not be read (`unread`).
 */
export type ToldWords =
  | {
      readonly kind: "said";
      readonly text: string;
      readonly cut?: true;
      readonly did?: string;
    }
  | { readonly kind: "no_turn"; readonly did?: string }
  | { readonly kind: "not_found" }
  | { readonly kind: "gone" }
  | { readonly kind: "unread"; readonly reason: string };

/** The most of one agent's last words quoted where its rung is (the rest at the report's end). */
export const QUOTED_WORDS_CHARS = 2_000;

/** The most of one agent's account a report carries: its end, where the ladder ran out. */
export const ACCOUNT_CHARS = 6_000;

/** An agent's account (`TurnWords.did`) as a report carries it: fenced, its end kept. */
function accountBlock(did: string | undefined): readonly string[] {
  if (did === undefined) return [];
  const kept = endTo(did, ACCOUNT_CHARS);
  return [
    "",
    "伝えてからしたこと（伝えた後に受けた語・発言・実行した操作。この報告を上げた時点まで）:",
    "",
    fencedCode(kept, "text"),
  ];
}

/**
 * The section a report raised when the ladder ran out carries:
 * for each rung told to an agent — the
 * member's, the leader's — the last words of the turn in which it had the
 * chance, quoted as its own; or why there are none. A quote past
 * `QUOTED_WORDS_CHARS` is cut there, its whole (as kept) under 「全文」 at
 * the end. `words` is each rung's, in `rungs`' order (undefined: the rung
 * names no agent: its turn was let go before one took it).
 */
export function lastWordsSection(
  rungs: readonly RungTold[],
  words: readonly (ToldWords | undefined)[],
  shown: ReportWords,
): string {
  const when = (at: number) => clockTime(at, shown.now);
  const whole: string[] = [];
  const parts = rungs.flatMap((rung, index) => {
    const who = RUNG_WORDS[rung.to];
    // A member by its name, a link to it; one whose name is not known any
    // more is its role alone (never its id), and so is the leader, whose
    // fork closed with its turn: a link to it leads nowhere.
    const name =
      rung.agentId === undefined || rung.to === "leader"
        ? undefined
        : shown.name(rung.agentId);
    const agent =
      rung.agentId === undefined || name === undefined
        ? ""
        : ` ${markdownDevhubLink(name, { kind: "agent", agent: rung.agentId })}`;
    const head = `### ${who}${agent}（${when(rung.at)} に伝えた）`;
    const said = words[index];
    const body = ((): string => {
      if (rung.failed === true)
        return "（そのターンは失敗した: 伝えた語は誰にも読まれていない）";
      if (said === undefined)
        return "（誰に伝えたか記録がない: 言葉を読めない）";
      switch (said.kind) {
        case "said": {
          const cut =
            "（ターンは途中で切れた: 止められたか、CLI のプログラムが終了した）";
          if (said.text.trim() === "")
            return said.cut === true ? cut : "（何も言わずにターンを終えた）";
          const tail = said.cut === true ? `\n\n${cut}` : "";
          if (said.text.length <= QUOTED_WORDS_CHARS)
            return `${quoted(said.text)}${tail}`;
          whole.push(`### ${who}${agent}\n\n${quoted(said.text)}`);
          return `${quoted(headOf(said.text, QUOTED_WORDS_CHARS))}\n\n(ここまで ${String(QUOTED_WORDS_CHARS)} 字。全 ${String(said.text.length)} 字は末尾の「全文」に)${tail}`;
        }
        case "no_turn":
          return "（伝えた語を受けたターンが終わっていない: 取っていないか、まだ動いている）";
        case "not_found":
          return "（伝えた語がその会話に見つからない: 届いていないか、会話が読み直された）";
        case "gone":
          return "（その会話はもうない: エージェントが閉じられた）";
        case "unread":
          return `（会話を読めなかった: ${said.reason}）`;
      }
    })();
    const did =
      rung.failed !== true &&
      (said?.kind === "said" || said?.kind === "no_turn")
        ? accountBlock(said.did)
        : [];
    return [head, "", body, ...did, ""];
  });
  return [
    "## 最後のセリフ",
    "伝えた相手が、それを受けたターンの最後に言ったこと（本人の言葉のまま）と、伝えてからしたこと。",
    "",
    ...parts,
    ...(whole.length === 0 ? [] : ["## 全文", "", ...whole]),
  ]
    .join("\n")
    .trimEnd();
}

/** One key per condition (subject, kind, marks): what `sameCondition` compares. */
export function conditionKey(row: Condition): string {
  return `${subjectKey(row.subject)}\t${row.kind}\t${marksText(row)}`;
}

/** Whether a row of `kind` is told once, and goes to nobody after. */
function isToldOnce(kind: Row["kind"]): boolean {
  const { once, oneOff } = ROW_RULES[kind];
  return once === true || oneOff === true;
}
